// What the Worker is given. Vars are in wrangler.jsonc; secrets are set with `wrangler secret put` (docs/dashboard.md)
// and never leave the Worker: the browser only ever sees a signed session cookie.

export interface Env {
  DB: D1Database;

  // vars (wrangler.jsonc)
  HUB_GATEWAY: string; // llm-hub
  HUB_PRIVATE_GATEWAY: string; // llm-hub-private
  BACKGROUND_SHARE?: string; // background jobs stop at this share of a person's or app's daily calls (default 0.7)

  // bindings (optional): the queue that runs background jobs; without it the 10-minute cron runs them
  JOBS_QUEUE?: Queue<{ call: string }>;

  // secrets
  CF_ACCOUNT_ID: string; // the Cloudflare account that holds the gateways
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string; // random, 32+ characters; changing it signs everyone out
  ADMIN_EMAILS: string; // comma separated; these can always sign in, as admins
  CF_ANALYTICS_TOKEN: string; // Cloudflare API token: Account Analytics Read (usage numbers)
  HUB_TOKEN: string; // gateway token on llm-hub, named "dashboard"
  HUB_PRIVATE_TOKEN?: string; // gateway token on llm-hub-private; leave unset to keep hub-private off
  CF_GATEWAY_TOKEN?: string; // optional Cloudflare API token for the Providers page: AI Gateway Read shows which keys are
  // stored; adding AI Gateway Edit and Secrets Store Edit lets admins store or replace provider keys from the page

  // only for local tests (wrangler dev against stand-ins); unset in production
  CF_API_BASE?: string; // default https://api.cloudflare.com/client/v4
  CF_AIG_BASE?: string; // default https://gateway.ai.cloudflare.com/v1
  GOOGLE_AUTH_URL?: string; // default https://accounts.google.com/o/oauth2/v2/auth
  GOOGLE_TOKEN_URL?: string; // default https://oauth2.googleapis.com/token
}

export type Fetch = typeof fetch;
