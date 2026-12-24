# Background jobs (added 2026-12-24)

Asked for by Rishi on 2026-12-24: make the hub a better service for AI Academy, starting with "Background content
jobs". An app hands the hub a batch of chat calls and collects the answers later, instead of keeping a GitHub Actions
job open while the hub works through free-tier limits, rate limits and fallbacks.

## Why

AI Academy's content work (news summaries, social drafts, video scripts, course drafts) runs in GitHub Actions and
waits for every model call. A slow provider or a rate limit keeps the runner busy, and every waiting minute counts
against GitHub's free minutes, which shrink to 2,000 a month if the academy repo goes private. With a job:

1. The Actions run sends the batch to the hub in one request (a second or two) and saves the job id.
2. The hub runs the calls in the background, one after another, waiting and retrying when a provider says "slow
   down".
3. The next scheduled run (15 minutes or an hour later) reads the answers, saves them, and deletes the job.

Live features don't go through jobs: the instant tutor and help desk keep calling `/v1/chat/completions` (and
`hub-private`) directly, and jobs leave them part of each day's calls (below).

## How it works

```
app ──POST /v1/jobs (up to 100 calls)──▶ dashboard Worker ──▶ D1: jobs + job_calls (the source of truth)
                                              │
                                              └─▶ Cloudflare Queue llm-hub-jobs: one message per call
queue consumer (5 calls a batch, one batch at a time) ─┐
cron every 10 minutes (10 calls, also catches up) ─────┴─▶ run a call: same path as any API call
                                                            (limits, gateway, call log with source "job")
app ──GET /v1/jobs/<id>──▶ progress and answers ──DELETE──▶ gone
```

- **Same rules as any call.** Each call goes through the dashboard's normal path: the person's and the app's daily
  limits, the app's model list, the gateway with the server's token, the call log (as source `job`, with the job's
  name as its job tag, so Activity splits it out). Only `max_tokens`, `temperature`, `top_p`, `seed`, `stop`,
  `response_format`, `frequency_penalty` and `presence_penalty` are passed on; streaming and tools are not.
- **Live calls come first.** Background calls stop once the person or the app has used `BACKGROUND_SHARE` (70%) of
  today's calls; the waiting calls carry on after 00:00 UTC. With the AI Academy app at 500 calls a day, jobs use at
  most 350 and the tutor always has 150. Change the share in `wrangler.jsonc` (`vars`).
- **Rate limits wait.** A call that gets 429 or a 5xx waits 1, 2, 4, then 8 minutes and tries again, up to 5 tries.
  A call refused by the hub's own daily limit waits for the next UTC day without using up a try.
- **Runs once.** A call is claimed in D1 (with a 5-minute lease) before it runs, so a queue message delivered twice,
  or the queue and the cron reaching the same call, runs it once.
- **No `hub-private`.** Jobs keep each request until it has run and each answer until it's collected. The private
  route promises not to keep anything, so it's refused here (HTTP 400 `private_not_allowed`).
- **Kept a day.** Requests are deleted as soon as each call has run. Answers are deleted when the app deletes the job,
  or a day after the job ends, whichever is first; a job that never ends is deleted after 3 days. The Jobs page shows
  progress and timings but never the text.
- **Limits:** 100 calls a job, 512 KB a request, 20 open jobs a person, answers cut at 32,000 characters (marked
  `truncated`).

### What the free plan covers

| Piece | Free amount (Cloudflare's pages, read 2026-12-24) | What it means here |
|---|---|---|
| Queues | 10,000 operations a day per account; about 3 per message (write, read, delete); messages kept 24 hours | about 3,000 calls a day, far more than the free model tiers give |
| Cron triggers | 5 per account | this makes 3 (dashboard daily clean-up, this 10-minute sweep, ai-academy-clock) |
| Workers | 100,000 requests a day, 10 ms CPU and 50 outside requests per run; queue consumers and crons may run 15 minutes | 5 calls per queue batch, 10 per cron run |
| D1 | 5 million rows read and 100,000 written a day | a call writes about 15 rows, counting index rows: room for about 6,000 calls a day alongside the rest of the dashboard |

Without the queue, the cron alone runs 10 calls every 10 minutes (up to 1,440 a day).

## The API

All with a hub key (`Authorization: Bearer hubk_...`) at `https://llm-hub-dashboard.sagebold99.workers.dev/v1`.
An app key sees only its own app's jobs; a personal key sees all of its person's.

| Call | Does |
|---|---|
| `POST /v1/jobs` | submits a job; answers `202` with its id |
| `GET /v1/jobs/<id>` | progress, and for each call that has run, its answer; add `?calls=0` for progress only |
| `GET /v1/jobs` | your 50 most recent jobs, without answers |
| `POST /v1/jobs/<id>/cancel` | calls that haven't started are dropped; running ones finish |
| `DELETE /v1/jobs/<id>` | deletes the job and every stored request and answer now |

```bash
curl -s https://llm-hub-dashboard.sagebold99.workers.dev/v1/jobs \
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "summarise",
    "model": "hub-json",
    "params": {"max_tokens": 800, "temperature": 0, "response_format": {"type": "json_object"}},
    "cache_ttl": 3600,
    "calls": [
      {"ref": "news-42", "messages": [{"role": "system", "content": "..."}, {"role": "user", "content": "..."}]},
      {"ref": "news-43", "messages": [{"role": "user", "content": "..."}], "params": {"max_tokens": 400}}
    ]
  }'
# {"id":"job_...","status":"queued","total":2,"waiting":2,"poll":"/v1/jobs/job_...","runs_by":"queue",...}
```

`name` is the job tag (like `X-Hub-Job`), `params` apply to every call and a call's own `params` override them,
`ref` is your own id for each call, and `cache_ttl` lets repeats come from the gateway's cache.

```bash
curl -s https://llm-hub-dashboard.sagebold99.workers.dev/v1/jobs/job_... -H "Authorization: Bearer $HUB_KEY"
```

```json
{
  "id": "job_...", "status": "running", "total": 2, "done": 1, "failed": 0, "waiting": 1,
  "answers_kept_until": "2026-12-28T10:00:00.000Z",
  "calls": [
    {"ref": "news-42", "status": "done", "content": "{\"summary\": \"...\"}", "finish_reason": "stop",
     "usage": {"prompt_tokens": 512, "completion_tokens": 180}, "error": null, "attempts": 1},
    {"ref": "news-43", "status": "queued", "content": null, "error": "rate_limited", "attempts": 1,
     "next_try_at": "2026-12-24T10:04:00.000Z"}
  ]
}
```

A job's `status` is `queued`, `running`, `done` (every call ended, some may have failed), `failed` (every call
failed) or `cancelled`. A call's is the same, without `running` once it ends.

From TypeScript, the shared client (`clients/typescript/hub.ts`) has `submitJob`, `getJob` and `deleteJob`; set
`HUB_URL` to the dashboard's `/v1` address and `HUB_KEY` to a `hubk_` key.

## Using it from AI Academy (next step, in the academy repo)

Nothing in AI Academy changes until its content worker is switched over. The plan for that change:

1. Give content work its own app on the dashboard (`AI Academy content`: `hub-fast`, `hub-json`, `hub-long`),
   as the academy's `docs/llm-hub.md` ("Two keys") already says, and keep `AI Academy` for `hub-private` only.
2. In `services/content`, the batch jobs (news summaries, brand drafts, video scripts, course drafts) submit one job
   per run and store the job id with the items it covers; the next run collects finished answers, runs the same
   schema checks as today, saves them, and deletes the job. A call that failed is sent again in the next job.
3. Live paths (instant tutor, help desk, quality checks on learners' words) stay as direct calls on `hub-private`.

## Setting it up (after this is merged)

1. **Make the queue** (free) in the sagebold99 Cloudflare account: `cd dashboard && npx wrangler queues create
   llm-hub-jobs`. The deploy fails until it exists, because `wrangler.jsonc` binds it. (To run without a queue,
   remove the `queues` block; the 10-minute cron then runs the calls.)
2. **Add the tables:** `npx wrangler d1 migrations apply llm-hub-dashboard --remote` (adds `0005_jobs.sql`).
3. **Deploy:** `npx wrangler deploy`. Then the dashboard's new **Jobs** page (under Watch) shows "Calls run from the
   hub's queue".
4. **Try it:** send the curl above with a key from Apps, wait a minute, read it back.
