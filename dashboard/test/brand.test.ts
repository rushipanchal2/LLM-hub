// The hub's own logo: the sailboat tile that matches ShipAI Academy's, on every page and as the browser icon.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { handle } from "../src/index.ts";
import { LOGO_SVG } from "../src/brand.ts";
import { fakeFetch, req, sessionCookie, testEnv } from "./helpers.ts";

test("the icons are served without signing in, as real pictures", async () => {
  const env = testEnv();
  const ff = fakeFetch();
  const svg = await handle(req("/favicon.svg"), env, ff.impl);
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(await svg.text(), LOGO_SVG);
  const ico = new Uint8Array(await (await handle(req("/favicon.ico"), env, ff.impl)).arrayBuffer());
  assert.deepEqual([...ico.slice(0, 6)], [0, 0, 1, 0, 3, 0]); // an icon file with three sizes
  const apple = await handle(req("/apple-touch-icon.png"), env, ff.impl);
  assert.equal(apple.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await apple.arrayBuffer()).slice(1, 4)], [0x50, 0x4e, 0x47]);
});

test("the sign-in page and signed-in pages show the logo and link the icons", async () => {
  const env = testEnv();
  env.DB.raw.exec("INSERT INTO users (email, role, daily_requests, private_access, added_at) VALUES ('boss@gmail.com','admin',1000,1,'x')");
  const ff = fakeFetch();
  for (const cookie of [undefined, await sessionCookie("boss@gmail.com")]) {
    const page = await (await handle(req("/", cookie ? { cookie } : {}), env, ff.impl)).text();
    assert.ok(page.includes(LOGO_SVG));
    assert.ok(page.includes('href="/favicon.svg"') && page.includes('href="/apple-touch-icon.png"'));
  }
});

test("the logo in the code is the one in brand/, in the academy's colours", () => {
  const file = readFileSync(new URL("../../brand/llm-hub-tile.svg", import.meta.url), "utf8").trim();
  assert.equal(LOGO_SVG, file);
  for (const colour of ["#4F46E5", "#F4A51C", "#fff"]) assert.ok(LOGO_SVG.includes(colour), colour);
});
