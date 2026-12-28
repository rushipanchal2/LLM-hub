// Everything the dashboard keeps in D1: users, personal hub keys, daily usage, edited provider limits, an audit log.

import { estimateNebiusUsd, type HealthRow } from "./health.ts";
import { nowIso, randomToken, sha256Hex, utcDay } from "./util.ts";

export type Role = "admin" | "member";

export type User = {
  email: string;
  role: Role;
  daily_requests: number;
  private_access: number;
  disabled: number;
  added_by: string | null;
  added_at: string;
  last_seen_at?: string | null;
};

export type ApiKey = {
  id: string;
  email: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  app_id?: string | null;
};

export type Usage = { requests: number; tokens_in: number; tokens_out: number; errors: number };

export const KEY_PREFIX = "hubk_";
export const MAX_KEYS_PER_USER = 5;

export function adminEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export async function getUser(db: D1Database, email: string): Promise<User | null> {
  return db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<User>();
}

/** The user who may sign in with this email, or null. Emails in ADMIN_EMAILS are added as admins on first sign-in. */
export async function userForSignIn(db: D1Database, email: string, adminList: string[]): Promise<User | null> {
  const existing = await getUser(db, email);
  if (existing) return existing.disabled ? null : existing;
  if (!adminList.includes(email)) return null;
  await db
    .prepare("INSERT INTO users (email, role, daily_requests, private_access, added_by, added_at) VALUES (?, 'admin', 1000, 1, 'ADMIN_EMAILS', ?)")
    .bind(email, nowIso())
    .run();
  await audit(db, email, "user.bootstrap", `${email} signed in from ADMIN_EMAILS and was added as admin`);
  return getUser(db, email);
}

export async function listUsers(db: D1Database): Promise<(User & Usage & { keys: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT u.*, COALESCE(g.requests, 0) AS requests, COALESCE(g.tokens_in, 0) AS tokens_in,
              COALESCE(g.tokens_out, 0) AS tokens_out, COALESCE(g.errors, 0) AS errors,
              (SELECT COUNT(*) FROM api_keys k WHERE k.email = u.email AND k.revoked_at IS NULL) AS keys
       FROM users u LEFT JOIN usage g ON g.email = u.email AND g.day = ?
       ORDER BY u.role, u.email`,
    )
    .bind(utcDay())
    .all<User & Usage & { keys: number }>();
  return results;
}

export type UserInput = { email: string; role: Role; daily_requests: number; private_access: boolean };

export async function addUser(db: D1Database, actor: string, input: UserInput): Promise<"added" | "exists"> {
  if (await getUser(db, input.email)) return "exists";
  await db
    .prepare("INSERT INTO users (email, role, daily_requests, private_access, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(input.email, input.role, input.daily_requests, input.private_access ? 1 : 0, actor, nowIso())
    .run();
  await audit(db, actor, "user.add", `${input.email} as ${input.role}, ${input.daily_requests}/day, private ${input.private_access}`);
  return "added";
}

async function adminCount(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").first<{ n: number }>();
  return row?.n ?? 0;
}

export async function updateUser(
  db: D1Database,
  actor: string,
  input: UserInput & { disabled: boolean },
): Promise<"updated" | "missing" | "last-admin"> {
  const current = await getUser(db, input.email);
  if (!current) return "missing";
  const losesAdmin = current.role === "admin" && !current.disabled && (input.role !== "admin" || input.disabled);
  if (losesAdmin && (await adminCount(db)) <= 1) return "last-admin";
  await db
    .prepare("UPDATE users SET role = ?, daily_requests = ?, private_access = ?, disabled = ? WHERE email = ?")
    .bind(input.role, input.daily_requests, input.private_access ? 1 : 0, input.disabled ? 1 : 0, input.email)
    .run();
  await audit(
    db,
    actor,
    "user.update",
    `${input.email}: ${input.role}, ${input.daily_requests}/day, private ${input.private_access}, disabled ${input.disabled}`,
  );
  return "updated";
}

/** Removes a user, their apps and all their keys. Their usage rows stay, for the record. */
export async function removeUser(db: D1Database, actor: string, email: string): Promise<"removed" | "missing" | "last-admin"> {
  const current = await getUser(db, email);
  if (!current) return "missing";
  if (current.role === "admin" && !current.disabled && (await adminCount(db)) <= 1) return "last-admin";
  await db.batch([
    db.prepare("DELETE FROM api_keys WHERE email = ?").bind(email),
    db.prepare("DELETE FROM apps WHERE owner = ?").bind(email),
    db.prepare("DELETE FROM users WHERE email = ?").bind(email),
  ]);
  await audit(db, actor, "user.remove", email);
  return "removed";
}

/** A person's own keys (not their apps' keys). */
export async function listKeys(db: D1Database, email: string): Promise<ApiKey[]> {
  const { results } = await db
    .prepare(
      "SELECT id, email, name, prefix, created_at, last_used_at, revoked_at, app_id FROM api_keys WHERE email = ? AND app_id IS NULL ORDER BY created_at DESC",
    )
    .bind(email)
    .all<ApiKey>();
  return results;
}

/** Makes a key and returns it once; only its SHA-256 is stored. With appId, the key belongs to that app. */
export async function createKey(db: D1Database, email: string, name: string, appId: string | null = null): Promise<{ key: string } | { error: string }> {
  const active = appId
    ? await db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE app_id = ? AND revoked_at IS NULL").bind(appId).first<{ n: number }>()
    : await db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE email = ? AND app_id IS NULL AND revoked_at IS NULL").bind(email).first<{ n: number }>();
  if ((active?.n ?? 0) >= MAX_KEYS_PER_USER) {
    return { error: `${appId ? "This app already has" : "You already have"} ${MAX_KEYS_PER_USER} keys. Revoke one first.` };
  }
  const key = KEY_PREFIX + randomToken(24);
  await db
    .prepare("INSERT INTO api_keys (id, email, name, prefix, hash, created_at, app_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(randomToken(9), email, name, key.slice(0, KEY_PREFIX.length + 6), await sha256Hex(key), nowIso(), appId)
    .run();
  await audit(db, email, "key.create", appId ? `${name} (app ${appId})` : name);
  return { key };
}

export async function revokeKey(db: D1Database, actor: string, id: string, owner: string | null): Promise<boolean> {
  // owner null: an admin revoking anyone's key
  const stmt = owner
    ? db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND email = ? AND revoked_at IS NULL").bind(nowIso(), id, owner)
    : db.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(nowIso(), id);
  const res = await stmt.run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) await audit(db, actor, "key.revoke", id);
  return changed;
}

export type KeyOwner = { user: User; keyId: string; app: App | null };

/** Who is calling with this key: the live key, its person (still allowed in) and, for an app key, the app (still on). */
export async function ownerOfKey(db: D1Database, key: string): Promise<KeyOwner | null> {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const hash = await sha256Hex(key);
  const row = await db
    .prepare(
      `SELECT u.*, k.id AS key_id, k.app_id AS key_app FROM api_keys k JOIN users u ON u.email = k.email
       WHERE k.hash = ? AND k.revoked_at IS NULL AND u.disabled = 0`,
    )
    .bind(hash)
    .first<User & { key_id: string; key_app: string | null }>();
  if (!row) return null;
  const { key_id, key_app, ...user } = row;
  let app: App | null = null;
  if (key_app) {
    app = await getApp(db, key_app);
    if (!app || app.disabled) return null;
  }
  await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(nowIso(), key_id).run();
  return { user, keyId: key_id, app };
}

export async function usageToday(db: D1Database, email: string): Promise<Usage> {
  const row = await db
    .prepare("SELECT requests, tokens_in, tokens_out, errors FROM usage WHERE email = ? AND day = ?")
    .bind(email, utcDay())
    .first<Usage>();
  return row ?? { requests: 0, tokens_in: 0, tokens_out: 0, errors: 0 };
}

export type LimitOverride = {
  provider: string;
  model: string;
  rpm: number | null;
  rpd: number | null;
  tpm: number | null;
  tpd: number | null;
  note: string | null;
  updated_by: string;
  updated_at: string;
  routes?: string | null;
  console?: string | null;
  extra?: number;
};

export async function listLimitOverrides(db: D1Database): Promise<LimitOverride[]> {
  const { results } = await db.prepare("SELECT * FROM limit_overrides").all<LimitOverride>();
  return results;
}

export async function saveLimitOverride(db: D1Database, actor: string, o: Omit<LimitOverride, "updated_by" | "updated_at">) {
  await db
    .prepare(
      `INSERT INTO limit_overrides (provider, model, rpm, rpd, tpm, tpd, note, updated_by, updated_at, routes, console, extra)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, model) DO UPDATE SET rpm = excluded.rpm, rpd = excluded.rpd, tpm = excluded.tpm,
         tpd = excluded.tpd, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at,
         routes = excluded.routes, console = excluded.console, extra = excluded.extra`,
    )
    .bind(o.provider, o.model, o.rpm, o.rpd, o.tpm, o.tpd, o.note, actor, nowIso(), o.routes ?? null, o.console ?? null, o.extra ?? 0)
    .run();
  await audit(db, actor, o.extra ? "provider.save" : "limits.edit", `${o.provider}/${o.model}: rpm ${o.rpm} rpd ${o.rpd} tpm ${o.tpm} tpd ${o.tpd}`);
}

export async function audit(db: D1Database, actor: string, action: string, detail: string) {
  await db.prepare("INSERT INTO audit (at, actor, action, detail) VALUES (?, ?, ?, ?)").bind(nowIso(), actor, action, detail).run();
}

export async function recentAudit(db: D1Database, limit = 20) {
  const { results } = await db
    .prepare("SELECT at, actor, action, detail FROM audit ORDER BY id DESC LIMIT ?")
    .bind(limit)
    .all<{ at: string; actor: string; action: string; detail: string }>();
  return results;
}

export async function markSeen(db: D1Database, email: string) {
  await db.prepare("UPDATE users SET last_seen_at = ? WHERE email = ?").bind(nowIso(), email).run();
}

/** Calls a day for the last `days` UTC days, oldest first, with zeros filled in. */
export async function usageHistory(db: D1Database, email: string, days = 7): Promise<(Usage & { day: string })[]> {
  const since = utcDay(new Date(Date.now() - (days - 1) * 86_400_000));
  const { results } = await db
    .prepare("SELECT day, requests, tokens_in, tokens_out, errors FROM usage WHERE email = ? AND day >= ? ORDER BY day")
    .bind(email, since)
    .all<Usage & { day: string }>();
  const out: (Usage & { day: string })[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = utcDay(new Date(Date.now() - i * 86_400_000));
    out.push(results.find((r) => r.day === day) ?? { day, requests: 0, tokens_in: 0, tokens_out: 0, errors: 0 });
  }
  return out;
}

/** Revokes every live key a user has (admin action). Returns how many. */
export async function revokeAllKeys(db: D1Database, actor: string, email: string): Promise<number> {
  const res = await db.prepare("UPDATE api_keys SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL").bind(nowIso(), email).run();
  const n = res.meta?.changes ?? 0;
  if (n) await audit(db, actor, "key.revoke-all", `${email}: ${n} keys`);
  return n;
}

// ---------------------------------------------------------------- routes (model names the hub passes on)

export type Route = { name: string; private: number; label: string; enabled: number; added_by: string | null; added_at: string };

export async function listRoutes(db: D1Database): Promise<Route[]> {
  const { results } = await db.prepare("SELECT * FROM routes ORDER BY private, name").all<Route>();
  return results;
}

export const ROUTE_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;

export async function addRoute(db: D1Database, actor: string, r: { name: string; private: boolean; label: string }): Promise<"route-added" | "route-exists" | "bad-route"> {
  if (!ROUTE_NAME.test(r.name)) return "bad-route";
  const existing = await db.prepare("SELECT name FROM routes WHERE name = ?").bind(r.name).first();
  if (existing) return "route-exists";
  await db
    .prepare("INSERT INTO routes (name, private, label, enabled, added_by, added_at) VALUES (?, ?, ?, 1, ?, ?)")
    .bind(r.name, r.private ? 1 : 0, r.label, actor, nowIso())
    .run();
  await audit(db, actor, "route.add", `${r.name} (${r.private ? "private" : "public"} gateway)`);
  return "route-added";
}

export async function setRouteEnabled(db: D1Database, actor: string, name: string, enabled: boolean): Promise<boolean> {
  const res = await db.prepare("UPDATE routes SET enabled = ? WHERE name = ?").bind(enabled ? 1 : 0, name).run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) await audit(db, actor, enabled ? "route.on" : "route.off", name);
  return changed;
}

// ---------------------------------------------------------------- apps

export type App = {
  id: string;
  name: string;
  owner: string;
  description: string | null;
  daily_requests: number;
  models: string;
  disabled: number;
  created_at: string;
};

export type AppRow = App & Usage & { keys: number };

export const MAX_APPS_PER_USER = 10;

export async function getApp(db: D1Database, id: string): Promise<App | null> {
  return db.prepare("SELECT * FROM apps WHERE id = ?").bind(id).first<App>();
}

/** Apps with today's usage and live key count. owner null: every app (admins). */
export async function listApps(db: D1Database, owner: string | null): Promise<AppRow[]> {
  const sql = `SELECT a.*, COALESCE(g.requests, 0) AS requests, COALESCE(g.tokens_in, 0) AS tokens_in,
       COALESCE(g.tokens_out, 0) AS tokens_out, COALESCE(g.errors, 0) AS errors,
       (SELECT COUNT(*) FROM api_keys k WHERE k.app_id = a.id AND k.revoked_at IS NULL) AS keys
     FROM apps a LEFT JOIN app_usage g ON g.app_id = a.id AND g.day = ?
     ${owner ? "WHERE a.owner = ?" : ""} ORDER BY a.created_at`;
  const stmt = owner ? db.prepare(sql).bind(utcDay(), owner) : db.prepare(sql).bind(utcDay());
  const { results } = await stmt.all<AppRow>();
  return results;
}

export async function appKeys(db: D1Database, appIds: string[]): Promise<ApiKey[]> {
  if (!appIds.length) return [];
  const { results } = await db
    .prepare(
      `SELECT id, email, name, prefix, created_at, last_used_at, revoked_at, app_id FROM api_keys
       WHERE app_id IN (${appIds.map(() => "?").join(",")}) AND revoked_at IS NULL ORDER BY created_at DESC`,
    )
    .bind(...appIds)
    .all<ApiKey>();
  return results;
}

export type AppInput = { name: string; description: string; daily_requests: number; models: string[] };

export async function createApp(db: D1Database, owner: string, input: AppInput): Promise<{ id: string } | { error: string }> {
  const n = await db.prepare("SELECT COUNT(*) AS n FROM apps WHERE owner = ?").bind(owner).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_APPS_PER_USER) return { error: `You already have ${MAX_APPS_PER_USER} apps. Remove one first.` };
  const id = `app_${randomToken(6)}`;
  await db
    .prepare("INSERT INTO apps (id, name, owner, description, daily_requests, models, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, input.name, owner, input.description || null, input.daily_requests, input.models.join(","), nowIso())
    .run();
  await audit(db, owner, "app.create", `${input.name} (${id}), ${input.daily_requests}/day`);
  return { id };
}

export async function updateApp(db: D1Database, actor: string, id: string, input: AppInput & { disabled: boolean }) {
  await db
    .prepare("UPDATE apps SET name = ?, description = ?, daily_requests = ?, models = ?, disabled = ? WHERE id = ?")
    .bind(input.name, input.description || null, input.daily_requests, input.models.join(","), input.disabled ? 1 : 0, id)
    .run();
  await audit(db, actor, "app.update", `${input.name} (${id}): ${input.daily_requests}/day, models ${input.models.join(",") || "all"}, ${input.disabled ? "off" : "on"}`);
}

export async function removeApp(db: D1Database, actor: string, id: string) {
  await db.batch([db.prepare("DELETE FROM api_keys WHERE app_id = ?").bind(id), db.prepare("DELETE FROM apps WHERE id = ?").bind(id)]);
  await audit(db, actor, "app.remove", id);
}

export async function appUsageToday(db: D1Database, appId: string): Promise<Usage> {
  const row = await db
    .prepare("SELECT requests, tokens_in, tokens_out, errors FROM app_usage WHERE app_id = ? AND day = ?")
    .bind(appId, utcDay())
    .first<Usage>();
  return row ?? { requests: 0, tokens_in: 0, tokens_out: 0, errors: 0 };
}

// ---------------------------------------------------------------- the call log

export type CallRecord = {
  email: string;
  app_id: string | null;
  key_id: string | null;
  source: "api" | "playground" | "selfcheck" | "job";
  model: string;
  served_by: string | null;
  status: number;
  ms: number;
  tokens_in: number;
  tokens_out: number;
  error: string | null;
  stream: boolean;
  job?: string | null;
  tries?: string | null; // providers that failed before the answer, and why (src/router.ts)
};

/** Counts one call against the person (and app), and writes it to the call log, in one batch. */
export async function recordCall(db: D1Database, c: CallRecord) {
  const day = utcDay();
  const failed = c.status >= 400 ? 1 : 0;
  const stmts = [
    db.prepare(
      `INSERT INTO usage (email, day, requests, tokens_in, tokens_out, errors) VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT (email, day) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in,
         tokens_out = tokens_out + excluded.tokens_out, errors = errors + excluded.errors`,
    ).bind(c.email, day, c.tokens_in, c.tokens_out, failed),
    db.prepare(
      `INSERT INTO request_log (at, email, app_id, key_id, source, model, served_by, status, ms, tokens_in, tokens_out, error, stream, job, tries)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(nowIso(), c.email, c.app_id, c.key_id, c.source, c.model, c.served_by, c.status, c.ms, c.tokens_in, c.tokens_out, c.error, c.stream ? 1 : 0, c.job ?? null, c.tries ?? null),
  ];
  if (c.app_id) {
    stmts.push(
      db.prepare(
        `INSERT INTO app_usage (app_id, day, requests, tokens_in, tokens_out, errors) VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT (app_id, day) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in,
           tokens_out = tokens_out + excluded.tokens_out, errors = errors + excluded.errors`,
      ).bind(c.app_id, day, c.tokens_in, c.tokens_out, failed),
    );
  }
  await db.batch(stmts);
}

/** Logs a call that was refused before it reached the gateway (limit, model). It isn't counted as usage. */
export async function logRefused(db: D1Database, c: Omit<CallRecord, "served_by" | "tokens_in" | "tokens_out" | "ms" | "stream">) {
  await db
    .prepare(
      `INSERT INTO request_log (at, email, app_id, key_id, source, model, status, ms, error, job) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(nowIso(), c.email, c.app_id, c.key_id, c.source, c.model, c.status, c.error, c.job ?? null)
    .run();
}

export const LOG_DAYS = 30;

export async function pruneLog(db: D1Database, days = LOG_DAYS): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await db.prepare("DELETE FROM request_log WHERE at < ?").bind(cutoff).run();
  return res.meta?.changes ?? 0;
}

// ---------------------------------------------------------------- activity (what the Activity page shows)

export type ActivityFilter = { since: string; email?: string | null; appId?: string | null; model?: string | null; errorsOnly?: boolean };

function where(f: ActivityFilter): { sql: string; args: unknown[] } {
  const parts = ["at >= ?"];
  const args: unknown[] = [f.since];
  if (f.email) (parts.push("email = ?"), args.push(f.email));
  if (f.appId === "none") parts.push("app_id IS NULL");
  else if (f.appId) (parts.push("app_id = ?"), args.push(f.appId));
  if (f.model) (parts.push("model = ?"), args.push(f.model));
  if (f.errorsOnly) parts.push("status >= 400");
  return { sql: parts.join(" AND "), args };
}

export type Totals = { calls: number; errors: number; refused: number; tokens_in: number; tokens_out: number; avg_ms: number | null };
export type Group = { key: string | null; calls: number; errors: number; tokens: number; avg_ms: number | null };
export type LogRow = {
  at: string;
  email: string;
  app_id: string | null;
  source: string;
  model: string;
  served_by: string | null;
  status: number;
  ms: number;
  tokens_in: number;
  tokens_out: number;
  error: string | null;
  tries: string | null;
};

export async function activity(db: D1Database, f: ActivityFilter) {
  const w = where(f);
  const totals = await db
    .prepare(
      `SELECT COUNT(*) AS calls, SUM(status >= 400) AS errors, SUM(ms = 0 AND status >= 400) AS refused,
         COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out,
         AVG(CASE WHEN ms > 0 THEN ms END) AS avg_ms
       FROM request_log WHERE ${w.sql}`,
    )
    .bind(...w.args)
    .first<Totals>();
  const timed = await db.prepare(`SELECT COUNT(*) AS n FROM request_log WHERE ${w.sql} AND ms > 0`).bind(...w.args).first<{ n: number }>();
  const pct = async (p: number): Promise<number | null> => {
    const n = timed?.n ?? 0;
    if (!n) return null;
    const row = await db
      .prepare(`SELECT ms FROM request_log WHERE ${w.sql} AND ms > 0 ORDER BY ms LIMIT 1 OFFSET ?`)
      .bind(...w.args, Math.min(n - 1, Math.floor(n * p)))
      .first<{ ms: number }>();
    return row?.ms ?? null;
  };
  const group = async (col: string): Promise<Group[]> => {
    const { results } = await db
      .prepare(
        `SELECT ${col} AS key, COUNT(*) AS calls, SUM(status >= 400) AS errors, COALESCE(SUM(tokens_in + tokens_out), 0) AS tokens,
           AVG(CASE WHEN ms > 0 THEN ms END) AS avg_ms
         FROM request_log WHERE ${w.sql} GROUP BY ${col} ORDER BY calls DESC LIMIT 20`,
      )
      .bind(...w.args)
      .all<Group>();
    return results;
  };
  const { results: daily } = await db
    .prepare(`SELECT substr(at, 1, 10) AS day, COUNT(*) AS calls, SUM(status >= 400) AS errors FROM request_log WHERE ${w.sql} GROUP BY day ORDER BY day`)
    .bind(...w.args)
    .all<{ day: string; calls: number; errors: number }>();
  const { results: recent } = await db
    .prepare(
      `SELECT at, email, app_id, source, model, served_by, status, ms, tokens_in, tokens_out, error, tries FROM request_log
       WHERE ${w.sql} ORDER BY id DESC LIMIT 50`,
    )
    .bind(...w.args)
    .all<LogRow>();
  // Nebius is the one provider that costs money (promo credit, then the card): price its tokens for the cost tile.
  const { results: nebius } = await db
    .prepare(
      `SELECT served_by, COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out FROM request_log
       WHERE ${w.sql} AND served_by LIKE 'custom-nebius/%' GROUP BY served_by`,
    )
    .bind(...w.args)
    .all<{ served_by: string; tokens_in: number; tokens_out: number }>();
  const nebiusUsd = nebius.reduce((sum, r) => sum + estimateNebiusUsd(r.served_by.slice("custom-nebius/".length), r.tokens_in, r.tokens_out), 0);
  return {
    nebiusUsd,
    totals: {
      calls: totals?.calls ?? 0,
      errors: totals?.errors ?? 0,
      refused: totals?.refused ?? 0,
      tokens_in: totals?.tokens_in ?? 0,
      tokens_out: totals?.tokens_out ?? 0,
      avg_ms: totals?.avg_ms ?? null,
    },
    p50: await pct(0.5),
    p95: await pct(0.95),
    byModel: await group("model"),
    byServed: await group("served_by"),
    byApp: await group("app_id"),
    byUser: await group("email"),
    byError: (await group("error")).filter((g) => g.key),
    byJob: (await group("job")).filter((g) => g.key),
    daily,
    recent,
  };
}

export type Activity = Awaited<ReturnType<typeof activity>>;

/** Every call since `since`, for the provider health strip (src/health.ts). Capped so a busy day can't slow the page. */
export async function healthRows(db: D1Database, since: string): Promise<HealthRow[]> {
  const { results } = await db
    .prepare(`SELECT at, model, served_by, status, ms, tokens_in, tokens_out, error FROM request_log WHERE at >= ? ORDER BY id DESC LIMIT 5000`)
    .bind(since)
    .all<HealthRow>();
  return results;
}
