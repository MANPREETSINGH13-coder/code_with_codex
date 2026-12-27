import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

test('SSE delivers collection events and scheduler controls work', async () => {
  const db = openDatabase(':memory:');
  const server = createApp(db, { fetchImpl: async () => new Response('', { status: 503 }) });
  let reader;
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + '/api/events', { signal: AbortSignal.timeout(8000) });
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = decoder.decode((await reader.read()).value);
    assert.match(received, /event: connected/);
    const result = await server.radar.runCollection('test');
    assert.equal(result.status, 'failed');
    while (!received.includes('event: collection-complete')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += decoder.decode(chunk.value);
    }
    assert.match(received, /event: collection-started/);
    assert.match(received, /event: collection-complete/);
    const paused = await fetch(base + '/api/scheduler', {
      method: 'POST', headers: { 'X-News-Radar': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).enabled, false);
    assert.equal((await (await fetch(base + '/api/scheduler')).json()).enabled, false);
    assert.equal((await fetch(base + '/api/scheduler', { method: 'POST', headers: { 'X-News-Radar': '1' }, body: '{}' })).status, 400);
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    server.radar.events.close();
    await new Promise(resolve => server.close(resolve));
    await server.radar.scheduler.stop();
    db.close();
  }
});
