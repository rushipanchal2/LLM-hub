# Hub dashboard

A small web app for the hub, in [`dashboard/`](../dashboard). It runs as a **Cloudflare Worker with a D1 database**
on Cloudflare's free plan, in the same Cloudflare account as the gateways (sagebold99). No server, no card.

Its address is **https://hub.shipaiacademy.com**.

It looks like AI Academy (same indigo palette, sidebar with sections, cards, light and dark themes). Its logo (2026-12-28)
is ShipAI Academy's sailboat with the sail drawn as two providers joining one hub: [brand/README.md](../brand/README.md).

| Page | Who | What |
|---|---|---|
| Sign in | anyone | **Sign in with Google**. Only accounts on the dashboard's list (or in `ADMIN_EMAILS`) get in. |
| Overview | everyone | Your calls left today, calls and failures today, how slow the slowest calls were, a 7-day chart, all hub calls today, and free limits left per provider and model. |
| Playground | everyone | Send a prompt to any hub model open to you. |
| Apps | everyone | Register an app (AI Academy, a prototype, a service): its own keys, its own daily limit, optionally only some models, its own line on Activity. Up to 10 apps a person, 5 keys an app. Admins see everyone's. |
| My keys | everyone | Personal keys (`hubk_...`) for your own scripts; shown once, stored only as a hash, up to 5. |
| Connect | everyone | Base URL, endpoints, which models are open to you, and copy-ready Python, Node, LangChain and curl code. |
| Activity | everyone | Every call through the dashboard for 24 hours, 7 or 30 days: calls, failure rate, typical and slowest times, tokens, calls a day, and splits by model asked for, model that answered, app, failure reason and (admins) person, plus the latest 50 calls. Filter by app, model or failed only. |
| Users | admins | Add a Google account as member or admin, set calls a day, open `hub-private`, switch off, revoke their keys, remove. Shows last sign-in and today's use. Change log. |
| Platforms | admins | Hub models: add a model name that a gateway route already has, or turn one off. Providers: correct free limits, or add a row for a new provider. |
| Setup | admins | Which secrets are set, and live checks: today's usage from Cloudflare and one test call to hub-fast. |

## How it works

```
browser ──Google sign-in──▶ dashboard Worker ──(dashboard's gateway token)──▶ llm-hub / llm-hub-private ──▶ providers
apps    ──hubk_ key ──────▶   (D1: users, apps, ──(analytics token)──────────▶ Cloudflare analytics (usage numbers)
                               keys, routes, usage,
                               call log, limits)
```

- **Secrets stay in the Worker.** The Google client secret, the gateway tokens and the analytics token are Worker
  secrets. The browser gets one signed, HttpOnly session cookie (12 hours); pages have no scripts and a strict
  content policy. Every form checks it came from the dashboard itself.
- **Users** are rows in D1, not Cloudflare tokens: adding someone needs no Cloudflare change, and removing them signs
  them out at their next page and revokes their keys. The last admin can't be removed or demoted.
- **Calls through the dashboard** (Playground and `hubk_` keys) go to the providers through the gateways, in the
  order the router picks ([models.md](models.md#routing-on-the-live-hub-since-2026-12-28)), with the dashboard's own gateway token, tagged with the user's email and app (`cf-aig-metadata`), with prompt text kept out of Cloudflare's
  logs. Each call counts against the person's daily allowance (UTC day) and, with an app key, the app's too.
- **Apps** belong to one person. An app key acts as that person, inside the app's own limit and model list; turning
  the app off or removing it stops its keys at once. The `/v1` API sends no CORS headers, so keys stay on servers.
- **Observability.** Every call writes one row to `request_log` in D1: when, who, which app and key, the model asked
  for and the one that answered, status, milliseconds, tokens and the failure reason. No prompt or answer text. Rows
  older than 30 days are deleted by a daily cron (03:17 UTC). Each call also writes one JSON line (`hub.call`) to the
  Worker's logs, so Cloudflare's Workers Logs can search them too. Cost shows as $0: every provider is on its free
  plan.
- **Hub models are rows in D1** (`routes`), seeded with `hub-fast`, `hub-json`, `hub-long` and `hub-private`. To
  offer a new platform: add it to a gateway's dynamic route (or a new route) in Cloudflare, then add the route's name
  on Platforms; add a provider row there too so its free limits show on the Overview. Apps that already have their own gateway token
  (docs/setup.md, step 6) keep calling the gateway directly; their calls show up in the overview's totals.
- **"Limits left" is an estimate, and says so.** No provider has an API that reports what is left: Gemini shows its
  free limits only in AI Studio, Cerebras documents no remaining-limit headers, and Groq's headers don't come back
  through the gateway. The overview shows each provider's published free limit (kept in
  [`dashboard/src/limits.ts`](../dashboard/src/limits.ts), read 2026-12-21, correctable on the Platforms page) minus
  what Cloudflare's analytics counted through both gateways since 00:00 UTC. Calls made with the same provider keys
  outside the gateways aren't counted; Gemini's day starts at midnight Pacific time.

What the providers' pages said on 2026-12-21:

| Provider and model | Published free limit |
|---|---|
| Groq `llama-3.3-70b-versatile` | **Not in Groq's free plan table**, and the gateway got HTTP 404 for it on Dec 21. Check the Groq console; the hub may need another Groq model. |
| Cerebras `gpt-oss-120b` | Free trial: 5 calls a minute, 30K tokens a minute (uncached), 1M tokens a day, while the $5 trial credit lasts. |
| Google Gemini (all three models) | Only shown in AI Studio's rate-limit page; copy them in on the Platforms page. |

## Adding people

1. **Users > Add someone**: their Google email, member or admin, calls a day (200 is a good start), and whether they
   may use `hub-private`.
2. Send them the dashboard's address yourself; the dashboard sends no email.
3. They sign in with that Google account, try models on **Playground**, register their apps on **Apps** (or make
   personal keys on **My keys**), and copy the code from **Connect**. Each person's calls count against their own
   allowance, and all of it runs on your provider accounts.
4. To pause someone, set **Access** to off; to cut off a leaked key, **Revoke their keys**; **Remove** does both.

## Fixed on 2026-12-22

- No form worked on the live site, so nobody could make a key: pages sent `Referrer-Policy: no-referrer`, which makes
  Chrome send `Origin: null` on form posts, and the cross-site check refused that. Pages now send `same-origin`, and
  the check also accepts the browser's `Sec-Fetch-Site: same-origin` header. Tests cover both.

## Connecting an app (AI Academy or a prototype)

1. **Apps > Register an app**, with a daily limit and, if you like, only the models it needs.
2. Make a key on the app's card and put it on the app's server as `HUB_KEY`, with
   `HUB_BASE_URL=https://llm-hub-dashboard.sagebold99.workers.dev/v1`.
3. Use any OpenAI-compatible client with those two settings. `GET /v1/usage` tells the app how much is left today;
   `GET /v1/capacity` adds what background jobs may still use, each provider's free limit left and route warnings
   (see "Capacity for agents" below); `GET /v1/health` needs no key.
4. Watch it on **Activity**, filtered to the app.
5. Optional: send `X-Hub-Job: <job>` to have Activity split the app's calls by job (also sent to the gateway as a
   tag), and `X-Hub-Cache-Ttl: <seconds>` to let the gateway reuse an identical answer (never on private models).
   AI Academy's content service sends both (its `docs/llm-hub.md`, "Through the hub dashboard").

Apps that already call the gateways directly with their own gateway token keep working; their calls show only in
the Overview's totals and Cloudflare's own logs, not on Activity.

## Added on 2026-12-22 (second round)

Apps with their own keys and limits, the call log and Activity page, Connect, Platforms (add hub models and
providers), the AI Academy look with a light and dark toggle, `GET /v1/usage` and `GET /v1/health`, and the daily
clean-up. Migration `0003_apps_routes_logs.sql`.

Then `X-Hub-Job` and `X-Hub-Cache-Ttl` for apps, and **By job** on Activity, so AI Academy can move its calls here.
Migration `0004_request_job.sql`. Live since 2026-12-21 21:19 UTC (migration applied to the remote database first).

## Capacity for agents (added 2026-12-24)

AI Academy's agent team runs around the clock on a fixed daily budget (per-team shares in the academy's Admin >
Agent team). `GET /v1/capacity`, with the app's key, answers in one call what a run can still spend, so an agent can
size its batch instead of finding out from a 429:

```json
{
  "object": "hub.capacity", "day": "2026-12-24", "resets_at": "00:00 UTC",
  "person": {"email": "...", "used": 40, "limit": 1000, "left": 960},
  "app": {"id": "app_...", "name": "AI Academy", "used": 40, "limit": 500, "left": 460},
  "background": {"share": 0.7, "stops_at": 350, "used_by_jobs_today": 3, "left": 310, "note": "..."},
  "providers": [{"provider": "groq", "model": "openai/gpt-oss-20b", "routes": ["hub-fast", "..."],
                 "paid_from": "free tier", "requests_today": 12, "requests_left": 88, "tokens_left": 190000,
                 "used_share": 0.12}],
  "analytics_error": null,
  "routes": [{"route": "hub-private", "calls_24h": 20, "failed_24h": 0, "fell_back_24h": 0,
              "failed_last_15_min": 0, "calls_last_15_min": 2}],
  "warnings": []
}
```

- `background.left` follows the same rule as background jobs: they pause once the person or app has used
  `BACKGROUND_SHARE` of its daily limit, live calls included, so the rest stays for the tutor and help desk.
- `providers` comes from Cloudflare's analytics for the whole account (every app), the same numbers as the Free
  limits page. `paid_from: "credit"` marks providers that run on a credit that runs out (Cerebras's $5 trial,
  Nebius's promo credit): routes still try them, but a big batch should not count on them. If the analytics call
  fails, `providers` is empty and `analytics_error` says why; the rest still answers.
- `routes` and `warnings` come from the dashboard's own call log for the last 24 hours, as on the Overview.
- No prompt or answer text is read or returned.

## Providers page (added 2026-12-24)

Rishi, 2026-12-24: "i want all llms services can be managed through llm service providers ... i want to manage all my
llms though this hub". **Admin > Providers** has one card per provider (Groq, Google Gemini, Cloudflare Workers AI,
Cerebras, Nebius, and the own Oracle server once it runs), each with a status line, calls and tokens today, a meter
for the most-used model's share of its free daily limit, the number of hub models that use it, and whether a key is
stored. Opening a card shows:

- **Connection:** which gateways hold a key for it, Cloudflare's dates for when the key changed and was last used,
  and a form to store or replace the key. The key goes straight to Cloudflare's Secrets Store for that gateway through
  Cloudflare's API; the dashboard never stores, logs or shows it (the audit log records only "provider key replaced,
  groq on llm-hub"). Only the last four characters of Cloudflare's own masked preview are shown.
- **Hub models that use it:** each route and the provider's place in it (first choice, or try 3 of 8). This is a copy
  of the routes `scripts/cloudflare_gateway.py` makes; `tests/test_cloudflare_routes.py` fails if the two differ.
- **Free limits and use today:** the same limit rows as **Models & limits** (renamed from Platforms), editable here.

Tiles show the provider's initials in a colour, not its logo.

Key status and key changes need one more token, `CF_GATEWAY_TOKEN`. Without it the page still shows usage, routes and
limits, and says what to add.

1. Open https://dash.cloudflare.com/profile/api-tokens and choose **Create Token**, then **Create Custom Token**.
2. Add the permissions **Account > AI Gateway > Read**. To store or replace keys from the Providers page, also add
   **Account > AI Gateway > Edit** and **Account > Secrets Store > Edit**. Limit it to the sagebold99 account.
3. Open https://dash.cloudflare.com/c9c7b53bbfc274af5555177b5fb937ae/workers/services/view/llm-hub-dashboard/production/settings
   and under **Variables and Secrets** add a **Secret** named `CF_GATEWAY_TOKEN` with the token.

Turning a provider off in the routes, and adding the Oracle server as a provider, are not on the page yet: routes
change in the repo (cloudflare.yaml) and are applied with `scripts/cloudflare_gateway.py`.

## Routing on the dashboard (added 2026-12-28)

- **Providers > Routing right now** lists every provider model with its state (has room, full, resting and until when),
  answers today against its free limit, and its last problem. A second list shows the private route.
- **Activity > Latest calls** shows "tried first" under a call when other providers failed before the one that answered.
- **Overview** says that the daily number is the hub's own cap on you, not a provider's limit.
- Migration `0007_router.sql` adds `model_hours` (kept 3 days), `model_state` and the `tries` column on `request_log`.
  They hold counters and the hub's own short reasons, never prompt, answer or provider text.

## Testing

- `npm test`: 91 tests on Node 22's runner, with Node's built-in SQLite playing D1.
- The full flow was also run in the Workers runtime (`wrangler dev --local`) against stand-ins for Google and
  Cloudflare (set `CF_API_BASE`, `GOOGLE_AUTH_URL` and `GOOGLE_TOKEN_URL` in `.dev.vars`): sign-in, keys made with
  `Origin: null`, the `/v1` API with a key, playground, adding a member, the member's daily cap, limits, Setup's live
  checks, revoking, sign-out, cross-site posts and unlisted accounts refused. On 2026-12-22 again with apps: an app
  key's calls, its daily limit (429 `app_daily_limit`), its model list (403), `/v1/usage`, `/v1/health`, the
  Activity numbers, adding a model and a provider, and the live checks.

## Provider health (added 2026-12-22)

Live since 2026-12-22 16:27 UTC (Worker uploaded from this branch with every binding inherited; cron kept; no
migration needed). The Workers AI route steps went live on the gateway at 16:2x UTC (new versions of hub-fast, hub-json
and hub-long; the previous versions stay listed under each route's Versions in Cloudflare for a rollback).

The Overview has a **Provider health, last 24 hours** section and red banners when something needs a look:

- **Per provider:** calls it answered, in the last hour too, average and slowest-5% time, and its last answer. The
  provider comes from the gateway's `cf-aig-provider` and `cf-aig-model` headers, saved in the call log as
  `provider/model` (for example `groq/openai/gpt-oss-120b`).
- **Per model name:** calls, calls no provider answered, and calls "from a backup" (answered by someone other than the
  route's first provider, listed in `FIRST_PROVIDER` in `src/health.ts` and checked against the routes in CI).
- **Workers AI today:** an estimate of neurons used out of the 10,000 free a day, worked out from tokens.
- **Nebius today (added 2026-12-23):** an estimate of dollars of the $25 promo credit used today, from tokens at
  Nebius's prices (`NEBIUS_USD_PER_M` in `src/health.ts`); the Activity page's cost tile prices Nebius calls the same
  way for its range. Nebius is the one provider that costs money, so it has a limit row (no daily cap published) and
  a warning past $0.50 in a day.
- **Warnings:** a model name failing 20% or more of its last 15 minutes (5 calls or more); half or more of answers
  coming from a backup; a provider at 80% of a daily limit (needs `CF_ANALYTICS_TOKEN`); Workers AI at 80% of its
  neurons; Nebius past $0.50 of credit in a day.

All of it comes from the dashboard's own call log, so it covers calls made with hub keys and in the Playground. Apps
calling the gateways directly show only in the Free limits table.

## What the free plan covers

Workers Free: 100,000 requests a day, 10 ms of CPU per request (the dashboard waits on the network, which doesn't
count). D1 Free: 5 million rows read and 100,000 rows written a day, 5 GB. One hub call writes about four rows (person's
usage, app's usage, the call log and the key's last use), so the dashboard can pass on about 20,000 calls a day
before D1 says no; the providers' free limits run out long before that. The call log stays small because it keeps
30 days. Workers Logs (free) keeps 200,000 log lines a day for 3 days. One cron trigger of the 5 allowed is used.

## Where it runs

**https://llm-hub-dashboard.sagebold99.workers.dev**, live since 2026-12-22 on the sagebold99 Cloudflare account
(Worker `llm-hub-dashboard`, D1 database `llm-hub-dashboard` in Asia-Pacific, migrations 0001 to 0003 applied).
The form fix and redesign went live on 2026-12-22 (20:37 UTC upload, every secret and variable kept); apps, Activity,
Connect, Platforms and the AI Academy look went live the same day (21:04 UTC upload, migration 0003 applied first,
daily cron `17 3 * * *` set). Without the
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
| `CF_GATEWAY_TOKEN` | optional: token for the Providers page (see "Providers page" below) |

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
- **Nebius** (read 2026-12-23): its services agreement (4.1.7) bars transferring or assigning the services to third
  parties without Nebius's written consent, and (7.2) makes the account holder answer for all use of their login.

So the dashboard doesn't take anyone's provider keys. On 2026-12-22 Rishi chose to leave other people's keys out
altogether: the hub runs only on Rishi's own provider accounts. Options that would fit the terms, for later:

- **Each person's own key for their own calls:** someone adds their key and only their own dashboard calls use it
  (bring your own key). It doesn't add capacity for AI Academy.
- **More capacity for AI Academy:** your own accounts' paid tiers, or more free providers on your own accounts.

## Background jobs (added 2026-12-24)

Apps can hand the hub a batch of up to 100 calls at `POST /v1/jobs` and collect the answers later at
`GET /v1/jobs/<id>`, so a GitHub Actions run doesn't wait on free-tier limits. A Cloudflare Queue (`llm-hub-jobs`)
runs the calls one at a time, with a 10-minute cron as the fallback; rate-limited calls wait and retry; background
calls stop at 70% of a person's or app's daily calls so live features keep the rest; `hub-private` isn't allowed.
The **Jobs** page (under Watch) shows each job's progress, tries, timings and errors, never the text. Everything,
including the setup steps (make the queue, apply migration `0005_jobs.sql`, deploy): [jobs.md](jobs.md).

## Calling the hub with a key

```bash
curl https://llm-hub-dashboard.sagebold99.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \
  -d '{"model":"hub-fast","messages":[{"role":"user","content":"Say hello"}]}'
```

Any OpenAI-compatible client works with base URL `https://llm-hub-dashboard.sagebold99.workers.dev/v1`. Chat goes to
`/v1/chat/completions` and embeddings to `/v1/embeddings` (model `hub-embed`, Qwen3 Embedding 0.6B on Workers AI,
1,024 numbers per text, at most 100 texts a call; each call counts once against the daily limits). The dashboard's Connect page has the same code in
more languages. Streaming works, but streamed calls are counted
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

- Per-user and per-app limits on tokens as well as calls.
- Alerts (email or a webhook) when an app's failure rate jumps.
- Read Groq's remaining-limit headers if the gateway starts passing them on.
- A custom domain, if the academy gets one on Cloudflare.
