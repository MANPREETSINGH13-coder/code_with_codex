import { id, localDay, nextToken, transaction } from './database.js';
import { notify } from './push.js';

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new ApiError(status, message); };
export const clean = (value, max=120) => typeof value === 'string' ? value.trim().slice(0,max) : '';
export const publicUser = u => ({ id:u.id, email:u.email, name:u.name, role:u.role,
  hospitalId:u.hospital_id, department:u.department });
const active = "'requested','approved','waiting','called','serving'";

export function createService(db, publish = () => {}) {
  const user = key => db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(key);
  const audit = (actor, action, target) => db.prepare('INSERT INTO audit VALUES (?,?,?,?,?)')
    .run(id(), actor.id, action, target, new Date().toISOString());
  const staffIds = hospital => db.prepare("SELECT id FROM users WHERE hospital_id=? AND role IN ('hospital_admin','reception') AND active=1")
    .all(hospital).map(x=>x.id);
  const audience = (hospital, doctor, patient) => [...staffIds(hospital), doctor, patient].filter(Boolean);
  const allPatients = () => db.prepare("SELECT id FROM users WHERE role='patient' AND active=1").all().map(x=>x.id);
  function event(actor, action, a, title, body) {
    const recipients = audience(a.hospital_id,a.doctor_id,a.patient_id);
    notify(db, recipients, title, body, a.id, action+':'+id());
    audit(actor, action, a.id);
    return recipients;
  }
  function slotFor(slotId) {
    return db.prepare(`SELECT s.*,u.name AS doctor_name,u.department,h.active AS hospital_active
      FROM slots s JOIN users u ON u.id=s.doctor_id JOIN hospitals h ON h.id=s.hospital_id
      WHERE s.id=? AND s.closed=0 AND u.active=1 AND h.active=1`).get(clean(slotId,100));
  }
  function ensureFree(s, exclude = '') {
    if (!s || s.starts_at <= new Date().toISOString()) fail(409,'This slot is unavailable.');
    if (db.prepare(`SELECT 1 FROM appointments WHERE slot_id=? AND id<>? AND status IN (${active})`).get(s.id,exclude))
      fail(409,'This slot is already booked. Choose another time.');
  }
  function ensurePatientFree(patientId, s, exclude='') {
    if(!patientId) return;
    if(db.prepare(`SELECT 1 FROM appointments a JOIN slots booked ON booked.id=a.slot_id
      WHERE a.patient_id=? AND a.id<>? AND a.status IN (${active})
      AND a.starts_at<? AND booked.ends_at>?`).get(patientId,exclude,s.ends_at,s.starts_at))
      fail(409,'The patient already has an overlapping appointment.');
  }
  function state(actor) {
    const hospitalFilter = actor.role === 'super_admin' || actor.role === 'patient' ? '' : actor.hospital_id;
    const hospitals = db.prepare('SELECT * FROM hospitals WHERE active=1 AND (?=\'\' OR id=?) ORDER BY name')
      .all(hospitalFilter,hospitalFilter);
    const doctors = db.prepare(`SELECT u.id,u.name,u.department,u.hospital_id,h.name AS hospital_name
      FROM users u JOIN hospitals h ON h.id=u.hospital_id
      WHERE u.role='doctor' AND u.active=1 AND h.active=1 AND (?='' OR u.hospital_id=?) ORDER BY u.name`)
      .all(hospitalFilter,hospitalFilter);
    const now = new Date().toISOString(), horizon = new Date(Date.now()+14*86400000).toISOString();
    let slots = db.prepare(`SELECT s.*,u.name AS doctor_name,u.department,h.name AS hospital_name,
      a.id AS appointment_id FROM slots s JOIN users u ON u.id=s.doctor_id JOIN hospitals h ON h.id=s.hospital_id
      LEFT JOIN appointments a ON a.slot_id=s.id AND a.status IN (${active})
      WHERE s.starts_at>=? AND s.starts_at<=? AND s.closed=0 AND u.active=1 AND h.active=1
      AND (?='' OR s.hospital_id=?) ORDER BY s.starts_at,u.name LIMIT 1500`)
      .all(now,horizon,hospitalFilter,hospitalFilter);
    if (actor.role==='doctor') slots=slots.filter(s=>s.doctor_id===actor.id);
    if (actor.role==='patient') slots=slots.filter(s=>!s.appointment_id);
    let appointments=[];
    if (actor.role!=='super_admin') {
      const scope = actor.role==='patient' ? 'a.patient_id=?' : actor.role==='doctor' ? 'a.doctor_id=?' : 'a.hospital_id=?';
      const key = actor.role==='patient'||actor.role==='doctor' ? actor.id : actor.hospital_id;
      appointments=db.prepare(`SELECT a.*,u.name AS doctor_name,u.department,h.name AS hospital_name
        FROM appointments a JOIN users u ON u.id=a.doctor_id JOIN hospitals h ON h.id=a.hospital_id
        WHERE ${scope} ORDER BY a.starts_at DESC LIMIT 300`).all(key);
    }
    const notifications=db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(actor.id);
    const staff=actor.role==='hospital_admin' ? db.prepare(`SELECT id,name,email,role,department FROM users
      WHERE hospital_id=? AND role IN ('doctor','reception') ORDER BY name`).all(actor.hospital_id) : [];
    return { user:publicUser(actor), hospitals, doctors, slots, appointments, notifications, staff, today:localDay() };
  }
  function createSlots(actor, input) {
    if (!['doctor','hospital_admin'].includes(actor.role)) fail(403,'Only doctors or hospital admins can create slots.');
    const doctor=actor.role==='doctor' ? user(actor.id) : user(clean(input.doctorId,100));
    if (!doctor || doctor.role!=='doctor' || doctor.hospital_id!==actor.hospital_id) fail(403,'Doctor is outside your hospital.');
    const duration=Number(input.duration), count=Number(input.count ?? 1);
    const start=Date.parse(input.startsAt);
    if (![15,30,45,60].includes(duration)||!Number.isInteger(count)||count<1||count>32||
        !Number.isFinite(start)||start<=Date.now()||start+count*duration*60000>Date.now()+90*86400000)
      fail(400,'Choose a future time, 15–60 minute duration and 1–32 slots within 90 days.');
    transaction(db,()=>{
      for(let i=0;i<count;i++) {
        const from=new Date(start+i*duration*60000).toISOString(), to=new Date(start+(i+1)*duration*60000).toISOString();
        if(db.prepare('SELECT 1 FROM slots WHERE doctor_id=? AND closed=0 AND starts_at<? AND ends_at>?').get(doctor.id,to,from))
          fail(409,'A slot overlaps an existing slot.');
        const closed=db.prepare('SELECT id FROM slots WHERE doctor_id=? AND starts_at=? AND closed=1').get(doctor.id,from);
        if(closed) db.prepare('UPDATE slots SET ends_at=?,closed=0 WHERE id=?').run(to,closed.id);
        else db.prepare('INSERT INTO slots(id,hospital_id,doctor_id,starts_at,ends_at) VALUES (?,?,?,?,?)')
          .run(id(),actor.hospital_id,doctor.id,from,to);
      }
      audit(actor,'slots_created',doctor.id);
    });
    publish([...allPatients(),...staffIds(actor.hospital_id),doctor.id]);
    return { created:count };
  }
  function closeSlot(actor, slotId) {
    const s=slotFor(slotId);
    if(!s) fail(404,'Slot not found.');
    if(!['doctor','hospital_admin'].includes(actor.role)||s.hospital_id!==actor.hospital_id||
       (actor.role==='doctor'&&s.doctor_id!==actor.id)) fail(403,'Access denied.');
    transaction(db,()=>{ ensureFree(s); db.prepare('UPDATE slots SET closed=1 WHERE id=?').run(s.id); audit(actor,'slot_closed',s.id); });
    publish([...allPatients(),...staffIds(s.hospital_id),s.doctor_id]);
    return { closed:true };
  }
  function book(actor, input) {
    if(!['patient','reception','hospital_admin'].includes(actor.role)) fail(403,'Booking access denied.');
    const patient=actor.role==='patient' ? actor : db.prepare("SELECT * FROM users WHERE email=? AND role='patient' AND active=1")
      .get(clean(input.patientEmail,254).toLowerCase());
    if(!patient) fail(404,'Registered patient email not found.');
    const s=slotFor(input.slotId);
    if(!s) fail(404,'Slot not found.');
    if(actor.role!=='patient'&&s.hospital_id!==actor.hospital_id) fail(403,'Access denied.');
    let appointmentId, recipients;
    transaction(db,()=>{
      ensureFree(s);
      ensurePatientFree(patient.id,s);
      appointmentId=id(); const now=new Date().toISOString();
      db.prepare(`INSERT INTO appointments(id,slot_id,hospital_id,doctor_id,patient_id,patient_name,starts_at,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'requested',?,?)`).run(appointmentId,s.id,s.hospital_id,s.doctor_id,patient.id,patient.name,s.starts_at,now,now);
      const a=db.prepare('SELECT * FROM appointments WHERE id=?').get(appointmentId);
      recipients=event(actor,'appointment_requested',a,'New appointment request','An appointment has been requested. Open CareFlow for details.');
    });
    publish([...recipients,...allPatients()]);
    return { id:appointmentId, status:'requested' };
  }
  function action(actor, appointmentId, input) {
    const a=db.prepare('SELECT * FROM appointments WHERE id=?').get(clean(appointmentId,100));
    if(!a) fail(404,'Appointment not found.');
    const ownPatient=actor.role==='patient'&&a.patient_id===actor.id;
    const ownDoctor=actor.role==='doctor'&&a.doctor_id===actor.id;
    const staff=['hospital_admin','reception'].includes(actor.role)&&actor.hospital_id===a.hospital_id;
    if(!ownPatient&&!ownDoctor&&!staff) fail(403,'Access denied.');
    const act=clean(input.action,30), now=new Date().toISOString();
    let recipients, status;
    transaction(db,()=>{
      // Re-read inside the write transaction to enforce transitions on the latest state.
      const current=db.prepare('SELECT * FROM appointments WHERE id=?').get(a.id);
      status=current.status;
      let token=current.token, slotId=current.slot_id, startsAt=current.starts_at;
      if(act==='approve'||act==='reject') {
        if(!ownDoctor||status!=='requested') fail(409,'Only the assigned doctor can review a request.');
        status=act==='approve'?'approved':'rejected';
        if(status==='approved') token=nextToken(db,a.hospital_id,localDay(new Date(startsAt)));
      } else if(act==='cancel') {
        if(!(ownPatient||staff)||!['requested','approved','waiting'].includes(status)) fail(409,'Cannot cancel this appointment.');
        status='cancelled';
      } else if(act==='reschedule') {
        if(!(ownPatient||staff)||!['requested','approved'].includes(status)) fail(409,'Cannot reschedule this appointment.');
        const s=slotFor(input.slotId);
        if(!s||s.doctor_id!==a.doctor_id||s.hospital_id!==a.hospital_id||s.id===a.slot_id) fail(400,'Choose another slot with the same doctor.');
        ensureFree(s,a.id); ensurePatientFree(a.patient_id,s,a.id);
        slotId=s.id; startsAt=s.starts_at; token=null; status='requested';
      } else if(act==='checkin') {
        if(!(ownPatient||staff)||status!=='approved'||localDay(new Date(startsAt))!==localDay()) fail(409,'Check-in requires an approved visit today.');
        status='waiting';
      } else if(act==='call') {
        if(!staff||status!=='waiting') fail(409,'Only waiting appointments can be called by reception.');
        status='called';
      } else if(act==='start') {
        if(!ownDoctor||!['waiting','called'].includes(status)) fail(409,'Doctor can start only a checked-in visit.');
        status='serving';
      } else if(act==='complete') {
        if(!ownDoctor||status!=='serving') fail(409,'Start the consultation before completing it.');
        status='completed';
      } else fail(400,'Unsupported action.');
      db.prepare('UPDATE appointments SET status=?,token=?,slot_id=?,starts_at=?,updated_at=? WHERE id=?')
        .run(status,token,slotId,startsAt,now,a.id);
      recipients=event(actor,'appointment_'+act,a,'Appointment '+status,'An appointment status has changed. Open CareFlow for details.');
    });
    publish([...recipients,...allPatients()]);
    return { id:a.id,status };
  }
  function walkIn(actor,input) {
    if(!['hospital_admin','reception'].includes(actor.role)) fail(403,'Reception access required.');
    const doctor=user(clean(input.doctorId,100)), name=clean(input.name);
    if(!doctor||doctor.role!=='doctor'||doctor.hospital_id!==actor.hospital_id||name.length<2) fail(400,'Enter a name and a doctor at your hospital.');
    let appointmentId, recipients;
    transaction(db,()=>{
      appointmentId=id(); const now=new Date().toISOString(), token=nextToken(db,actor.hospital_id,localDay());
      db.prepare(`INSERT INTO appointments(id,hospital_id,doctor_id,patient_name,starts_at,status,token,created_at,updated_at)
        VALUES (?,?,?,?,?,'waiting',?,?,?)`).run(appointmentId,actor.hospital_id,doctor.id,name,now,token,now,now);
      const a=db.prepare('SELECT * FROM appointments WHERE id=?').get(appointmentId);
      recipients=event(actor,'walk_in',a,'Walk-in registered','A walk-in has joined the queue.');
    });
    publish(recipients); return { id:appointmentId,status:'waiting' };
  }
  function reminders() {
    const now=new Date().toISOString(), until=new Date(Date.now()+15*60000).toISOString(), recipients=[];
    transaction(db,()=>{
      const due=db.prepare("SELECT * FROM appointments WHERE status='approved' AND starts_at>? AND starts_at<=?").all(now,until);
      for(const a of due) {
        const created=notify(db,[a.patient_id],'Appointment reminder','Your appointment is coming up. Open CareFlow for details.',a.id,'reminder:'+a.id+':'+a.starts_at);
        if(created && a.patient_id) recipients.push(a.patient_id);
      }
    });
    if(recipients.length) publish(recipients);
  }
  return { state,createSlots,closeSlot,book,action,walkIn,reminders };
}
