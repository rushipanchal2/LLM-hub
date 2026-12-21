import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/index.ts";
import { checkClaims } from "../src/auth.ts";
import { ORIGIN, fakeFetch, req, testEnv, unsignedJwt } from "./helpers.ts";

const CLIENT = "client-id.apps.googleusercontent.com";
const good = (nonce: string, email = "boss@gmail.com") => ({
  iss: "https://accounts.google.com",
  aud: CLIENT,
  exp: Math.floor(Date.now() / 1000) + 600,
  nonce,
  email,
  email_verified: true,
});

test("checkClaims refuses tokens from elsewhere, for another app, expired, with another nonce or unverified email", () => {
  assert.equal(checkClaims(good("n"), CLIENT, "n"), null);
  assert.match(String(checkClaims({ ...good("n"), iss: "https://evil.example" }, CLIENT, "n")), /isn't from Google/);
  assert.match(String(checkClaims({ ...good("n"), aud: "other" }, CLIENT, "n")), /another app/);
  assert.match(String(checkClaims({ ...good("n"), exp: 1 }, CLIENT, "n")), /expired/);
  assert.match(String(checkClaims(good("n"), CLIENT, "other")), /didn't match/);
  assert.match(String(checkClaims({ ...good("n"), email_verified: false }, CLIENT, "n")), /verified/);
  assert.match(String(checkClaims(null, CLIENT, "n")), /no readable/);
});

/** Runs /auth/login, then /auth/callback with Google answering for `email`. */
async function signIn(env: any, email: string, tamper: { state?: string } = {}) {
  const login = await handle(new Request(`${ORIGIN}/auth/login`), env, fetch);
  assert.equal(login.status, 302);
  const google = new URL(login.headers.get("location")!);
  assert.equal(google.origin, "https://accounts.google.com");
  assert.equal(google.searchParams.get("redirect_uri"), `${ORIGIN}/auth/callback`);
  assert.equal(google.searchParams.get("code_challenge_method"), "S256");
  const flowCookie = login.headers.get("set-cookie")!.split(";")[0];
  const nonce = google.searchParams.get("nonce")!;
  const state = tamper.state ?? google.searchParams.get("state")!;
  const ff = fakeFetch({ idToken: unsignedJwt(good(nonce, email)) });
  const res = await handle(req(`/auth/callback?code=abc&state=${state}`, { cookie: flowCookie }), env, ff.impl);
  return { res, ff };
}

test("an ADMIN_EMAILS account signs in and is added as admin; the code is swapped with the secret and PKCE verifier", async () => {
  const env = testEnv();
  const { res, ff } = await signIn(env, "Boss@Gmail.com");
  assert.equal(res.status, 303);
  assert.match(res.headers.get("set-cookie")!, /^hub_session=.+HttpOnly; Secure; SameSite=Lax/);
  const tokenCall = ff.seen[0];
  const form = new URLSearchParams(String(tokenCall.init.body));
  assert.equal(form.get("client_secret"), "google-secret");
  assert.ok((form.get("code_verifier") ?? "").length >= 43);
  const user = await env.DB.prepare("SELECT role FROM users WHERE email = ?").bind("boss@gmail.com").first();
  assert.equal(user.role, "admin");
});

test("an account that isn't on the list is turned away and gets no session", async () => {
  const env = testEnv();
  const { res } = await signIn(env, "stranger@gmail.com");
  assert.equal(res.status, 403);
  assert.match(await res.text(), /isn&#39;t on the hub&#39;s list/);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /hub_session=[^;]/);
});

test("a callback with the wrong state is refused before Google is asked", async () => {
  const env = testEnv();
  const { res, ff } = await signIn(env, "boss@gmail.com", { state: "forged" });
  assert.equal(res.status, 403);
  assert.equal(ff.seen.length, 0);
});

test("pages need a session; a forged cookie gets the sign-in page", async () => {
  const env = testEnv();
  const anon = await handle(req("/"), env, fetch);
  assert.match(await anon.text(), /Sign in with Google/);
  const forged = await handle(req("/", { cookie: "hub_session=eyJlbWFpbCI6ImJvc3NAZ21haWwuY29tIiwiZXhwIjo5OTk5OTk5OTk5fQ.AAAA" }), env, fetch);
  assert.match(await forged.text(), /Sign in with Google/);
});

test("until its secrets are set, every page is locked, so no session can be forged with an empty secret", async () => {
  const env = testEnv({ SESSION_SECRET: undefined, GOOGLE_CLIENT_ID: undefined });
  for (const path of ["/", "/auth/login", "/users", "/v1/models"]) {
    const res = await handle(req(path), env, fetch);
    assert.equal(res.status, 503, path);
    assert.match(await res.text(), /isn't set up yet/);
  }
  assert.equal((await handle(req("/", {}), testEnv({ SESSION_SECRET: "short" }), fetch)).status, 503);
});
