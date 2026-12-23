"""Rules for the Cloudflare gateway routes built by scripts/cloudflare_gateway.py from cloudflare.yaml,
config/config.yaml and apps.yaml. No Cloudflare calls. Run: python3 -m unittest discover -s tests -p 'test_*.py'"""
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import cloudflare_gateway as cg  # noqa: E402

PRIVATE_PROVIDERS = {"groq", "cerebras"}   # say they don't keep API inputs (docs/models.md)


def walk(elements):
    """Every path from start; returns the providers in try order and checks each path ends at end."""
    by_id = {e["id"]: e for e in elements}
    order, node = [], by_id["start"]["outputs"]["next"]["elementId"]
    while node != "end":
        e = by_id[node]
        assert e["type"] == "model", e
        assert e["outputs"]["success"]["elementId"] == "end"
        order.append(e["properties"]["provider"])
        node = e["outputs"]["fallback"]["elementId"]
    return order


class RoutesTest(unittest.TestCase):
    def setUp(self):
        self.want = cg.desired()

    def test_every_gateway_needs_a_token_and_never_bills_cloudflare_credits(self):
        for gid, g in self.want.items():
            self.assertTrue(g["settings"]["authentication"], gid)
            self.assertTrue(g["settings"]["byok_only"], gid)
            self.assertEqual(g["settings"]["cache_ttl"], 0, gid)

    def test_private_gateway_keeps_no_logs_and_only_private_providers(self):
        g = self.want["llm-hub-private"]
        self.assertFalse(g["settings"]["collect_logs"])
        self.assertEqual(list(g["routes"]), ["hub-private"])
        self.assertTrue(set(walk(g["routes"]["hub-private"])) <= PRIVATE_PROVIDERS)

    def test_routes_follow_config_order_then_fallbacks(self):
        r = self.want["llm-hub"]["routes"]
        self.assertEqual(walk(r["hub-fast"])[:2], ["groq", "cerebras"])
        self.assertEqual(walk(r["hub-long"])[0], "google-ai-studio")
        for name, elements in r.items():
            self.assertNotIn("openrouter", walk(elements), name)
            self.assertGreaterEqual(len(walk(elements)), 2, f"{name} needs a fallback")

    def test_workers_ai_is_a_step_after_groq_and_cerebras_never_private(self):
        r = self.want["llm-hub"]["routes"]
        for name in ("hub-fast", "hub-json"):
            order = walk(r[name])
            self.assertEqual(order[:3], ["groq", "cerebras", "workers-ai"], name)
            self.assertLess(order.index("workers-ai"), order.index("google-ai-studio"), name)
        self.assertNotIn("workers-ai", walk(self.want["llm-hub-private"]["routes"]["hub-private"]))

    def test_dashboard_knows_each_routes_first_provider(self):
        import re
        src = (ROOT / "dashboard" / "src" / "health.ts").read_text()
        block = src[src.index("FIRST_PROVIDER"):src.index("};", src.index("FIRST_PROVIDER"))]
        listed = dict(re.findall(r'"(hub-[a-z]+)": "([a-z-]+)"', block))
        routes = {name: walk(el)[0] for g in self.want.values() for name, el in g["routes"].items()}
        self.assertEqual(listed, routes)

    def test_no_paid_model_in_any_route(self):
        for g in self.want.values():
            for elements in g["routes"].values():
                self.assertNotIn("anthropic", walk(elements))

    def test_every_app_has_a_gateway(self):
        for app, gid in cg.app_gateways().items():
            self.assertIn(gid, self.want, app)
        self.assertEqual(cg.app_gateways()["linkagent"], "llm-hub-private")


if __name__ == "__main__":
    unittest.main()
