import {execFile,fork} from 'node:child_process';
import {promisify} from 'node:util';
import {appendFile,readFile,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const exec=promisify(execFile);
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const live=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}};
const command=async(pid,fields)=>(await exec('ps',['-p',String(pid),'-o',fields])).stdout.trim();
const sleep=signal=>delay(1500,undefined,{signal});
async function managedPid(lock){
  try{const pid=Number(await readFile(lock,'utf8'));return Number.isSafeInteger(pid)&&pid>0&&live(pid)?pid:null;}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function jobState(label) {
  const {stdout}=await exec('launchctl',['print',label]);
  return {pid:Number(/^\s*pid = (\d+)$/m.exec(stdout)?.[1]),state:/^\s*state = (.+)$/m.exec(stdout)?.[1]};
}
async function workerPid(parent,root,dir){
  const {stdout}=await exec('ps',['-ax','-o','pid=,ppid=,command=']);
  const child=stdout.split('\n').map(line=>/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)).find(row=>
    row && Number(row[2])===parent && row[3].endsWith(join(root,'benchmarks/startup-themes/worker.mjs')));
  if(!child)return null;
  const pid=Number(child[1]);
  const descriptors=await exec('lsof',['-a','-p',String(pid),'-d','1','-Fn']).catch(error=>{if(error.code===1)return {stdout:''};throw error;});
  if(!descriptors.stdout.split('\n').includes('n'+join(dir,'worker.log')))return null;
  return pid;
}

async function watchTheme({theme,root,data,batchDir,batch,signal,protect}){
  const dir=join(batchDir,theme.id,'attempt-1'),lock=join(dir,'runner.lock'),receiptFile=join(dir,'receipt.json');
  const oldPid=await managedPid(lock);
  if(!oldPid)return;
  const receipt=await read(receiptFile);
  if(receipt.reviewManager?.protocol==='fresh-process-v1' && receipt.reviewManager.pid===oldPid)return;
  const identity=await command(oldPid,'lstart=,command='),parent=Number(await command(oldPid,'ppid='));
  const expected='scripts/live-trials.mjs --batch '+batch+' --themes '+theme.id;
  const label='gui/'+process.getuid()+'/local.genetic-vibe.trial-once.'+theme.id;
  const job=await jobState(label);
  const wrapper=await command(parent,'command=');
  if(!identity.endsWith(expected)||parent!==job.pid||!wrapper.includes(join(batchDir,'.jobs','resume-once.py'))||!wrapper.endsWith(root+' '+batch+' '+theme.id))
    throw Error('Unexpected manager or launchd wrapper identity for '+theme.id);
  const runFile=join(data,'runs',receipt.runId+'.json');
  const record=async(stage,fields={})=>{
    await appendFile(join(dir,'review-handoff.jsonl'),JSON.stringify({stage,at:new Date().toISOString(),runId:receipt.runId,interviewId:receipt.interviewId,oldPid,...fields})+'\n');
    console.log(theme.id,stage);
  };
  let held=false,transfer=false,server=await workerPid(oldPid,root,dir);
  if(!server)throw Error('The trial worker identity could not be verified for '+theme.id);
  async function release(){
    if(held){
      if(live(oldPid) && await command(oldPid,'lstart=,command=')===identity)process.kill(oldPid,'SIGCONT');
      held=false;
      await protect({pid:oldPid,held:false});
    }
  }
  try{
    await record('watching');
    while(live(oldPid)){
      signal.throwIfAborted();
      const current=await read(runFile),saved=await read(receiptFile);
      if(current.id!==receipt.runId || saved.interviewId!==receipt.interviewId || saved.runId!==receipt.runId)throw Error('Trial identity changed for '+theme.id);
      if(saved.status==='building' && !held){
        await protect({pid:oldPid,identity,held:true});
        if(await managedPid(lock)!==oldPid || await command(oldPid,'lstart=,command=')!==identity)throw Error('Manager changed before handoff.');
        process.kill(oldPid,'SIGSTOP');held=true;
        // An older reviewer already in an active browser/provider call must
        // finish. No reviewing process is interrupted by this handoff.
        if((await read(receiptFile)).status!=='building'){await release();}
        else await record('holding-poller',{workerPid:server,workerRunStatus:current.status,nodes:current.nodes.length,usage:current.usage.length});
      }
      if(held && current.status!=='running'){
        await record('quiescent',{workerRunStatus:current.status,nodes:current.nodes.length,usage:current.usage.length,selection:current.outputIds});
        process.kill(oldPid,'SIGTERM');await release();transfer=true;break;
      }
      if(held && current.status==='running'){
        // Allow the existing manager to handle a deliberate server checkpoint
        // or failed worker immediately. Re-arm when its new worker is ready.
        if(!server || !live(server)){
          await release();await delay(6000,undefined,{signal});
          server=await workerPid(oldPid,root,dir);
        }
      }
      await sleep(signal);
    }
    if(!transfer){
      const after=await read(receiptFile);
      if(after.status==='passed' && after.reviewDriver?.revision)return;
      await record('previous-manager-finished',{receiptStatus:after.status});
    }
    // The wrapper may recover a genuine transport error by itself.
    // kickstart without -k only after both the exact old manager and its
    // one-shot job have exited; never replace a running process.
    let launched=false;
    for(let i=0;i<170;i++){
      signal.throwIfAborted();
      const pid=await managedPid(lock),now=await read(receiptFile);
      if(now.runId!==receipt.runId || now.interviewId!==receipt.interviewId)throw Error('Saved trial changed during handoff.');
      if(now.reviewManager?.protocol==='fresh-process-v1' && (pid===now.reviewManager.pid || now.status==='passed')){
        await record('verified',{newPid:now.reviewManager.pid,protocol:now.reviewManager.protocol,receiptStatus:now.status});return;
      }
      if(!pid && !live(oldPid) && (!server || !live(server)) && !launched && (await jobState(label)).state==='not running'){
        await exec('launchctl',['kickstart',label]);launched=true;await record('resumed-launchd-job');
      }
      await sleep(signal);
    }
    throw Error('The updated manager was not observed for '+theme.id);
  }finally{await release();}
}

export async function handoffReviews(options){
  if(process.platform!=='darwin')throw Error('This handoff is for the existing macOS launchd trial jobs.');
  const lock=join(options.batchDir,'review-handoff.lock');
  try{await writeFile(lock,String(process.pid),{flag:'wx'});}
  catch(error){
    if(error.code!=='EEXIST')throw error;
    if(await managedPid(lock))throw Error('A review handoff is already monitoring this batch.');
    await unlink(lock);await writeFile(lock,String(process.pid),{flag:'wx'});
  }
  const abort=new AbortController(),stop=()=>abort.abort(new Error('Review handoff interrupted.'));
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,stop);
  const guard=fork(fileURLToPath(new URL('handoff-guard.mjs',import.meta.url)),[],{detached:true,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  const waits=new Map();
  guard.on('message',row=>{waits.get(row.ack)?.();waits.delete(row.ack);});
  guard.once('exit',()=>{for(const resolve of waits.values())resolve();waits.clear();stop();});
  const protect=row=>new Promise((resolve,reject)=>{
    waits.set(row.pid,resolve);guard.send(row,error=>{if(error){waits.delete(row.pid);reject(error);}});
  });
  try{
    const results=await Promise.allSettled(options.selected.map(theme=>watchTheme({...options,theme,signal:abort.signal,protect})));
    const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
  }finally{
    if(guard.connected)guard.disconnect();
    for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(sig,stop);
    if(Number(await readFile(lock,'utf8'))===process.pid)await unlink(lock);
  }
}
