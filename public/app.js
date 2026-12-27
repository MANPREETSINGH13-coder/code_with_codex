const el = id => document.getElementById(id);
let schedulerEnabled = false;
function formatTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value)) + ' IST';
}
function renderScheduler(status) {
  schedulerEnabled = status.enabled;
  el('toggle-scheduler').disabled = false;
  el('toggle-scheduler').textContent = status.enabled ? 'Pause scheduler' : 'Resume scheduler';
  const next = status.retryAt || status.nextRunAt;
  el('scheduler-detail').textContent = (status.enabled ? 'Active' : 'Paused') +
    ' · Every ' + status.intervalMinutes + ' minutes' +
    (status.enabled ? ' · ' + (status.retryAt ? 'Retry' : 'Next run') + ': ' + formatTime(next) : '') +
    (status.lastRun ? ' · Last run: ' + status.lastRun.status + ' at ' + formatTime(status.lastRun.started_at) : '');
  el('collect').disabled = status.collectionRunning;
}
async function refreshScheduler() {
  const response = await fetch('/api/scheduler');
  if (!response.ok) throw new Error('Scheduler status unavailable');
  renderScheduler(await response.json());
}
async function refresh() {
  try {
    const [healthRes, feedRes, digestRes, intelligenceRes] = await Promise.all([fetch('/api/health'), fetch('/api/ranked?limit=5'),fetch('/api/digest'),fetch('/api/intelligence')]);
    if (!healthRes.ok || !feedRes.ok || !digestRes.ok || !intelligenceRes.ok) throw new Error('Local API unavailable');
    const health = await healthRes.json();
    const feed = await feedRes.json();
    const digest=await digestRes.json();
    const intelligence=await intelligenceRes.json();
    el('send-digest').disabled=!digest.configured || !feed.articles.length || feed.articles.slice(0,5).some(a=>!a.summaryType.startsWith('ai'));
    el('digest-status').textContent='AI key: '+(digest.aiConfigured?'configured':'missing')+' · SMTP and recipient: '+
      (digest.configured?'configured':'missing')+(digest.last?' · Last digest: '+digest.last.status+
      (digest.last.error?' · '+digest.last.error:''):' · No digest recorded');
    el('database').textContent = health.database;
    el('articles').textContent = health.articles;
    el('runs').textContent = health.runs;
    el('sources').textContent = health.sources;
    el('feed').replaceChildren();
    el('feed').className = feed.articles.length ? 'feed-list' : 'empty';
    if (!feed.articles.length) el('feed').textContent = 'No articles in the last 24 hours. Select Collect news to check the sources.';
    for (const article of feed.articles) {
      const card = document.createElement('div'); card.className = 'card';
      const meta = document.createElement('small');
      const published = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(article.publishedAt));
      meta.textContent = article.source + ' · ' + article.category + ' · ' + published + ' IST';
      const title = document.createElement('h3'); title.textContent = article.title;
      const summary = document.createElement('p'); summary.textContent = article.summary;
      const score=document.createElement('small');
      score.textContent='Relevance '+article.score+' · '+(article.summaryType==='ai'?'Claude summary':article.summaryType==='ai-local'?'Local NLP summary':'Publisher excerpt')+
        ' · '+article.reasons.join(', ');
      card.append(meta, title, summary,score);
      try {
        const url = new URL(article.url);
        if (['https:', 'http:'].includes(url.protocol)) {
          const link = document.createElement('a'); link.href = url.href; link.textContent = url.href;
          link.target = '_blank'; link.rel = 'noopener noreferrer'; card.append(link);
        }
      } catch {}
      el('feed').append(card);
    }
    const ai=intelligence.lastAnalysis?.summaries;
    el('status').textContent = ai ? 'AI summaries: '+ai.status+(ai.error?' · '+ai.error:'')+
      ' · '+intelligence.lastAnalysis.ranking.unique+' unique stories' : 'Analysis has not run yet.';
  } catch (error) {
    el('status').textContent = error.message;
    el('feed').textContent = 'Unable to load the local feed.';
  }
}
el('collect').addEventListener('click', async () => {
  const button = el('collect');
  button.disabled = true;
  el('collection-status').textContent = 'Collecting publisher feeds…';
  try {
    const response = await fetch('/api/collect', { method: 'POST', headers: { 'X-News-Radar': '1' } });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Collection failed');
    el('collection-status').textContent = result.status + ' · ' + result.inserted + ' new articles · ' +
      result.sourcesSucceeded + ' sources succeeded' + (result.errors.length ? ' · ' + result.errors.join('; ') : '');
    await refresh();
  } catch (error) { el('collection-status').textContent = error.message; }
  finally { await refreshScheduler().catch(() => { button.disabled = false; }); }
});
el('analyze').addEventListener('click',async()=>{
  const button=el('analyze');button.disabled=true;
  try {
    const res=await fetch('/api/analyze',{method:'POST',headers:{'X-News-Radar':'1'}});
    if(!res.ok) throw Error('Analysis failed');
    const result=await res.json();
    el('collection-status').textContent=result.ranking.unique+' unique stories · AI '+result.summaries.status+
      (result.summaries.error?' · '+result.summaries.error:'');
    await refresh();
  } catch(error){el('collection-status').textContent=error.message;}
  finally{button.disabled=false;}
});
el('send-digest').addEventListener('click',async()=>{
  if(!confirm('Send the current top stories to the configured email recipient now?'))return;
  const button=el('send-digest');button.disabled=true;
  try{
    const res=await fetch('/api/digest/send',{method:'POST',headers:{'X-News-Radar':'1'}});
    if(!res.ok)throw Error('Digest request failed');
    const result=await res.json();
    el('digest-status').textContent='Digest: '+result.status+(result.error?' · '+result.error:'');
  }catch(error){el('digest-status').textContent=error.message;}
  finally{await refresh();}
});
el('credentials').addEventListener('submit',async event=>{
  event.preventDefault();
  const anthropicKey=el('ai-key').value, gmailAppPassword=el('gmail-pass').value;
  const status=el('credentials-status');
  if(!anthropicKey&&!gmailAppPassword){status.textContent='Enter at least one credential.';return;}
  try{
    const response=await fetch('/api/credentials',{method:'POST',headers:{'Content-Type':'application/json','X-News-Radar':'1'},
      body:JSON.stringify({anthropicKey,gmailAppPassword})});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Unable to apply credentials');
    status.textContent='Credentials applied for this server session.'+(result.analysis?' AI: '+result.analysis.status+
      (result.analysis.error?' · '+result.analysis.error:''):'');
    await refresh();
  }catch(error){status.textContent=error.message;}
  finally{el('ai-key').value='';el('gmail-pass').value='';}
});
el('verify-smtp').addEventListener('click',async()=>{
  const status=el('credentials-status');
  try{
    const response=await fetch('/api/digest/verify',{method:'POST',headers:{'X-News-Radar':'1'}});
    if(!response.ok)throw Error('Verification request failed');
    const result=await response.json();
    status.textContent='Gmail verification: '+result.status+(result.error?' · '+result.error:'');
  }catch(error){status.textContent=error.message;}
});
el('toggle-scheduler').addEventListener('click', async () => {
  const button = el('toggle-scheduler');
  button.disabled = true;
  try {
    const response = await fetch('/api/scheduler', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-News-Radar': '1' },
      body: JSON.stringify({ enabled: !schedulerEnabled })
    });
    if (!response.ok) throw new Error('Unable to change scheduler');
    renderScheduler(await response.json());
  } catch (error) {
    el('scheduler-detail').textContent = error.message;
    button.disabled = false;
  }
});
const stream = new EventSource('/api/events');
stream.addEventListener('connected', event => {
  el('connection').textContent = '● Live updates';
  renderScheduler(JSON.parse(event.data));
  refresh();
});
stream.addEventListener('scheduler-status', event => renderScheduler(JSON.parse(event.data)));
stream.addEventListener('analysis-complete',()=>refresh());
stream.addEventListener('digest-status',()=>refresh());
stream.addEventListener('collection-started', () => {
  el('collect').disabled = true;
  el('collection-status').textContent = 'Collecting publisher feeds…';
});
stream.addEventListener('collection-complete', event => {
  const result = JSON.parse(event.data);
  el('collection-status').textContent = result.status + ' · ' + result.inserted + ' new articles' +
    (result.errors.length ? ' · ' + result.errors.join('; ') : '');
  refresh();
  refreshScheduler().catch(() => {});
});
stream.addEventListener('collection-failed', event => {
  el('collection-status').textContent = JSON.parse(event.data).message;
  refreshScheduler().catch(() => {});
});
stream.onerror = () => { el('connection').textContent = 'Reconnecting…'; };
refresh();
refreshScheduler().catch(error => { el('scheduler-detail').textContent = error.message; });
