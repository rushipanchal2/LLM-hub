// Run by tests/test_client_headers.py: sends one call through the TypeScript client to a local capture server.
import { HubClient } from "../clients/typescript/hub.ts";

let calls = 0;
const hub = new HubClient(process.env.HUB_URL!, "sk-app-key", {
  retries: 0,
  idToken: async () => `google-token-${++calls}`,
});
console.log(await hub.text("hub-fast", [{ role: "user", content: "hi" }]));
