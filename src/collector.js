import { parseFeedXml } from './rss-parser.js';

// Only these publisher feeds and their documented redirect hosts may be fetched.
const publishers = {
  'SaaStr': { feed: 'https://www.saastr.com/feed/', hosts: ['www.saastr.com', 'saastr.com'], category: 'SaaS' },
  'GitHub Changelog': { feed: 'https://github.blog/changelog/feed/', hosts: ['github.blog', 'blog.github.com'], category: 'Developer Tools' },
  'InfoQ': { feed: 'https://www.infoq.com/feed/', hosts: ['www.infoq.com', 'infoq.com', 'feed.infoq.com'], category: 'Software' },
  'Cloudflare Blog': { feed: 'https://blog.cloudflare.com/rss/', hosts: ['blog.cloudflare.com'], category: 'Cloud' },
  'BleepingComputer': { feed: 'https://www.bleepingcomputer.com/feed/', hosts: ['www.bleepingcomputer.com', 'bleepingcomputer.com'], category: 'Cybersecurity' }
};

function decodeText(value) {
  if (typeof value !== 'string') return '';
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== '#') return named[name.toLowerCase()] ?? whole;
    const n = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : whole;
  }).trim();
}

function plainText(value, max) {
  return decodeText(decodeText(value).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').slice(0, max).trim();
}

export function canonicalArticleUrl(value, hosts) {
  try {
    const url = new URL(decodeText(value));
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname.toLowerCase())) return null;
    if (url.pathname === '/' || /\/(feed|rss|index\.xml)\/?$/i.test(url.pathname)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'mc_cid', 'mc_eid'].includes(key.toLowerCase())) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch { return null; }
}

export function normalizeItem(item, source, now = new Date()) {
  if (!item || typeof item !== 'object') return null;
  const publisher = publishers[source.name];
  if (!publisher) return null;
  const links = Array.isArray(item.link) ? item.link : [item.link];
  const link = links.find(l => typeof l === 'string' || (l && (!l['@_rel'] || l['@_rel'] === 'alternate')));
  const url = canonicalArticleUrl(typeof link === 'string' ? link : link?.['@_href'], publisher.hosts);
  const title = plainText(item.title, 300);
  const rawDate = item.pubDate ?? item.published ?? item['dc:date'];
  if (typeof rawDate !== 'string' || !url || !title) return null;
  // Reject timezone-less dates rather than guessing the publisher's timezone.
  if (!/(Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC))\s*$/i.test(rawDate)) return null;
  const date = new Date(rawDate);
  const age = now.getTime() - date.getTime();
  if (!Number.isFinite(age) || age < 0 || age > 24 * 60 * 60 * 1000) return null;
  return {
    title, url, source: source.name, category: publisher.category,
    summary: plainText(item.description ?? item.summary ?? '', 420),
    publishedAt: date.toISOString(), collectedAt: now.toISOString(),
    evidence: JSON.stringify({ type: 'publisher_feed', feedUrl: publisher.feed, timestamp: rawDate })
  };
}

export async function fetchFeed(source, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const publisher = publishers[source.name];
  if (!publisher || source.feed_url !== publisher.feed) throw new Error('Feed is not on the approved publisher list');
  let url = publisher.feed;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetchImpl(url, { signal, redirect: 'manual', headers: { 'User-Agent': 'SaaSNewsRadar/0.2 (RSS reader)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Redirect without location');
      const next = new URL(location, url);
      if (next.protocol !== 'https:' || next.username || next.password || next.port || !publisher.hosts.includes(next.hostname)) throw new Error('Unapproved feed redirect');
      url = next.href;
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error('Feed HTTP ' + response.status); }
    if (Number(response.headers.get('content-length')) > 1_000_000) {
      await response.body?.cancel(); throw new Error('Feed exceeds size limit');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1_000_000) throw new Error('Feed exceeds size limit');
      chunks.push(Buffer.from(chunk));
    }
    return parseFeedXml(Buffer.concat(chunks).toString('utf8'));
  }
  throw new Error('Too many feed redirects');
}

export class CollectionBusyError extends Error {}

export async function collectNews(db, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const started = now().toISOString();
  // A process interrupted before completion may leave a stale run.
  const stale = new Date(Date.parse(started) - 10 * 60 * 1000).toISOString();
  db.prepare("UPDATE scheduler_runs SET status='interrupted', finished_at=?, error_message='Previous run interrupted' WHERE status='running' AND started_at < ?").run(started, stale);
  let runId;
  try {
    runId = Number(db.prepare("INSERT INTO scheduler_runs (started_at,status) VALUES (?,'running')").run(started).lastInsertRowid);
  } catch (error) {
    if (db.prepare("SELECT 1 FROM scheduler_runs WHERE status='running'").get()) throw new CollectionBusyError('A collection is already running');
    throw error;
  }
  let found = 0, inserted = 0, duplicates = 0, successes = 0;
  const errors = [];
  const sources = db.prepare("SELECT * FROM sources WHERE enabled=1 AND provider_type='rss' ORDER BY id").all();
  const insert = db.prepare(`INSERT INTO articles
    (source_id,publisher_name,title,canonical_url,summary,category,published_at,publication_evidence,date_verified,collected_at)
    VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(canonical_url) DO NOTHING`);
  try {
    // Bounded publisher list, one request per source.
    await Promise.all(sources.map(async source => {
      try {
        const items = await fetchFeed(source, { fetchImpl });
        found += items.length;
        const timestamp = now();
        let sourceInserted = 0, sourceDuplicates = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const item of items) {
            const article = normalizeItem(item, source, timestamp);
            if (!article) continue;
            const result = insert.run(source.id, article.source, article.title, article.url, article.summary,
              article.category, article.publishedAt, article.evidence, article.collectedAt);
            if (result.changes) sourceInserted++; else sourceDuplicates++;
          }
          db.prepare('UPDATE sources SET last_success_at=?, last_error=NULL WHERE id=?').run(timestamp.toISOString(), source.id);
          db.exec('COMMIT');
          inserted += sourceInserted;
          duplicates += sourceDuplicates;
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        successes++;
      } catch (error) {
        const message = error.name === 'TimeoutError' ? 'Feed request timed out' : String(error.message).slice(0, 200);
        errors.push(source.name + ': ' + message);
        db.prepare('UPDATE sources SET last_error=? WHERE id=?').run(message, source.id);
      }
    }));
  } finally {
    const status = successes === 0 ? 'failed' : errors.length ? 'partial' : 'success';
    db.prepare(`UPDATE scheduler_runs SET finished_at=?,status=?,articles_found=?,articles_inserted=?,duplicates_skipped=?,error_message=? WHERE id=?`)
      .run(now().toISOString(), status, found, inserted, duplicates, errors.join(' | ') || (sources.length ? null : 'No RSS sources enabled'), runId);
  }
  const run = db.prepare('SELECT * FROM scheduler_runs WHERE id=?').get(runId);
  return { runId, status: run.status, found, inserted, duplicates, sourcesSucceeded: successes, errors };
}
