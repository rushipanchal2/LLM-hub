# Operations

## On Cloudflare (the hub today)

- **See the routes:** `python3 scripts/cloudflare_gateway.py show`.
- **Change a route** (a provider, its order, a model id): edit `config/config.yaml` or `cloudflare.yaml`, merge, then
  with a fresh `AI Gateway · Edit` token: `python3 scripts/cloudflare_gateway.py plan`, then `apply`. Delete the token
  after.
- **Why did a call fail, or why is a provider idle?** Open https://hub.shipaiacademy.com/providers ("Routing right now")
  and https://hub.shipaiacademy.com/activity ("tried first" under a call).
- **Change the order the live hub uses:** edit `config/config.yaml`, copy the new order to `ROUTE_CHAINS` in
  `dashboard/src/providers.ts` (CI fails if they differ), merge, deploy the Worker. Then `apply` the routes as above.
- **Correct a provider's free limit:** https://hub.shipaiacademy.com/limits. The router uses the new number on the next
  call, no deploy needed.
- **A new app:** add it to `apps.yaml` (`show` says which gateway it lands on), make it a token in that gateway's
  Settings, and put the three settings in the app (docs/setup.md, step 6).
- **Shut an app out or rotate its token:** delete its token in the gateway's Settings; make a new one if needed.
- **A provider key changed or leaked:** replace it under the gateway's **Provider Keys** (both gateways for Groq and
  Cerebras). Revoke the old one at the provider.
- **Usage:** the gateway's **Analytics** page (calls, tokens, errors, cache hits) and **Logs** (each call, each
  provider tried), filterable by the `tags` metadata the clients send. `llm-hub-private` keeps no logs.
- **A model id was retired:** `tests/cloudflare_smoke.py` or the Logs page shows it; change it in
  `config/config.yaml`, merge, `plan`, `apply`.

The rest of this page is for the self-hosted LiteLLM hub (later, on Cloud Run).

Hub address: shown on the latest **Deploy to Cloud Run** run. `HUB_URL` below means that address.

## Give a new app a key

1. Add the app to `apps.yaml` (models, `max_budget: 0`, rpm, tpm, tags, and `github_repo_id` if it runs in GitHub
   Actions). CI checks it.
2. Merge, then in Cloud Shell: `bash scripts/gcp/setup.sh ai-acedemy` (makes its Google identity
   `hubc-<app>`), run the deploy (lets that identity in), then `HUB_URL=... python3 scripts/keys.py apply`.
   An app outside Google Cloud and GitHub also needs `bash scripts/gcp/caller-key.sh <app>`.
3. Copy the key into the app's own secret store:
   `gcloud secrets versions access latest --secret llm-hub-key-<app>` (paste it straight into the app's secret).

## Test in a browser (admin UI)

The LiteLLM admin UI is off by default. To test from a browser, set the repository variable `HUB_ADMIN_UI` to
`true` and run the deploy (Actions > Deploy to Cloud Run > Run workflow). The hub stays private, so open it through
Cloud Shell, which signs you in to Google:

```bash
gcloud run services proxy llm-hub --region asia-south1 --port 8080
```

Then Cloud Shell's **Web preview > Preview on port 8080**, add `/ui` to the address, and sign in with user name
`admin` and the admin key (`gcloud secrets versions access latest --secret llm-hub-master-key`). The **Test Key**
page lets you chat with `hub-fast`, `hub-json` and the other model names. Set `HUB_ADMIN_UI` back to `false` and
deploy again when you're done.

## Keys for the team

Use one owner's provider keys in the hub and give each teammate or app its own hub key (`apps.yaml`, then
`scripts/keys.py apply`). Pooling several people's free-tier provider keys to raise the limits goes against the
providers' terms (checked 2026-12-20):

- Google APIs Terms, section 2(d): you "will not attempt to circumvent" the documented limits; section 4(b):
  credentials "are intended to be used by you".
- OpenRouter Terms, section 7: no creating "multiple accounts as a single user, for purposes of bypassing or
  circumventing use limits".
- Cerebras Terms: no sharing "authentication credentials with anyone else"; no circumventing features that
  "enforce limitations on use".
- Groq Services Agreement, section 3.2: you may make your account available only to your authorized users, and may
  not "resell or lease access".

If one owner's free limits run short, the terms-friendly ways up are a team or organization account at the
provider, or its paid tier.

## Change an app's limits

Edit its entry in `apps.yaml`, merge, run `keys.py plan` to see the change, then `keys.py apply`. The key stays
the same, so the app needs no change.

## Turn on the paid model for one app

1. Store the Anthropic key: `bash scripts/gcp/set-secret.sh llm-hub-anthropic-api-key`, then redeploy.
2. In `apps.yaml`, add `hub-premium` to that app's models and set its `max_budget` (USD per 30 days).
3. Merge and run `keys.py apply`. The key is blocked once it spends its budget.

## Who can reach the hub

Only identities with the Cloud Run invoker role on `llm-hub`: project owners and editors (you), the deploy account,
and each `hubc-<app>`. List them with
`gcloud run services get-iam-policy llm-hub --region asia-south1`. To shut an app out at once, remove its identity
there (`gcloud run services remove-iam-policy-binding llm-hub --region asia-south1 --member serviceAccount:hubc-<app>@ai-acedemy.iam.gserviceaccount.com --role roles/run.invoker`)
and take it out of `apps.yaml`, or the next deploy lets it back in. Every deploy checks that the hub refuses a call
with no Google sign-in.

## Revoke or rotate a key

`HUB_URL=... python3 scripts/keys.py revoke <app>` blocks it at once. `keys.py apply` then makes a new one in
Secret Manager; copy it into the app. To rotate the admin key: `set-secret.sh llm-hub-master-key --generate`,
then redeploy (app keys keep working).

## A provider key changed or was leaked

`bash scripts/gcp/set-secret.sh llm-hub-<provider>-api-key` with the new value (it disables the old version), then
**Run workflow** on the deploy. Revoke the old key at the provider.

## A model id was retired

The deploy's live smoke test fails on that model name. Change the id in `config/config.yaml` (see the provider's
model page in [models.md](models.md)), open a PR, merge.

## Add a provider

Add deployments under the right model names in `config/config.yaml`, with `api_key: os.environ/<NAME>_API_KEY`,
`rpm` set to its free limit and both costs 0. Add its secret name to `scripts/gcp/set-secret.sh` and the `map` in
`.github/workflows/deploy.yml`. For `hub-private`, first check the provider's own data-retention page and add it to
`PRIVATE_PROVIDERS` in `tests/check_config.py` with the source in models.md.

On Cloudflare, a provider that AI Gateway doesn't list itself (Nebius was the first) goes under `custom_providers` in
`cloudflare.yaml`, with its prefix mapped to `custom-<slug>` under `providers`; `apply` makes it. A provider paid from
a credit gets `credit: true` there, is put last in each route, and keeps both costs 0 in `config.yaml` with its real
price in models.md. Add its limit row to `dashboard/src/limits.ts` and its name to `KNOWN_PROVIDERS` in
`dashboard/src/health.ts`.

## Read usage

Every Monday at 09:00 India time the **Usage report** workflow writes a report on its run page: calls, tokens, cost,
how often a call fell back, and median seconds, by app, by job tag, by model name and by provider model. Run it any
time from the Actions tab (pick the number of days), or from Cloud Shell:

```bash
HUB_URL=... python3 scripts/usage.py --days 7          # Markdown
HUB_URL=... python3 scripts/usage.py --days 30 --json  # for other tools
```

It counts successful calls; provider errors are in Cloud Logging (service `llm-hub`). Spend is written once a minute.

## Keep the hub warm (live features)

The hub scales to zero, so the first call after a quiet spell waits while Cloud Run starts it. Batch jobs don't mind.
For a live feature such as a streaming tutor, set the repository variable `HUB_MIN_INSTANCES` to `1` and run the
deploy: one instance then stays up all the time, which is no longer inside the free tier (roughly the price of one
always-on 1 vCPU, 2 GiB instance in Mumbai; check Cloud Run pricing before you switch). Set it back to `0` to stop.

## Keep the cache across restarts (Redis)

The answer cache is in the hub's memory: free, but emptied whenever Cloud Run stops the instance. If the usage
report shows many repeats that miss the cache, keep it in Redis instead. Upstash has a free Redis plan that is
enough for this; check its current limits when you sign up.

1. Make an Upstash Redis database in Mumbai (or the nearest region) and copy its `rediss://` URL.
2. `bash scripts/gcp/set-secret.sh llm-hub-redis-url` and paste the URL. The deploy attaches it as `REDIS_URL`.
3. In `config/config.yaml`, change `cache_params.type` from `local` to `redis`, then merge and deploy.

To go back, set `type: local` again and deploy; the secret can stay.

## Upgrading LiteLLM

The image is pinned by digest in `Dockerfile`. To move to a newer release:

1. Read the release notes and the [security updates](https://docs.litellm.ai/blog/security-update-march-2026).
   Only use a version that has been out for a few days.
2. Get the new digest: `docker buildx imagetools inspect ghcr.io/berriai/litellm:<version>` (top-level `Digest`).
3. Change the `FROM` line and its comment, open a PR. CI runs the mock smoke test on the new image.
4. Merge; the deploy's live smoke test checks the real providers. To roll back, revert the PR.

Schema migrations run when the hub starts; a failed migration stops the new revision from serving, and Cloud Run
keeps the previous one.

## Costs to watch

Nebius: the one provider on the Cloudflare routes that costs money ($25 promo credit, then the card on its billing
account). The dashboard estimates today's spend under Provider health and on Activity's cost tile; Nebius's Billing
page has the real balance.

Cloud Run's free tier (180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests a month) is shared across
the billing account with the academy. The hub is billed only while it answers. The project's budget alert covers it.
