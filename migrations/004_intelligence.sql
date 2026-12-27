CREATE TABLE article_analysis (
  article_id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  reasons TEXT NOT NULL CHECK(json_valid(reasons)),
  duplicate_of INTEGER REFERENCES articles(id),
  ai_summary TEXT,
  summary_model TEXT,
  content_hash TEXT,
  analyzed_at TEXT NOT NULL
) STRICT;
CREATE INDEX analysis_score_idx ON article_analysis(score DESC);
CREATE TABLE digest_runs (
  id INTEGER PRIMARY KEY,
  cycle_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('pending','sending','sent','failed','unknown','blocked')),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  created_at TEXT NOT NULL,
  sent_at TEXT,
  error TEXT,
  message_id TEXT
) STRICT;
