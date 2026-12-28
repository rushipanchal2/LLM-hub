import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateNebiusUsd, estimateNeurons, providerOf, summarize, type HealthRow } from "../src/health.ts";
import { answeredBy } from "../src/hub.ts";
import type { LimitRow } from "../src/limits.ts";

const now = new Date("2026-12-22T12:00:00.000Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const row = (r: Partial<HealthRow>): HealthRow => ({
  at: ago(30), model: "hub-fast", served_by: "groq/openai/gpt-oss-120b", status: 200, ms: 400, tokens_in: 500, tokens_out: 300, error: null, ...r,
});

test("answeredBy reads the gateway's provider and model headers, else the model in the answer", () => {
  assert.equal(answeredBy(new Headers({ "cf-aig-provider": "workers-ai", "cf-aig-model": "@cf/meta/llama-3.1-8b-instruct-fp8-fast" })), "workers-ai/@cf/meta/llama-3.1-8b-instruct-fp8-fast");
  assert.equal(answeredBy(new Headers(), { model: "gpt-oss-120b" }), "gpt-oss-120b");
  assert.equal(answeredBy(new Headers()), null);
});

test("providerOf knows the hub's providers, and Groq's and Cerebras's old model-only rows", () => {
  assert.equal(providerOf("groq/openai/gpt-oss-120b"), "groq");
  assert.equal(providerOf("workers-ai/@cf/meta/llama-3.1-8b-instruct-fp8-fast"), "workers-ai");
  assert.equal(providerOf("openai/gpt-oss-120b"), "groq");
  assert.equal(providerOf("gpt-oss-120b"), "cerebras");
  assert.equal(providerOf("something/else"), null);
  assert.equal(providerOf(null), null);
});

test("estimateNeurons uses Cloudflare's per-model rates", () => {
  assert.equal(Math.round(estimateNeurons("@cf/meta/llama-3.1-8b-instruct-fp8-fast", 500, 300) * 10) / 10, 12.5);
  assert.equal(estimateNeurons("unknown", 500, 300), 0);
});

test("summarize counts answers per provider, failures and backups per route, and leaves refusals out", () => {
  const h = summarize(
    [
      row({}),
      row({ served_by: "cerebras/gpt-oss-120b", ms: 900 }),
      row({ served_by: "workers-ai/@cf/meta/llama-3.1-8b-instruct-fp8-fast", at: ago(5) }),
      row({ served_by: null, status: 502, error: "all_failed", ms: 3000 }),
      row({ served_by: null, status: 429, error: "daily_limit", ms: 0 }), // refused by the dashboard
    ],
    now,
    null,
  );
  assert.deepEqual(h.providers.map((p) => p.provider).sort(), ["cerebras", "groq", "workers-ai"]);
  assert.equal(h.providers.find((p) => p.provider === "workers-ai")!.lastHour, 1);
  const fast = h.routes.find((r) => r.route === "hub-fast")!;
  assert.equal(fast.calls, 4);
  assert.equal(fast.failed, 1);
  assert.equal(fast.fellBack, 3);
  assert.ok(h.neuronsToday > 12 && h.neuronsToday < 13);
  assert.deepEqual(h.warnings, []);
});

test("summarize warns on failures, backups, limits nearly used and Workers AI neurons", () => {
  const failing = Array.from({ length: 6 }, (_, i) => row({ at: ago(i), status: 502, served_by: null, error: "x", ms: 100 }));
  const backups = Array.from({ length: 6 }, () => row({ model: "hub-json", served_by: "groq/openai/gpt-oss-120b" }));
  const neurons = Array.from({ length: 700 }, () => row({ model: "hub-json", served_by: "workers-ai/@cf/meta/llama-3.1-8b-instruct-fp8-fast", at: ago(60) }));
  const limits = [{ provider: "groq", model: "openai/gpt-oss-120b", usedShare: 0.9, resets: "rolling" } as LimitRow];
  const w = summarize([...failing, ...backups, ...neurons], now, limits).warnings.join("\n");
  assert.match(w, /hub-fast failed 6 of its last 6 calls/);
  assert.match(w, /hub-json: \d+% of answered calls came from a backup provider, not google-ai-studio/);
  assert.match(w, /groq openai\/gpt-oss-120b has used 90%/);
  assert.match(w, /Workers AI has used about \d+% of today's 10,000 free neurons/);
});

test("Nebius: known provider, priced per token, and a warning when a day's credit use runs high", () => {
  assert.equal(providerOf("custom-nebius/openai/gpt-oss-120b"), "custom-nebius");
  assert.equal(estimateNebiusUsd("openai/gpt-oss-120b", 1_000_000, 1_000_000), 0.75);
  assert.equal(estimateNebiusUsd("unknown/model", 1_000_000, 1_000_000), 0);
  const one = summarize([row({ served_by: "custom-nebius/openai/gpt-oss-120b", tokens_in: 1000, tokens_out: 500 })], now, null);
  assert.equal(one.nebiusUsdToday, 0.00045);
  assert.deepEqual(one.warnings, []);
  assert.deepEqual(one.providers.map((p) => p.provider), ["custom-nebius"]);
  const many = Array.from({ length: 1200 }, () => row({ served_by: "custom-nebius/openai/gpt-oss-120b", tokens_in: 1000, tokens_out: 500 }));
  assert.match(summarize(many, now, null).warnings.join("\n"), /Nebius has used about \$0\.54 of its \$25 credit today/);
});
