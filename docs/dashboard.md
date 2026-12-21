# Hub dashboard

A small web app for the hub, in [`dashboard/`](../dashboard). It runs as a **Cloudflare Worker with a D1 database**
on Cloudflare's free plan, in the same Cloudflare account as the gateways (sagebold99). No server, no card.

| Page | Who | What |
|---|---|---|
| Sign in | anyone | **Sign in with Google**. Only accounts on the dashboard's list (or in `ADMIN_EMAILS`) get in. |
| Overview | everyone | Free limits left per provider and model today, calls in the last minute, your own calls left today, all hub calls today. |
| Playground | everyone | Send a prompt to `hub-fast`, `hub-json`, `hub-long` (and `hub-private` if opened for you). |
| My keys | everyone | Personal keys (`hubk_...`) for scripts and apps; shown once, stored only as a hash, up to 5 each. |
| Users | admins | Add a Google account as member or admin, set calls a day, open `hub-private`, switch off, revoke their keys, remove. Shows last sign-in and today's use. Change log. |
| Limits | admins | Correct a provider's limits when its own page shows other numbers. |
| Setup | admins | Which secrets are set, and live checks: today's usage from Cloudflare and one test call to hub-fast. |

## How it works

```
browser ──Google sign-in──▶ dashboard Worker ──(dashboard's gateway token)──▶ llm-hub / llm-hub-private ──▶ providers
scripts ──hubk_ key ──────▶   (D1: users, keys,  ──(analytics token)──────────▶ Cloudflare analytics (usage numbers)
                               usage, limits)
```

- **Secrets stay in the Worker.** The Google client secret, the gateway tokens and the analytics token are Worker
  secrets. The browser gets one signed, HttpOnly session cookie (12 hours); pages have no scripts and a strict
  content policy. Every form checks it came from the dashboard itself.
- **Users** are rows in D1, not Cloudflare tokens: adding someone needs no Cloudflare change, and removing them signs
  them out at their next page and revokes their keys. The last admin can't be removed or demoted.
- **Calls through the dashboard** (Playground and `hubk_` keys) go to the gateway routes with the dashboard's own
  gateway token, tagged with the user's email (`cf-aig-metadata`), with prompt text kept out of Cloudflare's logs.
  Each call counts against the user's daily allowance (UTC day). Apps that already have their own gateway token
  (docs/setup.md, step 6) keep calling the gateway directly; their calls show up in the overview's totals.
- **"Limits left" is an estimate, and says so.** No provider has an API that reports what is left: Gemini shows its
  free limits only in AI Studio, Cerebras documents no remaining-limit headers, and Groq's headers don't come back
  through the gateway. The overview shows each provider's published free limit (kept in
  [`dashboard/src/limits.ts`](../dashboard/src/limits.ts), read 2026-12-21, correctable on the Limits page) minus
  what Cloudflare's analytics counted through both gateways since 00:00 UTC. Calls made with the same provider keys
  outside the gateways aren't counted; Gemini's day starts at midnight Pacific time.

What the providers' pages said on 2026-12-21:

| Provider and model | Published free limit |
|---|---|
| Groq `llama-3.3-70b-versatile` | **Not in Groq's free plan table**, and the gateway got HTTP 404 for it on Dec 21. Check the Groq console; the hub may need another Groq model. |
| Cerebras `gpt-oss-120b` | Free trial: 5 calls a minute, 30K tokens a minute (uncached), 1M tokens a day, while the $5 trial credit lasts. |
| Google Gemini (all three models) | Only shown in AI Studio's rate-limit page; copy them in on the Limits page. |

## Adding people

1. **Users > Add someone**: their Google email, member or admin, calls a day (200 is a good start), and whether they
   may use `hub-private`.
2. Send them the dashboard's address yourself; the dashboard sends no email.
3. They sign in with that Google account, try models on **Playground**, and make their own keys on **My keys**. Each
   person's calls count against their own allowance, and all of it runs on your provider accounts.
4. To pause someone, set **Access** to off; to cut off a leaked key, **Revoke their keys**; **Remove** does both.

## Fixed on 2026-12-22

- No form worked on the live site, so nobody could make a key: pages sent `Referrer-Policy: no-referrer`, which makes
  Chrome send `Origin: null` on form posts, and the cross-site check refused that. Pages now send `same-origin`, and
  the check also accepts the browser's `Sec-Fetch-Site: same-origin` header. Tests cover both.

## Testing

- `npm test`: 29 tests on Node 22's runner, with Node's built-in SQLite playing D1.
- The full flow was also run in the Workers runtime (`wrangler dev --local`) against stand-ins for Google and
  Cloudflare (set `CF_API_BASE`, `GOOGLE_AUTH_URL` and `GOOGLE_TOKEN_URL` in `.dev.vars`): sign-in, keys made with
  `Origin: null`, the `/v1` API with a key, playground, adding a member, the member's daily cap, limits, Setup's live
  checks, revoking, sign-out, cross-site posts and unlisted accounts refused.

## What the free plan covers

Workers Free: 100,000 requests a day, 10 ms of CPU per request (the dashboard waits on the network, which doesn't
count). D1 Free: 5 million rows read and 100,000 rows written a day, 5 GB. One hub call writes two rows (usage and
the key's last use), so the dashboard can pass on tens of thousands of calls a day before D1 says no; the providers'
free limits run out long before that.

## Where it runs

**https://llm-hub-dashboard.sagebold99.workers.dev**, live since 2026-12-22 on the sagebold99 Cloudflare account
(Worker `llm-hub-dashboard`, D1 database `llm-hub-dashboard` in Asia-Pacific, migrations 0001 and 0002 applied).
The form fix and redesign went live on 2026-12-22 (21:37 UTC upload, every secret and variable kept). Without the
secrets in step 3 every page shows "isn't set up yet"; without `CF_ANALYTICS_TOKEN` the usage numbers stay blank.

## One-time setup (Rishi)

Step 1 is done; in step 3 everything but `CF_ANALYTICS_TOKEN` and the optional `HUB_PRIVATE_TOKEN` is in. Never paste a secret into a chat, an issue or a file in this repo: secrets go into
Cloudflare's dashboard or a hidden prompt (`wrangler secret put`).

### 1. Address and database (done 2026-12-22)

Workers subdomain `sagebold99`, D1 database made and migrated, Worker uploaded from this branch.

### 2. Make the Google sign-in client

In [Google Cloud console](https://console.cloud.google.com), signed in as sagebold99, in a project of that account
(no billing needed):

1. **Google Auth Platform > Branding**: app name `LLM hub`, your support email.
2. **Audience**: **External**, and leave it in **Testing**. The dashboard asks only for `openid` and `email`, so
   people don't have to be on Google's test-user list; the dashboard's own Users page decides who gets in.
3. **Clients > Create client > Web application**, name `llm-hub-dashboard`, **Authorized redirect URI**
   `https://llm-hub-dashboard.sagebold99.workers.dev/auth/callback`. Create, and keep the client ID and secret.

### 3. Make two Cloudflare tokens and add the secrets

1. **AI > AI Gateway > llm-hub > Settings > Create token for this gateway**, named `dashboard`. If you want
   `hub-private` in the dashboard too, do the same on **llm-hub-private**.
2. **My Profile > API Tokens > Create Token > Create Custom Token**, named `llm-hub dashboard analytics`, permission
   **Account · Account Analytics · Read**, limited to your account. It can only read usage numbers.
3. **Workers & Pages > llm-hub-dashboard > Settings > Variables and Secrets > Add**, type **Secret**, one per row:

| Name | Value |
|---|---|
| `CF_ACCOUNT_ID` | the Cloudflare account id (set 2026-12-22) |
| `GOOGLE_CLIENT_ID` | from step 2 (set 2026-12-22) |
| `GOOGLE_CLIENT_SECRET` | from step 2 (set 2026-12-22 as plain text: switch it to type Secret) |
| `SESSION_SECRET` | any long random text, 32+ characters (set 2026-12-22, made at random inside Cloudflare) |
| `ADMIN_EMAILS` | `sagebold99@gmail.com` (set 2026-12-22; comma separated if more) |
| `CF_ANALYTICS_TOKEN` | token from 3.2 |
| `HUB_TOKEN` | `dashboard` token on llm-hub, from 3.1 (set 2026-12-22 as plain text: switch it to type Secret) |
| `HUB_PRIVATE_TOKEN` | optional: `dashboard` token on llm-hub-private |

Saving a secret redeploys the Worker. Open the address, sign in with an `ADMIN_EMAILS` account, and add people on
**Users**. Tell them the address yourself: the dashboard sends no email.

### 4. Later deploys

From a computer with Node 22, after merging changes:

```bash
cd LLM-hub/dashboard
npm ci
npx wrangler login                 # as sagebold99
npx wrangler d1 migrations apply llm-hub-dashboard --remote   # only when migrations/ has a new file
npx wrangler deploy                # keeps the secrets
```

To shut the dashboard off: delete its gateway tokens (step 3.1). To sign everyone out: change `SESSION_SECRET`.

## A shared pool of other people's provider keys: not built

Asked for on 2026-12-22: people add their own Groq, Gemini or Cerebras keys to one pool that AI Academy and other
prototypes draw from. The providers' terms, read 2026-12-22, don't allow that:

- **Google (Gemini):** the Gemini API terms take in the Google APIs Terms of Service, whose section 2(d) says you
  "will not attempt to circumvent" the limits Google sets, and need Google's consent to go beyond them. Pooling
  many people's free keys to get past one project's free limits is that.
- **Cerebras:** its terms say you "shall not share your password(s) or any other authentication credentials with
  anyone else", may not "buy, sell or transfer API keys", and may not "bypass the measures we may use to prevent
  or restrict access".
- **Groq:** its services agreement lets an account be used only by its own authorized users and says a customer
  "may not resell or lease access to its Account". It is less direct than the other two, but a pool of strangers'
  accounts doesn't fit it.

So the dashboard doesn't take anyone's provider keys. On 2026-12-22 Rishi chose to leave other people's keys out
altogether: the hub runs only on Rishi's own provider accounts. Options that would fit the terms, for later:

- **Each person's own key for their own calls:** someone adds their key and only their own dashboard calls use it
  (bring your own key). It doesn't add capacity for AI Academy.
- **More capacity for AI Academy:** your own accounts' paid tiers, or more free providers on your own accounts.

## Calling the hub with a personal key

```bash
curl https://llm-hub-dashboard.sagebold99.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \
  -d '{"model":"hub-fast","messages":[{"role":"user","content":"Say hello"}]}'
```

Any OpenAI-compatible client works with base URL `https://llm-hub-dashboard.sagebold99.workers.dev/v1`. Only chat
is passed on; embeddings stay on the gateway (docs/calling.md). Streaming works, but streamed calls are counted
without their tokens.

## Developing

```bash
cd dashboard
npm ci
npm run typecheck
npm test            # Node 22's test runner; D1 is played by Node's built-in SQLite with the real migrations
npx wrangler dev    # local run; put the secrets in dashboard/.dev.vars (git-ignored)
```

## Later

- Per-user limits on tokens as well as calls.
- Read Groq's remaining-limit headers if the gateway starts passing them on.
- A custom domain, if the academy gets one on Cloudflare.
