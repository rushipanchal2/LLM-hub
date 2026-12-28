// Provider health from the dashboard's own call log: which provider answered each call, how fast, how often a
// route's first choice didn't answer, and warnings before a free limit runs out. Pure functions over rows from
// request_log, so they can be tested without D1.
//
// The log only holds calls made through this dashboard (/v1 and the Playground). Apps that call the gateways
// directly show up in Cloudflare's analytics (the Free limits table), not here.

import type { LimitRow } from "./limits.ts";

export type HealthRow = {
  at: string;
  model: string; // the hub model name the caller asked for (hub-fast, ...)
  served_by: string | null; // "provider/model" from the gateway's cf-aig-provider and cf-aig-model headers
  status: number;
  ms: number;
  tokens_in: number;
  tokens_out: number;
  error: string | null;
};

/** The provider each route tries first when it has room (src/router.ts), from config/config.yaml
 * (tests/test_cloudflare_routes.py checks this list against the routes). A call answered by anyone else fell back. */
export const FIRST_PROVIDER: Record<string, string> = {
  "hub-fast": "google-ai-studio",
  "hub-json": "google-ai-studio",
  "hub-long": "google-ai-studio",
  "hub-private": "groq",
  "hub-tools": "workers-ai",
  "hub-reason": "workers-ai",
};

const KNOWN_PROVIDERS = ["groq", "cerebras", "workers-ai", "google-ai-studio", "custom-nebius", "openrouter", "anthropic"];

/** Rows logged up to 2026-12-28 often hold only the model as the provider spells it, so Groq's and Cerebras's answers
 * were missing from Provider health. No other provider answered under these names. */
const MODEL_ONLY: Record<string, string> = {
  "gpt-oss-120b": "cerebras",
  "openai/gpt-oss-120b": "groq",
  "openai/gpt-oss-20b": "groq",
  "qwen/qwen3.8-27b": "groq",
};

/** "groq/openai/gpt-oss-120b" -> "groq". */
export function providerOf(servedBy: string | null): string | null {
  if (!servedBy) return null;
  if (MODEL_ONLY[servedBy]) return MODEL_ONLY[servedBy];
  const first = servedBy.split("/", 1)[0];
  return KNOWN_PROVIDERS.includes(first) ? first : null;
}

/** Workers AI neurons per million tokens (Cloudflare's Workers AI pricing page, read 2026-12-22). */
export const NEURONS_PER_M: Record<string, { in: number; out: number }> = {
  "@cf/meta/llama-3.1-8b-instruct-fp8-fast": { in: 4119, out: 34868 },
  "@cf/google/gemma-4-26b-a4b-it": { in: 9091, out: 27273 },
  "@cf/openai/gpt-oss-120b": { in: 31818, out: 68182 },
  // Read from Cloudflare's model catalog on 2026-12-24 ($ per 1M tokens / $0.011 per 1,000 neurons).
  "@cf/ibm-granite/granite-4.0-h-micro": { in: 1545, out: 10182 },
  "@cf/zai-org/glm-4.7-flash": { in: 5500, out: 36364 },
  "@cf/qwen/qwen3-embedding-0.6b": { in: 1073, out: 0 },
};
export const WORKERS_AI_DAILY_NEURONS = 10_000;

/** Nebius Token Factory prices in US dollars per million tokens (nebius.com/models, read 2026-12-23). Nebius is the
 * one provider behind the hub that costs money: it runs on a $25 promo credit, then on the card. */
export const NEBIUS_USD_PER_M: Record<string, { in: number; out: number }> = {
  "openai/gpt-oss-120b": { in: 0.15, out: 0.6 },
};
export const NEBIUS_CREDIT_USD = 25;
/** A day that spends more than this would use up the promo credit in under two months. */
export const NEBIUS_DAILY_WARN_USD = 0.5;

export function estimateNebiusUsd(model: string, tokensIn: number, tokensOut: number): number {
  const rate = NEBIUS_USD_PER_M[model];
  if (!rate) return 0;
  return (tokensIn * rate.in + tokensOut * rate.out) / 1_000_000;
}

export function estimateNeurons(model: string, tokensIn: number, tokensOut: number): number {
  const rate = NEURONS_PER_M[model];
  if (!rate) return 0;
  return (tokensIn * rate.in + tokensOut * rate.out) / 1_000_000;
}

export type ProviderHealth = {
  provider: string;
  answered: number; // calls it answered in the window
  lastHour: number;
  avgMs: number | null;
  p95Ms: number | null;
  lastAnswer: string | null;
};

export type RouteHealth = {
  route: string;
  calls: number; // calls that reached the gateway (refusals by the dashboard itself are left out)
  failed: number; // no provider answered
  fellBack: number; // answered, but not by the route's first provider
  failedLast15: number;
  callsLast15: number;
};

export type Health = {
  providers: ProviderHealth[];
  routes: RouteHealth[];
  neuronsToday: number; // estimated from tokens, Workers AI calls made through this dashboard since 00:00 UTC
  nebiusUsdToday: number; // estimated dollars of Nebius credit used by calls through this dashboard since 00:00 UTC
  warnings: string[];
};

function p95(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Sums up the last 24 hours of the call log. `limits` are the Free limits rows (with Cloudflare's counts) when the
 * analytics token is set, or null. */
export function summarize(rows: HealthRow[], now: Date, limits: LimitRow[] | null): Health {
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
  const quarterAgo = new Date(now.getTime() - 900_000).toISOString();
  const midnight = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;

  // A refusal by the dashboard (daily limit, model not allowed) has ms 0 and never reached a provider.
  const reached = rows.filter((r) => !(r.status >= 400 && r.ms === 0));

  const byProvider = new Map<string, HealthRow[]>();
  let neuronsToday = 0;
  let nebiusUsdToday = 0;
  for (const r of reached) {
    if (r.status >= 400) continue;
    const p = providerOf(r.served_by);
    if (!p) continue;
    byProvider.set(p, [...(byProvider.get(p) ?? []), r]);
    if (p === "workers-ai" && r.at >= midnight) {
      neuronsToday += estimateNeurons(r.served_by!.slice("workers-ai/".length), r.tokens_in, r.tokens_out);
    }
    if (p === "custom-nebius" && r.at >= midnight) {
      nebiusUsdToday += estimateNebiusUsd(r.served_by!.slice("custom-nebius/".length), r.tokens_in, r.tokens_out);
    }
  }
  const providers: ProviderHealth[] = [...byProvider.entries()]
    .map(([provider, rs]) => {
      const times = rs.map((r) => r.ms).filter((m) => m > 0);
      return {
        provider,
        answered: rs.length,
        lastHour: rs.filter((r) => r.at >= hourAgo).length,
        avgMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
        p95Ms: p95(times),
        lastAnswer: rs.reduce<string | null>((a, r) => (a && a > r.at ? a : r.at), null),
      };
    })
    .sort((a, b) => b.answered - a.answered);

  const byRoute = new Map<string, HealthRow[]>();
  for (const r of reached) byRoute.set(r.model, [...(byRoute.get(r.model) ?? []), r]);
  const routes: RouteHealth[] = [...byRoute.entries()]
    .map(([route, rs]) => {
      const first = FIRST_PROVIDER[route];
      const recent = rs.filter((r) => r.at >= quarterAgo);
      return {
        route,
        calls: rs.length,
        failed: rs.filter((r) => r.status >= 400).length,
        fellBack: rs.filter((r) => r.status < 400 && first && providerOf(r.served_by) && providerOf(r.served_by) !== first).length,
        failedLast15: recent.filter((r) => r.status >= 400).length,
        callsLast15: recent.length,
      };
    })
    .sort((a, b) => b.calls - a.calls);

  const warnings: string[] = [];
  for (const r of routes) {
    if (r.callsLast15 >= 5 && r.failedLast15 / r.callsLast15 >= 0.2) {
      warnings.push(`${r.route} failed ${r.failedLast15} of its last ${r.callsLast15} calls (in 15 minutes).`);
    }
    const answered = r.calls - r.failed;
    if (answered >= 5 && r.fellBack / answered >= 0.5) {
      warnings.push(`${r.route}: ${pct(r.fellBack / answered)} of answered calls came from a backup provider, not ${FIRST_PROVIDER[r.route]}. Its first choice may be out of free limit or failing.`);
    }
  }
  for (const l of limits ?? []) {
    if (l.usedShare !== null && l.usedShare >= 0.8) {
      warnings.push(`${l.provider} ${l.model} has used ${pct(l.usedShare)} of today's free limit (resets ${l.resets}).`);
    }
  }
  if (neuronsToday >= WORKERS_AI_DAILY_NEURONS * 0.8) {
    warnings.push(`Workers AI has used about ${pct(Math.min(1, neuronsToday / WORKERS_AI_DAILY_NEURONS))} of today's 10,000 free neurons (resets 00:00 UTC).`);
  }
  if (nebiusUsdToday >= NEBIUS_DAILY_WARN_USD) {
    warnings.push(`Nebius has used about $${nebiusUsdToday.toFixed(2)} of its $${NEBIUS_CREDIT_USD} credit today, so the free providers are often failing. Past the credit, Nebius charges the card.`);
  }
  return {
    providers,
    routes,
    neuronsToday: Math.round(neuronsToday * 10) / 10,
    nebiusUsdToday: Math.round(nebiusUsdToday * 1_000_000) / 1_000_000,
    warnings,
  };
}
