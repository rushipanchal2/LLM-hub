#!/usr/bin/env python3
"""Usage report: calls, tokens, cost, fallbacks, cache hits and speed per app, per job tag and per provider model.

  HUB_URL=https://llm-hub-....onrender.com python3 scripts/usage.py --days 7     # Markdown to the screen
  HUB_URL=... python3 scripts/usage.py --days 7 --json > usage.json               # for other tools

Reads the hub's spend log with the admin key (LITELLM_MASTER_KEY, Secret Manager on Cloud Run, or a hidden prompt).
Counts successful calls only: provider errors go to Cloud Logging, not the spend log (disable_error_logs).
Never prints prompts or answers (the hub doesn't store them)."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import statistics
import sys
import urllib.parse
import urllib.request
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keys import google_header, master_key  # noqa: E402

AUTO_TAG_PREFIXES = ("User-Agent:",)


def fetch_rows(url: str, key: str, start: dt.datetime, end: dt.datetime) -> list[dict]:
    rows, page = [], 1
    while True:
        query = urllib.parse.urlencode({"start_date": start.strftime("%Y-%m-%d %H:%M:%S"),
                                        "end_date": end.strftime("%Y-%m-%d %H:%M:%S"),
                                        "page": page, "page_size": 1000})
        req = urllib.request.Request(f"{url.rstrip('/')}/spend/logs/v2?{query}")
        req.add_header("authorization", f"Bearer {key}")
        for name, value in google_header(url).items():
            req.add_header(name, value)
        with urllib.request.urlopen(req, timeout=120) as res:
            body = json.loads(res.read())
        rows += body.get("data") or []
        if page >= (body.get("total_pages") or 1):
            return rows
        page += 1


def app_of(row: dict) -> str:
    alias = (row.get("metadata") or {}).get("user_api_key_alias") or ""
    if alias.startswith("app:"):
        return alias[4:]
    return alias or "(admin or unnamed key)"


def job_tags(row: dict) -> list[str]:
    tags = [t for t in (row.get("request_tags") or []) if not t.startswith(AUTO_TAG_PREFIXES)]
    return tags or ["(no tag)"]


def summarise(rows: list[dict]) -> dict:
    groups: dict[str, dict[str, dict]] = {"app": {}, "tag": {}, "provider_model": {}, "model_name": {}}

    def bucket(kind: str, name: str) -> dict:
        return groups[kind].setdefault(name, {"calls": 0, "tokens": 0, "cost_usd": 0.0, "fallbacks": 0, "cached": 0, "ms": []})

    for row in rows:
        if row.get("status") not in (None, "success"):
            continue
        meta = row.get("metadata") or {}
        keys = [("app", app_of(row)), ("provider_model", row.get("model") or "?"),
                ("model_name", row.get("model_group") or "?")] + [("tag", t) for t in job_tags(row)]
        for kind, name in keys:
            b = bucket(kind, name)
            b["calls"] += 1
            b["tokens"] += int(row.get("total_tokens") or 0)
            b["cost_usd"] += float(row.get("spend") or 0)
            b["fallbacks"] += 1 if meta.get("attempted_fallbacks") else 0
            b["cached"] += 1 if str(row.get("cache_hit")).lower() == "true" else 0
            if row.get("request_duration_ms") is not None:
                b["ms"].append(float(row["request_duration_ms"]))
    out = {}
    for kind, items in groups.items():
        out[kind] = {name: {"calls": b["calls"], "tokens": b["tokens"], "cost_usd": round(b["cost_usd"], 6),
                            "fallbacks": b["fallbacks"], "cached": b["cached"],
                            "median_seconds": round(statistics.median(b["ms"]) / 1000, 2) if b["ms"] else None}
                     for name, b in sorted(items.items(), key=lambda kv: -kv[1]["calls"])}
    return out


def markdown(summary: dict, start: dt.datetime, end: dt.datetime) -> str:
    total = sum(v["calls"] for v in summary["app"].values())
    cost = sum(v["cost_usd"] for v in summary["app"].values())
    lines = [f"## LLM hub usage, {start:%d %b} to {end:%d %b %Y}", "",
             f"{total} calls, ${cost:.2f} spent on paid models.", ""]
    titles = {"app": "By app", "tag": "By job", "model_name": "By model name", "provider_model": "By provider model"}
    for kind in ("app", "tag", "model_name", "provider_model"):
        items = summary[kind]
        if not items:
            continue
        lines += [f"### {titles[kind]}", "", "| Name | Calls | Tokens | Cost (USD) | Fell back | From cache | Median s |",
                  "|---|---:|---:|---:|---:|---:|---:|"]
        for name, v in items.items():
            lines.append(f"| {name} | {v['calls']} | {v['tokens']:,} | {v['cost_usd']:.4f} | {v['fallbacks']} | {v['cached']} | "
                         f"{v['median_seconds'] if v['median_seconds'] is not None else '-'} |")
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--days", type=int, default=7)
    p.add_argument("--json", action="store_true")
    args = p.parse_args()
    url = os.environ.get("HUB_URL") or sys.exit("Set HUB_URL to the hub's address")
    end = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) + dt.timedelta(minutes=5)
    start = end - dt.timedelta(days=args.days)
    summary = summarise(fetch_rows(url, master_key(), start, end))
    print(json.dumps(summary, indent=2) if args.json else markdown(summary, start, end))
    return 0


if __name__ == "__main__":
    sys.exit(main())
