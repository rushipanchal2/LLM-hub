# Model names, providers and limits

Apps ask for a job, not a provider. The hub maps each name to a list of provider models in
[`config/config.yaml`](../config/config.yaml), so a provider can be swapped there without touching any app.

## Routing

- Inside a name, calls are spread across its providers, weighted by each one's free-tier requests per minute
  (`rpm`), so no single free tier runs dry first.
- One rate-limit (429) or auth error rests that provider for 60 seconds; the call is retried on another provider.
- When every provider in a name fails, the call moves to the name's fallback: `hub-fast` and `hub-json` to
  `hub-long`, `hub-long` to `hub-fast`. `hub-private` and `hub-premium` have no fallback.
- `drop_params` is on: a parameter a provider lacks is dropped instead of failing the call.

## Providers and model ids (checked 2026-12-20)

| Provider | Models used | Free-tier limit set as `rpm` | Source |
|---|---|---|---|
| Groq | `openai/gpt-oss-120b` (Llama 3.3 70B became enterprise-only on 16 Aug 2026) | 10 (100 a day, 200K tokens a day; read 2026-12-22) | [Groq models](https://console.groq.com/docs/models) |
| Cerebras | `gpt-oss-120b` | 30 | [Cerebras models](https://inference-docs.cerebras.ai/models/overview) |
| Workers AI (Cloudflare) | `@cf/meta/llama-3.1-8b-instruct-fp8-fast`, in `hub-fast` and `hub-json` after Cerebras | 20 (10,000 free neurons a day for the account, about 800 calls; fails past that on the Free plan) | [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Google Gemini | `gemini-3.5-flash-lite`, `gemini-3.6-flash`, `gemini-embedding-001` | 10 | [Gemini models](https://ai.google.dev/gemini-api/docs/models) |
| OpenRouter | `meta-llama/llama-3.3-70b-instruct:free` | 20 | [OpenRouter free models](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/) |
| Anthropic | `claude-sonnet-5` | none (paid) | |

Free-tier limits and model ids change often. The limits above come from OpenRouter's comparison (verified by them in
April 2026); Gemini's free limits vary by model. The live smoke test after each deploy calls every name, so a retired
model id shows up as a failed deploy check: change the id here and redeploy.

Not in phase 1: a local Ollama model for `hub-private`. GitHub Models was retired on 2026-07-30, so it is no longer
an option. Adding capacity (Workers AI first; Kaggle ruled out): [capacity-and-visibility.md](capacity-and-visibility.md).

## Costs

Every free-tier deployment sets `input_cost_per_token: 0` and `output_cost_per_token: 0`, so the hub's spend shows
real money only. App keys start at a $0 budget: they can use every free model, and the hub refuses them any paid
model before the call is made (HTTP 422, checked in the smoke test). Only `hub-premium` costs money, and no app has
it yet.

## Private data (`hub-private`)

LinkAgent sends resumes and recruiter messages, so its key may only call `hub-private`, which only reaches providers
whose own pages say they don't keep API inputs by default:

- Groq: "By default, Groq does not retain customer data for inference requests"; inputs may be logged for up to
  30 days only when troubleshooting or investigating abuse ([Your data](https://console.groq.com/docs/your-data)).
- Cerebras: does not retain API requests, responses or prompt content
  ([Does Cerebras retain my data?](https://cerebras-inference.help.usepylon.com/articles/1811589793-does-cerebras-retain-my-data)).

Gemini's free tier may use inputs for training outside the EU, UK and EEA, so it is never in `hub-private`.
`tests/check_config.py` fails CI if a non-listed provider is added to `hub-private` or if it gets a fallback.

## Cache

`litellm_settings.cache` keeps answers in the hub's memory for an hour (`cache_params.ttl`). It is opt-in per call
(`mode: default_off`), so a retry after a bad answer always reaches a model; [calling.md](calling.md#the-answer-cache)
says when to opt in. The cache lives on the hub's one instance and is emptied when Cloud Run stops it after a quiet
spell; [operations.md](operations.md#keep-the-cache-across-restarts-redis) moves it to Redis. Keys with
`cache: false` in `apps.yaml` get `no-cache` and `no-store` in their metadata, so nothing they send is stored or
reused. The usage report counts cache hits per app ("From cache").

## Logging

`turn_off_message_logging` and `store_prompts_in_spend_logs: false` keep prompt and answer text out of logs and the
database. The hub records per call: key, model name, provider model, tokens, cost (0 on free tiers), latency and tags.
