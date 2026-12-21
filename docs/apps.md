# Moving each app onto the hub

**On Cloudflare (now):** each app gets `HUB_URL`, `HUB_GATEWAY` and its own `HUB_KEY` token (docs/setup.md, step 6)
and calls the same model names through the shared clients with `gateway=` set (docs/calling.md). LinkAgent uses
`llm-hub-private`; the others use `llm-hub`. Skip every Google sign-in step below (`hubc-<app>`, `caller-key.sh`,
`X-Serverless-Authorization`, `CONTENT_LLM_HUB_SA`): those are for the self-hosted hub on Cloud Run. An app that uses
an OpenAI SDK directly sets the base URL to `HUB_URL`, the key to `HUB_KEY`, a default header
`cf-aig-gateway-id: <gateway>`, and the model to `dynamic/hub-json` (for example). Autodev's Anthropic SDK path
(`/v1/messages`) doesn't reach the routes; give it the OpenAI-format client instead.

The rest of this page was written for the self-hosted hub.

Every app keeps its prompts and its own parsing; only the endpoint, key and model name change, plus Google sign-in,
because the hub is private. Each app's key is in Secret Manager as `llm-hub-key-<app>` once `scripts/keys.py apply`
has run (docs/setup.md, step 6), and each app has a Google identity `hubc-<app>` that the hub lets in.

| App | Signs in to Google with |
|---|---|
| AI Academy | GitHub Actions, no key file (`github_repo_id` in apps.yaml) |
| LinkAgent (Oracle VM), the router, Autodev | a key file: `bash scripts/gcp/caller-key.sh <app>` in Cloud Shell, copied to the app's machine, `GOOGLE_APPLICATION_CREDENTIALS` set to its path. When you run Autodev yourself, `gcloud auth print-identity-token` as you works too |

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

1. Add it to `apps.yaml` (with `github_repo_id` if it runs in GitHub Actions), merge, re-run
   `scripts/gcp/setup.sh` (makes its Google identity) and the deploy (lets it in), then `keys.py apply`.
2. Copy `clients/python/hub_client.py` or `clients/typescript/hub.ts` into it (one file, no dependencies), or use
   any OpenAI SDK with `base_url = HUB_URL + "/v1"`.
3. Tag each call with its job (`tags=[...]`) so the weekly usage report shows it.
