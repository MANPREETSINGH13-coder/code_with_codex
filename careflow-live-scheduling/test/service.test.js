import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, seedDemo, id, localDay } from '../src/database.js';
import { createService } from '../src/service.js';
import { hashPassword, verifyPassword, validEmail, validPassword } from '../src/security.js';
import { notify, deliverPush, validPushEndpoint } from '../src/push.js';
import * as webpush from 'web-push';
import { createECDH, randomBytes } from 'node:crypto';

function fixture(t) {
  const db=openDatabase(':memory:'); seedDemo(db); t.after(()=>db.close());
  const service=createService(db);
  const user=name=>db.prepare('SELECT * FROM users WHERE id=?').get('demo-'+name);
  const free=(doctor='doctor')=>db.prepare(`SELECT s.* FROM slots s LEFT JOIN appointments a
    ON a.slot_id=s.id AND a.status IN ('requested','approved','waiting','called','serving')
    WHERE s.doctor_id=? AND s.starts_at>? AND a.id IS NULL ORDER BY s.starts_at`)
    .all('demo-'+doctor,new Date(Date.now()+60000).toISOString());
  return {db,service,user,free};
}
const status=n=>e=>e.status===n;
test('seed is idempotent and has all roles',t=>{
  const {db}=fixture(t); seedDemo(db);
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,7);
  assert.equal(db.prepare('SELECT count(*) n FROM appointments').get().n,1);
});
test('patient state isolates other patients and hides booked slots',t=>{
  const {service,user}=fixture(t);const state=service.state(user('patient2'));
  assert.equal(state.appointments.length,0);assert.ok(state.slots.length);
  assert.ok(state.slots.every(s=>!s.appointment_id));
});
test('doctor state contains only assigned appointments and slots',t=>{
  const {service,user}=fixture(t);const state=service.state(user('doctor2'));
  assert.ok(state.slots.every(s=>s.doctor_id==='demo-doctor2'));
  assert.equal(state.appointments.length,0);
});
test('booking locks a slot and records notifications',t=>{
  const {db,service,user,free}=fixture(t), slot=free()[0];
  const a=service.book(user('patient2'),{slotId:slot.id});
  assert.equal(a.status,'requested');
  assert.ok(db.prepare('SELECT count(*) n FROM notifications WHERE appointment_id=?').get(a.id).n>=3);
  assert.throws(()=>service.book(user('patient'),{slotId:slot.id}),status(409));
});
test('patient cannot book overlapping doctors',t=>{
  const {service,user,free}=fixture(t), first=free()[0];
  const other=free('doctor2').find(s=>s.starts_at===first.starts_at);
  service.book(user('patient2'),{slotId:first.id});
  assert.throws(()=>service.book(user('patient2'),{slotId:other.id}),status(409));
});
test('booking permissions and missing slots enforced',t=>{
  const {service,user,free}=fixture(t);
  assert.throws(()=>service.book(user('doctor'),{slotId:free()[0].id}),status(403));
  assert.throws(()=>service.book(user('patient'),{slotId:'missing'}),status(404));
  assert.throws(()=>service.book(user('reception'),{slotId:free()[0].id,patientEmail:'missing@example.com'}),status(404));
});
test('only assigned doctor approves and assigns token',t=>{
  const {service,user,free,db}=fixture(t);
  const a=service.book(user('patient2'),{slotId:free()[0].id});
  assert.throws(()=>service.action(user('doctor2'),a.id,{action:'approve'}),status(403));
  assert.equal(service.action(user('doctor'),a.id,{action:'approve'}).status,'approved');
  assert.ok(db.prepare('SELECT token FROM appointments WHERE id=?').get(a.id).token>0);
  assert.throws(()=>service.action(user('doctor'),a.id,{action:'approve'}),status(409));
});
test('rejection frees the slot',t=>{
  const {service,user,free}=fixture(t), slot=free()[0];
  const a=service.book(user('patient2'),{slotId:slot.id});
  service.action(user('doctor'),a.id,{action:'reject'});
  assert.equal(service.book(user('patient'),{slotId:slot.id}).status,'requested');
});
test('other patient cannot cancel',t=>{
  const {service,user,free}=fixture(t);
  const a=service.book(user('patient2'),{slotId:free()[0].id});
  assert.throws(()=>service.action(user('patient'),a.id,{action:'cancel'}),status(403));
  assert.equal(service.action(user('patient2'),a.id,{action:'cancel'}).status,'cancelled');
});
test('reschedule requires same doctor and resets approval',t=>{
  const {service,user,free,db}=fixture(t), slots=free();
  const a=service.book(user('patient2'),{slotId:slots[0].id});
  service.action(user('doctor'),a.id,{action:'approve'});
  assert.throws(()=>service.action(user('patient2'),a.id,{action:'reschedule',slotId:free('doctor2')[0].id}),status(400));
  assert.equal(service.action(user('patient2'),a.id,{action:'reschedule',slotId:slots[1].id}).status,'requested');
  assert.equal(db.prepare('SELECT token FROM appointments WHERE id=?').get(a.id).token,null);
});
test('check-in requires approval and correct local day',t=>{
  const {service,user,free}=fixture(t);
  const future=free().find(s=>localDay(new Date(s.starts_at))!==localDay());
  const a=service.book(user('patient2'),{slotId:future.id});
  assert.throws(()=>service.action(user('patient2'),a.id,{action:'checkin'}),status(409));
  service.action(user('doctor'),a.id,{action:'approve'});
  assert.throws(()=>service.action(user('patient2'),a.id,{action:'checkin'}),status(409));
});
test('walk-in follows queue lifecycle with role checks',t=>{
  const {service,user}=fixture(t);
  const a=service.walkIn(user('reception'),{doctorId:'demo-doctor',name:'Sample Visitor'});
  assert.equal(a.status,'waiting');
  assert.throws(()=>service.action(user('doctor'),a.id,{action:'call'}),status(409));
  service.action(user('reception'),a.id,{action:'call'});
  service.action(user('doctor'),a.id,{action:'start'});
  assert.equal(service.action(user('doctor'),a.id,{action:'complete'}).status,'completed');
});
test('cannot start or complete an unapproved appointment',t=>{
  const {service,user,free}=fixture(t);
  const a=service.book(user('patient2'),{slotId:free()[0].id});
  for(const action of ['start','complete'])assert.throws(()=>service.action(user('doctor'),a.id,{action}),status(409));
});
test('slot creation validates bounds, overlap and ownership',t=>{
  const {service,user,free}=fixture(t), s=free()[0];
  assert.throws(()=>service.createSlots(user('patient'),{}),status(403));
  assert.throws(()=>service.createSlots(user('doctor'),{startsAt:s.starts_at,duration:30,count:1}),status(409));
  assert.throws(()=>service.createSlots(user('doctor'),{startsAt:s.starts_at,duration:1,count:1}),status(400));
  assert.throws(()=>service.createSlots(user('doctor'),{startsAt:s.starts_at,duration:30,count:33}),status(400));
  assert.throws(()=>service.closeSlot(user('doctor2'),s.id),status(403));
  assert.equal(service.closeSlot(user('doctor'),s.id).closed,true);
});
test('slot batch rolls back on overlap',t=>{
  const {db,service,user,free}=fixture(t);
  const s=free().find(slot=>slot.starts_at.endsWith('03:30:00.000Z') && localDay(new Date(slot.starts_at))!==localDay());
  const start=new Date(Date.parse(s.starts_at)-30*60000).toISOString();
  const before=db.prepare('SELECT count(*) n FROM slots').get().n;
  assert.throws(()=>service.createSlots(user('doctor'),{startsAt:start,duration:30,count:2}),status(409));
  assert.equal(db.prepare('SELECT count(*) n FROM slots').get().n,before);
});
test('closed availability can be reopened',t=>{
  const {service,user,free}=fixture(t), s=free()[0];
  service.closeSlot(user('doctor'),s.id);
  assert.equal(service.createSlots(user('doctor'),{startsAt:s.starts_at,duration:30,count:1}).created,1);
  assert.ok(free().some(x=>x.id===s.id));
});
test('hospital boundaries protect booking and walk-ins',t=>{
  const {db,service,user,free}=fixture(t);
  db.prepare('INSERT INTO hospitals(id,name) VALUES (?,?)').run('other','Other Hospital');
  const other={...user('reception'),hospital_id:'other'};
  assert.throws(()=>service.book(other,{slotId:free()[0].id,patientEmail:'patient@demo.careflow'}),status(403));
  assert.throws(()=>service.walkIn(other,{doctorId:'demo-doctor',name:'Visitor'}),status(400));
});
test('reminders are deduplicated',t=>{
  const {db,service,user}=fixture(t);
  const now=new Date(), soon=new Date(Date.now()+5*60000).toISOString();
  db.prepare("UPDATE appointments SET starts_at=? WHERE id='demo-booking'").run(soon);
  service.reminders();service.reminders();
  assert.equal(db.prepare("SELECT count(*) n FROM notifications WHERE title='Appointment reminder' AND user_id=?").get(user('patient').id).n,1);
  assert.equal(typeof localDay(now),'string');
});
test('password hashes verify and reject incorrect passwords',async()=>{
  const hash=await hashPassword('long enough password');
  assert.notEqual(hash,'long enough password');
  assert.equal(await verifyPassword('long enough password',hash),true);
  assert.equal(await verifyPassword('incorrect',hash),false);
  assert.equal(validPassword('short'),false);assert.equal(validEmail('bad'),false);
});
test('push endpoint validation and deduplication',async t=>{
  const {db,user}=fixture(t);
  assert.equal(validPushEndpoint('https://127.0.0.1/private'),false);
  assert.equal(validPushEndpoint('https://fcm.googleapis.com/fcm/send/example'),true);
  const endpoint='https://fcm.googleapis.com/fcm/send/example';
  db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?)').run(endpoint,user('patient').id,JSON.stringify({endpoint}));
  assert.equal(notify(db,[user('patient').id],'Update','Open app',null,'test'),1);
  assert.equal(notify(db,[user('patient').id],'Update','Open app',null,'test'),0);
  let sent=0;await deliverPush(db,{},async()=>{sent++;});
  assert.equal(sent,1);assert.equal(db.prepare('SELECT count(*) n FROM push_jobs').get().n,0);
});
test('expired push subscriptions are removed',async t=>{
  const {db,user}=fixture(t), endpoint='https://fcm.googleapis.com/fcm/send/expired';
  db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?)').run(endpoint,user('patient').id,JSON.stringify({endpoint}));
  notify(db,[user('patient').id],'Update','Open app',null,'expired');
  await deliverPush(db,{},async()=>{throw Object.assign(Error('gone'),{statusCode:410});});
  assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n,0);
});
test('web push request can be encrypted and signed locally',()=>{
  const client=createECDH('prime256v1');client.generateKeys();
  const keys=webpush.generateVAPIDKeys();
  const request=webpush.generateRequestDetails({
    endpoint:'https://fcm.googleapis.com/fcm/send/test',
    keys:{p256dh:client.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}
  },'CareFlow update',{vapidDetails:{...keys,subject:'mailto:careflow@example.com'}});
  assert.ok(request.headers.Authorization || request.headers.authorization);
  assert.ok(request.body.length>0);
});
test('100 seeded booking sequences preserve unique active slots',t=>{
  let seed=4815;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let run=0;run<100;run++){
    const db=openDatabase(':memory:');seedDemo(db);const service=createService(db);
    const patient=db.prepare("SELECT * FROM users WHERE id='demo-patient2'").get();
    const slots=db.prepare("SELECT * FROM slots WHERE doctor_id='demo-doctor' AND starts_at>? ORDER BY starts_at LIMIT 12")
      .all(new Date(Date.now()+60000).toISOString());
    for(let i=0;i<20;i++){
      const slot=slots[Math.floor(random()*slots.length)];
      try {const a=service.book(patient,{slotId:slot.id});if(random()<.5)service.action(patient,a.id,{action:'cancel'});}
      catch(e){assert.equal(e.status,409);}
    }
    const conflicts=db.prepare(`SELECT slot_id FROM appointments WHERE slot_id IS NOT NULL
      AND status IN ('requested','approved','waiting','called','serving') GROUP BY slot_id HAVING count(*)>1`).all();
    assert.equal(conflicts.length,0);db.close();
  }
});
