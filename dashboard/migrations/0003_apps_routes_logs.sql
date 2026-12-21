-- Growth: apps with their own keys and limits, model routes an admin can add, a per-call log for the Activity page,
-- and provider rows an admin can add on the Platforms page.

-- An app is anything that calls the hub on its own: AI Academy, a prototype, a script. It belongs to one person,
-- has its own daily limit, may be limited to some models, and holds its own keys.
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,                         -- users.email
  description TEXT,
  daily_requests INTEGER NOT NULL DEFAULT 500, -- the owner's own daily limit still applies on top
  models TEXT NOT NULL DEFAULT '',             -- comma separated route names; empty means every route the owner may use
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX apps_owner ON apps(owner);

ALTER TABLE api_keys ADD COLUMN app_id TEXT;   -- null: a personal key
CREATE INDEX api_keys_app ON api_keys(app_id);

CREATE TABLE app_usage (
  app_id TEXT NOT NULL,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, day)
);

-- Model names the dashboard passes to the gateway as dynamic/<name>. The route itself (which providers, in what
-- order) lives in the gateway; adding a row here makes a route the gateway already has callable through the hub.
CREATE TABLE routes (
  name TEXT PRIMARY KEY,
  private INTEGER NOT NULL DEFAULT 0,          -- 1: on llm-hub-private, only for people with private access
  label TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  added_by TEXT,
  added_at TEXT NOT NULL
);
INSERT INTO routes (name, private, label, added_by, added_at) VALUES
  ('hub-fast', 0, 'short summaries, scoring', 'setup', '2026-12-22T00:00:00Z'),
  ('hub-json', 0, 'answers that must be one JSON object', 'setup', '2026-12-22T00:00:00Z'),
  ('hub-long', 0, 'long drafts, long context', 'setup', '2026-12-22T00:00:00Z'),
  ('hub-private', 1, 'personal data: Groq and Cerebras only, no logs', 'setup', '2026-12-22T00:00:00Z');

-- One row per call through the dashboard (API keys, app keys, playground, self checks). No prompt or answer text.
-- Kept 30 days; the Worker's daily cron deletes older rows.
CREATE TABLE request_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  email TEXT NOT NULL,
  app_id TEXT,
  key_id TEXT,
  source TEXT NOT NULL,                        -- api | playground | selfcheck
  model TEXT NOT NULL,                         -- the hub route asked for
  served_by TEXT,                              -- the model the gateway said answered
  status INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  error TEXT,                                  -- error type, e.g. daily_limit, model_not_allowed, gateway_error
  stream INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX request_log_at ON request_log(at);
CREATE INDEX request_log_email_at ON request_log(email, at);
CREATE INDEX request_log_app_at ON request_log(app_id, at);

-- Provider rows an admin adds for a new platform (the built-in ones are in src/limits.ts).
ALTER TABLE limit_overrides ADD COLUMN routes TEXT;
ALTER TABLE limit_overrides ADD COLUMN console TEXT;
ALTER TABLE limit_overrides ADD COLUMN extra INTEGER NOT NULL DEFAULT 0;
