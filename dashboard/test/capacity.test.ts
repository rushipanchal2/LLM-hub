// GET /v1/capacity: calls left today for the key's person and app, the background share, each provider's free
// limit from Cloudflare's analytics, and the Overview's warnings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/index.ts";
import { backgroundLeft } from "../src/capacity.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

async function appWithKey(dailyRequests: number) {
  const env = testEnv();
  await env.DB.prepare("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')").run();
  const cookie = await sessionCookie("boss@gmail.com");
  const made = await handle(req("/apps", { cookie, form: { name: "academy", daily_requests: String(dailyRequests) } }), env, fetch);
  const id = made.headers.get("location")!.split("#")[1];
  const keyPage = await (await handle(req("/apps/key", { cookie, form: { app: id, name: "server" } }), env, fetch)).text();
  const key = /hubk_[A-Za-z0-9_-]+/.exec(keyPage)![0];
  return { env, id, key };
}

function api(path: string, key: string, body?: unknown) {
  return req(path, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("background room follows the jobs rule: stop at the share of the tighter limit, live calls count", () => {
  assert.deepEqual(backgroundLeft([{ used: 0, limit: 500, left: 500 }], 0.7), { cap: 350, left: 350 });
  assert.deepEqual(backgroundLeft([{ used: 100, limit: 1000, left: 900 }, { used: 400, limit: 500, left: 100 }], 0.7), { cap: 350, left: 0 });
  assert.deepEqual(backgroundLeft([{ used: 10, limit: 1000, left: 990 }, { used: 10, limit: 500, left: 490 }], 0.5), { cap: 250, left: 240 });
});

test("/v1/capacity tells an app what it has left today, per provider too, without prompts", async () => {
  const { env, id, key } = await appWithKey(10);
  const analytics = {
    data: {
      viewer: {
        accounts: [
          {
            aiGatewayRequestsAdaptiveGroups: [
              { count: 60, sum: { tokensIn: 1000, tokensOut: 500, erroredRequests: 0 }, dimensions: { gateway: "llm-hub", provider: "groq", model: "openai/gpt-oss-20b" } },
            ],
          },
        ],
      },
    },
  };
  const ff = fakeFetch({ analytics });
  await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "a private question" }] }), env, ff.impl);
  await handle(api("/v1/chat/completions", key, { model: "hub-fast", messages: [{ role: "user", content: "x" }] }), env, ff.impl);

  const res = await handle(api("/v1/capacity", key), env, ff.impl);
  assert.equal(res.status, 200);
  const cap = (await res.json()) as any;
  assert.equal(cap.object, "hub.capacity");
  assert.deepEqual(cap.app, { id, name: "academy", used: 2, limit: 10, left: 8 });
  assert.equal(cap.person.left, 998);
  assert.equal(cap.background.share, 0.7);
  assert.equal(cap.background.stops_at, 7); // 70% of the app's 10, the tighter limit
  assert.equal(cap.background.left, 5);
  const groq20 = cap.providers.find((p: any) => p.provider === "groq" && p.model === "openai/gpt-oss-20b");
  assert.equal(groq20.requests_today, 60);
  assert.equal(groq20.requests_left, 40);
  assert.equal(groq20.paid_from, "free tier");
  assert.equal(cap.providers.find((p: any) => p.provider === "cerebras").paid_from, "credit");
  assert.equal(cap.routes.find((r: any) => r.route === "hub-fast").calls_24h, 2);
  assert.ok(!JSON.stringify(cap).includes("a private question"));
});

test("/v1/capacity still answers when the analytics call fails, and needs a key", async () => {
  const { env, key } = await appWithKey(10);
  const broken = async (input: any) =>
    String(input).endsWith("/graphql") ? new Response("no", { status: 403 }) : fakeFetch().impl(input);
  const cap = (await (await handle(api("/v1/capacity", key), env, broken as typeof fetch)).json()) as any;
  assert.equal(cap.app.left, 10);
  assert.deepEqual(cap.providers, []);
  assert.match(cap.analytics_error, /analytics token/);
  assert.equal((await handle(req("/v1/capacity", {}), env, fetch)).status, 401);
});
