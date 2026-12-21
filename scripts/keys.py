#!/usr/bin/env python3
"""Keeps the hub's app keys in step with apps.yaml. Run it on your own computer (or in Cloud Shell for Cloud Run):

  HUB_URL=https://llm-hub-....onrender.com python3 scripts/keys.py plan     # show what would change
  HUB_URL=https://llm-hub-....onrender.com python3 scripts/keys.py apply    # make it so
  HUB_URL=https://llm-hub-....onrender.com python3 scripts/keys.py revoke academy-web

- Each app's key has the alias app:<name>. A missing key is created; an existing one gets apps.yaml's models,
  budget and limits. A key for an app no longer in apps.yaml is reported, never deleted by apply.
- A new key's value is never printed. Where it goes (KEY_STORE):
    dir:/some/folder  one file per app, llm-hub-key-<name>, readable only by you. The default for a hub that is
                      not on Cloud Run is dir:~/llm-hub-keys. Copy each key into its app's secrets, then delete it.
    secret-manager    Google Secret Manager as llm-hub-key-<name>; the default for a Cloud Run (run.app) hub.
- The admin (master) key comes from LITELLM_MASTER_KEY if set, else Secret Manager (llm-hub-master-key) for a
  Cloud Run hub, else a hidden prompt (nothing shows as you paste it).
Needs PyYAML (preinstalled in Cloud Shell)."""
from __future__ import annotations

import getpass
import json
import os
import pathlib
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
ALIAS_PREFIX = "app:"
SECRET_PREFIX = "llm-hub-key-"


def gcloud(*args: str, stdin: str | None = None) -> str:
    out = subprocess.run(["gcloud", *args], input=stdin, capture_output=True, text=True)
    if out.returncode != 0:
        raise SystemExit(f"gcloud {' '.join(args[:3])} failed: {out.stderr.strip()[:300]}")
    return out.stdout


def google_header(url: str) -> dict[str, str]:
    """The private hub (Cloud Run) only lets in callers signed in to Google. HUB_ID_TOKEN wins; otherwise, for a
    run.app address, ask gcloud for the signed-in account's ID token (Cloud Shell: you). Local hubs need none."""
    token = os.environ.get("HUB_ID_TOKEN")
    if not token and ".run.app" in url:
        token = gcloud("auth", "print-identity-token").strip()
    return {"x-serverless-authorization": f"Bearer {token}"} if token else {}


def on_cloud_run() -> bool:
    return ".run.app" in os.environ.get("HUB_URL", "")


def master_key() -> str:
    key = os.environ.get("LITELLM_MASTER_KEY")
    if key:
        return key
    if on_cloud_run():
        return gcloud("secrets", "versions", "access", "latest", "--secret", "llm-hub-master-key").strip()
    if not sys.stdin.isatty():
        raise SystemExit("Set LITELLM_MASTER_KEY (the hub's admin key).")
    key = getpass.getpass("Hub admin key (hidden): ").strip()
    if not key:
        raise SystemExit("No admin key given.")
    return key


def store_key(app: str, value: str) -> str:
    store = os.environ.get("KEY_STORE") or ("secret-manager" if on_cloud_run() else "dir:~/llm-hub-keys")
    name = SECRET_PREFIX + app
    if store.startswith("dir:"):
        folder = pathlib.Path(store[4:]).expanduser()
        folder.mkdir(parents=True, exist_ok=True)
        folder.chmod(0o700)
        path = folder / name
        path.write_text(value)
        path.chmod(0o600)
        return str(path)
    exists = subprocess.run(["gcloud", "secrets", "describe", name], capture_output=True).returncode == 0
    if exists:
        gcloud("secrets", "versions", "add", name, "--data-file=-", stdin=value)
    else:
        gcloud("secrets", "create", name, "--replication-policy", "automatic", "--data-file=-", stdin=value)
    return f"Secret Manager: {name}"


class Hub:
    def __init__(self, url: str, key: str):
        self.url, self.key = url.rstrip("/"), key
        self.google = google_header(url)

    def call(self, method: str, path: str, body: dict | None = None):
        req = urllib.request.Request(self.url + path, method=method,
                                     data=json.dumps(body).encode() if body is not None else None)
        req.add_header("authorization", f"Bearer {self.key}")
        req.add_header("content-type", "application/json")
        for name, value in self.google.items():
            req.add_header(name, value)
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.loads(res.read())
        except urllib.error.HTTPError as e:
            raise SystemExit(f"hub answered HTTP {e.code} on {path}: {e.read().decode(errors='replace')[:300]}")

    def keys_by_alias(self) -> dict[str, dict]:
        found, page = {}, 1
        while True:
            body = self.call("GET", f"/key/list?return_full_object=true&page={page}&size=100")
            for k in body.get("keys", []):
                alias = k.get("key_alias") or ""
                if alias.startswith(ALIAS_PREFIX):
                    found[alias[len(ALIAS_PREFIX):]] = k
            if page >= (body.get("total_pages") or 1):
                return found
            page += 1


NO_CACHE = {"no-cache": True, "no-store": True}


def wanted(spec: dict, duration: str) -> dict:
    metadata = {"tags": spec.get("tags", []), "description": spec.get("description", "")}
    if spec.get("cache", True) is False:
        metadata["cache"] = NO_CACHE   # the hub neither reads nor writes its cache for this key
    return {"models": list(spec["models"]), "max_budget": float(spec["max_budget"]), "budget_duration": duration,
            "rpm_limit": spec["rpm"], "tpm_limit": spec["tpm"], "metadata": metadata}


def differences(current: dict, want: dict) -> list[str]:
    diffs = []
    for field in ("models", "max_budget", "budget_duration", "rpm_limit", "tpm_limit"):
        have = current.get(field)
        if field == "max_budget" and have is not None:
            have = float(have)
        if have != want[field]:
            diffs.append(f"{field} {have!r} -> {want[field]!r}")
    have_cache = (current.get("metadata") or {}).get("cache")
    want_cache = want["metadata"].get("cache")
    if have_cache != want_cache:
        diffs.append(f"cache {'off' if have_cache else 'on'} -> {'off' if want_cache else 'on'}")
    return diffs


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in ("plan", "apply", "revoke"):
        print(__doc__)
        return 2
    action = sys.argv[1]
    url = os.environ.get("HUB_URL")
    if not url:
        raise SystemExit("Set HUB_URL to the hub's address")
    hub = Hub(url, master_key())
    apps = yaml.safe_load((ROOT / "apps.yaml").read_text())
    duration = apps.get("budget_duration", "30d")
    existing = hub.keys_by_alias()

    if action == "revoke":
        app = sys.argv[2] if len(sys.argv) > 2 else ""
        if app not in existing:
            raise SystemExit(f"No key with alias {ALIAS_PREFIX}{app}")
        hub.call("POST", "/key/delete", {"keys": [existing[app]["token"]]})
        print(f"Revoked {app}'s key. Run apply to give it a new one.")
        return 0

    for app, spec in apps["apps"].items():
        want = wanted(spec, duration)
        if app not in existing:
            print(f"+ {app}: new key, models {want['models']}, budget ${want['max_budget']:g}, {want['rpm_limit']} rpm")
            if action == "apply":
                body = hub.call("POST", "/key/generate", {"key_alias": ALIAS_PREFIX + app, **want})
                where = store_key(app, body["key"])
                print(f"  saved to {where}")
            continue
        diffs = differences(existing[app], want)
        if not diffs:
            print(f"= {app}: up to date")
            continue
        print(f"~ {app}: " + "; ".join(diffs))
        if action == "apply":
            hub.call("POST", "/key/update", {"key": existing[app]["token"], **want})
    for app in sorted(set(existing) - set(apps["apps"])):
        print(f"! {app}: has a key but is not in apps.yaml (revoke it with: keys.py revoke {app})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
