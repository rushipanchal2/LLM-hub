// The router: which provider answers. The tests replay what went wrong on 2026-12-27 as well as the rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.ts";
import { DEFAULT_LIMITS } from "../src/limits.ts";
import { ROUTE_CHAINS } from "../src/providers.ts";
import { badAnswer, bodyFor, dayStart, gatewayRefused, pacificMidnight, readFailure, restSeconds, roomFor, tryOrder, type HourRow, type StateRow, type Step } from "../src/router.ts";
import { req, sessionCookie, testEnv } from "./helpers.ts";

const now = new Date("2026-12-27T15:20:30.000Z");
const PRIVATE: Step[] = ROUTE_CHAINS["hub-private"]!.map(([provider, model]) => ({ provider, model }));
const hour = (provider: string, model: string, ok: number, extra: Partial<HourRow> = {}): HourRow => ({ provider, model, hour: "2026-12-27T13", ok, failed: 0, tokens_in: 0, tokens_out: 0, ...extra });
const state = (provider: string, model: string, extra: Partial<StateRow>): StateRow => ({ provider, model, minute: null, minute_calls: 0, minute_tokens: 0, rest_until: null, rest_reason: null, streak: 0, last_ok_at: null, last_error_at: null, last_status: null, last_error: null, ...extra });
const names = (rooms: Step[]) => rooms.map((r) => `${r.provider}/${r.model}`);

test("2026-12-27: with Groq's 300 calls used and Cerebras at 5 a minute, a learner's call goes to Workers AI", () => {
  const hours = [hour("groq", "openai/gpt-oss-120b", 124), hour("groq", "qwen/qwen3.8-27b", 107), hour("groq", "openai/gpt-oss-20b", 105)];
  const states = [state("cerebras", "gpt-oss-120b", { minute: "2026-12-27T15:20", minute_calls: 5 })];
  const order = tryOrder(roomFor(PRIVATE, hours, states, DEFAULT_LIMITS, now, true));
  assert.equal(order[0]!.provider, "workers-ai");
  assert.equal(order.length, PRIVATE.length, "full providers are still tried, last");
  assert.equal(order.find((r) => r.model === "openai/gpt-oss-120b")!.why, "today's free calls are used");
});

test("a provider resting after an error goes to the back, and comes back when its rest is over", () => {
  const rest = [state("groq", "openai/gpt-oss-120b", { rest_until: "2026-12-27T15:21:00.000Z", rest_reason: "x" })];
  assert.equal(names(tryOrder(roomFor(PRIVATE, [], rest, DEFAULT_LIMITS, now, true))).at(-1), "groq/openai/gpt-oss-120b");
  const later = new Date("2026-12-27T15:21:01.000Z");
  assert.equal(names(tryOrder(roomFor(PRIVATE, [], rest, DEFAULT_LIMITS, later, true)))[0], "groq/openai/gpt-oss-120b");
});

test("shared routes leave 4,000 of Workers AI's neurons for learners", () => {
  const used = [hour("workers-ai", "@cf/zai-org/glm-4.7-flash", 400, { tokens_in: 400_000, tokens_out: 110_000 })]; // about 6,200 neurons
  const glm = (isPrivate: boolean) => roomFor([{ provider: "workers-ai", model: "@cf/zai-org/glm-4.7-flash" }], used, [], DEFAULT_LIMITS, now, isPrivate)[0]!;
  assert.equal(glm(false).state, "full");
  assert.equal(glm(true).state, "ready");
});

test("each provider's free day starts when the provider says", () => {
  assert.equal(pacificMidnight(now).toISOString(), "2026-12-27T08:00:00.000Z");
  assert.equal(dayStart("workers-ai", now).toISOString(), "2026-12-27T00:00:00.000Z");
  assert.equal(dayStart("groq", now).toISOString(), "2026-12-26T15:20:30.000Z");
});

test("each provider gets a request it accepts", () => {
  const body = { messages: [], seed: 7, temperature: 0, response_format: { type: "json_object" } };
  const gemini = bodyFor({ provider: "google-ai-studio", model: "gemini-3.6-flash" }, body, "hub-long");
  assert.ok(!("seed" in gemini), "Gemini answers 400 to seed");
  assert.equal(gemini.model, "google-ai-studio/gemini-3.6-flash");
  const wai = bodyFor({ provider: "workers-ai", model: "@cf/zai-org/glm-4.7-flash" }, body, "hub-long");
  assert.equal(wai.max_tokens, 8192, "without it Workers AI stops at 256 tokens");
  assert.deepEqual(wai.chat_template_kwargs, { enable_thinking: false });
  assert.equal(bodyFor({ provider: "workers-ai", model: "@cf/openai/gpt-oss-20b" }, { ...body, max_tokens: 300 }, "hub-private").max_tokens, 300);
  assert.equal(bodyFor({ provider: "groq", model: "openai/gpt-oss-120b" }, body, "hub-json").seed, 7);
});

test("failures: how long a provider rests", () => {
  const day = readFailure(429, "Rate limit reached for model on requests per day (RPD): Limit 100. Please try again in 14m24s.", null);
  assert.deepEqual([day.kind, restSeconds(day, 0)], ["day", 864]);
  const minute = readFailure(429, "tokens per minute (TPM)", "7");
  assert.deepEqual([minute.kind, restSeconds(minute, 0)], ["minute", 20]);
  assert.equal(restSeconds(readFailure(400, "", null), 0), 0, "one odd request doesn't take a provider out");
  assert.equal(restSeconds(readFailure(503, "", null), 0), 0, "nor does one hiccup");
  assert.equal(restSeconds(readFailure(503, "", null), 2), 120);
  assert.equal(restSeconds(readFailure(401, "", null), 0), 3600);
  assert.ok(gatewayRefused(401, '{"success":false,"error":[{"code": 2009,"message":"Unauthorized"}]}'));
  assert.ok(!gatewayRefused(401, '{"error":{"message":"Invalid API key"}}'));
});

test("a 200 answer that is empty, cut off or broken JSON doesn't count", () => {
  const a = (content: string, finish_reason = "stop") => ({ choices: [{ message: { content }, finish_reason }] });
  const json = { response_format: { type: "json_object" } };
  assert.equal(badAnswer(a("hi"), {}), null);
  assert.equal(badAnswer(a(""), {}), "the answer was empty");
  assert.equal(badAnswer(a("half an ans", "length"), {}), "the answer was cut off");
  assert.equal(badAnswer(a("half an ans", "length"), { max_tokens: 50 }), null, "the app asked for 50");
  assert.equal(badAnswer(a('{"a": 1'), json), "the answer was not valid JSON");
  assert.equal(badAnswer(a('```json\n{"a": 1}\n```'), json), null);
});

// ---------------------------------------------------------------- whole calls

async function hub(answers: Record<string, () => Response | Promise<Response>>) {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  const cookie = await sessionCookie("boss@gmail.com");
  const key = /hubk_[A-Za-z0-9_-]+/.exec(await (await handle(req("/keys", { cookie, form: { name: "k" } }), env, fetch)).text())![0];
  const asked: string[] = [];
  const impl = (async (url: any, init: any) => {
    const model = JSON.parse(init.body).model as string;
    asked.push(model);
    return (answers[model] ?? answers["*"]!)();
  }) as typeof fetch;
  const call = (model: string, extra: Record<string, unknown> = {}) =>
    handle(req("/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "user", content: "a private question" }], ...extra }) }), env, impl);
  return { env, call, asked, cookie, impl };
}
const says = (content: string) => () => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
const no = (status: number, text = "{}") => () => new Response(text, { status });

test("a call moves on after a full provider, remembers it, and the next call goes straight past it", async () => {
  const h = await hub({ "groq/openai/gpt-oss-120b": no(429, '{"error":{"message":"requests per day (RPD): Limit 100; a private question"}}'), "*": says("ok") });
  const first = await h.call("hub-private");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-hub-served-by"), "groq/qwen/qwen3.8-27b");
  assert.equal(first.headers.get("x-hub-tried"), "2");
  await h.call("hub-private");
  assert.deepEqual(h.asked, ["groq/openai/gpt-oss-120b", "groq/qwen/qwen3.8-27b", "groq/qwen/qwen3.8-27b"]);
  const log = h.env.DB.raw.prepare("SELECT served_by, tries FROM request_log ORDER BY id").all() as any[];
  assert.equal(log[0].tries, "groq/openai/gpt-oss-120b: today's free limit is used (429)");
  assert.equal(log[1].tries, null);
  const stored = JSON.stringify([log, h.env.DB.raw.prepare("SELECT * FROM model_state").all(), h.env.DB.raw.prepare("SELECT * FROM model_hours").all()]);
  assert.ok(!stored.includes("private question"), "a provider's error text is never stored");
  assert.equal((h.env.DB.raw.prepare("SELECT requests FROM usage").get() as any).requests, 2, "one call counts once, however many providers it tried");
});

test("when every provider is busy the app gets one clear 429 with a time to come back", async () => {
  const h = await hub({ "*": no(429) });
  const res = await h.call("hub-private");
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.equal(((await res.json()) as any).error.type, "providers_busy");
  assert.equal(h.asked.length, ROUTE_CHAINS["hub-private"]!.length);
});

test("a request no provider accepts is a 400, and takes nobody out of the list", async () => {
  const h = await hub({ "*": no(400) });
  assert.equal((await h.call("hub-json")).status, 400);
  assert.equal((h.env.DB.raw.prepare("SELECT COUNT(*) AS n FROM model_state WHERE rest_until IS NOT NULL").get() as any).n, 0);
});

test("a cut-off answer is only used when nobody gives a whole one", async () => {
  const cut = () => new Response(JSON.stringify({ choices: [{ message: { content: "half" }, finish_reason: "length" }] }));
  const h = await hub({ "google-ai-studio/gemini-3.6-flash": cut, "cerebras/gpt-oss-120b": says("whole") });
  assert.equal(((await (await h.call("hub-long")).json()) as any).choices[0].message.content, "whole");
  const only = await hub({ "google-ai-studio/gemini-3.6-flash": cut, "*": no(503) });
  assert.equal(((await (await only.call("hub-long")).json()) as any).choices[0].message.content, "half");
});

test("a stream is passed through from the first provider that starts one", async () => {
  const sse = () => new Response("data: hi\n\n", { headers: { "content-type": "text/event-stream" } });
  const h = await hub({ "groq/openai/gpt-oss-120b": no(429), "*": sse });
  const res = await h.call("hub-private", { stream: true });
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(await res.text(), "data: hi\n\n");
  assert.equal((h.env.DB.raw.prepare("SELECT served_by FROM request_log").get() as any).served_by, "groq/qwen/qwen3.8-27b");
});

test("if the gateway refuses the hub's token at this address, Cloudflare's own route answers as before", async () => {
  const h = await hub({ "dynamic/hub-private": says("old way"), "*": no(401, '{"success":false,"error":[{"code":2009,"message":"Unauthorized"}]}') });
  const res = await h.call("hub-private", { seed: 7 });
  assert.equal(res.status, 200);
  assert.deepEqual(h.asked, ["groq/openai/gpt-oss-120b", "dynamic/hub-private"]);
});

test("private data only ever goes to providers that keep no inputs", () => {
  assert.ok(PRIVATE.every((s) => ["groq", "cerebras", "workers-ai"].includes(s.provider)));
});
