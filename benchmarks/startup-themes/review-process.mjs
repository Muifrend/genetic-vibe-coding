import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const files=['final-review.mjs','probe.mjs','themes.mjs','../../lib/providers.mjs','../../lib/interface-review.mjs','../../lib/drag-surface.mjs'];

export async function reviewRevision() {
  const digest=createHash('sha256');
  for(const name of files)digest.update(name+'\0').update(await readFile(new URL(name,import.meta.url))).update('\0');
  return digest.digest('hex');
}

// The process owns no search worker. It can inspect a frozen selection and
// propose findings, while only the trial manager can submit those via worker IPC.
export function runReviewProcess({request,signal,onProgress}) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=fork(fileURLToPath(new URL('review-session.mjs',import.meta.url)),[],{execArgv:[],stdio:['ignore','inherit','inherit','ipc']});
    let result,error;
    const abort=()=>{if(child.connected)child.send({type:'cancel'});};
    signal.addEventListener('abort',abort,{once:true});
    child.once('error',cause=>{error=cause;});
    child.on('message',message=>{
      if(message.type==='progress')onProgress?.(message);
      if(message.type==='result')result=message.result;
      if(message.type==='error')error=new Error(message.message);
    });
    child.once('close',(code,reason)=>{
      signal.removeEventListener('abort',abort);
      if(signal.aborted)reject(signal.reason);
      else if(error)reject(error);
      else if(code===0 && result)resolve(result);
      else reject(new Error('Independent review process exited before returning evidence ('+(reason||code)+').'));
    });
    child.send({type:'review',request},cause=>{if(cause){error=cause;child.kill();}});
  });
}
