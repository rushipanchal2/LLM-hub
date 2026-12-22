-- The job an app names for each call (X-Hub-Job header, e.g. "course-draft"), so Activity can split calls by job.
ALTER TABLE request_log ADD COLUMN job TEXT;
