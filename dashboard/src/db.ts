// Everything the dashboard keeps in D1: users, personal hub keys, daily usage, edited provider limits, an audit log.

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

/** Removes a user and their keys. Their usage rows stay, for the record. */
export async function removeUser(db: D1Database, actor: string, email: string): Promise<"removed" | "missing" | "last-admin"> {
  const current = await getUser(db, email);
  if (!current) return "missing";
  if (current.role === "admin" && !current.disabled && (await adminCount(db)) <= 1) return "last-admin";
  await db.batch([
    db.prepare("DELETE FROM api_keys WHERE email = ?").bind(email),
    db.prepare("DELETE FROM users WHERE email = ?").bind(email),
  ]);
  await audit(db, actor, "user.remove", email);
  return "removed";
}

export async function listKeys(db: D1Database, email: string): Promise<ApiKey[]> {
  const { results } = await db
    .prepare("SELECT id, email, name, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE email = ? ORDER BY created_at DESC")
    .bind(email)
    .all<ApiKey>();
  return results;
}

/** Makes a key and returns it once; only its SHA-256 is stored. */
export async function createKey(db: D1Database, email: string, name: string): Promise<{ key: string } | { error: string }> {
  const active = await db
    .prepare("SELECT COUNT(*) AS n FROM api_keys WHERE email = ? AND revoked_at IS NULL")
    .bind(email)
    .first<{ n: number }>();
  if ((active?.n ?? 0) >= MAX_KEYS_PER_USER) return { error: `You already have ${MAX_KEYS_PER_USER} keys. Revoke one first.` };
  const key = KEY_PREFIX + randomToken(24);
  await db
    .prepare("INSERT INTO api_keys (id, email, name, prefix, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(randomToken(9), email, name, key.slice(0, KEY_PREFIX.length + 6), await sha256Hex(key), nowIso())
    .run();
  await audit(db, email, "key.create", name);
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

/** The user behind a key, if the key is live and the user may still use the hub. */
export async function userForKey(db: D1Database, key: string): Promise<User | null> {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const hash = await sha256Hex(key);
  const row = await db
    .prepare(
      `SELECT u.*, k.id AS key_id FROM api_keys k JOIN users u ON u.email = k.email
       WHERE k.hash = ? AND k.revoked_at IS NULL AND u.disabled = 0`,
    )
    .bind(hash)
    .first<User & { key_id: string }>();
  if (!row) return null;
  await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(nowIso(), row.key_id).run();
  const { key_id: _drop, ...user } = row;
  return user;
}

export async function usageToday(db: D1Database, email: string): Promise<Usage> {
  const row = await db
    .prepare("SELECT requests, tokens_in, tokens_out, errors FROM usage WHERE email = ? AND day = ?")
    .bind(email, utcDay())
    .first<Usage>();
  return row ?? { requests: 0, tokens_in: 0, tokens_out: 0, errors: 0 };
}

export async function recordUsage(db: D1Database, email: string, u: { tokens_in: number; tokens_out: number; error: boolean }) {
  await db
    .prepare(
      `INSERT INTO usage (email, day, requests, tokens_in, tokens_out, errors) VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT (email, day) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in,
         tokens_out = tokens_out + excluded.tokens_out, errors = errors + excluded.errors`,
    )
    .bind(email, utcDay(), u.tokens_in, u.tokens_out, u.error ? 1 : 0)
    .run();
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
};

export async function listLimitOverrides(db: D1Database): Promise<LimitOverride[]> {
  const { results } = await db.prepare("SELECT * FROM limit_overrides").all<LimitOverride>();
  return results;
}

export async function saveLimitOverride(db: D1Database, actor: string, o: Omit<LimitOverride, "updated_by" | "updated_at">) {
  await db
    .prepare(
      `INSERT INTO limit_overrides (provider, model, rpm, rpd, tpm, tpd, note, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, model) DO UPDATE SET rpm = excluded.rpm, rpd = excluded.rpd, tpm = excluded.tpm,
         tpd = excluded.tpd, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(o.provider, o.model, o.rpm, o.rpd, o.tpm, o.tpd, o.note, actor, nowIso())
    .run();
  await audit(db, actor, "limits.edit", `${o.provider}/${o.model}: rpm ${o.rpm} rpd ${o.rpd} tpm ${o.tpm} tpd ${o.tpd}`);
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
