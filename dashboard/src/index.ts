// LLM hub dashboard: a Cloudflare Worker. Sign in with Google, see the free limits left, try models, make personal
// keys, and (admins) add the people who may use the hub. Setup: docs/dashboard.md.

import type { Env, Fetch } from "./env.ts";
import { clearSessionCookies, finishSignIn, readSession, startSignIn } from "./auth.ts";
import type { Role, User } from "./db.ts";
import {
  addUser,
  createKey,
  getUser,
  listKeys,
  listLimitOverrides,
  listUsers,
  recentAudit,
  removeUser,
  revokeKey,
  saveLimitOverride,
  updateUser,
  usageToday,
} from "./db.ts";
import { gatewayUsage } from "./cloudflare.ts";
import { chatForUser, handleApi, modelsFor } from "./hub.ts";
import { DEFAULT_LIMITS, countByModel, limitRows, parseLimit, withOverrides } from "./limits.ts";
import { normalizeEmail } from "./util.ts";
import { CSS, keysPage, limitsPage, overviewPage, playgroundPage, signInPage, usersPage } from "./views.ts";

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
};

function htmlResponse(body: string, status = 200, extra: [string, string][] = []): Response {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
  for (const [k, v] of extra) headers.append(k, v);
  return new Response(body, { status, headers });
}

function redirect(to: string, extra: [string, string][] = []): Response {
  const headers = new Headers({ location: to, ...SECURITY_HEADERS });
  for (const [k, v] of extra) headers.append(k, v);
  return new Response(null, { status: 303, headers });
}

/** Fixed messages shown after a form, picked by a code in the address so nobody can put their own words on the page. */
const MESSAGES: Record<string, { text: string; bad?: boolean }> = {
  added: { text: "Added. They can sign in with that Google account now." },
  exists: { text: "That email is already on the list.", bad: true },
  updated: { text: "Saved." },
  removed: { text: "Removed, and their keys revoked." },
  missing: { text: "That user isn't on the list.", bad: true },
  "last-admin": { text: "That would leave the hub with no admin. Make someone else admin first.", bad: true },
  "bad-email": { text: "That doesn't look like an email address.", bad: true },
  "bad-input": { text: "Check the numbers: calls a day must be 0 to 100,000.", bad: true },
  revoked: { text: "Key revoked. Apps using it stop working now." },
  "limit-saved": { text: "Limit saved." },
};

function flashFrom(url: URL) {
  return MESSAGES[url.searchParams.get("m") ?? ""];
}

/** Forms only: the browser must say the post came from this site. Together with SameSite=Lax cookies this stops
 * other sites from submitting forms as a signed-in user. */
function sameOrigin(request: Request, url: URL): boolean {
  return request.headers.get("origin") === url.origin;
}

function readUserForm(form: FormData): { email: string | null; role: Role; daily_requests: number | null; private_access: boolean } {
  const daily = Number(form.get("daily_requests"));
  return {
    email: normalizeEmail(form.get("email")),
    role: form.get("role") === "admin" ? "admin" : "member",
    daily_requests: Number.isInteger(daily) && daily >= 0 && daily <= 100_000 ? daily : null,
    private_access: form.get("private_access") === "1",
  };
}

async function overview(env: Env, doFetch: Fetch, user: User): Promise<Response> {
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let analyticsError: string | null = null;
  let today = new Map();
  let lastMinute = new Map();
  try {
    const [day, minute] = await Promise.all([
      gatewayUsage(env, doFetch, midnight, now),
      gatewayUsage(env, doFetch, new Date(now.getTime() - 60_000), now),
    ]);
    today = countByModel(day);
    lastMinute = countByModel(minute);
  } catch (e) {
    analyticsError = e instanceof Error ? e.message : String(e);
  }
  const limits = withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB));
  const rows = limitRows(limits, today, lastMinute);
  const hubToday = [...today.values()].reduce(
    (a, c) => ({ requests: a.requests + c.requests, tokens: a.tokens + c.tokens, errors: a.errors + c.errors }),
    { requests: 0, tokens: 0, errors: 0 },
  );
  return htmlResponse(
    overviewPage({ user, rows, mine: await usageToday(env.DB, user.email), hubToday, analyticsError, models: modelsFor(env, user) }),
  );
}

/** The secrets without which nobody may get in. Until all are set, every page answers 503: a missing
 * SESSION_SECRET would otherwise make sessions forgeable. */
export function missingSecrets(env: Env): string[] {
  const missing: string[] = [];
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) missing.push("SESSION_SECRET (32+ characters)");
  for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CF_ACCOUNT_ID", "ADMIN_EMAILS"] as const) {
    if (!env[name]) missing.push(name);
  }
  return missing;
}

export async function handle(request: Request, env: Env, doFetch: Fetch): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/style.css") return new Response(CSS, { headers: { "content-type": "text/css", "cache-control": "public, max-age=3600" } });
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (missingSecrets(env).length) {
    return htmlResponse(
      `<!doctype html><title>LLM hub</title><link rel="stylesheet" href="/style.css"><main><h1>LLM hub dashboard</h1><p>This dashboard isn't set up yet, so it's locked. The steps are in docs/dashboard.md in the LLM-hub repo.</p></main>`,
      503,
    );
  }
  if (path.startsWith("/v1/")) return handleApi(env, doFetch, request, url);

  if (path === "/auth/login") return startSignIn(env, url);
  if (path === "/auth/callback") {
    const result = await finishSignIn(env, doFetch, request, url);
    if (!result.ok) return htmlResponse(signInPage(result.reason), 403, clearSessionCookies().map((c) => ["set-cookie", c]));
    return redirect("/", [["set-cookie", result.setCookie]]);
  }
  if (path === "/auth/logout" && request.method === "POST") {
    return redirect("/", clearSessionCookies().map((c) => ["set-cookie", c]));
  }

  // Everything below needs a signed-in user who is still on the list.
  const session = await readSession(env, request);
  const user = session ? await getUser(env.DB, session.email) : null;
  if (!user || user.disabled) {
    if (request.method !== "GET") return htmlResponse(signInPage("Your session ended. Sign in again."), 401);
    return htmlResponse(signInPage(session ? "This account no longer has access to the hub." : undefined), session ? 403 : 200);
  }
  if (request.method === "POST" && !sameOrigin(request, url)) return htmlResponse(signInPage("That form didn't come from this site."), 403);

  if (path === "/" && request.method === "GET") return overview(env, doFetch, user);

  if (path === "/keys" && request.method === "GET") return htmlResponse(keysPage(user, await listKeys(env.DB, user.email), url.origin, undefined, flashFrom(url)));
  if (path === "/keys" && request.method === "POST") {
    const form = await request.formData();
    const name = String(form.get("name") ?? "").trim().slice(0, 40) || "key";
    const made = await createKey(env.DB, user.email, name);
    const keys = await listKeys(env.DB, user.email);
    if ("error" in made) return htmlResponse(keysPage(user, keys, url.origin, undefined, { text: made.error, bad: true }), 400);
    return htmlResponse(keysPage(user, keys, url.origin, made.key));
  }
  if (path === "/keys/revoke" && request.method === "POST") {
    const form = await request.formData();
    await revokeKey(env.DB, user.email, String(form.get("id") ?? ""), user.email);
    return redirect("/keys?m=revoked");
  }

  if (path === "/playground") {
    const models = modelsFor(env, user);
    if (request.method === "GET") return htmlResponse(playgroundPage(user, models, { model: models[0] ?? "hub-fast", prompt: "" }));
    if (request.method === "POST") {
      const form = await request.formData();
      const model = String(form.get("model") ?? "");
      const prompt = String(form.get("prompt") ?? "").slice(0, 8000);
      const started = Date.now();
      const result = await chatForUser(env, doFetch, user, { model, messages: [{ role: "user", content: prompt }], max_tokens: 1024 }, "dashboard-playground");
      const body = result.body as any;
      const ok = result.status === 200;
      const text = ok ? String(body?.choices?.[0]?.message?.content ?? "(no text in the answer)") : String(body?.error?.message ?? `HTTP ${result.status}`);
      const meta = ok
        ? `${body?.model ?? model} · ${body?.usage?.prompt_tokens ?? "?"} tokens in, ${body?.usage?.completion_tokens ?? "?"} out · ${((Date.now() - started) / 1000).toFixed(1)} s`
        : `HTTP ${result.status}`;
      return htmlResponse(playgroundPage(user, models, { model, prompt }, { ok, text, meta }));
    }
  }

  // Admins only from here.
  if (path === "/users" || path.startsWith("/users/") || path === "/limits") {
    if (user.role !== "admin") return htmlResponse(signInPage("Only admins can open that page."), 403);
  }

  if (path === "/users" && request.method === "GET") {
    return htmlResponse(usersPage(user, await listUsers(env.DB), await recentAudit(env.DB), flashFrom(url)));
  }
  if (path === "/users/add" && request.method === "POST") {
    const input = readUserForm(await request.formData());
    if (!input.email) return redirect("/users?m=bad-email");
    if (input.daily_requests === null) return redirect("/users?m=bad-input");
    const r = await addUser(env.DB, user.email, { ...input, email: input.email, daily_requests: input.daily_requests });
    return redirect(`/users?m=${r}`);
  }
  if (path === "/users/update" && request.method === "POST") {
    const form = await request.formData();
    const input = readUserForm(form);
    if (!input.email) return redirect("/users?m=bad-email");
    if (input.daily_requests === null) return redirect("/users?m=bad-input");
    const r = await updateUser(env.DB, user.email, {
      ...input,
      email: input.email,
      daily_requests: input.daily_requests,
      disabled: form.get("disabled") === "1",
    });
    return redirect(`/users?m=${r}`);
  }
  if (path === "/users/remove" && request.method === "POST") {
    const email = normalizeEmail((await request.formData()).get("email"));
    if (!email) return redirect("/users?m=bad-email");
    return redirect(`/users?m=${await removeUser(env.DB, user.email, email)}`);
  }

  if (path === "/limits" && request.method === "GET") {
    const rows = limitRows(withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB)), new Map(), new Map());
    return htmlResponse(limitsPage(user, rows, flashFrom(url)));
  }
  if (path === "/limits" && request.method === "POST") {
    const form = await request.formData();
    const provider = String(form.get("provider") ?? "");
    const model = String(form.get("model") ?? "");
    if (!DEFAULT_LIMITS.some((l) => l.provider === provider && l.model === model)) return redirect("/limits");
    await saveLimitOverride(env.DB, user.email, {
      provider,
      model,
      rpm: parseLimit(form.get("rpm")),
      rpd: parseLimit(form.get("rpd")),
      tpm: parseLimit(form.get("tpm")),
      tpd: parseLimit(form.get("tpd")),
      note: String(form.get("note") ?? "").trim().slice(0, 200) || null,
    });
    return redirect("/limits?m=limit-saved");
  }

  return htmlResponse(page404(), 404);
}

function page404(): string {
  return `<!doctype html><title>Not found</title><p>Not found. <a href="/">Back to the overview</a></p>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, fetch);
  },
} satisfies ExportedHandler<Env>;
