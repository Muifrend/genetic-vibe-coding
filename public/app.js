const $ = id => document.getElementById(id);
const icons = {
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10m0-2c0-6 12-1 12-5"/>',
  comparison: '<path d="M3 21h18M6 17v-5m6 5V4m6 13V8"/>',
  sliders: '<path d="M3 6h5m4 0h9M3 17h9m4 0h5"/><circle cx="10" cy="6" r="2"/><circle cx="14" cy="17" r="2"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M13 3v5h5M9 12h6m-6 4h6"/>',
  checklist: '<path d="m3 6 1.5 1.5L7 4.5M10 6h10M3 12l1.5 1.5L7 10.5M10 12h10M3 18l1.5 1.5L7 16.5M10 18h10"/>',
  expand: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
  arrowRight: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  external: '<path d="M13 4h7v7m0-7L10 14m-1-9H4v15h15v-5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  reset: '<path d="M3 10a9 9 0 1 1 1 8M3 4v6h6"/>',
  terminal: '<rect x="2" y="3" width="20" height="18" rx="3"/><path d="m6 8 4 4-4 4m6 0h5"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.2"/>',
  play: '<path d="m8 4 12 8-12 8z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
};
const glyph = name => '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + (icons[name] || '') + '</svg>';
const icon = name => '<i data-icon="' + name + '">' + glyph(name) + '</i>';
document.querySelectorAll('i[data-icon]').forEach(el => {el.innerHTML = glyph(el.dataset.icon);});
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const phases = {requirements:'Requirements',implementation:'Implementation',review:'Final review'};
const workflowName = key => key === 'standard' ? 'Standard implementation' : 'Genetic workflow';
const statusName = value => ({complete:'Complete',running:'Running',failed:'Failed',stopped:'Stopped',selected:'Final output',advanced:'Advanced',passed:'Passed',unverified:'Unverified',checking:'Checking',queued:'Queued',building:'Building',pass:'Pass',fail:'Fail'}[value] || String(value || 'Pending'));
const chip = (label, style = '') => '<span class="chip ' + style + '"><span class="dot"></span>' + esc(label) + '</span>';
const statusChip = status => chip(statusName(status),({complete:'success',selected:'success',pass:'success',passed:'success',failed:'failed',fail:'failed',running:'busy',checking:'busy',building:'busy',unverified:'busy'}[status] || ''));
const labelOf = node => node.label || node.direction || node.id;
const modeName = run => run.mode === 'live' ? 'Provider-backed' : 'Offline rehearsal';
const short = (text, length) => String(text || '').length > length ? String(text).slice(0,length-1) + '…' : String(text || '');
const money = amount => Number.isFinite(amount) ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4}).format(amount) : 'Unmeasured';
const duration = seconds => {const s=Math.max(0,Math.floor(seconds || 0));return Math.floor(s/60) + 'm ' + String(s%60).padStart(2,'0') + 's';};
function previewURL(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol) && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) ? url.href : null; }
  catch { return null; }
}
const state = {run:null,comparison:null,capabilities:{},defaults:{},archive:null};
let renderedRun = '', renderedPreviews = '', fetching = false, changing = false, revision = 0;
const current = () => state.archive || state.run;
async function api(path, body) {
  const options = body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(path,{...options,cache:'no-store'});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || data.message || 'Request failed (' + response.status + ').');
  return data;
}
function announce(message) { $('announcement').textContent=message; }
function report(error) {
  const elem = $('dialog').open ? $('dialogError') : $('error');
  elem.textContent = error.message || String(error); elem.hidden = false;
}
async function refresh() {
  if (fetching || changing) return;
  fetching = true;
  const epoch = revision;
  try {
    const data = await api('/api/state');
    if (epoch !== revision || changing) return;
    Object.assign(state,data);
    document.querySelector('.connection').classList.add('connected');
    $('connectionText').textContent = 'Local session'; $('configure').disabled = false;
    if ($('error').dataset.connection === 'true') { $('error').hidden=true; delete $('error').dataset.connection; }
    renderRun(); renderComparison();
  } catch (error) {
    document.querySelector('.connection').classList.remove('connected');
    $('connectionText').textContent = 'Disconnected';
    $('error').textContent='The workbench could not reach the local server. ' + error.message;
    $('error').dataset.connection='true'; $('error').hidden=false;
  } finally { fetching=false; }
}
function route() {
  const comparison = location.hash === '#comparison';
  $('workspace').hidden=comparison; $('comparison').hidden=!comparison;
  $('nav-workspace').toggleAttribute('aria-current',!comparison); $('nav-comparison').toggleAttribute('aria-current',comparison);
  (comparison ? $('nav-comparison') : $('nav-workspace')).setAttribute('aria-current','page');
  document.title=(comparison?'Effort comparison':'Run workspace')+' · Genetic Vibe Coding';
}
window.addEventListener('hashchange',route); route();

function treeSVG(run) {
  const nodes = run.nodes || [];
  if (!nodes.length) return '<p style="padding:25px;color:#d7ccdf">Waiting for the first candidate.</p>';
  const byId = new Map(nodes.map(n=>[n.id,n]));
  const children = new Map();
  for (const n of nodes) {
    const parent=byId.has(n.parentId)?n.parentId:null;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(n);
  }
  const ordered=[],seen=new Set();
  function visit(n){if(seen.has(n.id))return;seen.add(n.id);ordered.push(n);for(const child of children.get(n.id)||[])visit(child);}
  for(const n of children.get(null)||[])visit(n);
  for(const n of nodes)visit(n);
  const levels = [...new Set(ordered.map(n=>n.generation))].sort((a,b)=>a-b);
  const columns = levels.map(g=>ordered.filter(n=>n.generation===g));
  const maxRows=Math.max(...columns.map(col=>col.length));
  const width=Math.max(610,200+levels.length*208), height=Math.max(200,47+maxRows*27);
  const firstX=95, lastX=width-97, step=(lastX-firstX)/levels.length;
  const points=new Map(), rootY=30+(height-38)/2;
  columns.forEach((column,index)=>column.forEach((n,row)=>{
    points.set(n.id,{x:firstX+(index+1)*step,y:31+(height-43)*(row+.5)/column.length});
  }));
  const output=new Set(run.outputIds||[]),path=new Set(output);
  for(const id of output){let n=byId.get(id);const visited=new Set();while(n?.parentId && !visited.has(n.id)){visited.add(n.id);path.add(n.parentId);n=byId.get(n.parentId);}}
  const pill=148, rootW=116, rootX=72;
  let edges='';
  for(const n of ordered){
    const p=points.get(n.parentId), end=points.get(n.id);
    const x1=p?p.x+pill/2:rootX+rootW/2,y1=p?p.y:rootY,x2=end.x-pill/2;
    const offset=(x2-x1)*.52;
    edges+='<path d="M'+x1+' '+y1+' C'+(x1+offset)+' '+y1+','+(x2-offset)+' '+end.y+','+x2+' '+end.y+'" fill="none" stroke="'+(path.has(n.id)?'#b09aca':'#68577b')+'" stroke-width="'+(path.has(n.id)?2.2:1.3)+'"/>';
  }
  let shapes='';
  for(const n of ordered){
    const {x,y}=points.get(n.id), final=output.has(n.id), inactive=['failed','stopped','unverified'].includes(n.status), busy=['queued','building','checking'].includes(n.status);
    const fill=final?'#d5f6b0':inactive?'#332b40':'#443751', stroke=final?'#ddfbbf':inactive?'#705d7d':'#8e76a6', ink=final?'#26351d':inactive?'#c0b2c9':'#f2eaf7';
    const label=labelOf(n), svgLabel=short(String(n.id).toUpperCase()+' · '+label,22);
    shapes+='<g class="tree-node" role="button" tabindex="0" data-node="'+esc(n.id)+'" aria-label="'+esc(label+', '+statusName(n.status))+'"><title>'+esc(label+' · '+statusName(n.status)+' · '+(n.direction||''))+'</title><rect x="'+(x-pill/2)+'" y="'+(y-10.5)+'" width="'+pill+'" height="21" rx="6" fill="'+fill+'" stroke="'+stroke+'"/><circle cx="'+(x-pill/2+10)+'" cy="'+y+'" r="2.7" fill="'+(final?'#527440':busy?'#f5ca8e':inactive?'#94839d':'#c5a6e3')+'"/><text x="'+(x-pill/2+18)+'" y="'+(y+3.6)+'" font-size="10.5" fill="'+ink+'" font-weight="'+(final?'650':'500')+'">'+esc(svgLabel)+'</text></g>';
  }
  const heading=(x,s)=>'<text x="'+x+'" y="14" text-anchor="middle" fill="#c2afcc" font-family="ui-monospace,monospace" font-size="8.5" letter-spacing="1.05">'+s+'</text>';
  const labels=heading(rootX,'ORIGIN')+levels.map((g,i)=>heading(firstX+(i+1)*step,g===0?'INITIAL BRANCHES':'EXPANSION '+g)).join('');
  const root='<g class="tree-node" role="button" tabindex="0" data-spec="true" aria-label="Read shared specification"><rect x="'+(rootX-rootW/2)+'" y="'+(rootY-14)+'" width="'+rootW+'" height="28" rx="7" fill="#675078" stroke="#a48ab6"/><text x="'+rootX+'" y="'+(rootY+4)+'" text-anchor="middle" fill="#fff" font-weight="600" font-size="11">Specification</text></g>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'" role="group" aria-label="Search lineage from the specification through candidate generations" style="min-width:'+Math.min(width,levels.length>2?820:505)+'px">'+labels+edges+root+shapes+'</svg>';
}
function projectLabel(run){
  const presets=state.defaults.presets||[];
  return presets.find(p=>p.id===run.preset)?.label || presets.find(p=>!run.preset&&p.brief===run.brief)?.label || 'Custom project';
}
function runtimeLabel(node){
  return ({web:'Web application',node:'Node.js project',python:'Python project',source:'Source project'}[node.runtime?.kind] || (node.previewUrl?'Web application':'Source project'));
}
function previewReason(node){
  if(typeof node.previewUnavailable==='string'&&node.previewUnavailable.trim())return node.previewUnavailable;
  if(node.runtime?.kind&&node.runtime.kind!=='web')return 'This project has no browser interface.';
  return 'The local web preview is unavailable.';
}
function renderRun() {
  const run=current(); if(!run)return;
  const key=JSON.stringify(run);
  if(key!==renderedRun){
    renderedRun=key;
    $('runContext').textContent=modeName(run)+' · '+workflowName(run.workflow);
    $('graph').innerHTML=treeSVG(run);
    $('runningLegend').hidden=!run.nodes?.some(n=>['building','checking','queued'].includes(n.status));
    $('status').innerHTML=statusChip(run.status);
    const rounds=new Set((run.nodes||[]).map(n=>n.generation)).size;
    $('briefBody').innerHTML='<h3>'+esc(projectLabel(run))+'</h3><p class="brief-copy">'+esc(run.brief)+'</p><dl class="brief-meta"><div><dt>Candidates</dt><dd>'+(run.nodes||[]).length+'</dd></div><div><dt>Rounds</dt><dd>'+rounds+'</dd></div><div><dt>Outputs</dt><dd>'+(run.outputIds||[]).length+'</dd></div></dl><p class="mode-line">'+(run.criteria||[]).length+' shared acceptance criteria</p>';
    $('stop').hidden=!!state.archive||run.status!=='running';
  }
  $('archived').hidden=!state.archive;
  if(state.archive)$('archived').innerHTML='<span>Viewing the recorded '+esc(workflowName(run.workflow).toLowerCase())+' run.</span><button class="text-button" data-return>Return to current run '+icon('arrowRight')+'</button>';
  const byId=new Map(run.nodes.map(n=>[n.id,n]));
  const leaders=(run.previewIds||[]).map(id=>byId.get(id)).filter(Boolean);
  const withoutBrowser=(run.outputIds||[]).map(id=>byId.get(id)).filter(n=>n&&!previewURL(n.previewUrl));
  const preview=[...new Set([...leaders,...withoutBrowser])].slice(0,3);
  const pkey=JSON.stringify([run.id,preview.map(n=>[n.id,n.label,n.direction,n.score,n.previewUrl,n.previewUnavailable,n.runtime,n.sourceUrl]),run.status,run.outputIds,run.mode,run.message]);
  if(pkey!==renderedPreviews){
    renderedPreviews=pkey;
    const grid=$('previewGrid');
    const webs=preview.filter(n=>previewURL(n.previewUrl)).length;
    $('previewCount').textContent=webs+' web preview'+(webs===1?'':'s')+' · '+(run.outputIds||[]).length+' selected';
    const desired=preview.map(n=>n.id);
    for(const card of [...grid.children])if(!desired.includes(card.dataset.id))card.remove();
    const cardById=new Map([...grid.children].map(card=>[card.dataset.id,card]));
    for(const [index,n] of preview.entries()){
      let card=cardById.get(n.id);
      const url=previewURL(n.previewUrl);
      const identity=JSON.stringify([run.id,n.id,url,n.runtime,n.previewUnavailable]);
      if(!card || card.dataset.identity!==identity){
        const newCard=document.createElement('article');newCard.className='preview-card';newCard.dataset.id=n.id;newCard.dataset.identity=identity;
        newCard.innerHTML='<div class="card-head"></div><div class="preview-frame">'+(url?'<iframe sandbox="allow-scripts allow-forms allow-same-origin" title="'+esc(labelOf(n))+' interactive preview" src="'+esc(url)+'"></iframe>':'<div class="source-preview">'+icon('terminal')+'<strong>'+esc(runtimeLabel(n))+'</strong><p>'+esc(previewReason(n))+'</p>'+(n.runtime?.entry?'<code>'+esc(n.runtime.entry)+'</code>':'')+'</div>')+'</div><div class="card-foot"></div>';
        if(card)card.replaceWith(newCard);
        card=newCard;
      }
      card.querySelector('.card-head').innerHTML='<div><span class="origin-tag">'+esc(String(n.id).toUpperCase())+' · '+(run.outputIds?.includes(n.id)?'Final output':'Leading branch')+'</span><h3>'+esc(labelOf(n))+'</h3><span class="card-direction">'+esc(n.direction)+'</span></div><div class="fitness"><strong>'+esc(n.score??'—')+'</strong><span>fitness</span></div>';
      card.querySelector('.card-foot').innerHTML='<button class="text-button" data-node="'+esc(n.id)+'">'+icon('checklist')+' Evidence</button>'+(url?'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Open app '+icon('external')+'</a>':sourceLink(n.sourceUrl));
      if(grid.children[index]!==card)grid.insertBefore(card,grid.children[index]||null);
    }
    for(let i=preview.length;i<3;i++){
      const empty=document.createElement('article');empty.className='preview-card empty-card';
      const missing=run.nodes.find(n=>!n.eligible&&n.reason);
      let reason='The search produced '+preview.length+' distinct eligible implementation'+(preview.length===1?'':'s')+' to present.';
      if(run.status==='running')reason='Candidates are being built and checked.';
      else if(run.workflow==='standard'&&i>0)reason='The standard workflow presents a single implementation.';
      else if(missing?.reason)reason=short(missing.reason,160);
      empty.innerHTML=icon('monitor')+'<strong>No additional eligible output</strong><span class="small">'+esc(reason)+'</span><button class="text-button" data-evidence>Inspect run evidence '+icon('arrowRight')+'</button>';
      grid.append(empty);
    }
  }
}
const dialog=$('dialog');
function showDialog(kicker,title,html,wide=false){
  $('dialogKicker').textContent=kicker; $('dialogTitle').textContent=title; $('dialogBody').innerHTML=html;
  $('dialogError').hidden=true;dialog.classList.toggle('wide',wide);
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
}
$('closeDialog').onclick=()=>dialog.close();
dialog.addEventListener('click',event=>{
  if(event.target===dialog){
    const box=dialog.getBoundingClientRect();
    if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();
  }
});
function specification(){
  const run=current(); if(!run)return;
  showDialog('Run brief','Shared specification','<section class="dialog-section"><h3>Desired outcome</h3><p>'+esc(run.brief)+'</p></section><section class="dialog-section"><h3>Acceptance criteria</h3><ul>'+(run.criteria||[]).map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul></section><section class="dialog-section"><h3>Search settings</h3><p>'+esc(workflowName(run.workflow))+' · '+esc(modeName(run))+'</p><p class="muted small">'+esc(run.config.branches)+' branches per choice · '+esc(run.config.depth)+' expansion rounds · up to '+esc(run.config.outputs)+' outputs</p><p class="muted small">Directions: '+esc((run.config.directions||[]).join(', '))+'</p></section>');
}
$('showSpec').onclick=specification;
$('expand').onclick=()=>{const run=current();if(run)showDialog('Branch explorer','Search lineage','<div class="lineage expanded"><div class="graph">'+treeSVG(run)+'</div></div><p class="muted small below">Select a candidate to inspect its checks and selection outcome.</p>',true);};
function sourceLink(value){
  if(!value)return '';
  try{const u=new URL(value,location.href);if(u.origin!==location.origin)return '';return '<a class="button secondary inline" href="'+esc(u.href)+'" download>'+icon('file')+' Download source</a>';}
  catch{return '';}
}
function checkRows(checks){
  if(!checks?.length)return '<p class="muted small">No checks have been recorded yet.</p>';
  return checks.map(c=>'<div class="evidence-item"><div class="detail-summary">'+statusChip(c.status)+' <strong>'+esc(c.name)+'</strong></div><p>'+esc(c.detail)+'</p></div>').join('');
}
function usageRows(calls){
  if(!calls.length)return '';
  return '<div class="usage-list">'+calls.map(call=>'<div class="evidence-item"><div class="detail-summary"><strong>'+esc(call.role)+'</strong><span>'+esc(call.model)+'</span></div><p>'+esc(call.inputTokens??'Unknown')+' input tokens · '+esc(call.outputTokens??'Unknown')+' output tokens · '+esc(money(call.usd))+'</p><p>'+esc(call.detail)+'</p></div>').join('')+'</div>';
}
function openLink(node){
  const url=previewURL(node.previewUrl);
  return url?'<a class="button secondary inline" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Open app '+icon('external')+'</a>':'';
}
function evidenceNode(id){
  const run=current(), n=run?.nodes?.find(nd=>nd.id===id); if(!n)return;
  const parent=run.nodes.find(nd=>nd.id===n.parentId), url=previewURL(n.previewUrl);
  const included=run.outputIds?.includes(n.id), leading=run.previewIds?.includes(n.id);
  const calls=(run.usage||[]).filter(call=>call.nodeId===n.id);
  const choice=[['Branch decision',n.decision],['Planned approach',n.plannedApproach],['Implemented approach',n.approach]].filter(([,value])=>value);
  const plan=choice.length?'<section class="dialog-section">'+choice.map(([label,value])=>'<h3>'+esc(label)+'</h3><p class="evidence-copy">'+esc(value)+'</p>').join('')+'</section>':'';
  const observations=n.browserEvidence?'<section class="dialog-section"><h3>'+esc(n.runtime?.kind&&n.runtime.kind!=='web'?'Runtime observations':'Browser observations')+'</h3><p class="observations">'+esc(n.browserEvidence)+'</p></section>':'';
  const runtime='<section class="dialog-section"><h3>'+esc(runtimeLabel(n))+'</h3>'+(n.runtime?.entry?'<p>Entry point <code>'+esc(n.runtime.entry)+'</code></p>':'')+(!url?'<p class="muted small">'+esc(previewReason(n))+'</p>':'')+(n.instructions?'<details class="below"><summary>Project run instructions</summary><p class="observations instructions">'+esc(n.instructions)+'</p></details>':'')+'</section>';
  const usage=calls.length?'<section class="dialog-section"><h3>Candidate model usage</h3>'+usageRows(calls)+'</section>':'';
  let judge='';
  if(n.judgment||n.judge){const j=n.judgment||n.judge;judge='<section class="dialog-section"><h3>'+(run.mode==='live'?'Independent judge':'Rehearsal assessment')+'</h3><p>'+esc(typeof j==='string'?j:j.reason||j.summary||j.detail||'See criterion-level evidence below.')+'</p></section>';}
  showDialog('Candidate '+String(n.id).toUpperCase()+' · Evidence',labelOf(n),
    '<section class="dialog-section"><div class="detail-summary">'+statusChip(n.status)+'<strong>'+esc(n.direction)+'</strong></div><p class="below">'+esc(n.reason||'Evaluation is pending.')+'</p>'+'<p class="muted small below">Fitness '+esc(n.score??'unscored')+' · '+(included?'Selected final output':'Outside final selection')+' · '+(leading?'Leading preview':'Outside leading previews')+'</p><p class="muted small">Parent '+esc(parent?String(parent.id).toUpperCase()+' · '+labelOf(parent):'shared specification')+' · Generation '+esc(n.generation)+'</p></section>'+runtime+plan+judge+
    '<section class="dialog-section"><h3>Criterion evidence</h3>'+checkRows(n.checks)+'</section>'+observations+usage+'<div class="modal-links">'+(url?'<a class="button secondary inline" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Open implementation '+icon('external')+'</a>':'')+sourceLink(n.sourceUrl)+'<button class="text-button" data-evidence>All candidates '+icon('arrowRight')+'</button></div>');
}
function evidenceRun(){
  const run=current(); if(!run)return;
  const output=new Set(run.outputIds||[]), selected=run.nodes.filter(n=>output.has(n.id));
  const time=new Date(run.createdAt);
  const canUseDate=Number.isFinite(time.getTime());
  const contract=run.verificationContract?'<section class="dialog-section"><details><summary>Independent verification contract</summary><p class="observations instructions">'+esc(run.verificationContract)+'</p></details></section>':'';
  const note=run.mode==='rehearsal'?'Rehearsal fitness gives 100 to a candidate that passes all the bundled checks. Provider-backed trials use judge quality scores after the required gates. Compare scores within the same run mode.':'Every required criterion must pass before selection. The independent judge assigns a quality score to qualifying candidates. Compare those scores within this trial.';
  const extra=run.events?.length?'<section class="dialog-section"><h3>Run log</h3>'+run.events.map(item=>'<p class="muted small">'+esc(typeof item==='string'?item:item.message||item.detail||item.type)+'</p>').join('')+'</section>':'';
  showDialog('Evaluation record','Run evidence',
    '<section class="dialog-section"><div class="detail-summary">'+statusChip(run.status)+' <strong>'+esc(modeName(run))+'</strong></div><p class="below">'+esc(run.message)+'</p><p class="muted small below">'+esc(note)+'</p>'+(canUseDate?'<p class="muted small">Started '+esc(time.toLocaleString())+'</p>':'')+'</section>'+
    '<section class="dialog-section"><h3>Final outputs</h3><p>'+selected.length+' of '+esc(run.workflow==='standard'?1:run.config.outputs)+' requested outputs selected.</p><div class="results-list below">'+selected.map(n=>'<article class="result-row"><button class="text-button" data-node="'+esc(n.id)+'">'+esc(String(n.id).toUpperCase()+' · '+labelOf(n))+icon('arrowRight')+'</button><div class="result-links">'+openLink(n)+sourceLink(n.sourceUrl)+'</div></article>').join('')+'</div></section>'+
    '<section class="dialog-section"><h3>All candidates</h3>'+run.nodes.map(n=>'<div class="evidence-item"><div class="detail-summary">'+statusChip(n.status)+'<button class="text-button" data-node="'+esc(n.id)+'">'+esc(String(n.id).toUpperCase()+' · '+labelOf(n))+'</button></div><p>'+esc(n.reason||n.direction)+'</p>'+(!output.has(n.id)&&n.sourceUrl?'<div class="result-links below">'+sourceLink(n.sourceUrl)+'</div>':'')+'</div>').join('')+'</section>'+contract+extra+
    '<section class="dialog-section"><h3>Run cost</h3><p>'+money(run.cost?.usd)+'</p><p class="muted small">'+esc(run.cost?.detail)+'</p>'+usageRows((run.usage||[]).filter(call=>call.nodeId==='root'))+'</section>');
}
$('showEvidence').onclick=evidenceRun;

function numberField(name,label,min,max,value,step='1'){
  return '<label class="field">'+label+'<input required type="number" name="'+name+'" min="'+min+'" max="'+max+'" step="'+step+'" value="'+esc(value)+'"></label>';
}
function runForm(workflow='genetic',preferredMode='rehearsal'){
  const defaults=state.defaults,config=defaults,cap=state.capabilities;
  const mode=preferredMode==='live'?'live':'rehearsal';
  const presets=defaults.presets||[];
  const defaultPreset=defaults.defaultPreset||presets[0]?.id||'';
  const options=presets.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.label)+'</option>').join('');
  const liveHint=cap.live?'Generate source projects from your specification. The genetic workflow explores implementation choices in one run. Provider charges may apply.':cap.reason||'A configured implementer and independent judge are required.';
  showDialog('New experiment','Configure run',
    '<form id="runForm" class="form-stack"><div class="form-grid"><label class="field">Workflow<select name="workflow"><option value="genetic">Genetic workflow</option><option value="standard">Standard implementation</option></select></label>'+
    '<label class="field">Run mode<select name="mode"><option value="rehearsal">Offline rehearsal</option><option value="live" '+(!cap.live?'disabled':'')+'>Provider-backed trial</option></select></label></div><p class="form-intro" id="modeHint"></p>'+
    '<label class="field">Starting project<select name="preset" required><option value="" disabled>Choose a bundled example</option><option value="custom">Custom project</option>'+options+'</select><small id="presetHint"></small></label>'+
    '<section id="interviewOutcome" class="form-stack"><label class="field">What software should this run build, and who will use it?<textarea name="brief" required maxlength="6000" rows="3" placeholder="Describe the desired outcome, intended users, and constraints."></textarea></label></section>'+
    '<section id="interviewBehavior" class="form-stack"><label class="field">What observable behavior must the software support?<textarea name="behavior" rows="4" placeholder="Describe expected inputs, outputs, and actions. One acceptance criterion per line."></textarea></label>'+
    '<label class="field">Which edge cases or constraints should it handle?<textarea name="criteria" rows="2" placeholder="Optional additional acceptance criteria"></textarea><small>Each branch is evaluated against the same criteria.</small></label></section>'+
    '<section id="interviewSummary" class="dialog-section"></section>'+
    '<div id="interviewTimer"></div>'+
    '<details id="configDetails"><summary>Search settings and resource limits</summary><div class="form-stack"><div class="form-grid three" id="branchSettings">'+numberField('branches','Branches per choice',1,4,config.branches??3)+numberField('depth','Expansion rounds',0,2,config.depth??1)+numberField('outputs','Final outputs',1,4,config.outputs??3)+'</div>'+
    '<label class="field" id="dirField">Branch directions<textarea name="directions" rows="3"></textarea><small>One direction per line.</small></label>'+
    '<div class="form-grid three">'+numberField('maxCandidates','Candidate limit',1,30,config.maxCandidates??12)+numberField('timeoutSeconds','Time limit (seconds)',5,900,config.timeoutSeconds??240)+numberField('maxUsd','Cost limit (USD)',0,100,config.maxUsd??0,'0.01')+'</div><p class="form-intro">A cost limit of zero disables the dollar cap.</p></div></details>'+
    '<div class="form-actions"><button type="button" class="button secondary" id="previousStep">Back</button><button type="button" class="button secondary" data-close>Cancel</button><button class="button primary" id="launch" type="submit">Continue</button></div></form>');
  const form=$('runForm'), f=form.elements;
  f.workflow.value=workflow;
  f.mode.value=mode==='live'&&cap.live?'live':'rehearsal';
  f.directions.value=(defaults.directions||[]).join('\n');
  let step=0, locked=false, draftKey=null;
  const drafts=new Map();
  const lines=value=>String(value||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const criteria=()=>[...lines(f.behavior.value),...lines(f.criteria.value)];
  function loadProject(id){
    if(draftKey&&!locked)drafts.set(draftKey,[f.brief.value,f.behavior.value,f.criteria.value]);
    f.preset.value=id;
    const preset=presets.find(p=>p.id===id);
    draftKey=f.mode.value+'/'+id;
    const fields=drafts.get(draftKey)||[preset?.brief||'',(preset?.criteria||[]).join('\n'),''];
    [f.brief.value,f.behavior.value,f.criteria.value]=fields;
    locked=false;step=0;
  }
  loadProject(f.mode.value==='live'?'custom':defaultPreset);
  const update=()=>{
    const live=f.mode.value==='live', standard=f.workflow.value==='standard', pair=state.comparison;
    const freeze=Boolean(live&&pair?.brief);
    if(freeze){
      const frozenPreset=pair.preset||defaultPreset;
      f.preset.value=frozenPreset;f.brief.value=pair.brief;f.behavior.value=(pair.criteria||[]).join('\n');f.criteria.value='';step=2;
    }
    locked=freeze;
    f.brief.readOnly=freeze||!live;f.behavior.readOnly=freeze||!live;f.criteria.readOnly=freeze||!live;
    f.workflow.disabled=!freeze&&step>0;f.mode.disabled=!freeze&&step>0;
    f.preset.disabled=freeze||step>0;
    form.querySelector('option[value="custom"]').disabled=!live;
    $('presetHint').textContent=freeze?'Both trials use the same project, brief, and criteria.':live?'Start from a blank specification or edit a bundled example.':'Offline rehearsals use the bundled example’s specification and acceptance checks.';
    $('interviewOutcome').hidden=step!==0;$('interviewBehavior').hidden=step!==1;$('interviewSummary').hidden=step!==2;
    $('dialogKicker').textContent=freeze?'Paired trial · frozen specification':['Behavioral interview · outcome','Behavioral interview · acceptance','Behavioral interview · confirmation'][step];
    $('dialogTitle').textContent=['Define the outcome','Describe the behavior','Review the specification'][step];
    $('interviewSummary').innerHTML=step===2?'<h3>Desired outcome</h3><p>'+esc(f.brief.value)+'</p><h3 class="below">Acceptance criteria</h3><ul>'+criteria().map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul>':'';
    $('configDetails').hidden=step!==2;$('previousStep').hidden=step===0||freeze;
    $('launch').innerHTML=step===2?icon('play')+(live?'Start measured run':'Start rehearsal'):(step===0?'Continue to behavior':'Review specification')+icon('arrowRight');
    $('branchSettings').hidden=standard;$('dirField').hidden=standard;
    const existing=live&&pair?.arms?.[f.workflow.value]?.runId;
    const pending=state.run?.status==='running';
    const otherTimer=live&&pair?.active&&pair.active.workflow!==f.workflow.value;
    const invalidProject=!f.preset.value||(!live&&!presets.some(p=>p.id===f.preset.value));
    $('launch').disabled=!!existing||pending||!!otherTimer||invalidProject;
    $('modeHint').textContent=(live?liveHint:'Explore bundled candidates and their local checks. Participant effort is recorded in provider-backed trials.')+
      (freeze?' The first workflow gathered the requirements. Confirm the same frozen specification for this second workflow.':'')+
      (existing?' This workflow already has a measured run. Reset the comparison to begin a new pair.':'')+
      (pending?' Wait for the current run to finish or stop it in the workspace.':'')+
      (otherTimer?' Pause the other workflow’s active timer before launching.':'')+
      (!cap.live?' Provider-backed mode unavailable. '+liveHint:'');
    const active=pair?.active, ours=active?.workflow===f.workflow.value && active?.phase==='requirements';
    $('interviewTimer').innerHTML=live?'<div class="interview-clock"><div><strong>Interview time</strong><p class="muted small">Start while answering. The clock pauses when the run begins.</p></div><button type="button" class="button secondary" id="timerInterview">'+icon(ours?'pause':'clock')+(ours?'Pause timer':'Start timer')+'</button></div>':'';
    const timer=$('timerInterview');
    if(timer)timer.disabled=!!otherTimer||!!existing;
    if(timer)timer.onclick=()=>mutate(async()=>{await effort({action:ours?'pause':'start',workflow:f.workflow.value,phase:'requirements'});update();});
  };
  f.mode.onchange=()=>{
    const id=f.mode.value==='live'?'custom':(presets.some(p=>p.id===f.preset.value)?f.preset.value:'');
    loadProject(id);update();
  };
  f.preset.onchange=()=>{loadProject(f.preset.value);update();};
  f.workflow.onchange=update;
  $('previousStep').onclick=()=>{step=Math.max(0,step-1);update();};
  update();
  form.onsubmit=event=>{
    event.preventDefault();
    if(!f.preset.value || (f.mode.value==='rehearsal'&&!presets.some(p=>p.id===f.preset.value))){
      report(new Error('Choose a bundled example for an offline rehearsal.'));return;
    }
    if(step<2){
      if(!f.brief.value.trim()){report(new Error('Describe the desired outcome before continuing.'));return;}
      if(step===1&&!criteria().length){report(new Error('Enter at least one observable acceptance criterion.'));return;}
      mutate(async()=>{
        if(f.mode.value==='live')await effort({action:'respond',workflow:f.workflow.value,phase:'requirements'});
        step++;update();dialog.scrollTop=0;announce($('dialogTitle').textContent);
      });
      return;
    }
    const values=Object.fromEntries(new FormData(form));
    const payload={preset:f.preset.value,mode:f.mode.value,workflow:f.workflow.value,brief:f.brief.value.trim(),criteria:criteria(),directions:lines(values.directions)};
    for(const key of ['branches','depth','outputs','maxCandidates','timeoutSeconds','maxUsd'])payload[key]=Number(values[key]);
    if(!payload.brief||!payload.criteria.length||(!payload.directions.length&&payload.workflow==='genetic')){report(new Error('Enter a brief, acceptance criteria, and at least one genetic branch direction.'));return;}
    mutate(async()=>{
      $('launch').disabled=true;
      try{
        const result=await api('/api/runs',payload);
        state.archive=null;state.run=result.run;
        dialog.close();location.hash='workspace';renderRun();
        if(payload.mode==='live'){
          await effort({action:'respond',workflow:payload.workflow,phase:'requirements'});
        }
        announce('Run started.');
      }finally{if(dialog.open)update();}
    });
  };
}
$('configure').onclick=()=>runForm('genetic',state.capabilities.live?'live':'rehearsal');
async function effort(body){
  const result=await api('/api/effort',body);state.comparison=result.comparison;renderComparison();
}
async function mutate(callback){
  if(changing)return;
  changing=true;revision++;$('dialogError').hidden=true;$('error').hidden=true;
  try{await callback();}catch(error){report(error);}finally{changing=false;await refresh();}
}
$('stop').onclick=()=>mutate(async()=>{await api('/api/stop',{});announce('Stop requested.');});
function trialTotals(arm){
  const rows=Object.values(arm.phases);
  return {seconds:rows.reduce((sum,row)=>sum+row.seconds,0),interactions:rows.reduce((sum,row)=>sum+row.interactions,0),timed:rows.filter(row=>row.timed||row.seconds>0).length};
}
function verdictName(verdict){return verdict==='accepted'?'Meets needs':verdict==='needs-work'?'Needs work':'Pending';}
function makeArm(workflow){
  const elem=document.createElement('article');elem.className='arm';elem.dataset.workflow=workflow;
  elem.innerHTML='<div class="arm-head"><h2>'+esc(workflowName(workflow))+'</h2><span data-part="status"></span></div><dl class="brief-meta"><div><dt>Active time</dt><dd data-part="seconds">—</dd></div><div><dt>Interactions</dt><dd data-part="count">—</dd></div><div><dt>Verdict</dt><dd class="verdict-value" data-part="verdict">Pending</dd></div></dl><div data-part="partial" class="small muted"></div>'+
    '<div class="arm-links"><button type="button" class="text-button" data-launch="'+workflow+'">Configure trial '+icon('arrowRight')+'</button><button type="button" class="text-button" data-view="'+workflow+'">Review trial outputs '+icon('arrowRight')+'</button></div>'+
    '<form><div class="phase-row"><label>Effort phase<select name="phase">'+Object.entries(phases).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+'</select></label><button type="button" class="button secondary" data-action="timer"></button></div>'+
    '<div class="arm-controls"><button type="button" class="text-button" data-action="interaction">Log response or decision '+icon('check')+'</button></div>'+
    '<label>Unfinished work or review notes<textarea name="note" rows="2" maxlength="4000" placeholder="What still needs work?"></textarea></label>'+
    '<div class="verdict-row"><label>Participant verdict<select name="verdict"><option value="accepted">Meets needs</option><option value="needs-work">Needs work</option></select></label><button type="button" class="button secondary" data-action="verdict">Save verdict</button></div><p class="muted small" data-part="hint"></p></form>';
  const form=elem.querySelector('form');
  form.addEventListener('submit',e=>e.preventDefault());
  form.elements.phase.onchange=()=>renderComparison();
  elem.addEventListener('click',e=>{
    const action=e.target.closest('button')?.dataset.action;
    if(!action)return;
    const selectedPhase=form.elements.phase.value;
    const active=state.comparison?.active;
    if(action==='timer')mutate(()=>effort({action:active?.workflow===workflow?'pause':'start',workflow,phase:selectedPhase}));
    else if(action==='interaction')mutate(async()=>{await effort({action:'respond',workflow,phase:selectedPhase});announce('One '+phases[selectedPhase].toLowerCase()+' interaction recorded.');});
    else if(action==='verdict')mutate(async()=>{await effort({action:'verdict',workflow,phase:'review',verdict:form.elements.verdict.value,note:form.elements.note.value.trim()});announce('Participant verdict recorded.');});
  });
  return elem;
}
function renderComparison(){
  const c=state.comparison;if(!c?.arms)return;
  const arms=['standard','genetic'];
  if(!$('armGrid').children.length)for(const workflow of arms)$('armGrid').append(makeArm(workflow));
  const active=c.active;
  for(const elem of $('armGrid').children){
    const key=elem.dataset.workflow,a=c.arms[key],t=trialTotals(a),form=elem.querySelector('form');
    const part=n=>elem.querySelector('[data-part="'+n+'"]');
    const ownActive=active?.workflow===key, otherActive=active&&!ownActive;
    if(ownActive)form.elements.phase.value=active.phase;
    const phase=form.elements.phase.value;
    const data=!!(a.runId||a.verdict||t.timed||t.interactions);
    part('status').innerHTML=ownActive?chip('Timing '+phases[active.phase].toLowerCase(),'busy'):a.verdict?chip('Reviewed','success'):a.runId?chip('Trial recorded'):chip('No trial');
    part('seconds').textContent=t.timed?duration(t.seconds):'—';part('count').textContent=data?t.interactions:'—';
    part('verdict').textContent=verdictName(a.verdict);
    part('partial').textContent=t.timed>0&&t.timed<3?'Active time covers '+t.timed+' of 3 phases.':!t.timed?'Active time is unmeasured.':'All three phases have timing records.';
    const start=elem.querySelector('[data-launch]'); start.hidden=!!a.runId;start.disabled=!state.capabilities.live;
    if(!state.capabilities.live)start.title=state.capabilities.reason||'Provider-backed mode is unavailable.';
    elem.querySelector('[data-view]').hidden=!a.runId;
    form.elements.phase.disabled=!!a.verdict||ownActive;
    const canRecord=!!a.runId||phase==='requirements';
    const timer=elem.querySelector('[data-action="timer"]');timer.innerHTML=icon(ownActive?'pause':'clock')+(ownActive?'Pause timer':'Start timer');
    timer.disabled=!!(a.verdict||otherActive||!canRecord);
    elem.querySelector('[data-action="interaction"]').disabled=!!(a.verdict||otherActive||!canRecord);
    const reviewing=ownActive&&active.phase==='review';
    const stillRunning=state.run?.id===a.runId&&state.run.status==='running';
    elem.querySelector('[data-action="verdict"]').disabled=!!(a.verdict||!a.runId||!reviewing||stillRunning);
    form.elements.verdict.disabled=!!a.verdict;
    form.elements.note.readOnly=!!a.verdict;
    if(a.verdict){form.elements.verdict.value=a.verdict;form.elements.note.value=a.note||'';}
    part('hint').textContent=a.verdict?'Verdict saved.':otherActive?'Pause the other workflow’s timer before recording here.':!a.runId?'Start a provider-backed trial to record implementation and review.':stillRunning?'The verdict becomes available when the trial finishes.':reviewing?'Saving the verdict counts one review decision and pauses the timer.':'Start the final review timer while assessing the outputs, then save your verdict.';
  }
  $('pairNotice').textContent='Time only active participation. Pause during model work and include review of every output. '+(c.brief?'The first workflow gathered the requirements. The second confirms that frozen specification. Compare implementation and review effort separately.':'The first provider-backed workflow gathers requirements. The second confirms the same specification. Run order can affect requirements effort.');
  const measurement=(a,p)=>{
    const row=a.phases[p], observed=a.runId||a.verdict||row.interactions||row.timed;
    if(!observed)return 'Unmeasured';
    return (row.timed||row.seconds>0?duration(row.seconds):'Unmeasured time')+' · '+row.interactions+' interaction'+(row.interactions===1?'':'s');
  };
  const total=a=>{const t=trialTotals(a);if(!a.runId&&!t.timed&&!t.interactions)return 'Unmeasured';return (t.timed?duration(t.seconds)+(t.timed<3?' (partial)':''):'Unmeasured time')+' · '+t.interactions+' interaction'+(t.interactions===1?'':'s');};
  const rows=[...Object.entries(phases).map(([p,label])=>[label,...arms.map(k=>measurement(c.arms[k],p))]),['Total effort',...arms.map(k=>total(c.arms[k]))],['Run cost',...arms.map(k=>money(c.arms[k].cost?.usd))],['Meets needs?',...arms.map(k=>verdictName(c.arms[k].verdict))],['Review notes',...arms.map(k=>c.arms[k].note||'—')]];
  $('comparisonRows').innerHTML=rows.map(([lbl,...cols],i)=>'<tr class="'+(i===3?'total':'')+'"><th scope="row">'+esc(lbl)+'</th>'+cols.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('');
  $('runOrder').textContent=(c.order?.length?'Run order: '+c.order.map(workflowName).join(' → ')+'. ':'')+'This comparison describes one participant and task. Familiarity from the first run can affect the second.';
}
function resetForm(){
  showDialog('Measured effort','Reset comparison records','<form class="form-stack" id="resetForm"><p>Choose the participant records to clear. This removes their timings, interactions, verdicts, and trial associations.</p><label class="field">Records to clear<select name="scope"><option value="both">Both workflows</option><option value="standard">Standard implementation</option><option value="genetic">Genetic workflow</option></select></label><div class="form-actions"><button type="button" class="button secondary" data-close>Cancel</button><button class="button primary" type="submit">Reset selected records</button></div></form>');
  $('resetForm').onsubmit=e=>{
    e.preventDefault();const scope=e.target.elements.scope.value;
    mutate(async()=>{
      for(const workflow of scope==='both'?['standard','genetic']:[scope])await effort({action:'reset',workflow,phase:'requirements'});
      $('armGrid').replaceChildren();renderComparison();dialog.close();announce('Selected trial records reset.');
    });
  };
}
$('resetTrial').onclick=resetForm;
document.addEventListener('click',event=>{
  const target=event.target.closest('[data-node],[data-evidence],[data-spec],[data-close],[data-view],[data-launch],[data-return]');
  if(!target)return;
  if(target.hasAttribute('data-node'))evidenceNode(target.dataset.node);
  else if(target.hasAttribute('data-spec'))specification();
  else if(target.hasAttribute('data-evidence'))evidenceRun();
  else if(target.hasAttribute('data-close'))dialog.close();
  else if(target.hasAttribute('data-return')){state.archive=null;renderedRun='';renderRun();}
  else if(target.hasAttribute('data-launch'))runForm(target.dataset.launch,'live');
  else if(target.hasAttribute('data-view'))mutate(async()=>{
    const a=state.comparison.arms[target.dataset.view];
    const {run}=await api('/api/runs/'+encodeURIComponent(a.runId));state.archive=run.id===state.run?.id?null:run;
    renderedRun='';renderRun();location.hash='workspace';window.scrollTo(0,0);
  });
});
document.addEventListener('keydown',e=>{
  if(!['Enter',' '].includes(e.key))return;
  const n=e.target.closest('svg [role="button"]');if(!n)return;
  e.preventDefault();if(n.hasAttribute('data-node'))evidenceNode(n.dataset.node);else specification();
});
await refresh();
setInterval(()=>{if(!document.hidden)refresh();},1200);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
