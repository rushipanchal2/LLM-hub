#!/usr/bin/env python3
"""Smoke test for a running hub. Standard library only, plus PyYAML to read apps.yaml.

  HUB_URL=http://127.0.0.1:4000 LITELLM_MASTER_KEY=sk-... python3 tests/smoke_test.py --mode mock
  HUB_URL=https://llm-hub-....onrender.com python3 tests/smoke_test.py --mode live   # asks for the admin key

mock: against the CI copy made by tests/make_test_config.py. Makes a throwaway key per app in apps.yaml and checks
      each app reaches exactly its models, hub-json answers JSON, a key can't call a model it isn't given, and a
      call to the broken hub-long group fails over to hub-fast. Deletes the keys at the end.
live: against the deployed hub. One throwaway key with the free model names; one tiny call to each. A provider
      without a key fails its call; the test says which. Deletes the key at the end.
Never prints a key."""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
CHAT_MODELS = ["hub-fast", "hub-json", "hub-long", "hub-private"]
FREE_MODELS = CHAT_MODELS + ["hub-embed"]


def google_headers() -> dict[str, str]:
    """Only for a hub on Cloud Run (later): Cloud Run checks a Google ID token in X-Serverless-Authorization, so the
    hub key can stay in Authorization. HUB_ID_TOKEN is that token. A hub on Render needs none."""
    token = os.environ.get("HUB_ID_TOKEN")
    return {"x-serverless-authorization": f"Bearer {token}"} if token else {}


class Hub:
    def __init__(self, url: str, master_key: str):
        self.url = url.rstrip("/")
        self.master_key = master_key

    def call(self, method: str, path: str, key: str | None, body: dict | None = None, timeout: float = 150):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=google_headers())
        req.add_header("content-type", "application/json")
        if key:
            req.add_header("authorization", f"Bearer {key}")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read()
                return res.status, json.loads(raw) if raw[:1] in (b"{", b"[") else raw.decode()
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except ValueError:
                return e.code, raw.decode(errors="replace")
        except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
            return 0, f"no answer: {e}"

    def chat_with_headers(self, key: str, model: str, prompt: str, use_cache: bool = False):
        """One chat call that also returns the response headers (x-litellm-cache-key marks a cache hit)."""
        body = {"model": model, "messages": [{"role": "user", "content": prompt}], "max_tokens": 40}
        if use_cache:
            body["cache"] = {"use-cache": True}
        req = urllib.request.Request(self.url + "/v1/chat/completions", data=json.dumps(body).encode(), method="POST",
                                     headers=google_headers())
        req.add_header("content-type", "application/json")
        req.add_header("authorization", f"Bearer {key}")
        try:
            with urllib.request.urlopen(req, timeout=150) as res:
                return res.status, {k.lower(): v for k, v in res.headers.items()}, json.loads(res.read())
        except urllib.error.HTTPError as e:
            return e.code, {}, e.read().decode(errors="replace")[:300]

    def new_key(self, alias: str, models: list[str], spec: dict, budget_duration: str) -> str:
        status, body = self.call("POST", "/key/generate", self.master_key, {
            "key_alias": alias,
            "models": models,
            "max_budget": spec.get("max_budget", 1),
            "budget_duration": budget_duration,
            "rpm_limit": spec.get("rpm", 30),
            "tpm_limit": spec.get("tpm", 100000),
            "duration": "1h",
            "metadata": {"tags": spec.get("tags", []), "purpose": "smoke test",
                         **({"cache": {"no-cache": True, "no-store": True}} if spec.get("cache", True) is False else {})},
        })
        if status != 200:
            raise SystemExit(f"FAIL: could not create key {alias}: HTTP {status} {str(body)[:300]}")
        return body["key"]

    def delete_keys(self, keys: list[str]) -> None:
        if keys:
            self.call("POST", "/key/delete", self.master_key, {"keys": keys})

    def chat(self, key: str, model: str, json_mode: bool = False):
        body = {"model": model, "max_tokens": 40, "temperature": 0,
                "messages": [{"role": "user", "content": 'Reply with the JSON {"ok": true}' if json_mode else "Say hi in two words."}],
                "metadata": {"tags": ["smoke-test"]}}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        return self.call("POST", "/v1/chat/completions", key, body)

    def stream_text(self, key: str, model: str) -> tuple[int, str]:
        """Streams a chat answer (server-sent events) and joins the pieces."""
        body = json.dumps({"model": model, "stream": True, "max_tokens": 40,
                           "messages": [{"role": "user", "content": "Say hi in two words."}]}).encode()
        req = urllib.request.Request(self.url + "/v1/chat/completions", data=body, method="POST", headers=google_headers())
        req.add_header("content-type", "application/json")
        req.add_header("authorization", f"Bearer {key}")
        pieces = []
        try:
            with urllib.request.urlopen(req, timeout=150) as res:
                for raw in res:
                    line = raw.decode().strip()
                    if not line.startswith("data:") or line == "data: [DONE]":
                        continue
                    delta = json.loads(line[5:]).get("choices", [{}])[0].get("delta", {})
                    pieces.append(delta.get("content") or "")
                return res.status, "".join(pieces)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")[:300]

    def messages(self, key: str, model: str):
        """Anthropic Messages format (what the Anthropic SDK sends), for apps like Autodev."""
        req_body = {"model": model, "max_tokens": 40, "messages": [{"role": "user", "content": "Say hi."}]}
        data = json.dumps(req_body).encode()
        req = urllib.request.Request(self.url + "/v1/messages", data=data, method="POST", headers=google_headers())
        req.add_header("content-type", "application/json")
        req.add_header("x-api-key", key)
        req.add_header("anthropic-version", "2023-06-01")
        try:
            with urllib.request.urlopen(req, timeout=150) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")[:300]

    def embed(self, key: str, model: str):
        return self.call("POST", "/v1/embeddings", key, {"model": model, "input": ["lesson search smoke test"]})


class Results:
    def __init__(self):
        self.failures = 0

    def check(self, ok: bool, label: str, detail: str = "") -> bool:
        print(f"{'ok  ' if ok else 'FAIL'} {label}{(': ' + detail) if detail and not ok else ''}")
        self.failures += 0 if ok else 1
        return ok


def content(body) -> str:
    try:
        return body["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        return ""


def wait_ready(hub: Hub, seconds: int = 420) -> None:
    """Readiness can say the database is connected before the schema migrations finish, so also wait until the
    key table answers."""
    deadline = time.time() + seconds
    last = ""
    while time.time() < deadline:
        status, body = hub.call("GET", "/health/readiness", None, timeout=10)
        if status == 200 and isinstance(body, dict) and body.get("db") == "connected":
            status, body = hub.call("GET", "/key/list?size=1", hub.master_key, timeout=30)
            if status == 200:
                return
        last = f"HTTP {status} {str(body)[:200]}"
        time.sleep(3)
    raise SystemExit(f"FAIL: hub not ready in time (last: {last})")


def mock_mode(hub: Hub, r: Results) -> None:
    apps = yaml.safe_load((ROOT / "apps.yaml").read_text())
    duration = apps.get("budget_duration", "30d")
    keys: dict[str, str] = {}
    try:
        status, _ = hub.chat("sk-not-a-key", "hub-fast")
        r.check(status in (401, 403), "a call without a valid key is refused", f"HTTP {status}")

        for app, spec in apps["apps"].items():
            keys[app] = hub.new_key(f"smoke-{app}-{int(time.time())}", spec["models"], spec, duration)
        r.check(True, f"created {len(keys)} throwaway app keys from apps.yaml")

        for app, spec in apps["apps"].items():
            allowed = set(spec["models"])
            for model in FREE_MODELS + ["hub-premium"]:
                if model == "hub-embed":
                    status, body = hub.embed(keys[app], model)
                    ok_body = status == 200 and body.get("data")
                else:
                    status, body = hub.chat(keys[app], model, json_mode=(model == "hub-json"))
                    ok_body = status == 200 and content(body)
                if model in allowed:
                    r.check(bool(ok_body), f"{app} reaches {model}", f"HTTP {status} {str(body)[:200]}")
                    if model == "hub-json" and ok_body:
                        try:
                            parsed = json.loads(content(body))
                            r.check(isinstance(parsed, dict), f"{app} gets a JSON object from hub-json")
                        except ValueError:
                            r.check(False, f"{app} gets a JSON object from hub-json", content(body)[:200])
                    if model == "hub-long" and ok_body:
                        r.check("hub-fast" in content(body), f"{app}: broken hub-long fails over to hub-fast",
                                content(body)[:200])
                else:
                    r.check(status in (400, 401, 403, 422), f"{app} can't call {model}", f"HTTP {status}")

        status, text = hub.stream_text(keys["academy-web"], "hub-json")
        r.check(status == 200 and "hub-json" in text, "streaming answers arrive in pieces and join up", f"HTTP {status} {text[:200]}")

        # Cache: the fake provider answers with a new random number each time, so the same answer twice is a hit.
        prompt = f"cache check {time.time()}"
        _, h1, b1 = hub.chat_with_headers(keys["academy-content"], "hub-fast", prompt, use_cache=True)
        _, h2, b2 = hub.chat_with_headers(keys["academy-content"], "hub-fast", prompt, use_cache=True)
        r.check(content(b1) and content(b1) == content(b2) and "x-litellm-cache-key" in h2,
                "a repeated call that opts in gets the cached answer", f"{content(b1)[:80]} / {content(b2)[:80]}")
        _, _, b3 = hub.chat_with_headers(keys["academy-content"], "hub-fast", prompt)
        r.check(content(b3) and content(b3) != content(b1), "a call that doesn't opt in reaches the model", content(b3)[:80])
        _, h4, b4 = hub.chat_with_headers(keys["linkagent"], "hub-private", prompt, use_cache=True)
        _, h5, b5 = hub.chat_with_headers(keys["linkagent"], "hub-private", prompt, use_cache=True)
        r.check(content(b4) and content(b4) != content(b5) and "x-litellm-cache-key" not in h5,
                "a private-data key is never served from the cache", f"{content(b4)[:80]} / {content(b5)[:80]}")
        # hub-json, because the fake provider behind hub-fast in CI speaks only chat completions.
        status, body = hub.messages(keys["autodev"], "hub-json")
        blocks = body.get("content", []) if isinstance(body, dict) else []
        r.check(status == 200 and any(b.get("type") == "text" for b in blocks),
                "the Anthropic-format endpoint answers (for the Anthropic SDK)", f"HTTP {status} {str(body)[:200]}")

        status, body = hub.call("GET", f"/key/info?key={keys['linkagent']}", hub.master_key)
        info = body.get("info", {}) if isinstance(body, dict) else {}
        r.check(status == 200 and info.get("models") == ["hub-private"], "linkagent's key is limited to hub-private",
                f"HTTP {status} {str(info.get('models'))}")
        r.check(info.get("max_budget") is not None and info.get("rpm_limit") is not None,
                "keys carry a budget and a rate limit", str({k: info.get(k) for k in ('max_budget', 'rpm_limit')}))

        # LiteLLM still serves the UI's static files with DISABLE_ADMIN_UI; the switch shows in its UI config and
        # stops UI sign-in (SSO key generation answers with the "Admin UI is disabled" page).
        status, body = hub.call("GET", "/.well-known/litellm-ui-config", None, timeout=10)
        r.check(status == 200 and isinstance(body, dict) and body.get("admin_ui_disabled") is True,
                "the admin UI is switched off", f"HTTP {status} {str(body)[:200]}")
    finally:
        hub.delete_keys(list(keys.values()))


def live_mode(hub: Hub, r: Results) -> None:
    key = hub.new_key(f"smoke-live-{int(time.time())}", FREE_MODELS, {"max_budget": 0.5, "rpm": 20, "tpm": 20000}, "1d")
    try:
        for model in CHAT_MODELS:
            status, body = hub.chat(key, model, json_mode=(model == "hub-json"))
            detail = f"HTTP {status} {str(body)[:300]}"
            if r.check(status == 200 and bool(content(body)), f"{model} answers", detail):
                print(f"     served by {body.get('model')}")
        status, body = hub.embed(key, "hub-embed")
        r.check(status == 200 and bool(body.get("data")), "hub-embed answers", f"HTTP {status} {str(body)[:300]}")
    finally:
        hub.delete_keys([key])


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=["mock", "live"], required=True)
    args = p.parse_args()
    url = os.environ.get("HUB_URL", "http://127.0.0.1:4000")
    master = os.environ.get("LITELLM_MASTER_KEY")
    if not master and sys.stdin.isatty():
        import getpass
        master = getpass.getpass("Hub admin key (hidden): ").strip()
    if not master:
        print("FAIL: set LITELLM_MASTER_KEY")
        return 1
    hub = Hub(url, master)
    wait_ready(hub)
    r = Results()
    (mock_mode if args.mode == "mock" else live_mode)(hub, r)
    print(f"\n{'PASSED' if r.failures == 0 else f'{r.failures} FAILED'}")
    return 1 if r.failures else 0


if __name__ == "__main__":
    sys.exit(main())
