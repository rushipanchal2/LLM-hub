// Using the hub: the OpenAI-style API for personal and app keys (/v1), and the shared call path the Playground and
// Setup pages use too. Every call checks the person's daily limit (and the app's), goes to the gateway with the
// server's token, is counted in D1 and written to the call log (no prompt or answer text), and leaves one line in
// the Worker's logs for Cloudflare's own log search.

import { capacity } from "./capacity.ts";
import type { Env, Fetch } from "./env.ts";
import type { App, Route, User } from "./db.ts";
import { appUsageToday, listRoutes, logRefused, ownerOfKey, recordCall, usageToday } from "./db.ts";
import { EMBED_MODELS, callEmbeddings, callGateway } from "./cloudflare.ts";
import { handleJobsApi } from "./jobs.ts";
import { hasChain, nameOf, noteUse, routeCall, triesText, type Attempt } from "./router.ts";

export const MAX_BODY_BYTES = 512 * 1024;

/** Routes this person (and app, if any) may call: enabled, private ones only with private access and a private token,
 * and for an app limited to some models, only those. */
export function modelsFor(env: Env, routes: Route[], user: User, app: App | null = null): string[] {
  const appModels = app?.models ? app.models.split(",").filter(Boolean) : null;
  return routes
    .filter((r) => r.enabled === 1)
    .filter((r) => !r.private || (user.private_access === 1 && Boolean(env.HUB_PRIVATE_TOKEN)))
    .filter((r) => !appModels || appModels.includes(r.name))
    .map((r) => r.name);
}

export type Caller = {
  user: User;
  app: App | null;
  keyId: string | null;
  source: "api" | "playground" | "selfcheck" | "job";
  /** What the call is for, as the app names it (X-Hub-Job), e.g. "course-draft". Logged and sent as gateway tags. */
  job?: string | null;
  /** Seconds the gateway may keep and reuse the answer (X-Hub-Cache-Ttl). Never on private routes. */
  cacheTtl?: number | null;
};

/** Cleans an app's X-Hub-Job header: lower case letters, digits, dashes and commas, at most 40 characters. */
export function cleanJob(value: string | null): string | null {
  const v = (value ?? "").toLowerCase().replace(/[^a-z0-9,-]/g, "").slice(0, 40);
  return v || null;
}

/** Reads an app's X-Hub-Cache-Ttl header: whole seconds from 1 to a day, else no cache. */
export function cleanCacheTtl(value: string | null): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 86_400) : null;
}
export type HubResult = { status: number; body: unknown; stream?: ReadableStream | null; headers?: Headers; servedBy?: string | null };

function logLine(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ evt: "hub.call", ...fields }));
}

export async function chat(env: Env, doFetch: Fetch, caller: Caller, body: Record<string, unknown>, routes?: Route[]): Promise<HubResult> {
  const { user, app, keyId, source } = caller;
  const job = caller.job ?? null;
  const model = String(body.model ?? "").replace(/^dynamic\//, "");
  const all = routes ?? (await listRoutes(env.DB));
  const allowed = modelsFor(env, all, user, app);
  const base = { email: user.email, app_id: app?.id ?? null, key_id: keyId, source, model: model.slice(0, 60), job };
  const refuse = async (status: number, type: string, message: string): Promise<HubResult> => {
    await logRefused(env.DB, { ...base, status, error: type });
    logLine({ user: user.email, app: app?.id ?? null, job, model, status, error: type });
    return apiError(status, type, message);
  };

  if (!allowed.includes(model)) {
    return refuse(403, "model_not_allowed", `Model "${model}" isn't open to ${app ? "this app" : "you"}. Ask for one of: ${allowed.join(", ") || "none"}.`);
  }
  if (EMBED_MODELS[model]) return apiError(400, "bad_request", `"${model}" makes embeddings: send it to POST /v1/embeddings.`);
  if (!Array.isArray(body.messages) || body.messages.length === 0) return apiError(400, "bad_request", "messages must be a non-empty list.");

  const used = await usageToday(env.DB, user.email);
  if (used.requests >= user.daily_requests) {
    return refuse(429, "daily_limit", `You've used your ${user.daily_requests} calls for today (UTC). It starts again at 00:00 UTC.`);
  }
  if (app) {
    const appUsed = await appUsageToday(env.DB, app.id);
    if (appUsed.requests >= app.daily_requests) {
      return refuse(429, "app_daily_limit", `The app "${app.name}" has used its ${app.daily_requests} calls for today (UTC). It starts again at 00:00 UTC.`);
    }
  }

  const route = all.find((r) => r.name === model)!;
  const stream = body.stream === true;
  const started = Date.now();
  let tries: string | null = null;
  const record = async (status: number, servedBy: string | null, tin: number, tout: number, error: string | null) => {
    const ms = Math.max(1, Date.now() - started);
    await recordCall(env.DB, { ...base, served_by: servedBy, status, ms, tokens_in: tin, tokens_out: tout, error, stream, tries });
    logLine({ user: user.email, app: app?.id ?? null, job, model, served_by: servedBy, status, ms, tokens_in: tin, tokens_out: tout, error });
  };

  const tags = job ? `dashboard-${source},${job}` : `dashboard-${source}`;
  const cacheTtl = route.private === 1 ? null : (caller.cacheTtl ?? null);
  if (hasChain(model) && (route.private === 1 ? env.HUB_PRIVATE_TOKEN : env.HUB_TOKEN)) {
    const r = await routeCall(env, doFetch, { route: model, private: route.private === 1, body, email: user.email, app: app?.id ?? null, tags, cacheTtl });
    tries = triesText(r.attempts);
    const headers = (servedBy: string | null, retryAfter: number | null = null) => hubHeaders(servedBy, r.attempts, retryAfter);
    if (r.kind === "stream") {
      // A stream's tokens aren't counted here; the call and the time to the first byte are.
      const servedBy = nameOf(r.step).slice(0, 80);
      await record(200, servedBy, 0, 0, null);
      const h = headers(servedBy);
      h.set("content-type", r.res.headers.get("content-type") ?? "text/event-stream");
      return { status: 200, body: null, stream: r.res.body, headers: h, servedBy };
    }
    if (r.kind === "answer") {
      const servedBy = nameOf(r.step).slice(0, 80);
      await record(200, servedBy, Number(r.parsed?.usage?.prompt_tokens ?? 0) || 0, Number(r.parsed?.usage?.completion_tokens ?? 0) || 0, null);
      return { status: 200, body: r.parsed, servedBy, headers: headers(servedBy) };
    }
    if (r.kind === "failed") {
      await record(r.status, null, 0, 0, r.type);
      return { ...apiError(r.status, r.type, r.message), headers: headers(null, r.retryAfter) };
    }
    // The gateway refused the hub's token at the new address: use Cloudflare's own route, as before 2026-12-28.
    console.error(JSON.stringify({ evt: "hub.router.old_route", model }));
    tries = "the gateway refused the hub's token at the new address; used Cloudflare's own route";
  }

  let res: Response | null;
  try {
    res = await callGateway(env, doFetch, {
      model,
      private: route.private === 1,
      body: { ...body, seed: undefined }, // one body for every provider in the route, and Gemini refuses seed
      email: user.email,
      app: app?.id ?? null,
      tags,
      cacheTtl,
    });
  } catch {
    await record(502, null, 0, 0, "gateway_unreachable");
    return apiError(502, "gateway_unreachable", "The hub's gateway didn't answer. Try again shortly.");
  }
  if (!res) return refuse(503, "not_configured", `The hub has no gateway token for "${model}" yet.`);

  if (stream && res.ok) {
    // A stream's tokens aren't counted here; the call and the time to the first byte are.
    await record(res.status, answeredBy(res.headers), 0, 0, null);
    return { status: res.status, body: null, stream: res.body, headers: res.headers };
  }

  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: { type: "gateway_error", message: text.slice(0, 300) } };
  }
  const errorType = res.ok ? null : String(parsed?.error?.type ?? parsed?.error?.code ?? `http_${res.status}`).slice(0, 40);
  const servedBy = res.ok ? answeredBy(res.headers, parsed) : null;
  await record(
    res.status,
    servedBy,
    Number(parsed?.usage?.prompt_tokens ?? 0) || 0,
    Number(parsed?.usage?.completion_tokens ?? 0) || 0,
    errorType,
  );
  return { status: res.status, body: parsed, servedBy };
}

/** What the caller can see about how a call went: who answered, how many were tried, and when to come back. */
function hubHeaders(servedBy: string | null, attempts: Attempt[], retryAfter: number | null): Headers {
  const h = new Headers({ "x-hub-tried": String(attempts.length) });
  if (servedBy) h.set("x-hub-served-by", servedBy);
  if (retryAfter) h.set("retry-after", String(retryAfter));
  return h;
}

export const MAX_EMBED_INPUTS = 100;

/** One embeddings call: the same model, limit and logging rules as chat, one call counted per request. Answers in
 * OpenAI's shape: { object: "list", data: [{ index, embedding }], model, usage }. */
export async function embed(env: Env, doFetch: Fetch, caller: Caller, body: Record<string, unknown>, routes?: Route[]): Promise<HubResult> {
  const { user, app, keyId, source } = caller;
  const job = caller.job ?? null;
  const model = String(body.model ?? "hub-embed");
  const all = routes ?? (await listRoutes(env.DB));
  const allowed = modelsFor(env, all, user, app).filter((m) => EMBED_MODELS[m]);
  const base = { email: user.email, app_id: app?.id ?? null, key_id: keyId, source, model: model.slice(0, 60), job };
  const refuse = async (status: number, type: string, message: string): Promise<HubResult> => {
    await logRefused(env.DB, { ...base, status, error: type });
    logLine({ user: user.email, app: app?.id ?? null, job, model, status, error: type });
    return apiError(status, type, message);
  };
  if (!allowed.includes(model)) {
    return refuse(403, "model_not_allowed", `Embedding model "${model}" isn't open to ${app ? "this app" : "you"}. Ask for one of: ${allowed.join(", ") || "none"}.`);
  }
  const input = typeof body.input === "string" ? [body.input] : body.input;
  if (!Array.isArray(input) || input.length === 0 || !input.every((t) => typeof t === "string" && t.length > 0)) {
    return apiError(400, "bad_request", "input must be a text or a non-empty list of texts.");
  }
  if (input.length > MAX_EMBED_INPUTS) return apiError(400, "bad_request", `Send at most ${MAX_EMBED_INPUTS} texts in one call.`);

  const used = await usageToday(env.DB, user.email);
  if (used.requests >= user.daily_requests) {
    return refuse(429, "daily_limit", `You've used your ${user.daily_requests} calls for today (UTC). It starts again at 00:00 UTC.`);
  }
  if (app) {
    const appUsed = await appUsageToday(env.DB, app.id);
    if (appUsed.requests >= app.daily_requests) {
      return refuse(429, "app_daily_limit", `The app "${app.name}" has used its ${app.daily_requests} calls for today (UTC). It starts again at 00:00 UTC.`);
    }
  }

  const target = EMBED_MODELS[model];
  const started = Date.now();
  const record = async (status: number, servedBy: string | null, tin: number, error: string | null) => {
    const ms = Math.max(1, Date.now() - started);
    await recordCall(env.DB, { ...base, served_by: servedBy, status, ms, tokens_in: tin, tokens_out: 0, error, stream: false });
    logLine({ user: user.email, app: app?.id ?? null, job, model, served_by: servedBy, status, ms, tokens_in: tin, error });
  };
  let res: Response | null;
  try {
    res = await callEmbeddings(env, doFetch, {
      model: target.model,
      input: input as string[],
      email: user.email,
      app: app?.id ?? null,
      tags: job ? `dashboard-${source},${job}` : `dashboard-${source}`,
    });
  } catch {
    await record(502, null, 0, "gateway_unreachable");
    return apiError(502, "gateway_unreachable", "The hub's gateway didn't answer. Try again shortly.");
  }
  if (!res) return refuse(503, "not_configured", `The hub has no gateway token for "${model}" yet.`);
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: { type: "gateway_error", message: text.slice(0, 300) } };
  }
  if (!res.ok) {
    const errorType = String(parsed?.error?.type ?? parsed?.error?.code ?? parsed?.errors?.[0]?.code ?? `http_${res.status}`).slice(0, 40);
    await record(res.status, null, 0, errorType);
    return { status: res.status, body: parsed?.error ? parsed : { error: { type: errorType, message: text.slice(0, 300) } } };
  }
  // Workers AI gives no token count for embeddings; about four characters a token is close enough for the log.
  const tokens = Number(parsed?.usage?.prompt_tokens ?? 0) || Math.ceil((input as string[]).join(" ").length / 4);
  const data = (Array.isArray(parsed?.data) ? parsed.data : []).map((row: any, i: number) => ({ object: "embedding", index: row.index ?? i, embedding: row.embedding }));
  await record(res.status, `${target.provider}/${target.model}`, tokens, null);
  await noteUse(env.DB, target, true, tokens, 0); // its neurons count against the same free day
  return {
    status: 200,
    body: { object: "list", data, model, usage: { prompt_tokens: tokens, total_tokens: tokens } },
    servedBy: `${target.provider}/${target.model}`,
  };
}

/** Which provider and model answered: the gateway names them in cf-aig-provider and cf-aig-model
 * ("groq" + "openai/gpt-oss-120b" -> "groq/openai/gpt-oss-120b"). Falls back to the model in the answer. */
export function answeredBy(headers: Headers, parsed?: any): string | null {
  const provider = headers.get("cf-aig-provider");
  const model = headers.get("cf-aig-model");
  if (provider && model) return `${provider}/${model}`.slice(0, 80);
  if (typeof parsed?.model !== "string") return null;
  // Workers AI answers without the provider headers; its model names start with @cf/.
  return (parsed.model.startsWith("@cf/") ? `workers-ai/${parsed.model}` : parsed.model).slice(0, 80);
}

function apiError(status: number, type: string, message: string): HubResult {
  return { status, body: { error: { type, message } } };
}

function json(status: number, body: unknown, extra?: Headers): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const k of ["x-hub-served-by", "x-hub-tried", "retry-after"]) {
    const v = extra?.get(k);
    if (v) headers.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/** The /v1 API for apps and scripts: Authorization: Bearer hubk_... (a personal or an app key). No CORS headers on
 * purpose: keys belong on servers, not in web pages, so browsers on other sites can't call it. */
export async function handleApi(env: Env, doFetch: Fetch, request: Request, url: URL, path: string): Promise<Response> {
  if (path === "/v1/health" && request.method === "GET") {
    return json(200, { ok: true, service: "llm-hub", gateway_token: Boolean(env.HUB_TOKEN), time: new Date().toISOString() });
  }

  const auth = request.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const owner = key ? await ownerOfKey(env.DB, key) : null;
  if (!owner) return json(401, { error: { type: "unauthorized", message: "Send a live hub key as Authorization: Bearer hubk_..." } });
  const routes = await listRoutes(env.DB);

  if (path === "/v1/models" && request.method === "GET") {
    const open = modelsFor(env, routes, owner.user, owner.app);
    return json(200, {
      object: "list",
      data: open.map((id) => ({ id, object: "model", owned_by: "llm-hub", description: routes.find((r) => r.name === id)?.label ?? "" })),
    });
  }
  if (path === "/v1/usage" && request.method === "GET") {
    const mine = await usageToday(env.DB, owner.user.email);
    const out: Record<string, unknown> = {
      day: new Date().toISOString().slice(0, 10),
      resets_at: "00:00 UTC",
      person: { email: owner.user.email, used: mine.requests, limit: owner.user.daily_requests, left: Math.max(0, owner.user.daily_requests - mine.requests) },
    };
    if (owner.app) {
      const a = await appUsageToday(env.DB, owner.app.id);
      out.app = { id: owner.app.id, name: owner.app.name, used: a.requests, limit: owner.app.daily_requests, left: Math.max(0, owner.app.daily_requests - a.requests) };
    }
    return json(200, out);
  }
  if (path === "/v1/capacity" && request.method === "GET") return json(200, await capacity(env, doFetch, owner.user, owner.app));
  if (path === "/v1/jobs" || path.startsWith("/v1/jobs/")) return handleJobsApi(env, request, path, owner, routes);
  if (path === "/v1/embeddings" && request.method === "POST") {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: { type: "too_large", message: "Request body is over 512 KB." } });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: { type: "bad_request", message: "Body must be JSON." } });
    }
    const caller: Caller = { user: owner.user, app: owner.app, keyId: owner.keyId, source: "api", job: cleanJob(request.headers.get("x-hub-job")) };
    const result = await embed(env, doFetch, caller, body, routes);
    return json(result.status, result.body);
  }
  if (path === "/v1/chat/completions" && request.method === "POST") {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) return json(413, { error: { type: "too_large", message: "Request body is over 512 KB." } });
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: { type: "too_large", message: "Request body is over 512 KB." } });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: { type: "bad_request", message: "Body must be JSON." } });
    }
    const caller: Caller = {
      user: owner.user,
      app: owner.app,
      keyId: owner.keyId,
      source: "api",
      job: cleanJob(request.headers.get("x-hub-job")),
      cacheTtl: cleanCacheTtl(request.headers.get("x-hub-cache-ttl")),
    };
    const result = await chat(env, doFetch, caller, body, routes);
    if (result.stream) {
      return new Response(result.stream, {
        status: result.status,
        headers: {
          "content-type": result.headers?.get("content-type") ?? "text/event-stream",
          "cache-control": "no-store",
          ...(result.servedBy ? { "x-hub-served-by": result.servedBy } : {}),
        },
      });
    }
    return json(result.status, result.body, result.headers);
  }
  return json(404, {
    error: { type: "not_found", message: "This hub serves GET /v1/models, GET /v1/usage, GET /v1/health, POST /v1/chat/completions, POST /v1/embeddings and /v1/jobs (background jobs)." },
  });
}
