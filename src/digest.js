import nodemailer from 'nodemailer';
import { rankedFeed, aiConfig, LOCAL_MODEL } from './intelligence.js';
import { createHash } from 'node:crypto';

const email=/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
export function smtpConfig(env=process.env) {
  const host=env.SMTP_HOST?.trim(), port=Number(env.SMTP_PORT || 587);
  const from=env.NEWS_EMAIL_FROM?.trim(), to=env.NEWS_EMAIL_TO?.trim();
  const user=env.SMTP_USER?.trim(), pass=env.SMTP_PASS;
  if(!host||!/^[-a-z0-9.]+$/i.test(host)||![465,587].includes(port)||
    !email.test(from||'')||!email.test(to||'')||Boolean(user)!==Boolean(pass)) return null;
  return {from,to,transport:{host,port,secure:port===465,requireTLS:port!==465,
    ...(user?{auth:{user,pass}}:{}),connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000}};
}
const escapeHtml=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeUrl(value) {
  try {const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
export function buildDigest(articles, now=Date.now()) {
  const date=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeZone:'Asia/Kolkata'}).format(now);
  const subject='SaaS News Radar · '+date;
  const text=articles.map((a,i)=>(i+1)+'. '+a.title+'\n'+a.aiSummary+'\n'+a.source+' · '+a.url).join('\n\n');
  const html='<h2>SaaS News Radar</h2><p>Top '+articles.length+' stories · '+escapeHtml(date)+' IST</p><ol>'+
    articles.map(a=>'<li><h3>'+escapeHtml(a.title)+'</h3><p>'+escapeHtml(a.aiSummary)+'</p><p>'+
      escapeHtml(a.source)+(a.summaryModel===LOCAL_MODEL?' · Local NLP summary':' · Claude summary')+
      ' · <a href="'+escapeHtml(safeUrl(a.url)||'')+'">'+escapeHtml(a.url)+'</a></p></li>').join('')+'</ol>';
  return {subject,text:'Top '+articles.length+' stories · '+date+' IST\n\n'+text,html};
}
export function createDigestService(db,{env=process.env,sendMail}={}) {
  // A crash during SMTP can leave delivery ambiguous. Never automatically resend it.
  db.prepare("UPDATE digest_runs SET status='unknown',error='Delivery interrupted; check mailbox before retrying' WHERE status='sending'").run();
  const getLast=()=>db.prepare('SELECT id,cycle_key AS cycleKey,status,created_at AS createdAt,sent_at AS sentAt,error FROM digest_runs ORDER BY id DESC LIMIT 1').get() || null;
  function status() {
    return {configured:Boolean(smtpConfig(env)),aiConfigured:Boolean(aiConfig(env).key),last:getLast()};
  }
  async function verify() {
    const config=smtpConfig(env);
    if(!config) return {status:'unconfigured'};
    const transport=nodemailer.createTransport(config.transport);
    try {await transport.verify();return {status:'verified'};}
    catch {return {status:'failed',error:'SMTP authentication or connection failed'};}
    finally {transport.close();}
  }
  async function send(cycleKey,{now=Date.now()}={}) {
    const config=smtpConfig(env);
    const existing=db.prepare('SELECT * FROM digest_runs WHERE cycle_key=?').get(cycleKey);
    if(existing&&['sent','sending','unknown'].includes(existing.status)) return {status:existing.status,skipped:true};
    const model=aiConfig(env).model;
    const articles=rankedFeed(db,{limit:5,now});
    const valid=articles.length>0&&articles.every(a=>a.aiSummary&&
      (a.summaryModel===model||(a.summaryModel===LOCAL_MODEL&&env.NEWS_REQUIRE_CLAUDE!=='1'))&&safeUrl(a.url)&&
      db.prepare('SELECT content_hash FROM article_analysis WHERE article_id=?').get(a.id)?.content_hash===
      createHash('sha256').update(JSON.stringify([a.title,a.sourceSummary,a.summaryModel])).digest('hex'));
    const problem=!config?'SMTP or recipient not configured':!valid?'Current AI summaries unavailable':null;
    const payload=JSON.stringify(articles.map(({id,title,url,source,aiSummary})=>({id,title,url,source,aiSummary})));
    const stamp=new Date(now).toISOString();
    db.prepare(`INSERT INTO digest_runs(cycle_key,status,payload,created_at,error) VALUES (?,?,?,?,?)
      ON CONFLICT(cycle_key) DO UPDATE SET status=excluded.status,payload=excluded.payload,error=excluded.error`)
      .run(cycleKey,problem?'blocked':'pending',payload,stamp,problem);
    if(problem) return {status:'blocked',error:problem};
    const message=buildDigest(articles,now);
    const claimed=db.prepare("UPDATE digest_runs SET status='sending' WHERE cycle_key=? AND status='pending'").run(cycleKey);
    if(!claimed.changes) return {status:'sending',skipped:true};
    let transport;
    try {
      let result;
      if(sendMail) result=await sendMail({...message,from:config.from,to:config.to});
      else {
        transport=nodemailer.createTransport(config.transport);
        result=await transport.sendMail({...message,from:config.from,to:config.to});
      }
      db.prepare("UPDATE digest_runs SET status='sent',sent_at=?,message_id=?,error=NULL WHERE cycle_key=?")
        .run(new Date().toISOString(),String(result.messageId||'').slice(0,250),cycleKey);
      return {status:'sent',count:articles.length};
    } catch(e) {
      const status=['EAUTH','EENVELOPE','EMESSAGE'].includes(e.code)?'failed':'unknown';
      const error=status==='failed'?'SMTP rejected the message':'SMTP outcome uncertain; check mailbox before retrying';
      db.prepare('UPDATE digest_runs SET status=?,error=? WHERE cycle_key=?').run(status,error,cycleKey);
      return {status,error};
    } finally {transport?.close();}
  }
  return {status,send,verify};
}
