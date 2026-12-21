// Using the hub through the dashboard: an OpenAI-style API for personal keys (/v1), and the shared call path the
// Playground page uses too. Every call checks the user's daily allowance, goes to the gateway with the server's
// token, and is counted against the user in D1.

import type { Env, Fetch } from "./env.ts";
import { ROUTES } from "./env.ts";
import type { User } from "./db.ts";
import { recordUsage, usageToday, userForKey } from "./db.ts";
import { callGateway } from "./cloudflare.ts";

const MAX_BODY_BYTES = 512 * 1024;

export function modelsFor(env: Env, user: User): string[] {
  return Object.entries(ROUTES)
    .filter(([, r]) => !r.private || (user.private_access === 1 && Boolean(env.HUB_PRIVATE_TOKEN)))
    .map(([name]) => name);
}

export type HubResult = { status: number; body: unknown; stream?: ReadableStream | null; headers?: Headers };

export async function chatForUser(env: Env, doFetch: Fetch, user: User, body: Record<string, unknown>, tags: string): Promise<HubResult> {
  const model = String(body.model ?? "").replace(/^dynamic\//, "");
  if (!modelsFor(env, user).includes(model)) {
    return apiError(403, "model_not_allowed", `Model "${model}" isn't open to you. Ask for one of: ${modelsFor(env, user).join(", ")}.`);
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return apiError(400, "bad_request", "messages must be a non-empty list.");

  const used = await usageToday(env.DB, user.email);
  if (used.requests >= user.daily_requests) {
    return apiError(429, "daily_limit", `You've used your ${user.daily_requests} calls for today (UTC). It starts again at 00:00 UTC.`);
  }

  const stream = body.stream === true;
  let res: Response | null;
  try {
    res = await callGateway(env, doFetch, { model, body, email: user.email, tags });
  } catch (e) {
    await recordUsage(env.DB, user.email, { tokens_in: 0, tokens_out: 0, error: true });
    return apiError(502, "gateway_unreachable", "The hub's gateway didn't answer. Try again shortly.");
  }
  if (!res) return apiError(403, "model_not_allowed", `Model "${model}" isn't set up on this dashboard.`);

  if (stream && res.ok) {
    // Tokens in a stream aren't counted here; the call is.
    await recordUsage(env.DB, user.email, { tokens_in: 0, tokens_out: 0, error: false });
    return { status: res.status, body: null, stream: res.body, headers: res.headers };
  }

  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { error: { type: "gateway_error", message: text.slice(0, 300) } };
  }
  await recordUsage(env.DB, user.email, {
    tokens_in: Number(parsed?.usage?.prompt_tokens ?? 0) || 0,
    tokens_out: Number(parsed?.usage?.completion_tokens ?? 0) || 0,
    error: !res.ok,
  });
  return { status: res.status, body: parsed };
}

function apiError(status: number, type: string, message: string): HubResult {
  return { status, body: { error: { type, message } } };
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...extra } });
}

/** /v1/models and /v1/chat/completions, for apps and scripts with a personal key (Authorization: Bearer hubk_...). */
export async function handleApi(env: Env, doFetch: Fetch, request: Request, url: URL): Promise<Response> {
  const auth = request.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const user = key ? await userForKey(env.DB, key) : null;
  if (!user) return json(401, { error: { type: "unauthorized", message: "Send a live dashboard key as Authorization: Bearer hubk_..." } });

  if (url.pathname === "/v1/models" && request.method === "GET") {
    return json(200, { object: "list", data: modelsFor(env, user).map((id) => ({ id, object: "model", owned_by: "llm-hub" })) });
  }
  if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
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
    const result = await chatForUser(env, doFetch, user, body, "dashboard-key");
    if (result.stream) {
      return new Response(result.stream, {
        status: result.status,
        headers: { "content-type": result.headers?.get("content-type") ?? "text/event-stream", "cache-control": "no-store" },
      });
    }
    return json(result.status, result.body);
  }
  return json(404, { error: { type: "not_found", message: "This dashboard serves GET /v1/models and POST /v1/chat/completions." } });
}
