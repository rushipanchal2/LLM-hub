// Background jobs: submitting a batch, running it from the cron or the queue, retries after rate limits, the share
// left for live calls, who may see a job, cancelling, deleting, the day-long keep time, and the Jobs pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { handle } from "../src/index.ts";
import { MAX_CALLS_PER_JOB, backoffSeconds, consume, readSubmission, sweep, untilNewDay } from "../src/jobs.ts";
import { ROUTE_CHAINS } from "../src/providers.ts";
import { req, sessionCookie, testEnv } from "./helpers.ts";

const CRON = { cron: "*/10 * * * *" } as any;

async function setup(env = testEnv()) {
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('ana@gmail.com','member',100,1,'x')").run();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('raj@gmail.com','member',100,0,'x')").run();
  return { env, admin: await sessionCookie("boss@gmail.com"), ana: await sessionCookie("ana@gmail.com"), raj: await sessionCookie("raj@gmail.com") };
}

async function appKey(env: any, cookie: string, name = "AI Academy content", daily = "500"): Promise<{ app: string; key: string }> {
  const made = await handle(req("/apps", { cookie, form: { name, daily_requests: daily } }), env, fetch);
  const app = made.headers.get("location")!.split("#")[1]!;
  const page = await (await handle(req("/apps/key", { cookie, form: { app, name: "github" } }), env, fetch)).text();
  return { app, key: /hubk_[A-Za-z0-9_-]+/.exec(page)![0] };
}

function api(path: string, key: string, body?: unknown, method?: string) {
  return req(path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** A gateway that answers each call with its own text, or with the statuses given in order first. */
function gateway(planned: number[] = []) {
  const statuses = [...planned];
  let calls = 0;
  const bodies: any[] = [];
  const impl = (async (input: any, init: RequestInit = {}) => {
    const url = String(input);
    if (!url.includes("/compat/chat/completions")) return new Response("unexpected", { status: 599 });
    const body = JSON.parse(String(init.body));
    bodies.push({ body, headers: new Headers(init.headers) });
    calls++;
    const status = statuses.shift() ?? 200;
    if (status !== 200) return new Response(JSON.stringify({ error: { type: "rate_limited", message: "slow down" } }), { status });
    const asked = body.messages.at(-1).content;
    return new Response(
      JSON.stringify({
        model: "gpt-oss-120b",
        choices: [{ message: { role: "assistant", content: body.response_format ? JSON.stringify({ text: `answer to ${asked}` }) : `answer to ${asked}`, reasoning: "hidden thoughts" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { headers: { "cf-aig-step": "0" } },
    );
  }) as typeof fetch;
  return { impl, count: () => calls, bodies };
}

/** Every provider of hub-json answers 429 once: the whole call is refused. */
const BUSY_STEPS = ROUTE_CHAINS["hub-json"]!.length;
const BUSY = Array.from({ length: BUSY_STEPS }, () => 429);

const job = (n: number, extra: Record<string, unknown> = {}) => ({
  name: "summarise",
  model: "hub-json",
  params: { max_tokens: 300, temperature: 0, response_format: { type: "json_object" }, stream: true, tools: [{}] },
  calls: Array.from({ length: n }, (_, i) => ({ ref: `news-${i}`, messages: [{ role: "user", content: `item ${i}` }] })),
  ...extra,
});

test("a job is stored, run by the cron, and its answers collected with the app's own ids", async () => {
  const { env, ana } = await setup();
  const { app, key } = await appKey(env, ana);
  const sent = await handle(api("/v1/jobs", key, job(3)), env, fetch);
  assert.equal(sent.status, 202);
  const made = (await sent.json()) as any;
  assert.match(made.id, /^job_/);
  assert.equal(made.status, "queued");
  assert.equal(made.waiting, 3);
  assert.equal(made.runs_by, "cron (every 10 minutes)");

  const gw = gateway();
  await sweep(env, gw.impl);
  assert.equal(gw.count(), 3);
  // only the allowed request fields reach the gateway; stream and tools are the hub's to decide
  const first = gw.bodies[0];
  assert.equal(first.body.model, "google-ai-studio/gemini-3.5-flash-lite");
  assert.equal(first.body.stream, false);
  assert.equal(first.body.tools, undefined);
  assert.deepEqual(first.body.response_format, { type: "json_object" });
  assert.match(first.headers.get("cf-aig-metadata"), /dashboard-job,summarise/);

  const got = (await (await handle(api(`/v1/jobs/${made.id}`, key), env, fetch)).json()) as any;
  assert.equal(got.status, "done");
  assert.equal(got.done, 3);
  assert.deepEqual(
    got.calls.map((c: any) => [c.ref, c.status, c.content]),
    [
      ["news-0", "done", '{"text":"answer to item 0"}'],
      ["news-1", "done", '{"text":"answer to item 1"}'],
      ["news-2", "done", '{"text":"answer to item 2"}'],
    ],
  );
  assert.equal(got.calls[0].message.reasoning, undefined, "hidden reasoning isn't kept");
  assert.deepEqual(got.tokens, { in: 30, out: 15 });

  // counted like any call: the owner's and the app's usage, and the call log with source "job"
  const log = env.DB.raw.prepare("SELECT source, job, app_id, served_by FROM request_log").all() as any[];
  assert.equal(log.length, 3);
  assert.ok(log.every((r) => r.source === "job" && r.job === "summarise" && r.app_id === app && r.served_by === "google-ai-studio/gemini-3.5-flash-lite"));
  assert.equal((env.DB.raw.prepare("SELECT requests FROM app_usage").get() as any).requests, 3);
  // requests are dropped once run
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM job_calls WHERE request IS NOT NULL").get() as any).n, 0);

  // without calls=0 the list and the light read leave answers out
  const light = (await (await handle(api(`/v1/jobs/${made.id}?calls=0`, key), env, fetch)).json()) as any;
  assert.equal(light.calls, undefined);
  const list = (await (await handle(api("/v1/jobs", key), env, fetch)).json()) as any;
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].calls, undefined);
});

test("bad jobs are refused: private route, closed model, too many calls, broken messages, no key", async () => {
  const { env, ana, raj } = await setup();
  const { key } = await appKey(env, ana);
  const send = async (k: string, body: unknown) => handle(api("/v1/jobs", k, body), env, fetch);

  const priv = await send(key, job(1, { model: "hub-private" }));
  assert.equal(priv.status, 400);
  assert.equal(((await priv.json()) as any).error.type, "private_not_allowed");

  const { key: rajKey } = await appKey(env, raj, "proto");
  const nope = await send(rajKey, job(1, { model: "hub-nope" }));
  assert.equal(nope.status, 403);

  assert.equal((await send(key, job(MAX_CALLS_PER_JOB + 1))).status, 400);
  assert.equal((await send(key, { model: "hub-json", calls: [{ messages: [{ role: "robot", content: "x" }] }] })).status, 400);
  assert.equal((await send(key, { model: "hub-json", calls: [] })).status, 400);
  assert.equal((await handle(req("/v1/jobs", { method: "POST", body: "{}" }), env, fetch)).status, 401);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get() as any).n, 0);
});

test("a rate-limited call waits and tries again; one that keeps failing stops after 5 tries", async () => {
  const { env, ana } = await setup();
  const { key } = await appKey(env, ana);
  const made = (await (await handle(api("/v1/jobs", key, job(1)), env, fetch)).json()) as any;

  const gw = gateway(BUSY);
  await sweep(env, gw.impl);
  let row = env.DB.raw.prepare("SELECT * FROM job_calls").get() as any;
  assert.equal(row.status, "queued");
  assert.equal(row.attempts, 1);
  assert.ok(Date.parse(row.next_try_at) > Date.now() + 50_000, "waits about a minute");
  assert.equal(row.error, "providers_busy");

  await sweep(env, gw.impl); // not due yet: nothing runs
  assert.equal(gw.count(), BUSY_STEPS);

  env.DB.raw.prepare("UPDATE job_calls SET next_try_at = '2000-01-01T00:00:00.000Z'").run();
  await sweep(env, gw.impl);
  row = env.DB.raw.prepare("SELECT * FROM job_calls").get() as any;
  assert.equal(row.status, "done");
  assert.equal(row.error, null);

  // always failing
  const made2 = (await (await handle(api("/v1/jobs", key, job(1)), env, fetch)).json()) as any;
  const bad = gateway(Array.from({ length: 6 * BUSY_STEPS }, () => 503));
  for (let i = 0; i < 6; i++) {
    env.DB.raw.prepare("UPDATE job_calls SET next_try_at = '2000-01-01T00:00:00.000Z' WHERE job_id = ? AND status = 'queued'").run(made2.id);
    await sweep(env, bad.impl);
  }
  assert.equal(bad.count(), 5 * BUSY_STEPS);
  const got = (await (await handle(api(`/v1/jobs/${made2.id}`, key), env, fetch)).json()) as any;
  assert.equal(got.status, "failed");
  assert.equal(got.calls[0].status, "failed");
  assert.equal(made.status, "queued");
  assert.deepEqual([1, 2, 3, 4, 5, 99].map(backoffSeconds), [60, 120, 240, 480, 960, 1800]);
});

test("background calls leave the last 30% of the day's calls for live features, and carry on after midnight", async () => {
  const { env, ana } = await setup();
  const { key } = await appKey(env, ana, "content", "10");
  const made = (await (await handle(api("/v1/jobs", key, job(5)), env, fetch)).json()) as any;
  const gw = gateway();
  await sweep(env, gw.impl);
  assert.equal(gw.count(), 5, "5 calls fit under 7 of the 10");
  const more = (await (await handle(api("/v1/jobs", key, job(5)), env, fetch)).json()) as any;
  await sweep(env, gw.impl);
  assert.equal(gw.count(), 7, "stops at 7 of the app's 10 calls");
  const got = (await (await handle(api(`/v1/jobs/${more.id}`, key), env, fetch)).json()) as any;
  assert.equal(got.done, 2);
  const waiting = got.calls.filter((c: any) => c.status === "queued");
  assert.equal(waiting.length, 3);
  assert.equal(waiting[0].error, "background_share_used");
  assert.equal(waiting[0].attempts, 0, "waiting for a new day costs no try");
  assert.ok(Date.parse(waiting[0].next_try_at) >= Date.now() + (untilNewDay() - 5) * 1000);

  // a live call still gets through
  const live = await handle(api("/v1/chat/completions", key, { model: "hub-json", messages: [{ role: "user", content: "hi" }] }), env, gw.impl);
  assert.equal(live.status, 200);
  assert.equal(made.total, 5);

  // the share can be changed
  const env2 = testEnv({ BACKGROUND_SHARE: "1" });
  const s2 = await setup(env2);
  const { key: k2 } = await appKey(env2, s2.ana, "content", "4");
  await handle(api("/v1/jobs", k2, job(4)), env2, fetch);
  const gw2 = gateway();
  await sweep(env2, gw2.impl);
  assert.equal(gw2.count(), 4);
});

test("with a queue, each call is sent as a message; a message delivered twice runs once", async () => {
  const sent: any[] = [];
  const env = testEnv({ JOBS_QUEUE: { sendBatch: async (msgs: any[]) => void sent.push(...msgs) } });
  const { ana } = await setup(env);
  const { key } = await appKey(env, ana);
  const made = (await (await handle(api("/v1/jobs", key, job(2)), env, fetch)).json()) as any;
  assert.equal(made.runs_by, "queue");
  assert.deepEqual(
    sent.map((m) => m.body.call),
    [`${made.id}:0`, `${made.id}:1`],
  );

  const gw = gateway(BUSY);
  const acks: string[] = [];
  const retries: [string, number][] = [];
  const msg = (call: string) => ({ body: { call }, ack: () => acks.push(call), retry: (o: any) => retries.push([call, o.delaySeconds]) });
  await consume({ messages: [msg(`${made.id}:0`), msg(`${made.id}:1`), msg(`${made.id}:1`)] } as any, env, gw.impl);
  assert.equal(gw.count(), BUSY_STEPS + 1, "the second delivery of call 1 is skipped");
  assert.deepEqual(acks, [`${made.id}:1`, `${made.id}:1`]);
  assert.equal(retries.length, 1);
  assert.equal(retries[0]![0], `${made.id}:0`);
  assert.ok(retries[0]![1] >= 55 && retries[0]![1] <= 60);
});

test("only the job's own key or owner sees it; cancel drops waiting calls; delete drops everything", async () => {
  const { env, ana, raj } = await setup();
  const { key } = await appKey(env, ana);
  const { key: other } = await appKey(env, ana, "second app");
  const { key: rajKey } = await appKey(env, raj, "raj app");
  const made = (await (await handle(api("/v1/jobs", key, job(3)), env, fetch)).json()) as any;

  assert.equal((await handle(api(`/v1/jobs/${made.id}`, other), env, fetch)).status, 404, "another app of the same owner");
  assert.equal((await handle(api(`/v1/jobs/${made.id}`, rajKey), env, fetch)).status, 404);
  assert.equal(((await (await handle(api("/v1/jobs", rajKey), env, fetch)).json()) as any).data.length, 0);

  // pages: the owner sees it, another member doesn't, an admin does on Everyone's
  const mine = await (await handle(req("/jobs", { cookie: ana }), env, fetch)).text();
  assert.match(mine, new RegExp(made.id));
  assert.match(mine, /AI Academy content/);
  const detail = await (await handle(req(`/jobs/${made.id}`, { cookie: ana }), env, fetch)).text();
  assert.match(detail, /news-2/);
  assert.doesNotMatch(detail, /item 2/, "the page shows no request or answer text");
  assert.equal((await handle(req(`/jobs/${made.id}`, { cookie: raj }), env, fetch)).headers.get("location"), "/jobs?m=job-missing");
  assert.doesNotMatch(await (await handle(req("/jobs", { cookie: raj }), env, fetch)).text(), new RegExp(made.id));
  const boss = await sessionCookie("boss@gmail.com");
  assert.match(await (await handle(req("/jobs?all=1", { cookie: boss }), env, fetch)).text(), new RegExp(made.id));

  // another member can't cancel it from the page; the owner can
  assert.equal((await handle(req("/jobs/cancel", { cookie: raj, form: { id: made.id } }), env, fetch)).headers.get("location"), "/jobs?m=job-missing");
  const cancelled = await handle(req("/jobs/cancel", { cookie: ana, form: { id: made.id } }), env, fetch);
  assert.equal(cancelled.headers.get("location"), `/jobs/${made.id}?m=job-cancelled`);
  const gw = gateway();
  await sweep(env, gw.impl);
  assert.equal(gw.count(), 0);
  const got = (await (await handle(api(`/v1/jobs/${made.id}`, key), env, fetch)).json()) as any;
  assert.equal(got.status, "cancelled");
  assert.ok(got.calls.every((c: any) => c.status === "cancelled"));
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM job_calls WHERE request IS NOT NULL").get() as any).n, 0);

  const del = await handle(api(`/v1/jobs/${made.id}`, key, undefined, "DELETE"), env, fetch);
  assert.equal(((await del.json()) as any).deleted, true);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM job_calls").get() as any).n, 0);
  assert.equal((await handle(api(`/v1/jobs/${made.id}`, key), env, fetch)).status, 404);
});

test("answers are dropped a day after the job ends; the daily cron leaves jobs alone", async () => {
  const { env, ana } = await setup();
  const { key } = await appKey(env, ana);
  const made = (await (await handle(api("/v1/jobs", key, job(1)), env, fetch)).json()) as any;
  await sweep(env, gateway().impl);
  const kept = env.DB.raw.prepare("SELECT expires_at, finished_at FROM jobs").get() as any;
  const hours = (Date.parse(kept.expires_at) - Date.parse(kept.finished_at)) / 3_600_000;
  assert.ok(hours > 23.9 && hours < 24.1);

  await worker.scheduled({ cron: "17 3 * * *" } as any, env);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get() as any).n, 1);

  env.DB.raw.prepare("UPDATE jobs SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  await worker.scheduled(CRON, env);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get() as any).n, 0);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM job_calls").get() as any).n, 0);
  assert.equal((await handle(api(`/v1/jobs/${made.id}`, key), env, fetch)).status, 404);
});

test("a person may have at most 20 open jobs, and the submission reader keeps only allowed fields", async () => {
  const { env, ana } = await setup();
  const { key } = await appKey(env, ana);
  for (let i = 0; i < 20; i++) assert.equal((await handle(api("/v1/jobs", key, job(1)), env, fetch)).status, 202);
  const over = await handle(api("/v1/jobs", key, job(1)), env, fetch);
  assert.equal(over.status, 429);
  assert.equal(((await over.json()) as any).error.type, "too_many_jobs");

  const s = readSubmission(
    { model: "dynamic/hub-fast", name: "Course Draft!", cache_ttl: 999999, params: { max_tokens: 5, model: "x" }, calls: [{ messages: [{ role: "user", content: "a" }], params: { temperature: 1 } }] },
    null,
  ) as any;
  assert.equal(s.model, "hub-fast");
  assert.equal(s.name, "coursedraft");
  assert.equal(s.cacheTtl, 86_400);
  assert.deepEqual(s.calls[0].body, { max_tokens: 5, temperature: 1, messages: [{ role: "user", content: "a" }] });
  assert.equal(readSubmission({ model: "hub-fast", name: "x", calls: [{ messages: [] }] }, "h").hasOwnProperty("error"), true);
});

test("the shared TypeScript client submits a job, reads it back and deletes it", async () => {
  const { HubClient } = await import("../../clients/typescript/hub.ts");
  const { env, ana } = await setup();
  const { key } = await appKey(env, ana);
  const through = (async (input: any, init: RequestInit = {}) => handle(new Request(String(input), init), env, fetch)) as typeof fetch;
  const hub = new HubClient("https://dash.example.workers.dev/v1", key, { fetchImpl: through, retries: 0 });
  const made = await hub.submitJob({ model: "hub-json", name: "course-draft", calls: [{ ref: "lesson-1", messages: [{ role: "user", content: "draft" }] }] });
  assert.equal(made.status, "queued");
  await sweep(env, gateway().impl);
  const got = await hub.getJob(made.id);
  assert.equal(got.calls![0]!.ref, "lesson-1");
  assert.equal(got.calls![0]!.content, "answer to draft");
  await hub.deleteJob(made.id);
  await assert.rejects(hub.getJob(made.id), /404/);
  const viaGateway = new HubClient("https://gateway.ai.cloudflare.com/v1/acct/llm-hub/compat", "t", { gateway: "llm-hub" });
  await assert.rejects(viaGateway.submitJob({ model: "hub-json", calls: [] }), /dashboard/);
});
