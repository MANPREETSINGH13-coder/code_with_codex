import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const defaultDatabasePath = resolve(root, 'data', 'news-radar.sqlite');
const migrations = [
  { version: 1, sql: new URL('../migrations/001_initial.sql', import.meta.url) },
  { version: 2, sql: new URL('../migrations/002_rss_sources.sql', import.meta.url) },
  { version: 3, sql: new URL('../migrations/003_scheduler.sql', import.meta.url) },
  { version: 4, sql: new URL('../migrations/004_intelligence.sql', import.meta.url) }
];

export function openDatabase(path = defaultDatabasePath) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  for (const migration of migrations) {
    if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(migration.version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(readFileSync(migration.sql, 'utf8'));
      if (migration.version === 1) {
      const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
      const defaults = {
        interval_minutes: 120,
        news_window_hours: 24,
        timezone: 'Asia/Kolkata',
        scheduler_enabled: true,
        next_run_at: null,
        keywords: ['SaaS', 'software', 'AI tools', 'cloud', 'developer tools', 'cybersecurity', 'healthtech']
      };
      for (const [key, value] of Object.entries(defaults)) put.run(key, JSON.stringify(value));
      db.prepare('INSERT INTO sources (name, provider_type, enabled) VALUES (?, ?, ?)') 
        .run('Claude Web Search', 'anthropic_web_search', 1);
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)') 
        .run(migration.version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export function readSettings(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all()
    .map(row => [row.key, JSON.parse(row.value)]));
}

export function getCounts(db) {
  return {
    articles: db.prepare('SELECT count(*) AS n FROM articles').get().n,
    sources: db.prepare('SELECT count(*) AS n FROM sources WHERE enabled = 1').get().n,
    runs: db.prepare('SELECT count(*) AS n FROM scheduler_runs').get().n,
    schemaVersion: db.prepare('SELECT max(version) AS n FROM schema_migrations').get().n
  };
}
