"""Small client for the LLM hub. Standard library only: copy this one file into any Python app.

    from hub_client import HubClient
    hub = HubClient(os.environ["HUB_URL"], os.environ["HUB_KEY"], app_tags=["linkagent"])
    text = hub.text("hub-private", [{"role": "user", "content": "..."}], tags=["reply-draft"])
    data = hub.chat_json("hub-json", system="...", user="...", validate=my_check, tags=["lead-score"])

chat_json asks for one JSON object, parses it (also out of code fences or prose), runs your validate function,
and retries once with a short correction note if either step fails. Prompts are yours: keep them in your app.
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Iterable

__all__ = ["HubClient", "HubError", "extract_json"]


class HubError(Exception):
    """The hub refused or failed a call. status is the HTTP code (0 when there was no answer)."""

    def __init__(self, status: int, kind: str, message: str):
        super().__init__(f"hub HTTP {status} {kind}: {message}")
        self.status, self.kind, self.message = status, kind, message

    @property
    def retryable(self) -> bool:
        return self.status in (0, 429, 500, 502, 503, 504)


def extract_json(text: str) -> Any:
    """The first JSON object in a model reply (some models wrap it in prose or code fences)."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("reply has no JSON object")
    return json.loads(text[start:end + 1])


class HubClient:
    def __init__(self, base_url: str, api_key: str, *, timeout: float = 150, app_tags: Iterable[str] = (),
                 retries: int = 1):
        self.base = base_url.rstrip("/")
        if not self.base.endswith("/v1"):
            self.base += "/v1"
        self.api_key = api_key
        self.timeout = timeout
        self.app_tags = list(app_tags)
        self.retries = retries  # extra tries on 429/5xx/no answer, after a short wait

    def _post(self, path: str, body: dict) -> dict:
        data = json.dumps(body).encode()
        for attempt in range(self.retries + 1):
            req = urllib.request.Request(self.base + path, data=data, method="POST")
            req.add_header("content-type", "application/json")
            req.add_header("authorization", f"Bearer {self.api_key}")
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    return json.loads(res.read())
            except urllib.error.HTTPError as e:
                raw = e.read().decode(errors="replace")
                try:
                    err = json.loads(raw).get("error", {})
                    error = HubError(e.code, str(err.get("type") or ""), str(err.get("message") or raw)[:500])
                except (ValueError, AttributeError):
                    error = HubError(e.code, "", raw[:500])
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                error = HubError(0, "no_answer", str(e))
            if not error.retryable or attempt == self.retries:
                raise error
            time.sleep(5 * (attempt + 1))
        raise AssertionError("unreachable")

    def _tags(self, tags: Iterable[str] | None) -> list[str]:
        return self.app_tags + list(tags or [])

    def chat(self, model: str, messages: list[dict], *, tags: Iterable[str] | None = None, **params: Any) -> dict:
        """One chat completion; returns the full OpenAI-format response."""
        body = {"model": model, "messages": messages, **params}
        all_tags = self._tags(tags)
        if all_tags:
            body["metadata"] = {"tags": all_tags}
        return self._post("/chat/completions", body)

    def text(self, model: str, messages: list[dict], **kwargs: Any) -> str:
        content = self.chat(model, messages, **kwargs)["choices"][0]["message"].get("content")
        if not content:
            raise HubError(200, "empty_reply", "the model returned no text")
        return content

    def chat_json(self, model: str, *, system: str, user: str, validate: Callable[[Any], Any] | None = None,
                  tags: Iterable[str] | None = None, temperature: float = 0.3, **params: Any) -> Any:
        """Ask for one JSON object. validate(parsed) should return the value to keep or raise on a bad one."""
        messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        last_error: Exception | None = None
        for _ in range(2):
            reply = self.text(model, messages, tags=tags, temperature=temperature,
                              response_format={"type": "json_object"}, **params)
            try:
                parsed = extract_json(reply)
                return validate(parsed) if validate else parsed
            except Exception as e:  # noqa: BLE001 - any parse or validation failure earns one retry
                last_error = e
                messages = messages + [
                    {"role": "assistant", "content": reply},
                    {"role": "user", "content": f"That reply failed checks ({str(e)[:200]}). "
                                                "Reply again with one valid JSON object and nothing else."},
                ]
        raise ValueError(f"model reply failed checks twice: {last_error}")

    def embed(self, texts: list[str], *, model: str = "hub-embed", tags: Iterable[str] | None = None) -> list[list[float]]:
        body: dict = {"model": model, "input": texts}
        all_tags = self._tags(tags)
        if all_tags:
            body["metadata"] = {"tags": all_tags}
        data = self._post("/embeddings", body)["data"]
        return [row["embedding"] for row in sorted(data, key=lambda r: r["index"])]
