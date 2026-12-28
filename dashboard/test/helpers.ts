// Test helpers: a D1 stand-in on Node's built-in SQLite with the real migrations, an Env, and a fake fetch that
// plays Google and Cloudflare.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sign } from "../src/util.ts";

class Stmt {
  db: DatabaseSync;
  sql: string;
  args: unknown[];
  constructor(db: DatabaseSync, sql: string, args: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args: unknown[]) {
    return new Stmt(this.db, this.sql, args);
  }
  async first<T>(): Promise<T | null> {
    return ((this.db.prepare(this.sql).get(...(this.args as any[])) as T) ?? null);
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...(this.args as any[])) as T[] };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...(this.args as any[]));
    return { success: true, meta: { changes: Number(r.changes) } };
  }
}

export function fakeD1(): any {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  return {
    raw: db,
    prepare: (sql: string) => new Stmt(db, sql),
    batch: async (stmts: Stmt[]) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export const SECRET = "test-session-secret-0123456789abcdef";

export function testEnv(overrides: Record<string, unknown> = {}): any {
  return {
    DB: fakeD1(),
    CF_ACCOUNT_ID: "acct123",
    HUB_GATEWAY: "llm-hub",
    HUB_PRIVATE_GATEWAY: "llm-hub-private",
    GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "google-secret",
    SESSION_SECRET: SECRET,
    ADMIN_EMAILS: "boss@gmail.com",
    CF_ANALYTICS_TOKEN: "analytics-token",
    HUB_TOKEN: "gateway-token",
    HUB_PRIVATE_TOKEN: "private-gateway-token",
    ...overrides,
  };
}

export const ORIGIN = "https://dash.example.workers.dev";

export async function sessionCookie(email: string): Promise<string> {
  return `hub_session=${await sign({ email, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)}`;
}

export function req(path: string, init: RequestInit & { cookie?: string; form?: Record<string, string> } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  let body = init.body;
  if (init.form) {
    body = new URLSearchParams(init.form).toString();
    headers.set("content-type", "application/x-www-form-urlencoded");
    if (!headers.has("origin")) headers.set("origin", ORIGIN);
  }
  return new Request(ORIGIN + path, { ...init, headers, body, method: init.method ?? (init.form ? "POST" : "GET") });
}

export type Seen = { url: string; init: RequestInit; body: any };

/** A fetch that answers like Cloudflare's gateway and analytics, and Google's token endpoint, and records calls. */
export function fakeFetch(opts: { idToken?: string; analytics?: unknown; gatewayStatus?: number; providerConfigs?: Record<string, any[]>; configStatus?: number } = {}) {
  const seen: Seen[] = [];
  const impl = async (input: any, init: RequestInit = {}) => {
    const url = String(input);
    const raw = typeof init.body === "string" ? init.body : "";
    let body: any = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      /* form body */
    }
    seen.push({ url, init, body });
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ id_token: opts.idToken }), { status: 200 });
    }
    if (url.endsWith("/graphql")) {
      return new Response(JSON.stringify(opts.analytics ?? { data: { viewer: { accounts: [{ aiGatewayRequestsAdaptiveGroups: [] }] } } }));
    }
    const pc = /\/ai-gateway\/gateways\/([^/]+)\/provider_configs(\/[^?]+)?/.exec(url);
    if (pc) {
      if (opts.configStatus) return new Response(JSON.stringify({ success: false }), { status: opts.configStatus });
      if ((init.method ?? "GET") === "GET") return new Response(JSON.stringify({ success: true, result: opts.providerConfigs?.[pc[1]!] ?? [] }));
      return new Response(JSON.stringify({ success: true, result: { id: "new" } }));
    }
    if (url.includes("/ai/v1/embeddings")) {
      const n = Array.isArray(body?.input) ? body.input.length : 1;
      return new Response(JSON.stringify({ object: "list", data: Array.from({ length: n }, (_, i) => ({ object: "embedding", index: i, embedding: [0.1, 0.2, i] })), model: body?.model }));
    }
    if (url.includes("/ai/v1/chat/completions") || url.includes("/compat/chat/completions")) {
      const status = opts.gatewayStatus ?? 200;
      if (status !== 200) return new Response(JSON.stringify({ error: { message: "provider said no" } }), { status });
      return new Response(
        JSON.stringify({ model: "gpt-oss-120b", choices: [{ message: { content: body?.response_format?.type === "json_object" ? '{"fruit":"mango"}' : "hello there" }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
      );
    }
    return new Response("unexpected", { status: 599 });
  };
  return { impl: impl as typeof fetch, seen };
}

export function unsignedJwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(claims)}.sig`;
}
