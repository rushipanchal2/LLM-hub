-- Background jobs: an app hands the hub a batch of chat calls (POST /v1/jobs), the hub works through them in the
-- background within the free limits, and the app collects the answers later (GET /v1/jobs/<id>).
-- Unlike the call log, these rows hold text: each call's request until it has run, and its answer until the app
-- deletes the job or it is a day old (the Worker's 10-minute cron deletes it). hub-private is never allowed here.

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,                         -- the person the calls count against (an app key's owner)
  app_id TEXT,                                 -- the app whose key sent it, or null for a personal key
  key_id TEXT,
  name TEXT,                                   -- what the job is for, as the app names it (logged as X-Hub-Job)
  model TEXT NOT NULL,                         -- the hub route every call uses
  status TEXT NOT NULL DEFAULT 'queued',       -- queued | running | done | failed | cancelled
  total INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cache_ttl INTEGER,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  expires_at TEXT NOT NULL                     -- answers are deleted after this (a day after the job ends)
);
CREATE INDEX jobs_email ON jobs(email, created_at);
CREATE INDEX jobs_app ON jobs(app_id, created_at);
CREATE INDEX jobs_expires ON jobs(expires_at);

CREATE TABLE job_calls (
  id TEXT PRIMARY KEY,                         -- job id + ':' + position
  job_id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  ref TEXT,                                    -- the app's own id for this call (e.g. a news item id)
  status TEXT NOT NULL DEFAULT 'queued',       -- queued | running | done | failed | cancelled
  request TEXT,                                -- the chat request as JSON; cleared once the call has run
  answer TEXT,                                 -- the answer as JSON (message, usage, model); cleared with the job
  error TEXT,
  http_status INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,                   -- not before this time (backs off after rate limits, waits for a new day)
  lease_until TEXT,                            -- while running: another worker may take it after this
  served_by TEXT,
  ms INTEGER,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  finished_at TEXT
);
CREATE INDEX job_calls_job ON job_calls(job_id, pos);
CREATE INDEX job_calls_due ON job_calls(status, next_try_at);
