# Model names, providers and limits

Apps ask for a job, not a provider. The hub maps each name to a list of provider models in
[`config/config.yaml`](../config/config.yaml), so a provider can be swapped there without touching any app.

## Routing on the live hub (since 2026-12-28)

The hub dashboard (https://hub.shipaiacademy.com/v1) picks the provider for each call itself, in
[`dashboard/src/router.ts`](../dashboard/src/router.ts). Before, Cloudflare's dynamic routes did it: a fixed list tried
from the top every time.

| Model name | Order (free first, Nebius's credit last) |
|---|---|
| `hub-fast` | Gemini 3.5 Flash-Lite, Workers AI GLM-4.7-Flash, Cerebras, Groq gpt-oss-20b, Groq Qwen, Groq gpt-oss-120b, Gemini 3.6 Flash, Nebius |
| `hub-json` | Gemini 3.5 Flash-Lite, Cerebras, GLM-4.7-Flash, Groq gpt-oss-20b, Qwen, gpt-oss-120b, Gemini 3.6 Flash, Nebius |
| `hub-long` | Gemini 3.6 Flash, Cerebras, Gemini 3.5 Flash-Lite, GLM-4.7-Flash, Groq gpt-oss-20b, Qwen, gpt-oss-120b, Nebius |
| `hub-private` | Groq gpt-oss-120b, Qwen, gpt-oss-20b, Workers AI GLM-4.7-Flash, Cerebras, Workers AI gpt-oss-20b |
| `hub-tools`, `hub-reason` | Workers AI first, then Groq (and Gemini for `hub-reason`) |

For each call the router:

1. **Skips full providers.** It counts every answer per model (calls, tokens, neurons) against the free limits on the
   Models & limits page, each over the provider's own day. Providers with room go first, in the order above. Full and
   resting ones are still tried at the end, because a limit figure can be out of date.
2. **Sends each provider a request it accepts.** Gemini refuses `seed` and a few other settings, so those are left out
   for it, and it is asked to think briefly (it took 9 to 17 seconds otherwise). Workers AI gets a `max_tokens` of
   4,096 (8,192 on `hub-long`) when the app sent none, because its own default cuts every answer at 256 tokens.
3. **Moves on** after an error, a timeout (15 seconds a try on `hub-private`, 60 elsewhere), an empty answer, a
   cut-off answer, or broken JSON when the app asked for JSON.
4. **Lets a provider rest** after it says it is full: about a minute for a per-minute limit, half an hour or so for a
   daily one, six hours when its credit is gone or the model isn't there, an hour for a refused key. Other failures
   rest it only when they repeat.
5. **Says what happened.** Activity's latest calls show which providers were tried first and why they failed; Providers
   has a "Routing right now" list. The answer carries `x-hub-served-by` and `x-hub-tried`, and a 429 carries
   `retry-after`.

Shared routes stop using Workers AI at 6,000 neurons a day, so 4,000 stay for `hub-private`.

`scripts/cloudflare_gateway.py` still builds Cloudflare's dynamic routes in the same order. The hub uses them only if
the gateway refuses its token at the address the router calls, and for model names an admin adds by hand.

### What went wrong on 2026-12-27

577 calls that day (India time), 46 refused, all on `hub-private`:

- **38 calls** found every provider full: Groq's three models had used their 100 free calls each, which left Cerebras
  alone at 5 calls a minute. **4 calls** hit the private gateway's own limit of 30 a minute (now 120). **4 calls** hit
  the AI Academy app's daily cap in the hub, then 500 (now 800).
- **Gemini answered nothing.** Calls went through Cloudflare's REST address, where a dynamic route never reached
  Gemini, and Gemini refuses the `seed` that the academy's agents send. The router uses the gateway's own address.
- **Workers AI was barely used** (about 180 of 10,000 neurons): it wasn't on `hub-private`, and it cut its answers at
  256 tokens.
- **The "1,000 calls"** on the Overview is the hub's own daily cap on the owner's login, set on Users. No provider
  sets it.

## Routing on the self-hosted hub (later)

- Inside a name, calls are spread across its providers, weighted by each one's free-tier requests per minute
  (`rpm`), so no single free tier runs dry first.
- One rate-limit (429) or auth error rests that provider for 60 seconds; the call is retried on another provider.
- When every provider in a name fails, the call moves to the name's fallback: `hub-fast` and `hub-json` to
  `hub-long`, `hub-long` to `hub-fast`. `hub-private` and `hub-premium` have no fallback.
- `drop_params` is on: a parameter a provider lacks is dropped instead of failing the call.

## Providers and model ids (checked 2026-12-20)

| Provider | Models used | Free-tier limit set as `rpm` | Source |
|---|---|---|---|
| Groq | `openai/gpt-oss-120b` (Llama 3.3 70B became enterprise-only on 16 Aug 2026) | 10 (100 a day, 200K tokens a day; read 2026-12-22). One limit for all routes, so since 2026-12-24 `hub-private` tries Groq first and `hub-fast` and `hub-json` try it last of the free providers | [Groq models](https://console.groq.com/docs/models) |
| Groq (added 2026-12-24) | `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, in every route just before Groq's `gpt-oss-120b`, and in `hub-private` right after it | 10 each (100 a day and 200K tokens a day each on the free plan, read 2026-12-24; Groq's page doesn't say outright that each model has its own quota) | [Groq rate limits](https://console.groq.com/docs/rate-limits) |
| Cerebras | `gpt-oss-120b` | 5 (trial: 5 calls a minute, 1M tokens a day, read 2026-12-28) | [Cerebras models](https://inference-docs.cerebras.ai/models/overview) Not a free tier: a $5 trial credit that expires 30 days after it's granted; then Cerebras stops answering until credits are bought (rate limits page, read 2026-12-24), and routes move on to the next provider |
| Workers AI (Cloudflare) | `@cf/zai-org/glm-4.7-flash` in every route (it replaced `llama-3.1-8b-instruct-fp8-fast` on 2026-12-28), `@cf/openai/gpt-oss-20b` last in `hub-private` | 20 (10,000 free neurons a day for the account, roughly 700 calls with thinking off; fails past that on the Free plan) | [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Google Gemini | `gemini-3.5-flash-lite`, `gemini-3.6-flash`, `gemini-embedding-001` | 10. Google shows the free limits only in [AI Studio](https://aistudio.google.com/rate-limit). Until the real numbers are copied in, the hub uses figures others measured (Sept and Dec 2026): Flash-Lite 15 a minute and 500 a day, 3.6 Flash 5 a minute and 20 a day | [Gemini models](https://ai.google.dev/gemini-api/docs/models) |
| OpenRouter | `meta-llama/llama-3.3-70b-instruct:free` | 20 | [OpenRouter free models](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/) |
| Nebius Token Factory | `openai/gpt-oss-120b`, last in `hub-fast` and `hub-json` (and so last in `hub-long`'s fallback) | 5 (a low weight on the self-hosted hub; Nebius scales its own limit from your use) | [gpt-oss-120b on Nebius](https://nebius.com/models/openai/gpt-oss-120b) |
| Anthropic | `claude-sonnet-5` | none (paid) | |

Free-tier limits and model ids change often. The limits above come from OpenRouter's comparison (verified by them in
April 2026); Gemini's free limits vary by model. The live smoke test after each deploy calls every name, so a retired
model id shows up as a failed deploy check: change the id here and redeploy.

Not in phase 1: a local Ollama model for `hub-private`. GitHub Models was retired on 2026-07-30, so it is no longer
an option. Adding capacity (Workers AI first; Kaggle ruled out): [capacity-and-visibility.md](capacity-and-visibility.md).

## More free models (2026-12-24)

Rishi, 2026-12-24 ("Add them"), after the budget report: Groq's `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` joined
every route. On `hub-fast`, `hub-json` and `hub-long` they come before Groq's `gpt-oss-120b`, so shared work uses
them first and leaves `gpt-oss-120b`'s 100 calls a day for `hub-private`. On `hub-private` they come right after
`gpt-oss-120b`, so learners' questions keep going when its daily limit runs out. Groq keeps no API inputs by default,
the same reason Groq is on the private route.

Cerebras Qwen 3.8 27B and Inkling 2 Small were **not** added: re-reading Cerebras's rate limits page showed the
"Free Trial" is a $5 credit that expires 30 days after it's granted, so more Cerebras models would spend the same
credit faster, not add free room. The route versions before this change stay under each route's **Versions** in
Cloudflare for a rollback: `hub-fast` f09af197, `hub-json` 38ed3751, `hub-long` b7ec4a09, `hub-private` dfd815dc.

## Workers AI models for the agent team (2026-12-24)

Rishi, 2026-12-24 ("Add Workers AI now"): three open models on Workers AI, on the same Cloudflare account, so the
24/7 agent team has its own small models without a server of its own.

| Name | Model | For | Neurons per 1M tokens (in / out) |
|---|---|---|---|
| `hub-tools` | `@cf/ibm-granite/granite-4.0-h-micro` (IBM, Apache 2.0) | tool calls, checklists, short JSON steps | 1,545 / 10,182 |
| `hub-reason` | `@cf/zai-org/glm-4.7-flash` (Z.ai, MIT) | the hardest agent steps: plans, multi-step reasoning | 5,500 / 36,364 |
| `hub-embed` | `@cf/qwen/qwen3-embedding-0.6b` (Alibaba, Apache 2.0) | lesson search for the tutor, 1,024 numbers per text | 1,073 / none |

All three share the account's **10,000 free neurons a day** (with the Llama model already on `hub-fast` and
`hub-json`). On the Workers **Free** plan, calls past that fail until 00:00 UTC and nothing is charged; the gateway
then moves `hub-tools` and `hub-reason` to their next provider (Groq, then Gemini). On Workers Paid the same calls
would be billed at $0.011 per 1,000 neurons, so check the plan at
https://dash.cloudflare.com/c9c7b53bbfc274af5555177b5fb937ae/workers/plans before relying on the cap.

Rough split of 10,000 neurons: a Granite tool step of 1,000 tokens in and 200 out is about 3.6 neurons; a GLM step of
1,000 in and 1,000 out with thinking is about 42 (about 14 with `chat_template_kwargs: {"enable_thinking": false}`,
which skips the thinking); embedding a 2,000-word lesson is about 3. So 100 GLM steps (4,200), 500 Granite steps
(1,800) and the whole course library embedded once (40 lessons, about 120) still leave room for the Llama fallback.
The Overview's neuron estimate counts every Workers AI answer.

GLM-4.7-Flash thinks before it answers by default. Give it `max_tokens` of 2,000 or more, or turn thinking off;
with 300 it spent every token thinking and returned no answer in testing.

`hub-embed` is not a gateway route (gateway routes are chat only): `POST /v1/embeddings` on the hub dashboard calls
Workers AI through the `llm-hub` gateway itself. One model only, because vectors from two models can't be compared.
The shared clients' gateway-only mode still uses Gemini's `gemini-embedding-001` (3,072 numbers), so an app keeps to
one of the two.

## Nebius (added 2026-12-23)

Nebius Token Factory is an OpenAI-compatible API (`https://api.tokenfactory.nebius.com/v1/`, `Authorization: Bearer`
key). Cloudflare's AI Gateway doesn't list Nebius as a provider, so the hub adds it as a **custom provider** (slug
`nebius`, called `custom-nebius` in routes, logs and analytics), declared in `cloudflare.yaml` under
`custom_providers` and made by `scripts/cloudflare_gateway.py apply`.

- **Model:** `openai/gpt-oss-120b`, the same model Groq and Cerebras serve, so answers look alike whichever provider
  answers. 131K context, tool calling and structured output listed on Nebius's model page.
- **Not free.** Nebius has no free tier. It runs on a $25 Token Factory promo credit at $0.15 per million tokens in
  and $0.60 out (Nebius's model page, read 2026-12-23): about 2,200 calls of 1,000 tokens in and 500 out per dollar,
  so roughly 55,000 calls for $25. Nebius's billing page says a billing account needs a bank card, and once the
  balance is below zero the card is charged. So:
  - every route tries Nebius **last**, after every free provider (the script moves credit-paid providers to the end
    of each route; `tests/check_config.py` keeps it the last deployment of its group);
  - the dashboard shows an estimate of today's Nebius spend and warns past $0.50 a day; Nebius's own Billing page has
    the real balance.
- **Rate limits:** Nebius sets them per account in its console (Rate Limits page) and raises them by 20% when you
  use 80% or more for 15 minutes, up to 4x the base. No published daily cap.
- **Private data:** Nebius keeps inputs and outputs (in Finland) to speed up later answers unless Zero Data
  Retention is turned on for the whole account; it never trains on them. So Nebius is **not** in `hub-private`. It
  could be added there after you turn on Zero Data Retention in the Nebius profile, with that written down here.
- **Terms and the key pool:** the Nebius Services Agreement (section 4.1.7) says you may not transfer or assign the
  services to third parties without Nebius's written consent, and (7.2) you answer for all use under your login. Your
  own apps calling through your own key is fine (Nebius calls these "Customer Products"). A pool of other people's
  Nebius keys would run into the same problem as Groq, Cerebras and Google (`docs/dashboard.md`). Section 4.1.10(a)
  also says the services are not for "consumer, personal, family, or household purposes".
- **Live since 2026-12-23 ~02:52 UTC** (Rishi's "Add it live"): the custom provider `nebius` exists on the account and
  `hub-fast`, `hub-json` and `hub-long` on `llm-hub` end with `custom-nebius/openai/gpt-oss-120b` (new versions
  8b2027ca, 1bceb810 and 72c76cc6). The versions before it stay under each route's **Versions** in Cloudflare for a
  rollback (22eeedb3, 2627fbea and 953c3be9). Until the Nebius key is stored on `llm-hub`, that last step just fails
  and the route behaves as before.
- **Checked end to end?** Not yet: it needs your Nebius key. The custom-provider address format comes from Cloudflare's
  Custom Providers page (base URL is the root domain; the gateway adds `/v1/chat/completions`). After the key is
  stored, `python3 tests/cloudflare_smoke.py llm-hub --each` calls `custom-nebius/openai/gpt-oss-120b` on its own.
  If that says 404, change `base_url` in `cloudflare.yaml` to `https://api.tokenfactory.nebius.com/v1`.

## Costs

Nebius aside (above), every free-tier deployment sets `input_cost_per_token: 0` and `output_cost_per_token: 0`, so the hub's spend shows
real money only. App keys start at a $0 budget: they can use every free model, and the hub refuses them any paid
model before the call is made (HTTP 422, checked in the smoke test). Only `hub-premium` costs money, and no app has
it yet. Nebius's deployments also set both costs to 0, so the self-hosted hub's $0 app budgets keep working: its
spend is paid from the promo credit and watched on Nebius's Billing page and the dashboard, not by the hub's budgets.

## Private data (`hub-private`)

LinkAgent sends resumes and recruiter messages, so its key may only call `hub-private`, which only reaches providers
whose own pages say they don't keep API inputs by default:

- Groq: "By default, Groq does not retain customer data for inference requests"; inputs may be logged for up to
  30 days only when troubleshooting or investigating abuse ([Your data](https://console.groq.com/docs/your-data)).
- Cerebras: does not retain API requests, responses or prompt content
  ([Does Cerebras retain my data?](https://cerebras-inference.help.usepylon.com/articles/1811589793-does-cerebras-retain-my-data)).
- Cloudflare Workers AI (added 2026-12-28): Cloudflare doesn't use what is sent to train models, and "does not retain
  inputs or outputs after they are no longer needed to process the request"
  ([Data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)). Every hub call already passes
  through Cloudflare, so this adds no new company.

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
