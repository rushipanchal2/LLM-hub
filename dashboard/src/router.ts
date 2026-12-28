// The router: which provider answers a call. Until 2026-12-28 Cloudflare's dynamic routes did this. They try a fixed
// list from the top each time, know nothing about free limits, and hide why a step failed, so on 2026-12-27 a route
// ran into the same two full providers again and again while others sat idle, and Gemini never answered at all.
//
// For each call the hub now:
//   1. takes the model name's list (ROUTE_CHAINS in providers.ts) and sorts it: providers with room first, in the
//      list's order; then, as a last resort, the ones that look full or are resting after an error;
//   2. calls them one at a time through the same Cloudflare gateways and stored keys, with a request each provider
//      accepts (Gemini refuses "seed"; Workers AI cuts answers at 256 tokens unless told otherwise);
//   3. moves on after an error, a timeout, an empty answer, a cut-off answer or broken JSON, and notes why;
//   4. lets a provider rest after an error for as long as the error suggests.
// What it knows is in D1 (model_hours, model_state): counters and short reasons, never prompt or answer text.
//
// If the gateway refuses the hub's token at the address used here, the call goes to the old dynamic route instead.

import type { Env, Fetch } from "./env.ts";
import { listLimitOverrides } from "./db.ts";
import { WORKERS_AI_DAILY_NEURONS, estimateNeurons } from "./health.ts";
import { DEFAULT_LIMITS, withOverrides, type Limit } from "./limits.ts";
import { ROUTE_CHAINS } from "./providers.ts";

const AIG = "https://gateway.ai.cloudflare.com/v1";
const USER_AGENT = "llm-hub-dashboard/1.0";

export type Step = { provider: string; model: string };
export type Attempt = Step & { status: number; ms: number; outcome: "ok" | "failed"; reason: string | null };

/** Shared routes leave this part of Workers AI's free neurons for hub-private (learners waiting for an answer). */
export const PRIVATE_NEURON_RESERVE = 4_000;
/** Longest wait for one provider, and for the whole call. Apps give up on hub-private after 20 to 45 seconds. */
const STEP_MS = { private: 15_000, shared: 60_000 };
const TOTAL_MS = { private: 38_000, shared: 110_000 };
const MIN_STEP_MS = 3_000;

export const nameOf = (s: Step) => `${s.provider}/${s.model}`;

// ---------------------------------------------------------------- what the router knows

export type HourRow = { provider: string; model: string; hour: string; ok: number; failed: number; tokens_in: number; tokens_out: number };
export type StateRow = {
  provider: string;
  model: string;
  minute: string | null;
  minute_calls: number;
  minute_tokens: number;
  rest_until: string | null;
  rest_reason: string | null;
  streak: number;
  last_ok_at: string | null;
  last_error_at: string | null;
  last_status: number | null;
  last_error: string | null;
};

const hourOf = (d: Date) => d.toISOString().slice(0, 13);
const minuteOf = (d: Date) => d.toISOString().slice(0, 16);

/** Midnight Pacific time, when Gemini's free day starts. */
export function pacificMidnight(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return new Date(now.getTime() - ((get("hour") * 60 + get("minute")) * 60 + get("second")) * 1000);
}

/** When the provider's current free day began: Groq and Cerebras look back 24 hours, Workers AI starts at 00:00 UTC. */
export function dayStart(provider: string, now: Date): Date {
  if (provider === "google-ai-studio") return pacificMidnight(now);
  if (provider === "workers-ai") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return new Date(now.getTime() - 86_400_000);
}

export type Room = Step & {
  usedToday: number;
  tokensToday: number;
  limit: Limit | null;
  neuronsToday: number; // Workers AI only: all its models together
  state: "ready" | "full" | "resting";
  why: string | null;
  until: string | null;
  row: StateRow | null;
};

/** How much room each step has now. Pure, so it can be tested without D1. */
export function roomFor(steps: Step[], hours: HourRow[], states: StateRow[], limits: Limit[], now: Date, isPrivate: boolean): Room[] {
  const since = (s: Step) => {
    const from = hourOf(dayStart(s.provider, now));
    return hours.filter((h) => h.provider === s.provider && h.model === s.model && h.hour >= from);
  };
  const utcDay = hourOf(dayStart("workers-ai", now));
  const neurons = hours
    .filter((h) => h.provider === "workers-ai" && h.hour >= utcDay)
    .reduce((a, h) => a + estimateNeurons(h.model, h.tokens_in, h.tokens_out), 0);
  return steps.map((s) => {
    const rows = since(s);
    const usedToday = rows.reduce((a, h) => a + h.ok, 0);
    const tokensToday = rows.reduce((a, h) => a + h.tokens_in + h.tokens_out, 0);
    const limit = limits.find((l) => l.provider === s.provider && l.model === s.model) ?? null;
    const row = states.find((r) => r.provider === s.provider && r.model === s.model) ?? null;
    const thisMinute = row?.minute === minuteOf(now) ? row : null;
    const base = { ...s, usedToday, tokensToday, limit, neuronsToday: s.provider === "workers-ai" ? neurons : 0, row };
    const full = (why: string): Room => ({ ...base, state: "full", why, until: null });
    if (row?.rest_until && row.rest_until > now.toISOString()) return { ...base, state: "resting", why: row.rest_reason, until: row.rest_until };
    if (limit?.rpd != null && usedToday >= limit.rpd) return full("today's free calls are used");
    if (limit?.tpd != null && tokensToday >= limit.tpd) return full("today's free tokens are used");
    if (s.provider === "workers-ai" && neurons >= WORKERS_AI_DAILY_NEURONS * 0.97) return full("today's free neurons are used");
    if (s.provider === "workers-ai" && !isPrivate && neurons >= WORKERS_AI_DAILY_NEURONS - PRIVATE_NEURON_RESERVE) return full("the rest of today's neurons are kept for hub-private");
    if (limit?.rpm != null && thisMinute && thisMinute.minute_calls >= limit.rpm) return full("this minute's calls are used");
    if (limit?.tpm != null && thisMinute && thisMinute.minute_tokens >= limit.tpm) return full("this minute's tokens are used");
    return { ...base, state: "ready", why: null, until: null };
  });
}

/** The order to try: those with room in list order, then the full ones, then the resting ones (soonest back first). */
export function tryOrder(rooms: Room[]): Room[] {
  return [
    ...rooms.filter((r) => r.state === "ready"),
    ...rooms.filter((r) => r.state === "full"),
    ...rooms.filter((r) => r.state === "resting").sort((a, b) => String(a.until).localeCompare(String(b.until))),
  ];
}

export async function loadRooms(env: Env, steps: Step[], isPrivate: boolean, now = new Date()): Promise<Room[]> {
  const from = hourOf(new Date(now.getTime() - 25 * 3_600_000));
  const [hours, states, overrides] = await Promise.all([
    env.DB.prepare("SELECT provider, model, hour, ok, failed, tokens_in, tokens_out FROM model_hours WHERE hour >= ?").bind(from).all<HourRow>(),
    env.DB.prepare("SELECT * FROM model_state").all<StateRow>(),
    listLimitOverrides(env.DB),
  ]);
  return roomFor(steps, hours.results, states.results, withOverrides(DEFAULT_LIMITS, overrides), now, isPrivate);
}

/** Every provider model in any route, once, for the Providers page. */
export function allSteps(): Step[] {
  const seen = new Map<string, Step>();
  for (const chain of Object.values(ROUTE_CHAINS)) for (const [provider, model] of chain) seen.set(`${provider}|${model}`, { provider, model });
  return [...seen.values()];
}

export async function noteUse(db: D1Database, s: Step, ok: boolean, tokensIn: number, tokensOut: number, now = new Date()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO model_hours (provider, model, hour, ok, failed, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, model, hour) DO UPDATE SET ok = ok + excluded.ok, failed = failed + excluded.failed,
         tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`,
    )
    .bind(s.provider, s.model, hourOf(now), ok ? 1 : 0, ok ? 0 : 1, tokensIn, tokensOut)
    .run();
}

async function noteOk(db: D1Database, s: Step, tokensIn: number, tokensOut: number): Promise<void> {
  const now = new Date();
  await noteUse(db, s, true, tokensIn, tokensOut, now);
  await db
    .prepare(
      `INSERT INTO model_state (provider, model, minute, minute_calls, minute_tokens, streak, last_ok_at) VALUES (?, ?, ?, 1, ?, 0, ?)
       ON CONFLICT (provider, model) DO UPDATE SET
         minute_calls = CASE WHEN minute = excluded.minute THEN minute_calls + 1 ELSE 1 END,
         minute_tokens = CASE WHEN minute = excluded.minute THEN minute_tokens + excluded.minute_tokens ELSE excluded.minute_tokens END,
         minute = excluded.minute, streak = 0, rest_until = NULL, rest_reason = NULL, last_ok_at = excluded.last_ok_at`,
    )
    .bind(s.provider, s.model, minuteOf(now), tokensIn + tokensOut, now.toISOString())
    .run();
}

async function noteFailure(db: D1Database, s: Step, f: Failure, streak: number): Promise<void> {
  const now = new Date();
  const rest = restSeconds(f, streak);
  await noteUse(db, s, false, 0, 0, now);
  await db
    .prepare(
      `INSERT INTO model_state (provider, model, rest_until, rest_reason, streak, last_error_at, last_status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, model) DO UPDATE SET rest_until = excluded.rest_until, rest_reason = excluded.rest_reason, streak = streak + excluded.streak,
         last_error_at = excluded.last_error_at, last_status = excluded.last_status, last_error = excluded.last_error`,
    )
    .bind(s.provider, s.model, rest ? new Date(now.getTime() + rest * 1000).toISOString() : null, rest ? f.reason : null, f.kind === "down" ? 1 : 0, now.toISOString(), f.status, f.reason)
    .run();
}

export async function pruneRouter(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM model_hours WHERE hour < ?").bind(hourOf(new Date(Date.now() - 3 * 86_400_000))).run();
}

// ---------------------------------------------------------------- failures

export type Failure = {
  status: number; // 0: no answer in time, or the connection failed
  kind: "minute" | "day" | "credit" | "key" | "gone" | "request" | "down" | "answer";
  reason: string; // the hub's own words, safe to store and show
  retryAfter: number | null;
};

/** What an error answer means. The provider's text is only read here to tell a full minute from a full day; it can
 * repeat parts of a request, so it is never stored. */
export function readFailure(status: number, text: string, retryAfterHeader: string | null): Failure {
  const h = Number(retryAfterHeader);
  let retryAfter = Number.isFinite(h) && h > 0 && retryAfterHeader ? Math.ceil(h) : null;
  const f = (kind: Failure["kind"], reason: string): Failure => ({ status, kind, reason, retryAfter });
  if (status === 429) {
    const t = text.slice(0, 4000).toLowerCase();
    const m = /try again in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/.exec(t) ?? /"retrydelay":\s*"()()([\d.]+)s"/.exec(t);
    if (m && retryAfter === null) retryAfter = Math.ceil(Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) || null;
    if (/per ?day|perday|\brpd\b|\btpd\b|daily|neurons/.test(t)) return f("day", "today's free limit is used (429)");
    return f("minute", "too many calls this minute (429)");
  }
  if (status === 402) return f("credit", "its credit is used up (402)");
  if (status === 401 || status === 403) return f("key", `no key, or the key was refused (${status})`);
  if (status === 404 || status === 410) return f("gone", `the model isn't there (${status})`);
  if (status === 400 || status === 413 || status === 422) return f("request", `it refused this request (${status})`);
  if (status === 0) return f("down", "no answer in time");
  return f("down", `it failed (${status})`);
}

/** How long a provider rests after a failure. 0: the failure was about this one request, so it stays in the list. */
export function restSeconds(f: Failure, streakBefore: number): number {
  switch (f.kind) {
    case "minute":
      return Math.min(600, Math.max(20, f.retryAfter ?? 60));
    case "day":
      return Math.min(3_600, Math.max(600, f.retryAfter ?? 1_800));
    case "credit":
    case "gone":
      return 6 * 3_600;
    case "key":
      return 3_600;
    case "down":
      return streakBefore === 0 ? 0 : Math.min(600, 30 * 2 ** Math.min(5, streakBefore));
    default:
      return 0;
  }
}

/** True when the answer comes from the gateway itself refusing the hub's token, not from a provider. */
export function gatewayRefused(status: number, text: string): boolean {
  return (status === 401 || status === 403) && /"code":\s*(2009|10000)\b/.test(text);
}

// ---------------------------------------------------------------- one provider's request

const GEMINI_REFUSES = ["seed", "logit_bias", "logprobs", "top_logprobs", "user", "metadata", "store", "frequency_penalty", "presence_penalty", "parallel_tool_calls", "chat_template_kwargs"];

/** The app's request as this provider accepts it. */
export function bodyFor(step: Step, body: Record<string, unknown>, route: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model: nameOf(step) };
  if (step.provider === "google-ai-studio") {
    for (const k of GEMINI_REFUSES) delete out[k];
    // Gemini thinks at length by default: 9 to 17 seconds for a five-sentence answer (measured 2026-12-28).
    if (out.reasoning_effort === undefined) out.reasoning_effort = "low";
  } else if (step.provider === "workers-ai") {
    // Workers AI stops at 256 tokens unless max_tokens says otherwise: every such answer was cut off mid-sentence.
    out.max_tokens ??= out.max_completion_tokens ?? (route === "hub-long" ? 8_192 : 4_096);
    delete out.max_completion_tokens;
    if (step.model.includes("glm")) out.chat_template_kwargs ??= { enable_thinking: false };
    else delete out.chat_template_kwargs;
  } else {
    delete out.chat_template_kwargs;
  }
  return out;
}

/** Why a 200 answer can't be used, or null. JSON is only checked when the app asked for it. */
export function badAnswer(parsed: any, body: Record<string, unknown>): string | null {
  const choice = parsed?.choices?.[0];
  if (!choice) return "the answer was not a chat answer";
  if (choice.message?.tool_calls?.length) return null;
  const text = choice.message?.content;
  if (typeof text !== "string" || !text.trim()) return "the answer was empty";
  if (choice.finish_reason === "length" && body.max_tokens === undefined && body.max_completion_tokens === undefined) return "the answer was cut off";
  if ((body.response_format as any)?.type === "json_object") {
    try {
      JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    } catch {
      return "the answer was not valid JSON";
    }
  }
  return null;
}

const estimateTokens = (messages: unknown) => Math.ceil(JSON.stringify(messages ?? "").length / 4);

// ---------------------------------------------------------------- the call

export type RouterCall = { route: string; private: boolean; body: Record<string, unknown>; email: string; app: string | null; tags: string; cacheTtl?: number | null };

export type RouterResult =
  | { kind: "answer"; step: Step; parsed: any; attempts: Attempt[] }
  | { kind: "stream"; step: Step; res: Response; attempts: Attempt[] }
  | { kind: "failed"; status: number; type: string; message: string; retryAfter: number | null; attempts: Attempt[] }
  | { kind: "old-route"; attempts: Attempt[] };

export function triesText(attempts: Attempt[]): string | null {
  const failed = attempts.filter((a) => a.outcome === "failed");
  return failed.length ? failed.map((a) => `${nameOf(a)}: ${a.reason}`).join(" > ").slice(0, 600) : null;
}

/** Whether the router handles this model name. Names an admin adds by hand keep using Cloudflare's dynamic route. */
export const hasChain = (route: string) => Boolean(ROUTE_CHAINS[route]?.length);

export async function routeCall(env: Env, doFetch: Fetch, call: RouterCall): Promise<RouterResult> {
  const token = call.private ? env.HUB_PRIVATE_TOKEN : env.HUB_TOKEN;
  const gateway = call.private ? env.HUB_PRIVATE_GATEWAY : env.HUB_GATEWAY;
  const url = `${(env.CF_AIG_BASE || AIG).replace(/\/+$/, "")}/${env.CF_ACCOUNT_ID}/${gateway}/compat/chat/completions`;
  const started = Date.now();
  const scope = call.private ? "private" : "shared";
  const steps = (ROUTE_CHAINS[call.route] ?? []).map(([provider, model]) => ({ provider, model }));
  const order = tryOrder(await loadRooms(env, steps, call.private));
  const attempts: Attempt[] = [];
  const failures: Failure[] = [];
  let cutOff: { step: Step; parsed: any } | null = null;
  const stream = call.body.stream === true;

  for (const step of order) {
    const left = TOTAL_MS[scope] - (Date.now() - started);
    if (left < MIN_STEP_MS) break;
    const t = Date.now();
    const fail = async (f: Failure) => {
      failures.push(f);
      attempts.push({ provider: step.provider, model: step.model, status: f.status, ms: Date.now() - t, outcome: "failed", reason: f.reason });
      await noteFailure(env.DB, step, f, step.row?.streak ?? 0);
    };
    const ok = async (tin: number, tout: number) => {
      attempts.push({ provider: step.provider, model: step.model, status: 200, ms: Date.now() - t, outcome: "ok", reason: null });
      await noteOk(env.DB, step, tin, tout);
    };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.min(left, STEP_MS[scope]));
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": USER_AGENT,
          "cf-aig-authorization": `Bearer ${token}`,
          "cf-aig-collect-log-payload": "false", // keep prompt and answer text out of Cloudflare's logs
          ...(call.cacheTtl && !call.private ? { "cf-aig-cache-ttl": String(call.cacheTtl) } : { "cf-aig-skip-cache": "true" }),
          "cf-aig-metadata": JSON.stringify({ user: call.email, app: call.app ?? "none", tags: call.tags }),
        },
        body: JSON.stringify(bodyFor(step, call.body, call.route)),
        signal: abort.signal,
      });
      if (stream && res.ok && res.body) {
        // From here on the time limit no longer applies: the answer is on its way.
        clearTimeout(timer);
        await ok(estimateTokens(call.body.messages), 300);
        return { kind: "stream", step, res, attempts };
      }
      const text = await res.text();
      if (!res.ok) {
        if (gatewayRefused(res.status, text)) return { kind: "old-route", attempts };
        await fail(readFailure(res.status, text, res.headers.get("retry-after")));
        continue;
      }
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* judged below */
      }
      const bad = badAnswer(parsed, call.body);
      const tin = Number(parsed?.usage?.prompt_tokens ?? 0) || estimateTokens(call.body.messages);
      const tout = Number(parsed?.usage?.completion_tokens ?? 0) || 0;
      if (bad) {
        if (bad === "the answer was cut off") cutOff ??= { step, parsed };
        await fail({ status: 200, kind: "answer", reason: bad, retryAfter: null });
        continue;
      }
      await ok(tin, tout);
      return { kind: "answer", step, parsed, attempts };
    } catch {
      await fail(readFailure(0, "", null));
    } finally {
      clearTimeout(timer);
    }
  }

  // A long answer that stopped early is still more use than none.
  if (cutOff) return { kind: "answer", step: cutOff.step, parsed: cutOff.parsed, attempts };
  if (failures.length && failures.every((f) => f.kind === "request")) {
    return { kind: "failed", status: 400, type: "request_refused", message: `Every provider refused this request. ${triesText(attempts)}`, retryAfter: null, attempts };
  }
  if (failures.some((f) => ["minute", "day", "credit"].includes(f.kind))) {
    const waits = failures.filter((f) => f.kind === "minute").map((f) => restSeconds(f, 0));
    const retryAfter = waits.length ? Math.min(...waits) : 1_800;
    return { kind: "failed", status: 429, type: "providers_busy", message: `Every provider for "${call.route}" is at its limit. Try again in ${retryAfter} seconds. ${triesText(attempts)}`, retryAfter, attempts };
  }
  return { kind: "failed", status: 502, type: "all_providers_failed", message: `No provider for "${call.route}" answered. ${triesText(attempts) ?? ""}`, retryAfter: 60, attempts };
}

