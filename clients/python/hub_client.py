"""Small client for the LLM hub. Standard library only: copy this one file into any Python app.

    from hub_client import HubClient
    hub = HubClient(os.environ["HUB_URL"], os.environ["HUB_KEY"], app_tags=["linkagent"])
    text = hub.text("hub-private", [{"role": "user", "content": "..."}], tags=["reply-draft"])
    data = hub.chat_json("hub-json", system="...", user="...", validate=my_check, tags=["lead-score"])

chat_json asks for one JSON object, parses it (also out of code fences or prose), runs your validate function,
and retries once with a short correction note if either step fails. Prompts are yours: keep them in your app.

On Cloudflare's AI Gateway (the hub today), pass gateway= and use the gateway's address and an app token:

    hub = HubClient(os.environ["HUB_URL"], os.environ["HUB_KEY"], gateway=os.environ["HUB_GATEWAY"], app_tags=["academy"])

HUB_URL is https://gateway.ai.cloudflare.com/v1/<account id>/<gateway>/compat, HUB_GATEWAY is llm-hub (or
llm-hub-private), HUB_KEY is the app's Cloudflare token. Model names stay hub-fast, hub-json, ...; the client calls
them as the gateway's routes (dynamic/hub-fast), sends tags as metadata, asks Cloudflare not to keep prompt text, and
turns cache=True into Cloudflare's cache header.

For the self-hosted hub on Cloud Run (later), leave gateway out and pass id_token= instead: a function that returns a
Google ID token (google_id_token below makes it from a key file or the machine's account), or a fixed token.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Iterable

USER_AGENT = "llm-hub-client/1.0 (python)"

__all__ = ["HubClient", "HubError", "extract_json", "google_id_token"]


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


def google_id_token(audience: str, refresh_seconds: int = 300) -> Callable[[], str]:
    """A function that returns a Google ID token for the hub, cached for a few minutes. Uses the google-auth package
    (pip install google-auth) and the usual Google credentials: GOOGLE_APPLICATION_CREDENTIALS pointing at the app's
    key file, or the machine's own account on Google Cloud. audience = the hub's address without /v1."""
    from google.auth.transport.requests import Request  # imported here so the client works without google-auth
    from google.oauth2 import id_token as google_oauth_id_token

    cache: dict[str, Any] = {"token": None, "at": 0.0}

    def provider() -> str:
        if cache["token"] is None or time.time() - cache["at"] > refresh_seconds:
            cache["token"] = google_oauth_id_token.fetch_id_token(Request(), audience.rstrip("/"))
            cache["at"] = time.time()
        return cache["token"]

    return provider


class HubClient:
    def __init__(self, base_url: str, api_key: str, *, timeout: float = 150, app_tags: Iterable[str] = (),
                 retries: int = 1, id_token: str | Callable[[], str] | None = None, gateway: str | None = None,
                 cache_ttl: int = 3600, gateway_url: str = "https://gateway.ai.cloudflare.com/v1"):
        self.base = base_url.rstrip("/")
        # Cloudflare's gateway host (https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat) takes the
        # app token in cf-aig-authorization; every other address takes it in Authorization and ends in /v1.
        self.compat = "gateway.ai.cloudflare.com" in self.base
        if not self.compat and not self.base.endswith("/v1"):
            self.base += "/v1"
        self.gateway = gateway      # Cloudflare AI Gateway id; None for the self-hosted (LiteLLM) hub
        self.cache_ttl = cache_ttl  # seconds a cached answer is kept, on Cloudflare
        self.gateway_url = gateway_url.rstrip("/")  # Cloudflare's provider-native address (embeddings)
        self.api_key = api_key
        self.timeout = timeout
        self.app_tags = list(app_tags)
        self.retries = retries  # extra tries on 429/5xx/no answer, after a short wait
        self.id_token = id_token  # Google ID token (or a function returning one) for the private hub

    def _post(self, path: str, body: dict, headers: dict[str, str] | None = None, url: str | None = None) -> dict:
        data = json.dumps(body).encode()
        for attempt in range(self.retries + 1):
            req = urllib.request.Request(url or self.base + path, data=data, method="POST")
            req.add_header("content-type", "application/json")
            # Cloudflare turns away Python's default user agent (error 1010), so name the client.
            req.add_header("user-agent", USER_AGENT)
            if url is None and self.compat:
                req.add_header("cf-aig-authorization", f"Bearer {self.api_key}")
            elif url is None:
                req.add_header("authorization", f"Bearer {self.api_key}")
            for name, value in (headers or {}).items():
                req.add_header(name, value)
            if self.id_token:
                token = self.id_token() if callable(self.id_token) else self.id_token
                # Cloud Run checks this header, so Authorization stays free for the hub key.
                req.add_header("x-serverless-authorization", f"Bearer {token}")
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

    def _cloudflare_headers(self, tags: list[str], cache: bool) -> dict[str, str]:
        headers = {"cf-aig-gateway-id": str(self.gateway), "cf-aig-collect-log-payload": "false"}
        if tags:
            headers["cf-aig-metadata"] = json.dumps({"tags": ",".join(tags)})
        if cache:
            headers["cf-aig-cache-ttl"] = str(self.cache_ttl)
        else:
            headers["cf-aig-skip-cache"] = "true"
        return headers

    def chat(self, model: str, messages: list[dict], *, tags: Iterable[str] | None = None, cache: bool = False,
             **params: Any) -> dict:
        """One chat completion; returns the full OpenAI-format response. cache=True lets the hub answer a repeat of
        the same call (same model, messages and params, within an hour) from its cache. Leave it off where a
        repeat should get a new answer, such as a retry after a bad reply or a "write another" button."""
        all_tags = self._tags(tags)
        if self.gateway:
            route = model if model.startswith("dynamic/") else f"dynamic/{model}"
            return self._post("/chat/completions", {"model": route, "messages": messages, **params},
                              self._cloudflare_headers(all_tags, cache))
        body = {"model": model, "messages": messages, **params}
        if cache:
            body["cache"] = {"use-cache": True}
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

    def embed(self, texts: list[str], *, model: str = "hub-embed", tags: Iterable[str] | None = None,
              cache: bool = True) -> list[list[float]]:
        """Embeddings; the same texts give the same vectors, so repeats come from the hub's cache by default."""
        if self.gateway:
            return self._cloudflare_embed(texts, self._tags(tags), cache)
        body: dict = {"model": model, "input": texts}
        if cache:
            body["cache"] = {"use-cache": True}
        all_tags = self._tags(tags)
        if all_tags:
            body["metadata"] = {"tags": all_tags}
        data = self._post("/embeddings", body)["data"]
        return [row["embedding"] for row in sorted(data, key=lambda r: r["index"])]

    def _cloudflare_embed(self, texts: list[str], tags: list[str], cache: bool) -> list[list[float]]:
        """Gateway routes are chat only, so embeddings go to Gemini's own API through the same gateway, which adds
        the stored Gemini key. Model from cloudflare.yaml (embed)."""
        match = re.search(r"/accounts/([^/]+)/", self.base) or re.search(r"gateway\.ai\.cloudflare\.com/v1/([^/]+)/", self.base)
        if not match:
            raise HubError(0, "config", "HUB_URL must be the Cloudflare address with the account id")
        model = "gemini-embedding-001"
        url = (f"{self.gateway_url}/{match.group(1)}/{self.gateway}/google-ai-studio/v1beta/"
               f"models/{model}:batchEmbedContents")
        headers = {"cf-aig-authorization": f"Bearer {self.api_key}", **self._cloudflare_headers(tags, cache)}
        headers.pop("cf-aig-gateway-id")
        body = {"requests": [{"model": f"models/{model}", "content": {"parts": [{"text": t}]}} for t in texts]}
        return [row["values"] for row in self._post("", body, headers, url=url)["embeddings"]]
