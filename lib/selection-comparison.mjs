import {createHash} from 'node:crypto';
import {missingSelectionPair,selectCandidates} from './diversity.mjs';

// One complete set of four needs six independent edges. An exhausted cycle
// can generate new products instead of inspecting every pair in its archive.
const maxReviews=6;
const slotKey=(generation,index)=>'selection-slot-'+generation+'-'+index;

function identity(nodes) {
  const [subject,reference]=[...nodes].sort((a,b)=>a.id.localeCompare(b.id));
  return {subjectId:subject.id,subjectKey:subject.artifactKey || subject.id,subjectProofKey:subject.proofKey,
    referenceId:reference.id,referenceKey:reference.artifactKey || reference.id,referenceProofKey:reference.proofKey};
}
function reviewKey(pair) {
  return 'selection-pair-'+createHash('sha256').update(JSON.stringify(pair)).digest('hex').slice(0,28);
}
function storeFirst(store,runId,key,value) {
  try {store.saveArtifact(runId,key,value);return value;}
  catch(error){const first=store.loadArtifact(runId,key);if(first)return first;throw error;}
}
function pairNodes(run,pair) {
  return ['subject','reference'].map(role=>run.nodes.find(n=>n.id===pair[role+'Id'] &&
    (n.artifactKey || n.id)===pair[role+'Key'] && n.proofKey===pair[role+'ProofKey']));
}
function attach(run,record) {
  const [subject,reference]=pairNodes(run,record.identity);
  if(!subject || !reference) return;
  const storageKey=reviewKey(record.identity);
  subject.selectionComparisons??=[];
  if(!subject.selectionComparisons.some(p=>p.storageKey===storageKey))
    subject.selectionComparisons.push({...record.verdict,...record.identity,storageKey});
}
export function restoreSelectionComparisons(run,store) {
  for(const record of store.listSelectionComparisons?.(run.id) || [])attach(run,record);
}
// Independent audit processes append the same immutable evidence and never
// write a live worker's run snapshot. Only the owning scheduler selects.
export async function compareSelectionPair({run,store,pair,compare,signal}) {
  const key=reviewKey(pair);
  const existing=store.loadArtifact(run.id,key);
  if(existing)return existing;
  const [subject,reference]=pairNodes(run,pair);
  if(!subject?.eligible || !reference?.eligible)return null;
  const proofFor=n=>store.loadArtifact(run.id,n.proofKey);
  const a=proofFor(subject),b=proofFor(reference);
  if(!a?.screenshots?.length || !b?.screenshots?.length)return null;
  const input=(n,proof)=>({id:n.id,screenshots:proof.screenshots,screenshotViews:proof.views,browserEvidence:proof.browserEvidence});
  const response=await compare({subject:input(subject,a),references:[input(reference,b)],brief:run.brief,criteria:run.criteria,
    artifactKey:subject.artifactKey,assessmentKey:key},subject);
  const verdict=response.comparisons.find(row=>row.referenceId===reference.id);
  if(!verdict)throw new Error('Pair review omitted its reference.');
  signal.throwIfAborted();
  const usage=run.usage?.findLast(row=>row.receipt?.assessmentKey===key && row.receipt.validated);
  return storeFirst(store,run.id,key,{identity:pair,verdict,...(usage && {receipt:usage.receipt}),reviewedAt:new Date().toISOString()});
}

export async function finishSelectionComparisons({run,store,through,compare,signal,onRecord}) {
  restoreSelectionComparisons(run,store);
  const selected=()=>selectCandidates(run.nodes,run.config.outputs);
  const unavailable=new Set();
  for(let i=0;i<maxReviews && selected().length<run.config.outputs;i++) {
    signal.throwIfAborted();
    const slot=slotKey(through,i);
    let pair=store.loadArtifact(run.id,slot);
    if(!pair){
      const next=missingSelectionPair(run.nodes.filter(n=>!unavailable.has(n.id)),run.config.outputs);
      if(!next)break;
      pair=storeFirst(store,run.id,slot,identity(next));
    }
    const record=await compareSelectionPair({run,store,pair,compare,signal});
    if(!record){
      for(const n of pairNodes(run,pair)) {
        if(n && !store.loadArtifact(run.id,n.proofKey)?.screenshots?.length)unavailable.add(n.id);
      }
      continue;
    }
    attach(run,record);
    onRecord?.(record);
  }
  return selected();
}
