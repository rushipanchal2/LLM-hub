// LLM hub dashboard: a Cloudflare Worker. Sign in with Google, see the free limits left, try models, register apps
// with their own keys and limits, watch every call on Activity, and (admins) manage people, models and providers.
// Setup: docs/dashboard.md.

import type { Env, Fetch } from "./env.ts";
import { clearSessionCookies, finishSignIn, readSession, startSignIn } from "./auth.ts";
import type { ActivityFilter, AppInput, Role, Route, User } from "./db.ts";
import {
  activity,
  addRoute,
  addUser,
  appKeys,
  createApp,
  createKey,
  getApp,
  getUser,
  listApps,
  listKeys,
  listLimitOverrides,
  listRoutes,
  listUsers,
  pruneLog,
  recentAudit,
  removeApp,
  removeUser,
  revokeAllKeys,
  revokeKey,
  saveLimitOverride,
  setRouteEnabled,
  updateApp,
  updateUser,
  usageHistory,
  usageToday,
} from "./db.ts";
import { healthRows } from "./db.ts";
import { summarize } from "./health.ts";
import { gatewayUsage } from "./cloudflare.ts";
import { chat, handleApi, modelsFor } from "./hub.ts";
import { DEFAULT_LIMITS, countByModel, limitRows, parseLimit, withOverrides } from "./limits.ts";
import type { Counted } from "./limits.ts";
import { normalizeEmail } from "./util.ts";
import { PROVIDERS, ROUTE_CHAINS, keyGateways, keyStatus, saveKey, summarizeProviders, type KeyStatus } from "./providers.ts";
import { audit } from "./db.ts";
import { backgroundShare, cancelJob, consume, getJob, jobCalls, listJobs, sweep } from "./jobs.ts";
import { allSteps, loadRooms, pruneRouter } from "./router.ts";
import { APPLE_ICON_BASE64, FAVICON_ICO_BASE64, LOGO_SVG, fromBase64 } from "./brand.ts";
import type { ActivityView, Check, Flash } from "./views.ts";
import {
  APP_JS,
  CSS,
  THEME_JS,
  activityPage,
  appsPage,
  connectPage,
  jobPage,
  jobsPage,
  keysPage,
  limitsPage,
  lockedPage,
  providerPage,
  providersPage,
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

function iconResponse(body: BodyInit, type: string): Response {
  return new Response(body, { headers: { "content-type": type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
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
  "app-saved": { text: "App saved." },
  "app-removed": { text: "App removed, and its keys revoked." },
  "app-missing": { text: "That app isn't yours, or doesn't exist.", bad: true },
  "app-bad": { text: "Check the app: it needs a name, and calls a day must be 1 to 100,000.", bad: true },
  "route-added": { text: "Model added. Apps can call it now, if the gateway has a route with that name." },
  "route-exists": { text: "There's already a model with that name.", bad: true },
  "bad-route": { text: "Model names are lower case letters, digits and dashes, 2 to 40 long.", bad: true },
  "route-saved": { text: "Saved." },
  "provider-added": { text: "Provider added. It shows on the Overview with today's usage." },
  "provider-bad": { text: "A provider needs a name and a model, and the console address must start with https://.", bad: true },
  "key-saved": { text: "Key stored in Cloudflare for that gateway. The hub never keeps or shows it." },
  "key-replaced": { text: "Key replaced in Cloudflare. Calls use the new key from now on." },
  "key-no-token": { text: "The gateway token (CF_GATEWAY_TOKEN) isn't set, so keys can't be stored from here yet. See Setup.", bad: true },
  "key-refused": { text: "Cloudflare refused: the gateway token needs AI Gateway Edit and Secrets Store Edit to store keys. Nothing changed.", bad: true },
  "key-failed": { text: "Cloudflare didn't store the key. Nothing changed; try again, or store it in Cloudflare's AI Gateway page.", bad: true },
  "key-bad": { text: "Paste the whole key (8 to 400 characters, no spaces) and pick a gateway.", bad: true },
  "job-cancelled": { text: "Job cancelled. Calls that hadn't started won't run." },
  "job-missing": { text: "That job isn't yours, or doesn't exist any more (answers are kept a day).", bad: true },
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

function keyNote(k: KeyStatus): string | null {
  if (k.known) return null;
  if (k.reason === "no-token") return "Key status isn't shown yet: add a Cloudflare API token with AI Gateway Read as the CF_GATEWAY_TOKEN secret (Setup). Add AI Gateway Edit and Secrets Store Edit to it to store or replace keys from these pages.";
  if (k.reason === "refused") return "Cloudflare refused the gateway token (CF_GATEWAY_TOKEN): it needs AI Gateway Read. See Setup.";
  return "Cloudflare didn't answer the key status request just now. Reload to try again.";
}

async function providersView(env: Env, doFetch: Fetch) {
  const [usage, keys, overrides, rows] = await Promise.all([
    usageToday2(env, doFetch),
    keyStatus(env, doFetch).catch((): KeyStatus => ({ known: false, reason: "failed" })),
    listLimitOverrides(env.DB),
    healthRows(env.DB, new Date(Date.now() - 86_400_000).toISOString()),
  ]);
  const limits = limitRows(withOverrides(DEFAULT_LIMITS, overrides), usage.today, usage.lastMinute);
  const health = summarize(rows, new Date(), usage.error ? null : limits);
  return { providers: summarizeProviders({ limits, health: health.providers, keys, neuronsToday: health.neuronsToday }), keys, analyticsError: usage.error };
}

async function overview(env: Env, doFetch: Fetch, user: User, routes: Route[]): Promise<Response> {
  const usage = await usageToday2(env, doFetch);
  const limits = withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB));
  const rows = limitRows(limits, usage.today, usage.lastMinute);
  const hubToday = [...usage.today.values()].reduce(
    (a, c) => ({ requests: a.requests + c.requests, tokens: a.tokens + c.tokens, errors: a.errors + c.errors }),
    { requests: 0, tokens: 0, errors: 0 },
  );
  const midnight = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const today = await activity(env.DB, { since: midnight, email: user.email });
  const apps = await listApps(env.DB, user.email);
  const health = summarize(await healthRows(env.DB, new Date(Date.now() - 86_400_000).toISOString()), new Date(), usage.error ? null : rows);
  return htmlResponse(
    overviewPage({
      user,
      rows,
      mine: await usageToday(env.DB, user.email),
      today: { calls: today.totals.calls, errors: today.totals.errors, p95: today.p95 },
      history: await usageHistory(env.DB, user.email),
      hubToday,
      analyticsError: usage.error,
      models: modelsFor(env, routes, user),
      apps: apps.length,
      setupGaps: setupGaps(env),
      health,
    }),
  );
}

const RANGES = { "1d": 1, "7d": 7, "30d": 30 } as const;

async function activityView(env: Env, user: User, url: URL, routes: Route[]): Promise<Response> {
  const range = (Object.keys(RANGES) as (keyof typeof RANGES)[]).find((r) => r === url.searchParams.get("range")) ?? "7d";
  const everyone = user.role === "admin" && url.searchParams.get("all") === "1";
  const apps = await listApps(env.DB, everyone ? null : user.email);
  const appParam = url.searchParams.get("app") || null;
  const app = appParam === "none" || apps.some((a) => a.id === appParam) ? appParam : null;
  const modelParam = url.searchParams.get("model") || null;
  const model = modelParam && routes.some((r) => r.name === modelParam) ? modelParam : null;
  const email = everyone ? normalizeEmail(url.searchParams.get("user")) : null;
  const filter: ActivityFilter = {
    since: new Date(Date.now() - RANGES[range] * 86_400_000).toISOString(),
    email: everyone ? email : user.email,
    appId: app,
    model,
    errorsOnly: url.searchParams.get("errors") === "1",
  };
  // Someone who isn't an admin sees their own calls, which include their apps' calls (apps belong to their owner).
  const act = await activity(env.DB, filter);
  const view: ActivityView = {
    range,
    scope: { everyone, app, model, errors: Boolean(filter.errorsOnly), email },
    apps: apps.map((a) => ({ id: a.id, name: a.name })),
    models: routes.map((r) => r.name),
  };
  return htmlResponse(activityPage(user, act, view));
}

function readAppForm(form: FormData, allowed: string[]): AppInput | null {
  const name = String(form.get("name") ?? "").trim().slice(0, 60);
  const raw = String(form.get("daily_requests") ?? "").trim();
  const daily = raw === "" ? NaN : Number(raw);
  if (!name || !Number.isInteger(daily) || daily < 1 || daily > 100_000) return null;
  const models = form
    .getAll("models")
    .map(String)
    .filter((m) => allowed.includes(m));
  return { name, description: String(form.get("description") ?? "").trim().slice(0, 200), daily_requests: daily, models: [...new Set(models)] };
}

/** The app named in a form, if this person may change it: its owner, or any admin. */
async function appFor(env: Env, user: User, id: string) {
  const app = await getApp(env.DB, id);
  if (!app) return null;
  return app.owner === user.email || user.role === "admin" ? app : null;
}

async function appsView(env: Env, user: User, url: URL, routes: Route[], newKey?: string, message?: Flash, status = 200): Promise<Response> {
  const everyone = user.role === "admin" && url.searchParams.get("all") === "1";
  const apps = await listApps(env.DB, everyone ? null : user.email);
  return htmlResponse(
    appsPage({
      user,
      apps,
      keys: await appKeys(env.DB, apps.map((a) => a.id)),
      models: modelsFor(env, routes, user),
      everyone,
      newKey,
      message: message ?? flashFrom(url),
    }),
    status,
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
      name: "Provider keys token (CF_GATEWAY_TOKEN)",
      state: has(env.CF_GATEWAY_TOKEN) ? "ok" : "warn",
      detail: has(env.CF_GATEWAY_TOKEN)
        ? "Set. The Providers page reads which keys are stored, and can store or replace a key if the token allows it."
        : "Optional. In Cloudflare: My Profile > API Tokens > Create Custom Token with Account > AI Gateway > Read (add AI Gateway Edit and Account > Secrets Store > Edit to manage keys from the Providers page), then add it to this Worker as a Secret named CF_GATEWAY_TOKEN.",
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
    const r = await chat(env, doFetch, { user, app: null, keyId: null, source: "selfcheck" }, { model: "hub-fast", messages: [{ role: "user", content: "Reply with the word ok." }], max_tokens: 300 });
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
  if (path === "/theme.js") return new Response(THEME_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" } });
  if (path === "/app.js") return new Response(APP_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" } });
  if (path === "/favicon.svg") return iconResponse(LOGO_SVG, "image/svg+xml");
  if (path === "/favicon.ico") return iconResponse(fromBase64(FAVICON_ICO_BASE64), "image/x-icon");
  if (path === "/apple-touch-icon.png") return iconResponse(fromBase64(APPLE_ICON_BASE64), "image/png");
  if (path === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });
  if (missingSecrets(env).length) return htmlResponse(lockedPage(), 503);
  if (path.startsWith("/v1/")) return handleApi(env, doFetch, request, url, path);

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

  const routes = await listRoutes(env.DB);
  if (path === "/" && request.method === "GET") return overview(env, doFetch, user, routes);
  if (path === "/connect" && request.method === "GET") return htmlResponse(connectPage(user, url.origin, routes, modelsFor(env, routes, user)));
  if (path === "/activity" && request.method === "GET") return activityView(env, user, url, routes);

  if (path === "/apps" && request.method === "GET") return appsView(env, user, url, routes);
  if (path === "/apps" && request.method === "POST") {
    const input = readAppForm(await request.formData(), modelsFor(env, routes, user));
    if (!input) return redirect("/apps?m=app-bad");
    const made = await createApp(env.DB, user.email, input);
    if ("error" in made) return appsView(env, user, url, routes, undefined, { text: made.error, bad: true }, 400);
    return redirect(`/apps?m=app-saved#${made.id}`);
  }
  if (path === "/apps/key" && request.method === "POST") {
    const form = await request.formData();
    const app = await appFor(env, user, String(form.get("app") ?? ""));
    if (!app) return redirect("/apps?m=app-missing");
    const name = String(form.get("name") ?? "").trim().slice(0, 40) || "key";
    // The key belongs to the app's owner, so an admin making one for someone's app makes it in the owner's name.
    const made = await createKey(env.DB, app.owner, name, app.id);
    const back = new URL(url);
    if (app.owner !== user.email) back.searchParams.set("all", "1");
    if ("error" in made) return appsView(env, user, back, routes, undefined, { text: made.error, bad: true }, 400);
    return appsView(env, user, back, routes, made.key);
  }
  if (path === "/apps/revoke-key" && request.method === "POST") {
    const id = String((await request.formData()).get("id") ?? "");
    await revokeKey(env.DB, user.email, id, user.role === "admin" ? null : user.email);
    return redirect("/apps?m=revoked");
  }
  if (path === "/apps/update" && request.method === "POST") {
    const form = await request.formData();
    const app = await appFor(env, user, String(form.get("app") ?? ""));
    if (!app) return redirect("/apps?m=app-missing");
    const owner = app.owner === user.email ? user : await getUser(env.DB, app.owner);
    const input = readAppForm(form, owner ? modelsFor(env, routes, owner) : []);
    if (!input) return redirect("/apps?m=app-bad");
    await updateApp(env.DB, user.email, app.id, { ...input, disabled: form.get("disabled") === "1" });
    return redirect(`/apps?m=app-saved${app.owner !== user.email ? "&all=1" : ""}#${app.id}`);
  }
  if (path === "/apps/remove" && request.method === "POST") {
    const app = await appFor(env, user, String((await request.formData()).get("app") ?? ""));
    if (!app) return redirect("/apps?m=app-missing");
    await removeApp(env.DB, user.email, app.id);
    return redirect(`/apps?m=app-removed${app.owner !== user.email ? "&all=1" : ""}`);
  }

  if (path === "/jobs" && request.method === "GET") {
    const everyone = user.role === "admin" && url.searchParams.get("all") === "1";
    const jobs = await listJobs(env.DB, { email: everyone ? null : user.email });
    const apps = await listApps(env.DB, everyone ? null : user.email);
    return htmlResponse(
      jobsPage({
        user,
        jobs,
        appNames: Object.fromEntries(apps.map((a) => [a.id, a.name])),
        everyone,
        queue: Boolean(env.JOBS_QUEUE),
        share: backgroundShare(env),
        origin: url.origin,
        message: flashFrom(url),
      }),
    );
  }
  if (path === "/jobs/cancel" && request.method === "POST") {
    const job = await getJob(env.DB, String((await request.formData()).get("id") ?? ""));
    if (!job || (job.email !== user.email && user.role !== "admin")) return redirect("/jobs?m=job-missing");
    await cancelJob(env.DB, job.id);
    return redirect(`/jobs/${job.id}?m=job-cancelled`);
  }
  if (path.startsWith("/jobs/job_") && request.method === "GET") {
    const job = await getJob(env.DB, path.slice("/jobs/".length));
    if (!job || (job.email !== user.email && user.role !== "admin")) return redirect("/jobs?m=job-missing");
    const app = job.app_id ? await getApp(env.DB, job.app_id) : null;
    return htmlResponse(jobPage(user, job, await jobCalls(env.DB, job.id), app?.name ?? (job.app_id ? job.app_id : null), flashFrom(url)));
  }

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
    const models = modelsFor(env, routes, user);
    if (request.method === "GET") return htmlResponse(playgroundPage(user, models, routes, { model: models[0] ?? "hub-fast", system: "", prompt: "" }));
    if (request.method === "POST") {
      const form = await request.formData();
      const model = String(form.get("model") ?? "");
      const system = String(form.get("system") ?? "").trim().slice(0, 2000);
      const prompt = String(form.get("prompt") ?? "").slice(0, 8000);
      if (!prompt.trim()) return htmlResponse(playgroundPage(user, models, routes, { model, system, prompt }, { ok: false, text: "Write a message first.", meta: "" }));
      const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }];
      const body: Record<string, unknown> = { model, messages, max_tokens: 2048 };
      if (model === "hub-json") body.response_format = { type: "json_object" };
      const started = Date.now();
      const result = await chat(env, doFetch, { user, app: null, keyId: null, source: "playground" }, body, routes);
      const b = result.body as any;
      const ok = result.status === 200;
      const text = ok
        ? String(b?.choices?.[0]?.message?.content || "(the model sent no text; it may have spent its length on reasoning. Try a shorter question.)")
        : String(b?.error?.message ?? `HTTP ${result.status}`);
      const meta = ok
        ? `${b?.model ?? model} · ${b?.usage?.prompt_tokens ?? "?"} tokens in, ${b?.usage?.completion_tokens ?? "?"} out · ${((Date.now() - started) / 1000).toFixed(1)} s`
        : `HTTP ${result.status}`;
      return htmlResponse(playgroundPage(user, models, routes, { model, system, prompt }, { ok, text, meta }));
    }
  }

  // Admins only from here.
  const adminPaths = ["/users", "/limits", "/status", "/providers"];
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

  if (path === "/providers" && request.method === "GET") {
    const v = await providersView(env, doFetch);
    const steps = allSteps();
    const isPrivateStep = (s: { provider: string; model: string }) => ROUTE_CHAINS["hub-private"]!.some(([p, m]) => p === s.provider && m === s.model);
    const [shared, priv] = await Promise.all([loadRooms(env, steps, false), loadRooms(env, steps.filter(isPrivateStep), true)]);
    return htmlResponse(providersPage(user, v.providers, { analyticsError: v.analyticsError, keyNote: keyNote(v.keys), rooms: { shared, private: priv } }, flashFrom(url)));
  }
  const provMatch = /^\/providers\/([a-z0-9._-]+)(\/key)?$/.exec(path);
  if (provMatch) {
    const slug = provMatch[1]!;
    if (provMatch[2] && request.method === "POST") {
      const form = await request.formData();
      const gateway = String(form.get("gateway") ?? "");
      const secret = String(form.get("secret") ?? "").trim();
      const known = PROVIDERS.some((p) => p.slug === slug && p.needsKey);
      if (!known || !keyGateways(env, slug).includes(gateway) || secret.length < 8 || secret.length > 400 || /\s/.test(secret)) {
        return redirect(`/providers/${slug}?m=key-bad`);
      }
      const outcome = await saveKey(env, doFetch, gateway, slug, secret);
      if (outcome === "saved" || outcome === "replaced") await audit(env.DB, user.email, `provider-key-${outcome}`, `${slug} on ${gateway}`);
      return redirect(`/providers/${slug}?m=key-${outcome}`);
    }
    if (!provMatch[2] && request.method === "GET") {
      const v = await providersView(env, doFetch);
      const p = v.providers.find((x) => x.slug === slug);
      if (!p) return htmlResponse(notFoundPage(user), 404);
      return htmlResponse(providerPage(user, p, { gateways: keyGateways(env, slug), canWrite: v.keys.known, keyNote: keyNote(v.keys) }, flashFrom(url)));
    }
  }
  if (path === "/limits" && request.method === "GET") {
    const rows = limitRows(withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB)), new Map(), new Map());
    return htmlResponse(limitsPage(user, routes, rows, flashFrom(url)));
  }
  if (path === "/limits" && request.method === "POST") {
    const form = await request.formData();
    const provider = String(form.get("provider") ?? "");
    const model = String(form.get("model") ?? "");
    const overrides = await listLimitOverrides(env.DB);
    const added = overrides.find((o) => o.extra === 1 && o.provider === provider && o.model === model);
    if (!DEFAULT_LIMITS.some((l) => l.provider === provider && l.model === model) && !added) return redirect("/limits");
    await saveLimitOverride(env.DB, user.email, {
      routes: added?.routes ?? null,
      console: added?.console ?? null,
      extra: added ? 1 : 0,
      provider,
      model,
      rpm: parseLimit(form.get("rpm")),
      rpd: parseLimit(form.get("rpd")),
      tpm: parseLimit(form.get("tpm")),
      tpd: parseLimit(form.get("tpd")),
      note: String(form.get("note") ?? "").trim().slice(0, 200) || null,
    });
    const back = String(form.get("back") ?? "");
    return redirect(/^\/providers\/[a-z0-9._-]+$/.test(back) ? `${back}?m=limit-saved` : "/limits?m=limit-saved");
  }
  if (path === "/limits/add" && request.method === "POST") {
    const form = await request.formData();
    const provider = String(form.get("provider") ?? "").trim().toLowerCase().slice(0, 40);
    const model = String(form.get("model") ?? "").trim().slice(0, 80);
    const consoleUrl = String(form.get("console") ?? "").trim().slice(0, 200);
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(provider) || !model || (consoleUrl && !/^https:\/\/[^\s"'<>]+$/.test(consoleUrl))) return redirect("/limits?m=provider-bad");
    if (DEFAULT_LIMITS.some((l) => l.provider === provider && l.model === model)) return redirect("/limits?m=limit-saved");
    const routesText = String(form.get("routes") ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter((r) => routes.some((x) => x.name === r))
      .join(",");
    await saveLimitOverride(env.DB, user.email, {
      provider,
      model,
      rpm: null,
      rpd: parseLimit(form.get("rpd")),
      tpm: null,
      tpd: parseLimit(form.get("tpd")),
      note: null,
      routes: routesText,
      console: consoleUrl || null,
      extra: 1,
    });
    return redirect("/limits?m=provider-added");
  }
  if (path === "/limits/route-add" && request.method === "POST") {
    const form = await request.formData();
    const r = await addRoute(env.DB, user.email, {
      name: String(form.get("name") ?? "").trim().toLowerCase(),
      private: form.get("private") === "1",
      label: String(form.get("label") ?? "").trim().slice(0, 80),
    });
    return redirect(`/limits?m=${r}`);
  }
  if (path === "/limits/route" && request.method === "POST") {
    const form = await request.formData();
    await setRouteEnabled(env.DB, user.email, String(form.get("name") ?? ""), form.get("enabled") === "1");
    return redirect("/limits?m=route-saved");
  }

  if (path === "/status" && request.method === "GET") return status(env, doFetch, user, false);
  if (path === "/status" && request.method === "POST") return status(env, doFetch, user, true);

  return htmlResponse(notFoundPage(user), 404);
}

export const DAILY_CRON = "17 3 * * *";

export default {
  /** Daily: drop call-log rows older than 30 days. Every 10 minutes: run due background-job calls and drop old jobs
   * (wrangler.jsonc triggers.crons). */
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    if (event.cron === DAILY_CRON) {
      const gone = await pruneLog(env.DB);
      await pruneRouter(env.DB);
      console.log(JSON.stringify({ evt: "hub.prune", rows: gone }));
      return;
    }
    const r = await sweep(env, fetch);
    if (r.ran || r.pruned) console.log(JSON.stringify({ evt: "hub.jobs.sweep", ...r }));
  },
  /** Background-job calls from the JOBS_QUEUE queue, one message per call. */
  async queue(batch: MessageBatch<{ call: string }>, env: Env): Promise<void> {
    await consume(batch, env, fetch);
  },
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
} satisfies ExportedHandler<Env, { call: string }>;
