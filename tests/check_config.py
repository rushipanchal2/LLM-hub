#!/usr/bin/env python3
"""Static checks on config/config.yaml and apps.yaml. Run: python3 tests/check_config.py
Fails (exit 1) with one line per problem. Needs PyYAML."""
from __future__ import annotations

import pathlib
import re
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODEL_NAMES = {"hub-fast", "hub-json", "hub-long", "hub-private", "hub-premium", "hub-embed", "hub-tools", "hub-reason"}
PAID_GROUPS = {"hub-premium"}
# Providers whose own pages say they don't keep API inputs by default (docs/models.md).
PRIVATE_PROVIDERS = {"groq", "cerebras", "cloudflare", "ollama", "ollama_chat"}
# Providers paid from a prepaid or promo credit: allowed in free groups, but only as each group's last deployment, so
# every free tier answers first, and never in hub-private (docs/models.md, "Nebius").
CREDIT_PROVIDERS = {"nebius"}
KEY_FIELDS = ("api_key", "api_base", "aws_secret_access_key", "vertex_credentials")


def load(path: pathlib.Path) -> dict:
    with path.open() as f:
        return yaml.safe_load(f)


def provider(model: str) -> str:
    return model.split("/", 1)[0]


def check(config: dict, apps: dict) -> list[str]:
    errors: list[str] = []
    groups: dict[str, list[dict]] = {}
    for i, d in enumerate(config.get("model_list") or []):
        name = d.get("model_name")
        params = d.get("litellm_params") or {}
        where = f"model_list[{i}] ({name})"
        if name not in MODEL_NAMES:
            errors.append(f"{where}: unknown model name; allowed: {sorted(MODEL_NAMES)}")
        if "/" not in str(params.get("model", "")):
            errors.append(f"{where}: model needs a provider prefix like groq/...")
        for field in KEY_FIELDS:
            value = params.get(field)
            if value is not None and field == "api_key" and not str(value).startswith("os.environ/"):
                errors.append(f"{where}: {field} must come from os.environ/..., never be written in the file")
        if name not in PAID_GROUPS:
            if params.get("input_cost_per_token") != 0 or params.get("output_cost_per_token") != 0:
                errors.append(f"{where}: free-tier deployments must set input_cost_per_token and output_cost_per_token to 0")
        groups.setdefault(name, []).append(params)

    missing = MODEL_NAMES - groups.keys()
    if missing:
        errors.append(f"model names with no deployment: {sorted(missing)}")

    for name, deployments in groups.items():
        credit = [i for i, d in enumerate(deployments) if provider(d.get("model", "")) in CREDIT_PROVIDERS]
        if credit and credit[-1] != len(deployments) - 1 or len(credit) > 1:
            errors.append(f"{name}: a credit-paid provider ({sorted(CREDIT_PROVIDERS)}) must be the group's one last deployment")

    for params in groups.get("hub-private", []):
        if provider(params.get("model", "")) not in PRIVATE_PROVIDERS:
            errors.append(f"hub-private: {params.get('model')} is not on the no-retention list {sorted(PRIVATE_PROVIDERS)}")

    fallbacks = (config.get("router_settings") or {}).get("fallbacks") or []
    for rule in fallbacks:
        for src, dests in rule.items():
            if src not in groups:
                errors.append(f"fallback from unknown group {src}")
            if src == "hub-private":
                errors.append("hub-private must not fall back to another group (private data would leave the no-retention providers)")
            for dest in dests:
                if dest not in groups:
                    errors.append(f"fallback {src} -> unknown group {dest}")
                if dest in PAID_GROUPS:
                    errors.append(f"fallback {src} -> {dest}: a free group must never fall back to a paid one")
                if dest == "hub-private":
                    errors.append(f"fallback {src} -> hub-private: other apps' traffic must not use the private group")

    general = config.get("general_settings") or {}
    for field in ("master_key", "database_url"):
        if not str(general.get(field, "")).startswith("os.environ/"):
            errors.append(f"general_settings.{field} must come from os.environ/...")
    if general.get("store_prompts_in_spend_logs"):
        errors.append("general_settings.store_prompts_in_spend_logs must stay false")
    settings = config.get("litellm_settings") or {}
    if not settings.get("turn_off_message_logging"):
        errors.append("litellm_settings.turn_off_message_logging must stay true")
    if settings.get("cache"):
        ttl = (settings.get("cache_params") or {}).get("ttl")
        if not isinstance(ttl, (int, float)) or not 0 < ttl <= 86400:
            errors.append("litellm_settings.cache_params.ttl must be set, at most a day (stale answers otherwise)")
        if (settings.get("cache_params") or {}).get("mode") != "default_off":
            errors.append("litellm_settings.cache_params.mode must be default_off: apps opt in per call, so a retry "
                          "after a bad answer still reaches the model")

    app_list = (apps or {}).get("apps") or {}
    if not app_list:
        errors.append("apps.yaml has no apps")
    for app, spec in app_list.items():
        if not re.fullmatch(r"[a-z][a-z0-9-]{1,23}[a-z0-9]", app):
            errors.append(f"apps.yaml {app}: name must be 3 to 25 lowercase letters, digits and dashes "
                          "(its Google identity hubc-<app> has a 30-character limit)")
        repo_id = spec.get("github_repo_id")
        if repo_id is not None and (not isinstance(repo_id, int) or repo_id <= 0):
            errors.append(f"apps.yaml {app}: github_repo_id must be GitHub's numeric repo id")
        models = set(spec.get("models") or [])
        unknown = models - MODEL_NAMES
        if unknown:
            errors.append(f"apps.yaml {app}: unknown models {sorted(unknown)}")
        if "hub-private" in models and models - {"hub-private"}:
            errors.append(f"apps.yaml {app}: a private-data app should only call hub-private")
        if "hub-private" in models and spec.get("cache", True) is not False:
            errors.append(f"apps.yaml {app}: a private-data app must set cache: false (nothing it sends is kept)")
        if "cache" in spec and not isinstance(spec["cache"], bool):
            errors.append(f"apps.yaml {app}: cache must be true or false")
        budget = spec.get("max_budget")
        if not isinstance(budget, (int, float)) or budget < 0:
            errors.append(f"apps.yaml {app}: max_budget must be a number >= 0")
        for field in ("rpm", "tpm"):
            if not isinstance(spec.get(field), int) or spec[field] <= 0:
                errors.append(f"apps.yaml {app}: {field} must be a positive whole number")
    return errors


def main() -> int:
    config = load(ROOT / "config" / "config.yaml")
    apps = load(ROOT / "apps.yaml")
    errors = check(config, apps)
    for e in errors:
        print(f"ERROR: {e}")
    if not errors:
        groups = sorted({d["model_name"] for d in config["model_list"]})
        print(f"OK: {len(config['model_list'])} deployments in {len(groups)} model names, {len(apps['apps'])} apps")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
