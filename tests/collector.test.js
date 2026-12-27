import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/database.js';
import { canonicalArticleUrl, normalizeItem, fetchFeed, collectNews, CollectionBusyError } from '../src/collector.js';
import { createApp } from '../src/server.js';

const source = { id: 2, name: 'SaaStr', feed_url: 'https://www.saastr.com/feed/' };
const now = new Date('2026-12-27T06:00:00Z');
const item = { title: 'SaaS &amp; cloud', link: 'https://www.saastr.com/news-story/?utm_source=feed&amp;x=1',
  pubDate: 'Sat, 26 Dec 2026 18:00:00 +0000', description: '<p>New release</p>' };
const xml = '<rss><channel><item><title>Release</title><link>https://www.saastr.com/release/</link><pubDate>Sat, 26 Dec 2026 18:00:00 +0000</pubDate></item></channel></rss>';

test('canonical URLs strip tracking and fragments, reject unsafe destinations', () => {
  const hosts = ['www.saastr.com'];
  assert.equal(canonicalArticleUrl(item.link + '#top', hosts), 'https://www.saastr.com/news-story/?x=1');
  for (const url of ['javascript:alert(1)', 'http://www.saastr.com/a', 'https://evil.example/a',
    'https://www.saastr.com/', 'https://www.saastr.com/feed/', 'https://user@www.saastr.com/a']) {
    assert.equal(canonicalArticleUrl(url, hosts), null, url);
  }
});

test('normalization uses publisher date and plain text', () => {
  const result = normalizeItem(item, source, now);
  assert.equal(result.title, 'SaaS & cloud');
  assert.equal(result.summary, 'New release');
  assert.equal(result.publishedAt, '2026-12-26T18:00:00.000Z');
  assert.equal(JSON.parse(result.evidence).type, 'publisher_feed');
});

test('rejects stale, future, undated and timezone-less items', () => {
  for (const pubDate of ['2026-12-26T05:59:59Z', '2026-12-27T06:00:01Z', '', 'invalid', '2026-12-27T01:00:00']) {
    assert.equal(normalizeItem({ ...item, pubDate }, source, now), null, pubDate);
  }
  assert.ok(normalizeItem({ ...item, pubDate: '2026-12-26T06:00:00Z' }, source, now));
});

test('rejects unapproved feed URLs and redirects', async () => {
  await assert.rejects(fetchFeed({ ...source, feed_url: 'https://127.0.0.1/feed' }), /approved/);
  await assert.rejects(fetchFeed(source, { fetchImpl: async () => new Response(null, {
    status: 302, headers: { location: 'https://127.0.0.1/private' }
  }) }), /redirect/);
});

test('fetch errors and oversized feeds are reported', async () => {
  await assert.rejects(fetchFeed(source, { fetchImpl: async () => new Response('', { status: 429 }) }), /429/);
  await assert.rejects(fetchFeed(source, { fetchImpl: async () => new Response('x'.repeat(1000001)) }), /size/);
});

test('collection persists articles, deduplicates and records runs', async () => {
  const db = openDatabase(':memory:');
  db.exec("UPDATE sources SET enabled=0 WHERE name != 'SaaStr'");
  const options = { now: () => now, fetchImpl: async () => new Response(xml) };
  try {
    const first = await collectNews(db, options);
    const second = await collectNews(db, options);
    assert.equal(first.status, 'success');
    assert.equal(first.inserted, 1);
    assert.equal(second.inserted, 0);
    assert.equal(second.duplicates, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM articles').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM scheduler_runs').get().n, 2);
  } finally { db.close(); }
});

test('partial and complete source failures are recorded', async () => {
  const db = openDatabase(':memory:');
  try {
    const result = await collectNews(db, { now: () => now, fetchImpl: async url =>
      url.includes('saastr.com') ? new Response(xml) : new Response('', { status: 503 }) });
    assert.equal(result.status, 'partial');
    assert.equal(result.sourcesSucceeded, 1);
    assert.equal(result.errors.length, 4);
    const failed = await collectNews(db, { now: () => now, fetchImpl: async () => new Response('', { status: 429 }) });
    assert.equal(failed.status, 'failed');
    assert.equal(db.prepare("SELECT count(*) AS n FROM sources WHERE last_error IS NOT NULL AND enabled=1").get().n, 5);
  } finally { db.close(); }
});

test('overlapping collection is rejected', async () => {
  const db = openDatabase(':memory:');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = collectNews(db, { now: () => now, fetchImpl: async () => { await gate; return new Response(xml); } });
  try {
    await assert.rejects(collectNews(db, { now: () => now }), CollectionBusyError);
  } finally { release(); await first; db.close(); }
});

test('manual collection endpoint stores and serves an article', async () => {
  const db = openDatabase(':memory:');
  db.exec("UPDATE sources SET enabled=0 WHERE name != 'SaaStr'");
  const currentXml = xml.replace('Sat, 26 Dec 2026 18:00:00 +0000', new Date().toUTCString());
  const server = createApp(db, { fetchImpl: async () => new Response(currentXml) });
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + '/api/collect', { method: 'POST', headers: { 'X-News-Radar': '1' } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).inserted, 1);
    const feed = await (await fetch(base + '/api/articles')).json();
    assert.equal(feed.articles[0].url, 'https://www.saastr.com/release/');
  } finally { await new Promise(resolve => server.close(resolve)); db.close(); }
});
