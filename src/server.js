import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDatabase, readSettings, getCounts } from './database.js';
import { collectNews, CollectionBusyError } from './collector.js';
import { createScheduler } from './scheduler.js';
import { createEventHub } from './events.js';
import { processNews, rankedFeed } from './intelligence.js';
import { createDigestService } from './digest.js';

const assets = new Map([
  ['/', ['../public/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['../public/style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['../public/app.js', 'text/javascript; charset=utf-8']]
]);

export function createApp(db, { env = process.env, fetchImpl = fetch, sendMail, now=Date.now } = {}) {
  const events = createEventHub();
  const digest=createDigestService(db,{env,sendMail});
  let analysisChain=Promise.resolve(),lastAnalysis=null;
  function analyze() {
    const task=analysisChain.then(()=>processNews(db,{env,fetchImpl,now:now()})).then(result=>{
      lastAnalysis={...result,at:new Date().toISOString()};
      events.publish('analysis-complete',lastAnalysis);
      return result;
    });
    analysisChain=task.catch(()=>{});
    return task;
  }
  async function runCollection(trigger) {
    events.publish('collection-started', { trigger });
    try {
      const result = await collectNews(db, { fetchImpl,now:()=>new Date(now()) });
      result.intelligence=await analyze();
      if(trigger==='scheduled') {
        const settings=readSettings(db);
        // The scheduler persists the next boundary before starting, including on retries.
        result.digest=await digest.send('scheduled:'+settings.next_run_at,{now:now()});
        if(['failed','unknown'].includes(result.digest.status) || result.intelligence.summaries.status==='failed')
          if(result.status==='success') result.status='partial';
      }
      events.publish('collection-complete', { trigger, ...result });
      return result;
    } catch (error) {
      events.publish('collection-failed', { trigger, message: error.message });
      throw error;
    }
  }
  const scheduler = createScheduler(db, {
    runCollection,now,
    onChange: status => events.publish('scheduler-status', status)
  });
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && ['/api/collect', '/api/scheduler','/api/analyze','/api/digest/send',
        '/api/credentials','/api/digest/verify'].includes(url.pathname)) {
        const host = req.headers.host ?? '';
        const allowedHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host);
        const origin = req.headers.origin;
        if (!allowedHost || req.headers['x-news-radar'] !== '1' ||
            (origin && origin !== 'http://' + host)) return json(403, { error: 'Forbidden' });
        if(url.pathname==='/api/credentials') {
          let text='';
          try {
            for await(const chunk of req) {
              text+=chunk;
              if(Buffer.byteLength(text)>4096) return json(413,{error:'Request too large'});
            }
            const body=JSON.parse(text);
            const key=typeof body.anthropicKey==='string'?body.anthropicKey.trim():'';
            const password=typeof body.gmailAppPassword==='string'?body.gmailAppPassword.replace(/\s/g,''):'';
            if((key&&(key.length<12||key.length>300))||(password&&!/^[a-zA-Z0-9]{16}$/.test(password))||
              (!key&&!password)) return json(400,{error:'Enter a valid API key or 16-character Gmail app password'});
            // Secrets remain in the server process and are never returned or written to disk.
            if(key) env.ANTHROPIC_API_KEY=key;
            if(password) env.SMTP_PASS=password;
            const result=key?await analyze():null;
            events.publish('digest-status',digest.status());
            return json(200,{ok:true,analysis:result?.summaries??null});
          } catch {return json(400,{error:'Invalid credential request'});}
        }
        if(url.pathname==='/api/digest/verify') return json(200,await digest.verify());
        if(url.pathname==='/api/analyze') {
          const result=await analyze();
          events.publish('analysis-complete',result);
          return json(200,result);
        }
        if(url.pathname==='/api/digest/send') {
          const result=await digest.send('manual:'+now(),{now:now()});
          events.publish('digest-status',digest.status());
          return json(200,result);
        }
        if (url.pathname === '/api/scheduler') {
          let body = '';
          try {
            for await (const chunk of req) {
              body += chunk;
              if (Buffer.byteLength(body) > 1024) return json(413, { error: 'Request too large' });
            }
            const { enabled } = JSON.parse(body);
            if (typeof enabled !== 'boolean') return json(400, { error: 'enabled must be boolean' });
            return json(200, scheduler.setEnabled(enabled));
          } catch { return json(400, { error: 'Invalid scheduler request' }); }
        }
        try { return json(200, await runCollection('manual')); }
        catch (error) {
          if (error instanceof CollectionBusyError) return json(409, { error: error.message });
          throw error;
        }
      }
      if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
      if (url.pathname === '/api/events') {
        const host = req.headers.host ?? '';
        if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) return json(403, { error: 'Forbidden' });
        return events.subscribe(req, res, scheduler.getStatus());
      }
      const asset = assets.get(url.pathname);
      if (asset) {
        const body = readFileSync(new URL(asset[0], import.meta.url));
        res.writeHead(200, { 'Content-Type': asset[1] });
        return res.end(body);
      }
      if (url.pathname === '/api/health') {
        return json(200, {
          status: 'ok', phase: 4, database: 'connected',
          anthropicKeyConfigured: Boolean(env.ANTHROPIC_API_KEY?.trim()),
          webSearchAccess: 'unverified', scheduler: scheduler.getStatus().enabled ? 'enabled' : 'paused',
          ...getCounts(db)
        });
      }
      if (url.pathname === '/api/scheduler') return json(200, scheduler.getStatus());
      if (url.pathname === '/api/digest') return json(200,digest.status());
      if (url.pathname === '/api/intelligence') return json(200,{lastAnalysis});
      if (url.pathname === '/api/ranked') {
        const limit=Number(url.searchParams.get('limit') || 20);
        if(!Number.isInteger(limit)||limit<1||limit>100) return json(400,{error:'Invalid limit'});
        return json(200,{articles:rankedFeed(db,{limit,now:now()})});
      }
      if (url.pathname === '/api/settings') return json(200, readSettings(db));
      if (url.pathname === '/api/sources') {
        return json(200, { sources: db.prepare('SELECT * FROM sources ORDER BY id').all() });
      }
      if (url.pathname === '/api/runs') {
        return json(200, { runs: db.prepare('SELECT * FROM scheduler_runs ORDER BY id DESC LIMIT 50').all() });
      }
      if (url.pathname === '/api/articles') {
        const limit = Number(url.searchParams.get('limit') ?? 20);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          return json(400, { error: 'limit must be an integer from 1 to 100' });
        }
        const now = new Date();
        const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const rows = db.prepare(`SELECT id, title, canonical_url AS url, publisher_name AS source,
          summary, category, published_at AS publishedAt, collected_at AS collectedAt
          FROM articles WHERE date_verified = 1 AND published_at >= ? AND published_at <= ?
          ORDER BY published_at DESC, id DESC LIMIT ?`).all(cutoff.toISOString(), now.toISOString(), limit);
        return json(200, { count: rows.length, articles: rows });
      }
      return json(404, { error: 'Not found' });
    } catch (error) {
      console.error('Request failed:', error.message);
      if (!res.headersSent) return json(500, { error: 'Internal server error' });
      res.end();
    }
  });
  server.radar = { scheduler, events, runCollection, analyze, digest };
  server.on('close', () => { events.close(); void scheduler.stop(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const db = openDatabase();
  const server = createApp(db);
  server.on('error', error => {
    console.error('Server failed:', error.message);
    db.close();
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`SaaS News Radar: http://127.0.0.1:${port}`);
    server.radar.analyze().catch(error=>console.error('Startup analysis:',error.message));
    server.radar.scheduler.start();
  });
  const stop = async () => {
    await server.radar.scheduler.stop();
    server.radar.events.close();
    server.close(() => { db.close(); process.exit(0); });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
