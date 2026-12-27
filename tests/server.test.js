import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

test('local API and dashboard respond correctly', async () => {
  const db = openDatabase(':memory:');
  const server = createApp(db, { env: { ANTHROPIC_API_KEY: 'test-placeholder' } });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const healthRes = await fetch(base + '/api/health');
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.database, 'connected');
    assert.equal(health.anthropicKeyConfigured, true);
    assert.equal(health.scheduler, 'enabled');
    assert.ok(!JSON.stringify(health).includes('test-placeholder'));
    for (const path of ['/', '/style.css', '/app.js', '/api/settings', '/api/sources', '/api/runs', '/api/articles']) {
      assert.equal((await fetch(base + path)).status, 200, path);
    }
    assert.equal((await fetch(base + '/api/articles?limit=0')).status, 400);
    assert.equal((await fetch(base + '/api/collect', { method: 'POST' })).status, 403);
    assert.equal((await fetch(base + '/api/collect', { method: 'POST', headers: { 'X-News-Radar': '1', Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(base + '/missing')).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('feed only exposes verified articles in the last 24 hours', async () => {
  const db = openDatabase(':memory:');
  const insert = db.prepare(`INSERT INTO articles
    (source_id,publisher_name,title,canonical_url,category,collected_at,published_at,publication_evidence,date_verified)
    VALUES (1,'Publisher',?,?,'SaaS',?,?,?,?)`);
  const now = new Date().toISOString();
  insert.run('Recent', 'https://example.com/1', now, new Date(Date.now()-3600000).toISOString(), 'feed', 1);
  insert.run('Old', 'https://example.com/2', now, new Date(Date.now()-90000000).toISOString(), 'feed', 1);
  insert.run('Future', 'https://example.com/3', now, new Date(Date.now()+3600000).toISOString(), 'feed', 1);
  insert.run('Unverified', 'https://example.com/4', now, now, null, 0);
  const server = createApp(db, { env: {} });
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const data = await (await fetch('http://127.0.0.1:' + server.address().port + '/api/articles')).json();
    assert.deepEqual(data.articles.map(a => a.title), ['Recent']);
  } finally { await new Promise(resolve => server.close(resolve)); db.close(); }
});
test('local credential configuration is protected and never echoes secrets',async()=>{
  const db=openDatabase(':memory:'), env={SMTP_HOST:'smtp.gmail.com',SMTP_PORT:'465',
    SMTP_USER:'test@example.com',NEWS_EMAIL_FROM:'test@example.com',NEWS_EMAIL_TO:'test@example.com'};
  const server=createApp(db,{env,fetchImpl:async()=>new Response('',{status:401})});
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    const body=JSON.stringify({anthropicKey:'test-secret-key-12345',gmailAppPassword:'abcd efgh ijkl mnop'});
    assert.equal((await fetch(base+'/api/credentials',{method:'POST',body})).status,403);
    assert.equal((await fetch(base+'/api/credentials',{method:'POST',body,headers:{'X-News-Radar':'1',Origin:'https://evil.example'}})).status,403);
    const res=await fetch(base+'/api/credentials',{method:'POST',body,headers:{'X-News-Radar':'1','Content-Type':'application/json'}});
    const text=await res.text();assert.equal(res.status,200);assert.ok(!text.includes('test-secret'));
    assert.equal(env.SMTP_PASS,'abcdefghijklmnop');
    const status=await (await fetch(base+'/api/digest')).json();
    assert.equal(status.configured,true);assert.ok(!JSON.stringify(status).includes('abcdefghijklmnop'));
  }finally{server.radar.events.close();await new Promise(r=>server.close(r));db.close();}
});
