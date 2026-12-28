<img src="brand/llm-hub-tile.svg" alt="LLM hub logo" width="72">

# LLM hub

One OpenAI-compatible API for all my apps. Apps call job-shaped model names (`hub-fast`, `hub-json`, ...) with their
own token; the hub tries free providers in order and moves on when one fails or hits its limit.

**Where it runs now:** Cloudflare's AI Gateway, on Cloudflare's free plan, under the academy's sagebold99 account: no
server, no database, nothing to keep awake. Two gateways, `llm-hub` and `llm-hub-private` (no logs, no cache), each
with one route per model name, built from this repo by `scripts/cloudflare_gateway.py`. Setup:
[docs/setup.md](docs/setup.md). Keep this repo private (step 1 there).

**Dashboard:** a small web app on Cloudflare's free Workers plan: sign in with Google, see how much of each free
limit is left today, try the model names, register apps with their own keys and limits, watch every call on an
Activity page, hand over batches as background jobs, and (admins) add people, models and providers. Live at
https://hub.shipaiacademy.com. Setup and how it works:
[docs/dashboard.md](docs/dashboard.md).

```
apps ──(hub key)──▶ hub.shipaiacademy.com ──▶ llm-hub ──────────▶ Gemini · Workers AI · Cerebras · Groq (free tiers)
                    picks a provider with                         then Nebius (promo credit, last resort)
                    free room for each call ──▶ llm-hub-private ─▶ Groq · Workers AI · Cerebras only
```

Which provider answers, and what happens when one is full: [docs/models.md](docs/models.md#routing-on-the-live-hub-since-2026-12-28).

**Later:** the self-hosted LiteLLM hub in this repo (per-app model lists and budgets, answer cache, paid Claude, usage
report) still builds and passes CI, ready for Google Cloud Run once billing works
([docs/setup-cloud-run.md](docs/setup-cloud-run.md)). It needs about 900 MB of memory, so free 512 MB hosts don't
fit it. The rest of this README describes that self-hosted hub; the model names are the same on both.

| Model name | For | Goes to |
|---|---|---|
| `hub-fast` | short summaries, scoring | Gemini Flash-Lite, Workers AI, Cerebras, OpenRouter free, Groq; then `hub-long`; Nebius last |
| `hub-json` | answers that must be one JSON object | Gemini Flash-Lite, Cerebras, Workers AI, Groq; then `hub-long`; Nebius last |
| `hub-long` | course drafts, long context | Gemini Flash, Cerebras, Gemini Flash-Lite, Workers AI; then `hub-fast`; Nebius last |
| `hub-private` | resumes, personal data | Groq, Workers AI, Cerebras only (no fallback); Groq's free calls (100 a day per model) are kept for it |
| `hub-premium` | hard reasoning | Claude (paid); no app has it yet |
| `hub-embed` | embeddings | Gemini embeddings |

Details and why: [docs/models.md](docs/models.md). Calling it from an app: [docs/calling.md](docs/calling.md).

## Status

All five planned phases are built and tested in CI with mock providers. Nothing is deployed yet: deploying needs the
one-time setup in [docs/setup.md](docs/setup.md) (your provider keys, a free Neon database, one Cloud Shell
script).

| Phase | What | State |
|---|---|---|
| 1 | Hub: model names, failover, app keys with limits, deploy to Cloud Run | built |
| 2 | AI Academy on the hub, with per-job tags | built, PR in `Ai-academy` |
| 3 | Weekly usage report per app, job and provider | built (`scripts/usage.py`, weekly workflow) |
| 4 | Shared Python and TypeScript clients; guides for LinkAgent, the router and Autodev; Claude-format endpoint | built ([docs/apps.md](docs/apps.md)) |
| 5 | Streaming; warm-instance switch for live features | built (`HUB_MIN_INSTANCES`) |
| + | Dashboard: Google sign-in, free limits left, playground, apps with own keys and limits, Activity (calls, failures, speed), Connect, users, platforms (Cloudflare Worker + D1, free) | live ([docs/dashboard.md](docs/dashboard.md)) |
| + | Router: picks a provider with free room for each call, moves on after errors and unusable answers, shows why on the dashboard; new logo | built 2026-12-28, goes live with migration `0007_router.sql` and a deploy ([docs/models.md](docs/models.md#routing-on-the-live-hub-since-2026-12-28)) |
| + | Background jobs: apps send up to 100 calls at once and collect answers later; queue + 10-minute cron, retries after rate limits, 30% of each day kept for live calls, no `hub-private` | built 2026-12-24, needs the queue, a migration and a deploy ([docs/jobs.md](docs/jobs.md)) |
| + | Answer cache: repeats that opt in are answered from memory for an hour; private apps never cached | built ([docs/calling.md](docs/calling.md#the-answer-cache)) |
| + | Nebius Token Factory as the last step of the shared routes (custom provider, $25 promo credit, spend estimate on the dashboard) | live on the routes 2026-12-23; answers once the Nebius key is stored on `llm-hub` ([docs/models.md](docs/models.md#nebius-added-2026-12-23)) |

Left for later, on purpose: Redis for the cache (only if the usage report shows repeats missing it; steps in
[docs/operations.md](docs/operations.md)), Langfuse traces and a local Ollama model for `hub-private` (GitHub Models was retired on 2026-07-30).

**More capacity and visibility (2026-12-22):** Workers AI added to `hub-fast` and `hub-json`, and a provider health
section on the dashboard. Kaggle GPUs can't serve the hub under Kaggle's terms. Details: [docs/capacity-and-visibility.md](docs/capacity-and-visibility.md).

## Layout

| Path | What |
|---|---|
| `brand/` | the logo files and how to use them ([brand/README.md](brand/README.md)) |
| `dashboard/` | the hub dashboard (Cloudflare Worker + D1): Google sign-in, limits overview, playground, keys, users ([docs/dashboard.md](docs/dashboard.md)) |
| `cloudflare.yaml` | the Cloudflare gateways: which model names each has, logs, rate limit, provider names |
| `scripts/cloudflare_gateway.py` | `show`, `plan`, `apply`: builds the gateways and routes from `cloudflare.yaml` + `config/config.yaml` |
| `tests/cloudflare_smoke.py` | live check: one call per route on a gateway, with an app token |
| `config/config.yaml` | LiteLLM config (also the provider order for the Cloudflare routes): model names, providers, free-tier limits, failover, privacy settings |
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
