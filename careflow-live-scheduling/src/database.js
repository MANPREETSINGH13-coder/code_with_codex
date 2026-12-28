import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
export const databasePath = process.env.CAREFLOW_DB_PATH ? resolve(process.env.CAREFLOW_DB_PATH) : resolve(root, 'data', 'careflow.sqlite');
export const id = () => randomUUID();
export const localDay = (date = new Date()) => new Date(date.getTime() + 330 * 60000).toISOString().slice(0, 10);
export const localTime = (day, time) => new Date(day + 'T' + time + ':00+05:30').toISOString();

export function openDatabase(path = databasePath) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS hospitals (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('super_admin','hospital_admin','doctor','reception','patient')),
      hospital_id TEXT REFERENCES hospitals(id), department TEXT, password_hash TEXT,
      active INTEGER NOT NULL DEFAULT 1, demo INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS slots (
      id TEXT PRIMARY KEY, hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      doctor_id TEXT NOT NULL REFERENCES users(id), starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
      closed INTEGER NOT NULL DEFAULT 0, UNIQUE(doctor_id,starts_at), CHECK(ends_at > starts_at)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY, slot_id TEXT REFERENCES slots(id), hospital_id TEXT NOT NULL REFERENCES hospitals(id),
      doctor_id TEXT NOT NULL REFERENCES users(id), patient_id TEXT REFERENCES users(id), patient_name TEXT NOT NULL,
      starts_at TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN
        ('requested','approved','waiting','called','serving','completed','cancelled','rejected')),
      token INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_slot ON appointments(slot_id)
      WHERE slot_id IS NOT NULL AND status IN ('requested','approved','waiting','called','serving');
    CREATE INDEX IF NOT EXISTS appointment_hospital ON appointments(hospital_id,starts_at);
    CREATE INDEX IF NOT EXISTS appointment_patient ON appointments(patient_id,starts_at);
    CREATE TABLE IF NOT EXISTS counters (
      hospital_id TEXT NOT NULL, day TEXT NOT NULL, value INTEGER NOT NULL,
      PRIMARY KEY(hospital_id,day)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
      appointment_id TEXT, created_at TEXT NOT NULL, read_at TEXT, dedupe_key TEXT NOT NULL UNIQUE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS notification_user ON notifications(user_id,created_at);
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), subscription TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS push_jobs (
      id TEXT PRIMARY KEY, notification_id TEXT NOT NULL REFERENCES notifications(id),
      endpoint TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL,
      UNIQUE(notification_id,endpoint)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS audit (
      id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target_id TEXT, created_at TEXT NOT NULL
    ) STRICT;
  `);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL');
  return db;
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function nextToken(db, hospitalId, day) {
  return db.prepare(`INSERT INTO counters(hospital_id,day,value) VALUES (?,?,1)
    ON CONFLICT(hospital_id,day) DO UPDATE SET value=value+1 RETURNING value`).get(hospitalId, day).value;
}

export function seedDemo(db) {
  transaction(db, () => {
    db.prepare('INSERT OR IGNORE INTO hospitals(id,name) VALUES (?,?)').run('demo-hospital', 'CareFlow General Hospital');
    const add = db.prepare('INSERT OR IGNORE INTO users(id,email,name,role,hospital_id,department,demo) VALUES (?,?,?,?,?,?,1)');
    for (const row of [
      ['demo-super','super@demo.careflow','Network Admin','super_admin',null,null],
      ['demo-admin','admin@demo.careflow','Hospital Admin','hospital_admin','demo-hospital',null],
      ['demo-doctor','doctor@demo.careflow','Dr. Ananya Rao','doctor','demo-hospital','General Medicine'],
      ['demo-doctor2','doctor2@demo.careflow','Dr. Kabir Shah','doctor','demo-hospital','Cardiology'],
      ['demo-reception','desk@demo.careflow','Reception Desk','reception','demo-hospital',null],
      ['demo-patient','patient@demo.careflow','Aarav Mehta','patient',null,null],
      ['demo-patient2','patient2@demo.careflow','Meera Sen','patient',null,null]
    ]) add.run(...row);
    const slot = db.prepare('INSERT OR IGNORE INTO slots(id,hospital_id,doctor_id,starts_at,ends_at) VALUES (?,?,?,?,?)');
    const today = localDay();
    for (let d=0; d<8; d++) {
      const day = localDay(new Date(Date.parse(today+'T12:00:00+05:30') + d*86400000));
      for (const doctor of ['demo-doctor','demo-doctor2']) {
        for (let hour=9; hour<17; hour++) for (const minute of ['00','30']) {
          if (hour === 13) continue;
          const start = localTime(day, String(hour).padStart(2,'0')+':'+minute);
          const end = new Date(Date.parse(start)+30*60000).toISOString();
          slot.run(id(),'demo-hospital',doctor,start,end);
        }
      }
    }
    if (!db.prepare('SELECT 1 FROM appointments WHERE id=?').get('demo-booking')) {
      const first = db.prepare('SELECT * FROM slots WHERE doctor_id=? AND starts_at>? ORDER BY starts_at LIMIT 1')
        .get('demo-doctor', new Date(Date.now()+3600000).toISOString());
      if (first) {
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO appointments(id,slot_id,hospital_id,doctor_id,patient_id,patient_name,starts_at,status,token,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,'approved',?,?,?)`).run('demo-booking',first.id,'demo-hospital','demo-doctor','demo-patient','Aarav Mehta',
            first.starts_at,nextToken(db,'demo-hospital',localDay(new Date(first.starts_at))),now,now);
      }
    }
  });
}
