# Calling the hub from an app

The hub speaks the OpenAI API. Use any OpenAI client with the hub's address plus `/v1` and the app's own key.
Ask for a model name from [models.md](models.md), never a provider model. Add a tag per job so usage shows by feature.

Every call carries the app's hub key, `Authorization: Bearer <hub key>`. The hub checks which models, budget and
rate that key has. Put the key in the app's own secrets as `HUB_KEY` and the hub's address as `HUB_URL`.

The hub sleeps after 15 quiet minutes on Render's free plan, so the first call after a pause can take about a
minute. Give calls a timeout of at least 150 seconds (the shared clients do) and one retry.

Later, if the hub moves to Cloud Run, every call also needs a Google ID token in `X-Serverless-Authorization`
(setup-cloud-run.md). The shared clients already take one (`id_token` / `idToken`); leave it out on Render.

## The shared clients (easiest)

One file each, no dependencies: copy [`clients/python/hub_client.py`](../clients/python/hub_client.py) or
[`clients/typescript/hub.ts`](../clients/typescript/hub.ts) into the app. Both have `text`, `chat`, `chatJson` /
`chat_json` (asks for one JSON object, parses it, runs your check, retries once with a correction note) and `embed`,
retry once on 429 or 5xx, and add your app's tags to every call. (`id_token` / `idToken` is only for a hub on Cloud
Run.)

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
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \
  -d '{"model": "hub-json", "response_format": {"type": "json_object"},
       "messages": [{"role": "user", "content": "Reply with {\"ok\": true}"}],
       "metadata": {"tags": ["news-summary"]}}'
```

## Python (openai package)

```python
from openai import OpenAI

hub = OpenAI(base_url=f"{HUB_URL}/v1", api_key=HUB_KEY, timeout=150)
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
