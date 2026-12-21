"""Checks the headers and bodies both clients send, using a local capture server: on Cloudflare's AI Gateway (gateway
mode) and on the self-hosted hub (hub key in Authorization, plus a Google ID token in X-Serverless-Authorization for
Cloud Run).
Run: python3 -m unittest discover -s tests -p 'test_*.py'"""
import http.server
import json
import os
import pathlib
import shutil
import subprocess
import sys
import threading
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "clients" / "python"))
from hub_client import HubClient  # noqa: E402

SEEN: list[dict] = []


class Capture(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("content-length", 0))
        SEEN.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()},
                     "body": json.loads(self.rfile.read(length))})
        if self.path.endswith(":batchEmbedContents"):
            reply = json.dumps({"embeddings": [{"values": [0.1, 0.2]}, {"values": [0.3, 0.4]}]}).encode()
        else:
            reply = json.dumps({"choices": [{"message": {"content": "hello"}}]}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    def log_message(self, *args):
        pass


class ClientHeadersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), Capture)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        SEEN.clear()

    def test_python_sends_key_and_google_token(self):
        hub = HubClient(self.url, "sk-app-key", id_token=lambda: "google-token", app_tags=["t"], retries=0)
        self.assertEqual(hub.text("hub-fast", [{"role": "user", "content": "hi"}]), "hello")
        h = SEEN[0]["headers"]
        self.assertEqual(SEEN[0]["path"], "/v1/chat/completions")
        self.assertEqual(h["authorization"], "Bearer sk-app-key")
        self.assertEqual(h["x-serverless-authorization"], "Bearer google-token")
        self.assertEqual(SEEN[0]["body"]["metadata"], {"tags": ["t"]})

    def test_python_without_token_sends_no_google_header(self):
        HubClient(self.url + "/v1", "sk-app-key", retries=0).text("hub-fast", [{"role": "user", "content": "hi"}])
        self.assertNotIn("x-serverless-authorization", SEEN[0]["headers"])
        self.assertNotIn("metadata", SEEN[0]["body"])

    @unittest.skipUnless(shutil.which("node"), "node 22+ needed for the TypeScript client")
    def test_typescript_sends_key_and_google_token(self):
        out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                              str(ROOT / "tests" / "client_headers_check.ts")],
                             env={**os.environ, "HUB_URL": self.url}, capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr[-500:])
        h = SEEN[0]["headers"]
        self.assertEqual(h["authorization"], "Bearer sk-app-key")
        self.assertEqual(h["x-serverless-authorization"], "Bearer google-token-1")


    def cloudflare_hub(self):
        return HubClient(self.url + "/client/v4/accounts/acct123/ai/v1", "cf-app-token", gateway="llm-hub",
                         app_tags=["academy"], retries=0, gateway_url=self.url + "/gw")

    def test_python_cloudflare_chat(self):
        hub = self.cloudflare_hub()
        self.assertEqual(hub.text("hub-fast", [{"role": "user", "content": "hi"}], tags=["news"], cache=True), "hello")
        call = SEEN[0]
        h = call["headers"]
        self.assertEqual(call["path"], "/client/v4/accounts/acct123/ai/v1/chat/completions")
        self.assertEqual(call["body"]["model"], "dynamic/hub-fast")
        self.assertNotIn("metadata", call["body"])
        self.assertNotIn("cache", call["body"])
        self.assertEqual(h["authorization"], "Bearer cf-app-token")
        self.assertEqual(h["cf-aig-gateway-id"], "llm-hub")
        self.assertEqual(h["cf-aig-collect-log-payload"], "false")
        self.assertEqual(json.loads(h["cf-aig-metadata"]), {"tags": "academy,news"})
        self.assertEqual(h["cf-aig-cache-ttl"], "3600")
        self.assertNotIn("cf-aig-skip-cache", h)
        self.assertTrue(h["user-agent"].startswith("llm-hub-client/"))   # Cloudflare blocks Python-urllib (1010)

    def test_python_cloudflare_compat_address(self):
        # gateway.ai.cloudflare.com takes the token in cf-aig-authorization and needs no /v1; faked by host name check
        hub = HubClient(self.url + "/gateway.ai.cloudflare.com/v1/acct123/llm-hub/compat", "cf-app-token",
                        gateway="llm-hub", retries=0)
        hub.text("hub-fast", [{"role": "user", "content": "hi"}])
        call = SEEN[0]
        self.assertEqual(call["path"], "/gateway.ai.cloudflare.com/v1/acct123/llm-hub/compat/chat/completions")
        self.assertEqual(call["headers"]["cf-aig-authorization"], "Bearer cf-app-token")
        self.assertNotIn("authorization", call["headers"])

    def test_python_cloudflare_no_cache_by_default(self):
        self.cloudflare_hub().text("hub-private", [{"role": "user", "content": "hi"}])
        self.assertEqual(SEEN[0]["headers"]["cf-aig-skip-cache"], "true")
        self.assertNotIn("cf-aig-cache-ttl", SEEN[0]["headers"])

    def test_python_cloudflare_embed(self):
        vectors = self.cloudflare_hub().embed(["a", "b"])
        self.assertEqual(vectors, [[0.1, 0.2], [0.3, 0.4]])
        call = SEEN[0]
        self.assertEqual(call["path"],
                         "/gw/acct123/llm-hub/google-ai-studio/v1beta/models/gemini-embedding-001:batchEmbedContents")
        self.assertEqual(call["headers"]["cf-aig-authorization"], "Bearer cf-app-token")
        self.assertNotIn("authorization", call["headers"])   # no provider key header, so the stored Gemini key is used
        self.assertNotIn("cf-aig-gateway-id", call["headers"])
        self.assertEqual(len(call["body"]["requests"]), 2)

    @unittest.skipUnless(shutil.which("node"), "node 22+ needed for the TypeScript client")
    def test_typescript_cloudflare(self):
        out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                              str(ROOT / "tests" / "client_cloudflare_check.ts")],
                             env={**os.environ, "HUB_URL": self.url}, capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr[-500:])
        chat, embed = SEEN[0], SEEN[1]
        self.assertEqual(chat["path"], "/client/v4/accounts/acct123/ai/v1/chat/completions")
        self.assertEqual(chat["body"]["model"], "dynamic/hub-json")
        self.assertEqual(chat["headers"]["authorization"], "Bearer cf-app-token")
        self.assertEqual(chat["headers"]["cf-aig-gateway-id"], "llm-hub")
        self.assertEqual(chat["headers"]["cf-aig-skip-cache"], "true")
        self.assertEqual(json.loads(chat["headers"]["cf-aig-metadata"]), {"tags": "academy"})
        self.assertTrue(embed["path"].endswith("/acct123/llm-hub/google-ai-studio/v1beta/models/"
                                               "gemini-embedding-001:batchEmbedContents"))
        self.assertEqual(embed["headers"]["cf-aig-authorization"], "Bearer cf-app-token")
        self.assertNotIn("authorization", embed["headers"])
        self.assertEqual(embed["headers"]["cf-aig-cache-ttl"], "3600")
        self.assertTrue(chat["headers"]["user-agent"].startswith("llm-hub-client/"))


if __name__ == "__main__":
    unittest.main()
