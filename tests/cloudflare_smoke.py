#!/usr/bin/env python3
"""Live check of the hub on Cloudflare, with one app token of the gateway (docs/setup.md, step 6).

  CLOUDFLARE_ACCOUNT_ID=... python3 tests/cloudflare_smoke.py llm-hub            # each route once, plus embeddings
  CLOUDFLARE_ACCOUNT_ID=... python3 tests/cloudflare_smoke.py llm-hub --each     # also every provider on its own

Asks for the token with a hidden prompt (or reads HUB_KEY) and never prints it. Calls go to the gateway's own
address (gateway.ai.cloudflare.com/.../compat), the one apps use; --rest also tries Cloudflare's REST API. --each calls every provider/model of the routes
directly, which shows which provider fails and why; the route itself hides that and only reports the last one."""
from __future__ import annotations

import getpass
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "clients" / "python"))
sys.path.insert(0, str(ROOT / "scripts"))
from hub_client import USER_AGENT, HubClient, HubError  # noqa: E402
import cloudflare_gateway as cg  # noqa: E402

# Enough room for reasoning models (gpt-oss, Gemini Flash), which spend tokens thinking before they answer.
MAX_TOKENS = 400


def raw_call(url: str, headers: dict, body: dict) -> tuple[int, str, str]:
    """(status, model that answered, text or error) for one chat call; never raises."""
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST")
    for k, v in {"content-type": "application/json", "user-agent": USER_AGENT, **headers}.items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            data = json.loads(res.read())
            msg = (data.get("choices") or [{}])[0].get("message") or {}
            return res.status, str(data.get("model", "")), (msg.get("content") or "(no text)").strip()[:60]
    except urllib.error.HTTPError as e:
        return e.code, "", e.read().decode(errors="replace").replace("\n", " ")[:220]
    except (urllib.error.URLError, TimeoutError) as e:
        return 0, "", str(e)[:220]


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    each = "--each" in sys.argv
    gateway = args[0] if args else "llm-hub"
    routes = cg.load("cloudflare.yaml")["gateways"][gateway]["routes"]
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID") or input("Cloudflare account id: ").strip()
    token = os.environ.get("HUB_KEY") or getpass.getpass(f"App token for {gateway} (hidden): ").strip()

    rest = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1"
    compat = f"https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/compat"
    addresses = {"compat": (f"{compat}/chat/completions", {"cf-aig-authorization": f"Bearer {token}"})}
    if "--rest" in sys.argv:   # Cloudflare's REST API too; on Dec 22 it refused Groq and Gemini by name
        addresses["rest"] = (f"{rest}/chat/completions", {"authorization": f"Bearer {token}", "cf-aig-gateway-id": gateway})
    common = {"cf-aig-collect-log-payload": "false", "cf-aig-skip-cache": "true",
              "cf-aig-metadata": json.dumps({"tags": "smoke-test"})}
    failures = 0

    print(f"Routes on {gateway}:")
    for route in routes:
        for name, (url, auth) in addresses.items():
            body = {"model": f"dynamic/{route}", "max_tokens": MAX_TOKENS,
                    "messages": [{"role": "user", "content": "Say hi in three words."}]}
            status, model, text = raw_call(url, {**auth, **common}, body)
            ok = status == 200 and text != "(no text)"
            failures += not ok and name == "compat"
            print(f"  {'ok  ' if ok else 'FAIL'} {name:6} dynamic/{route}: HTTP {status} {model} {text}")

    if each:
        config, cf = cg.load("config/config.yaml"), cg.load("cloudflare.yaml")
        seen = []
        for route in routes:
            for pm in cg.route_chain(config, cf, route):
                if pm not in seen:
                    seen.append(pm)
        print("\nEach provider on its own:")
        for provider, model in seen:
            for name, (url, auth) in addresses.items():
                body = {"model": f"{provider}/{model}", "max_tokens": MAX_TOKENS,
                        "messages": [{"role": "user", "content": "Say hi in three words."}]}
                status, answered, text = raw_call(url, {**auth, **common}, body)
                ok = status == 200 and text != "(no text)"
                print(f"  {'ok  ' if ok else 'FAIL'} {name:6} {provider}/{model}: HTTP {status} {answered} {text}")

    if gateway == "llm-hub":
        hub = HubClient(compat, token, gateway=gateway, app_tags=["smoke-test"], retries=0, timeout=90)
        try:
            vectors = hub.embed(["hello", "world"], cache=False)
            print(f"\n  ok   embeddings ({len(vectors)} x {len(vectors[0])})")
        except (HubError, KeyError, IndexError) as e:
            print(f"\n  FAIL embeddings: {str(e)[:220]}")
            failures += 1

    print("\nPASSED" if not failures else f"\n{failures} FAILED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
