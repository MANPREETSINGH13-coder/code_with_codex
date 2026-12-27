import { readSettings } from './database.js';

const RETRY_DELAYS = [60000, 300000, 900000];

export function createScheduler(db, { runCollection, now = Date.now, onChange = () => {} } = {}) {
  if (typeof runCollection !== 'function') throw new Error('runCollection is required');
  let started = false, timer = null, inFlight = null;
  const put = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  function save(values) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of Object.entries(values)) put.run(key, JSON.stringify(value));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function getStatus() {
    const s = readSettings(db);
    const last = db.prepare('SELECT id,started_at,finished_at,status FROM scheduler_runs ORDER BY id DESC LIMIT 1').get();
    return {
      enabled: s.scheduler_enabled === true, intervalMinutes: s.interval_minutes,
      timezone: s.timezone, running: Boolean(inFlight), nextRunAt: s.next_run_at,
      collectionRunning: Boolean(db.prepare("SELECT 1 FROM scheduler_runs WHERE status='running'").get()),
      retryAt: s.scheduler_retry_at, retryCount: s.scheduler_retry_count ?? 0,
      lastRun: last ?? null
    };
  }
  function notify() { onChange(getStatus()); }
  function arm() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!started) return;
    const s = readSettings(db);
    if (!s.scheduler_enabled) return;
    const due = s.scheduler_pending ? s.scheduler_retry_at : s.next_run_at;
    const delay = due ? Math.max(0, Date.parse(due) - now()) : 0;
    // Recheck at least once a minute to recover from sleep and clock changes.
    timer = setTimeout(() => { tick().catch(error => console.error('Scheduler:', error.message)); }, Math.min(delay, 60000));
    timer.unref?.();
  }
  async function perform() {
    const s = readSettings(db);
    if (!s.scheduler_enabled) return;
    const time = now();
    const interval = Number(s.interval_minutes) * 60000;
    if (!Number.isFinite(interval) || interval < 60000) throw new Error('Invalid scheduler interval');
    const due = s.scheduler_pending ? s.scheduler_retry_at : s.next_run_at;
    if (due && Date.parse(due) > time) return;
    if (!s.scheduler_pending) {
      const anchor = s.next_run_at ? Date.parse(s.next_run_at) : time;
      const base = Number.isFinite(anchor) ? anchor : time;
      const next = base + (Math.floor(Math.max(0, time - base) / interval) + 1) * interval;
      save({ next_run_at: new Date(next).toISOString(), scheduler_pending: true,
        scheduler_retry_count: 0, scheduler_retry_at: null });
    }
    let outcome = 'failed';
    try { outcome = (await runCollection('scheduled')).status; }
    catch (error) { console.error('Scheduled collection:', error.message); }
    const current = readSettings(db);
    if (!current.scheduler_enabled) {
      save({ scheduler_pending: false, scheduler_retry_at: null, scheduler_retry_count: 0 });
      return;
    }
    const count = current.scheduler_retry_count ?? 0;
    if (outcome !== 'success' && count < RETRY_DELAYS.length) {
      save({ scheduler_pending: true, scheduler_retry_count: count + 1,
        scheduler_retry_at: new Date(now() + RETRY_DELAYS[count]).toISOString() });
    } else {
      save({ scheduler_pending: false, scheduler_retry_at: null, scheduler_retry_count: 0 });
    }
  }
  function tick() {
    if (inFlight) return inFlight;
    inFlight = perform().finally(() => {
      inFlight = null;
      notify();
      arm();
    });
    return inFlight;
  }
  return {
    getStatus, tick,
    start() {
      if (started) return;
      started = true;
      tick().catch(error => console.error('Scheduler startup:', error.message));
    },
    async stop() {
      started = false;
      if (timer) clearTimeout(timer);
      timer = null;
      if (inFlight) await inFlight;
    },
    setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('enabled must be boolean');
      const current = readSettings(db);
      if (enabled !== current.scheduler_enabled) {
        save(enabled
          ? { scheduler_enabled: true, next_run_at: new Date(now()).toISOString(), scheduler_pending: false, scheduler_retry_at: null, scheduler_retry_count: 0 }
          : { scheduler_enabled: false, scheduler_pending: false, scheduler_retry_at: null, scheduler_retry_count: 0 });
      }
      notify();
      if (started && enabled) tick().catch(error => console.error('Scheduler resume:', error.message));
      else arm();
      return getStatus();
    }
  };
}
