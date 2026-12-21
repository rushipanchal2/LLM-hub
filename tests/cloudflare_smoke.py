#!/usr/bin/env python3
"""Live check of the hub on Cloudflare: one tiny call to each route of a gateway, plus embeddings on llm-hub.

  CLOUDFLARE_ACCOUNT_ID=... python3 tests/cloudflare_smoke.py llm-hub            # asks for an app token (hidden)
  CLOUDFLARE_ACCOUNT_ID=... python3 tests/cloudflare_smoke.py llm-hub-private

Uses an app token made for that gateway (docs/setup.md, step 5). Never prints it. A route whose providers all fail
says so; the gateway's Logs page in Cloudflare shows which provider refused and why."""
from __future__ import annotations

import getpass
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "clients" / "python"))
sys.path.insert(0, str(ROOT / "scripts"))
from hub_client import HubClient, HubError  # noqa: E402
import cloudflare_gateway as cg  # noqa: E402


def main() -> int:
    gateway = sys.argv[1] if len(sys.argv) > 1 else "llm-hub"
    routes = cg.load("cloudflare.yaml")["gateways"][gateway]["routes"]
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID") or input("Cloudflare account id: ").strip()
    token = os.environ.get("HUB_KEY") or getpass.getpass(f"App token for {gateway} (hidden): ").strip()
    hub = HubClient(f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1", token, gateway=gateway,
                    app_tags=["smoke-test"], retries=0, timeout=90)
    failures = 0
    for route in routes:
        try:
            if route == "hub-json":
                data = hub.chat_json(route, system="Reply with JSON only.", user='Reply with {"ok": true}')
                ok = isinstance(data, dict)
            else:
                ok = bool(hub.text(route, [{"role": "user", "content": "Say hi in one word."}], max_tokens=20))
            print(f"{'ok  ' if ok else 'FAIL'} dynamic/{route}")
            failures += not ok
        except (HubError, ValueError) as e:
            print(f"FAIL dynamic/{route}: {str(e)[:200]}")
            failures += 1
    if gateway == "llm-hub":
        try:
            vectors = hub.embed(["hello", "world"])
            print(f"ok   embeddings ({len(vectors)} x {len(vectors[0])})")
        except (HubError, KeyError) as e:
            print(f"FAIL embeddings: {str(e)[:200]}")
            failures += 1
    print("PASSED" if not failures else f"{failures} FAILED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
