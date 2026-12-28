const app=document.querySelector('#app'), modal=document.querySelector('#modal');
const content=document.querySelector('#modal-content'), toast=document.querySelector('#toast');
let config, state, page='Overview', stream, timer, refreshTimer, authMode='login', connected=false, revision=0;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,options)=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',...options}).format(new Date(v));
const date=v=>fmt(v,{day:'numeric',month:'short',year:'numeric'});
const time=v=>fmt(v,{hour:'numeric',minute:'2-digit',hour12:true});
const day=v=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(v)).reduce((a,p)=>(a[p.type]=p.value,a),{});
const dateKey=v=>{const d=day(v);return d.year+'-'+d.month+'-'+d.day;};
const roleName={super_admin:'Network Admin',hospital_admin:'Hospital Admin',doctor:'Doctor',reception:'Reception',patient:'Patient'};
const icons={'Overview':'◫','Find slots':'◷','Appointments':'▤','Live queue':'◉','Manage slots':'▦','Team':'♙','Hospitals':'✚','Alerts':'♧','Settings':'⚙'};
function message(text){toast.textContent=text;clearTimeout(timer);timer=setTimeout(()=>toast.textContent='',4000);}
async function api(path,body){
  const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-CareFlow':'1'},body:JSON.stringify(body)};
  const res=await fetch('/api'+path,options);
  let data;try{data=await res.json();}catch{throw Error('Server response was invalid.');}
  if(!res.ok){const error=Error(data.error||'Request failed.');error.status=res.status;throw error;}
  return data;
}
function closeStream(){if(stream)stream.close();stream=null;connected=false;}
function brand(){return '<div class="brand"><span class="mark">✚</span><span>CareFlow<small>Clinical scheduling</small></span></div>';}
function button(label,action,id='',cls='small'){return '<button type="button" class="'+cls+'" data-action="'+esc(action)+'" data-id="'+esc(id)+'">'+esc(label)+'</button>';}
function showAuth(){
  closeStream();state=null;modal.close();
  app.innerHTML='<main class="auth"><div class="auth-wrap"><section class="auth-intro">'+brand()+
    '<div><div class="eyebrow">Hospital operations</div><h1>Care that stays in sync.</h1><p>Book consultations, manage appointments and keep the hospital queue moving in real time.</p></div>'+
    '<div class="feature"><b>◷</b> Doctor availability and booking</div><div class="feature"><b>◉</b> Live reception queue</div><div class="feature"><b>♧</b> Appointment alerts and reminders</div></section>'+
    '<section class="auth-panel"><h2>'+(authMode==='register'?'Create patient account':'Sign in to CareFlow')+'</h2>'+
    '<form class="form" data-form="'+authMode+'">'+(authMode==='register'?field('Full name','name','text','',true):'')+
    field('Email','email','email','',true)+field('Password','password','password','',true)+
    (authMode==='register'?'<div class="hint">Use at least 12 characters.</div>':'')+
    '<button class="primary" type="submit">'+(authMode==='register'?'Create account':'Sign in')+'</button></form>'+
    '<p class="hint">'+(authMode==='register'?'Already registered? ':'New patient? ')+
    button(authMode==='register'?'Sign in':'Create an account','auth-toggle','','text-button')+'</p>'+
    (config?.demoMode?'<div class="divider"></div><div class="eyebrow">Explore demo accounts</div><div class="demo-grid">'+
      [['Patient','demo-patient'],['Doctor','demo-doctor'],['Reception','demo-reception'],['Hospital admin','demo-admin'],['Network admin','demo-super'],['Second patient','demo-patient2']].map(([label,id])=>button(label,'demo',id,'secondary')).join('')+
      '</div><p class="hint">Local demonstration accounts use sample data.</p>':'')+'</section></div></main>';
}
function field(label,name,type='text',value='',required=false){return '<label>'+esc(label)+'<input name="'+esc(name)+'" type="'+type+'" value="'+esc(value)+'" '+(required?'required':'')+
  (type==='password'?' minlength="12" maxlength="128" autocomplete="current-password"':' maxlength="254"')+'></label>';}
function pages(){
  const role=state.user.role;
  const specific={patient:['Find slots','Appointments'],doctor:['Appointments','Live queue','Manage slots'],
    reception:['Find slots','Appointments','Live queue'],hospital_admin:['Find slots','Appointments','Live queue','Manage slots','Team'],
    super_admin:['Hospitals']};
  return ['Overview',...(specific[role]||[]),'Alerts','Settings'];
}
function nav(p){page=p;render();}
function connect(){
  closeStream();stream=new EventSource('/api/events');
  stream.onopen=()=>{connected=true;updateLive();};
  stream.onerror=()=>{connected=false;updateLive();};
  stream.addEventListener('refresh',()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refresh().catch(()=>{}),100);});
}
function updateLive(){const el=document.querySelector('#live');if(el){el.className='live'+(connected?'':' off');el.textContent=connected?'Live connected':'Reconnecting';}}
async function refresh(){
  const rev=++revision;
  try{const fresh=await api('/state');if(rev!==revision)return;state=fresh;if(!pages().includes(page))page='Overview';render();}
  catch(e){if(e.status===401)showAuth();else throw e;}
}
async function enter(){page='Overview';await refresh();if(state)connect();}
function tag(status){return '<span class="tag '+esc(status)+'">'+esc(status)+'</span>';}
function empty(text){return '<div class="empty">'+esc(text)+'</div>';}
function panel(title,body,extra=''){return '<section class="panel"><div class="panel-head"><h2>'+esc(title)+'</h2>'+extra+'</div>'+body+'</section>';}
function metric(symbol,n,label){return '<div class="metric"><div class="symbol">'+symbol+'</div><strong>'+esc(n)+'</strong><span>'+esc(label)+'</span></div>';}
const queueStatuses=['waiting','called','serving'];
function todayAppointments(){return state.appointments.filter(a=>dateKey(a.starts_at)===state.today);}
function render(){
  if(!state)return;
  const u=state.user, unread=state.notifications.filter(n=>!n.read_at).length;
  app.innerHTML='<div class="shell"><aside class="sidebar">'+brand()+'<div><div class="nav-label">Workspace</div><nav class="nav">'+
    pages().map(p=>'<button type="button" data-action="nav" data-id="'+esc(p)+'" class="'+(p===page?'active':'')+'"><span class="navicon">'+icons[p]+'</span>'+esc(p)+(p==='Alerts'&&unread?' · '+unread:'')+'</button>').join('')+
    '</nav></div><div class="sidebar-bottom"><strong>'+esc(u.name)+'</strong><br>'+esc(roleName[u.role])+'<br>'+button('Sign out','logout','','text-button')+'</div></aside>'+
    '<main class="main"><header class="topbar"><div><div class="eyebrow muted">'+esc(roleName[u.role])+' workspace</div><h1>'+esc(page)+'</h1></div>'+
    '<div class="top-actions"><span id="live" class="live '+(connected?'':'off')+'">'+(connected?'Live connected':'Reconnecting')+'</span>'+
    button('Sign out','logout','','secondary')+'</div></header><div id="view">'+view()+'</div></main></div>';
}
function view(){
  if(page==='Overview')return overview();
  if(page==='Find slots')return slotsView();
  if(page==='Appointments')return appointmentsView(state.appointments);
  if(page==='Live queue')return queueView();
  if(page==='Manage slots')return manageView();
  if(page==='Team')return teamView();
  if(page==='Hospitals')return hospitalsView();
  if(page==='Alerts')return alertsView();
  return settingsView();
}
function overview(){
  const today=todayAppointments(), role=state.user.role;
  const target=role==='patient'?'Find slots':role==='super_admin'?'Hospitals':'Appointments';
  const upcoming=state.appointments.filter(a=>['requested','approved','waiting','called','serving'].includes(a.status)&&dateKey(a.starts_at)>=state.today)
    .sort((a,b)=>a.starts_at.localeCompare(b.starts_at)).slice(0,4);
  return '<section class="hero"><div class="eyebrow">CareFlow command center</div><h2>Welcome, '+esc(state.user.name)+'</h2>'+
    '<p>Monitor your schedule, appointments and live updates from one workspace.</p>'+button('Open '+target,'nav',target,'primary')+'</section>'+
    '<div class="metrics">'+metric('▤',today.length,'Visits today')+metric('◉',today.filter(a=>queueStatuses.includes(a.status)).length,'In live queue')+
    metric('◷',role==='super_admin'?state.hospitals.length:state.slots.filter(s=>!s.appointment_id).length,role==='super_admin'?'Hospitals':'Open slots · 14 days')+
    metric('♧',state.notifications.filter(n=>!n.read_at).length,'Unread alerts')+'</div>'+
    (role==='super_admin'?hospitalsView():panel('Upcoming appointments',appointmentList(upcoming)))+
    panel('Recent alerts',alertList(state.notifications.slice(0,3)),button('All alerts','nav','Alerts'));
}
function appointmentList(items){
  if(!items.length)return empty('No appointments to show.');
  return '<div class="list">'+items.map(a=>{
    const role=state.user.role, staff=['reception','hospital_admin'].includes(role), own=role==='patient', doctor=role==='doctor';
    let actions=[];
    const add=(label,act)=>actions.push(button(label,'appointment-action',a.id+'|'+act));
    if(doctor&&a.status==='requested'){add('Approve','approve');add('Reject','reject');}
    if((own||staff)&&['requested','approved','waiting'].includes(a.status))add('Cancel','cancel');
    if((own||staff)&&['requested','approved'].includes(a.status))actions.push(button('Reschedule','reschedule',a.id));
    if((own||staff)&&a.status==='approved'&&dateKey(a.starts_at)===state.today)add('Check in','checkin');
    if(staff&&a.status==='waiting')add('Call token','call');
    if(doctor&&['waiting','called'].includes(a.status))add('Start visit','start');
    if(doctor&&a.status==='serving')add('Complete','complete');
    return '<article class="list-item"><div class="row"><h3>'+esc(role==='patient'?a.doctor_name:a.patient_name)+'</h3>'+tag(a.status)+'</div>'+
      '<p class="meta">'+esc(a.doctor_name)+' · '+esc(a.hospital_name)+'</p><div class="meta">'+date(a.starts_at)+' · '+time(a.starts_at)+(a.token?' · Token #'+a.token:'')+'</div>'+
      (actions.length?'<div class="actions">'+actions.join('')+'</div>':'')+'</article>';
  }).join('')+'</div>';
}
function appointmentsView(items){return panel('Appointment records',appointmentList(items));}
function queueView(){
  const q=todayAppointments().filter(a=>queueStatuses.includes(a.status)).sort((a,b)=>(a.token||0)-(b.token||0));
  return panel('Live queue · today',appointmentList(q),'<span class="live">Live updates</span>')+
    (['hospital_admin','reception'].includes(state.user.role)?button('Register walk-in','walk-in','','primary'):'');
}
function slotsView(){
  const slots=state.slots.filter(s=>!s.appointment_id);
  return panel('Available appointments','<div class="filter"><input id="slot-search" placeholder="Search doctor, specialty or hospital" aria-label="Search slots">'+
    '<input id="slot-date" type="date" aria-label="Filter date"></div><div id="slot-results">'+slotCards(slots.slice(0,60))+'</div>');
}
function slotCards(slots){
  if(!slots.length)return empty('No available slots match your search.');
  return '<div class="grid">'+slots.map(s=>'<article class="card"><div class="card-head"><span class="tag approved">Available</span><span class="meta">'+Math.round((Date.parse(s.ends_at)-Date.parse(s.starts_at))/60000)+' min slot</span></div>'+
    '<h3 class="section-gap">'+esc(s.doctor_name)+'</h3><p class="muted">'+esc(s.department)+' · '+esc(s.hospital_name)+'</p>'+
    '<div class="meta">'+date(s.starts_at)+' · '+time(s.starts_at)+'</div><div class="actions">'+button('Book appointment','book',s.id,'primary')+'</div></article>').join('')+'</div>'+
    '<p class="hint">Showing up to 60 matching slots. Filter by date or doctor to narrow results.</p>';
}
function manageView(){
  const slots=state.slots.slice(0,80);
  return panel('Doctor availability','<p class="hint">Create future slots in India Standard Time.</p>'+button('Create slots','create-slots','','primary'))+
    panel('Scheduled slots',slots.length?'<div class="list">'+slots.map(s=>'<div class="list-item"><div class="row"><strong>'+esc(s.doctor_name)+'</strong>'+
      (s.appointment_id?tag('approved'):button('Close slot','close-slot',s.id))+'</div><div class="meta">'+date(s.starts_at)+' · '+time(s.starts_at)+'</div></div>').join('')+'</div>':empty('No slots yet.'));
}
function teamView(){return panel('Hospital team',button('Add team member','add-staff','','primary'))+
  panel('Staff directory',state.staff.length?'<div class="list">'+state.staff.map(u=>'<div class="list-item"><strong>'+esc(u.name)+'</strong><div class="meta">'+esc(roleName[u.role])+' · '+esc(u.department||u.email)+'</div></div>').join('')+'</div>':empty('No staff yet.'));}
function hospitalsView(){return panel('Hospital network',button('Add hospital','add-hospital','','primary'))+
  panel('Hospitals',state.hospitals.length?'<div class="list">'+state.hospitals.map(h=>'<div class="list-item"><strong>'+esc(h.name)+'</strong> '+tag('approved')+'</div>').join('')+'</div>':empty('No hospitals yet.'));}
function alertList(items){return items.length?'<div class="list">'+items.map(n=>'<div class="list-item '+(!n.read_at?'unread':'')+'"><strong>'+esc(n.title)+'</strong><p class="meta">'+esc(n.body)+'</p><span class="meta">'+date(n.created_at)+' · '+time(n.created_at)+'</span></div>').join('')+'</div>':empty('No alerts yet. Appointment updates will appear here.');}
function alertsView(){return panel('Notification inbox',alertList(state.notifications),button('Mark all read','read'));}
function settingsView(){return panel('Notifications','<p class="muted">Enable browser and phone push on a supported device. A secure HTTPS deployment and server push keys are required for remote phones.</p>'+
  '<div class="actions">'+button('Enable push alerts','enable-push','','primary')+button('Disable on this device','disable-push','','secondary')+'</div>'+
  '<p class="hint">Server push '+(config.pushEnabled?'is configured.':'is not configured. In-app live alerts still work.')+' On iPhone, add CareFlow to the Home Screen and enable alerts from the installed app.</p>')+
  panel('Account','<p><strong>'+esc(state.user.name)+'</strong></p><p class="muted">'+esc(state.user.email)+' · '+esc(roleName[state.user.role])+'</p>');}
function dialog(title,form,fields,extra=''){
  content.innerHTML='<div class="row"><h2>'+esc(title)+'</h2>'+button('Close','close-modal','','small')+'</div>'+
    '<form class="form" data-form="'+esc(form)+'">'+fields+extra+'<button type="submit" class="primary">Confirm</button></form>';
  if(!modal.open)modal.showModal();
}
function selectField(label,name,options){return '<label>'+esc(label)+'<select name="'+esc(name)+'" required><option value="">Select</option>'+
  options.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('')+'</select></label>';}
function doctorField(){return selectField('Doctor','doctorId',state.doctors.map(d=>[d.id,d.name+' · '+d.department]));}
function findSlot(id){return state.slots.find(s=>s.id===id);}
function openBook(id){
  const s=findSlot(id);if(!s)throw Error('Slot no longer available.');
  dialog('Book appointment','book','<p class="muted">'+esc(s.doctor_name)+' · '+date(s.starts_at)+' '+time(s.starts_at)+'</p>'+
    (state.user.role==='patient'?'':field('Registered patient email','patientEmail','email','',true)),
    '<input type="hidden" name="slotId" value="'+esc(id)+'">');
}
function reschedule(id){
  const a=state.appointments.find(x=>x.id===id);if(!a)throw Error('Appointment not found.');
  let slots=state.slots.filter(s=>s.doctor_id===a.doctor_id&&!s.appointment_id&&s.id!==a.slot_id);
  if(!slots.length)throw Error('No alternative slots available for this doctor.');
  dialog('Reschedule appointment','reschedule',selectField('New slot','slotId',slots.slice(0,100).map(s=>[s.id,date(s.starts_at)+' · '+time(s.starts_at)])),
    '<input type="hidden" name="appointmentId" value="'+esc(id)+'">');
}
function createSlots(){
  dialog('Create availability','create-slots',(state.user.role==='doctor'?'':doctorField())+
    '<label>Start date and time (IST)<input type="datetime-local" name="startsAt" required></label>'+
    selectField('Duration','duration',[[15,'15 minutes'],[30,'30 minutes'],[45,'45 minutes'],[60,'60 minutes']])+
    '<label>Number of consecutive slots<input type="number" name="count" min="1" max="32" value="1" required></label>');
}
function filterSlots(){
  const search=(document.querySelector('#slot-search')?.value||'').toLowerCase(), d=document.querySelector('#slot-date')?.value;
  const list=state.slots.filter(s=>!s.appointment_id&&(!d||dateKey(s.starts_at)===d)&&
    [s.doctor_name,s.department,s.hospital_name].join(' ').toLowerCase().includes(search));
  document.querySelector('#slot-results').innerHTML=slotCards(list.slice(0,60));
}
async function mutate(path,body){await api(path,body);modal.close();await refresh();message('Saved successfully.');}
async function enablePush(){
  if(!config.pushEnabled)throw Error('Configure VAPID keys on the server to enable phone push.');
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window))throw Error('Push is unsupported in this browser.');
  if(await Notification.requestPermission()!=='granted')throw Error('Notification permission was not granted.');
  const reg=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
  const key=config.vapidPublicKey.replace(/-/g,'+').replace(/_/g,'/');
  const bytes=Uint8Array.from(atob(key+'='.repeat((4-key.length%4)%4)),c=>c.charCodeAt(0));
  const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  await api('/push/subscribe',{subscription:sub.toJSON()});message('Push alerts enabled on this device.');
}
async function disablePush(){
  if(!('serviceWorker' in navigator))throw Error('Service workers are unavailable.');
  const reg=await navigator.serviceWorker.getRegistration('/');const sub=reg&&await reg.pushManager.getSubscription();
  if(!sub){message('No push subscription on this device.');return;}
  await api('/push/unsubscribe',{endpoint:sub.endpoint});await sub.unsubscribe();message('Push disabled on this device.');
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action]');if(!b)return;
  const action=b.dataset.action,id=b.dataset.id;
  try{
    if(action==='nav')return nav(id);
    if(action==='close-modal')return modal.close();
    if(action==='auth-toggle'){authMode=authMode==='login'?'register':'login';return showAuth();}
    if(action==='demo'){await api('/demo/login',{id});return await enter();}
    if(action==='logout'){await api('/auth/logout',{});revision++;authMode='login';return showAuth();}
    if(action==='book')return openBook(id);
    if(action==='reschedule')return reschedule(id);
    if(action==='create-slots')return createSlots();
    if(action==='close-slot')return await mutate('/slots/'+id+'/close',{});
    if(action==='appointment-action'){
      const [aid,act]=id.split('|');
      if(act==='cancel'&&!confirm('Cancel this appointment?'))return;
      return await mutate('/appointments/'+aid+'/action',{action:act});
    }
    if(action==='walk-in')return dialog('Register walk-in','walk-in',field('Patient name','name','text','',true)+doctorField());
    if(action==='add-staff')return dialog('Add team member','add-staff',field('Full name','name','text','',true)+field('Email','email','email','',true)+
      field('Temporary password','password','password','',true)+selectField('Role','role',[['doctor','Doctor'],['reception','Reception']])+field('Department (required for doctors)','department'));
    if(action==='add-hospital')return dialog('Add hospital','add-hospital',field('Hospital name','hospitalName','text','',true)+field('Admin name','name','text','',true)+
      field('Admin email','email','email','',true)+field('Admin password','password','password','',true));
    if(action==='read')return await mutate('/notifications/read',{});
    if(action==='enable-push')return await enablePush();
    if(action==='disable-push')return await disablePush();
  }catch(err){message(err.message);}
});
document.addEventListener('input',e=>{if(['slot-search','slot-date'].includes(e.target.id))filterSlots();});
document.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-form]');if(!form)return;e.preventDefault();
  const kind=form.dataset.form, body=Object.fromEntries(new FormData(form)), submit=form.querySelector('[type=submit]');
  submit.disabled=true;
  try{
    if(kind==='login'||kind==='register'){await api('/auth/'+kind,body);await enter();return;}
    if(kind==='book')await mutate('/appointments',body);
    if(kind==='reschedule')await mutate('/appointments/'+body.appointmentId+'/action',{action:'reschedule',slotId:body.slotId});
    if(kind==='create-slots'){
      body.startsAt=new Date(body.startsAt+'+05:30').toISOString();body.duration=Number(body.duration);body.count=Number(body.count);
      await mutate('/slots',body);
    }
    if(kind==='walk-in')await mutate('/walk-ins',body);
    if(kind==='add-staff')await mutate('/staff',body);
    if(kind==='add-hospital')await mutate('/hospitals',body);
  }catch(err){message(err.message);}finally{submit.disabled=false;}
});
(async()=>{try{config=await api('/config');const me=await api('/me');if(me.user)await enter();else showAuth();}
  catch(e){app.innerHTML='<main class="loading">Unable to connect to CareFlow. Reload the page to retry.</main>';message(e.message);}})();
