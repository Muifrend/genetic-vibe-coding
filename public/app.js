import {modelIdentity, modelIcons, modelBadge, sourceModels} from './model-identity.js';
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
const statusName = value => ({blocked:'Blocked',complete:'Complete',running:'Running',failed:'Failed',stopped:'Stopped',selected:'Final output',advanced:'Advanced',passed:'Passed branch QA',unverified:'Unverified',checking:'Checking',queued:'Queued',building:'Building',pass:'Pass',fail:'Fail'}[value] || String(value || 'Pending'));
const chip = (label, style = '') => '<span class="chip ' + style + '"><span class="dot"></span>' + esc(label) + '</span>';
const statusChip = status => chip(statusName(status),({complete:'success',selected:'success',pass:'success',passed:'success',failed:'failed',fail:'failed',running:'busy',checking:'busy',building:'busy',unverified:'busy'}[status] || ''));
const labelOf = node => node.label || node.direction || node.id;
const modeName = run => run.trackEffort ? 'Measured trial' : 'Project build';
const short = (text, length) => String(text || '').length > length ? String(text).slice(0,length-1) + '…' : String(text || '');
const money = amount => Number.isFinite(amount) ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4}).format(amount) : 'Unmeasured';
const duration = seconds => {const s=Math.max(0,Math.floor(seconds || 0));return Math.floor(s/60) + 'm ' + String(s%60).padStart(2,'0') + 's';};
function previewURL(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol) && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) ? url.href : null; }
  catch { return null; }
}
const state = {run:null,comparison:null,capabilities:{},defaults:{},archive:null};
let renderedRun = '', renderedPreviews = '', fetching = false, changing = false, revision = 0;
let syncLaunchForm = null, viewChoice = null, viewRunId = null, evidenceView = null;
const followupDrafts = new Map();
const addressRun = () => new URL(location.href).searchParams.get('run');
const current = () => {
  const id=addressRun();
  if(!id || state.run?.id===id)return state.run;
  return state.archive?.id===id ? state.archive : null;
};
function runAddress(id) {
  const url=new URL(location.href);
  if(id)url.searchParams.set('run',id);else url.searchParams.delete('run');
  url.hash='workspace';
  return url;
}
const loadingSaved = new Set();
let failedSaved = '';
let lastArchiveRead = 0;
async function loadSavedRun(poll = false){
  const id=addressRun();
  if(!id || id===state.run?.id || loadingSaved.has(id) || failedSaved===id)return;
  const cached=state.archive?.id===id ? state.archive : null;
  if(cached && (!poll || cached.status!=='running' && Date.now()-lastArchiveRead<15000))return;
  loadingSaved.add(id);
  lastArchiveRead=Date.now();
  try{
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new Error('Invalid saved run link.');
    const {run}=await api('/api/runs/'+encodeURIComponent(id));
    if(run?.mode!=='live')throw new Error('This run is unavailable in your project history.');
    if(addressRun()===id && state.run?.id!==id){state.archive=run;renderRun();}
  }catch(error){
    if(addressRun()===id && !cached){
      if(error.status===404 || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))failedSaved=id;
      renderRun();report(error);
    }
  }finally{loadingSaved.delete(id);}
}
async function openWorkspace(id) {
  if(dialog.open)dialog.close();
  $('error').hidden=true;
  history.pushState(null,'',runAddress(id));
  failedSaved='';state.archive=null;renderedRun='';renderRun();route();
  await loadSavedRun();
  window.scrollTo(0,0);
}
const restartNotice = 'Restart the local server to load this version. In its terminal, press Ctrl+C and run npm start.';
function launchProblem() {
  if (state.workspaceVersion < 3 || !state.workspaceVersion) return restartNotice;
  if (!state.capabilities.live) return state.capabilities.reason || 'Set OPENAI_API_KEY in .env and restart the local server to build a project.';
  if (state.run?.status === 'running') return 'A search is already running. Let it finish or stop it before starting another.';
  return '';
}
async function api(path, body) {
  const options = body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(path,{...options,cache:'no-store'});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error=new Error(data.error || data.message || 'Request failed (' + response.status + ').');
    error.status=response.status;
    throw error;
  }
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
    const previousProblem = launchProblem();
    Object.assign(state,data,{run:data.run?.mode === 'live' ? data.run : null,workspaceVersion:data.workspaceVersion || 1});
    document.querySelector('.connection').classList.add('connected');
    $('connectionText').textContent = 'Local';
    $('configure').disabled = state.run?.status === 'running';
    $('history').disabled = state.workspaceVersion < 2;
    $('emptyBuild').disabled = Boolean(launchProblem());
    $('emptyHint').textContent = launchProblem();
    $('emptyHint').hidden = !launchProblem();
    if ($('error').dataset.connection === 'true') { $('error').hidden=true; delete $('error').dataset.connection; }
    if(state.archive?.id===state.run?.id)state.archive=null;
    renderRun(); renderComparison();
    await loadSavedRun(true);
    if(dialog.open && previousProblem!==launchProblem())syncLaunchForm?.();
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
window.addEventListener('popstate',()=>{failedSaved='';if(dialog.open)dialog.close();renderRun();route();loadSavedRun();});

function treeSVG(run) {
  const nodes = run.nodes || [];
  if (!nodes.length) return '<p class="graph-message">'+esc(run.status==='running'?'Preparing the first generation…':run.message||'No branches started.')+'</p>';
  const children = new Map(), byId = new Map(nodes.map(node => [node.id,node]));
  for (const node of nodes) {
    const parent = byId.has(node.parentId) ? node.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  // Each terminal branch owns one row. Center a parent on its descendants so the
  // actual fork remains readable when families have different numbers of children.
  const positions = new Map(), generations = new Map();
  let row = 0;
  function position(node) {
    const descendants = children.get(node.id) || [];
    const rows = descendants.map(position);
    const center = rows.length ? (rows[0]+rows[rows.length-1])/2 : row++;
    const generation=node.searchGeneration??node.generation;
    generations.set(generation,(generations.get(generation)||0)+1);
    positions.set(node.id,{x:249+generation*251,y:55+center*72});
    return center;
  }
  const roots = (children.get(null)||[]).map(position);
  const root = {x:58,y:55+(roots[0]+roots[roots.length-1])*36};
  const final = new Set(run.outputIds || []), selectedPath = new Set(final);
  for (const id of final) {
    let node = byId.get(id);
    while(node?.parentId && !selectedPath.has(node.parentId)) {
      selectedPath.add(node.parentId);
      node = byId.get(node.parentId);
    }
  }
  const edges = [], selectedEdges = [], boxes = [];
  for (const node of nodes) {
    const point = positions.get(node.id);
    if (!point) continue;
    const parent = positions.get(node.parentId) || root;
    const start = parent.x+(parent===root?48:99), end = point.x-99, mid=(start+end)/2;
    (selectedPath.has(node.id)?selectedEdges:edges).push('<path class="tree-edge'+(selectedPath.has(node.id)?' selected selected-edge':'')+'" d="M'+start+' '+parent.y+'H'+mid+'V'+point.y+'H'+end+'" fill="none"/>');
    const selected = final.has(node.id);
    const stateClass = selected?'final':['failed','unverified','stopped'].includes(node.status)?'inactive':['building','checking','queued'].includes(node.status)?'busy':'';
    const label = node.genome?.priority || node.direction || labelOf(node);
    const equivalent = sourceGroup(node,run).find(id=>id!==node.id);
    const similar = similarPeer(node,run);
    const sublabel = equivalent ? 'Same source · '+equivalent.toUpperCase() : similar ? 'Similar to '+similar.toUpperCase() : node.genome?.workflow || labelOf(node);
    const parentName = node.parentId ? node.parentId.toUpperCase() : node.seed ? 'saved '+node.seed.nodeId.toUpperCase() : 'brief';
    const title = [node.id.toUpperCase(), label, sublabel, codingAttribution(node,run), stageName(node), 'from '+parentName].filter(Boolean).join(' · ');
    boxes.push('<g class="tree-node '+stateClass+'" role="button" tabindex="0" data-status="'+esc(node.status)+'" data-selected="'+selected+'" data-node="'+esc(node.id)+'" aria-label="'+esc(title)+'"><title>'+esc(title)+'</title>'+
      '<rect class="node-box" x="'+(point.x-99)+'" y="'+(point.y-26)+'" width="198" height="52"/>'+
      '<text class="node-id" x="'+(point.x-91)+'" y="'+(point.y-11)+'">'+esc(node.id.toUpperCase())+'</text>'+
      '<text class="node-label" x="'+(point.x-56)+'" y="'+(point.y-11)+'">'+esc(short(label,22))+'</text>'+
      '<text class="node-sub" x="'+(point.x-91)+'" y="'+(point.y+2)+'">'+esc(short(sublabel,30))+'</text>'+treeModel(node,run,point.x-91,point.y+15)+'</g>');
  }
  const highest=Math.max(...generations.keys()), width=362+highest*251, height=Math.max(120,70+row*72);
  const header = (x,label) => '<text class="tree-heading" x="'+x+'" y="18" text-anchor="middle">'+label+'</text>';
  const headers = [...generations.entries()].sort((a,b)=>a[0]-b[0]).map(([g,count])=>header(249+g*251,'Generation '+(g+1)+' · '+count)).join('');
  const rootNode = '<g class="tree-node root" role="button" tabindex="0" data-spec="true" aria-label="Read the project brief"><rect class="node-box" x="10" y="'+(root.y-12)+'" width="96" height="24"/><text class="node-label" x="'+root.x+'" y="'+(root.y+4)+'" text-anchor="middle">Brief</text></g>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'" role="group" aria-label="Branch ancestry" style="min-width:'+width+'px;max-width:'+Math.ceil(width*1.45)+'px">'+header(root.x,'Origin')+headers+edges.join('')+selectedEdges.join('')+rootNode+boxes.join('')+'</svg>';
}
const comparisonIndices=new WeakMap();
function comparisonIndex(run){
  if(comparisonIndices.has(run))return comparisonIndices.get(run);
  const signatures=new Map(), similar=new Map(), builders=new Map();
  for(const call of run.usage || []){
    if(call.role!=='implementation' || typeof call.model!=='string' || !call.model.trim())continue;
    if(call.receipt && !(call.receipt.httpStatus>=200 && call.receipt.httpStatus<300))continue;
    if(call.receipt?.validated===false || call.receipt?.finishReason==='length')continue;
    if(!builders.has(call.nodeId))builders.set(call.nodeId,new Set());
    builders.get(call.nodeId).add(call.receipt?.returnedModel || call.model);
  }
  for(const node of run.nodes){
    if(node.signature){
      if(!signatures.has(node.signature))signatures.set(node.signature,[]);
      signatures.get(node.signature).push(node.id);
    }
    for(const c of node.visualComparisons||[]){
      if(c.distinct===false && c.referenceId){similar.set(node.id,c.referenceId);similar.set(c.referenceId,node.id);}
    }
    if(typeof node.duplicateOf==='string')similar.set(node.id,node.duplicateOf);
  }
  const index={signatures,similar,builders};comparisonIndices.set(run,index);return index;
}
function sourceGroup(node,run){return comparisonIndex(run).signatures.get(node.signature)||[];}
function similarPeer(node,run){return comparisonIndex(run).similar.get(node.id);}
function modelGroups(node,run){
  const {ids:actual,exact}=sourceModels(node,run.usage);
  const assigned=typeof node.codingModel==='string' ? node.codingModel : '';
  return [{role:exact?'Implementation':'Branch model',ids:actual},{role:'Assigned',ids:assigned && !actual.includes(assigned)?[assigned]:[]}].filter(g=>g.ids.length);
}
function codingAttribution(node,run){
  return modelGroups(node,run).map(g=>g.role+' · '+g.ids.join(', ')).join(' / ');
}
function modelLine(node,run,full=false){
  return modelGroups(node,run).map(group=>'<div class="model-line"><span>'+esc(group.role)+'</span>'+group.ids.map(id=>modelBadge(id)+
    (full && modelIdentity(id).name!==id?'<code>'+esc(id)+'</code>':'')).join('')+'</div>').join('');
}
function treeModel(node,run,x,y){
  const groups=modelGroups(node,run);
  if(!groups.length)return '';
  const ids=groups.flatMap(g=>g.ids), visible=ids.slice(0,3);
  const symbols=visible.map((id,i)=>{
    const {key}=modelIdentity(id);
    return '<g class="tree-model-symbol model-'+key+'" transform="translate('+(x+i*13)+' '+(y-7)+') scale(.78)">'+modelIcons[key]+'</g>';
  }).join('');
  const label=(groups[0].role==='Assigned'?'Assigned · ':'')+ids.map(id=>modelIdentity(id).short).join(' / ');
  return '<g aria-hidden="true">'+symbols+'<text class="node-model-name" x="'+(x+visible.length*13)+'" y="'+(y+1)+'">'+esc(short(label,27))+'</text></g>';
}
function legendFor(run){
  const listed=Array.isArray(run.codingModels)?run.codingModels.filter(id=>typeof id==='string'&&id):[];
  const actual=[...comparisonIndex(run).builders.values()].flatMap(set=>[...set]);
  const ids=[...new Set([...listed,...actual,...run.nodes.map(n=>n.codingModel).filter(id=>typeof id==='string'&&id)])];
  if(!ids.length)return '';
  return '<strong>Coding model</strong>'+ids.map(modelBadge).join('');
}
function rosterSection(run){
  const assigned=Array.isArray(run.codingModels) ? run.codingModels.filter(m=>typeof m==='string'&&m) : [];
  const recorded=[...new Set([...comparisonIndex(run).builders.values()].flatMap(set=>[...set]))];
  const roster=assigned.length ? assigned : recorded;
  if(!roster.length)return '';
  const policy=run.modelRouting==='rotating'?'Branch rotation order':run.modelRouting==='pinned'?'Pinned coding model':'Coding models';
  const label=assigned.length ? policy : 'Recorded implementation models';
  const list=run.modelRouting==='rotating' && assigned.length ? 'ol' : 'ul';
  return '<section class="dialog-section"><h3>'+esc(label)+'</h3>'+(run.codingProvider?'<p>'+esc(run.codingProvider)+'</p>':'')+
    '<'+list+' class="coding-roster">'+roster.map(id=>'<li>'+modelBadge(id)+(modelIdentity(id).name!==id?' <code>'+esc(id)+'</code>':'')+'</li>').join('')+'</'+list+'></section>';
}
function stageName(node){
  return node.stage ? String(node.stage).replace(/[-_]/g,' ') : statusName(node.status);
}
function candidateReason(node){
  if(node.status==='building' || node.status==='checking'){
    const last=node.iterations?.at(-1);
    if(last?.reason)return 'Last reviewed draft · '+last.reason;
    if(node.sourceUrl)return 'The draft is available for review.';
    return 'The first draft is being built.';
  }
  return node.reason || node.direction || 'Evaluation is pending.';
}
function runtimeLabel(node){
  return ({web:'Web application',node:'Node.js project',python:'Python project',source:'Source project'}[node.runtime?.kind] || (node.previewUrl?'Web application':'Source project'));
}
function previewReason(node){
  if(typeof node.previewUnavailable==='string'&&node.previewUnavailable.trim())return node.previewUnavailable;
  if(node.runtime?.kind&&node.runtime.kind!=='web')return 'This project has no browser interface.';
  return 'The local web preview is unavailable.';
}
function renderArtifactView(run) {
  if(viewRunId!==run.id){viewChoice=null;viewRunId=run.id;}
  const view = viewChoice || (run.status==='running'||!(run.outputIds||[]).length?'lineage':'preview');
  $('outputPane').hidden=view!=='preview'; $('lineagePane').hidden=view!=='lineage';$('candidatesPane').hidden=view!=='candidates';
  for(const button of document.querySelectorAll('[data-artifact-view]')){
    const selected=button.dataset.artifactView===view;
    button.setAttribute('aria-pressed',String(selected));
  }
}
function renderCandidateList(run){
  if(!run.nodes.length){$('candidateList').innerHTML='<p class="muted small">Waiting for the first candidates.</p>';return;}
  $('candidateList').innerHTML=[...run.nodes].reverse().map(n=>{
    const exact=sourceGroup(n,run).find(id=>id!==n.id), near=similarPeer(n,run);
    const passed=(n.checks||[]).filter(c=>c.status==='pass').length;
    const functional=n.checks?.length?passed+'/'+n.checks.length+' checks':'Checks pending';
    const visual=n.visualReview?(n.visualReview.ready?'User-facing QA passed':'User-facing QA needs work'):'User-facing QA unreviewed';
    const lineage=n.parentId?'From '+n.parentId.toUpperCase():n.seed?'From saved '+n.seed.nodeId.toUpperCase():'From brief';
    const attempts=n.iterations?.length;
    const similarity=exact?'Same source as '+exact.toUpperCase():near?'Similar to '+near.toUpperCase():'';
    return '<article class="genome-row"><div class="genome-row-identity"><button class="branch-id" data-node="'+esc(n.id)+'">'+esc(n.id.toUpperCase())+'</button><span>'+esc(lineage)+'</span></div><div class="genome-row-summary">'+
      '<button class="text-button genome-name" data-node="'+esc(n.id)+'">'+esc(n.genome?.priority||n.direction||labelOf(n))+'</button><p>'+esc(n.genome?.workflow||labelOf(n))+'</p>'+modelLine(n,run)+
      '<p class="muted small">'+esc([functional,visual,attempts?attempts+' reviewed iteration'+(attempts===1?'':'s'):null].filter(Boolean).join(' · '))+'</p>'+
      (similarity?'<p class="duplicate-note">'+esc(similarity)+'</p>':'')+'</div><div class="genome-row-action">'+statusChip(n.status)+openLink(n,run)+'</div></article>';
  }).join('');
}
function renderThread(run) {
  const message = (kind,speaker,content) => '<div class="thread-message '+kind+'"><span class="speaker">'+speaker+'</span><div class="message-body">'+content+'</div></div>';
  const userText = text => '<p>'+esc(text)+'</p>';
  const turns = (run.turns||[]).map(turn=>{
    const count=turn.outputCount??0;
    return message('user','You',userText(turn.request))+message('assistant','Factory','<button type="button" class="text-button" data-open-run="'+esc(turn.runId)+'">'+count+' selected output'+(count===1?'':'s')+' · View run</button>');
  }).join('');
  const revision=run.revision;
  const prior=revision?'<p class="reply-context">Revising <button type="button" class="text-button" data-open-run="'+esc(revision.runId)+'">'+esc(revision.label||revision.nodeId||'the previous brief')+'</button></p>':'';
  const nodes=run.nodes||[];
  const summary=run.message || (run.status==='running'?'Starting the search.':'Search finished.');
  const inFlight=nodes.filter(node=>['building','checking'].includes(node.status));
  const activity=run.status==='running'&&inFlight.length?'<p class="thread-activity">'+esc(inFlight.map(n=>n.id.toUpperCase()+' · '+stageName(n)+(n.iterations?.length?' · '+n.iterations.length+' reviewed':'' )).join('\n'))+'</p>':'';
  const thread=$('runThread'), scroller=thread.parentElement;
  const followLatest=scroller && (thread.dataset.runId!==run.id || scroller.scrollTop+scroller.clientHeight>=scroller.scrollHeight-32);
  thread.dataset.runId=run.id;
  const interview=(run.interview?.conversation||[]).map(t=>message('assistant','Interviewer',userText(t.question))+message('user','You',userText(t.answer))).join('');
  const resumed=run.continuation?'<p>Continuing from <button type="button" class="text-button" data-open-run="'+esc(run.continuation.runId)+'">the saved candidates</button></p>':'';
  const cycles=(run.cycles||[]).map(c=>'<p>Cycle '+esc(c.number)+' retained '+esc(c.survivors.join(', ').toUpperCase())+' · '+c.qualified.length+' qualified outputs</p>').join('');
  thread.innerHTML=turns+message('user','You',resumed+prior+userText(revision?.request||run.interview?.brief||run.brief))+interview+
    message('assistant','Factory',userText(summary)+activity+cycles);
  if(followLatest)scroller.scrollTop=scroller.scrollHeight;
}
function renderFollowup(run) {
  const field=$('followupBrief'), select=$('followupBase');
  if(field.dataset.runId!==run.id){
    if(field.dataset.runId)followupDrafts.set(field.dataset.runId,field.value);
    field.value=followupDrafts.get(run.id)||'';
    field.dataset.runId=run.id;
  }
  const finalists=(run.outputIds||[]).map(id=>run.nodes.find(n=>n.id===id)).filter(n=>n?.sourceUrl);
  const identity=JSON.stringify([run.id,finalists.map(n=>[n.id,labelOf(n)])]);
  if(select.dataset.options!==identity){
    select.innerHTML=finalists.map(n=>'<option value="'+esc(n.id)+'">'+esc(n.id.toUpperCase()+' · '+labelOf(n))+'</option>').join('');
    select.dataset.options=identity;
  }
  $('followupBaseLabel').hidden=finalists.length<2;
  const unavailable=launchProblem() || (run.status==='running'?'The follow-up composer opens when this search finishes.':'');
  select.disabled=Boolean(unavailable);
  $('followupBuild').disabled=Boolean(unavailable);
  const fallback=!unavailable && !finalists.length?(run.nodes.some(node=>node.sourceUrl)?'The next change starts from the latest saved source.':'The next change starts from this brief.'):'';
  $('followupHint').textContent=unavailable||fallback;
  $('followupHint').hidden=!(unavailable||fallback);
}
function renderRun() {
  const run = current(), workspace = $('workspace');
  if (!run) {
    workspace.dataset.empty='true';
    $('graph').replaceChildren(); $('previewGrid').replaceChildren(); $('briefBody').replaceChildren();
    $('emptyForm').hidden=Boolean(addressRun());
    $('archived').hidden=!addressRun(); $('stop').hidden=true;
    if(addressRun())$('archived').innerHTML='<span>'+esc(failedSaved===addressRun()?'Saved run unavailable':'Opening saved run…')+'</span><button class="text-button" data-return>Back to workspace</button>';
    $('continueSearch').hidden=true; $('runContext').textContent=''; $('status').textContent=''; $('previewCount').textContent='';
    renderedRun=''; renderedPreviews='';
    $('runThread').replaceChildren();
    return;
  }
  $('emptyForm').hidden=false;
  workspace.toggleAttribute('data-empty',false);
  renderArtifactView(run); renderFollowup(run);
  const archived=run.id!==state.run?.id;
  const key=JSON.stringify([run,archived]);
  if(key!==renderedRun){
    renderedRun=key;
    refreshEvidenceDialog(run);
    const nodes=run.nodes||[];
    const generation=run.searchGeneration ?? nodes.reduce((last,node)=>Math.max(last,node.searchGeneration??node.generation),-1);
    const levels=run.config?.cycleLevels;
    const progress=generation>=0 && levels
      ? 'Cycle '+(1+Math.floor(generation/levels))+' · Generation '+(1+generation%levels)+' of '+levels
      : generation>=0?'Generation '+(generation+1):'Preparing first generation';
    $('runContext').textContent=run.status==='running'
      ? (run.progressLabel || progress)+' · '+(run.outputIds?.length || 0)+' final outputs'
      : (run.cycles?.length?run.cycles.length+' cycle'+(run.cycles.length===1?'':'s')+' completed · ':'')+(run.outputIds?.length || 0)+' of '+(run.config?.outputs||1)+' outputs selected';
    $('graph').innerHTML=treeSVG(run);renderCandidateList(run);
    let modelLegend=$('modelLegend');
    if(!modelLegend){
      modelLegend=document.createElement('div');modelLegend.id='modelLegend';modelLegend.className='model-legend';
      modelLegend.setAttribute('role','group');modelLegend.setAttribute('aria-label','Coding model');
      $('lineagePane').querySelector('.legend').before(modelLegend);
    }
    modelLegend.innerHTML=legendFor(run);
    modelLegend.hidden=!modelLegend.childElementCount;
    $('runningLegend').hidden=!nodes.some(n=>['building','checking','queued'].includes(n.status));
    $('status').innerHTML=statusChip(run.status);
    renderThread(run);
    const models=[...new Set((run.usage||[]).filter(call=>call.role==='implementation').map(call=>call.model).filter(Boolean))];
    $('briefBody').textContent=[(run.criteria?.length||0)+' acceptance criteria',models.length?'Builder · '+models.join(', '):null].filter(Boolean).join('  /  ');
    $('stop').hidden=archived||run.status!=='running';
    $('continueSearch').hidden=run.workflow!=='genetic'||!nodes.some(n=>n.sourceUrl)||state.run?.status==='running'||run.status==='running';
    $('archived').hidden=!archived;
    if(archived)$('archived').innerHTML='<span>'+esc(run.status==='running'?'Following a running build':'Viewing a prior run')+'</span><button class="text-button" data-return>Back to workspace</button>';
  }
  const byId=new Map(run.nodes.map(n=>[n.id,n]));
  // Only published selections become final outputs. Completed runs must never
  // substitute a leading preview from a low-diversity or failed branch.
  const provisional=run.status==='running';
  const ids=provisional?run.previewIds:run.outputIds;
  const outputs=(ids||[]).map(id=>byId.get(id)).filter(Boolean);
  const pkey=JSON.stringify([run.id,provisional,outputs.map(n=>[n.id,n.label,n.approach,n.direction,n.artifactKey,codingAttribution(n,run),n.previewUrl,n.runtime,n.sourceUrl,n.previewUnavailable,n.genome,n.visualReview?.ready,similarPeer(n,run),sourceGroup(n,run).length,n.iterations?.length,n.stage])]);
  $('previewCount').textContent=provisional?(outputs.length?outputs.length+' provisional':'Awaiting checks'):outputs.length+' of '+(run.config?.outputs||1)+' selected';
  if(pkey===renderedPreviews)return;
  renderedPreviews=pkey;
  const grid=$('previewGrid');
  for(const card of [...grid.children])if(!outputs.some(n=>n.id===card.dataset.id))card.remove();
  const existing=new Map([...grid.children].map(card=>[card.dataset.id,card]));
  for(const [index,node] of outputs.entries()){
    let card=existing.get(node.id);
    const url=candidatePreview(node,run);
    const identity=JSON.stringify([run.id,node.id,node.artifactKey,url,node.runtime,node.previewUnavailable]);
    if(!card||card.dataset.identity!==identity){
      const newCard=document.createElement('article');
      newCard.className='preview-card';newCard.dataset.id=node.id;newCard.dataset.identity=identity;
      newCard.innerHTML='<div class="card-head"></div><div class="preview-frame">'+(url?'<iframe sandbox="allow-scripts allow-forms allow-same-origin" title="'+esc(labelOf(node))+' preview" src="'+esc(url)+'"></iframe>':'<div class="source-preview"><strong>'+esc(runtimeLabel(node))+'</strong><code>'+esc(node.runtime?.entry||'')+'</code><p>'+esc(node.instructions||previewReason(node))+'</p></div>')+'</div><div class="card-foot"></div>';
      if(card)card.replaceWith(newCard);
      card=newCard;
    }
    const g=node.genome;
    const goal=g?'<p class="card-genome">'+esc(g.priority)+' <span>·</span> '+esc(g.workflow)+'</p>':'';
    const same=sourceGroup(node,run).find(id=>id!==node.id), similar=similarPeer(node,run);
    const duplicate=same?'Matches '+same.toUpperCase()+' source':similar?'Similar to '+similar.toUpperCase():'';
    card.querySelector('.card-head').innerHTML='<span class="origin-tag">'+esc(node.id.toUpperCase())+'</span><div>'+goal+'<h3>'+esc(labelOf(node))+'</h3>'+modelLine(node,run)+'<p class="card-direction">'+esc(node.approach||node.direction)+'</p>'+(duplicate?'<p class="duplicate-note">'+esc(duplicate)+'</p>':'')+'</div>';
    card.querySelector('.card-foot').innerHTML='<button class="text-button" data-node="'+esc(node.id)+'">Genome and QA</button>'+openLink(node,run)+sourceLink(node,run);
    if(grid.children[index]!==card)grid.insertBefore(card,grid.children[index]||null);
  }
}
const dialog=$('dialog');
function showDialog(kicker,title,html,wide=false){
  evidenceView=null;
  $('dialogKicker').textContent=kicker; $('dialogTitle').textContent=title; $('dialogBody').innerHTML=html;
  $('dialogError').hidden=true;dialog.classList.toggle('wide',wide);
  syncLaunchForm=null;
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
  const criteria=run.criteria?.length?'<ul>'+run.criteria.map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul>':'<p>'+esc(run.status==='running'?'Generating acceptance checks from the brief.':run.message||'No acceptance checks were recorded.')+'</p>';
  showDialog('Run brief','Shared specification','<section class="dialog-section"><h3>Desired outcome</h3><p>'+esc(run.brief)+'</p></section><section class="dialog-section"><h3>Acceptance criteria</h3>'+criteria+'</section><section class="dialog-section"><h3>Search settings</h3><p>'+esc(workflowName(run.workflow))+' · '+esc(modeName(run))+'</p><p class="muted small">'+esc(run.config.branches)+' branches per choice · '+(run.config.cycleLevels?esc(run.config.cycleLevels)+' levels per cycle':esc(run.config.depth)+' expansion rounds')+' · up to '+esc(run.config.outputs)+' outputs</p><p class="muted small">Directions: '+esc((run.config.directions||[]).join(', '))+'</p></section>');
}
$('showSpec').onclick=specification;
$('expand').onclick=()=>{const run=current();if(run)showDialog('Branch explorer','Search lineage','<div class="lineage expanded"><div class="graph">'+treeSVG(run)+'</div><div class="model-legend" role="group" aria-label="Coding model">'+legendFor(run)+'</div></div><p class="muted small below">Select a candidate to inspect its checks and selection outcome.</p>',true);};
function productBase(node,run){
  const prefix=node.id+'-v';
  const version=node.artifactKey?.startsWith(prefix) ? node.artifactKey.slice(prefix.length) : '';
  return '/api/runs/'+encodeURIComponent(run.id)+'/nodes/'+encodeURIComponent(node.id)+(/^[1-9]\d*$/.test(version)?'/versions/'+version:'');
}
function sourceLink(node,run){
  const value=node.sourceUrl && (run && node.artifactKey ? productBase(node,run)+'/source.tar' : node.sourceUrl);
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
  return '<div class="usage-list">'+calls.map(call=>{
    const receipt=call.receipt;
    const response=receipt ? [receipt.host,receipt.httpStatus ? 'HTTP '+receipt.httpStatus : 'No HTTP response',receipt.requestId,receipt.completionId].filter(Boolean).join(' · ') : '';
    return '<div class="evidence-item"><div class="detail-summary"><strong>'+esc(call.role)+'</strong><span>'+esc(call.model)+'</span></div><p>'+esc(call.inputTokens??'Unknown')+' input tokens · '+esc(call.outputTokens??'Unknown')+' output tokens · '+esc(money(call.usd))+'</p><p>'+esc(call.detail)+'</p>'+(response?'<p class="small">'+esc(response)+'</p>':'')+'</div>';
  }).join('')+'</div>';
}
function candidatePreview(node,run) {
  if (node.runtime?.kind==='web' && node.sourceUrl && run) {
    return productBase(node,run)+'/preview';
  }
  return previewURL(node.previewUrl);
}
function openLink(node,run=current()){
  const href=candidatePreview(node,run);
  if(!href)return '';
  return '<a class="button secondary inline" href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">Open '+esc(node.id.toUpperCase())+' implementation '+icon('external')+'</a>';
}
function facts(rows){
  return '<dl class="candidate-facts">'+rows.filter(([,v])=>v).map(([name,value])=>'<div><dt>'+esc(name)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
}
function genomeSection(n){
  const g=n.genome;
  if(!g)return '<section class="dialog-section"><h3>Branch priority</h3><p>'+esc(n.direction||n.plannedApproach||'No priority recorded.')+'</p></section>';
  return '<section class="dialog-section"><h3>Genome</h3>'+facts([
    ['Priority',g.priority],['Workflow',g.workflow],['Working trait',g.trait],
    ['Inherited',(g.inheritedTraits||[]).join(' ')],['Mutation',g.mutation],['Tradeoff',g.tradeoff],
  ])+(g.qaTargets?.length?'<details class="below"><summary>What this genome asks QA to verify</summary><ul>'+g.qaTargets.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul></details>':'')+'</section>';
}
function reviewSection(n,run){
  const v=n.visualReview, comparisons=n.visualComparisons||[];
  const peers=sourceGroup(n,run).filter(id=>id!==n.id);
  const matches=peers.length?'<p class="duplicate-note">Identical source to '+peers.map(id=>'<button class="text-button" data-node="'+esc(id)+'">'+esc(id.toUpperCase())+'</button>').join(', ')+'.</p>':'';
  const overlap=similarPeer(n,run);
  const peerNote=overlap&&!comparisons.some(c=>c.referenceId===overlap)?'<p class="below">Similarity recorded with <button class="text-button" data-node="'+esc(overlap)+'">'+esc(overlap.toUpperCase())+'</button>.</p>':'';
  const visual=v?'<div class="detail-summary">'+chip(v.ready?'Ready':'Needs revision',v.ready?'success':'failed')+(Number.isFinite(v.score)?'<strong>'+v.score+'/100</strong>':'')+'</div><p>'+esc(v.reason)+'</p>'+facts([['First use',v.firstUse],['Working state',v.workingState]])+
    (v.dimensions?'<p class="review-dimensions">'+Object.entries(v.dimensions).map(([k,value])=>esc(k)+' '+esc(value)+'/4').join(' · ')+'</p>':'')+
    (v.changes?.length?'<ul>'+v.changes.map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul>':''):'<p class="muted small">No user-facing quality verdict recorded.</p>';
  const body=comparisons.map(c=>'<article class="evidence-item"><div class="detail-summary">'+chip(c.distinct?'Distinct':'Similar',c.distinct?'success':'busy')+'<button class="text-button" data-node="'+esc(c.referenceId)+'">Compared with '+esc(String(c.referenceId).toUpperCase())+'</button></div>'+facts([['Opening',c.openingDifference],['Workflow',c.workflowDifference]])+'</article>').join('');
  const cycle=run.nodes.flatMap(node=>node.selectionComparisons||[]).filter(pair=>pair.subjectId===n.id || pair.referenceId===n.id).map(pair=>
    '<article class="evidence-item"><div class="detail-summary">'+chip(pair.distinct?'Distinct':'Similar',pair.distinct?'success':'busy')+'<strong>'+esc(pair.subjectKey+' compared with '+pair.referenceKey)+'</strong></div>'+
    facts([['Opening · '+pair.openingScore+'/4',pair.openingDifference],['Workflow · '+pair.workflowScore+'/4',pair.workflowDifference]])+'</article>').join('');
  return '<section class="dialog-section"><h3>User-facing QA</h3>'+visual+'</section><section class="dialog-section"><h3>Comparison with other branches</h3>'+matches+body+peerNote+
    (cycle?'<h3>Cycle selection comparisons</h3>'+cycle:'')+(!matches&&!body&&!peerNote&&!cycle?'<p class="muted small">No pairwise review recorded.</p>':'')+'</section>';
}
function iterationSection(n){
  const attempts=n.iterations||[];
  if(!attempts.length)return '';
  return '<section class="dialog-section"><details><summary>Build iterations · '+attempts.length+'</summary>'+attempts.map(a=>{
    const result=a.functionalPass===true?'Functional checks passed':a.functionalPass===false?'Functional checks need work':'';
    const base='/api/runs/'+encodeURIComponent(current().id)+'/nodes/'+encodeURIComponent(n.id)+'/versions/'+encodeURIComponent(a.attempt);
    const link=a.artifactKey && n.runtime?.kind==='web' ? '<a class="text-button" href="'+esc(base+'/preview')+'" target="_blank" rel="noopener noreferrer">Open this draft '+icon('external')+'</a>' : '';
    return '<article class="evidence-item"><div class="detail-summary"><strong>Attempt '+esc(a.attempt)+'</strong>'+link+'</div>'+facts([['Functionality',result],['User-facing QA',a.visualReview?.reason],['Changes requested',Array.isArray(a.feedback)?a.feedback.join(' '):a.feedback],['Source candidate',a.sourceNodeId&&String(a.sourceNodeId).toUpperCase()]])+'</article>';
  }).join('')+'</details></section>';
}
function originMarkup(node,run){
  const seed=node.seed || (!node.parentId && run.revision?.nodeId ? {runId:run.revision.runId,nodeId:run.revision.nodeId} : null);
  if(seed)return 'Saved '+esc(String(seed.nodeId).toUpperCase())+' from <a class="underlined" href="'+esc(runAddress(seed.runId).href)+'">run '+esc(seed.runId.slice(0,8))+'</a>';
  if(node.parentId)return '<button class="text-button" data-node="'+esc(node.parentId)+'">'+esc(node.parentId.toUpperCase())+'</button>';
  return 'Shared specification';
}
function evidenceVersion(node,run) {
  const usageCount=(run.usage||[]).filter(entry=>entry.nodeId===node.id).length;
  return JSON.stringify([node.artifactKey,node.proofKey,node.status,node.stage,node.reason,node.iterations?.length,
    node.sourceUrl,node.codingModel,node.checks,node.visualReview,node.visualComparisons,node.followupEvidence,usageCount,run.outputIds,run.previewIds,
    run.nodes.flatMap(n=>n.selectionComparisons||[]).filter(p=>p.subjectId===node.id || p.referenceId===node.id).map(p=>p.storageKey)]);
}
function refreshEvidenceDialog(run) {
  if(!dialog.open || evidenceView?.runId!==run.id)return;
  const node=run.nodes.find(item=>item.id===evidenceView.id);
  if(!node || evidenceVersion(node,run)===evidenceView.version)return;
  const openSections=new Set([...dialog.querySelectorAll('details[open] > summary')].map(item=>item.textContent));
  const scroll=dialog.scrollTop;
  evidenceNode(node.id);
  for(const section of dialog.querySelectorAll('details')){
    if(openSections.has(section.querySelector('summary')?.textContent))section.open=true;
  }
  dialog.scrollTop=scroll;
}
function evidenceNode(id){
  const run=current(), n=run?.nodes?.find(nd=>nd.id===id); if(!n)return;
  const url=candidatePreview(n,run);
  const included=run.outputIds?.includes(n.id), leading=run.previewIds?.includes(n.id);
  const calls=(run.usage||[]).filter(call=>call.nodeId===n.id);
  const choice=[['Branch decision',n.decision],['Planned approach',n.plannedApproach],['Implemented approach',n.approach]].filter(([,value])=>value);
  const plan=choice.length?'<section class="dialog-section">'+choice.map(([label,value])=>'<h3>'+esc(label)+'</h3><p class="evidence-copy">'+esc(value)+'</p>').join('')+'</section>':'';
  const observations=n.browserEvidence||n.evidenceUrl?'<section class="dialog-section"><h3>'+esc(n.runtime?.kind&&n.runtime.kind!=='web'?'Runtime observations':'Browser observations')+'</h3>'+(n.evidenceUrl?'<details id="capturedViews"><summary>View captured screens</summary><div id="screenFrames"></div></details>':'')+(n.browserEvidence?'<details><summary>Recorded observations</summary><p class="observations">'+esc(n.browserEvidence)+'</p></details>':'')+'</section>':'';
  const focused=n.followupEvidence;
  const followup=focused?'<section class="dialog-section"><h3>Follow-up browser review</h3><p>'+esc(focused.reason)+'</p><ul>'+
    focused.criteria.map(name=>'<li>'+esc(name)+'</li>').join('')+'</ul>'+(focused.proofKey?'<details id="followupViews"><summary>View follow-up recording</summary><div id="followupFrames"></div></details>':'')+'</section>':'';
  const runtime='<section class="dialog-section"><h3>'+esc(runtimeLabel(n))+'</h3>'+(n.runtime?.entry?'<p>Entry point <code>'+esc(n.runtime.entry)+'</code></p>':'')+(!url?'<p class="muted small">'+esc(previewReason(n))+'</p>':'')+(n.instructions?'<details class="below"><summary>Project run instructions</summary><p class="observations instructions">'+esc(n.instructions)+'</p></details>':'')+'</section>';
  const usage=calls.length?'<section class="dialog-section"><h3>Candidate model usage</h3>'+usageRows(calls)+'</section>':'';
  let judge='';
  if(n.judgment||n.judge){const j=n.judgment||n.judge;judge='<section class="dialog-section"><h3>'+'Independent review'+'</h3><p>'+esc(typeof j==='string'?j:j.reason||j.summary||j.detail||'See criterion-level evidence below.')+'</p></section>';}
  showDialog('Candidate '+String(n.id).toUpperCase()+' · Evidence',labelOf(n),
    '<section class="dialog-section"><div class="detail-summary">'+statusChip(n.status)+(n.stage&&stageName(n).toLowerCase()!==statusName(n.status).toLowerCase()?'<strong>'+esc(stageName(n))+'</strong>':'')+'</div><p class="below">'+esc(candidateReason(n))+'</p>'+modelLine(n,run,true)+
    '<p class="muted small below">'+esc([included?'Selected final output':leading?'Leading preview':'Explored branch',n.eligible?'Eligible for selection':null,Number.isFinite(n.score)?'Fitness '+n.score:null].filter(Boolean).join(' · '))+'</p>'+
    '<p class="muted small">Source · '+originMarkup(n,run)+' · Generation '+esc((n.searchGeneration??n.generation)+1)+'</p><div class="modal-links">'+openLink(n,run)+sourceLink(n,run)+'</div></section>'+genomeSection(n)+
    '<section class="dialog-section"><h3>Functional QA</h3>'+checkRows(n.checks)+'</section>'+reviewSection(n,run)+observations+followup+iterationSection(n)+plan+judge+runtime+usage+'<div class="modal-links"><button class="text-button" data-evidence>All candidates '+icon('arrowRight')+'</button></div>');
  evidenceView={runId:run.id,id:n.id,version:evidenceVersion(n,run)};
  const storedAttempt=n.iterations?.find(item=>item.artifactKey===n.artifactKey);
  const proofBase='/api/runs/'+encodeURIComponent(run.id)+'/nodes/'+encodeURIComponent(n.id)+
    (storedAttempt?'/versions/'+encodeURIComponent(storedAttempt.attempt):'');
  const bindRecording=(galleryId,framesId,asset)=>{
    const gallery=$(galleryId);
    if(gallery) gallery.ontoggle=async()=>{
      if(!gallery.open || gallery.dataset.loaded)return;
      gallery.dataset.loaded='true';
      const frames=$(framesId);
      try {
        const data=await api(proofBase+'/'+asset);
        frames.replaceChildren(...data.screenshots.map((jpeg,i)=>{
          const fig=document.createElement('figure'), img=document.createElement('img'), cap=document.createElement('figcaption');
          img.alt='Observed candidate screen '+data.views[i];img.src='data:image/jpeg;base64,'+jpeg;
          cap.textContent='View '+data.views[i];fig.append(img,cap);return fig;
        }));
        if(asset==='followup-observations'){
          const log=document.createElement('p');log.className='observations';log.textContent=data.browserEvidence;frames.append(log);
        }
      }catch(error){delete gallery.dataset.loaded;frames.textContent=error.message;}
    };
  };
  bindRecording('capturedViews','screenFrames','observations');
  bindRecording('followupViews','followupFrames','followup-observations');
}
function evidenceRun(){
  const run=current(); if(!run)return;
  const output=new Set(run.outputIds||[]), selected=run.nodes.filter(n=>output.has(n.id));
  const time=new Date(run.createdAt);
  const canUseDate=Number.isFinite(time.getTime());
  const contract=run.verificationContract?'<section class="dialog-section"><details><summary>Independent verification contract</summary><p class="observations instructions">'+esc(run.verificationContract)+'</p></details></section>':'';
  const note='Candidates must pass the shared checks. Final selection considers both quality and differences between implementations.';
  const extra=run.events?.length?'<section class="dialog-section"><h3>Run log</h3>'+run.events.map(item=>'<p class="muted small">'+esc(typeof item==='string'?item:item.message||item.detail||item.type)+'</p>').join('')+'</section>':'';
  showDialog('Evaluation record','Run evidence',
    '<section class="dialog-section"><div class="detail-summary">'+statusChip(run.status)+' <strong>'+esc(modeName(run))+'</strong></div><p class="below">'+esc(run.message)+'</p><p class="muted small below">'+esc(note)+'</p>'+(canUseDate?'<p class="muted small">Started '+esc(time.toLocaleString())+'</p>':'')+'</section>'+
    rosterSection(run)+'<section class="dialog-section"><h3>Final outputs</h3><p>'+selected.length+' of '+esc(run.workflow==='standard'?1:run.config.outputs)+' requested outputs selected.</p><div class="results-list below">'+selected.map(n=>'<article class="result-row"><button class="text-button" data-node="'+esc(n.id)+'">'+esc(String(n.id).toUpperCase()+' · '+labelOf(n))+icon('arrowRight')+'</button><div class="result-links">'+openLink(n)+sourceLink(n,run)+'</div></article>').join('')+'</div></section>'+
    '<section class="dialog-section"><h3>All candidates</h3>'+run.nodes.map(n=>'<div class="evidence-item"><div class="detail-summary">'+statusChip(n.status)+'<button class="text-button" data-node="'+esc(n.id)+'">'+esc(String(n.id).toUpperCase()+' · '+labelOf(n))+'</button></div><p>'+esc(candidateReason(n))+'</p>'+(!output.has(n.id)&&n.sourceUrl?'<div class="result-links below">'+sourceLink(n,run)+'</div>':'')+'</div>').join('')+'</section>'+contract+extra+
    '<section class="dialog-section"><h3>Run cost</h3><p>'+money(run.cost?.usd)+'</p><p class="muted small">'+esc(run.cost?.detail)+'</p>'+usageRows((run.usage||[]).filter(call=>['root','interview'].includes(call.nodeId)))+'</section>');
}
$('showEvidence').onclick=evidenceRun;

$('history').onclick=()=>mutate(async()=>{
  showDialog('Project workspace','Run history','<div id="runHistory" class="results-list">Loading runs…</div>');
  const list=$('runHistory');
  let runs,galleries;
  try { ({runs,galleries=[]}=await api('/api/runs')); } catch(error) { list.textContent=''; throw error; }
  if(!dialog.open||$('runHistory')!==list)return;
  const liveRuns=runs.filter(run=>run.mode==='live');
  list.innerHTML=liveRuns.length?liveRuns.map(run=>{
    const date=new Date(run.createdAt);
    const when=Number.isFinite(date.getTime())?date.toLocaleString():'';
    return '<article class="evidence-item"><div class="detail-summary">'+statusChip(run.status)+'<span>'+esc(when)+'</span></div><button class="text-button below" data-open-run="'+esc(run.id)+'">'+esc(short(run.brief,150))+icon('arrowRight')+'</button><p>'+esc(modeName(run))+' · '+esc(workflowName(run.workflow))+' · '+esc(run.outputCount)+' selected</p></article>';
  }).join(''):'<p>No runs have been saved yet.</p>';
  if(galleries.length) {
    list.insertAdjacentHTML('afterbegin','<section class="evidence-item"><h3>Trial galleries</h3>'+galleries.map(g=>
      '<a class="text-button" href="'+esc(g.url)+'" target="_blank" rel="noopener noreferrer">'+esc(g.name)+' '+icon('external')+'</a>').join(' ')+'</section>');
  }
});

function numberField(name,label,min,max,value,step='1'){
  return '<label class="field">'+label+'<input required type="number" name="'+name+'" min="'+min+'" max="'+max+'" step="'+step+'" value="'+esc(value)+'"></label>';
}
function defaultsPayload(brief, workflow='genetic', trackEffort=false) {
  return {mode:'live',preset:'custom',brief,workflow,trackEffort,criteria:[]};
}
async function startProject(payload) {
  const problem=launchProblem();
  if(problem)throw new Error(problem);
  const result=await api('/api/runs',payload);
  state.archive=null;state.run=result.run;
  history.replaceState(null,'',runAddress(result.run.id));
  if(dialog.open)dialog.close();
  $('emptyBrief').value='';
  if(payload.parentRunId){followupDrafts.delete(payload.parentRunId);$('followupBrief').value='';}
  location.hash='workspace';renderRun();
  if(payload.trackEffort)await effort({action:'respond',workflow:payload.workflow,phase:'requirements'});
  announce('Search started.');
}
$('emptyForm').onsubmit=event=>{
  event.preventDefault();
  const brief=$('emptyBrief').value.trim();
  if(!brief){$('emptyBrief').focus();return;}
  runForm('genetic',false,{brief,begin:true});
};
function runForm(workflow='genetic',measured=false,options={}) {
  const d=state.defaults, frozen=measured&&state.comparison?.brief?state.comparison:null;
  let draft=null, busy=false;
  showDialog('Requirements interview','Describe your project',
    '<form id="runForm" class="form-stack"><section id="startInterview"><label class="field">What should we build?<textarea name="brief" rows="4" maxlength="6000">'+esc(options.brief||frozen?.brief||'')+'</textarea></label></section>'+
    '<section id="interviewLog" aria-live="polite"></section><label id="answerField" class="field" hidden><span id="questionText"></span><textarea name="answer" rows="3" maxlength="2000" placeholder="Your answer…"></textarea></label>'+
    '<section id="reviewSpec" hidden><label class="field">Acceptance criteria<textarea name="criteria" rows="5"></textarea></label><p id="assumptions"></p></section>'+
    '<details id="configDetails" hidden><summary>Search settings</summary><div class="form-stack">'+
    (workflow==='genetic'?'<div class="form-grid three">'+numberField('branches','Children per parent',1,4,d.branches)+numberField('cycleLevels','Levels per cycle',1,4,d.cycleLevels)+numberField('outputs','Requested outputs',1,4,d.outputs)+'</div><label class="field">Branch priorities<textarea name="directions" rows="3">'+esc(d.directions.join('\n'))+'</textarea></label>':'')+
    '<div class="form-grid three">'+numberField('maxCandidates','Candidate limit (0 = unlimited)',0,10000,d.maxCandidates)+numberField('timeoutSeconds','Time limit in seconds (0 = unlimited)',0,86400,d.timeoutSeconds)+numberField('maxUsd','Cost limit in dollars (0 = unlimited)',0,100,d.maxUsd,'0.01')+'</div></div></details>'+
    '<p id="codingCatalog" class="model-line" hidden></p><p id="interviewState" role="status"></p><div id="interviewTimer"></div><div class="form-actions"><button type="button" class="button secondary" id="draftSpec" hidden>Review brief now</button><button id="launch" class="button primary" type="submit">Start interview</button></div></form>');
  const form=$('runForm'), f=form.elements;
  // Closing an interview dismisses the draft for this tab. A reload while it is open restores it.
  dialog.addEventListener('close',()=>sessionStorage.removeItem('gvc-interview'),{once:true});
  function render() {
    const reviewing=Boolean(frozen || draft && !draft.question);
    const available=state.capabilities.codingModels;
    const catalog=$('codingCatalog');
    catalog.hidden=!reviewing || !Array.isArray(available) || !available.length;
    if(!catalog.hidden)catalog.textContent='Available coding models · '+available.filter(m=>typeof m==='string').join(', ');
    $('dialogTitle').textContent=reviewing?'Confirm the brief':draft?'Requirements interview':'Describe your project';
    $('startInterview').hidden=Boolean(draft||frozen);
    $('answerField').hidden=!draft?.question;
    $('draftSpec').hidden=!draft?.question;
    $('questionText').textContent=draft?.question||'';
    $('reviewSpec').hidden=!reviewing; $('configDetails').hidden=!reviewing;
    $('interviewLog').innerHTML=(draft||frozen?'<p><strong>Project brief</strong></p><p>'+esc(draft?.brief||frozen?.brief)+'</p>':'')+
      (draft?.conversation||[]).map(turn=>'<p><strong>'+esc(turn.question)+'</strong></p><p>'+esc(turn.answer)+'</p>').join('');
    $('assumptions').textContent=draft?.assumptions?.length?'Proposed assumptions · '+draft.assumptions.join(' '):'';
    $('launch').textContent=reviewing?'Confirm and build':draft?'Send answer':'Start interview';
    const otherTimer=measured && state.comparison?.active && state.comparison.active.workflow!==workflow;
    const reason=launchProblem() || (measured&&state.comparison?.arms?.[workflow]?.runId?'This arm already has a trial.':otherTimer?'Pause the other trial timer to continue.':'');
    $('interviewState').textContent=busy?'Waiting for a response…':reason;
    $('launch').disabled=busy||Boolean(reason); $('draftSpec').disabled=busy;
    if (measured) {
      const timing=state.comparison?.active?.workflow===workflow && state.comparison?.active?.phase==='requirements';
      $('interviewTimer').innerHTML='<button type="button" class="text-button" id="timerInterview">'+(timing?'Pause':'Start')+' interview timer</button>';
      $('timerInterview').disabled=Boolean(otherTimer || busy);
      $('timerInterview').onclick=()=>mutate(async()=>{await effort({workflow,phase:'requirements',action:timing?'pause':'start'});render();});
    }
  }
  async function submit(forceDraft=false) {
    if(busy)return;
    const brief=frozen?.brief||f.brief.value.trim();
    if(!brief) {f.brief.focus();return;}
    const answer=f.answer.value.trim();
    if(draft?.question && !answer && !forceDraft){f.answer.focus();return;}
    busy=true;render();$('dialogError').hidden=true;
    try {
      if (frozen || draft && !draft.question) {
        const criteria=f.criteria.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
        if (!criteria.length) throw new Error('Keep at least one acceptance criterion.');
        const payload={...defaultsPayload(brief,workflow,measured),criteria};
        if(f.directions) {
          payload.directions=f.directions.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
          if (!payload.directions.length) throw new Error('Enter at least one branch priority.');
        }
        if(draft) Object.assign(payload,{interviewId:draft.id,interviewVersion:draft.version});
        if(options.continueRunId)payload.continueRunId=options.continueRunId;
        if(frozen)payload.preset=frozen.preset||'custom';
        for(const key of ['branches','cycleLevels','outputs','maxCandidates','timeoutSeconds','maxUsd'])if(f[key])payload[key]=Number(f[key].value);
        await startProject(payload);
        sessionStorage.removeItem('gvc-interview');
        return;
      }
      const body=draft?{id:draft.id,version:draft.version,answer,draft:forceDraft}:{brief};
      const reply=await api('/api/interviews',body);
      draft=reply.interview;
      if(dialog.open && form.isConnected) sessionStorage.setItem('gvc-interview',JSON.stringify({id:draft.id,workflow,measured,continueRunId:options.continueRunId}));
      if(measured)await effort({workflow,phase:'requirements',action:'respond'});
      f.answer.value='';f.criteria.value=draft.criteria.join('\n');
    } catch(error) {report(error);}
    finally {busy=false;if(dialog.open && form.isConnected){render();if(draft?.question)f.answer.focus();}}
  }
  form.onsubmit=event=>{event.preventDefault();submit();};
  $('draftSpec').onclick=()=>submit(true);
  if(frozen){f.criteria.value=frozen.criteria.join('\n');f.criteria.readOnly=true;}
  render();
  if(options.restoreId) api('/api/interviews/'+encodeURIComponent(options.restoreId)).then(reply=>{
    draft=reply.interview;f.brief.value=draft.brief;f.criteria.value=draft.criteria.join('\n');render();
  }).catch(report);
  else if(options.begin) submit();
}
$('configure').onclick=()=>runForm();
$('continueSearch').onclick=()=>{const r=current();if(r)runForm('genetic',false,{brief:r.interview?.brief||r.brief,continueRunId:r.id});};
$('followupForm').onsubmit=event=>{
  event.preventDefault();
  const run=current(), revision=$('followupBrief').value.trim();
  if(!run||!revision){$('followupBrief').focus();return;}
  const parentNodeId=$('followupBase').value;
  mutate(async()=>{
    $('followupBuild').disabled=true;
    await startProject({parentRunId:run.id,...(parentNodeId?{parentNodeId}:{}),revision,trackEffort:false});
  });
};
for(const [field,button] of [[$('emptyBrief'),$('emptyBuild')],[$('followupBrief'),$('followupBuild')]]){
  field.title='Enter to send. Shift+Enter for a new line.';
  field.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(!button.disabled&&field.value.trim())field.form.requestSubmit(button);
  });
}
for(const button of document.querySelectorAll('[data-artifact-view]')){
  button.onclick=()=>{if(current()){viewChoice=button.dataset.artifactView;renderArtifactView(current());}};
}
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
    const start=elem.querySelector('[data-launch]'); start.hidden=!!a.runId;start.disabled=Boolean(launchProblem());
    start.title=launchProblem();
    elem.querySelector('[data-view]').hidden=!a.runId;
    form.elements.phase.disabled=!!a.verdict||ownActive;
    const canRecord=!!a.runId||phase==='requirements';
    const timer=elem.querySelector('[data-action="timer"]');timer.innerHTML=icon(ownActive?'pause':'clock')+(ownActive?'Pause timer':'Start timer');
    timer.disabled=!!(a.verdict||otherActive||!canRecord);
    elem.querySelector('[data-action="interaction"]').disabled=!!(a.verdict||otherActive||!canRecord);
    const reviewing=ownActive&&active.phase==='review';
    const stillRunning=state.run?.status==='running'&&state.run.id===a.runId;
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
  const target=event.target.closest('[data-node],[data-evidence],[data-spec],[data-close],[data-view],[data-open-run],[data-launch],[data-return]');
  if(!target)return;
  if(target.hasAttribute('data-node'))evidenceNode(target.dataset.node);
  else if(target.hasAttribute('data-spec'))specification();
  else if(target.hasAttribute('data-evidence'))evidenceRun();
  else if(target.hasAttribute('data-close'))dialog.close();
  else if(target.hasAttribute('data-return'))openWorkspace(null);
  else if(target.hasAttribute('data-launch'))runForm(target.dataset.launch,true);
  else if(target.hasAttribute('data-view')||target.hasAttribute('data-open-run'))mutate(async()=>{
    const id=target.dataset.openRun||state.comparison.arms[target.dataset.view].runId;
    await openWorkspace(id);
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

const savedInterview=sessionStorage.getItem('gvc-interview');
if(savedInterview && state.defaults && !dialog.open && state.run?.status!=='running') {
  try {
    const saved=JSON.parse(savedInterview);
    await runForm(saved.workflow,saved.measured,{...saved,restoreId:saved.id});
  } catch(error) {report(error);}
}
