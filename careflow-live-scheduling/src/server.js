import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { openDatabase, seedDemo, id, transaction } from './database.js';
import { createService, ApiError, fail, clean, publicUser } from './service.js';
import { token, digest, hashPassword, verifyPassword, cookieValue, validEmail, validPassword } from './security.js';
import { pushConfig, localPushConfig, validPushEndpoint, deliverPush } from './push.js';

const files = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']],
  ['/style.css',['style.css','text/css; charset=utf-8']],
  ['/manifest.webmanifest',['manifest.webmanifest','application/manifest+json']],
  ['/icon-192.png',['icon-192.png','image/png']],
  ['/icon-512.png',['icon-512.png','image/png']],
  ['/sw.js',['sw.js','text/javascript; charset=utf-8']]
]);
const demoIds = new Set(['demo-super','demo-admin','demo-doctor','demo-doctor2','demo-reception','demo-patient','demo-patient2']);
const loopback = address => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
const sessionMs = 12*3600000;

async function readBody(req) {
  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) fail(415,'JSON required.');
  let size=0, chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if(size>16384) fail(413,'Request too large.');
    chunks.push(chunk);
  }
  try {
    const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!value || typeof value!=='object' || Array.isArray(value)) throw Error();
    return value;
  } catch { fail(400,'Invalid JSON.'); }
}
export function createApp(db, { demoMode=false, publicOrigin='', push=null }={}) {
  const streams=new Set(), attempts=new Map();
  const publish = ids => {
    const targets=new Set(ids);
    for(const stream of streams) if(targets.has(stream.userId)) stream.res.write('event: refresh\ndata: {}\n\n');
  };
  const service=createService(db,publish);
  const sessionUser = req => {
    const raw=cookieValue(req.headers.cookie,'careflow_session');
    if(!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    return db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`).get(digest(raw),Date.now()) || null;
  };
  const secure=Boolean(publicOrigin);
  const cookie = raw => 'careflow_session='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+
    (raw ? sessionMs/1000 : 0)+(secure ? '; Secure' : '');
  function login(res, u) {
    const raw=token();
    db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(raw),u.id,Date.now()+sessionMs);
    res.setHeader('Set-Cookie',cookie(raw));
    return { user:publicUser(u) };
  }
  function limit(req) {
    const key=req.socket.remoteAddress, now=Date.now();
    let entry=attempts.get(key);
    if(!entry||entry.until<now) entry={count:0,until:now+60000};
    entry.count++; attempts.set(key,entry);
    if(attempts.size>1000) for(const [k,v] of attempts) if(v.until<now) attempts.delete(k);
    if(entry.count>30) fail(429,'Too many sign-in attempts. Try again in a minute.');
  }
  const server=createServer(async (req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const json=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      const host=req.headers.host || '';
      const allowed=publicOrigin ? host===new URL(publicOrigin).host : /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(host);
      if(!allowed) fail(403,'Host not allowed.');
      const url=new URL(req.url,'http://'+host), path=url.pathname;
      if(req.method==='GET' && files.has(path)) {
        const [name,type]=files.get(path);
        const content=await readFile(new URL('../public/'+name,import.meta.url));
        res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'}); res.end(content); return;
      }
      if(req.method==='GET'&&path==='/api/health') return json(200,{ok:true,database:db.prepare('SELECT 1 AS ok').get().ok});
      if(req.method==='GET'&&path==='/api/config') return json(200,{demoMode,pushEnabled:Boolean(push),vapidPublicKey:push?.publicKey || null,timezone:'Asia/Kolkata'});
      if(req.method==='POST') {
        const expected=publicOrigin || 'http://'+host;
        if(req.headers['x-careflow']!=='1' || (req.headers.origin && req.headers.origin!==expected))
          fail(403,'Request origin rejected.');
      }
      const actor=sessionUser(req);
      if(req.method==='GET'&&path==='/api/me') return json(200,{user:actor ? publicUser(actor) : null});
      if(req.method==='POST'&&path==='/api/demo/login') {
        if(!demoMode||!loopback(req.socket.remoteAddress)) fail(403,'Demo login unavailable.');
        const body=await readBody(req);
        if(!demoIds.has(body.id)) fail(400,'Unknown demo account.');
        const u=db.prepare('SELECT * FROM users WHERE id=? AND demo=1 AND active=1').get(body.id);
        if(!u) fail(404,'Demo account unavailable.');
        return json(200,login(res,u));
      }
      if(req.method==='POST'&&path==='/api/auth/login') {
        limit(req); const body=await readBody(req), email=clean(body.email,254).toLowerCase();
        const u=db.prepare('SELECT * FROM users WHERE email=? AND active=1 AND demo=0').get(email);
        if(!u || !await verifyPassword(body.password,u.password_hash)) fail(401,'Invalid email or password.');
        return json(200,login(res,u));
      }
      if(req.method==='POST'&&path==='/api/auth/register') {
        limit(req); const body=await readBody(req), email=clean(body.email,254).toLowerCase(), name=clean(body.name);
        if(!validEmail(email)||name.length<2||!validPassword(body.password)) fail(400,'Enter a name, valid email and password of 12–128 characters.');
        const hash=await hashPassword(body.password), uid=id();
        db.prepare("INSERT INTO users(id,email,name,role,password_hash) VALUES (?,?,?,'patient',?)").run(uid,email,name,hash);
        return json(201,login(res,db.prepare('SELECT * FROM users WHERE id=?').get(uid)));
      }
      if(!actor) fail(401,'Sign in to continue.');
      if(req.method==='GET'&&path==='/api/state') return json(200,service.state(actor));
      if(req.method==='GET'&&path==='/api/events') {
        if(streams.size>=100) fail(503,'Live connection limit reached.');
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive'});
        res.write('event: ready\ndata: {}\n\n');
        const stream={userId:actor.id,res,req}; streams.add(stream);
        const heartbeat=setInterval(()=>{
          if(!sessionUser(req)) { res.end(); return; }
          res.write(': heartbeat\n\n');
        },15000);
        req.on('close',()=>{clearInterval(heartbeat);streams.delete(stream);}); return;
      }
      if(req.method!=='POST') fail(404,'Endpoint not found.');
      const body=await readBody(req);
      if(path==='/api/auth/logout') {
        const raw=cookieValue(req.headers.cookie,'careflow_session');
        db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(raw));
        for(const stream of streams) if(stream.req.headers.cookie===req.headers.cookie) stream.res.end();
        res.setHeader('Set-Cookie',cookie('')); return json(200,{ok:true});
      }
      if(path==='/api/slots') return json(201,service.createSlots(actor,body));
      let match=path.match(/^\/api\/slots\/([^/]+)\/close$/);
      if(match) return json(200,service.closeSlot(actor,match[1]));
      if(path==='/api/appointments') return json(201,service.book(actor,body));
      match=path.match(/^\/api\/appointments\/([^/]+)\/action$/);
      if(match) return json(200,service.action(actor,match[1],body));
      if(path==='/api/walk-ins') return json(201,service.walkIn(actor,body));
      if(path==='/api/notifications/read') {
        db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(new Date().toISOString(),actor.id);
        publish([actor.id]); return json(200,{ok:true});
      }
      if(path==='/api/staff'||path==='/api/hospitals') {
        const hospital=path==='/api/hospitals';
        if(actor.role!==(hospital?'super_admin':'hospital_admin')) fail(403,'Access denied.');
        const email=clean(body.email,254).toLowerCase(), name=clean(body.name), role=hospital?'hospital_admin':body.role;
        const department=clean(body.department);
        if(!validEmail(email)||name.length<2||!validPassword(body.password)||
          (!hospital&&!['doctor','reception'].includes(role))||(hospital&&clean(body.hospitalName).length<2)||
          (role==='doctor'&&department.length<2)) fail(400,'Check account details and password (12–128 characters).');
        const hash=await hashPassword(body.password), uid=id(), hid=hospital?id():actor.hospital_id;
        transaction(db,()=>{
          if(hospital) db.prepare('INSERT INTO hospitals(id,name) VALUES (?,?)').run(hid,clean(body.hospitalName));
          db.prepare('INSERT INTO users(id,email,name,role,hospital_id,department,password_hash) VALUES (?,?,?,?,?,?,?)')
            .run(uid,email,name,role,hid,department||null,hash);
          db.prepare('INSERT INTO audit VALUES (?,?,?,?,?)').run(id(),actor.id,hospital?'hospital_created':'staff_created',uid,new Date().toISOString());
        });
        publish([actor.id]); return json(201,{id:uid});
      }
      if(path==='/api/push/subscribe') {
        if(!push) fail(503,'Phone push is not configured.');
        const sub=body.subscription;
        if(!sub||!validPushEndpoint(sub.endpoint)||!/^[-_A-Za-z0-9]{80,100}$/.test(sub.keys?.p256dh||'')||
          !/^[-_A-Za-z0-9]{20,30}$/.test(sub.keys?.auth||'')) fail(400,'Invalid push subscription.');
        const old=db.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint=?').get(sub.endpoint);
        if(old&&old.user_id!==actor.id) fail(409,'This browser is already registered to another account. Disable its previous subscription first.');
        db.prepare('INSERT OR REPLACE INTO push_subscriptions VALUES (?,?,?)').run(sub.endpoint,actor.id,JSON.stringify(sub));
        return json(200,{ok:true});
      }
      if(path==='/api/push/unsubscribe') {
        const sub=db.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint=? AND user_id=?').get(clean(body.endpoint,4096),actor.id);
        if(sub) transaction(db,()=>{
          db.prepare('DELETE FROM push_jobs WHERE endpoint=?').run(body.endpoint);
          db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?').run(body.endpoint,actor.id);
        });
        return json(200,{ok:true});
      }
      fail(404,'Endpoint not found.');
    } catch(error) {
      if(res.headersSent) {res.end();return;}
      if(error instanceof ApiError) return json(error.status,{error:error.message});
      if(String(error.code||'').includes('CONSTRAINT')||String(error.message).includes('UNIQUE constraint'))
        return json(409,{error:'This record already exists or conflicts with another record.'});
      console.error('Request failed:',error.message);
      return json(500,{error:'An internal error occurred.'});
    }
  });
  return { server,service,publish, closeStreams(){for(const s of streams) s.res.end();} };
}

async function main() {
  const publicOrigin=process.env.CAREFLOW_PUBLIC_ORIGIN || '';
  if(publicOrigin && (new URL(publicOrigin).protocol!=='https:' || new URL(publicOrigin).origin!==publicOrigin))
    throw Error('CAREFLOW_PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash.');
  const demoMode=!publicOrigin && process.env.NODE_ENV!=='production' && process.env.CAREFLOW_DEMO!=='0';
  const host=process.env.HOST || '127.0.0.1';
  if(!['127.0.0.1','localhost','::1'].includes(host)&&!publicOrigin) throw Error('External binding requires an HTTPS public origin.');
  const db=openDatabase();
  if(!demoMode && db.prepare('SELECT 1 FROM users WHERE demo=1 LIMIT 1').get())
    throw Error('This database contains demo accounts. Set CAREFLOW_DB_PATH to a separate production database.');
  if(demoMode) seedDemo(db);
  const email=process.env.CAREFLOW_BOOTSTRAP_EMAIL?.trim().toLowerCase(), password=process.env.CAREFLOW_BOOTSTRAP_PASSWORD;
  if(email||password) {
    if(!validEmail(email)||!validPassword(password)) throw Error('Invalid bootstrap credentials.');
    if(!db.prepare('SELECT 1 FROM users WHERE email=?').get(email))
      db.prepare("INSERT INTO users(id,email,name,role,password_hash) VALUES (?,?,?,'super_admin',?)")
        .run(id(),email,clean(process.env.CAREFLOW_BOOTSTRAP_NAME)||'Network Admin',await hashPassword(password));
  }
  const push=pushConfig() || (demoMode ? localPushConfig() : null), app=createApp(db,{demoMode,publicOrigin,push});
  let working=false;
  async function tick() {
    if(working) return;
    working=true;
    try { app.service.reminders(); await deliverPush(db,push); }
    catch(e) { console.error('Background task failed:',e.message); }
    finally { working=false; }
  }
  const timer=setInterval(tick,5000); timer.unref();
  const port=Number(process.env.PORT || 3100);
  app.server.listen(port,host,()=>{console.log('CareFlow listening at http://'+host+':'+port+' | demo '+demoMode+' | push '+Boolean(push));tick();});
  const stop=()=>{clearInterval(timer);app.closeStreams();app.server.close(()=>{db.close();process.exit(0);});};
  process.on('SIGINT',stop); process.on('SIGTERM',stop);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
