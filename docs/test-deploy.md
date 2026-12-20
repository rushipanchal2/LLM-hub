# Free test deploy (Hugging Face Space)

For prototype testing before Cloud Run: the same image and config on a free Hugging Face Space (Docker, free CPU,
no billing account). It sleeps after about two days without calls and wakes on the next one, which takes a minute.

Space: `HFBOLDAGE/llm-hub-test`, made private. Its files are `deploy/hf-space/Dockerfile`, `deploy/hf-space/README.md`
and `config/config.yaml` (uploaded as `config.yaml`).

## Start it (Space owner)

1. Space > Settings > Variables and secrets > New secret, one per line below. Each value goes straight into the
   form; never paste a key into chat, an issue or a commit.
   - `LITELLM_MASTER_KEY`: the admin key, a long random value starting `sk-` (for example from a password manager).
     The Space refuses to start without it.
   - `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`: the provider keys.
   - Optional, `DATABASE_URL`: a free Supabase session pooler URL. Without it only the admin key works; with it,
     `scripts/keys.py apply` makes one key per app or teammate.
2. Settings > Factory reboot. The log should end with LiteLLM listening on port 4000.
3. To let apps and teammates call it, set Settings > Visibility to **Protected**: the app answers at
   `https://hfboldage-llm-hub-test.hf.space`, the files stay private, and every call still needs a hub key.

## Call it

```bash
curl https://hfboldage-llm-hub-test.hf.space/v1/chat/completions \
  -H "Authorization: Bearer $HUB_KEY" -H "content-type: application/json" \
  -d '{"model": "hub-fast", "messages": [{"role": "user", "content": "Say hi"}]}'
```

## Keys for the team

Use one owner's provider keys and give each teammate their own hub key (needs `DATABASE_URL`; then
`HUB_URL=https://hfboldage-llm-hub-test.hf.space LITELLM_MASTER_KEY=... python3 scripts/keys.py apply` after adding
them to `apps.yaml`). Pooling several people's free-tier provider keys to raise the limits goes against the
providers' terms (checked 2026-12-20):

- Google APIs Terms, section 2(d): you "will not attempt to circumvent" the documented limits; section 4(b):
  credentials "are intended to be used by you".
- OpenRouter Terms, section 7: no creating "multiple accounts as a single user, for purposes of bypassing or
  circumventing use limits".
- Cerebras Terms: no sharing "authentication credentials with anyone else"; no circumventing features that
  "enforce limitations on use".
- Groq Services Agreement, section 3.2: you may make your account available only to your authorized users, and may
  not "resell or lease access".

If one owner's free limits run short, the terms-friendly ways up are a team or organization account at the
provider, or its paid tier.

## Differences from Cloud Run

Reachable on the internet (keys still required) instead of behind Google sign-in; one free CPU instance; the
answer cache is in memory and empties when the Space sleeps. Use Cloud Run (docs/setup.md) for anything beyond
testing.
