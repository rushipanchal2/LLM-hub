// The LLM providers behind the hub, one card each on the Providers page: who they are, whether the hub holds a key
// for them, what they served today against their free limits, and which hub models use them.
//
// Key status comes from Cloudflare's AI Gateway provider settings (the keys live there, in Cloudflare's Secrets
// Store, never in this dashboard's database). Reading it needs the optional CF_GATEWAY_TOKEN secret with AI Gateway
// Read; storing or replacing a key from the dashboard also needs AI Gateway Edit and Secrets Store Edit on the same
// token. A key typed into the dashboard goes straight to Cloudflare and is never logged, stored here or shown again.

import type { Env, Fetch } from "./env.ts";
import type { ProviderHealth } from "./health.ts";
import type { LimitRow } from "./limits.ts";

const API = "https://api.cloudflare.com/client/v4";
const api = (env: Env) => (env.CF_API_BASE || API).replace(/\/+$/, "");
const USER_AGENT = "llm-hub-dashboard/1.0";

export type ProviderKind = "free" | "credit" | "account" | "planned";

export type ProviderInfo = {
  slug: string; // Cloudflare's provider name (as analytics and the gateway call it)
  name: string;
  mark: string; // one or two letters for the card's tile
  hue: number; // tile colour (oklch hue)
  kind: ProviderKind; // free tier, prepaid/promo credit, same Cloudflare account (no key), or not set up yet
  about: string;
  needsKey: boolean;
  keysUrl?: string; // where the person makes or rotates a key on the provider's own site
  console?: string; // where the provider shows its own usage and limits
};

/** Built-in providers, in the order the page shows them. Names and marks are plain text tiles, not the companies'
 * logos. */
export const PROVIDERS: ProviderInfo[] = [
  {
    slug: "groq",
    name: "Groq",
    mark: "Gq",
    hue: 30,
    kind: "free",
    about: "Free plan: 100 calls a day for each of its 3 models. Keeps no API inputs by default, so it is the private route's first choice.",
    needsKey: true,
    keysUrl: "https://console.groq.com/keys",
    console: "https://console.groq.com/settings/limits",
  },
  {
    slug: "google-ai-studio",
    name: "Google Gemini",
    mark: "Ge",
    hue: 250,
    kind: "free",
    about: "Gemini API free tier through Google AI Studio. First choice on every shared route; never used for private data.",
    needsKey: true,
    keysUrl: "https://aistudio.google.com/apikey",
    console: "https://aistudio.google.com/rate-limit",
  },
  {
    slug: "workers-ai",
    name: "Cloudflare Workers AI",
    mark: "CF",
    hue: 55,
    kind: "account",
    about: "Open models on the hub's own Cloudflare account: no key, 10,000 free neurons a day shared by all of them.",
    needsKey: false,
    console: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
  },
  {
    slug: "cerebras",
    name: "Cerebras",
    mark: "Ce",
    hue: 15,
    kind: "credit",
    about: "Its free trial is a $5 credit that ends 30 days after it was granted, so the hub treats it as paid.",
    needsKey: true,
    keysUrl: "https://cloud.cerebras.ai",
    console: "https://cloud.cerebras.ai",
  },
  {
    slug: "custom-nebius",
    name: "Nebius Token Factory",
    mark: "Ne",
    hue: 160,
    kind: "credit",
    about: "Last backup on the shared routes, paid from a promo credit; past the credit it charges the card.",
    needsKey: true,
    keysUrl: "https://tokenfactory.nebius.com",
    console: "https://tokenfactory.nebius.com/project/rate-limits",
  },
  {
    slug: "oracle",
    name: "Own server (Oracle Cloud)",
    mark: "Or",
    hue: 300,
    kind: "planned",
    about: "The three small models on an Oracle Cloud free server. Not running yet, so no hub model uses it.",
    needsKey: false,
  },
];

/** The providers each hub model tries, in order: src/router.ts works through this list, trying the ones with room
 * first. The gateway routes (now only the fallback) are made from cloudflare.yaml and
 * config/config.yaml by scripts/cloudflare_gateway.py; tests/test_cloudflare_routes.py checks this copy matches them.
 * hub-embed is served by POST /v1/embeddings (src/cloudflare.ts EMBED_MODELS), not a gateway route. */
// ROUTE_CHAINS_JSON_START
export const ROUTE_CHAINS: Record<string, [string, string][]> = {"hub-fast": [["google-ai-studio", "gemini-3.5-flash-lite"], ["workers-ai", "@cf/zai-org/glm-4.7-flash"], ["cerebras", "gpt-oss-120b"], ["groq", "openai/gpt-oss-20b"], ["groq", "qwen/qwen3.8-27b"], ["groq", "openai/gpt-oss-120b"], ["google-ai-studio", "gemini-3.6-flash"], ["custom-nebius", "openai/gpt-oss-120b"]], "hub-json": [["google-ai-studio", "gemini-3.5-flash-lite"], ["cerebras", "gpt-oss-120b"], ["workers-ai", "@cf/zai-org/glm-4.7-flash"], ["groq", "openai/gpt-oss-20b"], ["groq", "qwen/qwen3.8-27b"], ["groq", "openai/gpt-oss-120b"], ["google-ai-studio", "gemini-3.6-flash"], ["custom-nebius", "openai/gpt-oss-120b"]], "hub-long": [["google-ai-studio", "gemini-3.6-flash"], ["cerebras", "gpt-oss-120b"], ["google-ai-studio", "gemini-3.5-flash-lite"], ["workers-ai", "@cf/zai-org/glm-4.7-flash"], ["groq", "openai/gpt-oss-20b"], ["groq", "qwen/qwen3.8-27b"], ["groq", "openai/gpt-oss-120b"], ["custom-nebius", "openai/gpt-oss-120b"]], "hub-tools": [["workers-ai", "@cf/ibm-granite/granite-4.0-h-micro"], ["groq", "openai/gpt-oss-20b"], ["groq", "qwen/qwen3.8-27b"], ["workers-ai", "@cf/zai-org/glm-4.7-flash"]], "hub-reason": [["workers-ai", "@cf/zai-org/glm-4.7-flash"], ["groq", "openai/gpt-oss-120b"], ["google-ai-studio", "gemini-3.6-flash"], ["groq", "qwen/qwen3.8-27b"]], "hub-private": [["groq", "openai/gpt-oss-120b"], ["groq", "qwen/qwen3.8-27b"], ["groq", "openai/gpt-oss-20b"], ["workers-ai", "@cf/zai-org/glm-4.7-flash"], ["cerebras", "gpt-oss-120b"], ["workers-ai", "@cf/openai/gpt-oss-20b"]]};
// ROUTE_CHAINS_JSON_END
export const EMBED_CHAINS: Record<string, [string, string][]> = { "hub-embed": [["workers-ai", "@cf/qwen/qwen3-embedding-0.6b"]] };

export function allChains(): Record<string, [string, string][]> {
  return { ...ROUTE_CHAINS, ...EMBED_CHAINS };
}

/** Where a provider sits in each hub model: "hub-fast" -> [2] means it is the route's 2nd try. */
export function routesFor(slug: string): { route: string; positions: number[]; models: string[]; of: number }[] {
  return Object.entries(allChains())
    .map(([route, chain]) => {
      const positions: number[] = [];
      const models: string[] = [];
      chain.forEach(([p, m], i) => {
        if (p === slug) {
          positions.push(i + 1);
          if (!models.includes(m)) models.push(m);
        }
      });
      return { route, positions, models, of: chain.length };
    })
    .filter((r) => r.positions.length > 0);
}

// ---------------------------------------------------------------- keys stored in the gateways

export type StoredKey = {
  gateway: string;
  provider: string;
  preview: string | null; // Cloudflare's own masked preview, e.g. "gsk_...ab12"; never the key
  modified: string | null;
  lastUsed: string | null; // a day, as Cloudflare reports it
};

export type KeyStatus = { known: true; keys: StoredKey[] } | { known: false; reason: string };

/** Reads which provider keys each gateway holds. Needs CF_GATEWAY_TOKEN (AI Gateway Read). Only masked previews,
 * dates and names come back; Cloudflare never returns a stored key. */
export async function keyStatus(env: Env, doFetch: Fetch): Promise<KeyStatus> {
  if (!env.CF_GATEWAY_TOKEN) return { known: false, reason: "no-token" };
  const keys: StoredKey[] = [];
  for (const gateway of [env.HUB_GATEWAY, env.HUB_PRIVATE_GATEWAY]) {
    const res = await doFetch(`${api(env)}/accounts/${env.CF_ACCOUNT_ID}/ai-gateway/gateways/${gateway}/provider_configs?per_page=100`, {
      headers: { authorization: `Bearer ${env.CF_GATEWAY_TOKEN}`, "user-agent": USER_AGENT },
    });
    if (res.status === 401 || res.status === 403) return { known: false, reason: "refused" };
    if (!res.ok) return { known: false, reason: `http-${res.status}` };
    const body = (await res.json()) as any;
    for (const c of body?.result ?? []) {
      keys.push({
        gateway,
        provider: String(c.provider_slug ?? ""),
        preview: typeof c.secret_preview === "string" ? maskPreview(c.secret_preview) : null,
        modified: c.modified_at ?? null,
        lastUsed: c.last_used_at ?? null,
      });
    }
  }
  return { known: true, keys };
}

/** Shows at most the last four characters of Cloudflare's preview, so a preview can never reveal more of a key. */
export function maskPreview(preview: string): string {
  const tail = preview.replace(/[^A-Za-z0-9]/g, "").slice(-4);
  return tail ? `••••${tail}` : "••••";
}

/** Stores or replaces the key for one provider on one gateway, through Cloudflare's API. The key is sent once, in the
 * request body, and nothing about it is kept or logged here. Returns a short outcome for the page. */
export async function saveKey(
  env: Env,
  doFetch: Fetch,
  gateway: string,
  provider: string,
  secret: string,
): Promise<"saved" | "replaced" | "no-token" | "refused" | "failed"> {
  if (!env.CF_GATEWAY_TOKEN) return "no-token";
  const base = `${api(env)}/accounts/${env.CF_ACCOUNT_ID}/ai-gateway/gateways/${gateway}/provider_configs`;
  const headers = { authorization: `Bearer ${env.CF_GATEWAY_TOKEN}`, "content-type": "application/json", "user-agent": USER_AGENT };
  const list = await doFetch(`${base}?per_page=100`, { headers });
  if (list.status === 401 || list.status === 403) return "refused";
  if (!list.ok) return "failed";
  const existing = (((await list.json()) as any)?.result ?? []).find((c: any) => c.provider_slug === provider && (c.alias ?? "default") === "default");
  const res = existing
    ? await doFetch(`${base}/${existing.id}`, { method: "PUT", headers, body: JSON.stringify({ secret }) })
    : await doFetch(base, { method: "POST", headers, body: JSON.stringify({ provider_slug: provider, alias: "default", default_config: true, secret }) });
  if (res.status === 401 || res.status === 403) return "refused";
  if (!res.ok) return "failed";
  return existing ? "replaced" : "saved";
}

// ---------------------------------------------------------------- one summary per provider

export type ProviderState = "working" | "no-key" | "failing" | "idle" | "near-limit" | "planned" | "unknown-key";

export type ProviderSummary = ProviderInfo & {
  state: ProviderState;
  stateText: string;
  models: string[]; // model ids the hub's routes use from this provider
  routes: { route: string; positions: number[]; models: string[]; of: number }[];
  limits: LimitRow[];
  requestsToday: number; // from Cloudflare's analytics (both gateways)
  tokensToday: number;
  errorsToday: number;
  usedShare: number | null; // the most-used model's share of its free daily limit
  health: ProviderHealth | null; // from the dashboard's own call log, last 24 hours
  keys: StoredKey[] | null; // null when key status can't be read
  neuronsToday?: number;
};

export function summarizeProviders(opts: {
  limits: LimitRow[];
  health: ProviderHealth[];
  keys: KeyStatus;
  neuronsToday: number;
  extra?: ProviderInfo[];
}): ProviderSummary[] {
  const catalog = [...PROVIDERS];
  // Providers an admin added on the Models & limits page get a plain card too.
  for (const l of opts.limits) {
    if (!catalog.some((p) => p.slug === l.provider)) {
      catalog.push({ slug: l.provider, name: l.provider, mark: l.provider.slice(0, 2).toUpperCase(), hue: 200, kind: "free", about: "Added on the Models & limits page.", needsKey: true, console: l.console || undefined });
    }
  }
  return catalog.map((p) => {
    const limits = opts.limits.filter((l) => l.provider === p.slug);
    const routes = routesFor(p.slug);
    const models = [...new Set([...routes.flatMap((r) => r.models), ...limits.map((l) => l.model)])];
    const requestsToday = limits.reduce((a, l) => a + l.today.requests, 0);
    const tokensToday = limits.reduce((a, l) => a + l.today.tokens, 0);
    const errorsToday = limits.reduce((a, l) => a + l.today.errors, 0);
    const shares = limits.map((l) => l.usedShare).filter((s): s is number => s !== null);
    const usedShare = p.slug === "workers-ai" ? Math.min(1, opts.neuronsToday / 10_000) : shares.length ? Math.max(...shares) : null;
    const health = opts.health.find((h) => h.provider === p.slug) ?? null;
    const keys = opts.keys.known ? opts.keys.keys.filter((k) => k.provider === p.slug) : null;

    let state: ProviderState;
    let stateText: string;
    if (p.kind === "planned") {
      state = "planned";
      stateText = "Not set up yet";
    } else if (p.needsKey && keys !== null && keys.length === 0) {
      state = "no-key";
      stateText = routes.length ? "No key stored: the gateway skips it" : "No key stored";
    } else if (requestsToday >= 5 && errorsToday / requestsToday >= 0.5) {
      state = "failing";
      stateText = `${errorsToday} of ${requestsToday} calls failed today`;
    } else if (usedShare !== null && usedShare >= 0.8) {
      state = "near-limit";
      stateText = `${Math.round(usedShare * 100)}% of today's free limit used`;
    } else if (requestsToday > 0 || (health?.answered ?? 0) > 0) {
      state = "working";
      stateText = health?.lastAnswer ? `Answering · last ${health.lastAnswer.slice(11, 16)} UTC` : "Answering";
    } else if (p.needsKey && keys === null) {
      state = "unknown-key";
      stateText = "No calls today";
    } else {
      state = "idle";
      stateText = "No calls today";
    }
    return {
      ...p,
      state,
      stateText,
      models,
      routes,
      limits,
      requestsToday,
      tokensToday,
      errorsToday,
      usedShare,
      health,
      keys,
      ...(p.slug === "workers-ai" ? { neuronsToday: opts.neuronsToday } : {}),
    };
  });
}

/** Gateways a key can be stored on for a provider: the shared one, and the private one only for providers the
 * private route uses. */
export function keyGateways(env: Env, slug: string): string[] {
  const out = [env.HUB_GATEWAY];
  if ((ROUTE_CHAINS["hub-private"] ?? []).some(([p]) => p === slug)) out.push(env.HUB_PRIVATE_GATEWAY);
  return out;
}
