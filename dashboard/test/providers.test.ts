// The Providers page: one card per LLM provider with its connection, use today, models and routes, and a way for
// admins to store or replace a provider key in Cloudflare without the hub ever keeping or showing it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.ts";
import { maskPreview, routesFor, summarizeProviders } from "../src/providers.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

function adminEnv(extra: Record<string, unknown> = {}) {
  const env = testEnv(extra);
  env.DB.raw.exec("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')");
  return env;
}

const groqKey = { id: "k1", provider_slug: "groq", alias: "default", secret_preview: "gsk_...wxyz", modified_at: "2026-12-21 18:29:32", last_used_at: "2026-12-24" };

test("routesFor says where a provider sits in each hub model, embeddings included", () => {
  const w = routesFor("workers-ai");
  assert.deepEqual(w.find((r) => r.route === "hub-tools")?.positions, [1, 4]);
  assert.deepEqual(w.find((r) => r.route === "hub-embed")?.models, ["@cf/qwen/qwen3-embedding-0.6b"]);
  assert.equal(routesFor("oracle").length, 0);
});

test("a key preview never shows more than four characters", () => {
  assert.equal(maskPreview("gsk_...wxyz"), "••••wxyz");
  assert.equal(maskPreview("AIzaSyAbCdEf123"), "••••f123");
  assert.equal(maskPreview("..."), "••••");
});

test("provider states: no key stored, answering, planned, and unknown when keys can't be read", () => {
  const none = summarizeProviders({ limits: [], health: [], keys: { known: true, keys: [] }, neuronsToday: 0 });
  assert.equal(none.find((p) => p.slug === "custom-nebius")?.state, "no-key");
  assert.equal(none.find((p) => p.slug === "workers-ai")?.state, "idle");
  assert.equal(none.find((p) => p.slug === "oracle")?.state, "planned");
  const busy = summarizeProviders({
    limits: [],
    health: [{ provider: "groq", answered: 3, lastHour: 3, avgMs: 900, p95Ms: 1200, lastAnswer: "2026-12-24T19:20:00Z" }],
    keys: { known: false, reason: "no-token" },
    neuronsToday: 9_000,
  });
  assert.equal(busy.find((p) => p.slug === "groq")?.state, "working");
  assert.equal(busy.find((p) => p.slug === "groq")?.keys, null);
  assert.equal(busy.find((p) => p.slug === "workers-ai")?.state, "near-limit");
  assert.equal(busy.find((p) => p.slug === "cerebras")?.state, "unknown-key");
});

test("admins see a card per provider; members can't open the page", async () => {
  const env = adminEnv({ CF_GATEWAY_TOKEN: "gw-token" });
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('member@gmail.com','member',100,0,'x')").run();
  const ff = fakeFetch({ providerConfigs: { "llm-hub": [groqKey] } });
  const page = await (await handle(req("/providers", { cookie: await sessionCookie("boss@gmail.com") }), env, ff.impl)).text();
  for (const name of ["Groq", "Google Gemini", "Cloudflare Workers AI", "Cerebras", "Nebius Token Factory", "Own server (Oracle Cloud)"]) assert.ok(page.includes(name), name);
  assert.ok(page.includes("••••wxyz"));
  assert.ok(!page.includes("gsk_"));
  assert.ok(page.includes("No key stored"));
  const call = ff.seen.find((s) => s.url.includes("/provider_configs"))!;
  assert.equal((call.init.headers as any).authorization, "Bearer gw-token");
  const detail = await (await handle(req("/providers/groq", { cookie: await sessionCookie("boss@gmail.com") }), env, ff.impl)).text();
  assert.ok(detail.includes("hub-private") && detail.includes("first choice"));
  assert.ok(detail.includes("Replace key"));
  assert.equal((await handle(req("/providers", { cookie: await sessionCookie("member@gmail.com") }), env, ff.impl)).status, 403);
});

test("without the gateway token the page still works and says what to add", async () => {
  const env = adminEnv();
  const page = await (await handle(req("/providers/groq", { cookie: await sessionCookie("boss@gmail.com") }), env, fakeFetch().impl)).text();
  assert.ok(page.includes("CF_GATEWAY_TOKEN"));
  assert.ok(!page.includes('name="secret"'));
});

test("storing a key sends it to Cloudflare once, replaces an existing one, and keeps nothing of it", async () => {
  const env = adminEnv({ CF_GATEWAY_TOKEN: "gw-token" });
  const cookie = await sessionCookie("boss@gmail.com");
  const ff = fakeFetch({ providerConfigs: { "llm-hub": [groqKey] } });
  const secret = "gsk_live_secret_value_123";
  const res = await handle(req("/providers/groq/key", { cookie, form: { gateway: "llm-hub", secret } }), env, ff.impl);
  assert.equal(res.headers.get("location"), "/providers/groq?m=key-replaced");
  const put = ff.seen.find((s) => s.init.method === "PUT")!;
  assert.ok(put.url.endsWith("/provider_configs/k1"));
  assert.deepEqual(put.body, { secret });
  const neb = await handle(req("/providers/custom-nebius/key", { cookie, form: { gateway: "llm-hub", secret: "nebius_key_abcdef" } }), env, ff.impl);
  assert.equal(neb.headers.get("location"), "/providers/custom-nebius?m=key-saved");
  const post = ff.seen.find((s) => s.init.method === "POST" && s.url.includes("provider_configs"))!;
  assert.equal(post.body.provider_slug, "custom-nebius");
  const dump = JSON.stringify(env.DB.raw.prepare("SELECT * FROM audit").all());
  assert.ok(!dump.includes(secret) && dump.includes("groq on llm-hub"));
  // A gateway the provider isn't on, a provider that needs no key, and a short key are refused before Cloudflare.
  const before = ff.seen.length;
  for (const [slug, gateway, key] of [["custom-nebius", "llm-hub-private", "nebius_key_abcdef"], ["workers-ai", "llm-hub", "whatever123"], ["groq", "llm-hub", "short"]]) {
    const r = await handle(req(`/providers/${slug}/key`, { cookie, form: { gateway: gateway!, secret: key! } }), env, ff.impl);
    assert.equal(r.headers.get("location"), `/providers/${slug}?m=key-bad`);
  }
  assert.equal(ff.seen.length, before);
});

test("Cloudflare refusing the token leaves keys alone and says why", async () => {
  const env = adminEnv({ CF_GATEWAY_TOKEN: "read-only" });
  const r = await handle(req("/providers/groq/key", { cookie: await sessionCookie("boss@gmail.com"), form: { gateway: "llm-hub", secret: "gsk_live_secret_value_123" } }), env, fakeFetch({ configStatus: 403 }).impl);
  assert.equal(r.headers.get("location"), "/providers/groq?m=key-refused");
});

test("the Providers page says which provider has room now and which is resting, for shared and private routes", async () => {
  const env = adminEnv();
  const soon = new Date(Date.now() + 120_000).toISOString();
  env.DB.raw.exec(`INSERT INTO model_state (provider, model, rest_until, rest_reason, last_error_at, last_status, last_error)
    VALUES ('cerebras','gpt-oss-120b','${soon}','too many calls this minute (429)','${new Date().toISOString()}',429,'too many calls this minute (429)')`);
  const page = await (await handle(req("/providers", { cookie: await sessionCookie("boss@gmail.com") }), env, fakeFetch().impl)).text();
  assert.ok(page.includes("Routing right now") && page.includes("Private route right now"));
  assert.ok(page.includes("resting") && page.includes("too many calls this minute (429)") && page.includes("has room"));
  const priv = page.slice(page.indexOf("Private route right now"));
  assert.ok(!priv.includes("gemini") && priv.includes("glm-4.7-flash"));
});

test("the Overview says the daily number is the hub's own cap, not a provider's", async () => {
  const env = adminEnv();
  const page = await (await handle(req("/", { cookie: await sessionCookie("boss@gmail.com") }), env, fakeFetch().impl)).text();
  assert.ok(page.includes("your own cap of 1,000"));
  assert.ok(page.includes("a cap set in this hub"));
});
