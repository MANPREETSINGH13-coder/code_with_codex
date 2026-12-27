import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, readSettings } from '../src/database.js';
import { createScheduler } from '../src/scheduler.js';

const start = Date.parse('2026-12-27T06:00:00Z');
function set(db, key, value) {
  db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(value), key);
}

test('first run persists a two-hour due time and does not run early', async () => {
  const db = openDatabase(':memory:');
  let time = start, calls = 0;
  const scheduler = createScheduler(db, { now: () => time, runCollection: async () => { calls++; return { status: 'success' }; } });
  try {
    await scheduler.tick();
    assert.equal(calls, 1);
    assert.equal(Date.parse(scheduler.getStatus().nextRunAt), start + 7200000);
    time += 7199999;
    await scheduler.tick();
    assert.equal(calls, 1);
    time++;
    await scheduler.tick();
    assert.equal(calls, 2);
  } finally { await scheduler.stop(); db.close(); }
});

test('overdue schedule runs once and skips missed intervals', async () => {
  const db = openDatabase(':memory:');
  set(db, 'next_run_at', new Date(start).toISOString());
  let calls = 0;
  const scheduler = createScheduler(db, { now: () => start + 8 * 3600000 + 1000,
    runCollection: async () => { calls++; return { status: 'success' }; } });
  try {
    await scheduler.tick();
    assert.equal(calls, 1);
    assert.equal(Date.parse(scheduler.getStatus().nextRunAt), start + 10 * 3600000);
  } finally { await scheduler.stop(); db.close(); }
});

test('failed runs retry with persisted backoff and stop after three retries', async () => {
  const db = openDatabase(':memory:');
  let time = start, calls = 0;
  const scheduler = createScheduler(db, { now: () => time, runCollection: async () => { calls++; return { status: 'failed' }; } });
  try {
    await scheduler.tick();
    for (const delay of [60000, 300000, 900000]) {
      assert.equal(Date.parse(scheduler.getStatus().retryAt), time + delay);
      time += delay;
      await scheduler.tick();
    }
    assert.equal(calls, 4);
    assert.equal(scheduler.getStatus().retryAt, null);
    assert.equal(readSettings(db).scheduler_pending, false);
  } finally { await scheduler.stop(); db.close(); }
});

test('restart recovers an interrupted pending collection', async () => {
  const db = openDatabase(':memory:');
  set(db, 'scheduler_pending', true);
  set(db, 'next_run_at', new Date(start + 7200000).toISOString());
  let calls = 0;
  const scheduler = createScheduler(db, { now: () => start, runCollection: async () => { calls++; return { status: 'success' }; } });
  try {
    await scheduler.tick();
    assert.equal(calls, 1);
    assert.equal(readSettings(db).scheduler_pending, false);
  } finally { await scheduler.stop(); db.close(); }
});

test('pause prevents runs and resume makes collection due', async () => {
  const db = openDatabase(':memory:');
  let calls = 0;
  const scheduler = createScheduler(db, { now: () => start, runCollection: async () => { calls++; return { status: 'success' }; } });
  try {
    scheduler.setEnabled(false);
    await scheduler.tick();
    assert.equal(calls, 0);
    scheduler.setEnabled(true);
    assert.equal(scheduler.getStatus().nextRunAt, new Date(start).toISOString());
    await scheduler.tick();
    assert.equal(calls, 1);
  } finally { await scheduler.stop(); db.close(); }
});

test('concurrent ticks share the same in-flight work', async () => {
  const db = openDatabase(':memory:');
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const scheduler = createScheduler(db, { now: () => start, runCollection: async () => {
    calls++; await gate; return { status: 'success' };
  } });
  try {
    const first = scheduler.tick();
    const second = scheduler.tick();
    assert.equal(first, second);
    assert.equal(calls, 1);
    release();
    await first;
  } finally { release(); await scheduler.stop(); db.close(); }
});
