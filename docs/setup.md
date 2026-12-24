# One-time setup (Rishi)

The hub runs on **Cloudflare's AI Gateway**, on Cloudflare's free plan: no server, no database, no card, nothing that
sleeps. Everything sits under the academy's **sagebold99** accounts. Never paste a key or token into a chat, an issue
or a file in this repo: each one goes straight into Cloudflare's dashboard, a hidden prompt, or an app's own secrets.

The self-hosted LiteLLM hub (Google Cloud Run) is kept for later in [setup-cloud-run.md](setup-cloud-run.md).

## What you get

| Gateway | For | Routes (model names) |
|---|---|---|
| `llm-hub` | AI Academy, the notification router, Autodev | `hub-fast`, `hub-json`, `hub-long`, plus embeddings |
| `llm-hub-private` | LinkAgent (resumes, personal messages): no logs, no cache | `hub-private` (Groq, Cerebras only) |

Each route tries its providers in order and moves to the next when one fails or hits its free limit. See them with
`python3 scripts/cloudflare_gateway.py show`.

## 1. Move the repo to sagebold99 and make it private

1. Signed in to GitHub as `rushipanchal2`, open this repo's **Settings > General > Danger Zone > Transfer**, and
   transfer it to `sagebold99-gif`. The old address redirects; history and pull requests come along.
2. Signed in as `sagebold99-gif`, same page: **Change repository visibility > Make private**.

## 2. Make the Cloudflare account

Sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) with the sagebold99 email, on the Free plan.
You don't need to add a website or a card. Note the **Account ID**: it's on the account's home page (the
three-dot menu next to the account name, **Copy account ID**) and in the dashboard's address after `dash.cloudflare.com/`.

## 3. Get the provider keys

Free accounts, signed up with sagebold99. Keep each key in a password manager until step 5.

| Provider | Where |
|---|---|
| Groq | https://console.groq.com/keys |
| Cerebras | https://cloud.cerebras.ai |
| Google Gemini (AI Studio) | https://aistudio.google.com/apikey |
| Nebius Token Factory (on promo credit, not free) | https://tokenfactory.nebius.com (steps in "Nebius" below) |

Use your own keys only: Groq, Gemini and Cerebras terms don't allow pooling other people's free keys. Each app gets
its own Cloudflare token instead (step 6).

## 4. Make the gateways and routes (one script)

1. In Cloudflare: **My Profile > API Tokens > Create Token > Create Custom Token**. Name it `llm-hub setup`, give it
   the permission **Account · AI Gateway · Edit**, limited to your account, and create it. Copy it.
2. On your computer:

   ```bash
   git clone https://github.com/sagebold99-gif/LLM-hub.git && cd LLM-hub
   pip install pyyaml
   python3 scripts/cloudflare_gateway.py plan    # asks for the account id and the token (hidden); changes nothing
   python3 scripts/cloudflare_gateway.py apply   # makes the two gateways and their four routes
   ```

   Both gateways are made with **authentication on** (every call needs a Cloudflare token) and **your own keys
   only**, so Cloudflare never bills you through its own credits.
3. Delete the `llm-hub setup` token afterwards (**My Profile > API Tokens**); make a new one when routes change.

If Cloudflare refuses a step, the script stops and shows Cloudflare's message. Send me that message, never the token.

## 5. Add the provider keys to the gateways

In Cloudflare: **AI > AI Gateway**, open the gateway, then **Provider Keys > Add**. If Cloudflare asks to make a
Secrets Store first, accept its default.

- `llm-hub`: Groq, Cerebras, Google AI Studio.
- `llm-hub-private`: Groq and Cerebras only. Leave Google out: its free tier may use inputs to improve its models.
- Nebius goes on `llm-hub` only (see "Nebius" below).

### Nebius (added 2026-12-23)

Nebius is tried last on every shared route and is paid from a promo credit, then your card (docs/models.md, "Nebius").

1. Sign in at https://tokenfactory.nebius.com with the sagebold99 Google account. Nebius asks for a billing account
   with a bank card before you can finish; it charges the card only when the balance goes below zero.
2. Add the promo credit: click your **balance** in the menu, then **Top up > With promo code**, type the **Token
   Factory** code (not the AI Cloud one) and click **Top up**. **Transactions** shows the $25. Do it before the code's
   expiry date.
3. Optional, to protect the card: set a low billing threshold or notifications on the **Billing** page.
4. Make an API key: **API keys > Create API key**, name it `llm-hub`, **Create**. Nebius shows it once, so copy it
   straight into your password manager; don't send it to anyone.
5. Done 2026-12-23: the custom provider **Nebius Token Factory** is on the account and is the last step of
   `hub-fast`, `hub-json` and `hub-long` on `llm-hub` (`scripts/cloudflare_gateway.py apply` does the same).
6. In Cloudflare: **AI > AI Gateway > llm-hub > Provider Keys > Add**, pick **Nebius Token Factory**, alias `default`,
   paste the key and save. Optionally give the key a rate limit (for example 30 a minute) so a runaway app can't burn
   the credit.
7. Check it: `python3 tests/cloudflare_smoke.py llm-hub --each` should show `ok custom-nebius/openai/gpt-oss-120b`.

## 6. Make one token per app

Open each gateway's **Settings** and use **Create token for this gateway**, once per app, named after the app:

| Gateway | Tokens |
|---|---|
| `llm-hub` | `academy-content`, `academy-web`, `notification-router`, `autodev` |
| `llm-hub-private` | `linkagent` |

Put each token straight into its app's own secrets, with the hub's address and gateway:

```
HUB_URL=https://gateway.ai.cloudflare.com/v1/<account id>/llm-hub/compat   # llm-hub-private for LinkAgent
HUB_GATEWAY=llm-hub            # or llm-hub-private for LinkAgent
HUB_KEY=<that app's token>
```

To shut an app out, delete its token in the same place.

## 7. Check it

```bash
CLOUDFLARE_ACCOUNT_ID=<account id> python3 tests/cloudflare_smoke.py llm-hub
CLOUDFLARE_ACCOUNT_ID=<account id> python3 tests/cloudflare_smoke.py llm-hub-private
```

Each asks for one app token of that gateway (hidden), calls every route once and, on `llm-hub`, makes one embedding.
If a route fails, the gateway's **Logs** page shows which provider refused and why.

## 8. Move the apps

AI Academy first, then the others: [apps.md](apps.md).

## 9. The dashboard (optional)

A web page for the hub with Google sign-in, free limits left and the people who may use it:
[dashboard.md](dashboard.md).

## What the free plan means

- **Always on:** Cloudflare runs the gateway; there is nothing to wake up and nothing to keep running.
- **Limits are the providers':** Groq, Cerebras and Gemini free limits still apply. The gateway lets 120 calls a
  minute through on `llm-hub` and 30 on `llm-hub-private`, and moves to the next provider when one says no.
- **Logs:** `llm-hub` keeps a log of each call (model, tokens, speed, errors) for the dashboard's analytics; the
  shared clients ask Cloudflare not to keep prompt or answer text. `llm-hub-private` keeps no log at all.
- **Not checked yet:** Cloudflare's pages say AI Gateway is on every plan but don't say outright that dynamic
  routes and stored provider keys (marked beta) are included on Free. If the dashboard asks for a paid plan at step 4
  or 5, stop there and tell me.
- **Different from the self-hosted hub:** any token on a gateway can call any route on it (all the apps are yours),
  there are no per-app budgets, each route tries its providers in a fixed order instead of spreading calls across providers, and paid
  Claude (`hub-premium`) isn't set up. The weekly usage report is replaced by the gateway's **Analytics** page.
