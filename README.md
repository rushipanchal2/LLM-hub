# LLM hub

One OpenAI-compatible API for all my apps. Apps call job-shaped model names (`hub-fast`, `hub-json`, ...) with their
own key; the hub picks a free provider with quota left, fails over when one hits a limit, and keeps each app inside
its models, rate and budget. It runs the [LiteLLM proxy](https://docs.litellm.ai/docs/simple_proxy/) (official
image, pinned by digest) on Cloud Run in Mumbai, with keys and spend in Postgres.

```
apps ──(OpenAI API + app key)──▶ LLM hub on Cloud Run ──▶ Groq · Cerebras · Gemini · OpenRouter (free tiers)
                                   keys, limits, router,        └─▶ Claude (paid, off until a key is given a budget)
                                   failover, usage log ──▶ Postgres (free Supabase project)
```

| Model name | For | Goes to |
|---|---|---|
| `hub-fast` | short summaries, scoring | Groq, Cerebras, Gemini Flash-Lite, OpenRouter free; then `hub-long` |
| `hub-json` | answers that must be one JSON object | Groq, Cerebras, Gemini Flash-Lite; then `hub-long` |
| `hub-long` | course drafts, long context | Gemini Flash; then `hub-fast` |
| `hub-private` | resumes, personal data | Groq, Cerebras only (no fallback) |
| `hub-premium` | hard reasoning | Claude (paid); no app has it yet |
| `hub-embed` | embeddings | Gemini embeddings |

Details and why: [docs/models.md](docs/models.md). Calling it from an app: [docs/calling.md](docs/calling.md).

## Status

**Phase 1 (hub MVP)**: built, tested in CI with mock providers, not deployed yet. Deploying needs the one-time setup
in [docs/setup.md](docs/setup.md). Phases 2 to 5 (AI Academy on the hub, usage and cost, other apps, live features)
come one at a time after review.

## Layout

| Path | What |
|---|---|
| `config/config.yaml` | LiteLLM config: model names, providers, free-tier limits, failover, privacy settings |
| `apps.yaml` | one entry per app: models it may call, budget, rpm/tpm, tags |
| `Dockerfile` | the pinned LiteLLM image plus the config |
| `scripts/keys.py` | makes and updates app keys from `apps.yaml`; new keys go to Secret Manager, never to the screen |
| `scripts/gcp/` | one-time Google Cloud setup, and storing secrets |
| `tests/check_config.py` | rules the config must keep (keys from env only, free models cost 0, private stays private) |
| `tests/smoke_test.py` | against a running hub: mock mode in CI, live mode after each deploy |
| `.github/workflows/` | CI on every PR; deploy to Cloud Run on merge to `main` (skipped until set up) |
| `docs/operations.md` | everyday jobs: add an app, rotate a key, add a provider, upgrade LiteLLM, read usage |

## Run it locally

Needs Docker. Uses mock providers, so no keys are needed.

```bash
pip install pyyaml
python tests/make_test_config.py /tmp/test-config.yaml
docker run -d --name hub-db -e POSTGRES_PASSWORD=local -e POSTGRES_DB=litellm -p 5432:5432 postgres:16-alpine
docker build -t llm-hub:local .
docker run --rm --network host -v /tmp/test-config.yaml:/app/config.yaml:ro \
  -e DATABASE_URL=postgresql://postgres:local@127.0.0.1:5432/litellm -e LITELLM_MASTER_KEY=sk-local-master llm-hub:local
# in another terminal
LITELLM_MASTER_KEY=sk-local-master python tests/smoke_test.py --mode mock
```
