# Moving each app onto the hub

Every app keeps its prompts and its own parsing; only the endpoint, key and model name change. Each app gets
`HUB_URL` (the hub's address) and `HUB_KEY` (its own key, from `scripts/keys.py apply`, docs/setup.md step 6) in its
own secrets.

The steps below were written for the hub on Cloud Run, which also needed Google sign-in. On Render, skip every
Google part: no `hubc-<app>` identity, no `caller-key.sh`, no `X-Serverless-Authorization` header, no
`CONTENT_LLM_HUB_SA`. The rest stands.

## AI Academy (`sagebold99-gif/Ai-academy`)

Done in the academy PR (per-job tags, and Google sign-in from its workflows with no key file). After it merges, set
the academy's GitHub variables and secret as its `docs/llm-hub.md` says (`CONTENT_LLM_MODE=api`, base URL = hub +
`/v1`, model `hub-json`, timeout `180000`, `CONTENT_LLM_HUB_SA=hubc-academy-content@…`, key `academy-content`).
Ollama stays as the switch-back.

## LinkAgent-HITL (private data)

Key `linkagent`, model `hub-private` only (Groq and Cerebras, no fallback). In `src/llm/switcher.py`, add the hub as
the first provider and keep the current ones behind it while you compare:

```python
# config: providers.hub = {"kind": "openai_compat", "base_url": HUB_URL + "/v1", "model": "hub-private",
#                          "api_key_env": "HUB_KEY"}; provider_order = ["hub", "gemini_cli", ...]
```

or call `clients/python/hub_client.py` directly:

```python
hub = HubClient(os.environ["HUB_URL"], os.environ["HUB_KEY"], app_tags=["linkagent"],
                id_token=google_id_token(os.environ["HUB_URL"]))   # pip install google-auth; key file from caller-key.sh
text = hub.text("hub-private", [{"role": "system", "content": system}, {"role": "user", "content": user}],
                tags=["reply-draft"])
```

Remove Gemini REST and OpenRouter from LinkAgent's list once the hub has run for a week, since they may keep inputs.
The Gemini CLI fallback can stay as a last resort if you accept that.

## Message Notification Router

Key `notification-router`, models `hub-fast` and `hub-json`. Its `GroqClient` already speaks the OpenAI tool-call
format: point its base URL at the hub + `/v1`, its key at `HUB_KEY`, and the model at `hub-fast`. Its response cache
keeps working (cache keys are per prompt). For the Anthropic decision path, give the key `hub-premium` and a budget
in `apps.yaml` first (docs/operations.md, "Turn on the paid model").

## Autodev

Key `autodev`, models `hub-fast`, `hub-json`, `hub-long`. It uses the Anthropic SDK, which the hub answers at
`/v1/messages`, so only two settings change:

```python
client = anthropic.Anthropic(base_url=HUB_URL, api_key=HUB_KEY,    # SDK adds /v1/messages itself
                             default_headers={"X-Serverless-Authorization": f"Bearer {google_id_token}"})
client.messages.create(model="hub-long", max_tokens=4000, messages=[...])
```

Free models write the drafts; give the key `hub-premium` with a budget only for the steps that need Claude.

## Sarkari exam tracker

No model today. If it starts summarising notices, add an `apps.yaml` entry with `hub-fast` and call
`clients/python/hub_client.py`.

## A new app

1. Add it to `apps.yaml`, merge, then `keys.py apply` (docs/operations.md, "Give a new app a key").
2. Copy `clients/python/hub_client.py` or `clients/typescript/hub.ts` into it (one file, no dependencies), or use
   any OpenAI SDK with `base_url = HUB_URL + "/v1"`.
3. Tag each call with its job (`tags=[...]`) so the weekly usage report shows it.
