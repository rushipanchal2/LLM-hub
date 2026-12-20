#!/usr/bin/env python3
"""Writes a test copy of config/config.yaml that calls no provider. Run: python3 tests/make_test_config.py OUT.yaml

Every deployment keeps its model name, limits and costs, but answers with a canned reply (mock_response),
so CI proves the routing, keys and limits without provider keys. hub-long's deployments point at a closed
port instead, so a call to hub-long must fail over to hub-fast: that is the phase 1 failover check.
hub-fast and hub-private go to tests/fake_provider.py (FAKE_PROVIDER_URL, default http://127.0.0.1:8099/v1),
which answers with a new random number every time, so the smoke test can tell a cached answer from a fresh one
(canned replies skip the cache)."""
from __future__ import annotations

import json
import os
import pathlib
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
BROKEN_GROUP = "hub-long"
FAKE_GROUPS = {"hub-fast", "hub-private"}
FAKE_URL = os.environ.get("FAKE_PROVIDER_URL", "http://127.0.0.1:8099/v1")


def mock_reply(group: str) -> str:
    if group == "hub-json":
        return json.dumps({"ok": True, "group": group})
    return f"mock reply from {group}"


def main(out: str) -> None:
    config = yaml.safe_load((ROOT / "config" / "config.yaml").read_text())
    for i, d in enumerate(config["model_list"]):
        group = d["model_name"]
        real = d["litellm_params"]
        params = {k: real[k] for k in ("rpm", "input_cost_per_token", "output_cost_per_token") if k in real}
        params["api_key"] = "sk-test-not-a-real-key"
        if group == BROKEN_GROUP:
            params["model"] = f"openai/broken-{i}"
            params["api_base"] = "http://127.0.0.1:9/v1"   # nothing listens here: every call fails
        elif group in FAKE_GROUPS:
            params["model"] = f"openai/fake-{group}-{i}"
            params["api_base"] = FAKE_URL
        elif d.get("model_info", {}).get("mode") == "embedding":
            params["model"] = f"openai/mock-embed-{i}"
            params["mock_response"] = [0.0] * 8
        else:
            params["model"] = f"openai/mock-{group}-{i}"
            params["mock_response"] = mock_reply(group)
        d["litellm_params"] = params
    # Fail fast in tests: no long waits on the broken group.
    config["litellm_settings"]["request_timeout"] = 5
    # Write spend every few seconds so the usage report sees test calls quickly.
    config["general_settings"]["proxy_batch_write_at"] = 2
    pathlib.Path(out).write_text(yaml.safe_dump(config, sort_keys=False))
    print(f"wrote {out} ({len(config['model_list'])} mock deployments)")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "test-config.yaml")
