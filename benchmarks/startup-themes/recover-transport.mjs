import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createStore} from '../../lib/storage.mjs';

// Reopen only work interrupted by a transport failure. User stops, completed
// work, billing/authentication problems and product rejections stay terminal.
export async function recoverTransport({data,batch,theme,number=1,verifiedModel}) {
  if (![batch,theme].every(id=>typeof id==='string' && /^[\w-]{1,64}$/.test(id)) || !Number.isSafeInteger(number) || number<1)
    throw new Error('Supply a batch, theme and valid attempt number.');
  const dir=join(data,'trials',batch,theme,'attempt-'+number),lock=join(dir,'runner.lock');
  await writeFile(lock,String(process.pid),{flag:'wx'});
  try {
    const path=join(dir,'receipt.json'),receipt=JSON.parse(await readFile(path,'utf8'));
    const hash=createHash('sha256').update(batch+'|'+theme+'|'+number).digest('hex').slice(0,20);
    const store=createStore(data,{sessionFile:'session-trial-'+hash+'.json'});
    const run=store.loadRun(receipt.runId);
    const transient=/Could not reach the model provider|connection to the model provider was interrupted|model request exceeded its time limit|model response was interrupted|streamed model response ended before completion|provider returned HTTP (?:408|500|502|503|504)\b|HTTP 429\. Provider rate limit/i;
    const failedCall=run?.usage.findLast(call=>call.receipt?.httpStatus===429);
    const legacyRate=verifiedModel && verifiedModel===failedCall?.model && /HTTP 429\. Check rate limits, credits, or quota/i.test(run.message);
    const interrupted=reason=>transient.test(reason) || legacyRate && /HTTP 429/.test(reason);
    if (store.loadSession()?.currentId!==run?.id || !run.config.cycleLevels || run.status!=='blocked' || !interrupted(run.message))
      throw new Error('This checkpoint has no recoverable provider transport failure.');
    if(run.config.timeoutSeconds && Date.now()-Date.parse(run.createdAt)>=run.config.timeoutSeconds*1000)
      throw new Error('This search reached its elapsed-time limit.');
    const generation=Math.max(...run.nodes.map(n=>n.searchGeneration??n.generation));
    const lastBoundary=run.cycles?.at(-1)?.throughGeneration??-1;
    const queued=run.nodes.filter(n=>(n.searchGeneration??n.generation)>lastBoundary && ['failed','stopped'].includes(n.status) && interrupted(n.reason));
    if(!queued.length && run.nodes.length && !(run.interruptedFamily?.generation>lastBoundary)) throw new Error('No interrupted branches or pending family plan in this cycle.');
    for(const node of queued){node.status='queued';node.stage=null;node.reason='Resuming from the last saved build or review step.';}
    for(const node of run.nodes.filter(n=>n.status==='selected'))node.status=node.eligible?'passed':'failed';
    (run.events??=[]).push({message:'Reopened saved provider work after a transport outage.',at:new Date().toISOString()});
    run.status='running';run.outputIds=[];delete run.finishedAt;
    run.message='Resuming interrupted provider work from the saved generation.';
    receipt.status='building';receipt.runStatus='running';delete receipt.finishedAt;delete receipt.lastError;
    receipt.runMessage=run.message;
    const temp=path+'.'+randomUUID()+'.tmp';
    await writeFile(temp,JSON.stringify(receipt,null,2)+'\n');
    await rename(temp,path);
    store.saveRun(run);
    return {id:run.id,generation:generation+1,resumed:queued.length};
  } finally {await unlink(lock);}
}
if (process.argv[1] && import.meta.filename===resolve(process.argv[1])) {
  const [batch,theme,attempt,verifiedModel]=process.argv.slice(2);
  console.log(await recoverTransport({data:resolve(process.env.GVC_DATA_DIR||'.gvc'),batch,theme,number:Number(attempt||1),verifiedModel}));
}
