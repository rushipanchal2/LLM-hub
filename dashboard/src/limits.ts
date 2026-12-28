// Provider free-tier limits and how much of them the hub used today.
//
// No provider offers an API that says "this much is left": Gemini shows its limits only in AI Studio, Cerebras lists
// none in its headers docs, and Groq's remaining-limit headers don't come back through the gateway. So "left" here is
// the provider's published limit minus what Cloudflare's analytics counted through both gateways. Calls made with the
// same provider keys outside the gateway are not counted. Admins can correct a limit on the Platforms page when a
// provider changes it, and add rows for new providers there.

import type { LimitOverride } from "./db.ts";
import { allChains } from "./providers.ts";

export type Limit = {
  provider: string; // Cloudflare's provider name, as analytics reports it
  model: string; // model id, as analytics reports it
  routes: string[]; // hub model names that use it
  rpm: number | null;
  rpd: number | null;
  tpm: number | null;
  tpd: number | null;
  resets: string; // when the daily numbers start again, per the provider
  source: string; // where the numbers come from
  console: string; // where to see the provider's own numbers
  note: string;
  edited?: { by: string; at: string };
  added?: boolean; // added by an admin, not built in
};

/** The hub models whose route holds this provider model, read from the routes so the two can't drift apart. */
const usedBy = (provider: string, model: string): string[] =>
  Object.entries(allChains())
    .filter(([, chain]) => chain.some(([p, m]) => p === provider && m === model))
    .map(([route]) => route);

/** Free-tier limits for the models in config/config.yaml, from the providers' pages (last read 2026-12-28). The router
 * (src/router.ts) skips a model that has reached them, so a wrong number here costs calls: correct it on the page. */
const LIMITS: Omit<Limit, "routes">[] = [
  {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    rpm: 10,
    rpd: 100,
    tpm: 8_000,
    tpd: 200_000,
    resets: "rolling",
    source: "https://console.groq.com/docs/rate-limits",
    console: "https://console.groq.com/settings/limits",
    note: "Groq's free plan, read 2026-12-27: 100 calls and 200K tokens a day. Kept for hub-private; shared routes use it last.",
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-20b",
    rpm: 10,
    rpd: 100,
    tpm: 8_000,
    tpd: 200_000,
    resets: "rolling",
    source: "https://console.groq.com/docs/rate-limits",
    console: "https://console.groq.com/settings/limits",
    note: "Groq's free plan, read 2026-12-27: 100 calls and 200K tokens a day. Each model has its own 100: on 2026-12-27 all three answered 100 or more.",
  },
  {
    provider: "groq",
    model: "qwen/qwen3.8-27b",
    rpm: 10,
    rpd: 100,
    tpm: 8_000,
    tpd: 200_000,
    resets: "rolling",
    source: "https://console.groq.com/docs/rate-limits",
    console: "https://console.groq.com/settings/limits",
    note: "Groq's free plan, read 2026-12-27: 100 calls and 200K tokens a day. Each model has its own 100: on 2026-12-27 all three answered 100 or more.",
  },
  {
    provider: "cerebras",
    model: "gpt-oss-120b",
    rpm: 5,
    rpd: null,
    tpm: 30_000,
    tpd: 1_000_000,
    resets: "rolling",
    source: "https://inference-docs.cerebras.ai/support/rate-limits",
    console: "https://cloud.cerebras.ai",
    note: "Free trial: these limits hold while the $5 trial credit lasts. 30K tokens a minute uncached, 1M an hour. The credit ends 30 days after it was granted; then the hub gets errors here and moves on.",
  },
  {
    provider: "workers-ai",
    model: "@cf/openai/gpt-oss-20b",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "00:00 UTC",
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    console: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    note: "OpenAI's open gpt-oss-20b, the last resort of hub-private. About 18,200 neurons per 1M tokens in and 27,300 per 1M out. All Workers AI models share the account's 10,000 free neurons a day. On the Free plan calls past that fail until 00:00 UTC; nothing is charged.",
  },
  {
    provider: "workers-ai",
    model: "@cf/ibm-granite/granite-4.0-h-micro",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "00:00 UTC",
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    console: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    note: "IBM Granite 4.0 Micro, tool calling. About 1,500 neurons per 1M tokens in and 10,200 per 1M out, so a 1,000 in / 200 out step costs about 3.6 neurons. All Workers AI models share the account's 10,000 free neurons a day. On the Free plan calls past that fail until 00:00 UTC; nothing is charged.",
  },
  {
    provider: "workers-ai",
    model: "@cf/zai-org/glm-4.7-flash",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "00:00 UTC",
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    console: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    note: "Z.ai GLM-4.7-Flash. About 5,500 neurons per 1M tokens in and 36,400 per 1M out, so a help desk answer (800 in, 250 out) costs about 13 neurons. The hub turns its thinking off unless the app asks for it. All Workers AI models share the account's 10,000 free neurons a day. On the Free plan calls past that fail until 00:00 UTC; nothing is charged.",
  },
  {
    provider: "workers-ai",
    model: "@cf/qwen/qwen3-embedding-0.6b",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "00:00 UTC",
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    console: "https://dash.cloudflare.com/?to=/:account/ai/workers-ai",
    note: "Qwen3 Embedding 0.6B for POST /v1/embeddings, 1024 numbers per text. About 1,100 neurons per 1M tokens, so embedding a 2,000-word lesson costs about 3 neurons. All Workers AI models share the account's 10,000 free neurons a day. On the Free plan calls past that fail until 00:00 UTC; nothing is charged.",
  },
  {
    provider: "custom-nebius",
    model: "openai/gpt-oss-120b",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "per minute, scaled by Nebius",
    source: "https://docs.tokenfactory.nebius.com/ai-models-inference/rate-limits",
    console: "https://tokenfactory.nebius.com/project/rate-limits",
    note: "Nebius Token Factory, added as a custom provider. Not free: paid from the $25 promo credit at $0.15 in / $0.60 out per 1M tokens, so every route tries it last. Once the credit is used up, Nebius charges the card on its billing account. Spend estimate under Provider health.",
  },
  {
    provider: "google-ai-studio",
    model: "gemini-3.5-flash-lite",
    rpm: 15,
    rpd: 500,
    tpm: 250_000,
    tpd: null,
    resets: "midnight Pacific time",
    source: "https://aistudio.google.com/docs/rate-limits",
    console: "https://aistudio.google.com/rate-limit",
    note: "Google shows free limits only in AI Studio. 15 a minute and 500 a day are what others measured in September and December 2026: copy in your own numbers from AI Studio if they differ.",
  },
  {
    provider: "google-ai-studio",
    model: "gemini-3.6-flash",
    rpm: 5,
    rpd: 20,
    tpm: 250_000,
    tpd: null,
    resets: "midnight Pacific time",
    source: "https://aistudio.google.com/docs/rate-limits",
    console: "https://aistudio.google.com/rate-limit",
    note: "Google shows free limits only in AI Studio. 5 a minute and 20 a day are what others measured in September and December 2026: copy in your own numbers from AI Studio if they differ. Often answers that it is too busy.",
  },
  {
    provider: "google-ai-studio",
    model: "gemini-embedding-001",
    rpm: null,
    rpd: null,
    tpm: null,
    tpd: null,
    resets: "midnight Pacific time",
    source: "https://aistudio.google.com/docs/rate-limits",
    console: "https://aistudio.google.com/rate-limit",
    note: "Google shows free limits only in AI Studio. Copy them in on the Platforms page.",
  },
];

export const DEFAULT_LIMITS: Limit[] = LIMITS.map((l) => ({ ...l, routes: usedBy(l.provider, l.model) }));

export function withOverrides(defaults: Limit[], overrides: LimitOverride[]): Limit[] {
  const builtIn = defaults.map((d) => {
    const o = overrides.find((x) => x.provider === d.provider && x.model === d.model);
    if (!o) return d;
    return {
      ...d,
      rpm: o.rpm,
      rpd: o.rpd,
      tpm: o.tpm,
      tpd: o.tpd,
      note: o.note || d.note,
      edited: { by: o.updated_by, at: o.updated_at },
    };
  });
  // Rows an admin added for a new provider or model.
  const added = overrides
    .filter((o) => o.extra === 1 && !defaults.some((d) => d.provider === o.provider && d.model === o.model))
    .map(
      (o): Limit => ({
        provider: o.provider,
        model: o.model,
        routes: (o.routes ?? "").split(",").map((r) => r.trim()).filter(Boolean),
        rpm: o.rpm,
        rpd: o.rpd,
        tpm: o.tpm,
        tpd: o.tpd,
        resets: "per the provider",
        source: o.console || "",
        console: o.console || "",
        note: o.note || "Added on the Platforms page.",
        edited: { by: o.updated_by, at: o.updated_at },
        added: true,
      }),
    );
  return [...builtIn, ...added];
}

/** One group from Cloudflare's aiGatewayRequestsAdaptiveGroups. */
export type UsageGroup = {
  count: number;
  sum: { tokensIn: number; tokensOut: number; erroredRequests: number };
  dimensions: { gateway: string; provider: string; model: string; rateLimited?: number };
};

export type Counted = { requests: number; tokens: number; errors: number };

const zero = (): Counted => ({ requests: 0, tokens: 0, errors: 0 });

/** Adds up groups per provider + model. Rows with provider "unknown" are the dynamic routes' own steps, not provider
 * calls, so they're left out; the provider call that follows each step is counted instead. */
export function countByModel(groups: UsageGroup[]): Map<string, Counted> {
  const out = new Map<string, Counted>();
  for (const g of groups) {
    const { provider, model } = g.dimensions;
    if (!provider || provider === "unknown") continue;
    const key = `${provider}|${model}`;
    const c = out.get(key) ?? zero();
    c.requests += g.count;
    c.tokens += (g.sum.tokensIn ?? 0) + (g.sum.tokensOut ?? 0);
    c.errors += g.sum.erroredRequests ?? 0;
    out.set(key, c);
  }
  return out;
}

export type LimitRow = Limit & {
  today: Counted;
  lastMinute: Counted;
  requestsLeft: number | null; // rpd - requests today
  tokensLeft: number | null; // tpd - tokens today
  usedShare: number | null; // 0..1, the larger of the two shares we can work out
};

export function limitRows(limits: Limit[], today: Map<string, Counted>, lastMinute: Map<string, Counted>): LimitRow[] {
  return limits.map((l) => {
    const t = today.get(`${l.provider}|${l.model}`) ?? zero();
    const m = lastMinute.get(`${l.provider}|${l.model}`) ?? zero();
    const requestsLeft = l.rpd === null ? null : Math.max(0, l.rpd - t.requests);
    const tokensLeft = l.tpd === null ? null : Math.max(0, l.tpd - t.tokens);
    const shares = [l.rpd ? t.requests / l.rpd : null, l.tpd ? t.tokens / l.tpd : null].filter((s): s is number => s !== null);
    return {
      ...l,
      today: t,
      lastMinute: m,
      requestsLeft,
      tokensLeft,
      usedShare: shares.length ? Math.min(1, Math.max(...shares)) : null,
    };
  });
}

/** Turns a form field into a limit: blank means unknown. */
export function parseLimit(value: unknown): number | null {
  const text = String(value ?? "").replace(/[,_\s]/g, "").trim().toLowerCase();
  if (!text) return null;
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1);
  return Number.isFinite(n) && n >= 0 && n <= 1e12 ? Math.round(n) : null;
}
