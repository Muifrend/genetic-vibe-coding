import { runPipelinedCycle } from './cycle-queue.mjs';
import { randomUUID,randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { applyReviewFailures,restorePairFindings } from './independent-review.mjs';
import { candidateExplorer } from './candidate-engine.mjs';
import { genomeFor, defaultDirections } from './genomes.mjs';
import { editableParent } from './web-design.mjs';
import { implementCandidate, judgeCandidate, planChoices, planVerification, publicVerificationContract, codingRoster, estimateCallBudget, RetryableProviderError } from './providers.mjs';
import { validateVerificationPlan, verifyProject } from './verify-project.mjs';
import { selectCandidates } from './diversity.mjs';
import { restoreSelectionComparisons } from './selection-comparison.mjs';

export const defaults = {
  directions: defaultDirections,
  branches: 2, cycleLevels: 3, outputs: 3, maxCandidates: 0, timeoutSeconds: 0, maxUsd: 0,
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
  if (opts.mode !== 'live') throw new Error('Start a provider-backed run to build a project.');
  if (!['standard','genetic'].includes(opts.workflow)) throw new Error('Choose a workflow.');
  if (typeof opts.brief !== 'string' || !opts.brief.trim() || opts.brief.trim().length > 6000) throw new Error('The brief must contain 1–6000 characters.');
  const trackEffort = input.trackEffort === undefined ? true : input.trackEffort;
  if (typeof trackEffort !== 'boolean') throw new Error('Invalid effort comparison setting.');
  // Older paired trials can carry a project identifier. All builds use the supplied brief.
  const preset = input.preset ?? 'custom';
  if (typeof preset !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(preset) || (!trackEffort && preset !== 'custom')) throw new Error('Invalid project type.');
  const deriveCriteria = !trackEffort
    && (opts.criteria === undefined || (Array.isArray(opts.criteria) && opts.criteria.length === 0));
  const criteria = deriveCriteria ? [] : strings(opts.criteria, 'criteria', 20, 400);
  const fixedDepth = input.depth != null && input.cycleLevels == null;
  const cfg = {
    branches: number(opts.branches, 'Branch count', 1, 4),
    ...(fixedDepth ? {depth:number(opts.depth,'Expansion depth',0,3)} : {cycleLevels:number(opts.cycleLevels,'Levels per cycle',1,4)}),
    outputs: number(opts.outputs, 'Output count', 1, 4),
    maxCandidates: number(opts.maxCandidates, 'Candidate limit', 0, 10000),
    timeoutSeconds: number(opts.timeoutSeconds, 'Time limit', 0, 86400),
    maxUsd: number(opts.maxUsd, 'Dollar limit', 0, 100, false),
    directions: strings(opts.directions, 'directions', 8, 160),
  };
  if (opts.workflow === 'standard') { cfg.branches = 1; cfg.outputs = 1; }
  return { id: randomUUID(), preset, mode:opts.mode, trackEffort, workflow:opts.workflow, brief:opts.brief.trim(), criteria,
    qualityPolicy:2, config:cfg, status:'running', createdAt:new Date().toISOString(), nodes:[], previewIds:[], outputIds:[],
    usage:[], cost:{usd:0,knownUsd:0,detail:'No calls recorded yet.'},
    message:'Exploring the specification.' };
}
export function bestParents(nodes,count=3) {
  const passCount=n=>n.judgment || n.eligible ? n.checks.filter(c=>c.status==='pass').length : 0;
  const quality=n=>n.score ?? ((n.judgment?.quality??0)+(n.visualReview?.score??n.judgment?.quality??0))/2;
  const remaining=nodes.filter(n=>n.sourceUrl && n.status!=='stopped');
  const selected=[], families=new Set();
  while (remaining.length && selected.length<count) {
    remaining.sort((a,b)=>Number(b.eligible)-Number(a.eligible) ||
      passCount(b)-passCount(a) || Number(Boolean(b.judgment))-Number(Boolean(a.judgment)) ||
      quality(b)-quality(a) ||
      Number(families.has(a.family))-Number(families.has(b.family)) || b.generation-a.generation);
    const node=remaining.shift();
    selected.push(node); families.add(node.family);
  }
  return selected;
}
function refresh(run) { run.previewIds = selectCandidates(run.nodes.filter(n=>n.previewUrl),3).map(n=>n.id); }
export async function executeRun(run, {
  store, previews, initialSource = null, seedSources = [], changed = () => {}, controller = new AbortController(),
  build = implementCandidate, judge = judgeCandidate, plan = planChoices, inspect = verifyProject, verification = planVerification, estimate = estimateCallBudget, modelRoster = build===implementCandidate ? codingRoster : null,
}) {
  const { config } = run;
  const signal = controller.signal;
  const elapsed=Math.max(0,Date.now()-Date.parse(run.createdAt));
  const deadline = config.timeoutSeconds ? setTimeout(() => controller.abort(new Error('Configured time limit reached.')), Math.max(1,config.timeoutSeconds * 1000-elapsed)) : null;
  const cyclic = Boolean(config.cycleLevels);
  let stopReason='', providerBlock='';
  const block = message => {providerBlock=message; return new Error(message);};
  let reserved = 0;
  let verificationPlan, verificationContract;
  let isBrowserProject=false;
  const emit = () => { applyReviewFailures(run,store); refresh(run); changed(run); };
  function recordUsage(id, usage) {
    run.usage.push({ ...usage, nodeId:id });
    const knownUsd = run.usage.reduce((sum,u)=>sum+(u.usd ?? 0),0);
    const unknown = run.usage.filter(u=>u.usd == null).length;
    run.cost = {usd:unknown ? null : knownUsd, knownUsd, detail:unknown
      ? unknown + ' call(s) have unknown cost. Known portion $' + knownUsd.toFixed(5) + '.'
      : 'Estimated from provider token usage and configured rates for ' + run.usage.length + ' call(s).'};
    emit();
  }
  async function attempt(role, fn, args, node) {
    signal.throwIfAborted();
    if (providerBlock) throw new Error(providerBlock);
    let bound = 0;
    if (config.maxUsd) {
      bound = estimate(role,args);
      if (bound == null || run.cost.usd == null) throw block('Cannot enforce the dollar limit with unknown provider pricing or usage.');
      if (reserved + run.cost.knownUsd + bound > config.maxUsd) throw block('The next model call would exceed the configured dollar limit.');
      reserved += bound;
    }
    try {
      return await fn({...args,signal,onUsage:usage=>{
        // Replace this reservation with its actual cost before publishing progress.
        reserved -= bound;
        bound = 0;
        recordUsage(node.id,args.assessmentKey?{...usage,receipt:{...usage.receipt,assessmentKey:args.assessmentKey}}:usage);
      }});
    } finally { reserved -= bound; }
  }
  async function call(role, fn, args, node) {
    if (['implementation','orchestration'].includes(role) && run.codingModels?.length) {
      const assigned=role==='implementation' ? node.codingModel : run.codingModels[(node.sequence ?? 0)%run.codingModels.length];
      args={...args,codingModel:assigned || run.codingModels[0]};
    }
    let nextArgs=args;
    // Treat a bad structured response and a temporary provider outage differently.
    // The former gets a corrected turn. The latter can recover after a cooldown.
    for(let retries=0;;retries++) {
      try { return await attempt(role,fn,nextArgs,node); }
      catch(error) {
        signal.throwIfAborted();
        if(role==='implementation' && build===implementCandidate && !args.buildStep && /completion token limit|oversized response/.test(error.message)) throw error;
        const retryable=error instanceof RetryableProviderError;
        const transient=retryable && !error.correction;
        if (!retryable || retries >= (transient ? 4 : 2) || (config.maxUsd && run.cost.usd==null)) {
          if (/provider returned HTTP (401|403|404|429)|Could not reach the model provider/i.test(error.message) || transient && retries>=4) providerBlock=error.message;
          throw error;
        }
        const waitMs=transient ? Math.max(error.delayMs || 1000,1000*2**retries) : error.delayMs || 0;
        (run.events??=[]).push({message:node.id+' · '+role+' retry '+(retries+1)+'. '+error.message.slice(0,600)});
        emit();
        if(waitMs) await delay(waitMs,undefined,{signal});
        if(error.correction) nextArgs={...args,correction:error.correction};
      }
    }
  }
  function modelForNode(node) {
    const pool=run.codingModels || [];
    if (!pool.length) return undefined;
    const siblings=run.nodes.filter(peer=>peer!==node && peer.parentId===node.parentId && peer.searchGeneration===node.searchGeneration);
    const rotated=pool.map((_,i)=>pool[(i+node.sequence)%pool.length]);
    const uses=model=>siblings.filter(peer=>peer.codingModel===model).length;
    return rotated.sort((a,b)=>uses(a)-uses(b))[0];
  }
  function add(parent, slot, decision, alternative) {
    const sequence = run.nodes.length;
    const generation = parent ? parent.generation+1 : 0;
    const genome=genomeFor({parent:parent || seedSources[slot]?.node,slot,generation,directions:config.directions,sequence});
    const node = {id:'b'+(sequence+1), parentId:parent?.id ?? null, sequence, slot, generation, genome,direction:genome.priority, decision:decision || null, plannedApproach:alternative?.approach ?? null, label:'Candidate '+(sequence+1),
      status:'queued', score:null, eligible:false, checks:[], reason:'Waiting for implementation.', previewUrl:null, sourceUrl:null};
    if(parent?.sourceUrl)node.parentArtifactKey=parent.artifactKey || parent.id;
    run.nodes.push(node);
    if (parent?.eligible) parent.status='advanced';
    return node;
  }
  async function planFamily(parent,count,generation,parents) {
    if (!count || run.workflow!=='genetic') return null;
    restorePairFindings(run,store);
    const peers=[...new Set([...selectCandidates(run.nodes,3),...parents])].filter(p=>p && p!==parent).slice(0,8);
    const args={general:true,isBrowserProject,verificationContract,brief:run.brief,criteria:run.criteria,directions:config.directions,
      generation,count,parentDesign:editableParent(parent ? store.loadArtifact(run.id,parent.artifactKey || parent.id) : initialSource),
      genomes:Array.from({length:count},(_,slot)=>genomeFor({parent,slot,generation:parent ? parent.generation+1 : 0,directions:config.directions})),
      feedback:[...(parent?[parent.reason,...parent.checks.filter(c=>c.status!=='pass').map(c=>c.name+' '+c.detail)]:[]),
        ...(run.heldOutFeedback||[]).slice(-3)].join('\n').slice(-6500),
      otherFamilies:peers.map(p=>({priority:p.direction,workflow:p.genome?.workflow,approach:(p.approach || p.plannedApproach || '').slice(0,500)}))};
    try {
      return await call('orchestration',plan,args,parent || {id:'root'});
    } catch(error) { return {error:error.message}; }
  }
  function plannedNode(parent,slot,planResult,generation,familyIndex=0) {
    const node=add(parent,slot,planResult?.decision,planResult?.choices?.[slot]);
    node.searchGeneration=generation;
    node.codingModel=modelForNode(node);
    if (planResult?.error && cyclic && !providerBlock) {
      node.decision='Explore the confirmed brief using the assigned priority.';
      node.plannedApproach=config.directions[(slot+familyIndex)%config.directions.length];
      (run.events??=[]).push({message:'Choice planner unavailable for '+node.id+'. Using the configured branch priority. '+planResult.error});
    } else if (planResult?.error) {
      node.status='failed';
      node.reason='Choice planning failed. '+planResult.error;
    }
    return node;
  }
  const explore=candidateExplorer({run,store,previews,initialSource,seedSources,call,emit,signal,build,judge,inspect,
    context:()=>({isBrowserProject,verificationPlan,verificationContract})});
  try {
    if(run.status==='running' && !run.outputIds.length)
      for(const node of run.nodes.filter(n=>n.status==='selected'))node.status=node.eligible?'passed':'failed';
    if (!run.codingModels?.length && modelRoster) {
      const roster=await modelRoster({signal});
      const start=randomInt(roster.models.length);
      run.codingModels=[...roster.models.slice(start),...roster.models.slice(0,start)];
      run.codingProvider=roster.provider;run.modelRouting=run.codingModels.length>1?'rotating':'pinned';
      for (const node of run.nodes) {
        const prior=run.usage.find(u=>u.role==='implementation' && u.nodeId===node.id && u.receipt?.httpStatus===200);
        node.codingModel??=prior?.model || modelForNode(node);
      }
      emit();
    }
    run.message='Preparing independent acceptance checks from the confirmed specification.';
    emit();
    let planned=run.verificationPlan || await call('verification',verification,{general:true,brief:run.brief,criteria:run.criteria}, {id:'root'});
    verificationPlan=validateVerificationPlan(planned,run.criteria.length ? run.criteria : undefined);
    run.criteria=verificationPlan.criteria.map(item=>item.name);
    if (cyclic && verificationPlan.criteria.some(c=>!c.steps.length)) {
      const missing=verificationPlan.criteria.filter(c=>!c.steps.length).map(c=>c.name);
      run.message='Repairing the verification plan before generating candidates.';emit();
      planned=await call('verification',verification,{brief:run.brief,criteria:run.criteria,feedback:'No test was provided for '+missing.join(' / ')+'. Use real browser walkthroughs for subjective UI judgments, or a supported independent check. Keep all criteria.'},{id:'root'});
      verificationPlan=validateVerificationPlan(planned,run.criteria);
      const uncovered=verificationPlan.criteria.filter(c=>!c.steps.length);
      if (uncovered.length) throw block('The available verifier cannot observe: '+uncovered.map(c=>c.name).join(' / '));
    }
    isBrowserProject=verificationPlan.criteria.some(c=>c.steps.some(s=>s.kind==='walkthrough'||s.kind==='browser'));
    if (isBrowserProject && !run.qualityPolicy) {
      for (const node of run.nodes.filter(n=>n.sourceUrl && n.runtime?.kind==='web' && !Object.hasOwn(n,'visualReview'))) {
        node.eligible=false;node.visualReview=null;node.score=null;
        node.reason='This earlier draft predates rendered quality review. Its source can seed a reviewed descendant.';
      }
      run.qualityPolicy=2;
    }
    verificationContract=publicVerificationContract(verificationPlan);
    run.verificationContract=verificationContract;
    run.verificationPlan=verificationPlan;
    run.message='Implementing the confirmed specification.';
    emit();
    let parents=[null];
    let cycleStart=0, emptyWaves=0;
    run.cycles??=[];
    let startGeneration=0;
    const lastCycle=run.cycles.at(-1);
    if (run.nodes.length && cyclic) {
      // Older saved waves only recorded ancestry depth. Survivors can come from different
      // depths, but each wave is allocated together, in ascending child-slot order.
      let waveNumber=0, previousSlot=-1;
      const sameWave=new Set();
      for (const n of run.nodes) {
        const number=n.searchGeneration ?? (previousSlot>n.slot || sameWave.has(n.parentId) ? waveNumber+1 : waveNumber);
        if (number!==waveNumber) sameWave.clear();
        n.searchGeneration=waveNumber=number;previousSlot=n.slot;sameWave.add(n.id);
      }
      const last=Math.max(...run.nodes.map(n=>n.searchGeneration??n.generation));
      if (lastCycle && lastCycle.throughGeneration>=last) {
        startGeneration=last+1;
        parents=lastCycle.survivors.map(id=>run.nodes.find(n=>n.id===id)).filter(Boolean);
        if (selectCandidates(run.nodes,config.outputs).length>=config.outputs) parents=[];
      } else startGeneration=last;
      if (lastCycle) {
        cycleStart=run.nodes.findIndex(n=>(n.searchGeneration??n.generation)>lastCycle.throughGeneration);
        if (cycleStart<0) cycleStart=run.nodes.length;
      }
    }
    restorePairFindings(run,store);
    await explore.recheckPending?.();
    restoreSelectionComparisons(run,store);
    // Search one bounded cycle at a time. Within it, siblings can complete
    // independently. Explicit candidate caps retain breadth-first allocation.
    if(cyclic && run.workflow==='genetic' && !config.maxCandidates) {
      let first=(lastCycle?.throughGeneration ?? -1)+1;
      let seeds=lastCycle?.survivors.length ? lastCycle.survivors.map(id=>run.nodes.find(n=>n.id===id)).filter(Boolean) : [null];
      for(const prior of [...run.cycles].reverse()) {
        if(prior.survivors.length)break;
        emptyWaves++;
      }
      while (seeds.length) {
        const alreadyStarted=run.nodes.some(n=>(n.searchGeneration??n.generation)>=first);
        if (lastCycle && !alreadyStarted && first===lastCycle.throughGeneration+1 && selectCandidates(run.nodes,config.outputs).length>=config.outputs) break;
        if(emptyWaves>=2)throw block('Two successive cycles returned no usable source.');
        const last=first+config.cycleLevels-1;
        const cycle=await runPipelinedCycle({run,first,last,seeds,explore,planFamily,plannedNode,emit,signal,
          blocked:()=>providerBlock,concurrency:Math.max(1,Math.min(12,Number(process.env.GVC_CONCURRENCY)||4))});
        await explore.recheckPending?.();
        restorePairFindings(run,store);
        const sources=cycle.filter(n=>n.sourceUrl);
        if (!sources.length && ++emptyWaves>=2) throw block('Two successive cycles returned no usable source. '+(cycle.at(-1)?.reason||''));
        if (sources.length) emptyWaves=0;
        if (sources.length && sources.every(n=>n.checks.some(c=>/Chromium unavailable|Docker or the required local image is unavailable|Browser probe unavailable or interrupted/.test(c.detail))))
          throw block('The browser or local verification runtime is unavailable.');
        const outputs=await explore.finishSelection(last);
        const survivors=bestParents([...new Set([...sources,...seeds.filter(Boolean)])],3);
        run.cycles.push({number:run.cycles.length+1,throughGeneration:last,survivors:survivors.map(n=>n.id),qualified:outputs.map(n=>n.id)});
        emit();
        if (outputs.length>=config.outputs) break;
        seeds=survivors.length ? survivors : [null];
        first=last+1;
      }
      parents=[];
    }
    for (let generation=startGeneration; (cyclic || generation<=config.depth) && parents.length; generation++) {
      signal.throwIfAborted();
      run.searchGeneration=generation;
      const wave=[];
      // Allocate slots breadth-first so a tight budget still samples different parents.
      if (providerBlock) throw new Error(providerBlock);
      const existingWave=run.nodes.filter(n=>(n.searchGeneration??n.generation)===generation);
      if (existingWave.length) {
        wave.push(...existingWave);
        run.message=cyclic ? 'Resumed cycle '+(1+Math.floor(generation/config.cycleLevels))+' · generation '+(1+generation%config.cycleLevels)+' of '+config.cycleLevels+'.'
          : 'Resumed generation '+(generation+1)+'.';
      } else {
        let remaining=config.maxCandidates ? config.maxCandidates-run.nodes.length : Infinity;
        if (remaining<=0) {stopReason='Configured candidate limit reached.';break;}
        const width=cyclic && !parents[0] && run.workflow==='genetic' ? 3 : config.branches;
        const slots=parents.map(()=>0);
        for (let slot=0; slot<width && remaining>0; slot++) {
          for (let i=0; i<parents.length && remaining>0; i++,remaining--) slots[i]++;
        }
        const roundSize=slots.reduce((sum, count)=>sum+count, 0);
        run.message=(cyclic?'Cycle '+(1+Math.floor(generation/config.cycleLevels))+' · level '+(1+generation%config.cycleLevels)+' of '+config.cycleLevels:'Generation '+(generation+1)+' of '+(config.depth+1))+' · exploring '+roundSize+' candidate'+(roundSize===1?'':'s')+'.';
        emit();
        const plans=await Promise.all(parents.map((parent,i)=>planFamily(parent,slots[i],generation,parents)));
        signal.throwIfAborted();
        for (let slot=0; slot<width; slot++) {
          for (let i=0; i<parents.length; i++) {
            if (slot>=slots[i]) continue;
            const planResult=plans[i];
            const node=plannedNode(parents[i],slot,planResult,generation,i);
            if(node.status!=='failed')wave.push(node);
          }
        }
      }
      if (providerBlock) throw new Error(providerBlock);
      if (!wave.length) {stopReason='No implementation could start.';break;}
      emit();
      // Bound active provider/browser work even when several binary generations are explored.
      const unfinished=wave.filter(n=>['queued','building','checking'].includes(n.status));
      let cursor=0;
      await Promise.all(Array.from({length:Math.min(Math.max(1,Math.min(12,Number(process.env.GVC_CONCURRENCY)||4)),unfinished.length)},async()=>{
        while(cursor<unfinished.length && !signal.aborted && !providerBlock) await explore(unfinished[cursor++]);
      }));
      if (providerBlock) throw new Error(providerBlock);
      signal.throwIfAborted();
      if (run.workflow==='standard' && wave.some(node=>node.eligible)) break;
      const viable=wave.filter(n=>n.sourceUrl && n.status!=='stopped');
      if (!cyclic) {parents=bestParents(viable,viable.length);continue;}
      if (viable.length && viable.every(n=>n.checks.some(c=>/Chromium unavailable|Docker or the required local image is unavailable|Browser probe unavailable or interrupted/.test(c.detail)))) {
        throw block(viable[0].checks.find(c=>/Chromium unavailable|Docker or the required local image is unavailable|Browser probe unavailable or interrupted/.test(c.detail)).detail);
      }
      if (viable.length) {parents=viable;emptyWaves=0;}
      else if (++emptyWaves>=2) throw block('Two successive generation attempts returned no usable source. '+(wave.at(-1)?.reason||''));
      if ((generation+1)%config.cycleLevels===0) {
        const outputs=await explore.finishSelection(generation);
        const pool=[...new Set([...run.nodes.slice(cycleStart),...(run.cycles.at(-1)?.survivors || []).map(id=>run.nodes.find(n=>n.id===id)).filter(Boolean)])];
        const survivors=bestParents(pool,run.workflow==='standard'?1:3);
        run.cycles.push({number:run.cycles.length+1,throughGeneration:generation,survivors:survivors.map(n=>n.id),qualified:outputs.map(n=>n.id)});
        cycleStart=run.nodes.length;emit();
        if (outputs.length>=config.outputs) break;
        if (survivors.length) parents=survivors;
      }
    }
    run.status='complete';
  } catch(error) {
    run.status=signal.aborted ? 'stopped' : cyclic?'blocked':'failed';
    run.message=String(signal.aborted ? signal.reason?.message || 'Run stopped.' : error.message).slice(0,800);
  } finally {
    clearTimeout(deadline);
    const final=selectCandidates(run.nodes,config.outputs);
    run.outputIds=final.map(n=>n.id);
    for (const n of final) n.status='selected';
    const result=final.length+' of '+config.outputs+' requested outputs qualified.';
    const failure=run.nodes.find(n=>!n.eligible && n.status!=='stopped')?.reason;
    const messages=[];
    if (run.status==='complete') {
      if (stopReason) messages.push(stopReason);
      if (cyclic && final.length<config.outputs) run.status='stopped';
      else if (!final.length) run.status='failed';
    } else messages.push(run.message);
    messages.push(result);
    let reducedTree=false;
    if (cyclic) {
      messages.push(run.nodes.filter(n=>n.sourceUrl).length+' candidates produced source across '+(run.cycles?.length||0)+' completed cycles.');
      for (const n of run.nodes) if (['queued','building','checking'].includes(n.status)) {n.status='stopped';n.reason=providerBlock || stopReason || run.message;}
    } else if (run.workflow==='genetic') {
      const planned=Array.from({length:config.depth+1},(_,i)=>config.branches**(i+1)).reduce((sum,count)=>sum+count,0);
      const built=run.nodes.filter(node=>node.sourceUrl).length;
      reducedTree=built<planned;
      messages.push(built+' of '+planned+' planned candidates produced source.');
      if (run.nodes.length<planned && run.nodes.length===config.maxCandidates) messages.push('Candidate limit reached.');
    }
    if (final.length<config.outputs) {
      const eligible=run.nodes.filter(n=>n.eligible && n.sourceUrl).length;
      if (eligible>final.length) messages.push(eligible+' candidates passed the checks. Only '+final.length+' satisfied the selection criteria for distinct implementations.');
    }
    if (failure && !cyclic && (reducedTree || final.length<config.outputs)) messages.push(failure);
    run.message=messages.join(' ');
    run.finishedAt=new Date().toISOString();
    emit();
  }
  return run;
}
