# Calling the hub from an app

The hub speaks the OpenAI API. Use any OpenAI client with the hub's address plus `/v1` and the app's own key.
Ask for a model name from [models.md](models.md), never a provider model. Add a tag per job so usage shows by feature.

## On Cloudflare (the hub today)

Each app has three settings in its own secrets (docs/setup.md, step 6):

```
HUB_URL=https://gateway.ai.cloudflare.com/v1/<account id>/llm-hub/compat   # llm-hub-private for LinkAgent
HUB_GATEWAY=llm-hub        # llm-hub-private for apps with personal data
HUB_KEY=<the app's Cloudflare token>
```

A call names the route as the model, `dynamic/hub-fast`, and carries the token in `cf-aig-authorization`:

```bash
curl "$HUB_URL/chat/completions" \
  -H "cf-aig-authorization: Bearer $HUB_KEY" \
  -H "cf-aig-collect-log-payload: false" -H "Content-Type: application/json" \
  -d '{"model": "dynamic/hub-json", "response_format": {"type": "json_object"},
       "messages": [{"role": "user", "content": "Reply with {\"ok\": true}"}]}'
```

The shared clients do all of this when you pass `gateway=` (Python) or `gateway:` (TypeScript): they turn `hub-fast`
into `dynamic/hub-fast`, send tags as `cf-aig-metadata`, ask Cloudflare not to keep prompt text, turn `cache=True` into
`cf-aig-cache-ttl: 3600` (and send `cf-aig-skip-cache` otherwise), and send embeddings to Gemini through the same
gateway. Embeddings aren't a route: the gateway's routes are chat only.

Give reasoning models room: the routes fall back to gpt-oss (Cerebras) and Gemini Flash, which spend tokens thinking
before they answer, so a `max_tokens` under a few hundred can come back with no text. Send a real `User-Agent`
(the shared clients send `llm-hub-client/1.0`): Cloudflare turns away some default ones with error 1010.

Use the gateway's own address (above), not Cloudflare's REST API (`api.cloudflare.com/.../ai/v1`): in the first live
test (Dec 22) the REST API refused Groq and Gemini by name ("invalid input"), so its routes only ever reached
Cerebras, while the gateway address reached all three. The shared clients still accept a REST address, with the
token in `Authorization` and `cf-aig-gateway-id`.

**Apps with a hub key** (`https://hub.shipaiacademy.com/v1`, `Authorization: Bearer hubk_...`) get the router: it skips
full providers and leaves out settings a provider refuses, so an app can send `seed` or `response_format` freely.
Answers carry `x-hub-served-by` (provider/model) and `x-hub-tried`. Errors from the router:

| HTTP | `error.type` | What the app should do |
|---|---|---|
| 429 | `providers_busy` | every provider is at a free limit: wait the seconds in `retry-after`, then try again |
| 429 | `daily_limit`, `app_daily_limit` | the hub's own cap on the person or the app: it resets at 00:00 UTC, or raise it on Users or Apps |
| 400 | `request_refused` | every provider refused this request: fix the request, retrying won't help |
| 502 | `all_providers_failed` | providers are down or too slow: try again in a minute |

Errors to expect when calling a gateway directly: 401 for a wrong or deleted token, 429 when the gateway's rate limit is reached, and
the last provider's error when every provider of a route failed (the gateway's **Logs** page shows each try).

## On the self-hosted hub (later)

The hub is private, so every call carries two credentials:

| Header | Holds | Checked by |
|---|---|---|
| `X-Serverless-Authorization: Bearer <Google ID token>` | proof the caller is signed in to Google as an allowed identity (you, or `hubc-<app>`); audience = the hub's address without `/v1` | Cloud Run, before the hub sees the call |
| `Authorization: Bearer <hub key>` | the app's hub key | the hub: which models, budget, rate |

Getting the Google ID token:
- **You, from Cloud Shell or a laptop with gcloud:** `gcloud auth print-identity-token`.
- **GitHub Actions** (apps with `github_repo_id` in apps.yaml): `google-github-actions/auth` with Workload Identity
  Federation and `service_account: hubc-<app>@…`. Its `id_token` output lasts 10 minutes; longer jobs should ask for an
  access token and mint ID tokens as they go (AI Academy's `googleIdTokens` in `services/content/src/llm.ts` does this).
- **Anywhere else** (e.g. the Oracle VM): a key file from `scripts/gcp/caller-key.sh <app>` and
  `GOOGLE_APPLICATION_CREDENTIALS` pointing at it; the Python client's `google_id_token(HUB_URL)` does the rest.

## The shared clients (easiest)

One file each, no dependencies: copy [`clients/python/hub_client.py`](../clients/python/hub_client.py) or
[`clients/typescript/hub.ts`](../clients/typescript/hub.ts) into the app. Both have `text`, `chat`, `chatJson` /
`chat_json` (asks for one JSON object, parses it, runs your check, retries once with a correction note) and `embed`,
retry once on 429 or 5xx, add your app's tags to every call, and send the Google ID token when you pass `id_token`
(Python, e.g. `id_token=google_id_token(HUB_URL)`) or `idToken` (TypeScript, a function returning a token).

## The answer cache

The hub keeps answers for an hour, but uses them only for calls that ask: send `"cache": {"use-cache": true}` in the
request body (the shared clients: `cache=True` / `{ cache: true }` on `chat` and `text`). A call that repeats an
earlier one exactly (same model name, messages and parameters) then gets the stored answer at once, with no
provider call and no use of a free quota. A hit carries the response header `x-litellm-cache-key`.

- Turn it on for calls that should give the same answer every time: summarising the same news story, tagging the
  same text, a page that several people open.
- Leave it off for a retry after a bad answer, a "write another" button, or anything meant to vary: a cached call
  would get the same answer back.
- Embeddings are cached by default in the shared clients (the same text always gives the same vector); pass
  `cache=False` / `{ cache: false }` to skip it.
- Keys of private-data apps (`cache: false` in `apps.yaml`, such as LinkAgent) never use the cache, even when a call
  asks for it.

## curl

```bash
curl "$HUB_URL/v1/chat/completions" \
  -H "X-Serverless-Authorization: Bearer $(gcloud auth print-identity-token)" \
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \
  -d '{"model": "hub-json", "response_format": {"type": "json_object"},
       "messages": [{"role": "user", "content": "Reply with {\"ok\": true}"}],
       "metadata": {"tags": ["news-summary"]}}'
```

## Python (openai package)

```python
from openai import OpenAI

hub = OpenAI(base_url=f"{HUB_URL}/v1", api_key=HUB_KEY,
             default_headers={"X-Serverless-Authorization": f"Bearer {google_id_token}"})  # refresh hourly
reply = hub.chat.completions.create(
    model="hub-fast",
    messages=[{"role": "user", "content": "Summarise this in one line: ..."}],
    extra_body={"metadata": {"tags": ["lead-score"]}},
)
print(reply.choices[0].message.content, reply.model)  # reply.model names the provider model that answered
```

## TypeScript (AI Academy's `chatJson`)

`services/content/src/llm.ts` already calls any OpenAI-compatible endpoint. Phase 2 points it at the hub with:

| Setting | Value |
|---|---|
| `CONTENT_LLM_MODE` | `api` |
| `CONTENT_LLM_BASE_URL` | the hub's address + `/v1` |
| `CONTENT_LLM_MODEL` | `hub-json` |
| `CONTENT_LLM_API_KEY` | the `academy-content` key (Secret Manager: `llm-hub-key-academy-content`) |

## Background jobs

For batch work that doesn't need the answer right away (news summaries, drafts, scripts), send up to 100 calls in one
`POST /v1/jobs` to the hub dashboard and collect the answers later; the hub works through rate limits for you.
Details and examples: [jobs.md](jobs.md).

## Errors to expect

| HTTP | Meaning | What the app should do |
|---|---|---|
| 401/403 from Cloud Run (HTML page, no JSON) | no Google ID token, a wrong audience, an expired token, or an identity that isn't let in | check the token's audience is the hub's address; re-run setup.sh and the deploy after adding an app |
| 401 | key missing, wrong, expired or revoked | stop; check the key |
| 403 `key_model_access_denied` | model not allowed for this key | stop; add the model to the app in `apps.yaml` if it should have it |
| 429 | this key's rpm/tpm, or every provider is resting | wait and retry later (the hub already tried the others) |
| 422 `budget_exceeded` | the key spent its `max_budget`, or a $0 key asked for a paid model | stop; only happens on paid models |
| 5xx / timeout | every provider and fallback failed | retry later; keep the app's own fallback (e.g. Ollama in CI) |

The first call after the hub has been idle can take tens of seconds while Cloud Run starts it. Use a client timeout
of at least 120 seconds for batch jobs.
