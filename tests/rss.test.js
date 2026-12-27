import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeedXml } from '../src/rss-parser.js';

test('RSS and Atom fixtures parse', () => {
  const rss = '<rss><channel><item><title>Release</title><link>https://example.com/a</link></item></channel></rss>';
  assert.equal(parseFeedXml(rss)[0].title, 'Release');
  const atom = '<feed><entry><title>Update</title><link href="https://example.com/b"/></entry></feed>';
  assert.equal(parseFeedXml(atom)[0].link['@_href'], 'https://example.com/b');
});
test('rejects DTD declarations and oversized feeds', () => {
  assert.throws(() => parseFeedXml('<!DOCTYPE rss><rss/>'));
  assert.throws(() => parseFeedXml('x'.repeat(1_000_001)));
  assert.throws(() => parseFeedXml('<html><body>Not a feed</body></html>'));
});
