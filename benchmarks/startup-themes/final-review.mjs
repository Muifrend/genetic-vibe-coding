import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile, rename } from 'node:fs/promises';
import { checkOutput, compareOutputs } from './probe.mjs';

export function submitReview(child,review,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const requestId=randomUUID();
    function finish(error,result) {
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      child.off('message',receive);child.off('exit',ended);
      error ? reject(error) : resolve(result);
    }
    const receive=reply=>{
      if(reply?.kind==='held-out-result' && reply.requestId===requestId)finish(reply.error && new Error(reply.error),reply.result);
    };
    const ended=()=>finish(new Error('Worker disconnected before acknowledging held-out review.'));
    const abort=()=>finish(signal.reason);
    const timer=setTimeout(()=>finish(new Error('Worker did not acknowledge held-out review.')),60000);
    child.on('message',receive);child.once('exit',ended);signal.addEventListener('abort',abort,{once:true});
    child.send({kind:'held-out-review',requestId,review},err=>{if(err)finish(err);});
  });
}

function proofProblem(output) {
  if(output.status==='unverified')return true;
  // Older receipts merged absent evidence into "failed". Re-probe them once
  // with the current reviewer before rejecting an otherwise working product.
  return output.status==='failed' && !output.knownIssues?.length &&
    !(output.stageVerdicts||[]).some(v=>v.status==='fail' || v.verdict?.status==='fail') &&
    !/^Stage \d+ fail\./.test(output.reason);
}

function recordPath(dir,out) {
  return join(dir,out.id,out.proofFile || 'workflow.json');
}

export async function reviewSelection({run,theme,origin,dir,browser,signal,receipt,save,report,log,driverRevision}) {
  const accepted=[], failures=[], pairs=[], selection=[];
  receipt.checkedVersions??={};
  for(const old of receipt.outputs || []) {
    if(old.artifactKey && old.status==='passed')receipt.checkedVersions[old.artifactKey]=old;
  }
  receipt.outputs=[];
  for(const id of run.outputIds) {
    const node=run.nodes.find(n=>n.id===id),key=node.artifactKey || id;
    let output=receipt.checkedVersions[key];
    if(!output || driverRevision && output.driverRevision!==driverRevision || proofProblem(output)){
      for(let pass=0;pass<2;pass++){
        output=await checkOutput({theme,node,run,origin,dir,browser,signal,driverRevision});
        if(!proofProblem(output))break;
      }
      receipt.checkedVersions[key]=output;
    }
    selection.push(key);receipt.outputs.push(output);await save();
    log(theme,id+' '+output.status);await report();
    if(proofProblem(output)) continue;
    if(output.status==='passed')accepted.push(output);
    else failures.push({nodeId:id,artifactKey:key,reason:output.reason.slice(0,1800),evidence:recordPath(dir,output)});
  }
  const selectionKey=selection.join('|');
  let comparison;
  if(accepted.length>1){
    const comparisonKey=accepted.map(out=>out.artifactKey+'@'+out.proofFile).join('|');
    const adequatelyObserved=receipt.comparison?.pairs?.every(p=>p.distinct || Number.isInteger(p.subjectWorkingView) && Number.isInteger(p.referenceWorkingView));
    if(receipt.comparison?.selectionKey===comparisonKey && adequatelyObserved) comparison=receipt.comparison;
    else {
      comparison={...await compareOutputs({run,outputs:accepted,dir,signal}),selectionKey:comparisonKey};
      const file='heldout-comparison-'+accepted.map(out=>out.artifactKey).join('_')+'-'+randomUUID()+'.json';
      const temp=join(dir,file+'.'+randomUUID()+'.tmp');
      await writeFile(temp,JSON.stringify(comparison,null,2));await rename(temp,join(dir,file));
      comparison.evidence=join(dir,file);
    }
    for(const row of comparison.pairs.filter(p=>!p.distinct)) {
      if(!Number.isInteger(row.subjectWorkingView)||!Number.isInteger(row.referenceWorkingView))continue;
      const left=accepted.find(o=>o.id===row.subjectId),right=accepted.find(o=>o.id===row.referenceId);
      pairs.push({subjectId:left.id,subjectKey:left.artifactKey,referenceId:right.id,referenceKey:right.artifactKey,
        openingDifference:row.openingDifference,workflowDifference:row.workflowDifference,evidence:comparison.evidence});
    }
  }
  receipt.comparison=comparison;
  const uncertain=receipt.outputs.some(proofProblem) || comparison?.pairs.some(p=>!p.distinct &&
    (!Number.isInteger(p.subjectWorkingView)||!Number.isInteger(p.referenceWorkingView)));
  const result={selection:selectionKey,failures,pairs,uncertain,accepted:accepted.length};
  // Make rejection evidence durable before requesting another generation.
  receipt.heldOutRounds??=[];
  if(!receipt.heldOutRounds.some(r=>r.selection===selectionKey && JSON.stringify(r.failures)===JSON.stringify(failures) &&
      JSON.stringify(r.pairs)===JSON.stringify(pairs) && r.uncertain===uncertain)) receipt.heldOutRounds.push(result);
  await save();
  return result;
}
