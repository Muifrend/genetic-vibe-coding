import { createHash } from 'node:crypto';
import { selectCandidates } from './diversity.mjs';

// Independent browser reviewers can reject the exact immutable version they
// exercised. A reviewer cannot qualify a draft or invalidate a newer version.
export function recordReviewFailure(store,{runId,nodeId,artifactKey,reason,evidence}) {
  const node=store.loadRun(runId)?.nodes.find(item=>item.id===nodeId);
  if(!node || !(node.artifactKey===artifactKey || node.iterations?.some(row=>row.artifactKey===artifactKey))) throw new Error('Unknown reviewed draft.');
  if(typeof reason!=='string' || !reason.trim() || reason.length>2000 || typeof evidence!=='string' || !evidence.trim() || evidence.length>1000) throw new Error('Supply a concise finding and its evidence path.');
  const key='outside-review-'+artifactKey;
  if(!store.loadArtifact(runId,key)) store.saveArtifact(runId,key,{nodeId,artifactKey,status:'failed',reason,evidence,reviewedAt:new Date().toISOString()});
  return store.loadArtifact(runId,key);
}

export function applyReviewFailures(run,store) {
  let rejected=false;
  for(const node of run.nodes.filter(node=>node.eligible && node.artifactKey)) {
    const finding=store.loadArtifact(run.id,'outside-review-'+node.artifactKey);
    if(!finding) continue;
    rejected=true;node.independentReview=finding;node.eligible=false;node.status='failed';node.score=null;
    node.reason='Independent browser review: '+finding.reason;
  }
  return rejected;
}

// Reviewers can finish while another process is building a different branch.
// Merge their immutable pair findings without publishing a final selection.
export function restorePairFindings(run,store) {
  const pairs=store.listReviewedPairs?.(run.id) || [];
  for(const pair of pairs) {
    const left=run.nodes.find(n=>n.id===pair.subjectId && (n.artifactKey || n.id)===pair.subjectKey);
    const right=run.nodes.find(n=>n.id===pair.referenceId && (n.artifactKey || n.id)===pair.referenceKey);
    if(left && right)registerPair(run,left,right,pair,pairStorageKey(pair));
  }
}
function pairStorageKey(pair) {
  const identity=[pair.subjectKey,pair.referenceKey].sort().join('|');
  return 'outside-pair-'+createHash('sha256').update(identity).digest('hex').slice(0,24);
}
function registerPair(run,left,right,pair,storageKey) {
  const reason='The independent review found the same workflow or opening in '+pair.subjectKey+' and '+pair.referenceKey+'. '+pair.openingDifference+' '+pair.workflowDifference;
  for(const [node,peer] of [[left,right],[right,left]]) {
    node.independentComparisons??=[];
    if(!node.independentComparisons.some(entry=>entry.storageKey===storageKey)) {
      node.independentComparisons.push({storageKey,artifactKey:node.artifactKey || node.id,referenceId:peer.id,referenceKey:peer.artifactKey || peer.id,reason});
    }
  }
  run.heldOutFeedback=[...new Set([...(run.heldOutFeedback||[]),reason])].slice(-10);
}
// Only the local worker process calls this entry point. An adverse comparison
// excludes the pair, leaving each app eligible alongside a different peer.
export function applyHeldOutReview(run,store,{failures=[],pairs=[]}={}) {
  if(!Array.isArray(failures)||failures.length>4||!Array.isArray(pairs)||pairs.length>6) throw new Error('Invalid held-out findings.');
  const nodeFor=(id,key)=>{
    const node=run.nodes.find(n=>n.id===id);
    if(!node || (node.artifactKey || node.id)!==key) throw new Error('The reviewed implementation version has changed.');
    return node;
  };
  const feedback=[];
  for(const item of failures) {
    nodeFor(item.nodeId,item.artifactKey);
    const finding=recordReviewFailure(store,{...item,runId:run.id});
    feedback.push(finding.artifactKey+' — '+finding.reason);
  }
  for(const pair of pairs) {
    const left=nodeFor(pair.subjectId,pair.subjectKey),right=nodeFor(pair.referenceId,pair.referenceKey);
    if(left===right || typeof pair.evidence!=='string'||!pair.evidence.trim()||pair.evidence.length>1000 ||
        ![pair.openingDifference,pair.workflowDifference].every(text=>typeof text==='string' && text.trim() && text.length<=2000)) throw new Error('Supply two distinct versions and their observed comparison.');
    const storageKey=pairStorageKey(pair);
    if(!store.loadArtifact(run.id,storageKey)) store.saveArtifact(run.id,storageKey,{...pair,distinct:false,reviewedAt:new Date().toISOString()});
    registerPair(run,left,right,pair,storageKey);
  }
  applyReviewFailures(run,store);
  run.heldOutFeedback=[...new Set([...(run.heldOutFeedback||[]),...feedback])].slice(-10);
  const selected=selectCandidates(run.nodes,run.config.outputs);
  const outputIds=new Set(selected.map(n=>n.id));
  for(const node of run.nodes) {
    if(outputIds.has(node.id)) node.status='selected';
    else if(node.status==='selected') node.status=node.eligible?'passed':'failed';
  }
  run.outputIds=[...outputIds];
  run.previewIds=selectCandidates(run.nodes.filter(n=>n.previewUrl),3).map(n=>n.id);
  return selected;
}
