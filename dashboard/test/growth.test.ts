// Apps with their own keys and limits, the call log and Activity page, the Connect page, model routes an admin can
// add or turn off, providers an admin can add, and the daily clean-up.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { handle } from "../src/index.ts";
import { pruneLog } from "../src/db.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

async function setup() {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('ana@gmail.com','member',100,0,'x')").run();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('raj@gmail.com','member',100,0,'x')").run();
  return { env, admin: await sessionCookie("boss@gmail.com"), ana: await sessionCookie("ana@gmail.com"), raj: await sessionCookie("raj@gmail.com") };
}

async function makeApp(env: any, cookie: string, form: Record<string, string> | [string, string][]) {
  const body = new URLSearchParams(form as any).toString();
  const res = await handle(
    new Request("https://dash.example.workers.dev/apps", {
      method: "POST",
      headers: { cookie, origin: "https://dash.example.workers.dev", "content-type": "application/x-www-form-urlencoded" },
      body,
    }),
    env,
    fetch,
  );
  assert.equal(res.status, 303);
  const id = res.headers.get("location")!.split("#")[1];
  assert.match(id, /^app_/);
  return id;
}

async function appKey(env: any, cookie: string, app: string): Promise<string> {
  const res = await handle(req("/apps/key", { cookie, form: { app, name: "server" } }), env, fetch);
  assert.equal(res.status, 200);
  const key = /hubk_[A-Za-z0-9_-]+/.exec(await res.text())![0];
  return key;
}

function api(path: string, key: string, body?: unknown) {
  return req(path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("an app gets its own key and daily limit, and its calls are counted for the app and its owner", async () => {
  const { env, ana } = await setup();
  const id = await makeApp(env, ana, { name: "Academy tutor", description: "course help", daily_requests: "2" });
  const key = await appKey(env, ana, id);
  const ff = fakeFetch();

  const ok = await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "hi" }] }), env, ff.impl);
  assert.equal(ok.status, 200);
  const sent = ff.seen.find((s) => s.url.includes("/chat/completions"))!;
  assert.equal(JSON.parse(sent.init.headers instanceof Headers ? sent.init.headers.get("cf-aig-metadata")! : (sent.init.headers as any)["cf-aig-metadata"]).app, id);

  await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "hi" }] }), env, ff.impl);
  const third = await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "hi" }] }), env, ff.impl);
  assert.equal(third.status, 429);
  assert.equal((await third.json() as any).error.type, "app_daily_limit");

  const usage = (await (await handle(api("/v1/usage", key), env, ff.impl)).json()) as any;
  assert.deepEqual(usage.app, { id, name: "Academy tutor", used: 2, limit: 2, left: 0 });
  assert.equal(usage.person.used, 2);

  const page = await (await handle(req("/apps", { cookie: ana }), env, ff.impl)).text();
  assert.match(page, /Academy tutor/);
  assert.match(page, /2 of 2 calls today/);
});

test("an app limited to some models can't call others, and /v1/models lists only its models", async () => {
  const { env, ana } = await setup();
  const id = await makeApp(env, ana, [["name", "json only"], ["daily_requests", "50"], ["models", "hub-json"]]);
  const key = await appKey(env, ana, id);
  const models = (await (await handle(api("/v1/models", key), env, fetch)).json()) as any;
  assert.deepEqual(models.data.map((m: any) => m.id), ["hub-json"]);
  const refused = await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "x" }] }), env, fakeFetch().impl);
  assert.equal(refused.status, 403);
});

test("an app that's turned off or removed stops its keys at once", async () => {
  const { env, ana } = await setup();
  const id = await makeApp(env, ana, { name: "proto", daily_requests: "50" });
  const key = await appKey(env, ana, id);
  await handle(req("/apps/update", { cookie: ana, form: { app: id, name: "proto", daily_requests: "50", disabled: "1" } }), env, fetch);
  assert.equal((await handle(api("/v1/models", key), env, fetch)).status, 401);
  await handle(req("/apps/update", { cookie: ana, form: { app: id, name: "proto", daily_requests: "50", disabled: "0" } }), env, fetch);
  assert.equal((await handle(api("/v1/models", key), env, fetch)).status, 200);
  await handle(req("/apps/remove", { cookie: ana, form: { app: id } }), env, fetch);
  assert.equal((await handle(api("/v1/models", key), env, fetch)).status, 401);
});

test("people can't see or change each other's apps; an admin can", async () => {
  const { env, ana, raj, admin } = await setup();
  const id = await makeApp(env, ana, { name: "ana's app", daily_requests: "50" });
  assert.doesNotMatch(await (await handle(req("/apps", { cookie: raj }), env, fetch)).text(), /ana&#39;s app/);
  const hijack = await handle(req("/apps/key", { cookie: raj, form: { app: id, name: "mine now" } }), env, fetch);
  assert.equal(hijack.headers.get("location"), "/apps?m=app-missing");
  const rename = await handle(req("/apps/update", { cookie: raj, form: { app: id, name: "pwned", daily_requests: "1" } }), env, fetch);
  assert.equal(rename.headers.get("location"), "/apps?m=app-missing");

  // The admin sees everyone's apps, and a key made there belongs to the app's owner.
  assert.match(await (await handle(req("/apps?all=1", { cookie: admin }), env, fetch)).text(), /ana&#39;s app/);
  const key = await appKey(env, admin, id);
  const usage = (await (await handle(api("/v1/usage", key), env, fetch)).json()) as any;
  assert.equal(usage.person.email, "ana@gmail.com");
});

test("every call lands in the call log, without prompts, and Activity shows it by model, app and failure", async () => {
  const { env, ana, admin } = await setup();
  const id = await makeApp(env, ana, { name: "tutor", daily_requests: "50" });
  const key = await appKey(env, ana, id);
  await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "secret prompt text" }] }), env, fakeFetch().impl);
  await handle(api("/v1/chat/completions", key, { model: "hub-long", messages: [{ role: "user", content: "x" }] }), env, fakeFetch({ gatewayStatus: 429 }).impl);
  await handle(api("/v1/chat/completions", key, { model: "hub-private", messages: [{ role: "user", content: "x" }] }), env, fakeFetch().impl);

  const rows = env.DB.raw.prepare("SELECT * FROM request_log ORDER BY id").all() as any[];
  assert.equal(rows.length, 3);
  assert.equal(rows[0].served_by, "google-ai-studio/gemini-3.5-flash-lite");
  assert.match(rows[1].tries, /^google-ai-studio\/gemini-3.6-flash: too many calls this minute \(429\) > cerebras\/gpt-oss-120b/);
  assert.equal(rows[0].tokens_in, 7);
  assert.equal(rows[1].status, 429);
  assert.equal(rows[2].error, "model_not_allowed");
  assert.ok(!JSON.stringify(rows).includes("secret prompt text"));

  const mine = await (await handle(req("/activity", { cookie: ana }), env, fetch)).text();
  assert.match(mine, /<b>3<\/b><span>calls/);
  assert.match(mine, /67%/); // 2 of 3 failed
  assert.match(mine, /model_not_allowed/);
  assert.match(mine, />tutor</);
  assert.doesNotMatch(mine, /<th>Person<\/th>/);

  const onlyErrors = await (await handle(req("/activity?errors=1", { cookie: ana }), env, fetch)).text();
  assert.match(onlyErrors, /<b>2<\/b><span>calls/);

  const everyone = await (await handle(req("/activity?all=1", { cookie: admin }), env, fetch)).text();
  assert.match(everyone, /<th>Person<\/th>/);
  assert.match(everyone, /By person/);
});

test("someone who isn't an admin can't see other people's activity", async () => {
  const { env, ana, raj } = await setup();
  const id = await makeApp(env, ana, { name: "tutor", daily_requests: "50" });
  await handle(api("/v1/chat/completions", await appKey(env, ana, id), { model: "hub-fast", messages: [{ role: "user", content: "x" }] }), env, fakeFetch().impl);
  const page = await (await handle(req("/activity?all=1&user=ana%40gmail.com", { cookie: raj }), env, fetch)).text();
  assert.match(page, /<b>0<\/b><span>calls/);
  assert.doesNotMatch(page, /ana@gmail.com/);
});

test("Connect shows the base URL, endpoints and which models are open", async () => {
  const { env, ana } = await setup();
  const page = await (await handle(req("/connect", { cookie: ana }), env, fetch)).text();
  assert.match(page, /HUB_BASE_URL=https:\/\/dash.example.workers.dev\/v1/);
  assert.match(page, /GET \/v1\/usage/);
  assert.match(page, /<code>hub-private<\/code> <span class="badge warn">private<\/span><\/td><td>[^<]+<\/td><td><span class="badge">no<\/span>/);
});

test("/v1/health answers without a key; the API sends no CORS headers", async () => {
  const { env } = await setup();
  const res = await handle(req("/v1/health"), env, fetch);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).ok, true);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("an admin can add a model route and turn one off; a member can't", async () => {
  const { env, admin, ana } = await setup();
  const add = await handle(req("/limits/route-add", { cookie: admin, form: { name: "hub-vision", label: "images", private: "0" } }), env, fetch);
  assert.equal(add.headers.get("location"), "/limits?m=route-added");
  const bad = await handle(req("/limits/route-add", { cookie: admin, form: { name: "Bad Name!", label: "" } }), env, fetch);
  assert.equal(bad.headers.get("location"), "/limits?m=bad-route");
  const key = /hubk_[A-Za-z0-9_-]+/.exec(await (await handle(req("/keys", { cookie: ana, form: { name: "k" } }), env, fetch)).text())![0];
  const ff = fakeFetch();
  assert.equal((await handle(api("/v1/chat/completions", key, { model: "hub-vision", messages: [{ role: "user", content: "x" }] }), env, ff.impl)).status, 200);
  assert.equal(ff.seen.find((s) => s.url.includes("/chat/completions"))!.body.model, "dynamic/hub-vision");

  await handle(req("/limits/route", { cookie: admin, form: { name: "hub-vision", enabled: "0" } }), env, fetch);
  assert.equal((await handle(api("/v1/chat/completions", key, { model: "hub-vision", messages: [{ role: "user", content: "x" }] }), env, ff.impl)).status, 403);
  assert.equal((await handle(req("/limits/route-add", { cookie: ana, form: { name: "hub-x", label: "" } }), env, fetch)).status, 403);
});

test("an admin can add a provider for a new platform, and it shows with today's usage", async () => {
  const { env, admin } = await setup();
  const res = await handle(
    req("/limits/add", { cookie: admin, form: { provider: "mistral", model: "mistral-small-latest", routes: "hub-fast, nope", rpd: "1k", tpd: "", console: "https://console.mistral.ai" } }),
    env,
    fetch,
  );
  assert.equal(res.headers.get("location"), "/limits?m=provider-added");
  const bad = await handle(req("/limits/add", { cookie: admin, form: { provider: "x", model: "y", console: "javascript:alert(1)" } }), env, fetch);
  assert.equal(bad.headers.get("location"), "/limits?m=provider-bad");

  const analytics = {
    data: { viewer: { accounts: [{ aiGatewayRequestsAdaptiveGroups: [{ count: 40, sum: { tokensIn: 100, tokensOut: 50, erroredRequests: 0 }, dimensions: { gateway: "llm-hub", provider: "mistral", model: "mistral-small-latest" } }] }] } },
  };
  const page = await (await handle(req("/", { cookie: admin }), env, fakeFetch({ analytics }).impl)).text();
  assert.match(page, /mistral-small-latest/);
  assert.match(page, /40 <span class="muted">\/ 1,000<\/span>/);
  assert.match(page, /960 left/);

  const save = await handle(req("/limits", { cookie: admin, form: { provider: "mistral", model: "mistral-small-latest", rpd: "2000" } }), env, fetch);
  assert.equal(save.headers.get("location"), "/limits?m=limit-saved");
  const row = env.DB.raw.prepare("SELECT * FROM limit_overrides WHERE provider = 'mistral'").get() as any;
  assert.equal(row.rpd, 2000);
  assert.equal(row.routes, "hub-fast");
  assert.equal(row.extra, 1);
});

test("the daily job drops call-log rows older than 30 days", async () => {
  const { env } = await setup();
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
  env.DB.raw.prepare("INSERT INTO request_log (at, email, source, model, status, ms) VALUES (?, 'ana@gmail.com', 'api', 'hub-fast', 200, 5)").run(old);
  env.DB.raw.prepare("INSERT INTO request_log (at, email, source, model, status, ms) VALUES (?, 'ana@gmail.com', 'api', 'hub-fast', 200, 5)").run(new Date().toISOString());
  await worker.scheduled({ cron: "17 3 * * *" } as any, env);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM request_log").get() as any).n, 1);
  assert.equal(await pruneLog(env.DB), 0);
});

test("every page has the sidebar, the theme script, and admin links only for admins", async () => {
  const { env, ana, admin } = await setup();
  for (const path of ["/", "/apps", "/keys", "/connect", "/activity", "/playground", "/jobs"]) {
    const page = await (await handle(req(path, { cookie: ana }), env, fetch)).text();
    assert.match(page, /<aside class="side">/, path);
    assert.match(page, /src="\/theme.js"/, path);
    assert.doesNotMatch(page, /href="\/users"/, path);
  }
  assert.match(await (await handle(req("/", { cookie: admin }), env, fetch)).text(), /href="\/users"/);
  const theme = await handle(req("/theme.js"), env, fetch);
  assert.match(theme.headers.get("content-type")!, /javascript/);
});

test("an app can name each call's job and ask for the answer cache; private routes never cache", async () => {
  const { env, ana } = await setup();
  await env.DB.prepare("UPDATE users SET private_access = 1 WHERE email = 'ana@gmail.com'").run();
  const id = await makeApp(env, ana, { name: "AI Academy", daily_requests: "50" });
  const key = await appKey(env, ana, id);
  const ff = fakeFetch();
  const header = (i: number, name: string) => {
    const h = ff.seen.filter((s) => s.url.includes("/chat/completions"))[i].init.headers as any;
    return h instanceof Headers ? h.get(name) : (h[name] ?? null);
  };
  const call = (model: string, extra: Record<string, string>) =>
    handle(
      req("/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...extra },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
      }),
      env,
      ff.impl,
    );

  assert.equal((await call("hub-json", { "x-hub-job": "Course-Draft <b>", "x-hub-cache-ttl": "3600" })).status, 200);
  assert.equal(header(0, "cf-aig-cache-ttl"), "3600");
  assert.equal(header(0, "cf-aig-skip-cache"), null);
  assert.equal(JSON.parse(header(0, "cf-aig-metadata")).tags, "dashboard-api,course-draftb");

  assert.equal((await call("hub-private", { "x-hub-job": "tutor-answer", "x-hub-cache-ttl": "3600" })).status, 200);
  assert.equal(header(1, "cf-aig-cache-ttl"), null);
  assert.equal(header(1, "cf-aig-skip-cache"), "true");

  assert.equal((await call("hub-fast", { "x-hub-cache-ttl": "soon" })).status, 200);
  assert.equal(header(2, "cf-aig-skip-cache"), "true");

  const jobs = await env.DB.prepare("SELECT job FROM request_log ORDER BY id").all<{ job: string | null }>();
  assert.deepEqual(jobs.results.map((r) => r.job), ["course-draftb", "tutor-answer", null]);
  const page = await (await handle(req("/activity", { cookie: ana }), env, ff.impl)).text();
  assert.match(page, /By job/);
  assert.match(page, /tutor-answer/);
});

test("Activity prices Nebius calls (the one provider on credit) and the Overview shows today's Nebius spend", async () => {
  const { env, ana } = await setup();
  const now = new Date().toISOString();
  const insert = env.DB.raw.prepare(
    "INSERT INTO request_log (at, email, source, model, served_by, status, ms, tokens_in, tokens_out) VALUES (?, 'ana@gmail.com', 'api', 'hub-fast', ?, 200, 400, ?, ?)",
  );
  insert.run(now, "groq/openai/gpt-oss-120b", 1_000_000, 1_000_000);
  insert.run(now, "custom-nebius/openai/gpt-oss-120b", 1_000_000, 1_000_000);
  const page = await (await handle(req("/activity", { cookie: ana }), env, fetch)).text();
  assert.match(page, /<b>\$0\.75<\/b><span>cost: Nebius credit used/);
  const overview = await (await handle(req("/", { cookie: ana }), env, fakeFetch().impl)).text();
  assert.match(overview, /Nebius today:<\/b> about \$0\.75 of the \$25 credit/);
});
