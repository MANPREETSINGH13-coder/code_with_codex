UPDATE sources SET enabled = 0, last_error = 'Awaiting a valid Anthropic key and Web Search integration'
WHERE provider_type = 'anthropic_web_search';
INSERT INTO sources (name, provider_type, feed_url, enabled) VALUES
 ('SaaStr', 'rss', 'https://www.saastr.com/feed/', 1),
 ('GitHub Changelog', 'rss', 'https://github.blog/changelog/feed/', 1),
 ('InfoQ', 'rss', 'https://www.infoq.com/feed/', 1),
 ('Cloudflare Blog', 'rss', 'https://blog.cloudflare.com/rss/', 1),
 ('BleepingComputer', 'rss', 'https://www.bleepingcomputer.com/feed/', 1);
CREATE UNIQUE INDEX one_running_collection ON scheduler_runs(status) WHERE status = 'running';
