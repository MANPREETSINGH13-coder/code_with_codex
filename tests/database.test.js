import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, migrate, readSettings, getCounts } from '../src/database.js';

test('initial migration creates schema and defaults', () => {
  const db = openDatabase(':memory:');
  try {
    assert.deepEqual(getCounts(db), { articles: 0, sources: 5, runs: 0, schemaVersion: 4 });
    assert.equal(readSettings(db).interval_minutes, 120);
    assert.equal(readSettings(db).news_window_hours, 24);
    assert.equal(readSettings(db).timezone, 'Asia/Kolkata');
  } finally { db.close(); }
});

test('migrations can be run repeatedly without duplicate seeds', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db); migrate(db);
    assert.equal(getCounts(db).sources, 5);
    assert.equal(db.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, 4);
  } finally { db.close(); }
});

test('foreign keys and unique URLs are enforced', () => {
  const db = openDatabase(':memory:');
  try {
    const insert = db.prepare('INSERT INTO articles (source_id,publisher_name,title,canonical_url,category,collected_at) VALUES (?,?,?,?,?,?)');
    const now = new Date().toISOString();
    assert.throws(() => insert.run(999, 'Publisher', 'Title', 'https://example.com/a', 'SaaS', now));
    insert.run(1, 'Publisher', 'Title', 'https://example.com/a', 'SaaS', now);
    assert.throws(() => insert.run(1, 'Publisher', 'Other', 'https://example.com/a', 'SaaS', now));
    assert.throws(() => insert.run(1, 'Publisher', 'Bad', 'javascript:alert(1)', 'SaaS', now));
  } finally { db.close(); }
});

test('verified dates require evidence', () => {
  const db = openDatabase(':memory:');
  try {
    assert.throws(() => db.prepare('INSERT INTO articles (source_id,publisher_name,title,canonical_url,category,collected_at,date_verified) VALUES (1,?,?,?,?,?,1)')
      .run('Publisher', 'Title', 'https://example.com/a', 'SaaS', new Date().toISOString()));
  } finally { db.close(); }
});

test('settings reject invalid JSON', () => {
  const db = openDatabase(':memory:');
  try { assert.throws(() => db.prepare('INSERT INTO settings VALUES (?,?)').run('invalid', 'not json')); }
  finally { db.close(); }
});

test('file database persists across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'news-radar-test-'));
  try {
    const path = join(dir, 'test.sqlite');
    let db = openDatabase(path);
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('60', 'interval_minutes');
    db.close();
    db = openDatabase(path);
    try { assert.equal(readSettings(db).interval_minutes, 60); }
    finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
