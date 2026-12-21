-- When each person last signed in, so admins can see who is using the dashboard.
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
