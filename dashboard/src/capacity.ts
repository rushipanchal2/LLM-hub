// GET /v1/capacity: what an app can still spend today, in one answer, so an agent team that runs around the clock
// can size each run instead of finding out from a 429. Added 2026-12-24 for AI Academy's 24/7 agent team.
//
// It answers four questions:
//   - how many calls the key's person and app have left today (the dashboard's own limits);
//   - how many of those are safe for background work, keeping the live share (tutor, help desk) free;
//   - how much each provider behind the routes has left of its free limit, from Cloudflare's analytics, and which
//     ones run on a credit rather than a free tier;
//   - warnings from the call log (a route failing, a provider near its limit), the same ones the Overview shows.
// No prompt or answer text is read or returned.

import { gatewayUsage } from "./cloudflare.ts";
import { appUsageToday, healthRows, listLimitOverrides, usageToday, type App, type User } from "./db.ts";
import type { Env, Fetch } from "./env.ts";
import { summarize } from "./health.ts";
import { backgroundShare } from "./jobs.ts";
import { DEFAULT_LIMITS, countByModel, limitRows, withOverrides, type LimitRow } from "./limits.ts";

/** Providers whose calls are paid from a credit that runs out (not a free tier): routes try them, but an agent
 * planning a big batch should not count on them. Cerebras's "Free Trial" is a $5 credit that expires 30 days after
 * it's granted (its rate limits page, read 2026-12-24); Nebius runs on a $25 promo credit. */
export const CREDIT_PROVIDERS = new Set(["cerebras", "custom-nebius"]);

export type Spend = { used: number; limit: number; left: number };

export type ProviderRoom = {
  provider: string;
  model: string;
  routes: string[];
  paid_from: "free tier" | "credit";
  requests_today: number;
  requests_left: number | null; // null: the provider publishes no daily request limit
  tokens_left: number | null;
  used_share: number | null;
};

export function providerRoom(rows: LimitRow[]): ProviderRoom[] {
  return rows
    .filter((r) => r.routes.some((x) => x !== "hub-embed"))
    .map((r) => ({
      provider: r.provider,
      model: r.model,
      routes: r.routes,
      paid_from: CREDIT_PROVIDERS.has(r.provider) ? "credit" : "free tier",
      requests_today: r.today.requests,
      requests_left: r.requestsLeft,
      tokens_left: r.tokensLeft,
      used_share: r.usedShare === null ? null : Math.round(r.usedShare * 100) / 100,
    }));
}

/** Calls a background job may still make today. Same rule as runCall in jobs.ts: background calls stop once the
 * person or app has used `share` of its daily limit (live calls count too), so the rest stays for the tutor and
 * help desk. */
export function backgroundLeft(spends: Spend[], share: number): { cap: number; left: number } {
  let cap = Infinity;
  let left = Infinity;
  for (const s of spends) {
    const c = Math.floor(s.limit * share);
    cap = Math.min(cap, c);
    left = Math.min(left, Math.max(0, c - s.used));
  }
  return { cap: cap === Infinity ? 0 : cap, left: left === Infinity ? 0 : left };
}

async function jobCallsToday(env: Env, user: User, app: App | null): Promise<number> {
  const midnight = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const row = app
    ? await env.DB.prepare("SELECT COUNT(*) AS n FROM request_log WHERE source = 'job' AND app_id = ? AND at >= ?").bind(app.id, midnight).first<{ n: number }>()
    : await env.DB.prepare("SELECT COUNT(*) AS n FROM request_log WHERE source = 'job' AND email = ? AND at >= ?").bind(user.email, midnight).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function capacity(env: Env, doFetch: Fetch, user: User, app: App | null): Promise<Record<string, unknown>> {
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const mine = await usageToday(env.DB, user.email);
  const person: Spend = { used: mine.requests, limit: user.daily_requests, left: Math.max(0, user.daily_requests - mine.requests) };
  let appSpend: Spend | null = null;
  if (app) {
    const a = await appUsageToday(env.DB, app.id);
    appSpend = { used: a.requests, limit: app.daily_requests, left: Math.max(0, app.daily_requests - a.requests) };
  }
  const share = backgroundShare(env);
  const jobsUsed = await jobCallsToday(env, user, app);
  const bg = backgroundLeft(appSpend ? [person, appSpend] : [person], share);

  let rows: LimitRow[] | null = null;
  let analyticsError: string | null = null;
  try {
    const [day, minute] = await Promise.all([
      gatewayUsage(env, doFetch, midnight, now),
      gatewayUsage(env, doFetch, new Date(now.getTime() - 60_000), now),
    ]);
    rows = limitRows(withOverrides(DEFAULT_LIMITS, await listLimitOverrides(env.DB)), countByModel(day), countByModel(minute));
  } catch (e) {
    analyticsError = e instanceof Error ? e.message : String(e);
  }
  const health = summarize(await healthRows(env.DB, new Date(now.getTime() - 86_400_000).toISOString()), now, rows);

  return {
    object: "hub.capacity",
    day: now.toISOString().slice(0, 10),
    resets_at: "00:00 UTC",
    person: { email: user.email, ...person },
    app: app ? { id: app.id, name: app.name, ...appSpend! } : null,
    background: {
      share,
      stops_at: bg.cap,
      used_by_jobs_today: jobsUsed,
      left: bg.left,
      note: "Background jobs pause once this many calls are used today (live calls count too), so the rest stays for the tutor and help desk.",
    },
    providers: rows ? providerRoom(rows) : [],
    analytics_error: analyticsError,
    routes: health.routes.map((r) => ({
      route: r.route,
      calls_24h: r.calls,
      failed_24h: r.failed,
      fell_back_24h: r.fellBack,
      failed_last_15_min: r.failedLast15,
      calls_last_15_min: r.callsLast15,
    })),
    warnings: health.warnings,
  };
}
