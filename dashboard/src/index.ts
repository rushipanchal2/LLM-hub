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
  revokeAllKeys,
  revokeKey,
  saveLimitOverride,
  updateUser,
  usageHistory,
  usageToday,
} from "./db.ts";
import { gatewayUsage } from "./cloudflare.ts";
import { chatForUser, handleApi, modelsFor } from "./hub.ts";
import { DEFAULT_LIMITS, countByModel, limitRows, parseLimit, withOverrides } from "./limits.ts";
import type { Counted } from "./limits.ts";
import { normalizeEmail } from "./util.ts";
import type { Check, Flash } from "./views.ts";
import {
  APP_JS,
  CSS,
  keysPage,
  limitsPage,
  lockedPage,
  notFoundPage,
  overviewPage,
  playgroundPage,
  signInPage,
  statusPage,
  usersPage,
} from "./views.ts";

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  // same-origin, not no-referrer: with no-referrer, Chrome sends "Origin: null" on form posts, which the origin
  // check below then refused, so no form on the dashboard worked.
  "referrer-policy": "same-origin",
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
const MESSAGES: Record<string, Flash> = {
  added: { text: "Added. They can sign in with that Google account now. Send them the dashboard's address yourself." },
  exists: { text: "That email is already on the list.", bad: true },
  updated: { text: "Saved." },
  removed: { text: "Removed, and their keys revoked." },
  missing: { text: "That user isn't on the list.", bad: true },
  "last-admin": { text: "That would leave the hub with no admin. Make someone else admin first.", bad: true },
  "bad-email": { text: "That doesn't look like an email address.", bad: true },
  "bad-input": { text: "Check the numbers: calls a day must be 0 to 100,000.", bad: true },
  revoked: { text: "Key revoked. Apps using it stop working now." },
  "keys-revoked": { text: "Their keys are revoked." },
  "limit-saved": { text: "Limit saved." },
};

function flashFrom(url: URL): Flash | undefined {
  return MESSAGES[url.searchParams.get("m") ?? ""];
}

/** Forms only: the browser must show the post came from this site. Browsers send Origin on form posts, but it reads
 * "null" in some cases (privacy settings, some in-app browsers), so Sec-Fetch-Site, which a page on another site
 * can't fake, decides then. SameSite=Lax cookies are the second guard. */
export function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  if (origin && origin !== "null") return origin === url.origin;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const referer = request.headers.get("referer");
  return Boolean(referer && referer.startsWith(`${url.origin}/`));
}

function readUserForm(form: FormData): { email: string | null; role: Role; daily_requests: number | null; private_access: boolean } {
  const raw = String(form.get("daily_requests") ?? "").trim();
  const daily = raw === "" ? NaN : Number(raw);
  return {
    email: normalizeEmail(form.get("email")),
    role: form.get("role") === "admin" ? "admin" : "member",
    daily_requests: Number.isInteger(daily) && daily >= 0 && daily <= 100_000 ? daily : null,
    private_access: form.get("private_access") === "1",
  };
}

/** The secrets and tokens the dashboard still lacks, in words for the admin. */
function setupGaps(env: Env): string[] {
  const gaps: string[] = [];
  if (!env.HUB_TOKEN) gaps.push("the gateway token (HUB_TOKEN), so nobody can call models yet");
  if (!env.CF_ANALYTICS_TOKEN) gaps.push("the analytics token (CF_ANALYTICS_TOKEN), so usage numbers are missing");
  return gaps;
}

async function usageToday2(env: Env, doFetch: Fetch): Promise<{ today: Map<string, Counted>; lastMinute: Map<string, Counted>; error: string | null }> {
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  try {
    const [day, minute] = await Promise.all([
      gatewayUsage(env, doFetch, midnight, now),
      gatewayUsage(env, doFetch, new Date(now.getTime() - 60_000), now),
    ]);
    return { today: countByModel(day), lastMinute: countByModel(minute), error: null };
  } catch (e) {
    return { today: new Map(), lastMinute: new Map(), error: e instanceof Error ? e.message : String(e) };
  }
}

async function overview(env: Env, doFetch: Fetch, user: User, url: URL): Promise<Response> {
  const usage = await usageToday2(env, doFetch);
  const limits = withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB));
  const rows = limitRows(limits, usage.today, usage.lastMinute);
  const hubToday = [...usage.today.values()].reduce(
    (a, c) => ({ requests: a.requests + c.requests, tokens: a.tokens + c.tokens, errors: a.errors + c.errors }),
    { requests: 0, tokens: 0, errors: 0 },
  );
  return htmlResponse(
    overviewPage({
      user,
      rows,
      mine: await usageToday(env.DB, user.email),
      history: await usageHistory(env.DB, user.email),
      hubToday,
      analyticsError: usage.error,
      models: modelsFor(env, user),
      origin: url.origin,
      setupGaps: setupGaps(env),
    }),
  );
}

async function status(env: Env, doFetch: Fetch, user: User, live: boolean): Promise<Response> {
  const has = (v: unknown) => Boolean(v);
  const checks: Check[] = [
    { name: "Google sign-in", state: "ok", detail: "Client ID and secret are set; you're signed in." },
    { name: "Admins", state: "ok", detail: "ADMIN_EMAILS is set; those accounts can always sign in as admin." },
    {
      name: "Gateway token (HUB_TOKEN)",
      state: has(env.HUB_TOKEN) ? "ok" : "bad",
      detail: has(env.HUB_TOKEN)
        ? "Set. Playground and keys call hub-fast, hub-json and hub-long with it."
        : "Missing. In Cloudflare: AI > AI Gateway > llm-hub > Settings > Create token for this gateway, then add it to this Worker as a Secret named HUB_TOKEN.",
    },
    {
      name: "Analytics token (CF_ANALYTICS_TOKEN)",
      state: has(env.CF_ANALYTICS_TOKEN) ? "ok" : "bad",
      detail: has(env.CF_ANALYTICS_TOKEN)
        ? "Set. The overview reads today's usage with it."
        : "Missing. In Cloudflare: My Profile > API Tokens > Create Custom Token with Account > Account Analytics > Read, then add it as a Secret named CF_ANALYTICS_TOKEN.",
    },
    {
      name: "Private gateway token (HUB_PRIVATE_TOKEN)",
      state: has(env.HUB_PRIVATE_TOKEN) ? "ok" : "warn",
      detail: has(env.HUB_PRIVATE_TOKEN)
        ? "Set. People with private access can use hub-private."
        : "Optional. Without it, hub-private stays off for everyone.",
    },
  ];
  if (live) {
    const usage = await usageToday2(env, doFetch);
    checks.push({
      name: "Live: usage numbers",
      state: usage.error ? "bad" : "ok",
      detail: usage.error ? `Failed: ${usage.error}.` : `Worked: ${[...usage.today.values()].reduce((a, c) => a + c.requests, 0)} provider calls counted today.`,
    });
    const started = Date.now();
    const r = await chatForUser(env, doFetch, user, { model: "hub-fast", messages: [{ role: "user", content: "Reply with the word ok." }], max_tokens: 300 }, "dashboard-selfcheck");
    const b = r.body as any;
    checks.push({
      name: "Live: test call to hub-fast",
      state: r.status === 200 ? "ok" : "bad",
      detail:
        r.status === 200
          ? `Worked in ${((Date.now() - started) / 1000).toFixed(1)} s, answered by ${String(b?.model ?? "?")}.`
          : `Failed (HTTP ${r.status}): ${String(b?.error?.message ?? "no message").slice(0, 200)}`,
    });
  }
  return htmlResponse(statusPage(user, checks, live));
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
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;

  if (path === "/style.css") return new Response(CSS, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=300" } });
  if (path === "/app.js") return new Response(APP_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" } });
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (path === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });
  if (missingSecrets(env).length) return htmlResponse(lockedPage(), 503);
  if (path.startsWith("/v1/")) return handleApi(env, doFetch, request, url);

  if (path === "/auth/login") return startSignIn(env, url);
  if (path === "/auth/callback") {
    if (!url.searchParams.has("code") && !url.searchParams.has("error")) return redirect("/");
    const result = await finishSignIn(env, doFetch, request, url);
    if (!result.ok) return htmlResponse(signInPage(result.reason), 403, clearSessionCookies().map((c) => ["set-cookie", c]));
    return redirect("/", [["set-cookie", result.setCookie]]);
  }
  if (path === "/auth/logout") return redirect("/", clearSessionCookies().map((c) => ["set-cookie", c]));

  // Everything below needs a signed-in user who is still on the list.
  const session = await readSession(env, request);
  const user = session ? await getUser(env.DB, session.email) : null;
  if (!user || user.disabled) {
    if (request.method !== "GET") return htmlResponse(signInPage("Your session ended. Sign in again."), 401);
    return htmlResponse(signInPage(session ? "This account no longer has access to the hub." : undefined), session ? 403 : 200);
  }
  if (request.method === "POST" && !sameOrigin(request, url)) return htmlResponse(signInPage("That form didn't come from this site."), 403);

  if (path === "/" && request.method === "GET") return overview(env, doFetch, user, url);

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
    if (request.method === "GET") return htmlResponse(playgroundPage(user, models, { model: models[0] ?? "hub-fast", system: "", prompt: "" }));
    if (request.method === "POST") {
      const form = await request.formData();
      const model = String(form.get("model") ?? "");
      const system = String(form.get("system") ?? "").trim().slice(0, 2000);
      const prompt = String(form.get("prompt") ?? "").slice(0, 8000);
      if (!prompt.trim()) return htmlResponse(playgroundPage(user, models, { model, system, prompt }, { ok: false, text: "Write a message first.", meta: "" }));
      const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }];
      const body: Record<string, unknown> = { model, messages, max_tokens: 2048 };
      if (model === "hub-json") body.response_format = { type: "json_object" };
      const started = Date.now();
      const result = await chatForUser(env, doFetch, user, body, "dashboard-playground");
      const b = result.body as any;
      const ok = result.status === 200;
      const text = ok
        ? String(b?.choices?.[0]?.message?.content || "(the model sent no text; it may have spent its length on reasoning. Try a shorter question.)")
        : String(b?.error?.message ?? `HTTP ${result.status}`);
      const meta = ok
        ? `${b?.model ?? model} · ${b?.usage?.prompt_tokens ?? "?"} tokens in, ${b?.usage?.completion_tokens ?? "?"} out · ${((Date.now() - started) / 1000).toFixed(1)} s`
        : `HTTP ${result.status}`;
      return htmlResponse(playgroundPage(user, models, { model, system, prompt }, { ok, text, meta }));
    }
  }

  // Admins only from here.
  const adminPaths = ["/users", "/limits", "/status"];
  if (adminPaths.some((p) => path === p || path.startsWith(`${p}/`))) {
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
    const r = await updateUser(env.DB, user.email, { ...input, email: input.email, daily_requests: input.daily_requests, disabled: form.get("disabled") === "1" });
    return redirect(`/users?m=${r}`);
  }
  if (path === "/users/remove" && request.method === "POST") {
    const email = normalizeEmail((await request.formData()).get("email"));
    if (!email) return redirect("/users?m=bad-email");
    return redirect(`/users?m=${await removeUser(env.DB, user.email, email)}`);
  }
  if (path === "/users/revoke-keys" && request.method === "POST") {
    const email = normalizeEmail((await request.formData()).get("email"));
    if (!email) return redirect("/users?m=bad-email");
    await revokeAllKeys(env.DB, user.email, email);
    return redirect("/users?m=keys-revoked");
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

  if (path === "/status" && request.method === "GET") return status(env, doFetch, user, false);
  if (path === "/status" && request.method === "POST") return status(env, doFetch, user, true);

  return htmlResponse(notFoundPage(user), 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env, fetch);
    } catch (e) {
      console.error("dashboard error", e instanceof Error ? e.stack ?? e.message : String(e));
      return htmlResponse(
        `<!doctype html><title>Error</title><link rel="stylesheet" href="/style.css"><main><h1>Something went wrong</h1><p>The error is in the Worker's logs. <a href="/">Back to the overview</a></p></main>`,
        500,
      );
    }
  },
} satisfies ExportedHandler<Env>;
