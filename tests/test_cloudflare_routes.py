"""Rules for the Cloudflare gateway routes built by scripts/cloudflare_gateway.py from cloudflare.yaml,
config/config.yaml and apps.yaml. No Cloudflare calls. Run: python3 -m unittest discover -s tests -p 'test_*.py'"""
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import cloudflare_gateway as cg  # noqa: E402

PRIVATE_PROVIDERS = {"groq", "cerebras", "workers-ai"}   # say they don't keep or train on API inputs (docs/models.md)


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
        self.assertEqual(walk(r["hub-fast"])[:3], ["google-ai-studio", "workers-ai", "cerebras"])
        self.assertEqual(walk(r["hub-long"])[0], "google-ai-studio")
        for name, elements in r.items():
            self.assertNotIn("openrouter", walk(elements), name)
            self.assertGreaterEqual(len(walk(elements)), 2, f"{name} needs a fallback")

    def test_groq_is_kept_for_private_data(self):
        # Groq's free plan allows 100 calls a day per model, and few providers may see private data.
        self.assertEqual(walk(self.want["llm-hub-private"]["routes"]["hub-private"])[0], "groq")
        r = self.want["llm-hub"]["routes"]
        for name in ("hub-fast", "hub-json"):
            order = walk(r[name])
            for other in ("cerebras", "google-ai-studio", "workers-ai"):
                self.assertLess(order.index(other), order.index("groq"), f"{name}: {other}")

    def test_every_route_has_several_providers_to_turn_to(self):
        r = self.want["llm-hub"]["routes"]
        for name in ("hub-fast", "hub-json", "hub-long"):
            self.assertGreaterEqual(len(set(walk(r[name]))), 4, name)
        self.assertEqual(set(walk(self.want["llm-hub-private"]["routes"]["hub-private"])), PRIVATE_PROVIDERS)

    def test_gemini_never_sees_private_data(self):
        # Google's free tier may use what is sent to improve its products.
        self.assertNotIn("google-ai-studio", walk(self.want["llm-hub-private"]["routes"]["hub-private"]))

    def test_nebius_is_last_in_every_shared_route_and_never_private(self):
        r = self.want["llm-hub"]["routes"]
        for name in ("hub-fast", "hub-json", "hub-long"):
            self.assertEqual(walk(r[name])[-1], "custom-nebius", name)
            self.assertEqual(walk(r[name]).count("custom-nebius"), 1, name)
        self.assertNotIn("custom-nebius", walk(self.want["llm-hub-private"]["routes"]["hub-private"]))

    def test_every_custom_provider_in_a_route_is_declared(self):
        cf = cg.load("cloudflare.yaml")
        declared = {f"custom-{slug}" for slug in cf.get("custom_providers") or {}}
        for g in self.want.values():
            for elements in g["routes"].values():
                for provider in walk(elements):
                    if provider.startswith("custom-"):
                        self.assertIn(provider, declared)
        body = cg.custom_provider_bodies(cf)["nebius"]
        self.assertEqual(body["base_url"], "https://api.tokenfactory.nebius.com")   # root domain: the gateway adds /v1/...
        self.assertTrue(body["enable"])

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


class DashboardRouteCopyTest(unittest.TestCase):
    def test_providers_page_copy_of_the_routes_matches(self):
        """dashboard/src/providers.ts ROUTE_CHAINS (the Providers page's 'Hub models that use it') must match the
        routes this script makes, so the page never shows a provider in the wrong place."""
        import json
        import re
        text = (ROOT / "dashboard" / "src" / "providers.ts").read_text()
        block = re.search(r"ROUTE_CHAINS: Record<string, \[string, string\]\[\]> = (\{.*?\});\n// ROUTE_CHAINS_JSON_END", text, re.S)
        self.assertIsNotNone(block, "ROUTE_CHAINS block not found")
        listed = json.loads(block.group(1))
        want = {}
        for g in cg.desired().values():
            for route, elements in g["routes"].items():
                by_id = {e["id"]: e for e in elements}
                node, chain = by_id["start"]["outputs"]["next"]["elementId"], []
                while node != "end":
                    e = by_id[node]
                    chain.append([e["properties"]["provider"], e["properties"]["model"]])
                    node = e["outputs"]["fallback"]["elementId"]
                want[route] = chain
        self.assertEqual(listed, want)
