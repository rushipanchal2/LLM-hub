# More capacity and better visibility: plan (2026-12-22)

Status (2026-12-22): Rishi said "Build both". **Built:** Workers AI as the third step of `hub-fast` and `hub-json`, the
corrected Groq limit row, and the provider health section with warnings on the dashboard's Overview. Nothing was
signed up for and no key was added. Still Rishi's: `CF_ANALYTICS_TOKEN`. Everything stays on free plans, private and
non-commercial, as the rest of the hub.

Kaggle stays out even for personal projects: the acceptable use policy's ban on "server farming" and "activity
unrelated to ML data science" applies whoever the calls are for. A notebook Rishi runs by hand to test models is fine.

**Update 2026-12-28:** the hub now routes by free room itself, Workers AI is on `hub-private` too, and Gemini answers.
Free room for chat is now roughly 300 calls a day on Groq, 500 on Gemini Flash-Lite and 700 on Workers AI. Why calls
failed on 2026-12-27 and how routing works now: [models.md](models.md#routing-on-the-live-hub-since-2026-12-28).
Cerebras answers from a $5 trial credit that ends 30 days after it was granted (keys added 2026-12-21).

## Short answer

1. **Kaggle GPUs can't power the hub.** Kaggle's own terms rule out an always-on model server that apps and students
   call. Kaggle is still useful for testing which open model the hub should use (details below).
2. **The cheapest real capacity is Workers AI**, on the same Cloudflare account the gateways already use: no new
   account, no new key, about 10,000 "neurons" a day free, and it can sit in the existing routes as one more provider.
3. **The biggest visibility gap is one token.** The dashboard already counts every call, failure and speed in D1, but
   "limit left today" stays empty until `CF_ANALYTICS_TOKEN` is set. After that, the gaps are per-provider errors,
   fallbacks and warnings before a limit runs out.

## Kaggle: what the terms and limits say

Read on kaggle.com on 2026-12-22 (Terms of Use and Acceptable Use Policy, both dated June 22, 2025, and the Notebooks
docs):

| Point | What Kaggle says | What it means for the hub |
|---|---|---|
| Who it's for | Terms: "You will only use the Services for your own internal, personal, non-commercial use, and not on behalf of or for the benefit of any third party" | AI Academy students, other apps and the agent team are third parties. Serving them from Kaggle breaks this. |
| Resource abuse | AUP: not to "abuse resources offered as part of the Services", including "server farming" and "activity unrelated to ML data science" | A notebook kept alive as an API server is server farming. |
| Getting around limits | AUP: not to "disable, interfere with or circumvent any aspect of the Services" | Keep-alive tricks and restarting sessions to stay up count as getting around the session limits. |
| Sessions | 12 hours of run time per CPU or GPU session; an interactive session ends after 20 minutes idle | Even if it were allowed, the hub would go dark at least twice a day. |
| Hardware | One P100 (16 GB) or two T4s (16 GB each), 29 GB RAM; free GPU "availability is limited: in busy times, you might be placed in a queue" | Fits a quantized 7B–14B model at a few requests at a time. Smaller and slower than what Groq and Cerebras already give for free. |
| Weekly GPU hours | A weekly quota shown in each account's settings (guides put it at about 30 hours a week; not on the docs page) | About 4 hours a day on average, not 24. |
| More accounts | Terms: one Kaggle account per person | Can't add capacity by adding accounts. |

**Verdict:** don't put Kaggle behind the hub, even through a tunnel. It would break the terms (personal use only, no
server farming) and the account could be closed.

**What Kaggle is good for here** (personal ML work, which the terms allow):

- Testing candidate open models on the hub's own jobs (quiz JSON, summaries, tutor answers) before adding them to a
  route, and saving the scores as a notebook output.
- Fine-tuning a small model as a personal experiment. Serving it to apps would still need a legitimate host.

## More capacity: options compared

Figures from the providers' pages unless marked; "per call" assumes about 500 tokens in and 300 out.

| Option | Free amount | Extra calls a day (rough) | New account or key? | Fits `hub-private`? | Notes |
|---|---|---|---|---|---|
| **Workers AI** (Cloudflare) | 10,000 neurons a day, resets 00:00 UTC; on the Free plan calls fail past it, nothing is charged | ~800 on `@cf/meta/llama-3.1-8b-instruct-fp8-fast`, or ~270 on `@cf/openai/gpt-oss-120b` | No: same sagebold99 account and gateways | Check Cloudflare's Workers AI data terms first | Native AI Gateway provider, so it can go straight into `hub-fast` and `hub-json` as one more step. Neuron costs per million tokens: Llama 3.1 8B fp8-fast 4,119 in / 34,868 out; gpt-oss-120b 31,818 in / 68,182 out. |
| **Answer cache** (already built) | Free | Depends on repeats | No | Never (private routes skip it) | AI Academy can send `X-Hub-Cache-Ttl` on repeat questions (instant tutor FAQs, course summaries) so they cost no provider call. |
| **Fix the Groq row** | Groq free tier for `openai/gpt-oss-120b` | Groq's own limit (see `limits.ts` note) | No | Yes (already in) | `config.yaml` uses `openai/gpt-oss-120b`, but the dashboard's built-in limit row still names `llama-3.3-70b-versatile`, which 404s. The row needs updating so "left today" matches. |
| **OpenRouter `:free` models** | 20 a minute, 50 a day (1,000 a day only after a $10 top-up, which is money) | ~50 | Yes: an OpenRouter account and key | No: free models can be logged by the upstream host | Already listed in `config.yaml` but not on the Cloudflare routes. AI Gateway's Custom Providers could add it. Small for the effort. |
| **Mistral Experiment tier** | About 1B tokens a month (third-party figure) | Large | Yes: Mistral account, phone check | No: the free tier requires opting in to training on inputs | Only for non-personal jobs. Read Mistral's terms before signing up. |
| **Hugging Face Inference Providers** | Free users get no monthly credits now ("None" on HF's pricing page) | 0 | — | — | Out. |
| **GitHub Models** | Retired on 2026-07-30 per GitHub's docs | 0 | — | — | Out. The README's "later" list still names it; this PR drops that. |
| **Nebius Token Factory** (added 2026-12-23) | No free tier; a $25 promo credit, then the card | ~55,000 calls for the $25 on `openai/gpt-oss-120b` ($0.15 in / $0.60 out per 1M) | Yes: Nebius account (sagebold99) and key | No: keeps inputs unless Zero Data Retention is on | Custom provider on the gateway, tried last on every shared route. Details: models.md, "Nebius". |
| **Shared pool of other people's keys** | — | — | — | — | Out: Rishi said "Leave it out" on 2026-12-22, and Groq, Cerebras and Google terms rule it out. |

### Recommended order

_2026-12-24: the shared routes now go Cerebras, Gemini Flash-Lite, Workers AI, Groq, so public content work no longer
uses up the 100 Groq calls a day that `hub-private` depends on._

1. **(Built 2026-12-22) Workers AI as a new step in `hub-fast` and `hub-json`**, after Groq and Cerebras and before Gemini,
   with `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (about 12.5 neurons a call; `@cf/google/gemma-4-26b-a4b-it` spent its
   whole answer on hidden reasoning in a test and returned nothing, so it was left out). No sign-up.
   Needs: a provider line in `cloudflare.yaml`, a step in each dynamic route (via `scripts/cloudflare_gateway.py
   apply`), and a limit row for Workers AI on the dashboard (10,000 neurons a day). Keep it out of `hub-private` until
   Cloudflare's data terms for Workers AI are read and written down here.
2. **(Built) Correct the Groq limit row** in `dashboard/src/limits.ts` to `openai/gpt-oss-120b` with Groq's current free
   figures.
3. **Ask AI Academy to use the cache** on repeat jobs (a one-line change there; the academy's own thread).
4. Only if the Activity page shows Workers AI running out too: Mistral (non-private jobs only), then OpenRouter.
5. **(Built and on the routes 2026-12-23) Nebius as the very last step** of `hub-fast`, `hub-json` and `hub-long`, on
   Rishi's promo credit. Answers once Rishi's Nebius key is stored (setup.md, "Nebius").

## Better visibility: what the dashboard should show

What it shows today: per-call Activity from D1 (calls, failures, p50/p95 speed, splits by model, provider that
answered, app, job, person, error), apps with daily limits, and a Limits page whose "used" numbers come from
Cloudflare analytics.

| Add | What it shows | What it needs |
|---|---|---|
| Limits page filled in | Used and left today per provider and model | `CF_ANALYTICS_TOKEN` (Account Analytics: Read) in the Worker's secrets. **Rishi's step, and the most useful single change.** |
| Provider health strip | Last hour per provider: calls, 429s, other errors, p95 speed, last success time | Already in `request_log` (`served_by`, `status`, `ms`, `error`); a new query and a strip on the home page |
| Fallback rate | Share of calls that the first-choice provider didn't answer, per route | Compare `served_by` with the route's first step; small code change |
| Workers AI neurons | Neurons used today of 10,000 | Cloudflare analytics for Workers AI (dataset to confirm when building) |
| Live limit headers | Remaining requests or tokens where a provider sends them (Groq's `x-ratelimit-*`, OpenRouter's `/api/v1/key`) | Record headers that come back through the gateway; today Groq's don't, so this is best-effort |
| Early warnings | Banner when a provider passes 80% of its daily limit or fails more than 20% of calls in 15 minutes | Computed on page load from the above; email or webhook alerts later (sending mail needs a sender set up) |
| Days left in trials | Cerebras trial credit and any other trial, with the date read | An admin-editable note on the Platforms page |
| Stale limits | A flag on any limit row last checked more than 30 days ago | The row's `source` date, already stored |
| Cost | Stays $0 on free tiers; shows tokens per app and job so a paid model's cost could be estimated later | Already counted; one more column |

### Recommended order

1. Rishi adds `CF_ANALYTICS_TOKEN` (steps in [dashboard.md](dashboard.md#3-make-two-cloudflare-tokens-and-add-the-secrets)).
2. (Built) Provider health section, backup ("fallback") counts and warning banners: no new secrets, no new D1 tables.
3. Workers AI neurons and live limit headers, together with the Workers AI step above.

## Steps waiting on Rishi

- Say which of the capacity and visibility steps to build first (recommended: Workers AI plus the health strip).
- Add `CF_ANALYTICS_TOKEN` to the dashboard Worker.
- Nebius: apply the Token Factory promo code, make a key, store it on `llm-hub` (setup.md, "Nebius").
- Before Mistral or OpenRouter: decide whether a new account is worth it; signing up and accepting their terms is
  Rishi's.

## Sources (read 2026-12-22)

- Kaggle Terms of Use and Acceptable Use Policy (kaggle.com/terms, kaggle.com/aup), Notebooks docs, Technical
  Specifications (kaggle.com/docs/notebooks).
- Workers AI pricing (developers.cloudflare.com/workers-ai/platform/pricing/).
- AI Gateway Custom Providers and Dynamic Routing (developers.cloudflare.com/ai-gateway/).
- OpenRouter limits (openrouter.ai/docs/api/reference/limits) and OpenRouter's free API comparison (2026).
- Hugging Face Inference Providers pricing (huggingface.co/docs/inference-providers/pricing).
- GitHub Models retirement note (docs.github.com/en/github-models).
