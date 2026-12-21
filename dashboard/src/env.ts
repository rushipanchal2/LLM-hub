// What the Worker is given. Vars are in wrangler.jsonc; secrets are set with `wrangler secret put` (docs/dashboard.md)
// and never leave the Worker: the browser only ever sees a signed session cookie.

export interface Env {
  DB: D1Database;

  // vars (wrangler.jsonc)
  HUB_GATEWAY: string; // llm-hub
  HUB_PRIVATE_GATEWAY: string; // llm-hub-private

  // secrets
  CF_ACCOUNT_ID: string; // the Cloudflare account that holds the gateways
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string; // random, 32+ characters; changing it signs everyone out
  ADMIN_EMAILS: string; // comma separated; these can always sign in, as admins
  CF_ANALYTICS_TOKEN: string; // Cloudflare API token: Account Analytics Read (usage numbers)
  HUB_TOKEN: string; // gateway token on llm-hub, named "dashboard"
  HUB_PRIVATE_TOKEN?: string; // gateway token on llm-hub-private; leave unset to keep hub-private off

  // only for local tests (wrangler dev against stand-ins); unset in production
  CF_API_BASE?: string; // default https://api.cloudflare.com/client/v4
  GOOGLE_AUTH_URL?: string; // default https://accounts.google.com/o/oauth2/v2/auth
  GOOGLE_TOKEN_URL?: string; // default https://oauth2.googleapis.com/token
}

export type Fetch = typeof fetch;

/** Model names the dashboard passes on, and the gateway each one lives on. */
export const ROUTES: Record<string, { private: boolean; label: string }> = {
  "hub-fast": { private: false, label: "short summaries, scoring" },
  "hub-json": { private: false, label: "answers that must be one JSON object" },
  "hub-long": { private: false, label: "long drafts, long context" },
  "hub-private": { private: true, label: "personal data: Groq and Cerebras only, no logs" },
};
