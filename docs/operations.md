# Operations

The hub runs on Render's free plan (docs/setup.md). Hub address: on its Render service page, like
`https://llm-hub-xxxx.onrender.com`. `HUB_URL` below means that address. Commands run on your own computer, in a
clone of this repo; the scripts ask for the admin key with a hidden prompt. Merging to `main` deploys.
The Cloud Run version of these steps (Google sign-in, Secret Manager) is in git history and setup-cloud-run.md.

## Give a new app a key

1. Add the app to `apps.yaml` (models, `max_budget: 0`, rpm, tpm, tags). CI checks it.
2. Merge, then `HUB_URL=... python3 scripts/keys.py apply`. The new key is saved as `~/llm-hub-keys/llm-hub-key-<app>`.
3. Put it in the app's own secret store as `HUB_KEY`, then delete the file.

## Test in a browser (admin UI)

The LiteLLM admin UI is off by default. To test from a browser, set `DISABLE_ADMIN_UI` to `False` in the Render
service's **Environment** tab (it redeploys), open `HUB_URL/ui`, and sign in with user name `admin` and the admin
key. The **Test Key** page lets you chat with `hub-fast`, `hub-json` and the other model names. The UI is reachable
by anyone who has the address, so set it back to `True` when you're done.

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

1. Add `ANTHROPIC_API_KEY` in the Render service's **Environment** tab (it redeploys).
2. In `apps.yaml`, add `hub-premium` to that app's models and set its `max_budget` (USD per 30 days).
3. Merge and run `keys.py apply`. The key is blocked once it spends its budget.

## Who can reach the hub

The address is public, as every Render free service is, so the hub's own keys are the lock: every call needs an
app key (or the admin key), each app key reaches only its own models within its rate and budget, and only the admin
key can make or change keys. The admin UI is off. Keep the admin key in your password manager and in Render only.

On Cloud Run (later) there would be a second lock, Google sign-in, in front of the keys. A free Render service has no
equivalent; if the hub ever holds paid keys with real budgets, that is a reason to move it (setup-cloud-run.md).

To shut an app out at once: `keys.py revoke <app>`, and take it out of `apps.yaml`.

## Revoke or rotate a key

`HUB_URL=... python3 scripts/keys.py revoke <app>` blocks it at once. `keys.py apply` then makes a new one in
`~/llm-hub-keys/`; put it into the app. To rotate the admin key: make a new one (docs/setup.md, step 3) and paste it
over `LITELLM_MASTER_KEY` in Render's **Environment** tab (it redeploys; app keys keep working). Update the
`HUB_MASTER_KEY` GitHub secret too if you set it.

## A provider key changed or was leaked

Paste the new value over that provider's variable in Render's **Environment** tab (it redeploys). Revoke the old key
at the provider.

## A model id was retired

The live smoke test (`HUB_URL=... python3 tests/smoke_test.py --mode live`) or app errors show it on that model
name. Change the id in `config/config.yaml` (see the provider's model page in [models.md](models.md)), open a PR,
merge.

## Add a provider

Add deployments under the right model names in `config/config.yaml`, with `api_key: os.environ/<NAME>_API_KEY`,
`rpm` set to its free limit and both costs 0. Add its key name to `render.yaml` (`sync: false`) and its value in Render's **Environment** tab; for Cloud
Run later, also `scripts/gcp/set-secret.sh` and the `map` in `.github/workflows/deploy.yml`. For `hub-private`, first check the provider's own data-retention page and add it to
`PRIVATE_PROVIDERS` in `tests/check_config.py` with the source in models.md.

## Read usage

Every Monday at 09:00 India time the **Usage report** workflow writes a report on its run page: calls, tokens, cost,
how often a call fell back, and median seconds, by app, by job tag, by model name and by provider model. Run it any
time from the Actions tab (pick the number of days), or from your computer:

```bash
HUB_URL=... python3 scripts/usage.py --days 7          # Markdown
HUB_URL=... python3 scripts/usage.py --days 30 --json  # for other tools
```

It counts successful calls; provider errors are in the Render service's **Logs** tab. Spend is written once a minute.

## Keep the hub warm (live features)

The hub sleeps after 15 minutes without a call, and the next call waits about a minute while Render wakes it. Batch
jobs don't mind. A live feature such as a streaming tutor would. Free ways round it, each with a cost:

- An outside uptime monitor that calls `HUB_URL/health/liveliness` every 10 minutes keeps it awake. An always-on hub
  uses about 744 of the workspace's 750 free hours a month, so it would be the only free service there, and Neon's
  database would stay awake too, past its 100 free CU-hours. Not recommended.
- Have the app call the hub once when a learner opens the page, so it's awake by the time they ask.

The lasting fix is a paid always-on instance, on Render or Cloud Run; decide that when a live feature needs it.

## Keep the cache across restarts (Redis)

The answer cache is in the hub's memory: free, but emptied whenever the hub sleeps or restarts. If the usage
report shows many repeats that miss the cache, keep it in Redis instead. Upstash has a free Redis plan that is
enough for this; check its current limits when you sign up.

1. Make an Upstash Redis database in Mumbai (or the nearest region) and copy its `rediss://` URL.
2. Add `REDIS_URL` with that URL in the Render service's **Environment** tab.
3. In `config/config.yaml`, change `cache_params.type` from `local` to `redis`, then merge and deploy.

To go back, set `type: local` again and merge; the variable can stay.

## Upgrading LiteLLM

The image is pinned by digest in `Dockerfile`. To move to a newer release:

1. Read the release notes and the [security updates](https://docs.litellm.ai/blog/security-update-march-2026).
   Only use a version that has been out for a few days.
2. Get the new digest: `docker buildx imagetools inspect ghcr.io/berriai/litellm:<version>` (top-level `Digest`).
3. Change the `FROM` line and its comment, open a PR. CI runs the mock smoke test on the new image, also inside
   Render's free limits (512 MB, 0.1 CPU): a version that no longer fits fails there.
4. Merge; Render deploys it. Run the live smoke test. To roll back, revert the PR.

Schema migrations run when the hub starts; if the new version fails its health check, Render keeps the previous one
serving.

## Costs to watch

None while everything stays on the free plans. Render never charges a workspace without a card: if the free hours
(750 a month) or bandwidth (5 GB) run out, it stops the free services until the next month. Neon's free plan
suspends the database for the rest of the month if it uses its 100 CU-hours or 5 GB of transfer. The weekly usage
report and Render's **Metrics** tab show how close you are. Paid Claude (`hub-premium`) is the only thing that can
cost money, and only within the budget you give a key.

