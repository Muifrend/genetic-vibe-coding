import { createRequire } from 'node:module';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFile,writeFile,rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { reviewRevision } from './review-process.mjs';

const abort=new AbortController();
const cancel=()=>abort.abort(new Error('The independent review was interrupted.'));
process.once('disconnect',cancel);
process.once('SIGTERM',cancel);
let started=false;
process.on('message',async message=>{
  if(message?.type==='cancel'){cancel();return;}
  if(started || message?.type!=='review')return;
  started=true;
  let browser;
  try {
    const {origin,dir,batchDir,batch,dashboard,themeId,runId,selection}=message.request;
    const revision=await reviewRevision();
    const [{reviewSelection},{themes},{writeGallery}]=await Promise.all([import('./final-review.mjs'),import('./themes.mjs'),import('./gallery.mjs')]);
    const receiptFile=join(dir,'receipt.json'),receipt=JSON.parse(await readFile(receiptFile,'utf8'));
    const response=await fetch(origin+'/api/state',{signal:abort.signal});
    if(!response.ok)throw new Error('The search worker is unavailable for review.');
    const {run}=await response.json();
    if(!run || receipt.runId!==runId || run.id!==runId)throw new Error('The review run and saved trial disagree.');
    const keys=run.outputIds.map(id=>run.nodes.find(node=>node.id===id)?.artifactKey||id).join('|');
    if(run.status==='running'||keys!==selection){process.send({type:'result',result:{stale:true}});return;}
    const require=createRequire(import.meta.url);
    const {chromium}=require(message.request.playwrightPath || join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
    const save=async()=>{
      const temp=receiptFile+'.'+randomUUID()+'.tmp';
      receipt.updatedAt=new Date().toISOString();
      await writeFile(temp,JSON.stringify(receipt,null,2)+'\n');await rename(temp,receiptFile);
    };
    const theme=themes.find(t=>t.id===themeId);
    if(!theme)throw new Error('Unknown interview theme in held-out review.');
    receipt.reviewDriver={revision,pid:process.pid,startedAt:new Date().toISOString()};
    await save();
    const result=await reviewSelection({run,theme,dir,origin,browser,signal:abort.signal,receipt,save,driverRevision:revision,
      report:()=>writeGallery({batchDir,dashboard,batch}),log:(_,text)=>process.send({type:'progress',text})});
    process.send({type:'result',result});
  } catch(error) {
    if(process.connected)process.send({type:'error',message:error.message});
    process.exitCode=1;
  } finally {
    if(browser)await browser.close();
    if(process.connected)process.disconnect();
  }
});
