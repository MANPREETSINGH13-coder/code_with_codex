import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase, seedDemo } from '../src/database.js';
import { createApp } from '../src/server.js';

async function fixture(t,{demoMode=true}={}) {
  const db=openDatabase(':memory:');if(demoMode)seedDemo(db);
  const app=createApp(db,{demoMode});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port;
  t.after(async()=>{app.closeStreams();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));db.close();});
  async function request(path,{body,cookie,headers={}}={}) {
    const res=await fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',
      headers:{...(body===undefined?{}:{'Content-Type':'application/json','X-CareFlow':'1'}),...(cookie?{Cookie:cookie}:{}),...headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  return {base,request,db};
}
test('health and static entry respond',async t=>{
  const {base,request}=await fixture(t);
  assert.equal((await request('/health')).data.ok,true);
  const res=await fetch(base);assert.equal(res.status,200);
  assert.match(await res.text(),/CareFlow/);assert.ok(res.headers.get('content-security-policy'));
});
test('private endpoints require authentication',async t=>{
  const {request}=await fixture(t);
  assert.equal((await request('/state')).status,401);
});
test('demo sign-in, isolation and logout work',async t=>{
  const {request}=await fixture(t);
  const login=await request('/demo/login',{body:{id:'demo-patient2'}});
  assert.equal(login.status,200);assert.ok(login.cookie);
  const state=await request('/state',{cookie:login.cookie});
  assert.equal(state.data.user.role,'patient');assert.equal(state.data.appointments.length,0);
  assert.equal((await request('/auth/logout',{body:{},cookie:login.cookie})).status,200);
  assert.equal((await request('/state',{cookie:login.cookie})).status,401);
});
test('cross-origin mutations and missing CSRF header are rejected',async t=>{
  const {request}=await fixture(t);
  assert.equal((await request('/demo/login',{body:{id:'demo-patient'},headers:{Origin:'https://evil.example'}})).status,403);
  assert.equal((await request('/demo/login',{body:{id:'demo-patient'},headers:{'X-CareFlow':''}})).status,403);
});
test('demo login is disabled when not in demo mode',async t=>{
  const {request}=await fixture(t,{demoMode:false});
  assert.equal((await request('/demo/login',{body:{id:'demo-super'}})).status,403);
});
test('patient registration, duplicate detection and password login',async t=>{
  const {request}=await fixture(t);
  const body={name:'Test Patient',email:'test@example.com',password:'secure test password'};
  assert.equal((await request('/auth/register',{body})).status,201);
  assert.equal((await request('/auth/register',{body})).status,409);
  assert.equal((await request('/auth/login',{body:{email:body.email,password:'wrong'}})).status,401);
  const login=await request('/auth/login',{body});
  assert.equal(login.status,200);assert.equal(login.data.user.role,'patient');
});
test('role restrictions apply to staff and hospital creation',async t=>{
  const {request}=await fixture(t);
  const p=await request('/demo/login',{body:{id:'demo-patient'}});
  assert.equal((await request('/staff',{body:{},cookie:p.cookie})).status,403);
  const admin=await request('/demo/login',{body:{id:'demo-admin'}});
  const staff={name:'Dr Test',email:'doctor@example.com',password:'secure test password',role:'doctor',department:'Medicine'};
  assert.equal((await request('/staff',{body:staff,cookie:admin.cookie})).status,201);
  assert.equal((await request('/hospitals',{body:{},cookie:admin.cookie})).status,403);
  const network=await request('/demo/login',{body:{id:'demo-super'}});
  const hospital={hospitalName:'Test Hospital',name:'Test Admin',email:'admin@example.com',password:'secure test password'};
  assert.equal((await request('/hospitals',{body:hospital,cookie:network.cookie})).status,201);
});
test('HTTP booking and doctor approval update shared state',async t=>{
  const {request}=await fixture(t);
  const p=await request('/demo/login',{body:{id:'demo-patient2'}});
  const d=await request('/demo/login',{body:{id:'demo-doctor'}});
  const state=await request('/state',{cookie:p.cookie});
  const slot=state.data.slots.find(s=>s.doctor_id==='demo-doctor');
  const booking=await request('/appointments',{body:{slotId:slot.id},cookie:p.cookie});
  assert.equal(booking.status,201);
  const approved=await request('/appointments/'+booking.data.id+'/action',{body:{action:'approve'},cookie:d.cookie});
  assert.equal(approved.data.status,'approved');
  const updated=await request('/state',{cookie:p.cookie});
  assert.equal(updated.data.appointments[0].status,'approved');
});
test('authenticated live stream receives a booking refresh',async t=>{
  const {base,request}=await fixture(t);
  const p=await request('/demo/login',{body:{id:'demo-patient2'}});
  const stream=await fetch(base+'/api/events',{headers:{Cookie:p.cookie}});
  assert.equal(stream.status,200);
  const reader=stream.body.getReader(), decoder=new TextDecoder();
  assert.match(decoder.decode((await reader.read()).value),/event: ready/);
  const state=await request('/state',{cookie:p.cookie});
  const booking=await request('/appointments',{cookie:p.cookie,body:{slotId:state.data.slots[0].id}});
  assert.equal(booking.status,201);
  const result=await reader.read();
  assert.match(decoder.decode(result.value),/event: refresh/);
  await reader.cancel();
});
