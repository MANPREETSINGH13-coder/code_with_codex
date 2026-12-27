import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

const env={ANTHROPIC_API_KEY:'test-key',ANTHROPIC_MODEL:'test-model',SMTP_HOST:'smtp.example.com',
  SMTP_PORT:'465',SMTP_USER:'test',SMTP_PASS:'test-password',NEWS_EMAIL_FROM:'sender@example.com',NEWS_EMAIL_TO:'reader@example.com'};
test('end-to-end two-hour cycles collect, rank, summarize, display and deliver once',async()=>{
  const db=openDatabase(':memory:');
  db.exec("UPDATE sources SET enabled=0 WHERE name!='SaaStr'");
  let time=Date.parse('2026-12-27T06:00:00Z'), aiCalls=0, feedCalls=0;
  const messages=[];
  const titles=['SaaS billing platform adds usage pricing','Cloud security startup raises funding',
    'GitHub developer tools introduce code review','AI software agents gain new controls',
    'Healthcare software improves patient scheduling','SaaS billing platform adds usage pricing today','Football team wins final'];
  const fetchImpl=async(url,options)=>{
    if(url==='https://api.anthropic.com/v1/messages'){
      aiCalls++;
      const rows=JSON.parse(JSON.parse(options.body).messages[0].content);
      return Response.json({content:[{type:'text',text:JSON.stringify(rows.map(a=>({id:a.id,
        summary:'Publisher reports that '+a.title.toLowerCase()+'.'})))}]});
    }
    feedCalls++;
    const xml='<rss><channel>'+titles.map((title,i)=>'<item><title>'+title+'</title><link>https://www.saastr.com/story-'+i+
      '</link><pubDate>'+new Date(time).toUTCString()+'</pubDate><description>Publisher announcement details.</description></item>').join('')+'</channel></rss>';
    return new Response(xml);
  };
  const server=createApp(db,{env,fetchImpl,now:()=>time,sendMail:async message=>{
    messages.push(message);return {messageId:'test-'+messages.length};
  }});
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    await server.radar.scheduler.tick();
    assert.equal(feedCalls,1);assert.equal(aiCalls,1);assert.equal(messages.length,1);
    const feed=await (await fetch(base+'/api/ranked?limit=5')).json();
    assert.equal(feed.articles.length,5);
    assert.ok(feed.articles.every(a=>a.summaryType==='ai'&&a.url.startsWith('https://www.saastr.com/story-')));
    assert.equal(messages[0].to,'reader@example.com');
    for(const a of feed.articles){assert.ok(messages[0].text.includes(a.url));assert.ok(messages[0].text.includes(a.aiSummary));}
    time+=7200000-1;await server.radar.scheduler.tick();assert.equal(feedCalls,1);
    time++;await server.radar.scheduler.tick();
    assert.equal(feedCalls,2);assert.equal(messages.length,2);
    await server.radar.scheduler.tick();assert.equal(messages.length,2);
    assert.equal(server.radar.digest.status().last.status,'sent');
  }finally{
    await server.radar.scheduler.stop();server.radar.events.close();
    await new Promise(r=>server.close(r));db.close();
  }
});
test('failed AI authentication prevents email and reports the failure',async()=>{
  const db=openDatabase(':memory:');db.exec("UPDATE sources SET enabled=0 WHERE name!='SaaStr'");
  let sends=0;
  const now=Date.parse('2026-12-27T06:00:00Z');
  const server=createApp(db,{env:{...env,NEWS_REQUIRE_CLAUDE:'1'},now:()=>now,sendMail:async()=>{sends++;return {};},
    fetchImpl:async url=>url.includes('anthropic.com')?new Response('',{status:401}):
      new Response('<rss><channel><item><title>SaaS cloud software launch</title><link>https://www.saastr.com/test</link><pubDate>'+
        new Date(now).toUTCString()+'</pubDate></item></channel></rss>')});
  try{
    const result=await server.radar.runCollection('scheduled');
    assert.equal(result.intelligence.summaries.error,'Anthropic HTTP 401');
    assert.equal(result.digest.status,'blocked');assert.equal(sends,0);
  }finally{await server.radar.scheduler.stop();server.radar.events.close();db.close();}
});
