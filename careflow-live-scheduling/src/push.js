import * as webpush from 'web-push';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { id, databasePath } from './database.js';

export function pushConfig(env = process.env) {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}
export function localPushConfig() {
  const file=join(dirname(databasePath),'vapid-local.json');
  mkdirSync(dirname(file),{recursive:true});
  let keys;
  try { keys=JSON.parse(readFileSync(file,'utf8')); }
  catch(error) {
    if(error.code!=='ENOENT') throw error;
    keys=webpush.generateVAPIDKeys();
    try { writeFileSync(file,JSON.stringify(keys),{flag:'wx',mode:0o600}); }
    catch(e) { if(e.code!=='EEXIST') throw e; keys=JSON.parse(readFileSync(file,'utf8')); }
  }
  return {...keys,subject:'mailto:careflow-local@example.com'};
}
export function validPushEndpoint(value) {
  try {
    const u = new URL(value);
    const hosts = ['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com',
      'notify.windows.com','push.services.mozilla.com'];
    return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
      hosts.some(host => u.hostname === host || u.hostname.endsWith('.'+host));
  } catch { return false; }
}
export function notify(db, userIds, title, body, appointmentId, key) {
  const now = new Date().toISOString(); let created=0;
  for (const userId of new Set(userIds.filter(Boolean))) {
    const notificationId = id();
    const result = db.prepare(`INSERT OR IGNORE INTO notifications
      (id,user_id,title,body,appointment_id,created_at,dedupe_key) VALUES (?,?,?,?,?,?,?)`)
      .run(notificationId,userId,title,body,appointmentId || null,now,key+':'+userId);
    if (result.changes) {
      created++;
      for (const sub of db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id=?').all(userId)) {
        db.prepare('INSERT OR IGNORE INTO push_jobs(id,notification_id,endpoint,due_at) VALUES (?,?,?,?)')
          .run(id(),notificationId,sub.endpoint,Date.now());
      }
    }
  }
  return created;
}
export async function deliverPush(db, config, send = webpush.sendNotification) {
  if (!config) return;
  const jobs = db.prepare(`SELECT j.*,s.subscription FROM push_jobs j
    LEFT JOIN push_subscriptions s ON s.endpoint=j.endpoint
    WHERE j.due_at<=? ORDER BY j.due_at LIMIT 20`).all(Date.now());
  for (const job of jobs) {
    if (!job.subscription) { db.prepare('DELETE FROM push_jobs WHERE id=?').run(job.id); continue; }
    try {
      await send(JSON.parse(job.subscription), JSON.stringify({
        title: 'CareFlow update', body: 'Open CareFlow to view your latest update.'
      }), { vapidDetails: config, TTL: 3600, timeout: 10000 });
      db.prepare('DELETE FROM push_jobs WHERE id=?').run(job.id);
    } catch (error) {
      if ([404,410].includes(error.statusCode)) {
        db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(job.endpoint);
        db.prepare('DELETE FROM push_jobs WHERE endpoint=?').run(job.endpoint);
      } else if (job.attempts >= 3) db.prepare('DELETE FROM push_jobs WHERE id=?').run(job.id);
      else db.prepare('UPDATE push_jobs SET attempts=attempts+1,due_at=? WHERE id=?')
        .run(Date.now()+[60000,300000,900000][job.attempts],job.id);
    }
  }
}
