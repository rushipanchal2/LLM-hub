#!/usr/bin/env python3
"""Checks both shared clients (clients/python, clients/typescript) against a running mock hub.
  HUB_URL=http://127.0.0.1:4000 LITELLM_MASTER_KEY=sk-... python3 tests/client_test.py
Makes one throwaway key, deletes it at the end. Needs node 22+ for the TypeScript half."""
from __future__ import annotations

import os
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "clients" / "python"))
sys.path.insert(0, str(ROOT / "tests"))
from hub_client import HubClient, HubError, extract_json  # noqa: E402
from smoke_test import Hub, wait_ready  # noqa: E402

failures = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global failures
    print(f"{'ok  ' if ok else 'FAIL'} py: {label}{(': ' + detail) if detail and not ok else ''}")
    failures += 0 if ok else 1


def main() -> int:
    url = os.environ.get("HUB_URL", "http://127.0.0.1:4000")
    admin = Hub(url, os.environ["LITELLM_MASTER_KEY"])
    wait_ready(admin)
    key = admin.new_key("client-test", ["hub-fast", "hub-json", "hub-embed"], {"max_budget": 0}, "1d")
    try:
        hub = HubClient(url, key, app_tags=["client-test"], retries=0)
        check(extract_json('Here you go: {"a": 1} hope that helps') == {"a": 1}, "extract_json finds JSON inside prose")
        text = hub.text("hub-fast", [{"role": "user", "content": "hi"}], tags=["py-text"])
        check("hub-fast" in text, "text() gets an answer from hub-fast", text)
        ask = [{"role": "user", "content": "py cache check"}]
        first, cached = (hub.text("hub-fast", ask, cache=True) for _ in range(2))
        plain = hub.text("hub-fast", ask)
        check(first == cached and plain != first, "cache=True repeats come from the cache, plain calls don't",
              f"{first} {cached} {plain}")
        calls = []

        def validate(value):
            calls.append(value)
            if len(calls) == 1:
                raise ValueError("first answer rejected on purpose")
            return value

        data = hub.chat_json("hub-json", system="Reply with JSON", user="go", validate=validate, tags=["py-json"])
        check(data.get("ok") is True and len(calls) == 2, "chat_json retries once after a failed check", str(calls))
        vectors = hub.embed(["one"])  # the mock answers one vector whatever the input
        check(len(vectors) == 1 and len(vectors[0]) > 0, "embed() returns a vector")
        try:
            hub.text("hub-premium", [{"role": "user", "content": "hi"}])
            check(False, "a model outside the key is refused")
        except HubError as e:
            check(not e.retryable, "a model outside the key is refused, not retried", str(e))

        ts = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", str(ROOT / "tests" / "client_check.ts")],
                            env={**os.environ, "HUB_KEY": key, "HUB_URL": url}, capture_output=True, text=True)
        print(ts.stdout.rstrip())
        check(ts.returncode == 0, "TypeScript client checks", ts.stderr[-500:])
    finally:
        admin.delete_keys([key])
    print(f"\n{'PASSED' if failures == 0 else f'{failures} FAILED'}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
