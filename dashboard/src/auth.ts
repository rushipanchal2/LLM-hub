// Sign in with Google (OpenID Connect, authorization code flow with PKCE), and the session cookie after it.
//
// The ID token comes straight from Google's token endpoint over TLS, in exchange for a one-time code plus the client
// secret, so per OpenID Connect Core 3.1.3.7 its issuer, audience, expiry and nonce are checked here instead of its
// signature. Only verified Google emails on the users list (or in ADMIN_EMAILS) get a session.

import type { Env, Fetch } from "./env.ts";
import { adminEmails, markSeen, userForSignIn } from "./db.ts";
import { base64url, cookie, fromBase64url, getCookie, normalizeEmail, randomToken, sha256, sign, unsign } from "./util.ts";

export const SESSION_COOKIE = "hub_session";
const FLOW_COOKIE = "hub_signin";
const SESSION_HOURS = 12;
const FLOW_MINUTES = 10;

type Flow = { state: string; nonce: string; verifier: string; exp: number };
export type Session = { email: string; exp: number };

function redirectUri(url: URL): string {
  return `${url.origin}/auth/callback`;
}

/** Sends the browser to Google's sign-in page. */
export async function startSignIn(env: Env, url: URL): Promise<Response> {
  const flow: Flow = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(48),
    exp: Math.floor(Date.now() / 1000) + FLOW_MINUTES * 60,
  };
  const google = new URL(env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth");
  google.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(url),
    response_type: "code",
    scope: "openid email",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: base64url(await sha256(flow.verifier)),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return new Response(null, {
    status: 302,
    headers: { location: google.toString(), "set-cookie": cookie(FLOW_COOKIE, await sign(flow, env.SESSION_SECRET), FLOW_MINUTES * 60) },
  });
}

export type SignInResult = { ok: true; email: string; setCookie: string } | { ok: false; reason: string; email?: string };

/** Handles Google's redirect back: checks the flow, swaps the code for an ID token, checks it, and opens a session. */
export async function finishSignIn(env: Env, doFetch: Fetch, request: Request, url: URL): Promise<SignInResult> {
  const flow = await unsign<Flow>(getCookie(request, FLOW_COOKIE), env.SESSION_SECRET);
  if (!flow) return { ok: false, reason: "The sign-in took too long or started in another browser. Try again." };
  if (url.searchParams.get("error")) return { ok: false, reason: "Google sign-in was cancelled." };
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.get("state") !== flow.state) return { ok: false, reason: "The sign-in reply didn't match. Try again." };

  const res = await doFetch(env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(url),
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }).toString(),
  });
  if (!res.ok) return { ok: false, reason: `Google refused the sign-in (HTTP ${res.status}).` };
  const idToken = ((await res.json()) as { id_token?: string }).id_token;
  const claims = idToken ? decodeJwtPayload(idToken) : null;
  const problem = checkClaims(claims, env.GOOGLE_CLIENT_ID, flow.nonce);
  if (problem) return { ok: false, reason: problem };

  const email = normalizeEmail(claims!.email);
  if (!email) return { ok: false, reason: "Google didn't send an email address." };
  const user = await userForSignIn(env.DB, email, adminEmails(env.ADMIN_EMAILS));
  if (!user) return { ok: false, reason: "This Google account isn't on the hub's list. Ask an admin to add it.", email };
  await markSeen(env.DB, email);

  const session: Session = { email, exp: Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600 };
  return { ok: true, email, setCookie: cookie(SESSION_COOKIE, await sign(session, env.SESSION_SECRET), SESSION_HOURS * 3600) };
}

export function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64url(parts[1])));
  } catch {
    return null;
  }
}

/** Returns why the ID token can't be used, or null when it's fine. */
export function checkClaims(claims: Record<string, unknown> | null, clientId: string, nonce: string): string | null {
  if (!claims) return "Google's reply had no readable ID token.";
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") return "The ID token isn't from Google.";
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) return "The ID token is for another app.";
  if (typeof claims.exp !== "number" || claims.exp < Date.now() / 1000) return "The ID token has expired. Try again.";
  if (claims.nonce !== nonce) return "The sign-in reply didn't match. Try again.";
  if (claims.email_verified !== true) return "Google hasn't verified this account's email address.";
  return null;
}

/** The signed-in email from the session cookie, or null. The caller still checks the user is on the list. */
export async function readSession(env: Env, request: Request): Promise<Session | null> {
  return unsign<Session>(getCookie(request, SESSION_COOKIE), env.SESSION_SECRET);
}

export function clearSessionCookies(): string[] {
  return [`${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`, `${FLOW_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`];
}
