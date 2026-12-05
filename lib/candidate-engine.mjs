import { buildByFile } from './file-build.mjs';
import { pendingWalkthroughCriteria, supplementWalkthrough } from './followup-evidence.mjs';
import { createHash } from 'node:crypto';
import { selectCandidates, sourceProfile } from './diversity.mjs';
import { finishSelectionComparisons } from './selection-comparison.mjs';
import { normalizeProject } from './project.mjs';
import { compareInterfaces, implementCandidate, navigatePreview, reviewInterface } from './providers.mjs';
import { designDirection, editableParent, packageStyles } from './web-design.mjs';
import { observeWorkspaceModels } from './workspace-model-evidence.mjs';

const maxAttempts = 3;

function sourceSignature(artifact) {
  const files = [...artifact.files].sort((a,b) => a.path.localeCompare(b.path));
  return createHash('sha256').update(JSON.stringify([artifact.runtime,files])).digest('hex');
}

function evaluatedChecks(criteria, observed, assessment) {
  return criteria.map(name => {
    const check = observed.find(item => item.name === name);
    if (check?.status !== 'pass') return check || {name,status:'unverified',detail:'Independent evidence is missing.'};
    const reviewed = assessment.criteria.find(item => item.name === name);
    return reviewed ? {...reviewed,detail:[check.detail,reviewed.detail].filter(Boolean).join(' ')} :
      {name,status:'unverified',detail:'The independent judge did not assess this criterion.'};
  });
}

function qaFeedback(review) {
  if (!review) return '';
  const notes = [];
  if (review.reason) notes.push(review.reason);
  const runtime = review.runtimeDiagnostics || [];
  for (const finding of runtime) notes.push('Chromium during '+finding.phase+': '+finding.message);
  if (runtime.some(finding => /localStorage|indexedDB|sessionStorage/i.test(finding.message))) {
    notes.push('Use window.projectStore.get() and .set(state) for required preview persistence. Initialize after the bridge is ready. Keep the in-memory UI functional if storage is unavailable.');
  }
  if (runtime.some(finding => /ignored call to.*(?:prompt|confirm|alert)|allow-modals/i.test(finding.message))) {
    notes.push('Replace blocked native dialogs with labeled inputs and an in-page action or confirmation. Make submitting or canceling visibly change the working surface.');
  }
  for (const check of review.checks || []) {
    if (check.status !== 'pass') notes.push(check.name + ' — ' + check.status + '. ' + check.detail);
  }
  if (review.visualReview) {
    const visual = review.visualReview;
    notes.push('Rendered first use: ' + visual.firstUse, 'Observed working state: ' + visual.workingState, ...visual.changes);
  }
  for (const comparison of review.visualComparisons || []) {
    if (!comparison.distinct) notes.push('Differentiate the actual opening workspace and steps to finish the task from ' +
      comparison.referenceId + '. ' + comparison.openingDifference + ' ' + comparison.workflowDifference);
  }
  return [...new Set(notes)].join('\n').slice(0,7000);
}

function missingVisual() {
  return {ready:false,score:0,reason:'The browser did not return a usable screenshot record.',
    firstUse:'No opening image available.',workingState:'No observed working state.',
    changes:['Capture the opening and a visibly changed working screen in a real browser.']};
}

function rank(review) {
  // A failed revision must never erase a better earlier version.
  const passes = review.checks.filter(check => check.status === 'pass').length;
  return Number(review.eligible)*1e8 + Number(review.functionalPass)*1e6 + passes*1e4 +
    Number(review.visualReview?.ready === true)*1000 + review.quality;
}

function comparisonInput(node, proof) {
  return {id:node.id, screenshots:proof?.screenshots || [], screenshotViews:proof?.views || [],
    browserEvidence:proof?.browserEvidence || node.browserEvidence};
}

export function candidateExplorer({run,store,previews,initialSource,seedSources = [],call,emit,signal,build,judge,inspect,context}) {
  const load = key => store.loadArtifact(run.id,key);
  const save = (key,data) => store.saveArtifact(run.id,key,data);
  let admission = Promise.resolve();

  // Comparing and committing the qualification must be one operation: otherwise
  // two siblings that finish together can both be accepted against an empty set.
  function serializeAdmission(work) {
    const next = admission.then(work);
    admission = next.catch(() => {});
    return next;
  }

  function showStage(node, status, stage) {
    node.status = status;
    node.stage = stage;
    emit();
  }

  function buildContext(node) {
    const {isBrowserProject,verificationContract} = context();
    const parent = run.nodes.find(item => item.id === node.parentId);
    const seed = !parent && seedSources[node.slot];
    const source = parent ? load(node.parentArtifactKey || parent.artifactKey || parent.id) : seed?.source || initialSource;
    if (seed) node.seed = {runId:run.continuation?.runId,nodeId:seed.node.id};
    node.family = parent?.family || node.direction;
    const siblings = run.nodes.filter(item => item !== node && item.parentId === node.parentId);
    const designBrief = isBrowserProject ? designDirection(node.genome?.layoutIndex ?? node.slot ?? 0).guide : undefined;
    return {general:true,isBrowserProject,verificationContract,brief:run.brief,criteria:run.criteria,
      index:node.sequence,generation:node.generation,workflow:run.workflow,genome:node.genome,designBrief,
      direction:[node.direction,node.decision,node.plannedApproach].filter(Boolean).join(' — '),
      siblingApproaches:siblings.map(item => ({direction:item.direction,approach:item.plannedApproach,genome:item.genome})),
      parentDesign:editableParent(source),feedback:[qaFeedback(parent || seed?.node),...(run.heldOutFeedback||[]).slice(-4)].filter(Boolean).join('\n').slice(-10000)};
  }

  async function artifactFor(node, key, attempt, args, previous) {
    const existing = load(key);
    if (existing) return existing;
    const legacy = attempt === 1 && !node.iterations.length && load(node.id);
    const turn={...args,artifactKey:key,previousDraft:previous && editableParent(load(previous.artifactKey)),
      qaFeedback:previous ? qaFeedback(previous) : args.feedback};
    let draft=legacy;
    if(!draft) {
      const split=()=>buildByFile({args:turn,node,key,load,save,call,build,signal,progress:stage=>showStage(node,'building',stage)});
      if(load(key+'-plan') || load(key+'-split')) draft=await split();
      else {
        try { draft=await call('implementation',build,turn,node); }
        catch(error) {
          if(build!==implementCandidate || !/completion token limit|oversized response|exceeds the supported prompt size/.test(error.message)) throw error;
          save(key+'-split',{reason:error.message});
          showStage(node,'building','Planning smaller source files');
          draft=await split();
        }
      }
    }
    signal.throwIfAborted();
    const artifact = {type:'project',...normalizeProject(packageStyles(normalizeProject(draft)))};
    const models=run.usage.filter(row=>row.nodeId===node.id && row.role==='implementation' &&
      row.receipt?.artifactKey===key && row.receipt.validated).map(row=>row.receipt.returnedModel || row.model);
    if (models.length) artifact.implementationModels=[...new Set(models)];
    save(key,artifact);
    return artifact;
  }

  async function displayVersion(node, key, artifact) {
    const web = artifact.runtime.kind === 'web';
    const previewUrl = web ? await previews.ensure(run.id,key,artifact) : null;
    Object.assign(node,{artifactKey:key,implementationModels:artifact.implementationModels || [],label:artifact.name,runtime:artifact.runtime,approach:artifact.approach,
      instructions:artifact.instructions,signature:sourceSignature(artifact),sourceProfile:sourceProfile(artifact),
      previewUrl,sourceUrl:'/api/runs/'+run.id+'/nodes/'+node.id+'/source.tar',
      previewUnavailable:web ? null : 'Download this project and follow its included run instructions.'});
  }

  function inspectWorkflow(node,args) {
    return observeWorkspaceModels({store,runId:run.id,nodeId:node.id,artifactKey:node.artifactKey,inspect},args);
  }

  async function observe(node, key, artifact) {
    const proofKey = 'evidence-' + key;
    let proof = load(proofKey);
    if (!proof) {
      const {verificationPlan} = context();
      const evidence = await inspectWorkflow(node,{artifact,previewUrl:node.previewUrl,criteria:run.criteria,plan:verificationPlan,signal,
        navigate:observation => call('navigator',navigatePreview,{...observation,artifactKey:node.artifactKey,assessmentKey:key},node)});
      signal.throwIfAborted();
      proof = {type:'browser-observations',views:evidence.screenshotViews || [],screenshots:evidence.screenshots || [],
        ...(evidence.workspaceModelObservation && {workspaceModelObservation:evidence.workspaceModelObservation}),
        browserEvidence:evidence.evidence,hitTurnLimit:evidence.hitTurnLimit===true,diagnostics:evidence.diagnostics || [],checks:evidence.checks,layoutSnapshots:evidence.layoutSnapshots || []};
      save(proofKey,proof);
    }
    Object.assign(node,{proofKey,observedChecks:proof.checks,browserEvidence:proof.browserEvidence,runtimeDiagnostics:proof.diagnostics || [],layoutSnapshots:proof.layoutSnapshots,
      evidenceUrl:proof.screenshots.length ? '/api/runs/'+run.id+'/nodes/'+node.id+'/observations' : null});
    emit();
    return proof;
  }

  async function remembered(key, work) {
    const existing = load(key);
    if (existing) return existing;
    const result = await work();
    signal.throwIfAborted();
    save(key,result);
    return result;
  }

  async function inspectVersion(node,key,artifact,proof,artifactKey=key,baseline) {
    const {verificationPlan,isBrowserProject} = context();
    const args = {brief:run.brief,criteria:run.criteria,genome:node.genome,artifactKey,assessmentKey:key,...comparisonInput(node,proof)};
    const calls = [baseline?.judgment || remembered('judgment-'+key, () => call('judge',judge,
      {...args,design:artifact,verificationPlan,checks:proof.checks},node))];
    if (artifact.runtime.kind === 'web') calls.push(baseline?.visualReview || remembered('visual-'+key, () =>
      proof.screenshots.length ? call('visual',reviewInterface,args,node) : missingVisual()));
    // Let both checkpoints finish even when a sibling call fails.
    const assessed = await Promise.allSettled(calls);
    const failure = assessed.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    const [primaryJudgment,visualReview] = assessed.map(result => result.value);
    const primaryChecks = evaluatedChecks(run.criteria,proof.checks,primaryJudgment);
    const proofKey=baseline?.proofKey || 'evidence-'+key;
    const {judgment,checks,followupEvidence} = await supplementWalkthrough({brief:run.brief,key,artifactKey,primaryProofKey:proofKey,
      artifact,previewUrl:node.previewUrl,verificationPlan,proof,checks:primaryChecks,judgment:primaryJudgment,visualReview,signal,remembered,
      call:(role,fn,args)=>call(role,fn,args,node),inspect:args=>inspectWorkflow(node,args),judge});
    const unmet = checks.find(check => check.status !== 'pass');
    const wrongRuntime = isBrowserProject && artifact.runtime.kind !== 'web';
    const functionalPass = Boolean(judgment.stop && !unmet && !wrongRuntime);
    const quality = visualReview ? Math.round((judgment.quality + visualReview.score)/2) : judgment.quality;
    const reason = wrongRuntime ? 'Deliver the requested directly usable browser application.' : unmet ? unmet.name + ' ' + unmet.detail :
      visualReview && !visualReview.ready ? visualReview.reason : judgment.reason;
    return {artifactKey,...(key!==artifactKey && {assessmentKey:key}),proofKey,judgment,checks,functionalPass,quality,reason,runtimeDiagnostics:proof.diagnostics || [],
      ...(followupEvidence && {followupEvidence}),...(visualReview && {visualReview}),visualComparisons:[],eligible:false};
  }

  async function compareToFinalists(node,review,proof) {
    const references = selectCandidates(run.nodes.filter(peer => peer.id !== node.id && peer.runtime?.kind === 'web'),3);
    if (!references.length) return [];
    // Cache each set against immutable source versions, so a resumed run cannot
    // reuse a decision about an earlier draft of either product.
    const identity = references.map(peer => [peer.id,peer.artifactKey || peer.id,peer.signature,peer.proofKey]);
    const suffix = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,20);
    const result = await remembered('comparisons-'+(review.assessmentKey || review.artifactKey)+'-'+suffix, async () => {
      const cases = references.map(peer => comparisonInput(peer,load(peer.proofKey || 'evidence-'+peer.id)));
      return call('comparison',compareInterfaces,{brief:run.brief,criteria:run.criteria,
        artifactKey:review.artifactKey,assessmentKey:review.assessmentKey || review.artifactKey,subject:comparisonInput(node,proof),references:cases},node);
    });
    return result.comparisons.map(pair => {
      const reference = references.find(peer => peer.id === pair.referenceId);
      pair={...pair,subjectKey:review.artifactKey,referenceKey:reference?.artifactKey || reference?.id,subjectProofKey:review.proofKey,referenceProofKey:reference?.proofKey};
      if (!node.signature || reference?.signature !== node.signature) return pair;
      return {...pair,distinct:false,identicalSource:true,
        workflowDifference:'The complete source matches this reference. ' + pair.workflowDifference};
    });
  }

  function summarize(node, attempt, review) {
    const feedback = review.eligible ? '' : qaFeedback(review);
    const row = {attempt,artifactKey:review.artifactKey,proofKey:review.proofKey,functionalPass:review.functionalPass,
      eligible:review.eligible,reason:review.reason,feedback,quality:review.quality,visualReview:review.visualReview,
      ...(review.followupEvidence && {followupEvidence:review.followupEvidence}),visualComparisons:review.visualComparisons};
    const index = node.iterations.findIndex(item => item.attempt === attempt);
    if (index < 0) node.iterations.push(row);
    else node.iterations[index] = row;
  }

  function publish(node, review) {
    const status = review.eligible ? 'passed' : review.checks.some(c => c.status === 'fail') || review.visualReview?.ready === false ||
      review.visualComparisons.some(pair => !pair.distinct) ? 'failed' : 'unverified';
    Object.assign(node,{judgment:review.judgment,checks:review.checks,eligible:review.eligible,
      score:review.eligible ? review.quality : null,reason:review.reason,status,stage:null,functionalPass:review.functionalPass,
      duplicateOf:review.visualComparisons.find(pair=>!pair.distinct)?.referenceId || null,visualComparisons:review.visualComparisons});
    if (review.visualReview) node.visualReview = review.visualReview;
    else delete node.visualReview;
    if (review.followupEvidence) node.followupEvidence = review.followupEvidence;
    else delete node.followupEvidence;
  }

  async function admit(node, attempt, review, proof) {
    signal.throwIfAborted();
    const finding=load('outside-review-'+review.artifactKey);
    const qualifies = !finding && review.functionalPass && (!review.visualReview || review.visualReview.ready);
    const comparisons = qualifies && review.visualReview ? await compareToFinalists(node,review,proof) : [];
    const duplicate = comparisons.find(pair => !pair.distinct);
    // A stronger revision can represent the same workflow. Pairwise evidence
    // prevents both versions occupying distinct output slots.
    const similar = comparisons.filter(pair => !pair.distinct);
    const replaces = similar.length && similar.every(pair => {
      const peer=run.nodes.find(item=>item.id===pair.referenceId);
      return peer && review.quality>peer.score && peer.signature!==node.signature;
    });
    const eligible = Boolean(qualifies && (!duplicate || replaces));
    const assessed = {...review,visualComparisons:comparisons,eligible,
      reason:finding ? 'Independent browser review: '+finding.reason : duplicate && !replaces ? 'Too similar to '+duplicate.referenceId+'. '+duplicate.openingDifference+' '+duplicate.workflowDifference : review.reason};
    // Comparison membership can change while restoring a run. Observations and
    // individual model decisions are immutable. The run records the latest admission.
    const snapshotKey = 'evaluation-' + (assessed.assessmentKey || assessed.artifactKey) + '-' +
      createHash('sha256').update(JSON.stringify(comparisons)).digest('hex').slice(0,16);
    save(snapshotKey,assessed);
    summarize(node,attempt,assessed);
    node.iterations.find(row => row.attempt === attempt).evaluationKey = snapshotKey;
    if (eligible) publish(node,assessed);
    emit();
    return assessed;
  }

  async function restore(node, best) {
    await displayVersion(node,best.artifactKey,load(best.artifactKey));
    const proof = load(best.proofKey);
    Object.assign(node,{proofKey:best.proofKey,observedChecks:proof.checks,browserEvidence:proof.browserEvidence,runtimeDiagnostics:proof.diagnostics || [],
      layoutSnapshots:proof.layoutSnapshots,evidenceUrl:proof.screenshots.length ? '/api/runs/'+run.id+'/nodes/'+node.id+'/observations' : null});
    publish(node,best);
  }

  async function explore(node) {
    const args = buildContext(node);
    node.iterations ||= [];
    let best = null, previous = null;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        signal.throwIfAborted();
        const key = node.id+'-v'+attempt;
        // Completed, non-qualifying attempts cannot gain missing functionality
        // or visual quality on resume. Reuse their exact reviewed state.
        const row = node.iterations.find(item => item.attempt === attempt);
        const checkpoint = row?.evaluationKey && load(row.evaluationKey);
        if (checkpoint && !checkpoint.eligible) {
          previous = checkpoint;
          if (!best || rank(previous) > rank(best)) best = previous;
          continue;
        }
        showStage(node,'building',attempt === 1 ? 'implementing' : 'revising-from-QA');
        const artifact = await artifactFor(node,key,attempt,args,previous);
        await displayVersion(node,key,artifact);
        Object.assign(node,{eligible:false,score:null,checks:[],judgment:null,visualComparisons:[],proofKey:null,
          browserEvidence:null,evidenceUrl:null,observedChecks:null,followupEvidence:null,layoutSnapshots:[]});
        if (artifact.runtime.kind === 'web') node.visualReview = null;
        else delete node.visualReview;
        showStage(node,'checking','observing-workflow');
        const proof = await observe(node,key,artifact);
        showStage(node,'checking','reviewing-product');
        const review = await inspectVersion(node,key,artifact,proof);
        showStage(node,'checking','checking-distinctness');
        previous = await serializeAdmission(() => admit(node,attempt,review,proof));
        if (!best || rank(previous) > rank(best)) best = previous;
        if (previous.eligible) return;
        if (!proof.screenshots.length && proof.checks.some(check => /Chromium unavailable|Browser probe unavailable or interrupted|Docker or the required local image is unavailable/i.test(check.detail))) break;
      }
      if (best) await restore(node,best);
    } catch (error) {
      if (best) await restore(node,best);
      const reason = String(signal.aborted ? signal.reason?.message || 'Run stopped.' : error.message).slice(0,800);
      if (!best) Object.assign(node,{eligible:false,score:null});
      node.status = signal.aborted ? 'stopped' : 'failed';
      node.stage = null;
      node.reason = best ? best.reason+' Further evaluation stopped. '+reason : reason;
    } finally { emit(); }
  }

  function focusedBaseline(ticket,original) {
    if(ticket.revision!=='focused-walkthrough-v1' || !original.proofKey?.startsWith('evidence-'))return;
    const primaryKey=original.proofKey.slice('evidence-'.length);
    const proof=load(original.proofKey),judgment=load('judgment-'+primaryKey),visualReview=load('visual-'+primaryKey);
    if(!proof || !judgment || !visualReview)return;
    const checks=evaluatedChecks(run.criteria,proof.checks,judgment);
    if(pendingWalkthroughCriteria({proof,checks,visualReview,verificationPlan:context().verificationPlan}).length)
      return {proofKey:original.proofKey,proof,judgment,visualReview};
  }

  async function recheck(ticket) {
    const node=run.nodes.find(n=>n.id===ticket.nodeId);
    const original=node?.iterations?.find(row=>row.artifactKey===ticket.artifactKey);
    if(!original?.evaluationKey || node.rechecks?.some(item=>item.id===ticket.id)) return;
    if(['queued','building','checking'].includes(node.status)) return;
    const artifact=load(original.artifactKey);
    if(artifact?.runtime?.kind!=='web') throw new Error('The requested browser source is unavailable.');
    // Keep the live candidate and its earlier verdict usable until the new,
    // version-pinned observation, both reviews and pairwise admission finish.
    const working={...node,iterations:node.iterations.map(row=>({...row}))};
    const key=original.artifactKey+'-qa-'+ticket.id;
    await displayVersion(working,original.artifactKey,artifact);
    const baseline=focusedBaseline(ticket,original);
    const proof=baseline?.proof || await observe(working,key,artifact);
    const assessed=await inspectVersion(working,key,artifact,proof,original.artifactKey,baseline);
    await serializeAdmission(async()=>{
      const reviewed=await admit(working,original.attempt,assessed,proof);
      const row=working.iterations.find(i=>i.attempt===original.attempt);
      const history={id:ticket.id,reason:ticket.reason,artifactKey:original.artifactKey,
        previousProofKey:original.proofKey,previousEvaluationKey:original.evaluationKey,
        proofKey:row.proofKey,evaluationKey:row.evaluationKey,eligible:reviewed.eligible,
        passedChecks:reviewed.checks.filter(c=>c.status==='pass').length,quality:reviewed.quality};
      // Compare independently reviewed versions of this branch. The old
      // evaluation for the exact rechecked source is superseded by its new one.
      let best=reviewed;
      for(const other of working.iterations.filter(i=>i.artifactKey!==original.artifactKey)) {
        const previous=other.evaluationKey && load(other.evaluationKey);
        if(previous && !load('outside-review-'+previous.artifactKey) && rank(previous)>rank(best))best=previous;
      }
      await restore(working,best);
      const evidenceChanged=node.artifactKey!==working.artifactKey || node.proofKey!==working.proofKey;
      Object.assign(node,working,{comparisonEpoch:evidenceChanged?ticket.id:node.comparisonEpoch,rechecks:[...(node.rechecks||[]),history]});
      emit();
    });
  }

  let pending;
  explore.finishSelection=through=>finishSelectionComparisons({run,store,through,signal,
    compare:(args,node)=>call('comparison',compareInterfaces,args,node),onRecord:emit});
  explore.recheckPending=async()=>{
    if(pending)return pending;
    pending=(async()=>{
      for(const ticket of store.listBrowserRechecks?.(run.id) || []) {
        signal.throwIfAborted();
        await recheck(ticket);
      }
    })();
    try {await pending;} finally {pending=null;}
  };
  return explore;
}
