import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { projectUrl } from './previews.mjs';
import { configuredModelNames } from './providers.mjs';

// This is the environment file loaded by both the server and the live trial worker.
const workspaceConfig = new URL('../.env',import.meta.url);

function preservesModelConfig(name) {
  return /\b(?:workspace|host|underlying)\b/i.test(name) && /\bmodels?\s+(?:configuration|settings?)\b/i.test(name) &&
    /\b(?:do(?:es)? not|never|without|unchanged|preserve|retain|unmodified|untouched|intact)\b/i.test(name);
}

async function privateFingerprint(key) {
  let bytes;
  try {
    bytes=await readFile(workspaceConfig);
    return createHmac('sha256',key).update(bytes).digest();
  } catch {return null;}
  finally {bytes?.fill(0);}
}

function modelSelection(store,runId,nodeId) {
  try {
    const saved=store.loadRun(runId);
    const branchBuilder=saved.nodes.find(node=>node.id===nodeId)?.codingModel;
    const selection={...configuredModelNames(),branchBuilder,codingModels:saved.codingModels};
    const ids=[selection.defaultBuilder,selection.independentJudge,branchBuilder,...selection.codingModels];
    if (!selection.codingModels.length || ids.some(id=>typeof id!=='string' || !/^[a-z0-9][a-z0-9_./:+-]{0,179}$/i.test(id) || /^sk-/i.test(id))) return null;
    return selection;
  } catch {return null;}
}

async function inspectIsolation({previewUrl,artifact,runId,artifactKey,signal}) {
  try {
    const origin=new URL(previewUrl);
    if (origin.protocol!=='http:' || !['127.0.0.1','localhost','[::1]'].includes(origin.hostname)) return false;
    const timeout=AbortSignal.timeout(5000);
    const response=await fetch(new URL(projectUrl(artifact.runtime.entry),origin),{method:'HEAD',redirect:'error',
      signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if (!response.ok || response.headers.get('x-candidate-scope')!==encodeURIComponent(runId)+':'+encodeURIComponent(artifactKey)) return false;
    const policy=new Map((response.headers.get('content-security-policy') || '').split(';').map(item=>{
      const [directive,...values]=item.trim().split(/\s+/);return [directive,values.sort().join(' ')];
    }));
    return policy.get('sandbox')==='allow-forms allow-scripts' && policy.get('form-action')==="'none'" &&
      policy.get('connect-src')===origin.origin+'/files/' && policy.get('worker-src')==="'none'" && policy.get('frame-src')==="'none'";
  } catch {return false;}
}

export async function observeWorkspaceModels({store,runId,nodeId,artifactKey,inspect},args) {
  if (args.artifact.runtime.kind!=='web' || !args.criteria.some(preservesModelConfig)) return inspect(args);
  const key=randomBytes(32);
  let beforeFile,afterFile;
  try {
    const isolated=await inspectIsolation({...args,runId,artifactKey});
    const beforeModels=modelSelection(store,runId,nodeId);
    beforeFile=await privateFingerprint(key);
    const observed=await inspect(args);
    afterFile=await privateFingerprint(key);
    const afterModels=modelSelection(store,runId,nodeId);
    const configComparison=!beforeFile || !afterFile?'unverified':timingSafeEqual(beforeFile,afterFile)?'unchanged':'changed';
    const modelComparison=!beforeModels || !afterModels?'unverified':JSON.stringify(beforeModels)===JSON.stringify(afterModels)?'unchanged':'changed';
    const complete=observed.interactionObserved===true && isolated && configComparison==='unchanged' && modelComparison==='unchanged';
    const observation={source:'Factory observer outside the candidate browser',beforeModels,afterModels,
      workspaceEnvironmentFile:configComparison,selectedModels:modelComparison,browserInteractionObserved:observed.interactionObserved===true,
      previewIsolation:isolated?'Confirmed an opaque sandbox for this artifact. Connections are restricted to its preview files. Form submissions, nested frames and workers are blocked.':'unverified'};
    const detail='Before and after the recorded browser workflow, an independent factory observer compared the loaded workspace environment file byte for byte and read the configured builder, judge, run coding roster and assigned branch model. '+JSON.stringify(observation)+'. Inspect the recorded screens and actions for activation and any visible benchmark UI.';
    return {...observed,workspaceModelObservation:observation,evidence:detail+'\n'+observed.evidence,
      checks:observed.checks.map(check=>preservesModelConfig(check.name)?{...check,status:!complete && check.status==='pass'?'unverified':check.status,
        detail:detail+' '+check.detail}:check)};
  } finally {
    key.fill(0);
    beforeFile?.fill(0);
    afterFile?.fill(0);
  }
}
