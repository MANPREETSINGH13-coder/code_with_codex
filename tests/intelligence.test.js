import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/database.js';
import { sameStory,rankArticle,analyzeArticles,rankedFeed,summarizeTop,localSummary,LOCAL_MODEL } from '../src/intelligence.js';
import { smtpConfig,createDigestService,buildDigest } from '../src/digest.js';

const now=Date.parse('2026-12-27T06:00:00Z');
const env={ANTHROPIC_API_KEY:'test-key',ANTHROPIC_MODEL:'test-model',SMTP_HOST:'smtp.example.com',
  SMTP_PORT:'465',SMTP_USER:'user',SMTP_PASS:'test-password',NEWS_EMAIL_FROM:'a@example.com',NEWS_EMAIL_TO:'b@example.com'};
function seed(db) {
  const insert=db.prepare(`INSERT INTO articles(source_id,publisher_name,title,canonical_url,summary,category,
    published_at,publication_evidence,date_verified,collected_at) VALUES (1,'Test',?,?,?,'SaaS',?,'feed',1,?)`);
  const titles=['SaaS billing platform adds usage pricing','Cloud security startup raises funding',
    'GitHub developer tools introduce code review','AI software agents gain new controls',
    'Healthcare software improves patient scheduling','SaaS billing platform adds usage pricing today',
    'Local football team wins final'];
  for(const [i,title] of titles.entries()) insert.run(title,'https://example.com/story/'+i,
    'A short publisher excerpt about the announcement.',new Date(now-i*60000).toISOString(),new Date(now).toISOString());
}
async function fakeAI(url,options) {
  assert.equal(url,'https://api.anthropic.com/v1/messages');
  const input=JSON.parse(JSON.parse(options.body).messages[0].content);
  return Response.json({content:[{type:'text',text:JSON.stringify(input.map(a=>({id:a.id,
    summary:'The announcement describes '+a.title.toLowerCase()+'.'})))}]});
}
test('similar headlines group while different versions stay separate',()=>{
  assert.equal(sameStory('SaaS billing platform adds usage pricing','SaaS billing platform adds usage pricing today'),true);
  assert.equal(sameStory('Cloud SDK 2 adds new tools','Cloud SDK 3 adds new tools'),false);
  assert.equal(sameStory('Cloud security breach reported','Football team wins final'),false);
});
test('ranking filters irrelevant, stale and future articles',()=>{
  assert.equal(rankArticle({title:'Football final',publishedAt:new Date(now).toISOString()},now).eligible,false);
  for(const offset of [-86400001,1]) assert.equal(rankArticle({title:'SaaS release',
    publishedAt:new Date(now+offset).toISOString()},now).eligible,false);
  assert.ok(rankArticle({title:'SaaS cloud software',publishedAt:new Date(now).toISOString()},now).score>0);
});
test('ranking, AI summaries and cache preserve direct URLs',async()=>{
  const db=openDatabase(':memory:');try{
    seed(db);const ranking=analyzeArticles(db,now);
    assert.equal(ranking.eligible,6);assert.equal(ranking.unique,5);assert.equal(ranking.duplicates,1);
    const result=await summarizeTop(db,{env,now,fetchImpl:fakeAI});
    assert.equal(result.status,'success');assert.equal(result.summarized,5);
    const feed=rankedFeed(db,{limit:5,now});
    assert.equal(feed.length,5);assert.ok(feed.every(a=>a.summaryType==='ai'&&a.url.startsWith('https://')));
    const cached=await summarizeTop(db,{env,now,fetchImpl:()=>{throw Error('unexpected call');}});
    assert.equal(cached.cached,5);
    db.prepare('UPDATE articles SET summary=? WHERE id=?').run('Changed excerpt',feed[0].id);
    assert.equal(rankedFeed(db,{limit:5,now})[0].summaryType,'publisher');
  }finally{db.close();}
});
test('AI authentication and malformed output fail visibly without fabricated summaries',async()=>{
  const db=openDatabase(':memory:');try{
    seed(db);analyzeArticles(db,now);
    const strict={...env,NEWS_REQUIRE_CLAUDE:'1'};
    const denied=await summarizeTop(db,{env:strict,now,fetchImpl:async()=>new Response('',{status:401})});
    assert.equal(denied.error,'Anthropic HTTP 401');
    const invalid=await summarizeTop(db,{env:strict,now,fetchImpl:async()=>Response.json({content:[{type:'text',text:'{}'}]})});
    assert.equal(invalid.status,'failed');
    assert.ok(rankedFeed(db,{now}).every(a=>a.summaryType==='publisher'));
    assert.equal((await summarizeTop(db,{env:{NEWS_REQUIRE_CLAUDE:'1'},now})).status,'unconfigured');
  }finally{db.close();}
});
test('SMTP configuration and digest escaping reject unsafe inputs',()=>{
  assert.equal(smtpConfig({...env,NEWS_EMAIL_TO:'a@example.com,b@example.com'}),null);
  assert.equal(smtpConfig({...env,SMTP_PASS:''}),null);
  assert.equal(smtpConfig(env).transport.secure,true);
  const message=buildDigest([{title:'<script>',aiSummary:'<b>hello</b>',source:'Test',url:'https://example.com/story'}],now);
  assert.ok(!message.html.includes('<script>'));assert.ok(message.html.includes('https://example.com/story'));
  assert.ok(message.text.includes('https://example.com/story'));
});
test('digest sends once per cycle and never sends missing AI summaries',async()=>{
  const db=openDatabase(':memory:');try{
    seed(db);analyzeArticles(db,now);
    const sent=[];const digest=createDigestService(db,{env,sendMail:async m=>{sent.push(m);return {messageId:'test'};}});
    assert.equal((await digest.send('cycle1',{now})).status,'blocked');
    await summarizeTop(db,{env,now,fetchImpl:fakeAI});
    assert.equal((await digest.send('cycle1',{now})).status,'sent');
    assert.equal((await digest.send('cycle1',{now})).skipped,true);
    assert.equal(sent.length,1);assert.equal(sent[0].to,'b@example.com');
    assert.equal((sent[0].text.match(/https:\/\/example.com\/story\//g)||[]).length,5);
    assert.equal((await digest.send('cycle2',{now})).status,'sent');assert.equal(sent.length,2);
  }finally{db.close();}
});
test('uncertain SMTP delivery is not retried automatically',async()=>{
  const db=openDatabase(':memory:');try{
    seed(db);analyzeArticles(db,now);await summarizeTop(db,{env,now,fetchImpl:fakeAI});
    let calls=0;const digest=createDigestService(db,{env,sendMail:async()=>{calls++;throw Error('connection lost');}});
    assert.equal((await digest.send('cycle',{now})).status,'unknown');
    assert.equal((await digest.send('cycle',{now})).skipped,true);assert.equal(calls,1);
  }finally{db.close();}
});
test('local extractive NLP is labeled and can supply the app after API failure',async()=>{
  const db=openDatabase(':memory:');try{
    seed(db);analyzeArticles(db,now);
    const result=await summarizeTop(db,{env,now,fetchImpl:async()=>new Response('',{status:401})});
    assert.equal(result.status,'local');assert.equal(result.error,'Anthropic HTTP 401');
    const feed=rankedFeed(db,{limit:5,now});
    assert.ok(feed.every(a=>a.summaryType==='ai-local'&&a.summaryModel===LOCAL_MODEL&&a.aiSummary.length>=20));
    const sent=[];const digest=createDigestService(db,{env,sendMail:async m=>{sent.push(m);return {messageId:'local'};}});
    assert.equal((await digest.send('local',{now})).status,'sent');
    assert.ok(sent[0].html.includes('Local NLP summary'));
    assert.equal(localSummary('Title',''), '');
  }finally{db.close();}
});
