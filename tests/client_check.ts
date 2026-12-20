// Run by tests/client_test.py against a mock hub: node --experimental-strip-types tests/client_check.ts
import { HubClient, HubError, extractJson } from "../clients/typescript/hub.ts";

const hub = new HubClient(process.env.HUB_URL!, process.env.HUB_KEY!, { appTags: ["client-test"], retries: 0 });
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ts: ${label}${!ok && detail ? ": " + detail : ""}`);
  if (!ok) failures++;
};

check(JSON.stringify(extractJson('Sure! ```json\n{"a": 1}\n```')) === '{"a":1}', "extractJson finds JSON inside a code fence");
const text = await hub.text("hub-fast", [{ role: "user", content: "hi" }], { tags: ["ts-text"] });
check(text.includes("hub-fast"), "text() gets an answer from hub-fast", text);
const ask = [{ role: "user" as const, content: "ts cache check" }];
const first = await hub.text("hub-fast", ask, { cache: true });
const cached = await hub.text("hub-fast", ask, { cache: true });
const plain = await hub.text("hub-fast", ask);
check(first === cached && plain !== first, "cache: true repeats come from the cache, plain calls don't", `${first} ${cached} ${plain}`);
let calls = 0;
const data = await hub.chatJson("hub-json", {
  system: "Reply with JSON",
  user: "go",
  tags: ["ts-json"],
  validate: (v) => {
    calls++;
    if (calls === 1) throw new Error("first answer rejected on purpose");
    return v as { ok: boolean };
  },
});
check(data.ok === true && calls === 2, "chatJson retries once after a failed check", `calls=${calls}`);
const vectors = await hub.embed(["one"]); // the mock answers one vector whatever the input
check(vectors.length === 1 && vectors[0].length > 0, "embed() returns a vector");
try {
  await hub.text("hub-premium", [{ role: "user", content: "hi" }]);
  check(false, "a model outside the key is refused");
} catch (e) {
  check(e instanceof HubError && !e.retryable, "a model outside the key is refused, not retried", String(e));
}
process.exit(failures ? 1 : 0);
