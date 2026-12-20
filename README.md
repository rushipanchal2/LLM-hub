# LLM hub

One OpenAI-compatible API for all my apps. Apps call job-shaped model names (`hub-fast`, `hub-json`, ...) with their
own key; the hub picks a free provider with quota left, fails over when one hits a limit, and keeps each app inside
its models, rate and budget. It runs the [LiteLLM proxy](https://docs.litellm.ai/docs/simple_proxy/) (official
image, pinned by digest) on Cloud Run in Mumbai, with keys and spend in Postgres.

**Private (admin only):** Cloud Run lets in only callers signed in to Google as an allowed identity: you (project
owner), the deploy, and one identity per app (`hubc-<app>`). The hub then checks the app's own key. Two locks, so a
leaked app key alone gets nowhere, and only your admin key can make or change app keys.

```
apps ──(Google sign-in + app key)──▶ private LLM hub on Cloud Run ──▶ Groq · Cerebras · Gemini · OpenRouter (free tiers)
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

Details and why: [docs/models.md](docs/models.md). Calling it from an app: [docs/calling.md](docs/calling.md). Free test deploy on Hugging Face: [docs/test-deploy.md](docs/test-deploy.md).

## Status

All five planned phases are built and tested in CI with mock providers. Nothing is deployed yet: deploying needs the
one-time setup in [docs/setup.md](docs/setup.md) (your provider keys, a free Supabase project, one Cloud Shell
script).

| Phase | What | State |
|---|---|---|
| 1 | Hub: model names, failover, app keys with limits, deploy to Cloud Run | built |
| 2 | AI Academy on the hub, with per-job tags | built, PR in `Ai-academy` |
| 3 | Weekly usage report per app, job and provider | built (`scripts/usage.py`, weekly workflow) |
| 4 | Shared Python and TypeScript clients; guides for LinkAgent, the router and Autodev; Claude-format endpoint | built ([docs/apps.md](docs/apps.md)) |
| 5 | Streaming; warm-instance switch for live features | built (`HUB_MIN_INSTANCES`) |
| + | Answer cache: repeats that opt in are answered from memory for an hour; private apps never cached | built ([docs/calling.md](docs/calling.md#the-answer-cache)) |

Left for later, on purpose: Redis for the cache (only if the usage report shows repeats missing it; steps in
[docs/operations.md](docs/operations.md)), Langfuse traces, GitHub Models and a local Ollama model for `hub-private`.

## Layout

| Path | What |
|---|---|
| `config/config.yaml` | LiteLLM config: model names, providers, free-tier limits, failover, privacy settings |
| `apps.yaml` | one entry per app: models it may call, budget, rpm/tpm, tags |
| `Dockerfile` | the pinned LiteLLM image plus the config |
| `scripts/keys.py` | makes and updates app keys from `apps.yaml`; new keys go to Secret Manager, never to the screen |
| `scripts/usage.py` | usage report: calls, tokens, cost, fallbacks, cache hits, speed per app, job and provider |
| `clients/` | one-file clients for apps: `python/hub_client.py`, `typescript/hub.ts` (JSON answers with checks and one retry) |
| `scripts/gcp/` | one-time Google Cloud setup (incl. one Google identity per app), storing secrets, key files for apps outside Google |
| `tests/check_config.py` | rules the config must keep (keys from env only, free models cost 0, private stays private) |
| `tests/smoke_test.py` | against a running hub: mock mode in CI, live mode after each deploy |
| `tests/fake_provider.py` | a stand-in provider for CI whose answers differ every call, so cache hits can be told apart |
| `tests/client_test.py` | both clients against a running mock hub |
| `.github/workflows/` | CI on every PR; deploy to Cloud Run on merge to `main`; weekly usage report (both skipped until set up) |
| `docs/operations.md` | everyday jobs: add an app, rotate a key, add a provider, upgrade LiteLLM, read usage |
| `docs/apps.md` | moving each app onto the hub |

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
LITELLM_MASTER_KEY=sk-local-master python tests/client_test.py     # needs node 22+
```
