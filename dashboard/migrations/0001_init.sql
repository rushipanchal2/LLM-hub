-- LLM hub dashboard: who may sign in, their personal hub keys, what they used, and provider limits you edited.

CREATE TABLE users (
  email TEXT PRIMARY KEY,                       -- lower case Google account email
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  daily_requests INTEGER NOT NULL DEFAULT 200,  -- calls a day through this dashboard (keys + playground)
  private_access INTEGER NOT NULL DEFAULT 0,    -- 1: may call hub-private (resumes, personal data)
  disabled INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  added_at TEXT NOT NULL
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,                         -- first characters, to tell keys apart; the key itself is never stored
  hash TEXT NOT NULL UNIQUE,                    -- SHA-256 of the key
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX api_keys_email ON api_keys(email);

CREATE TABLE usage (
  email TEXT NOT NULL,
  day TEXT NOT NULL,                            -- UTC date, YYYY-MM-DD
  requests INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (email, day)
);

CREATE TABLE limit_overrides (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  rpm INTEGER, rpd INTEGER, tpm INTEGER, tpd INTEGER,
  note TEXT,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider, model)
);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
