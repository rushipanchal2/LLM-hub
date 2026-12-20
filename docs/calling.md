# Calling the hub from an app

The hub speaks the OpenAI API. Use any OpenAI client with the hub's address plus `/v1` and the app's own key.
Ask for a model name from [models.md](models.md), never a provider model. Add a tag per job so usage shows by feature.

## The shared clients (easiest)

One file each, no dependencies: copy [`clients/python/hub_client.py`](../clients/python/hub_client.py) or
[`clients/typescript/hub.ts`](../clients/typescript/hub.ts) into the app. Both have `text`, `chat`, `chatJson` /
`chat_json` (asks for one JSON object, parses it, runs your check, retries once with a correction note) and `embed`,
retry once on 429 or 5xx, and add your app's tags to every call.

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

hub = OpenAI(base_url=f"{HUB_URL}/v1", api_key=HUB_KEY)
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
| 401 | key missing, wrong, expired or revoked | stop; check the key |
| 403 `key_model_access_denied` | model not allowed for this key | stop; add the model to the app in `apps.yaml` if it should have it |
| 429 | this key's rpm/tpm, or every provider is resting | wait and retry later (the hub already tried the others) |
| 422 `budget_exceeded` | the key spent its `max_budget`, or a $0 key asked for a paid model | stop; only happens on paid models |
| 5xx / timeout | every provider and fallback failed | retry later; keep the app's own fallback (e.g. Ollama in CI) |

The first call after the hub has been idle can take tens of seconds while Cloud Run starts it. Use a client timeout
of at least 120 seconds for batch jobs.
