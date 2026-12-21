// Run by tests/test_client_headers.py: one chat and one embedding call through the TypeScript client in Cloudflare
// gateway mode, against a local capture server.
import { HubClient } from "../clients/typescript/hub.ts";

const base = process.env.HUB_URL!;
const hub = new HubClient(`${base}/client/v4/accounts/acct123/ai/v1`, "cf-app-token", {
  retries: 0,
  gateway: "llm-hub",
  gatewayUrl: `${base}/gw`,
  appTags: ["academy"],
});
console.log(await hub.text("hub-json", [{ role: "user", content: "hi" }]));
console.log(JSON.stringify(await hub.embed(["a", "b"])));
