import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/index.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

async function withAdmin() {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  return { env, admin: await sessionCookie("boss@gmail.com") };
}

test("an admin adds a member, who can sign in but can't open admin pages", async () => {
  const { env, admin } = await withAdmin();
  const added = await handle(req("/users/add", { cookie: admin, form: { email: " Friend@Gmail.com ", role: "member", daily_requests: "50", private_access: "0" } }), env, fetch);
  assert.equal(added.headers.get("location"), "/users?m=added");
  const again = await handle(req("/users/add", { cookie: admin, form: { email: "friend@gmail.com", role: "member", daily_requests: "50" } }), env, fetch);
  assert.equal(again.headers.get("location"), "/users?m=exists");

  const list = await (await handle(req("/users", { cookie: admin }), env, fetch)).text();
  assert.match(list, /friend@gmail.com/);
  assert.match(list, /user.add/);

  const member = await sessionCookie("friend@gmail.com");
  assert.equal((await handle(req("/", { cookie: member }), env, fakeFetch().impl)).status, 200);
  assert.equal((await handle(req("/users", { cookie: member }), env, fetch)).status, 403);
  assert.equal((await handle(req("/limits", { cookie: member }), env, fetch)).status, 403);
  const sneaky = await handle(req("/users/add", { cookie: member, form: { email: "x@gmail.com", role: "admin", daily_requests: "1" } }), env, fetch);
  assert.equal(sneaky.status, 403);
});

test("forms posted from another site are refused", async () => {
  const { env, admin } = await withAdmin();
  const res = await handle(
    req("/users/add", { cookie: admin, headers: { origin: "https://evil.example" }, form: { email: "x@gmail.com", role: "admin", daily_requests: "1" } }),
    env,
    fetch,
  );
  assert.equal(res.status, 403);
  assert.equal(await env.DB.prepare("SELECT * FROM users WHERE email = 'x@gmail.com'").first(), null);
});

test("the last admin can't be removed, demoted or switched off; bad input is refused", async () => {
  const { env, admin } = await withAdmin();
  await env.DB.prepare("INSERT INTO users (email, role, added_at) VALUES ('other@gmail.com','member','x')").run();
  const remove = await handle(req("/users/remove", { cookie: admin, form: { email: "boss@gmail.com" } }), env, fetch);
  assert.equal(remove.headers.get("location"), "/users?m=last-admin");
  const demote = await handle(req("/users/update", { cookie: admin, form: { email: "boss@gmail.com", role: "member", daily_requests: "5", disabled: "0" } }), env, fetch);
  assert.equal(demote.headers.get("location"), "/users?m=last-admin");
  const off = await handle(req("/users/update", { cookie: admin, form: { email: "boss@gmail.com", role: "admin", daily_requests: "5", disabled: "1" } }), env, fetch);
  assert.equal(off.headers.get("location"), "/users?m=last-admin");
  const bad = await handle(req("/users/add", { cookie: admin, form: { email: "not-an-email", role: "member", daily_requests: "5" } }), env, fetch);
  assert.equal(bad.headers.get("location"), "/users?m=bad-email");
  const big = await handle(req("/users/add", { cookie: admin, form: { email: "a@gmail.com", role: "member", daily_requests: "9999999" } }), env, fetch);
  assert.equal(big.headers.get("location"), "/users?m=bad-input");
});

test("a removed user loses their session and keys at once", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/users/add", { cookie: admin, form: { email: "temp@gmail.com", role: "member", daily_requests: "10" } }), env, fetch);
  const temp = await sessionCookie("temp@gmail.com");
  const made = await (await handle(req("/keys", { cookie: temp, form: { name: "laptop" } }), env, fetch)).text();
  const key = /(hubk_[A-Za-z0-9_-]+)/.exec(made)![1];
  await handle(req("/users/remove", { cookie: admin, form: { email: "temp@gmail.com" } }), env, fetch);
  assert.match(await (await handle(req("/", { cookie: temp }), env, fetch)).text(), /no longer has access/);
  const api = await handle(req("/v1/models", { headers: { authorization: `Bearer ${key}` } }), env, fetch);
  assert.equal(api.status, 401);
});

test("keys are shown once, stored only as a hash, and work on /v1 until revoked", async () => {
  const { env, admin } = await withAdmin();
  const page = await (await handle(req("/keys", { cookie: admin, form: { name: "script" } }), env, fetch)).text();
  const key = /(hubk_[A-Za-z0-9_-]+)/.exec(page)![1];
  const stored = await env.DB.prepare("SELECT * FROM api_keys").first();
  assert.notEqual(stored.hash, key);
  assert.ok(!JSON.stringify(stored).includes(key));
  assert.doesNotMatch(await (await handle(req("/keys", { cookie: admin }), env, fetch)).text(), new RegExp(key));

  const ff = fakeFetch();
  const models = await (await handle(req("/v1/models", { headers: { authorization: `Bearer ${key}` } }), env, ff.impl)).json();
  assert.deepEqual(models.data.map((m: any) => m.id), ["hub-embed", "hub-fast", "hub-json", "hub-long", "hub-reason", "hub-tools", "hub-private"]);

  const chat = await handle(
    req("/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "hub-fast", messages: [{ role: "user", content: "hi" }] }),
    }),
    env,
    ff.impl,
  );
  assert.equal(chat.status, 200);
  assert.equal((await chat.json()).choices[0].message.content, "hello there");
  const sent = ff.seen.find((s) => s.url.includes("/chat/completions"))!;
  assert.equal(sent.url, "https://gateway.ai.cloudflare.com/v1/acct123/llm-hub/compat/chat/completions");
  const h = new Headers(sent.init.headers);
  assert.equal(h.get("cf-aig-authorization"), "Bearer gateway-token");
  assert.equal(h.get("authorization"), null, "the provider keys stay in the gateway");
  assert.equal(h.get("cf-aig-collect-log-payload"), "false");
  assert.equal(JSON.parse(h.get("cf-aig-metadata")!).user, "boss@gmail.com");
  assert.equal(sent.body.model, "google-ai-studio/gemini-3.5-flash-lite");
  const used = await env.DB.prepare("SELECT * FROM usage WHERE email = 'boss@gmail.com'").first();
  assert.deepEqual([used.requests, used.tokens_in, used.tokens_out], [1, 7, 3]);

  const id = stored.id;
  await handle(req("/keys/revoke", { cookie: admin, form: { id } }), env, fetch);
  const after = await handle(req("/v1/models", { headers: { authorization: `Bearer ${key}` } }), env, fetch);
  assert.equal(after.status, 401);
});

test("hub-private goes to the private gateway only for users with private access", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/users/add", { cookie: admin, form: { email: "m@gmail.com", role: "member", daily_requests: "10", private_access: "0" } }), env, fetch);
  const m = await sessionCookie("m@gmail.com");
  const ff = fakeFetch();
  const refused = await (await handle(req("/playground", { cookie: m, form: { model: "hub-private", prompt: "my resume" } }), env, ff.impl)).text();
  assert.match(refused, /isn&#39;t open to you/);
  assert.equal(ff.seen.length, 0);

  const ok = await (await handle(req("/playground", { cookie: admin, form: { model: "hub-private", prompt: "my resume" } }), env, ff.impl)).text();
  assert.match(ok, /hello there/);
  const h = new Headers(ff.seen[0].init.headers);
  assert.match(ff.seen[0].url, /\/llm-hub-private\/compat\//);
  assert.equal(h.get("cf-aig-authorization"), "Bearer private-gateway-token");

  const env2 = testEnv({ HUB_PRIVATE_TOKEN: undefined });
  await env2.DB.prepare("INSERT INTO users (email, role, private_access, added_at) VALUES ('boss@gmail.com','admin',1,'x')").run();
  const r = await (await handle(req("/playground", { cookie: admin }), env2, fetch)).text();
  assert.doesNotMatch(r, /value="hub-private"/);
});

test("a user's daily allowance stops calls with 429, and failed calls count as errors", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/users/add", { cookie: admin, form: { email: "few@gmail.com", role: "member", daily_requests: "1" } }), env, fetch);
  const few = await sessionCookie("few@gmail.com");
  const ff = fakeFetch({ gatewayStatus: 429 });
  const first = await (await handle(req("/playground", { cookie: few, form: { model: "hub-fast", prompt: "a" } }), env, ff.impl)).text();
  assert.match(first, /Every provider for &quot;hub-fast&quot; is at its limit/);
  assert.doesNotMatch(first, /provider said no/, "a provider's own text can repeat the request, so it isn't shown");
  const tried = ff.seen.length;
  assert.equal(tried, 8, "every provider of the route was asked");
  const second = await (await handle(req("/playground", { cookie: few, form: { model: "hub-fast", prompt: "b" } }), env, ff.impl)).text();
  assert.match(second, /used your 1 calls for today/);
  assert.equal(ff.seen.length, tried);
  const used = await env.DB.prepare("SELECT requests, errors FROM usage WHERE email = 'few@gmail.com'").first();
  assert.deepEqual([used.requests, used.errors], [1, 1]);
});

test("the overview shows usage from Cloudflare against the limits, and admins can correct a limit", async () => {
  const { env, admin } = await withAdmin();
  const analytics = {
    data: { viewer: { accounts: [{ aiGatewayRequestsAdaptiveGroups: [
      { count: 4, sum: { tokensIn: 100_000, tokensOut: 150_000, erroredRequests: 0 }, dimensions: { gateway: "llm-hub", provider: "cerebras", model: "gpt-oss-120b" } },
      { count: 9, sum: { tokensIn: 0, tokensOut: 0, erroredRequests: 9 }, dimensions: { gateway: "llm-hub", provider: "unknown", model: "groq/llama-3.3-70b-versatile" } },
      { count: 3, sum: { tokensIn: 0, tokensOut: 0, erroredRequests: 0 }, dimensions: { gateway: "someone-elses", provider: "cerebras", model: "gpt-oss-120b" } },
    ] }] } },
  };
  const page = await (await handle(req("/", { cookie: admin }), env, fakeFetch({ analytics }).impl)).text();
  assert.match(page, /250K <span class="muted">\/ 1M<\/span>/); // cerebras tokens today against 1M a day
  assert.match(page, /25% used/);
  assert.match(page, /750K left/);

  const save = await handle(req("/limits", { cookie: admin, form: { provider: "google-ai-studio", model: "gemini-3.6-flash", rpm: "10", rpd: "250", tpm: "250k", tpd: "", note: "from AI Studio" } }), env, fetch);
  assert.equal(save.headers.get("location"), "/limits?m=limit-saved");
  const after = await (await handle(req("/", { cookie: admin }), env, fakeFetch().impl)).text();
  assert.match(after, /0 <span class="muted">\/ 250<\/span>/);
  assert.match(after, /from AI Studio/);

  const unknown = await handle(req("/limits", { cookie: admin, form: { provider: "x", model: "y", rpm: "1" } }), env, fetch);
  assert.equal(unknown.headers.get("location"), "/limits");
  assert.equal(await env.DB.prepare("SELECT * FROM limit_overrides WHERE provider = 'x'").first(), null);
});

test("the overview still opens when Cloudflare's analytics fail, and says so", async () => {
  const { env, admin } = await withAdmin();
  const page = await (await handle(req("/", { cookie: admin }), env, fakeFetch({ analytics: { errors: [{ message: "not authorized" }] } }).impl)).text();
  assert.match(page, /Couldn't read usage from Cloudflare: Cloudflare analytics: not authorized/);
});

test("pages escape what users typed and send a strict content policy", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/keys", { cookie: admin, form: { name: "<script>alert(1)</script>" } }), env, fetch);
  const res = await handle(req("/keys", { cookie: admin }), env, fetch);
  const text = await res.text();
  assert.doesNotMatch(text, /<script>/);
  assert.match(text, /&lt;script&gt;/);
  assert.match(res.headers.get("content-security-policy")!, /default-src 'none'/);
  const flash = await (await handle(req("/users?m=<b>hi</b>", { cookie: admin }), env, fetch)).text();
  assert.doesNotMatch(flash, /<b>hi<\/b>/);
});
