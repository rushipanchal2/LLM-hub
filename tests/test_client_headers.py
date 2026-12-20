"""The private hub needs two credentials on every call: the hub key in Authorization and a Google ID token in
X-Serverless-Authorization (Cloud Run checks that one). Checks both clients send both, using a local capture server.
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


if __name__ == "__main__":
    unittest.main()
