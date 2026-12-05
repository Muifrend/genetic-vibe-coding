import { randomUUID, createHash } from 'node:crypto';
import { createSeed } from '../candidate/model.mjs';
import { evaluateCandidate, REQUIRED_CRITERIA } from './evaluate.mjs';
import { implementCandidate, judgeCandidate, planChoices, estimateCallBudget } from './providers.mjs';
import { checkLiveCandidate } from './browser-checks.mjs';

export const defaults = {
  brief: 'Build a local government service-request app. Residents report an issue and track its status. Municipal workers review requests and update their progress.',
  criteria: [...REQUIRED_CRITERIA],
  directions: ['Long-term maintainability', 'Long-term correctness', 'Ambitious implementation', 'Simplicity'],
  branches: 3, depth: 1, outputs: 3, maxCandidates: 12, timeoutSeconds: 240, maxUsd: 0,
};

function strings(value, name, maxItems, maxLength) {
  if (!Array.isArray(value) || !value.length || value.length > maxItems ||
      !value.every(v => typeof v === 'string' && v.trim() && v.trim().length <= maxLength)) {
    throw new Error('Invalid ' + name + '.');
  }
  const result = value.map(v => v.trim());
  if (new Set(result).size !== result.length) throw new Error('Duplicate ' + name + '.');
  return result;
}
function number(value, name, min, max, integer = true) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(name + ' must be between ' + min + ' and ' + max + '.');
  }
  return value;
}
export function newRun(input = {}) {
  const opts = { ...defaults, ...input };
  if (!['standard','genetic'].includes(opts.workflow) || !['rehearsal','live'].includes(opts.mode)) throw new Error('Choose a workflow and run mode.');
  if (typeof opts.brief !== 'string' || !opts.brief.trim() || opts.brief.trim().length > 6000) throw new Error('The brief must contain 1–6000 characters.');
  const criteria = strings(opts.criteria, 'criteria', 20, 400);
  for (const c of REQUIRED_CRITERIA) if (!criteria.includes(c)) throw new Error('Keep all three shared civic acceptance criteria.');
  const cfg = {
    branches: number(opts.branches, 'Branch count', 1, 4),
    depth: number(opts.depth, 'Expansion depth', 0, 2),
    outputs: number(opts.outputs, 'Output count', 1, 4),
    maxCandidates: number(opts.maxCandidates, 'Candidate limit', 1, 30),
    timeoutSeconds: number(opts.timeoutSeconds, 'Time limit', 5, 900),
    maxUsd: number(opts.maxUsd, 'Dollar limit', 0, 100, false),
    directions: strings(opts.directions, 'directions', 8, 160),
  };
  if (opts.workflow === 'standard') { cfg.branches = 1; cfg.outputs = 1; }
  return { id: randomUUID(), mode:opts.mode, workflow:opts.workflow, brief:opts.brief.trim(), criteria,
    config:cfg, status:'running', createdAt:new Date().toISOString(), nodes:[], previewIds:[], outputIds:[],
    usage:[], cost:{usd:0,knownUsd:0,detail:opts.mode === 'live' ? 'No calls recorded yet.' : 'Offline rehearsal. No provider calls.'},
    message:opts.mode === 'live' ? 'Exploring the specification.' : 'Evaluating bundled civic implementations.' };
}
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function select(nodes, limit) {
  const ranked = nodes.filter(n => n.eligible && n.previewUrl)
    .sort((a,b) => b.score-a.score || b.generation-a.generation || a.sequence-b.sequence);
  const selected = [];
  const seen = new Set();
  while (selected.length < limit) {
    const available = ranked.filter(n => !seen.has(n.signature));
    if (!available.length) break;
    const best = available[0].score;
    const tied = available.filter(n => n.score === best);
    const pick = tied.find(n => !selected.some(s => s.family === n.family)) || tied[0];
    seen.add(pick.signature);
    selected.push(pick);
  }
  return selected;
}
function refresh(run) { run.previewIds = select(run.nodes,3).map(n=>n.id); }
export async function executeRun(run, {
  store, previews, changed = () => {}, controller = new AbortController(),
  build = implementCandidate, judge = judgeCandidate, plan = planChoices, inspect = checkLiveCandidate, estimate = estimateCallBudget,
}) {
  const { config } = run;
  const signal = controller.signal;
  const deadline = setTimeout(() => controller.abort(new Error('Run time limit reached.')), config.timeoutSeconds * 1000);
  let reserved = 0;
  const emit = () => { refresh(run); changed(run); };
  function recordUsage(id, usage) {
    run.usage.push({ ...usage, nodeId:id });
    const knownUsd = run.usage.reduce((sum,u)=>sum+(u.usd ?? 0),0);
    const unknown = run.usage.filter(u=>u.usd == null).length;
    run.cost = {usd:unknown ? null : knownUsd, knownUsd, detail:unknown
      ? unknown + ' call(s) have unknown cost. Known portion $' + knownUsd.toFixed(5) + '.'
      : 'Estimated from provider token usage and configured rates for ' + run.usage.length + ' call(s).'};
    emit();
  }
  async function call(role, fn, args, node) {
    signal.throwIfAborted();
    let bound = 0;
    if (config.maxUsd) {
      bound = estimate(role,args);
      if (bound == null || run.cost.usd == null) throw new Error('Cannot enforce the dollar limit with unknown provider pricing or usage.');
      if (reserved + run.cost.knownUsd + bound > config.maxUsd) throw new Error('The next model call would exceed the configured dollar limit.');
      reserved += bound;
    }
    try {
      return await fn({...args,signal,onUsage:usage=>{
        // Replace this reservation with its actual cost before publishing progress.
        reserved -= bound;
        bound = 0;
        recordUsage(node.id,usage);
      }});
    } finally { reserved -= bound; }
  }
  function add(parent, slot, decision, alternative) {
    const sequence = run.nodes.length;
    const generation = parent ? parent.generation+1 : 0;
    const choice = run.workflow === 'standard' ? 'Direct implementation' : config.directions[(slot+(parent?.sequence??0)) % config.directions.length];
    const node = {id:'b'+(sequence+1), parentId:parent?.id ?? null, sequence, slot, generation, direction:alternative?.direction ?? choice, decision:decision || null, plannedApproach:alternative?.approach ?? null, label:'Candidate '+(sequence+1),
      status:'queued', score:null, eligible:false, checks:[], reason:'Waiting for implementation.', previewUrl:null, sourceUrl:null};
    run.nodes.push(node);
    return node;
  }
  async function explore(node) {
    try {
      signal.throwIfAborted();
      node.status='building'; emit();
      const parent = run.nodes.find(n=>n.id === node.parentId);
      const prior = parent && store.loadArtifact(run.id,parent.id);
      const args = {brief:run.brief,criteria:run.criteria,direction:[node.direction,node.decision,node.plannedApproach].filter(Boolean).join(' — '),workflow:run.workflow,
        index:node.sequence,generation:node.generation,parentDesign:prior?.type === 'source' ? prior : null,
        feedback:parent ? [parent.reason,...parent.checks.map(c=>c.name+' '+c.status+' '+c.detail)].join('\n').slice(0,8000) : ''};
      let artifact;
      if (run.mode === 'live') {
        const source = await call('implementation',build,args,node);
        artifact = {...source,type:'source'};
        node.label=artifact.name;
        node.family=parent?.family || node.direction;
        node.approach=artifact.approach;
        node.signature=hash([source.html,source.css,source.js].join('\n').trim());
      } else {
        const design = createSeed(node.sequence % 3,node.generation + (parent ? node.slot : 0));
        artifact = {type:'rehearsal',design};
        node.label=design.name; node.family=design.layout; node.signature=hash(JSON.stringify(design));
      }
      signal.throwIfAborted();
      store.saveArtifact(run.id,node.id,artifact);
      node.sourceUrl='/api/runs/'+run.id+'/nodes/'+node.id+'/source.tar';
      node.status='checking'; emit();
      node.previewUrl=await previews.ensure(run.id,node.id,artifact);
      signal.throwIfAborted();
      if (run.mode === 'live') {
        const evidence = await inspect({previewUrl:node.previewUrl,criteria:run.criteria,signal});
        node.browserEvidence=evidence.evidence;
        node.checks=evidence.checks; emit();
        const assessment = await call('judge',judge,{...args,design:artifact,checks:evidence.checks,browserEvidence:evidence.evidence},node);
        node.judgment=assessment;
        node.checks=run.criteria.map(name=>{
          const observed=evidence.checks.find(c=>c.name===name);
          const reviewed=assessment.criteria.find(c=>c.name===name);
          if (observed?.status==='fail' || (REQUIRED_CRITERIA.includes(name) && observed?.status!=='pass')) {
            return observed || {name,status:'unverified',detail:'Required browser evidence is missing.'};
          }
          if (!reviewed) return {name,status:'unverified',detail:'Judge returned no assessment.'};
          return {...reviewed, detail:[observed?.detail,reviewed.detail].filter(Boolean).join(' ')};
        });
        node.eligible=assessment.stop && node.checks.every(c=>c.status==='pass');
        const unmet=node.checks.find(c=>c.status!=='pass');
        node.reason=unmet ? unmet.name+' '+unmet.detail : assessment.reason;
        node.score=node.eligible ? assessment.quality : null;
      } else {
        node.checks=evaluateCandidate(artifact.design,run.criteria);
        node.eligible=node.checks.every(c=>c.status==='pass');
        node.score=node.eligible ? 100 : null;
        node.reason=node.eligible ? 'Shared data-model checks passed. Bundled rehearsal, without an API judge.' : 'At least one requirement lacks passing local evidence.';
      }
      node.status=node.eligible ? 'passed' : node.checks.some(c=>c.status==='fail') ? 'failed' : 'unverified';
    } catch (error) {
      node.status=signal.aborted ? 'stopped' : 'failed'; node.eligible=false; node.score=null;
      node.reason=String(signal.aborted ? signal.reason?.message || 'Run stopped.' : error.message).slice(0,800);
    } finally { emit(); }
  }
  try {
    let parents=[null];
    for (let generation=0; generation<=config.depth && parents.length; generation++) {
      signal.throwIfAborted();
      const wave=[];
      // Allocate slots breadth-first so a tight budget still samples different parents.
      let remaining=config.maxCandidates-run.nodes.length;
      if (!remaining) break;
      const slots=parents.map(()=>0);
      for (let slot=0; slot<config.branches && remaining>0; slot++) {
        for (let i=0; i<parents.length && remaining>0; i++,remaining--) slots[i]++;
      }
      const plans=await Promise.all(parents.map(async (parent,i)=>{
        if (!slots[i] || run.mode!=='live' || run.workflow!=='genetic') return null;
        const args={brief:run.brief,criteria:run.criteria,directions:config.directions,
          generation,count:slots[i],parentDesign:parent ? store.loadArtifact(run.id,parent.id) : null,
          feedback:parent ? parent.reason : ''};
        try {
          return await call('orchestration',plan,args,parent || {id:'root'});
        } catch(error) { return {error:error.message}; }
      }));
      signal.throwIfAborted();
      for (let slot=0; slot<config.branches; slot++) {
        for (let i=0; i<parents.length; i++) {
          if (slot>=slots[i]) continue;
          const planResult=plans[i];
          const node=add(parents[i],slot,planResult?.decision,planResult?.choices?.[slot]);
          if (planResult?.error) {
            node.status='failed';
            node.reason='Choice planning failed. '+planResult.error;
          } else wave.push(node);
        }
      }
      if (!wave.length) break;
      emit();
      await Promise.all(wave.map(explore));
      signal.throwIfAborted();
      const ready=select(run.nodes,config.outputs);
      if (run.mode==='live' && ready.length>=config.outputs) break;
      // A repair child starts from the previous source. Only passed nodes can be final outputs.
      const ranked=wave.filter(n=>n.sourceUrl && n.status!=='stopped').sort((a,b)=>
        (b.score ?? -1)-(a.score ?? -1) || b.checks.filter(c=>c.status==='pass').length-a.checks.filter(c=>c.status==='pass').length);
      parents=ranked.slice(0,Math.min(3,config.branches));
      if (generation<config.depth && run.nodes.length<config.maxCandidates) {
        for (const p of parents) if (p.eligible) p.status='advanced';
      }
    }
    run.status='complete';
  } catch(error) {
    run.status=signal.aborted ? 'stopped' : 'failed';
    run.message=String(error.message).slice(0,800);
  } finally {
    clearTimeout(deadline);
    const final=select(run.nodes,config.outputs);
    run.outputIds=final.map(n=>n.id);
    for (const n of final) n.status='selected';
    const result=final.length+' of '+config.outputs+' requested outputs qualified.';
    const lastProblem=run.nodes.find(n=>!n.eligible)?.reason;
    if (run.status==='complete') {
      const limit=run.nodes.length>=config.maxCandidates ? 'Candidate limit reached.' : 'Exploration ended within the configured depth.';
      run.message=result+(final.length<config.outputs ? ' '+limit+' '+(lastProblem||'Too few distinct eligible implementations.') : '');
    }
    else run.message+=' '+result;
    run.finishedAt=new Date().toISOString();
    emit();
  }
  return run;
}
