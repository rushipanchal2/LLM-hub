// Calls to Cloudflare: usage numbers from the GraphQL Analytics API, and chat calls through the AI Gateway routes.

import type { Env, Fetch } from "./env.ts";
import type { UsageGroup } from "./limits.ts";

const API = "https://api.cloudflare.com/client/v4";
const api = (env: Env) => (env.CF_API_BASE || API).replace(/\/+$/, "");
const USER_AGENT = "llm-hub-dashboard/1.0"; // Cloudflare can turn away default user agents (error 1010)

const USAGE_QUERY = `query ($account: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    aiGatewayRequestsAdaptiveGroups(limit: 500, filter: { datetime_geq: $start, datetime_leq: $end }) {
      count
      sum { tokensIn tokensOut erroredRequests }
      dimensions { gateway provider model }
    }
  } }
}`;

/** Request counts and tokens per gateway, provider and model between two times. Counts are sampled by Cloudflare,
 * so small differences from the providers' own counters are normal. */
export async function gatewayUsage(env: Env, doFetch: Fetch, start: Date, end: Date): Promise<UsageGroup[]> {
  if (!env.CF_ANALYTICS_TOKEN) throw new Error("the CF_ANALYTICS_TOKEN secret isn't set yet");
  const res = await doFetch(`${api(env)}/graphql`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify({
      query: USAGE_QUERY,
      variables: { account: env.CF_ACCOUNT_ID, start: start.toISOString(), end: end.toISOString() },
    }),
  });
  if (res.status === 401 || res.status === 403) throw new Error("Cloudflare refused the analytics token (it needs Account Analytics: Read)");
  if (!res.ok) throw new Error(`Cloudflare analytics HTTP ${res.status}`);
  const body = (await res.json()) as any;
  if (body?.errors?.length) throw new Error(`Cloudflare analytics: ${String(body.errors[0]?.message ?? "error").slice(0, 200)}`);
  const groups = body?.data?.viewer?.accounts?.[0]?.aiGatewayRequestsAdaptiveGroups ?? [];
  const wanted = new Set([env.HUB_GATEWAY, env.HUB_PRIVATE_GATEWAY]);
  return (groups as UsageGroup[]).filter((g) => wanted.has(g.dimensions.gateway));
}

export type GatewayCall = { model: string; private: boolean; body: Record<string, unknown>; email: string; app: string | null; tags: string; cacheTtl?: number | null };

/** Sends one chat call to the route for `model` on its gateway, with the server's gateway token. Returns Cloudflare's
 * response as it came, or null when this dashboard has no token for that gateway. */
export async function callGateway(env: Env, doFetch: Fetch, call: GatewayCall): Promise<Response | null> {
  const token = call.private ? env.HUB_PRIVATE_TOKEN : env.HUB_TOKEN;
  if (!token) return null;
  const gateway = call.private ? env.HUB_PRIVATE_GATEWAY : env.HUB_GATEWAY;
  return doFetch(`${api(env)}/accounts/${env.CF_ACCOUNT_ID}/ai/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      "cf-aig-gateway-id": gateway,
      "cf-aig-collect-log-payload": "false", // keep prompt and answer text out of Cloudflare's logs
      // The answer cache only when the app asked for it and the route isn't private.
      ...(call.cacheTtl && !call.private ? { "cf-aig-cache-ttl": String(call.cacheTtl) } : { "cf-aig-skip-cache": "true" }),
      "cf-aig-metadata": JSON.stringify({ user: call.email, app: call.app ?? "none", tags: call.tags }),
    },
    body: JSON.stringify({ ...call.body, model: `dynamic/${call.model}` }),
  });
}
