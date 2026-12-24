// Background jobs: an app hands the hub a batch of chat calls and collects the answers later, so the caller (a GitHub
// Actions job, a script) doesn't sit waiting while the hub works through free-tier limits and fallbacks.
//
//   POST   /v1/jobs              submit up to 100 calls on one route; answers 202 with the job's id
//   GET    /v1/jobs              the caller's recent jobs (no answers)
//   GET    /v1/jobs/<id>         progress and, once each call has run, its answer
//   POST   /v1/jobs/<id>/cancel  calls that haven't started are dropped
//   DELETE /v1/jobs/<id>         drops the job and every stored request and answer now
//
// Who runs the calls: a Cloudflare Queue (JOBS_QUEUE, one message per call) when it is bound, and the Worker's
// 10-minute cron either way, which also picks up calls that were put off (rate limits, a new day) or lost.
// D1 is the source of truth; a call is claimed with a lease before it runs, so a message delivered twice runs once.
//
// What keeps learners safe: background calls stop once the person or app has used BACKGROUND_SHARE (default 70%)
// of today's calls, so live features such as the instant tutor keep the rest; and hub-private is refused, because
// jobs store text and the private route promises not to.

import type { Env, Fetch } from "./env.ts";
import type { App, KeyOwner, Route, User } from "./db.ts";
import { appUsageToday, getApp, getUser, listRoutes, usageToday } from "./db.ts";
import { MAX_BODY_BYTES, chat, cleanCacheTtl, cleanJob, modelsFor } from "./hub.ts";
import { nowIso, randomToken } from "./util.ts";

export const MAX_CALLS_PER_JOB = 100;
export const MAX_OPEN_JOBS = 20; // queued or running, per person
export const MAX_ATTEMPTS = 5;
export const KEEP_HOURS = 24; // answers are kept this long after a job ends
export const STALE_DAYS = 3; // a job that never ends is dropped after this
export const ANSWER_MAX_CHARS = 32_000;
const LEASE_MS = 5 * 60_000;
const DEFAULT_SHARE = 0.7;
/** Calls the cron runs at most per tick, and how long it may keep going (it fires every 10 minutes). */
export const SWEEP_CALLS = 10;
const SWEEP_BUDGET_MS = 8 * 60_000;
/** Queue messages wait at most this long; anything later is left for the cron. */
const MAX_QUEUE_DELAY_S = 900;

/** Request fields an app may set for a job's calls. Everything else (stream, tools, model) is the hub's to decide. */
const PARAMS = ["max_tokens", "temperature", "top_p", "seed", "stop", "response_format", "frequency_penalty", "presence_penalty"] as const;

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export type Job = {
  id: string;
  email: string;
  app_id: string | null;
  key_id: string | null;
  name: string | null;
  model: string;
  status: JobStatus;
  total: number;
  done: number;
  failed: number;
  tokens_in: number;
  tokens_out: number;
  cache_ttl: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  expires_at: string;
};

export type JobCall = {
  id: string;
  job_id: string;
  pos: number;
  ref: string | null;
  status: JobStatus;
  request: string | null;
  answer: string | null;
  error: string | null;
  http_status: number | null;
  attempts: number;
  next_try_at: string;
  lease_until: string | null;
  served_by: string | null;
  ms: number | null;
  tokens_in: number;
  tokens_out: number;
  finished_at: string | null;
};

// ---------------------------------------------------------------- reading a submission

type Submission = { name: string | null; model: string; cacheTtl: number | null; calls: { ref: string | null; body: Record<string, unknown> }[] };

function pickParams(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of PARAMS) if (k in (raw as any)) out[k] = (raw as any)[k];
  return out;
}

function validMessages(m: unknown): boolean {
  return (
    Array.isArray(m) &&
    m.length > 0 &&
    m.length <= 50 &&
    m.every((x) => x && typeof x === "object" && ["system", "user", "assistant"].includes((x as any).role) && typeof (x as any).content === "string")
  );
}

/** Checks a POST /v1/jobs body. Returns the calls to store, or the reason it was refused. */
export function readSubmission(raw: any, header: string | null): Submission | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "Body must be a JSON object." };
  const model = String(raw.model ?? "").replace(/^dynamic\//, "");
  if (!model) return { error: "Name the model (a hub route such as hub-json) in model." };
  if (!Array.isArray(raw.calls) || raw.calls.length === 0) return { error: "calls must be a non-empty list." };
  if (raw.calls.length > MAX_CALLS_PER_JOB) return { error: `A job takes at most ${MAX_CALLS_PER_JOB} calls; split it into more jobs.` };
  const shared = pickParams(raw.params);
  const calls: Submission["calls"] = [];
  for (const [i, c] of raw.calls.entries()) {
    if (!c || !validMessages(c.messages)) return { error: `calls[${i}].messages must be a list of {role, content} with text content.` };
    const ref = c.ref === undefined || c.ref === null ? null : String(c.ref).slice(0, 100);
    calls.push({ ref, body: { ...shared, ...pickParams(c.params), messages: c.messages } });
  }
  const ttl = raw.cache_ttl === undefined ? null : cleanCacheTtl(String(raw.cache_ttl));
  return { name: cleanJob(raw.name ?? header), model, cacheTtl: ttl, calls };
}

// ---------------------------------------------------------------- storing

const addMs = (ms: number) => new Date(Date.now() + ms).toISOString();

export async function createJob(env: Env, owner: KeyOwner, s: Submission): Promise<Job> {
  const id = `job_${randomToken(9)}`;
  const now = nowIso();
  const stmts = [
    env.DB.prepare(
      `INSERT INTO jobs (id, email, app_id, key_id, name, model, status, total, cache_ttl, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
    ).bind(id, owner.user.email, owner.app?.id ?? null, owner.keyId, s.name, s.model, s.calls.length, s.cacheTtl, now, addMs(STALE_DAYS * 86_400_000)),
    ...s.calls.map((c, pos) =>
      env.DB.prepare(`INSERT INTO job_calls (id, job_id, pos, ref, status, request, next_try_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)`).bind(
        `${id}:${pos}`,
        id,
        pos,
        c.ref,
        JSON.stringify(c.body),
        now,
      ),
    ),
  ];
  await env.DB.batch(stmts);
  if (env.JOBS_QUEUE) {
    // If the queue refuses, the job is still stored and the 10-minute cron runs it.
    try {
      const ids = s.calls.map((_, pos) => `${id}:${pos}`);
      for (let i = 0; i < ids.length; i += 100) {
        await env.JOBS_QUEUE.sendBatch(ids.slice(i, i + 100).map((call) => ({ body: { call } })));
      }
    } catch (e) {
      console.error("job queue send failed; the cron will run it", e instanceof Error ? e.message : String(e));
    }
  }
  console.log(JSON.stringify({ evt: "hub.job.created", job: id, user: owner.user.email, app: owner.app?.id ?? null, model: s.model, calls: s.calls.length }));
  return (await getJob(env.DB, id))!;
}

export async function getJob(db: D1Database, id: string): Promise<Job | null> {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<Job>();
}

export async function jobCalls(db: D1Database, id: string): Promise<JobCall[]> {
  const { results } = await db.prepare("SELECT * FROM job_calls WHERE job_id = ? ORDER BY pos").bind(id).all<JobCall>();
  return results;
}

/** Jobs to list: an app key sees its app's jobs, a person sees all of theirs, an admin (everyone) all jobs. */
export async function listJobs(db: D1Database, scope: { email?: string | null; appId?: string | null }, limit = 50): Promise<Job[]> {
  const parts: string[] = [];
  const args: unknown[] = [];
  if (scope.email) (parts.push("email = ?"), args.push(scope.email));
  if (scope.appId) (parts.push("app_id = ?"), args.push(scope.appId));
  const where = parts.length ? `WHERE ${parts.join(" AND ")}` : "";
  const { results } = await db
    .prepare(`SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ?`)
    .bind(...args, limit)
    .all<Job>();
  return results;
}

async function openJobs(db: D1Database, email: string): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE email = ? AND status IN ('queued','running')").bind(email).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Recounts a job from its calls and closes it when nothing is left to run. */
export async function refreshJob(db: D1Database, id: string): Promise<void> {
  const c = await db
    .prepare(
      `SELECT SUM(status = 'done') AS done, SUM(status = 'failed') AS failed, SUM(status IN ('queued','running')) AS open,
         SUM(status = 'cancelled') AS cancelled, COALESCE(SUM(tokens_in), 0) AS tin, COALESCE(SUM(tokens_out), 0) AS tout
       FROM job_calls WHERE job_id = ?`,
    )
    .bind(id)
    .first<{ done: number; failed: number; open: number; cancelled: number; tin: number; tout: number }>();
  if (!c) return;
  const job = await getJob(db, id);
  if (!job) return;
  let status: JobStatus = job.status;
  let finished: string | null = job.finished_at;
  let expires = job.expires_at;
  if ((c.open ?? 0) === 0 && !["done", "failed", "cancelled"].includes(job.status)) {
    status = (c.done ?? 0) === 0 && (c.failed ?? 0) > 0 ? "failed" : (c.done ?? 0) === 0 && (c.cancelled ?? 0) > 0 ? "cancelled" : "done";
    finished = nowIso();
    expires = addMs(KEEP_HOURS * 3_600_000);
  }
  await db
    .prepare("UPDATE jobs SET done = ?, failed = ?, tokens_in = ?, tokens_out = ?, status = ?, finished_at = ?, expires_at = ? WHERE id = ?")
    .bind(c.done ?? 0, c.failed ?? 0, c.tin, c.tout, status, finished, expires, id)
    .run();
}

export async function cancelJob(db: D1Database, id: string): Promise<void> {
  await db
    .prepare("UPDATE job_calls SET status = 'cancelled', request = NULL, finished_at = ? WHERE job_id = ? AND status = 'queued'")
    .bind(nowIso(), id)
    .run();
  const job = await getJob(db, id);
  if (job && (job.status === "queued" || job.status === "running")) {
    await db.prepare("UPDATE jobs SET status = 'cancelled', finished_at = ?, expires_at = ? WHERE id = ?").bind(nowIso(), addMs(KEEP_HOURS * 3_600_000), id).run();
    // calls already running finish and are counted; the job stays cancelled
  }
}

export async function deleteJob(db: D1Database, id: string): Promise<void> {
  await db.batch([db.prepare("DELETE FROM job_calls WHERE job_id = ?").bind(id), db.prepare("DELETE FROM jobs WHERE id = ?").bind(id)]);
}

/** Drops jobs past their keep time, with every stored request and answer. */
export async function pruneJobs(db: D1Database): Promise<number> {
  const now = nowIso();
  const { results } = await db.prepare("SELECT id FROM jobs WHERE expires_at < ?").bind(now).all<{ id: string }>();
  for (const { id } of results) await deleteJob(db, id);
  return results.length;
}

// ---------------------------------------------------------------- running a call

export function backgroundShare(env: Env): number {
  const n = Number(env.BACKGROUND_SHARE);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : DEFAULT_SHARE;
}

/** Seconds from now until a little after 00:00 UTC, when daily limits start again. */
export function untilNewDay(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5);
  return Math.ceil((next - now.getTime()) / 1000);
}

/** Wait before the next try after a rate limit or a provider error: 1, 2, 4, 8 minutes. */
export function backoffSeconds(attempt: number): number {
  return Math.min(30 * 60, 60 * 2 ** Math.max(0, attempt - 1));
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

export type RunOutcome = { state: "done" | "failed" | "cancelled" | "skipped" } | { state: "later"; inSeconds: number };

/** Answer to keep: the message, why it stopped, token use and the model. Long text is cut, and says so. */
function keepAnswer(body: any): string {
  const choice = body?.choices?.[0] ?? {};
  const message = { ...(choice.message ?? {}) };
  let truncated = false;
  if (typeof message.content === "string" && message.content.length > ANSWER_MAX_CHARS) {
    message.content = message.content.slice(0, ANSWER_MAX_CHARS);
    truncated = true;
  }
  delete message.reasoning;
  delete message.reasoning_content;
  return JSON.stringify({ message, finish_reason: choice.finish_reason ?? null, usage: body?.usage ?? null, model: body?.model ?? null, truncated });
}

/** Runs one call if it is due and nobody else has it. Safe to call twice for the same call. */
export async function runCall(env: Env, doFetch: Fetch, callId: string, routes?: Route[]): Promise<RunOutcome> {
  const now = nowIso();
  const claim = await env.DB.prepare(
    `UPDATE job_calls SET status = 'running', attempts = attempts + 1, lease_until = ?
     WHERE id = ? AND ((status = 'queued' AND next_try_at <= ?) OR (status = 'running' AND lease_until < ?))`,
  )
    .bind(addMs(LEASE_MS), callId, now, now)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    const row = await env.DB.prepare("SELECT status, next_try_at FROM job_calls WHERE id = ?").bind(callId).first<{ status: string; next_try_at: string }>();
    if (row?.status === "queued") return { state: "later", inSeconds: Math.max(1, Math.ceil((Date.parse(row.next_try_at) - Date.now()) / 1000)) };
    return { state: "skipped" };
  }
  const call = (await env.DB.prepare("SELECT * FROM job_calls WHERE id = ?").bind(callId).first<JobCall>())!;
  const job = await getJob(env.DB, call.job_id);

  const finish = async (status: JobStatus, fields: Partial<JobCall>) => {
    await env.DB.prepare(
      `UPDATE job_calls SET status = ?, request = NULL, answer = ?, error = ?, http_status = ?, served_by = ?, ms = ?, tokens_in = ?,
         tokens_out = ?, lease_until = NULL, finished_at = ? WHERE id = ?`,
    )
      .bind(status, fields.answer ?? null, fields.error ?? null, fields.http_status ?? null, fields.served_by ?? null, fields.ms ?? null, fields.tokens_in ?? 0, fields.tokens_out ?? 0, nowIso(), callId)
      .run();
    if (job) await refreshJob(env.DB, job.id);
  };
  /** Puts the call back to wait. countTry false: the wait wasn't the call's fault (a full day), so it keeps its tries. */
  const later = async (seconds: number, error: string, httpStatus: number | null, countTry: boolean): Promise<RunOutcome> => {
    await env.DB.prepare(
      `UPDATE job_calls SET status = 'queued', lease_until = NULL, next_try_at = ?, error = ?, http_status = ?, attempts = attempts - ? WHERE id = ?`,
    )
      .bind(addMs(seconds * 1000), error, httpStatus, countTry ? 0 : 1, callId)
      .run();
    return { state: "later", inSeconds: seconds };
  };

  if (!job || job.status === "cancelled") {
    await finish("cancelled", { error: "job_cancelled" });
    return { state: "cancelled" };
  }
  if (job.status === "queued") await env.DB.prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").bind(nowIso(), job.id).run();

  const user = await getUser(env.DB, job.email);
  const app: App | null = job.app_id ? await getApp(env.DB, job.app_id) : null;
  if (!user || user.disabled || (job.app_id && (!app || app.disabled))) {
    await finish("failed", { error: "owner_disabled" });
    return { state: "failed" };
  }

  // Leave the rest of today's calls for live features.
  const share = backgroundShare(env);
  const mine = await usageToday(env.DB, user.email);
  const appUsed = app ? await appUsageToday(env.DB, app.id) : null;
  if (mine.requests >= Math.floor(user.daily_requests * share) || (app && appUsed!.requests >= Math.floor(app.daily_requests * share))) {
    return later(untilNewDay(), "background_share_used", 429, false);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(call.request ?? "null");
  } catch {
    body = {};
  }
  if (!body || !Array.isArray(body.messages)) {
    await finish("failed", { error: "request_missing" });
    return { state: "failed" };
  }
  const started = Date.now();
  const result = await chat(
    env,
    doFetch,
    { user, app, keyId: job.key_id, source: "job", job: job.name, cacheTtl: job.cache_ttl },
    { ...body, model: job.model, stream: false },
    routes ?? (await listRoutes(env.DB)),
  );
  const ms = Math.max(1, Date.now() - started);
  const b = result.body as any;
  const errorType = String(b?.error?.type ?? b?.error?.code ?? `http_${result.status}`).slice(0, 40);

  if (result.status === 200) {
    await finish("done", {
      answer: keepAnswer(b),
      http_status: 200,
      served_by: result.servedBy ?? null,
      ms,
      tokens_in: Number(b?.usage?.prompt_tokens ?? 0) || 0,
      tokens_out: Number(b?.usage?.completion_tokens ?? 0) || 0,
    });
    return { state: "done" };
  }
  if (errorType === "daily_limit" || errorType === "app_daily_limit") return later(untilNewDay(), errorType, result.status, false);
  if (RETRYABLE.has(result.status) && call.attempts < MAX_ATTEMPTS) return later(backoffSeconds(call.attempts), errorType, result.status, true);
  await finish("failed", { error: errorType, http_status: result.status, ms });
  return { state: "failed" };
}

/** Cron and no-queue fallback: runs due calls, oldest first, until the batch or the time is used up. */
export async function sweep(env: Env, doFetch: Fetch, maxCalls = SWEEP_CALLS): Promise<{ ran: number; pruned: number }> {
  const pruned = await pruneJobs(env.DB);
  const started = Date.now();
  const now = nowIso();
  const { results } = await env.DB.prepare(
    `SELECT id FROM job_calls WHERE (status = 'queued' AND next_try_at <= ?) OR (status = 'running' AND lease_until < ?)
     ORDER BY next_try_at, pos LIMIT ?`,
  )
    .bind(now, now, maxCalls)
    .all<{ id: string }>();
  const routes = await listRoutes(env.DB);
  let ran = 0;
  for (const { id } of results) {
    if (Date.now() - started > SWEEP_BUDGET_MS) break;
    const out = await runCall(env, doFetch, id, routes);
    if (out.state !== "skipped") ran++;
  }
  return { ran, pruned };
}

/** The queue consumer: one message per call. A call put off for long is left to the cron. */
export async function consume(batch: MessageBatch<{ call: string }>, env: Env, doFetch: Fetch): Promise<void> {
  const routes = await listRoutes(env.DB);
  for (const msg of batch.messages) {
    try {
      const out = await runCall(env, doFetch, String(msg.body?.call ?? ""), routes);
      if (out.state === "later" && out.inSeconds <= MAX_QUEUE_DELAY_S) msg.retry({ delaySeconds: Math.max(1, out.inSeconds) });
      else msg.ack();
    } catch (e) {
      console.error("job call failed to run", e instanceof Error ? e.message : String(e));
      msg.retry({ delaySeconds: 60 });
    }
  }
}

// ---------------------------------------------------------------- the API

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

const err = (status: number, type: string, message: string) => json(status, { error: { type, message } });

/** A job as the API shows it. Answers only for calls that have run, and only when asked (calls). */
export function jobView(job: Job, calls?: JobCall[]) {
  const out: Record<string, unknown> = {
    id: job.id,
    object: "hub.job",
    name: job.name,
    model: job.model,
    status: job.status,
    total: job.total,
    done: job.done,
    failed: job.failed,
    waiting: Math.max(0, job.total - job.done - job.failed),
    tokens: { in: job.tokens_in, out: job.tokens_out },
    created_at: job.created_at,
    started_at: job.started_at,
    finished_at: job.finished_at,
    answers_kept_until: job.expires_at,
  };
  if (calls) {
    out.calls = calls.map((c) => {
      const a = c.answer ? JSON.parse(c.answer) : null;
      return {
        ref: c.ref,
        index: c.pos,
        status: c.status,
        content: typeof a?.message?.content === "string" ? a.message.content : null,
        message: a?.message ?? null,
        finish_reason: a?.finish_reason ?? null,
        usage: a?.usage ?? null,
        model: a?.model ?? null,
        truncated: Boolean(a?.truncated),
        error: c.status === "done" ? null : c.error,
        attempts: c.attempts,
        next_try_at: c.status === "queued" ? c.next_try_at : null,
      };
    });
  }
  return out;
}

function mayUse(owner: KeyOwner, job: Job | null): job is Job {
  if (!job || job.email !== owner.user.email) return false;
  return owner.app ? job.app_id === owner.app.id : true;
}

export async function handleJobsApi(env: Env, request: Request, path: string, owner: KeyOwner, routes: Route[]): Promise<Response> {
  const user: User = owner.user;
  if (path === "/v1/jobs" && request.method === "POST") {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return err(413, "too_large", "Request body is over 512 KB; split the job.");
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return err(413, "too_large", "Request body is over 512 KB; split the job.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return err(400, "bad_request", "Body must be JSON.");
    }
    const s = readSubmission(parsed, request.headers.get("x-hub-job"));
    if ("error" in s) return err(400, "bad_request", s.error);
    const route = routes.find((r) => r.name === s.model);
    if (route?.private) {
      return err(400, "private_not_allowed", "Background jobs store requests and answers for a while, so they don't take hub-private. Call it directly instead.");
    }
    const allowed = modelsFor(env, routes, user, owner.app);
    if (!allowed.includes(s.model)) return err(403, "model_not_allowed", `Model "${s.model}" isn't open to ${owner.app ? "this app" : "you"}. Ask for one of: ${allowed.filter((m) => !routes.find((r) => r.name === m)?.private).join(", ") || "none"}.`);
    if ((await openJobs(env.DB, user.email)) >= MAX_OPEN_JOBS) {
      return err(429, "too_many_jobs", `You already have ${MAX_OPEN_JOBS} jobs waiting or running. Let some finish, or cancel one.`);
    }
    const job = await createJob(env, owner, s);
    return json(202, { ...jobView(job), poll: `/v1/jobs/${job.id}`, runs_by: env.JOBS_QUEUE ? "queue" : "cron (every 10 minutes)" });
  }
  if (path === "/v1/jobs" && request.method === "GET") {
    const jobs = await listJobs(env.DB, { email: user.email, appId: owner.app?.id ?? null });
    return json(200, { object: "list", data: jobs.map((j) => jobView(j)) });
  }

  const m = /^\/v1\/jobs\/(job_[A-Za-z0-9_-]+)(\/cancel)?$/.exec(path);
  if (!m) return err(404, "not_found", "Use /v1/jobs or /v1/jobs/<id>.");
  const job = await getJob(env.DB, m[1]!);
  if (!mayUse(owner, job)) return err(404, "not_found", "No such job for this key.");
  if (m[2] && request.method === "POST") {
    await cancelJob(env.DB, job.id);
    return json(200, jobView((await getJob(env.DB, job.id))!));
  }
  if (!m[2] && request.method === "DELETE") {
    await deleteJob(env.DB, job.id);
    return json(200, { id: job.id, object: "hub.job", deleted: true });
  }
  if (!m[2] && request.method === "GET") {
    const withCalls = new URL(request.url).searchParams.get("calls") !== "0";
    return json(200, jobView(job, withCalls ? await jobCalls(env.DB, job.id) : undefined));
  }
  return err(405, "method_not_allowed", "GET, DELETE or POST .../cancel.");
}
