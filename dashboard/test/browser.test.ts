// What real browsers send: the bug where every form failed, and the pages added for many users.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, sameOrigin } from "../src/index.ts";
import { ORIGIN, fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

async function withAdmin() {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  return { env, admin: await sessionCookie("boss@gmail.com") };
}

test("a key can be made when the browser sends Origin: null (the live bug), as Chrome does under some referrer policies", async () => {
  const { env, admin } = await withAdmin();
  const res = await handle(
    req("/keys", { cookie: admin, headers: { origin: "null", "sec-fetch-site": "same-origin" }, form: { name: "phone" } }),
    env,
    fetch,
  );
  assert.equal(res.status, 200);
  assert.match(await res.text(), /hubk_/);
});

test("the origin check takes same-site signals and refuses cross-site ones", () => {
  const url = new URL(`${ORIGIN}/keys`);
  const r = (h: Record<string, string>) => new Request(url, { method: "POST", headers: h });
  assert.equal(sameOrigin(r({ origin: ORIGIN }), url), true);
  assert.equal(sameOrigin(r({ origin: "https://evil.example" }), url), false);
  assert.equal(sameOrigin(r({ origin: "null", "sec-fetch-site": "same-origin" }), url), true);
  assert.equal(sameOrigin(r({ origin: "null", "sec-fetch-site": "cross-site" }), url), false);
  assert.equal(sameOrigin(r({ "sec-fetch-site": "same-site" }), url), false);
  assert.equal(sameOrigin(r({ referer: `${ORIGIN}/keys` }), url), true);
  assert.equal(sameOrigin(r({ referer: `${ORIGIN}.evil.example/keys` }), url), false);
  assert.equal(sameOrigin(r({}), url), false);
});

test("pages send a referrer policy that keeps Origin on form posts, and load only the dashboard's own script", async () => {
  const { env, admin } = await withAdmin();
  const res = await handle(req("/keys", { cookie: admin }), env, fetch);
  assert.equal(res.headers.get("referrer-policy"), "same-origin");
  assert.match(res.headers.get("content-security-policy")!, /script-src 'self'/);
  const js = await handle(req("/app.js"), env, fetch);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type")!, /javascript/);
});

test("the playground sends instructions as a system message, asks hub-json for JSON, and refuses an empty message", async () => {
  const { env, admin } = await withAdmin();
  const ff = fakeFetch();
  await handle(req("/playground", { cookie: admin, form: { model: "hub-json", system: "Be brief.", prompt: "Give a fruit" } }), env, ff.impl);
  const sent = ff.seen.find((s) => s.url.includes("/chat/completions"))!;
  assert.deepEqual(sent.body.messages[0], { role: "system", content: "Be brief." });
  assert.deepEqual(sent.body.response_format, { type: "json_object" });
  const empty = await (await handle(req("/playground", { cookie: admin, form: { model: "hub-fast", prompt: "   " } }), env, ff.impl)).text();
  assert.match(empty, /Write a message first/);
  assert.equal(ff.seen.length, 1);
});

test("admins see setup gaps and can run live checks; members can't open Setup", async () => {
  const env = testEnv({ CF_ANALYTICS_TOKEN: undefined });
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, added_at) VALUES ('boss@gmail.com','admin',1000,'x'),('m@gmail.com','member',10,'x')").run();
  const admin = await sessionCookie("boss@gmail.com");
  const overview = await (await handle(req("/", { cookie: admin }), env, fakeFetch().impl)).text();
  assert.match(overview, /Setup isn't finished: the analytics token/);
  const ff = fakeFetch();
  const live = await (await handle(req("/status", { cookie: admin, form: {} }), env, ff.impl)).text();
  assert.match(live, /Live: test call to hub-fast/);
  assert.match(live, /Worked in/);
  assert.match(live, /CF_ANALYTICS_TOKEN secret isn&#39;t set yet/);
  assert.equal((await handle(req("/status", { cookie: await sessionCookie("m@gmail.com") }), env, fetch)).status, 403);
});

test("an admin can revoke someone's keys without removing them, and sign-ins are recorded", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/users/add", { cookie: admin, form: { email: "pal@gmail.com", role: "member", daily_requests: "20" } }), env, fetch);
  const pal = await sessionCookie("pal@gmail.com");
  await handle(req("/keys", { cookie: pal, form: { name: "a" } }), env, fetch);
  await handle(req("/keys", { cookie: pal, form: { name: "b" } }), env, fetch);
  const page = await (await handle(req("/users", { cookie: admin }), env, fetch)).text();
  assert.match(page, /2 keys/);
  assert.match(page, /hasn&#39;t signed in yet/);
  const r = await handle(req("/users/revoke-keys", { cookie: admin, form: { email: "pal@gmail.com" } }), env, fetch);
  assert.equal(r.headers.get("location"), "/users?m=keys-revoked");
  const live = await env.DB.prepare("SELECT COUNT(*) n FROM api_keys WHERE email = 'pal@gmail.com' AND revoked_at IS NULL").first();
  assert.equal(live.n, 0);
  assert.ok(await env.DB.prepare("SELECT * FROM users WHERE email = 'pal@gmail.com'").first());
});

test("the overview shows each person their own last 7 days", async () => {
  const { env, admin } = await withAdmin();
  await handle(req("/playground", { cookie: admin, form: { model: "hub-fast", prompt: "hi" } }), env, fakeFetch().impl);
  const page = await (await handle(req("/", { cookie: admin }), env, fakeFetch().impl)).text();
  assert.match(page, /Your last 7 days/);
  assert.equal((page.match(/class="b"/g) ?? []).length, 7);
});

test("a trailing slash still finds the page, sign-out works as a link, and a bare callback goes home", async () => {
  const { env, admin } = await withAdmin();
  assert.equal((await handle(req("/keys/", { cookie: admin }), env, fetch)).status, 200);
  const out = await handle(req("/auth/logout"), env, fetch);
  assert.equal(out.status, 303);
  assert.match(out.headers.get("set-cookie")!, /hub_session=;/);
  assert.equal((await handle(req("/auth/callback"), env, fetch)).headers.get("location"), "/");
});
