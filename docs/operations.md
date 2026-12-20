# Operations

Hub address: shown on the latest **Deploy to Cloud Run** run. `HUB_URL` below means that address.

## Give a new app a key

1. Add the app to `apps.yaml` (models, `max_budget: 0`, rpm, tpm, tags). CI checks it.
2. Merge, then in Cloud Shell: `HUB_URL=... python3 scripts/keys.py apply`.
3. Copy the key into the app's own secret store:
   `gcloud secrets versions access latest --secret llm-hub-key-<app>` (paste it straight into the app's secret).

## Change an app's limits

Edit its entry in `apps.yaml`, merge, run `keys.py plan` to see the change, then `keys.py apply`. The key stays
the same, so the app needs no change.

## Turn on the paid model for one app

1. Store the Anthropic key: `bash scripts/gcp/set-secret.sh llm-hub-anthropic-api-key`, then redeploy.
2. In `apps.yaml`, add `hub-premium` to that app's models and set its `max_budget` (USD per 30 days).
3. Merge and run `keys.py apply`. The key is blocked once it spends its budget.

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

## Read usage

Per key, with the admin key:

```bash
KEY="$(gcloud secrets versions access latest --secret llm-hub-master-key)"
curl -s "$HUB_URL/key/list?return_full_object=true" -H "Authorization: Bearer $KEY" \
  | python3 -c 'import sys,json; [print(k["key_alias"], k["spend"], k["models"]) for k in json.load(sys.stdin)["keys"]]'
```

Spend is written once a minute. A weekly usage line per app and job comes in phase 3.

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

Cloud Run's free tier (180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests a month) is shared across
the billing account with the academy. The hub is billed only while it answers. The project's budget alert covers it.
