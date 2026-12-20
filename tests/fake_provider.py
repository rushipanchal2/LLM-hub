#!/usr/bin/env python3
"""A stand-in model provider for CI: answers OpenAI-style chat calls with a fresh random number each time, so a
repeated answer can only come from the hub's cache. Run: python3 tests/fake_provider.py 8099"""
import http.server
import json
import sys
import uuid


class Handler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
        if not self.path.endswith("/chat/completions") or body.get("stream"):
            self.send_response(400)
            self.end_headers()
            return
        content = json.dumps({"ok": True, "from": body.get("model"), "n": uuid.uuid4().hex[:8]})
        out = json.dumps({"id": "chatcmpl-" + uuid.uuid4().hex, "object": "chat.completion", "created": 1,
                          "model": body.get("model"),
                          "choices": [{"index": 0, "message": {"role": "assistant", "content": content},
                                       "finish_reason": "stop"}],
                          "usage": {"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    http.server.HTTPServer(("127.0.0.1", int(sys.argv[1] if len(sys.argv) > 1 else 8099)), Handler).serve_forever()
