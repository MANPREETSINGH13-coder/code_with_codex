CREATE TABLE sources (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL CHECK(provider_type IN ('anthropic_web_search', 'rss')),
  feed_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  last_success_at TEXT,
  last_error TEXT
) STRICT;

CREATE TABLE scheduler_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'success', 'partial', 'failed', 'interrupted')),
  articles_found INTEGER NOT NULL DEFAULT 0 CHECK(articles_found >= 0),
  articles_inserted INTEGER NOT NULL DEFAULT 0 CHECK(articles_inserted >= 0),
  duplicates_skipped INTEGER NOT NULL DEFAULT 0 CHECK(duplicates_skipped >= 0),
  error_message TEXT
) STRICT;

CREATE TABLE articles (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id),
  publisher_name TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) > 0),
  canonical_url TEXT NOT NULL UNIQUE CHECK(canonical_url LIKE 'https://%' OR canonical_url LIKE 'http://%'),
  summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  published_at TEXT,
  publication_evidence TEXT,
  date_verified INTEGER NOT NULL DEFAULT 0 CHECK(date_verified IN (0, 1)),
  collected_at TEXT NOT NULL,
  updated_at TEXT,
  CHECK(date_verified = 0 OR (published_at IS NOT NULL AND publication_evidence IS NOT NULL))
) STRICT;

CREATE INDEX articles_published_idx ON articles(published_at);
CREATE INDEX articles_category_idx ON articles(category);
CREATE INDEX scheduler_runs_started_idx ON scheduler_runs(started_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;
