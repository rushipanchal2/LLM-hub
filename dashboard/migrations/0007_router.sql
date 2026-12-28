-- The hub picks the provider for each call itself (src/router.ts), so it has to know how much of each free limit is
-- used and which provider is resting. Counters only: no prompt, answer or person is stored here.

-- Calls and tokens per provider model and UTC hour (2026-12-28T03). Kept 3 days.
CREATE TABLE model_hours (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  hour TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, model, hour)
);

-- What the router knows about each provider model right now.
CREATE TABLE model_state (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  minute TEXT,                                 -- the UTC minute the two counts below are for
  minute_calls INTEGER NOT NULL DEFAULT 0,
  minute_tokens INTEGER NOT NULL DEFAULT 0,
  rest_until TEXT,                             -- not tried before this time unless nothing else is left
  rest_reason TEXT,
  streak INTEGER NOT NULL DEFAULT 0,           -- failures in a row
  last_ok_at TEXT,
  last_error_at TEXT,
  last_status INTEGER,
  last_error TEXT,                             -- a short reason in the hub's own words, never the provider's text
  PRIMARY KEY (provider, model)
);

-- Which providers a call tried before the one that answered, e.g. "groq/openai/gpt-oss-120b 429 > ...".
ALTER TABLE request_log ADD COLUMN tries TEXT;
