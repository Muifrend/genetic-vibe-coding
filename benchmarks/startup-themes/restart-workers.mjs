import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec=promisify(execFile);
async function readJSON(file){
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function serverPid(parent,log,root) {
  const output=(await exec('ps',['-ax','-o','pid=,ppid=,command='])).stdout;
  for(const line of output.split('\n')){
    const row=/^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if(!row || Number(row[2])!==parent || !row[3].endsWith(join(root,'benchmarks/startup-themes/worker.mjs')))continue;
    const pid=Number(row[1]);
    let fds;
    try{fds=(await exec('lsof',['-a','-p',String(pid),'-d','1','-Fn'])).stdout.split('\n');}
    catch(error){if(error.code===1)continue;throw error;}
    if(fds.includes('n'+resolve(log)))return pid;
  }
  return null;
}

export async function restartWorkers({root,data,batchDir,batch,selected}){
  for(const theme of selected){
    const themeDir=join(batchDir,theme.id);
    const attempts=await readdir(themeDir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    for(const attempt of attempts.filter(a=>/^attempt-\d+$/.test(a))){
      const dir=join(themeDir,attempt),file=join(dir,'receipt.json'),receipt=await readJSON(file);
      if(receipt?.status!=='building')continue;
      const runPath=join(data,'runs',receipt.runId+'.json');
      const hash=createHash('sha256').update(batch+'|'+theme.id+'|'+receipt.number).digest('hex').slice(0,20);
      const sessionFile=join(data,'session-trial-'+hash+'.json');
      const current=await readJSON(runPath),session=await readJSON(sessionFile);
      if(current?.status!=='running')continue;
      if(session?.currentId!==receipt.runId || current.id!==receipt.runId)throw new Error('Checkpoint identity mismatch for '+theme.id);
      const parent=Number(await readFile(join(dir,'runner.lock'),'utf8'));
      if(!Number.isSafeInteger(parent)||parent<1)throw new Error('Missing outer runner for '+theme.id);
      const log=join(dir,'worker.log'),pid=await serverPid(parent,log,root);
      if(!pid)throw new Error('Could not identify active server for '+theme.id);
      const checkpoint={requestedAt:new Date().toISOString(),runId:current.id,interviewId:receipt.interviewId,previousPid:pid,
        nodes:current.nodes.map(n=>({id:n.id,artifactKey:n.artifactKey,status:n.status})),usageCount:current.usage.length};
      const logCheckpoint=row=>appendFile(join(dir,'restarts.jsonl'),JSON.stringify(row)+'\n');
      await logCheckpoint(checkpoint);
      // Graceful service shutdown stops a user's run. An interrupted worker
      // leaves the engine's persisted running checkpoint eligible for resume.
      process.kill(pid,'SIGTERM');
      let replacement;
      for(let i=0;i<60;i++){
        await delay(1000);
        replacement=await serverPid(parent,log,root);
        if(replacement && replacement!==pid)break;
      }
      if(!replacement || replacement===pid)throw new Error('Worker was not replaced for '+theme.id);
      const restored=await readJSON(runPath),resumedSession=await readJSON(sessionFile);
      if(restored?.id!==current.id||resumedSession?.currentId!==current.id||restored.nodes.length<current.nodes.length)throw new Error('Worker did not retain its saved run for '+theme.id);
      await logCheckpoint({verifiedAt:new Date().toISOString(),runId:restored.id,newPid:replacement,retainedNodes:restored.nodes.length});
      console.log(theme.id,restored.id,'resumed in worker',replacement,'with',restored.nodes.length,'saved nodes');
    }
  }
}

// The queue manager can be upgraded while its currently running searches finish
// their waves. Candidate servers continue to process requests independently.
export async function handoffAtWave({root,data,batchDir,batch,selected}){
  const active=[];
  for(const theme of selected){
    const themeDir=join(batchDir,theme.id);
    const dirs=await readdir(themeDir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    for(const name of dirs.filter(a=>/^attempt-\d+$/.test(a))){
      const dir=join(themeDir,name),receipt=await readJSON(join(dir,'receipt.json'));
      if(receipt?.status!=='building')continue;
      const path=join(data,'runs',receipt.runId+'.json'),run=await readJSON(path);
      const hash=createHash('sha256').update(batch+'|'+theme.id+'|'+receipt.number).digest('hex').slice(0,20);
      const session=await readJSON(join(data,'session-trial-'+hash+'.json'));
      if(session?.currentId!==run?.id||run?.id!==receipt.runId)throw new Error('Unexpected session for '+theme.id);
      const parent=Number(await readFile(join(dir,'runner.lock'),'utf8')),pid=await serverPid(parent,join(dir,'worker.log'),root);
      if(!pid)throw new Error('Missing managed server for '+theme.id);
      active.push({theme,dir,path,run,parent,pid});
    }
  }
  if(!active.length)throw new Error('No running worker queue to hand off.');
  const parent=active[0].parent;
  if(active.some(job=>job.parent!==parent))throw new Error('The selected trials have different queue managers.');
  const command=(await exec('ps',['-p',String(parent),'-o','command='])).stdout.trim();
  if(!command.includes('scripts/live-trials.mjs')||!command.includes('--batch '+batch))throw new Error('Unexpected queue manager identity.');
  let suspended=false;
  const release=()=>{if(suspended){try{process.kill(parent,'SIGCONT');}catch(error){if(error.code!=='ESRCH')throw error;}suspended=false;}};
  const cancel=()=>{release();process.exit(1);};
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,cancel);
  try{
    // Hold the manager at its next poll. All provider calls in the servers keep
    // running. Holding it prevents simultaneous old/new workers for one run.
    process.kill(parent,'SIGSTOP');suspended=true;
    const untilFailed=new AbortController();
    const outcomes=await Promise.allSettled(active.map(async job=>{
      let generation=job.run.nodes.reduce((max,n)=>Math.max(max,n.searchGeneration??n.generation),0);
      console.log(job.theme.id,'waiting for generation',generation,'to finish');
      for(;;){
        untilFailed.signal.throwIfAborted();
        try{process.kill(job.pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}
        const state=await readJSON(job.path);
        if(!state||state.id!==job.run.id)throw new Error('Lost checkpoint for '+job.theme.id);
        const latest=state.nodes.reduce((max,n)=>Math.max(max,n.searchGeneration??n.generation),generation);
        // If the poll first sees a newer candidate being built, wait for that
        // wave too. Avoid interrupting an implementation call mid-generation.
        if(latest>generation && state.nodes.some(n=>(n.searchGeneration??n.generation)===latest && n.status!=='queued'))generation=latest;
        const wave=state.nodes.filter(n=>(n.searchGeneration??n.generation)===generation);
        const activeNode=wave.some(n=>['queued','building','checking'].includes(n.status));
        if(state.status!=='running'||(wave.length&&!activeNode)){
          const receipt={requestedAt:new Date().toISOString(),reason:'wave finished',generation,previousPid:job.pid,runId:state.id,
            nodes:state.nodes.map(n=>({id:n.id,artifactKey:n.artifactKey,status:n.status})),usageCount:state.usage.length,
            builderModels:[...new Set(state.usage.filter(u=>u.role==='implementation').map(u=>u.model))]};
          await appendFile(join(job.dir,'restarts.jsonl'),JSON.stringify(receipt)+'\n');
          process.kill(job.pid,'SIGTERM');
          console.log(job.theme.id,'checkpointed',state.id,'after generation',generation,'with',state.nodes.length,'nodes');
          break;
        }
        await delay(100,undefined,{signal:untilFailed.signal});
      }
    }).map(task=>task.catch(error=>{untilFailed.abort(error);throw error;})));
    const failed=outcomes.find(r=>r.status==='rejected');
    if(failed)throw failed.reason;
    process.kill(parent,'SIGTERM');release();
    for(let i=0;i<90;i++){
      try{process.kill(parent,0);}catch(error){if(error.code==='ESRCH')return;throw error;}
      await delay(1000);
    }
    throw new Error('Previous queue manager has not exited; it retains its receipt locks.');
  }finally{
    release();
    for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(sig,cancel);
  }
}
