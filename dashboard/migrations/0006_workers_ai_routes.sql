-- Workers AI models on the same Cloudflare account (added 2026-12-24): tool steps, the hardest agent steps, and
-- embeddings. All three share the account's 10,000 free Workers AI neurons a day; on the Workers Free plan calls past
-- that fail until 00:00 UTC and nothing is charged. hub-tools and hub-reason are gateway routes (cloudflare.yaml);
-- hub-embed is served by POST /v1/embeddings (src/cloudflare.ts EMBED_MODELS). INSERT OR IGNORE: production already
-- has the first two rows, added by hand when the routes went live.
INSERT OR IGNORE INTO routes (name, private, label, added_by, added_at) VALUES
  ('hub-tools', 0, 'tool steps and checklists (Granite 4.0 Micro on Workers AI, then Groq)', 'setup', '2026-12-24T18:49:36Z'),
  ('hub-reason', 0, 'hardest agent steps (GLM-4.7-Flash on Workers AI, then Groq and Gemini)', 'setup', '2026-12-24T18:51:58Z'),
  ('hub-embed', 0, 'embeddings for search (Qwen3 Embedding 0.6B on Workers AI, 1024 numbers), POST /v1/embeddings', 'setup', '2026-12-24T19:00:00Z');
