import { navigatePreview, planVerification } from './providers.mjs';

function recordedViews(evidence) {
  const prefix='Recorded browser observations: ';
  const line=evidence?.split('\n').find(item=>item.startsWith(prefix));
  if (!line) return [];
  try {
    const views=JSON.parse(line.slice(prefix.length));
    return Array.isArray(views) ? views : [];
  } catch {return [];}
}

export function pendingWalkthroughCriteria({proof,checks,visualReview,verificationPlan}) {
  if (!visualReview?.ready || checks.some(item=>item.status==='fail')) return [];
  const hitLimit=proof.hitTurnLimit ?? (recordedViews(proof.browserEvidence).filter(view=>!view.environment).length===25);
  if (!hitLimit) return [];
  const gaps=checks.filter(item=>item.status==='unverified');
  if (!gaps.length || gaps.length>4 || gaps.length>Math.floor(checks.length/2)) return [];
  // File inspections, executable assertions and unavailable checks keep their own outcomes.
  return gaps.every(gap=>proof.checks.some(item=>item.name===gap.name && item.status==='pass') &&
    verificationPlan.criteria.some(item=>item.name===gap.name && item.steps.length && item.steps.every(step=>step.kind==='walkthrough'))) ? gaps : [];
}

function requiresReturn(name) {
  return /persist|reopen|reload|refresh|revisit|across (?:browser )?sessions|(?:save|store|retain).*?(?:locally|in (?:this|the) browser|after (?:closing|leaving))|local (?:storage|saving)/i.test(name);
}

export async function supplementWalkthrough(options) {
  const {checks,judgment,artifact,previewUrl,signal}=options;
  const gaps=pendingWalkthroughCriteria(options);
  if (!gaps.length || artifact.runtime.kind!=='web' || !previewUrl) return {judgment,checks};
  try {
    return await recordSupplement(options,gaps);
  } catch(error) {
    signal.throwIfAborted();
    if (error instanceof TypeError || error.code && !['ECONNRESET','ETIMEDOUT','ECONNREFUSED'].includes(error.code)) throw error;
    return {judgment,checks,followupEvidence:{criteria:gaps.map(item=>item.name),status:'unverified',
      reason:'The supplemental check could not finish. '+String(error.message).slice(0,500)}};
  }
}

async function recordSupplement({brief,key,artifactKey,primaryProofKey='evidence-'+key,artifact,previewUrl,checks,judgment,signal,remembered,call,inspect,judge},gaps) {
  const names=gaps.map(item=>item.name);
  const planKey='followup-plan-'+key,proofKey='followup-proof-'+key,judgmentKey='followup-judgment-'+key;
  const scope={artifactKey,assessmentKey:key};
  const plan=await remembered(planKey,()=>call('verification',planVerification,{...scope,brief,criteria:names,
    feedback:'The first browser recording reached its interaction limit. Design ONE short, fresh, self-contained browser walkthrough limited to the listed unresolved criteria. Start with zero prior session state. Use visible controls and a small set of exact test values; provide their setup explicitly. Use only kind walkthrough. An earlier session is unavailable. Where persistence is required, create a distinctively named example, save materially changed values, reload, return to that example and read back the same values. The navigator cannot inspect browser storage or run scripts. Missing evidence in the primary review: '+JSON.stringify(gaps)}));
  const details={criteria:names,primaryProofKey,planKey,proofKey,judgmentKey};
  if (!plan.criteria.every(entry=>entry.steps.length && entry.steps.every(step=>step.kind==='walkthrough'))) {
    return {judgment,checks,followupEvidence:{criteria:names,planKey,status:'unverified',reason:'The supplemental plan did not provide a browser walkthrough.'}};
  }
  const needsReload=names.some(requiresReturn);
  const observed=await remembered(proofKey,async()=>{
    const result=await inspect({artifact,previewUrl,criteria:names,plan,signal,navigate:async observation=>{
      const took=(op)=>observation.history.some(view=>view.actions?.some(action=>action.op===op && !action.result));
      const canReload=needsReload && !took('reload') && ['fill','select','click','drag'].some(took);
      // Reserve time to inspect the saved record after a real page reload.
      if (canReload && observation.history.length>=18) return [{op:'reload'}];
      const actions=await call('navigator',navigatePreview,{...scope,...observation});
      return canReload && !actions.length ? [{op:'reload'}] : actions;
    }});
    return {type:'browser-observations',primaryProofKey,...scope,criteria:names,views:result.screenshotViews,
      screenshots:result.screenshots,browserEvidence:result.evidence,checks:result.checks,diagnostics:result.diagnostics,
      hitTurnLimit:result.hitTurnLimit,layoutSnapshots:result.layoutSnapshots};
  });
  const views=recordedViews(observed.browserEvidence);
  const observedReload=views.some((view,index)=>view.actions?.some(action=>action.op==='reload' && !action.result) &&
    views[index+1]?.environment===view.environment && Boolean(views[index+1]?.text?.trim()));
  const observedChecks=observed.checks.map(check=>requiresReturn(check.name) && !observedReload && check.status==='pass'
    ? {...check,status:'unverified',detail:'The recording lacks an observed screen after a real reload.'} : check);
  const supplemental=await remembered(judgmentKey,()=>call('judge',judge,{...scope,brief,criteria:names,design:artifact,verificationPlan:plan,
    checks:observedChecks,browserEvidence:observed.browserEvidence,screenshots:observed.screenshots,screenshotViews:observed.views}));
  const merged=checks.map(check=>{
    if (!names.includes(check.name)) return check;
    const direct=observedChecks.find(item=>item.name===check.name);
    const decision=direct?.status==='pass' ? supplemental.criteria.find(item=>item.name===check.name) : direct;
    return decision ? {...decision,detail:'Supplemental browser review. '+decision.detail} : check;
  });
  const stop=supplemental.stop && merged.every(item=>item.status==='pass');
  const reason='Supplemental browser review. '+supplemental.reason;
  const quality=Math.round((judgment.quality*(checks.length-gaps.length)+supplemental.quality*gaps.length)/checks.length);
  return {judgment:{...judgment,criteria:merged,stop,quality,reason},checks:merged,
    followupEvidence:{...details,status:stop?'passed':merged.some(check=>check.status==='fail')?'failed':'unverified',
      views:views.length,observedReload,reason}};
}
