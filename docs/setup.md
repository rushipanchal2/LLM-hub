# One-time setup (Rishi)

All on free plans, under the academy's sagebold99 accounts. Nothing deploys until step 5. The hub goes into the existing Google Cloud
project `ai-acedemy` (Mumbai), so it shares that project's billing account and its $15 budget alert.

## 1. Get the provider keys

Free accounts. Keep each key somewhere private until step 4.

| Provider | Where | Secret name in step 4 |
|---|---|---|
| Groq | https://console.groq.com/keys | `llm-hub-groq-api-key` |
| Cerebras | https://cloud.cerebras.ai | `llm-hub-cerebras-api-key` |
| Google Gemini | https://aistudio.google.com/apikey | `llm-hub-gemini-api-key` |
| OpenRouter | https://openrouter.ai/keys | `llm-hub-openrouter-api-key` |
| Anthropic (optional, paid) | https://console.anthropic.com | `llm-hub-anthropic-api-key` |

## 2. Create the database

1. In Supabase, make a **new free project** named `llm-hub`, region **Mumbai (ap-south-1)**. A separate project keeps
   the academy's database and its row-level security untouched.
2. Open **Connect** and copy the **Session pooler** connection string (port 5432 on the pooler host). Cloud Run
   reaches Supabase over IPv4, which the direct connection doesn't offer on the free plan, and LiteLLM's schema
   migrations need session mode, not the transaction pooler (port 6543).
3. Put the database password into it. If the password has symbols, URL-encode them.
4. Supabase pauses a free project after a week with no activity; the hub's daily traffic keeps it awake.

## 3. Google Cloud: one script

Open Cloud Shell in the `ai-acedemy` project and run (the repo id ties sign-in to this repository only):

```bash
git clone https://github.com/rushipanchal2/LLM-hub.git && cd LLM-hub
bash scripts/gcp/setup.sh ai-acedemy   # the hub repo's id (1504250024) is built in
```

It turns on the needed services, makes an image store `llm-hub`, two service accounts (`llm-hub-deployer` for
GitHub Actions, `llm-hub-runtime` for the hub), one Google identity per app in `apps.yaml` (`hubc-<app>`, the only
callers the private hub lets in besides you), and keyless GitHub sign-in for this repo's `main` branch and for the
academy repo's workflows (as `hubc-academy-content` and `hubc-academy-web` only).
It prints three values: add them in GitHub under **Settings > Secrets and variables > Actions > Variables**
(`GCP_PROJECT_ID`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`).

## 4. Store the secrets

Still in Cloud Shell, one at a time. Each command asks for the value without showing it, and lets only the hub's
runtime account read that one secret.

```bash
bash scripts/gcp/set-secret.sh llm-hub-master-key --generate   # admin key, made for you
bash scripts/gcp/set-secret.sh llm-hub-database-url            # the string from step 2
bash scripts/gcp/set-secret.sh llm-hub-groq-api-key
bash scripts/gcp/set-secret.sh llm-hub-cerebras-api-key
bash scripts/gcp/set-secret.sh llm-hub-gemini-api-key
bash scripts/gcp/set-secret.sh llm-hub-openrouter-api-key
```

Leave out `llm-hub-anthropic-api-key` until you decide to give an app `hub-premium`. `llm-hub-redis-url` is optional too (docs/operations.md, Redis for the cache).

## 5. Deploy

GitHub: **Actions > Deploy to Cloud Run > Run workflow**. It builds the image, deploys `llm-hub` as a private
service, lets in the deploy and each app's Google identity, checks that a call without Google sign-in is refused,
then calls every free model name once with a throwaway key. The run's summary shows the hub's address.

## 6. Make the app keys

In Cloud Shell (the scripts sign in to the private hub as you, with `gcloud auth print-identity-token`):

```bash
HUB_URL=https://llm-hub-<number>.asia-south1.run.app python3 scripts/keys.py plan
HUB_URL=https://llm-hub-<number>.asia-south1.run.app python3 scripts/keys.py apply
```

Each app's key goes into Secret Manager as `llm-hub-key-<app>`; nothing is printed.

## 7. Turn on the weekly usage report

Add the repository variable `HUB_URL` (the hub's address from step 5). The **Usage report** workflow then runs every
Monday; see docs/operations.md.

## 8. Move the apps

AI Academy first (its own `docs/llm-hub.md`), then the others: [apps.md](apps.md).
