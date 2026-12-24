// POST /v1/embeddings: hub-embed is Qwen3 Embedding 0.6B on Workers AI, called through the public gateway with the
// server's token. Same model and daily-limit rules as chat, one call counted per request, no text in the log.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

async function appWithKey(dailyRequests: number, models = "") {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  const cookie = await sessionCookie("boss@gmail.com");
  const made = await handle(req("/apps", { cookie, form: { name: "academy", daily_requests: String(dailyRequests) } }), env, fetch);
  const id = made.headers.get("location")!.split("#")[1];
  if (models) await env.DB.prepare("UPDATE apps SET models = ? WHERE id = ?").bind(models, id).run();
  const keyPage = await (await handle(req("/apps/key", { cookie, form: { app: id, name: "server" } }), env, fetch)).text();
  const key = /hubk_[A-Za-z0-9_-]+/.exec(keyPage)![0];
  return { env, id, key };
}

const post = (path: string, key: string, body: unknown) =>
  req(path, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });

test("embeddings go to Workers AI's Qwen3 model on the public gateway and come back in OpenAI's shape", async () => {
  const { env, key } = await appWithKey(10);
  const ff = fakeFetch();
  const res = await handle(post("/v1/embeddings", key, { model: "hub-embed", input: ["lesson one", "lesson two"] }), env, ff.impl);
  assert.equal(res.status, 200);
  const out = (await res.json()) as any;
  assert.equal(out.object, "list");
  assert.equal(out.model, "hub-embed");
  assert.equal(out.data.length, 2);
  assert.deepEqual(out.data[1], { object: "embedding", index: 1, embedding: [0.1, 0.2, 1] });
  const call = ff.seen.find((s) => s.url.includes("/ai/v1/embeddings"))!;
  assert.equal(call.body.model, "@cf/qwen/qwen3-embedding-0.6b");
  assert.equal((call.init.headers as any)["cf-aig-gateway-id"], "llm-hub");
  const row = (await env.DB.prepare("SELECT model, served_by, status, tokens_in FROM request_log").first()) as any;
  assert.equal(row.model, "hub-embed");
  assert.equal(row.served_by, "workers-ai/@cf/qwen/qwen3-embedding-0.6b");
  assert.equal(row.status, 200);
  assert.ok(row.tokens_in > 0);
});

test("a single text works, chat refuses the embedding route, and the app's limits still hold", async () => {
  const { env, key } = await appWithKey(1);
  const ff = fakeFetch();
  assert.equal((await handle(post("/v1/embeddings", key, { input: "one text" }), env, ff.impl)).status, 200);
  const chat = await handle(post("/v1/chat/completions", key, { model: "hub-embed", messages: [{ role: "user", content: "x" }] }), env, ff.impl);
  assert.equal(chat.status, 400);
  const second = await handle(post("/v1/embeddings", key, { input: "again" }), env, ff.impl);
  assert.equal(second.status, 429);
  assert.equal(((await second.json()) as any).error.type, "app_daily_limit");
});

test("embeddings refuse a chat route, an app without hub-embed, and bad input", async () => {
  const limited = await appWithKey(10, "hub-fast");
  const ff = fakeFetch();
  assert.equal((await handle(post("/v1/embeddings", limited.key, { input: "x" }), limited.env, ff.impl)).status, 403);
  const { env, key } = await appWithKey(10);
  assert.equal((await handle(post("/v1/embeddings", key, { model: "hub-fast", input: "x" }), env, ff.impl)).status, 403);
  assert.equal((await handle(post("/v1/embeddings", key, { input: [] }), env, ff.impl)).status, 400);
  assert.equal((await handle(post("/v1/embeddings", key, { input: Array(101).fill("x") }), env, ff.impl)).status, 400);
  assert.equal(ff.seen.filter((s) => s.url.includes("/ai/v1/embeddings")).length, 0);
});

test("a Workers AI answer without provider headers is still credited to workers-ai, so its neurons are counted", async () => {
  const { answeredBy } = await import("../src/hub.ts");
  const { providerOf } = await import("../src/health.ts");
  const by = answeredBy(new Headers(), { model: "@cf/ibm-granite/granite-4.0-h-micro" });
  assert.equal(by, "workers-ai/@cf/ibm-granite/granite-4.0-h-micro");
  assert.equal(providerOf(by), "workers-ai");
  assert.equal(answeredBy(new Headers(), { model: "gpt-oss-120b" }), "gpt-oss-120b");
});
