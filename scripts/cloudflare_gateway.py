#!/usr/bin/env python3
"""Builds the hub on Cloudflare's AI Gateway from cloudflare.yaml, config/config.yaml and apps.yaml.

  python3 scripts/cloudflare_gateway.py show            # print the routes it would make; no Cloudflare calls
  python3 scripts/cloudflare_gateway.py plan            # compare with your Cloudflare account; changes nothing
  python3 scripts/cloudflare_gateway.py apply           # make or update the gateways and routes

plan and apply need your Cloudflare account id (CLOUDFLARE_ACCOUNT_ID, or asked) and an API token with the
"AI Gateway: Edit" permission (CLOUDFLARE_API_TOKEN, or asked with a hidden prompt). Never pass either on the command
line. Provider keys are not handled here: you add them in Cloudflare's dashboard (docs/setup.md, step 4).

Each gateway is made with authentication on (every call needs a Cloudflare token) and BYOK only (Cloudflare uses only
your stored provider keys and never bills you through its own credits). apply never deletes a gateway or a route.
Needs PyYAML.
"""
from __future__ import annotations

import getpass
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
API = "https://api.cloudflare.com/client/v4"


# ---------------------------------------------------------------------------------------------------- building
def load(name: str) -> dict:
    return yaml.safe_load((ROOT / name).read_text())


def group_chain(config: dict, cf: dict, group: str) -> list[tuple[str, str]]:
    """(cloudflare provider, model id) for one model name, in config.yaml order, without unsupported providers."""
    out = []
    for d in config["model_list"]:
        if d["model_name"] != group:
            continue
        prefix, _, model = d["litellm_params"]["model"].partition("/")
        provider = cf["providers"].get(prefix)
        if provider and (provider, model) not in out:
            out.append((provider, model))
    return out


def fallback_groups(config: dict, group: str) -> list[str]:
    for rule in config.get("router_settings", {}).get("fallbacks", []):
        if group in rule:
            return list(rule[group])
    return []


def credit_providers(cf: dict) -> set[str]:
    """Cloudflare names (custom-<slug>) of the custom providers paid from a credit."""
    return {f"custom-{slug}" for slug, spec in (cf.get("custom_providers") or {}).items() if spec.get("credit")}


def route_chain(config: dict, cf: dict, group: str) -> list[tuple[str, str]]:
    """The providers a route tries: its own, then those of the names config.yaml falls back to (one level, as the
    hub's router does), with credit-paid providers moved to the very end so every free one is tried first.
    hub-private never falls back: its providers are chosen for privacy."""
    chain = group_chain(config, cf, group)
    if group != "hub-private":
        for other in fallback_groups(config, group):
            for pm in group_chain(config, cf, other):
                if pm not in chain:
                    chain.append(pm)
    paid = credit_providers(cf)
    return [pm for pm in chain if pm[0] not in paid] + [pm for pm in chain if pm[0] in paid]


def custom_provider_bodies(cf: dict) -> dict[str, dict]:
    """{slug: create body} for cloudflare.yaml's custom_providers."""
    out = {}
    for slug, spec in (cf.get("custom_providers") or {}).items():
        body = {"name": spec["name"], "slug": slug, "base_url": spec["base_url"], "enable": True}
        if spec.get("link"):
            body["link"] = spec["link"]
        out[slug] = body
    return out


def route_elements(chain: list[tuple[str, str]], timeout: int, retries: int) -> list[dict]:
    """start -> model 1 -(fails)-> model 2 -> ... -> end. Each model that answers goes straight to end."""
    if not chain:
        raise ValueError("a route needs at least one provider")
    ids = [f"m{i + 1}" for i in range(len(chain))]
    elements: list[dict] = [{"id": "start", "type": "start", "outputs": {"next": {"elementId": ids[0]}}}]
    for i, (provider, model) in enumerate(chain):
        nxt = ids[i + 1] if i + 1 < len(ids) else "end"
        elements.append({
            "id": ids[i], "type": "model",
            "properties": {"provider": provider, "model": model, "timeout": timeout, "retries": retries},
            "outputs": {"success": {"elementId": "end"}, "fallback": {"elementId": nxt}},
        })
    elements.append({"id": "end", "type": "end", "outputs": {}})
    return elements


def gateway_settings(spec: dict) -> dict:
    return {
        "collect_logs": bool(spec.get("logs", False)),
        "cache_ttl": 0,                      # off by default; a call opts in with cf-aig-cache-ttl (shared clients)
        "cache_invalidate_on_update": True,
        "rate_limiting_interval": 60,
        "rate_limiting_limit": int(spec["rpm"]),
        "rate_limiting_technique": "sliding",
        "authentication": True,
        "byok_only": True,
    }


def desired() -> dict:
    """{gateway id: {"settings": {...}, "routes": {name: elements}}}"""
    cf, config = load("cloudflare.yaml"), load("config/config.yaml")
    out = {}
    for gid, spec in cf["gateways"].items():
        routes = {}
        for group in spec["routes"]:
            chain = route_chain(config, cf, group)
            routes[group] = route_elements(chain, cf["model_timeout_ms"], cf["model_retries"])
        out[gid] = {"settings": gateway_settings(spec), "routes": routes}
    return out


def app_gateways() -> dict[str, str]:
    """Which gateway each app in apps.yaml uses: the private one for cache: false apps, otherwise the first gateway
    whose routes cover all the app's chat model names."""
    cf, apps = load("cloudflare.yaml"), load("apps.yaml")["apps"]
    out = {}
    for app, spec in apps.items():
        wanted = {m for m in spec["models"] if m not in ("hub-embed", "hub-premium")}
        private = spec.get("cache") is False
        for gid, g in cf["gateways"].items():
            if bool(g.get("private")) == private and wanted <= set(g["routes"]):
                out[app] = gid
                break
        else:
            out[app] = "(none: add its model names to a gateway in cloudflare.yaml)"
    return out


def describe(elements: list[dict]) -> str:
    return " -> ".join(f"{e['properties']['provider']}/{e['properties']['model']}" for e in elements
                       if e["type"] == "model")


# ---------------------------------------------------------------------------------------------------- Cloudflare
class Cloudflare:
    def __init__(self, account: str, token: str):
        self.account, self.token = account, token

    def call(self, method: str, path: str, body: dict | None = None):
        req = urllib.request.Request(f"{API}/accounts/{self.account}/ai-gateway{path}", method=method,
                                     data=json.dumps(body).encode() if body is not None else None)
        req.add_header("authorization", f"Bearer {self.token}")
        req.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return res.status, json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as e:
            raw = e.read().decode(errors="replace")
            try:
                return e.code, json.loads(raw)
            except ValueError:
                return e.code, {"errors": [{"message": raw[:300]}]}

    def must(self, method: str, path: str, body: dict | None = None) -> dict:
        status, data = self.call(method, path, body)
        if status >= 300 or data.get("success") is False:
            msgs = "; ".join(str(e.get("message")) for e in data.get("errors") or []) or f"HTTP {status}"
            raise SystemExit(f"Cloudflare refused {method} {path}: {msgs}")
        return data.get("result") if isinstance(data.get("result"), (dict, list)) else {}


    def list_routes(self, gid: str) -> list[dict]:
        """The routes list answers {"data": {"routes": [...]}} (not "result"), one page at a time."""
        out, page = [], 1
        while True:
            status, data = self.call("GET", f"/gateways/{gid}/routes?page={page}&per_page=50")
            if status >= 300 or data.get("success") is False:
                msgs = "; ".join(str(e.get("message")) for e in data.get("errors") or []) or f"HTTP {status}"
                raise SystemExit(f"Cloudflare refused to list routes of {gid}: {msgs}")
            body = data.get("data") or data.get("result") or {}
            batch = body.get("routes", []) if isinstance(body, dict) else body
            out += batch
            if len(batch) < 50:
                return out
            page += 1


def credentials() -> tuple[str, str]:
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID") or input("Cloudflare account id: ").strip()
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    if not token:
        if not sys.stdin.isatty():
            raise SystemExit("Set CLOUDFLARE_API_TOKEN (an API token with AI Gateway: Edit).")
        token = getpass.getpass("Cloudflare API token (hidden): ").strip()
    if not account or not token:
        raise SystemExit("Need both the account id and the API token.")
    return account, token


def sync(apply: bool) -> int:
    cf = Cloudflare(*credentials())
    status, data = cf.call("GET", "/gateways")
    if status >= 300 or data.get("success") is False:
        msgs = "; ".join(str(e.get("message")) for e in data.get("errors") or []) or f"HTTP {status}"
        raise SystemExit(f"Cloudflare refused to list AI gateways: {msgs}\nCheck the token: permission Account > AI "
                         "Gateway > Edit, Account Resources including this account, and the account id.")
    want = desired()
    changes = 0

    # Custom providers first: a route can only name one that exists. Made when missing, never changed or deleted.
    status, data = cf.call("GET", "/custom-providers?per_page=100")
    if status >= 300 or data.get("success") is False:
        msgs = "; ".join(str(e.get("message")) for e in data.get("errors") or []) or f"HTTP {status}"
        raise SystemExit(f"Cloudflare refused to list custom providers: {msgs}")
    have_custom = {c.get("slug"): c for c in (data.get("result") or [])}
    for slug, body in custom_provider_bodies(load("cloudflare.yaml")).items():
        have = have_custom.get(slug)
        if have is None:
            print(f"+ custom provider {slug} ({body['base_url']})")
            changes += 1
            if apply:
                cf.must("POST", "/custom-providers", body)
        elif have.get("base_url", "").rstrip("/") != body["base_url"].rstrip("/") or not have.get("enable", True):
            print(f"! custom provider {slug} differs ({have.get('base_url')}, enabled {have.get('enable')}); "
                  "fix it in the dashboard (AI Gateway > Custom Providers): apply leaves existing ones alone")
        else:
            print(f"= custom provider {slug}")
    for gid, g in want.items():
        status, data = cf.call("GET", f"/gateways/{gid}")
        exists = status == 200 and data.get("success") is not False
        if not exists and status != 404:
            msgs = "; ".join(str(e.get("message")) for e in data.get("errors") or []) or f"HTTP {status}"
            if "not found" not in msgs.lower():
                raise SystemExit(f"Cloudflare refused to read gateway {gid}: {msgs}")
        current = data.get("result") or {} if exists else {}
        diff = {k: v for k, v in g["settings"].items() if current.get(k) != v}
        if not exists:
            print(f"+ gateway {gid}: {g['settings']}")
            changes += 1
            if apply:
                cf.must("POST", "/gateways", {"id": gid, **g["settings"]})
        elif diff:
            print(f"~ gateway {gid}: {diff}")
            changes += 1
            if apply:
                keep = {k: current[k] for k in ("guardrails", "dlp", "store_id") if current.get(k) is not None}
                cf.must("PUT", f"/gateways/{gid}", {**keep, **g["settings"]})
        else:
            print(f"= gateway {gid}")

        routes = {} if not exists else {r["name"]: r for r in cf.list_routes(gid)}
        for name, elements in g["routes"].items():
            have = routes.get(name)
            if have is not None:   # the list leaves out the graph; the route itself has it under version.data
                one = cf.must("GET", f"/gateways/{gid}/routes/{have['id']}")
                have = {**have, "elements": one.get("elements") or (one.get("version") or {}).get("data")}
            if have is None:
                print(f"+ route {gid}/dynamic/{name}: {describe(elements)}")
                changes += 1
                if apply:
                    cf.must("POST", f"/gateways/{gid}/routes", {"name": name, "elements": elements})
            elif have.get("elements") != elements:
                print(f"~ route {gid}/dynamic/{name}: now {describe(elements)}")
                changes += 1
                if apply:
                    version = cf.must("POST", f"/gateways/{gid}/routes/{have['id']}/versions", {"elements": elements})
                    vid = version.get("version_id") or (version.get("version") or {}).get("version_id")
                    if not vid:
                        raise SystemExit(f"Cloudflare made a new version of {name} but gave no id; deploy it in "
                                         "the dashboard (Routing > the route > Versions).")
                    cf.must("POST", f"/gateways/{gid}/routes/{have['id']}/deployments", {"version_id": vid})
            else:
                print(f"= route {gid}/dynamic/{name}")
    print(f"\n{changes} change(s){' applied' if apply and changes else ''}." if changes else "\nNothing to change.")
    return 0


def show() -> int:
    for slug, body in custom_provider_bodies(load("cloudflare.yaml")).items():
        print(f"custom provider custom-{slug}: {body['base_url']}")
    for gid, g in desired().items():
        print(f"gateway {gid}: {g['settings']}")
        for name, elements in g["routes"].items():
            print(f"  dynamic/{name}: {describe(elements)}")
    print("\napps:")
    for app, gid in app_gateways().items():
        print(f"  {app}: {gid}")
    return 0


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "show"
    if cmd == "show":
        return show()
    if cmd in ("plan", "apply"):
        return sync(apply=cmd == "apply")
    raise SystemExit(__doc__)


if __name__ == "__main__":
    sys.exit(main())
