// Using the hub: the OpenAI-style API for personal and app keys (/v1), and the shared call path the Playground and
// Setup pages use too. Every call checks the person's daily limit (and the app's), goes to the gateway with the
// server's token, is counted in D1 and written to the call log (no prompt or answer text), and leaves one line in
// the Worker's logs for Cloudflare's own log search.

import { capacity } from "./capacity.ts";
import type { Env, Fetch } from "./env.ts";
import type { App, Route, User } from "./db.ts";
import { appUsageToday, listRoutes, logRefused, ownerOfKey, recordCall, usageToday } from "./db.ts";
import { callGateway } from "./cloudflare.ts";
import { handleJobsApi } from "./jobs.ts";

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
  const record = async (status: number, servedBy: string | null, tin: number, tout: number, error: string | null) => {
    const ms = Math.max(1, Date.now() - started);
    await recordCall(env.DB, { ...base, served_by: servedBy, status, ms, tokens_in: tin, tokens_out: tout, error, stream });
    logLine({ user: user.email, app: app?.id ?? null, job, model, served_by: servedBy, status, ms, tokens_in: tin, tokens_out: tout, error });
  };

  let res: Response | null;
  try {
    res = await callGateway(env, doFetch, {
      model,
      private: route.private === 1,
      body,
      email: user.email,
      app: app?.id ?? null,
      tags: job ? `dashboard-${source},${job}` : `dashboard-${source}`,
      cacheTtl: route.private === 1 ? null : (caller.cacheTtl ?? null),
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

/** Which provider and model answered: the gateway names them in cf-aig-provider and cf-aig-model
 * ("groq" + "openai/gpt-oss-120b" -> "groq/openai/gpt-oss-120b"). Falls back to the model in the answer. */
export function answeredBy(headers: Headers, parsed?: any): string | null {
  const provider = headers.get("cf-aig-provider");
  const model = headers.get("cf-aig-model");
  if (provider && model) return `${provider}/${model}`.slice(0, 80);
  return typeof parsed?.model === "string" ? parsed.model.slice(0, 80) : null;
}

function apiError(status: number, type: string, message: string): HubResult {
  return { status, body: { error: { type, message } } };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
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
        headers: { "content-type": result.headers?.get("content-type") ?? "text/event-stream", "cache-control": "no-store" },
      });
    }
    return json(result.status, result.body);
  }
  return json(404, {
    error: { type: "not_found", message: "This hub serves GET /v1/models, GET /v1/usage, GET /v1/health, POST /v1/chat/completions and /v1/jobs (background jobs)." },
  });
}
