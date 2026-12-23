"""Unit tests for tests/check_config.py: each rule catches what it should. Run: python3 -m unittest discover tests"""
import copy
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_config  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent


class CheckConfigTest(unittest.TestCase):
    def setUp(self):
        self.config = check_config.load(ROOT / "config" / "config.yaml")
        self.apps = check_config.load(ROOT / "apps.yaml")

    def errors(self, config=None, apps=None):
        return check_config.check(config or self.config, apps or self.apps)

    def test_repo_config_passes(self):
        self.assertEqual(self.errors(), [])

    def test_literal_api_key_is_refused(self):
        c = copy.deepcopy(self.config)
        c["model_list"][0]["litellm_params"]["api_key"] = "gsk_literal"
        self.assertTrue(any("os.environ" in e for e in self.errors(c)))

    def test_free_deployment_must_cost_zero(self):
        c = copy.deepcopy(self.config)
        del c["model_list"][0]["litellm_params"]["input_cost_per_token"]
        self.assertTrue(any("cost_per_token" in e for e in self.errors(c)))

    def test_private_group_rejects_gemini(self):
        c = copy.deepcopy(self.config)
        c["model_list"].append({"model_name": "hub-private", "litellm_params": {
            "model": "gemini/gemini-3.5-flash-lite", "api_key": "os.environ/GEMINI_API_KEY",
            "input_cost_per_token": 0, "output_cost_per_token": 0}})
        self.assertTrue(any("no-retention" in e for e in self.errors(c)))

    def test_credit_provider_must_be_last_of_its_group(self):
        c = copy.deepcopy(self.config)
        fast = [i for i, d in enumerate(c["model_list"]) if d["model_name"] == "hub-fast"]
        neb = next(i for i in fast if c["model_list"][i]["litellm_params"]["model"].startswith("nebius/"))
        c["model_list"].insert(fast[0], c["model_list"].pop(neb))   # Nebius first: would spend credit before free tiers
        self.assertTrue(any("credit-paid provider" in e for e in self.errors(c)))

    def test_private_group_rejects_nebius(self):
        c = copy.deepcopy(self.config)
        c["model_list"].append({"model_name": "hub-private", "litellm_params": {
            "model": "nebius/openai/gpt-oss-120b", "api_key": "os.environ/NEBIUS_API_KEY",
            "input_cost_per_token": 0, "output_cost_per_token": 0}})
        self.assertTrue(any("no-retention" in e for e in self.errors(c)))

    def test_private_group_never_falls_back(self):
        c = copy.deepcopy(self.config)
        c["router_settings"]["fallbacks"].append({"hub-private": ["hub-fast"]})
        self.assertTrue(any("hub-private must not fall back" in e for e in self.errors(c)))

    def test_free_group_never_falls_back_to_paid(self):
        c = copy.deepcopy(self.config)
        c["router_settings"]["fallbacks"].append({"hub-fast": ["hub-premium"]})
        self.assertTrue(any("paid" in e for e in self.errors(c)))

    def test_private_app_only_calls_private(self):
        a = copy.deepcopy(self.apps)
        a["apps"]["linkagent"]["models"].append("hub-fast")
        self.assertTrue(any("private-data app" in e for e in self.errors(apps=a)))

    def test_unknown_model_in_apps(self):
        a = copy.deepcopy(self.apps)
        a["apps"]["autodev"]["models"].append("gpt-whatever")
        self.assertTrue(any("unknown models" in e for e in self.errors(apps=a)))

    def test_app_name_fits_google_identity(self):
        a = copy.deepcopy(self.apps)
        a["apps"]["a-very-long-application-name-x"] = dict(a["apps"]["autodev"])
        self.assertTrue(any("30-character" in e for e in self.errors(apps=a)))

    def test_repo_id_must_be_numeric(self):
        a = copy.deepcopy(self.apps)
        a["apps"]["autodev"]["github_repo_id"] = "sagebold99-gif/Ai-academy"
        self.assertTrue(any("numeric" in e for e in self.errors(apps=a)))

    def test_private_app_must_not_be_cached(self):
        a = copy.deepcopy(self.apps)
        del a["apps"]["linkagent"]["cache"]
        self.assertTrue(any("cache: false" in e for e in self.errors(apps=a)))

    def test_cache_must_be_opt_in(self):
        c = copy.deepcopy(self.config)
        del c["litellm_settings"]["cache_params"]["mode"]
        self.assertTrue(any("default_off" in e for e in self.errors(config=c)))

    def test_cache_needs_a_ttl(self):
        c = copy.deepcopy(self.config)
        del c["litellm_settings"]["cache_params"]["ttl"]
        self.assertTrue(any("ttl" in e for e in self.errors(c)))

    def test_prompt_storage_stays_off(self):
        c = copy.deepcopy(self.config)
        c["general_settings"]["store_prompts_in_spend_logs"] = True
        self.assertTrue(any("store_prompts" in e for e in self.errors(c)))


if __name__ == "__main__":
    unittest.main()
