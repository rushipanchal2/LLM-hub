# One-time setup (Rishi)

Everything here is free, needs no card, and sits under the academy's **sagebold99** accounts. The hub runs on
Render's free plan in Singapore, with its keys and usage log in a free Neon Postgres database. Nothing deploys until
step 4. Never paste a key into a chat, an issue or a file in this repo: each one is typed into Render's form once.

The Google Cloud Run setup is kept for later in [setup-cloud-run.md](setup-cloud-run.md).

## 1. Move the repo to sagebold99 and make it private

1. Signed in to GitHub as `rushipanchal2`, open this repo's **Settings > General**, scroll to **Danger Zone**,
   press **Transfer**, and transfer it to `sagebold99-gif`. GitHub redirects the old address, and the repo keeps its
   id, history and pull requests.
2. Signed in as `sagebold99-gif`, same page: **Change repository visibility > Make private**.

Private repos get 2,000 free GitHub Actions minutes a month; CI uses a few minutes per pull request.

## 2. Make the database (Neon)

1. Sign up at [neon.com](https://neon.com) with the sagebold99 Google account, on the Free plan.
2. Make a project named `llm-hub`, the default Postgres version, region **AWS Asia Pacific (Singapore)**, the same region as the hub.
3. In the project's compute settings, set the size to a fixed **0.25 CU**. The free plan gives 100 CU-hours a month
   per project, which is about 400 hours at that size; the database sleeps after 5 idle minutes and wakes on the next
   query.
4. Press **Connect**, turn **Connection pooling off**, and copy the connection string. It looks like
   `postgresql://USER:PASSWORD@ep-NAME.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`. LiteLLM runs its schema
   migrations at start-up, and those need the direct connection, not the pooled one. Keep it for step 4.

Why not Render's own Postgres: its free database is deleted 30 days after it's made. Why not the academy's Supabase
project: the hub's tables would sit in the academy's database, and a free Supabase project pauses after a quiet week.

## 3. Get the keys

Free accounts, signed up with sagebold99. Keep each key in a password manager until step 4.

| Key | Where | Render name in step 4 |
|---|---|---|
| Groq | https://console.groq.com/keys | `GROQ_API_KEY` |
| Cerebras | https://cloud.cerebras.ai | `CEREBRAS_API_KEY` |
| Google Gemini | https://aistudio.google.com/apikey | `GEMINI_API_KEY` |
| OpenRouter | https://openrouter.ai/keys | `OPENROUTER_API_KEY` |
| Hub admin key | make it on your own computer (below) | `LITELLM_MASTER_KEY` |

The admin key must start with `sk-`. Make one in a terminal and save it in your password manager:

```bash
python3 -c "import secrets; print('sk-' + secrets.token_urlsafe(32))"
```

Use your own keys only. Groq, Gemini, Cerebras and OpenRouter terms don't allow pooling other people's free keys;
each person who uses the hub gets their own hub key instead (step 6).

## 4. Deploy on Render

1. Sign up at [render.com](https://render.com) with **GitHub**, as `sagebold99-gif`. No card is asked for. When
   GitHub asks which repositories Render may see, pick **Only select repositories > LLM-hub**.
2. **New > Blueprint**, pick `sagebold99-gif/LLM-hub`, branch `main`. Render reads `render.yaml` and asks for six
   values: the database string from step 2 and the five keys from step 3.
3. Press **Deploy Blueprint**. The first deploy builds the image and sets up the database tables, which takes a few
   minutes. The service page then shows the hub's address, like `https://llm-hub-xxxx.onrender.com`.

From then on, every merge to `main` deploys by itself once CI has passed. If a new version fails its health check,
Render keeps the previous one serving.

## 5. Check it

```bash
curl https://llm-hub-xxxx.onrender.com/health/liveliness        # "I'm alive!"
git clone https://github.com/sagebold99-gif/LLM-hub.git && cd LLM-hub && pip install pyyaml
HUB_URL=https://llm-hub-xxxx.onrender.com python3 tests/smoke_test.py --mode live
```

The smoke test asks for the admin key (nothing shows as you paste it), makes a throwaway key, calls every free model
name once and deletes the key. A provider whose key is wrong fails its own line and says which. If the hub was
asleep, the first answer takes about a minute.

## 6. Make the app keys

```bash
HUB_URL=https://llm-hub-xxxx.onrender.com python3 scripts/keys.py plan
HUB_URL=https://llm-hub-xxxx.onrender.com python3 scripts/keys.py apply
```

Each app's key is saved as a file in `~/llm-hub-keys/` that only you can read; nothing is printed. Put each one into
its app's own secrets as `HUB_KEY` (with `HUB_URL` = the hub's address), then delete the file. A person who wants
their own hub key gets an entry in `apps.yaml` the same way.

## 7. Weekly usage report (optional)

In GitHub, **Settings > Secrets and variables > Actions**: add the variable `HUB_URL` (the hub's address) and the
secret `HUB_MASTER_KEY` (the admin key). The **Usage report** workflow then runs every Monday; see
[operations.md](operations.md#read-usage).

## 8. Move the apps

AI Academy first, then the others: [apps.md](apps.md).

## What the free plans mean

- **Sleep:** the hub sleeps after 15 minutes without a call and takes about a minute (sometimes more, on the free
  instance's small CPU) to wake. The shared clients wait up to 150 seconds per call, so batch jobs don't notice.
  Live features would; see [operations.md](operations.md#keep-the-hub-warm-live-features).
- **Hours:** Render gives a workspace 750 free hours a month, shared by all its free services. A sleeping hub uses
  none. If the hours run out, Render stops the free services until the next month; it never charges without a card.
- **Size:** 512 MB of memory and 0.1 CPU. CI runs every change under those limits and fails if the hub runs out of
  memory.
- **Bandwidth:** 5 GB a month on Render's free workspace and 5 GB on Neon's free plan; text calls use a small part of
  that.
- **Restarts:** Render can restart a free service at any time; the in-memory answer cache then starts empty.
