import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIMITS, countByModel, limitRows, parseLimit, withOverrides } from "../src/limits.ts";
import { html, normalizeEmail, sign, unsign } from "../src/util.ts";

test("parseLimit reads plain numbers, k and m, and treats blank or junk as unknown", () => {
  assert.equal(parseLimit("14,400"), 14400);
  assert.equal(parseLimit("14.4k"), 14400);
  assert.equal(parseLimit("1m"), 1_000_000);
  assert.equal(parseLimit(""), null);
  assert.equal(parseLimit("lots"), null);
  assert.equal(parseLimit("-5"), null);
});

test("countByModel leaves out the routes' own steps", () => {
  const c = countByModel([
    { count: 2, sum: { tokensIn: 5, tokensOut: 5, erroredRequests: 1 }, dimensions: { gateway: "llm-hub", provider: "groq", model: "m" } },
    { count: 2, sum: { tokensIn: 1, tokensOut: 1, erroredRequests: 0 }, dimensions: { gateway: "llm-hub-private", provider: "groq", model: "m" } },
    { count: 7, sum: { tokensIn: 0, tokensOut: 0, erroredRequests: 7 }, dimensions: { gateway: "llm-hub", provider: "unknown", model: "groq/m" } },
  ]);
  assert.deepEqual(c.get("groq|m"), { requests: 4, tokens: 12, errors: 1 });
  assert.equal(c.size, 1);
});

test("limitRows works out what's left and the used share; unknown limits stay unknown", () => {
  const rows = limitRows(
    withOverrides(DEFAULT_LIMITS, [
      { provider: "groq", model: "openai/gpt-oss-120b", rpm: 30, rpd: 1000, tpm: null, tpd: null, note: null, updated_by: "a", updated_at: "t" },
    ]),
    new Map([["groq|openai/gpt-oss-120b", { requests: 950, tokens: 10, errors: 0 }]]),
    new Map(),
  );
  const groq = rows.find((r) => r.provider === "groq")!;
  assert.equal(groq.requestsLeft, 50);
  assert.equal(groq.usedShare, 0.95);
  assert.equal(groq.edited?.by, "a");
  const gemini = rows.find((r) => r.model === "gemini-embedding-001")!;
  assert.equal(gemini.requestsLeft, null);
  assert.equal(gemini.usedShare, null);
  assert.deepEqual(groq.routes.includes("hub-private"), true, "routes come from the route lists");
});

test("signed values can't be changed or used after they expire", async () => {
  const token = await sign({ email: "a@gmail.com", exp: Date.now() / 1000 + 60 }, "s");
  assert.equal((await unsign<{ email: string; exp: number }>(token, "s"))?.email, "a@gmail.com");
  assert.equal(await unsign(token, "other"), null);
  const [value, sig] = token.split(".");
  const swapped = Buffer.from(JSON.stringify({ email: "b@gmail.com", exp: Date.now() / 1000 + 60 })).toString("base64url");
  assert.equal(await unsign(`${swapped}.${sig}`, "s"), null);
  assert.equal(await unsign(await sign({ exp: Date.now() / 1000 - 1 }, "s"), "s"), null);
  assert.ok(value);
});

test("html escapes values and emails are checked and lower-cased", () => {
  assert.equal(String(html`<p>${'"<x>&'}</p>`), "<p>&quot;&lt;x&gt;&amp;</p>");
  assert.equal(normalizeEmail(" A.B@Gmail.COM "), "a.b@gmail.com");
  assert.equal(normalizeEmail("nope"), null);
  assert.equal(normalizeEmail("a@b.c<script>"), null);
});
