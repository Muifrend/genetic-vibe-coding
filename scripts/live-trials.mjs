import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, openSync, closeSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { themes } from '../benchmarks/startup-themes/themes.mjs';
import { interviewAndLaunch } from '../benchmarks/startup-themes/interview.mjs';
import { reviewRevision,runReviewProcess } from '../benchmarks/startup-themes/review-process.mjs';
import { createStore } from '../lib/storage.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
try {process.loadEnvFile(join(root,'.env'));} catch(error){if(error.code!=='ENOENT')throw error;}
const {values}=parseArgs({options:{
  batch:{type:'string'},jobs:{type:'string',default:'2'},themes:{type:'string'},list:{type:'boolean'},help:{type:'boolean'},
  smoke:{type:'boolean'},'restart-workers':{type:'boolean'},'handoff-reviews':{type:'boolean'},'upgrade-at-wave':{type:'boolean'},'report-only':{type:'boolean'},'interview-only':{type:'boolean'},attempts:{type:'string',default:'1'},
  'max-candidates':{type:'string'},'timeout-seconds':{type:'string'},'max-usd':{type:'string'},dashboard:{type:'string',default:'http://127.0.0.1:4173'}
}});
function bounded(name,value,min,max,integer=true) {
  if(typeof value==='string'&&!value.trim())throw new Error('Missing '+name);
  const number=Number(value);
  if(!Number.isFinite(number)||number<min||number>max||(integer&&!Number.isInteger(number)))throw new Error('Invalid '+name);
  return number;
}
if(values.list||values.help) {
  console.log('node scripts/live-trials.mjs --batch NAME [--jobs 2] [--themes data-center,space] [--interview-only | --report-only] [--smoke] [--attempts 1] [--max-candidates N] [--timeout-seconds N] [--max-usd N]');
  for(const theme of themes)console.log(theme.id.padEnd(18),theme.title);
  process.exit();
}
if(!values.batch || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(values.batch))throw new Error('Choose a batch with --batch NAME (1–64 letters, digits, underscores or hyphens).');
const jobs=bounded('jobs',values.jobs,1,3),attemptLimit=bounded('attempts',values.attempts,1,20);
const ids=values.themes?.split(',').map(id=>id.trim()) || themes.map(t=>t.id);
const selected=[...new Set(ids)].map(id=>{const theme=themes.find(t=>t.id===id);if(!theme)throw new Error('Unknown theme '+id);return theme;});
const dashboard=new URL(values.dashboard);
if(dashboard.protocol!=='http:'||!['localhost','127.0.0.1'].includes(dashboard.hostname)||dashboard.username||dashboard.password)throw new Error('Use a local dashboard URL.');
const data=resolve(root,process.env.GVC_DATA_DIR||'.gvc'), batchDir=join(data,'trials',values.batch);
const settings=values.smoke?{branches:2,cycleLevels:1,outputs:1,maxCandidates:2}:{};
for(const [flag,key,max] of [['max-candidates','maxCandidates',10000],['timeout-seconds','timeoutSeconds',86400],['max-usd','maxUsd',100]]) {
  if(values[flag]!==undefined)settings[key]=bounded(flag,values[flag],0,max,key!=='maxUsd');
}
const expected=values.smoke?1:3;
const timestamp=()=>new Date().toISOString();
async function readJSON(file) {try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function writeJSON(file,record) {const temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(record,null,2)+'\n');await rename(temp,file);}
async function report() {
  const {writeGallery}=await import('../benchmarks/startup-themes/gallery.mjs');
  return writeGallery({batchDir,dashboard:dashboard.origin,batch:values.batch});
}
await mkdir(batchDir,{recursive:true});
if(values['report-only']){console.log(await report());process.exit();}
if(values['handoff-reviews']){
  const {handoffReviews}=await import('../benchmarks/startup-themes/handoff-reviews.mjs');
  await handoffReviews({selected,root,data,batchDir,batch:values.batch});process.exit();
}
if(values['restart-workers']){
  const {restartWorkers}=await import('../benchmarks/startup-themes/restart-workers.mjs');
  await restartWorkers({root,data,batchDir,batch:values.batch,selected});process.exit();
}
if(values['upgrade-at-wave']){
  if(values.themes||values['interview-only'])throw new Error('Upgrade the complete batch queue.');
  const {handoffAtWave}=await import('../benchmarks/startup-themes/restart-workers.mjs');
  await handoffAtWave({root,data,batchDir,batch:values.batch,selected});
}
const require=createRequire(import.meta.url);
let playwright,playwrightPath;
for(const name of [process.env.PLAYWRIGHT_MODULE,'playwright',join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)){
  try{playwrightPath=require.resolve(name);playwright=require(playwrightPath);break;}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}
}
if(!playwright)throw new Error('Install Playwright or set PLAYWRIGHT_MODULE to its package path.');
const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium',playwright.chromium.executablePath()].find(p=>p&&existsSync(p));
if(!chrome)throw new Error('Set CHROME_PATH to a Chromium executable.');
process.env.CHROME_PATH=chrome;
const abort=new AbortController();
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>abort.abort(new Error('Trial runner interrupted; restart with the same batch.')));
const browser=await playwright.chromium.launch({executablePath:chrome,headless:true});
const running=new Set();
async function worker(dir,session) {
  const descriptor=openSync(join(dir,'worker.log'),'a');
  let child;
  try {
    child=fork(join(root,'benchmarks/startup-themes/worker.mjs'),[],{cwd:root,env:{...process.env,GVC_DATA_DIR:data,GVC_SESSION_FILE:session},execArgv:[],stdio:['ignore',descriptor,descriptor,'ipc']});
  }finally{closeSync(descriptor);}
  running.add(child);
  child.once('exit',()=>running.delete(child));
  const origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Worker startup timed out.')),60000);
    child.once('message',m=>{clearTimeout(timer);resolve(m.origin);});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('Dashboard worker exited ('+code+'). See worker.log.'));});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
  });
  return {child,origin};
}
function log(theme,message){console.log(timestamp(),theme.id,message);}
async function execute(theme,number) {
  const dir=join(batchDir,theme.id,'attempt-'+number);
  await mkdir(dir,{recursive:true});
  const file=join(dir,'receipt.json'),lock=join(dir,'runner.lock');
  const existing=await readJSON(file);
  if(existing?.status==='passed' && existing.reviewDriver?.revision===await reviewRevision()) {
    const store=createStore(data),recorded=store.loadRun(existing.runId);
    const currentSelection=recorded?.outputIds.map(id=>recorded.nodes.find(n=>n.id===id)?.artifactKey || id) || [];
    if(recorded?.status==='complete' && currentSelection.length===existing.outputs.length && existing.outputs.every(out=>
      currentSelection.includes(out.artifactKey) && !store.loadArtifact(existing.runId,'outside-review-'+out.artifactKey)))return 'passed';
  }
  if(existing && (existing.status==='failed' && existing.runStatus!=='complete' && !existing.reviewInvalidated ||
      values['interview-only'] && existing.status==='interviewed'))return existing.status;
  try{await writeFile(lock,String(process.pid),{flag:'wx'});}catch(error){
    if(error.code!=='EEXIST')throw error;
    const pid=Number(await readFile(lock,'utf8'));
    if(!Number.isSafeInteger(pid)||pid<=0)throw new Error('Invalid worker lock '+lock);
    try{process.kill(pid,0);log(theme,'already running in another process');return 'busy';}
    catch(probe){if(probe.code!=='ESRCH')throw probe;}
    await unlink(lock);await writeFile(lock,String(process.pid),{flag:'wx'});
  }
  const receipt=existing || {theme:theme.id,title:theme.title,number,brief:theme.brief,createdAt:timestamp(),status:'started',mode:values.smoke?'smoke':'full',settings,operatorCalls:[],outputs:[]};
  receipt.reviewManager={protocol:'fresh-process-v1',pid:process.pid,startedAt:timestamp()};
  const save=async()=>{receipt.updatedAt=timestamp();await writeJSON(file,receipt);};
  let child,context;
  try{
    if(receipt.mode!==(values.smoke?'smoke':'full')||JSON.stringify(receipt.settings)!==JSON.stringify(settings))throw new Error('Resume with the original search settings, or choose a new batch.');
    await save();
    const session='session-trial-'+createHash('sha256').update(values.batch+'|'+theme.id+'|'+number).digest('hex').slice(0,20)+'.json';
    const launched=await worker(dir,session);child=launched.child;
    const origin=launched.origin;
    context=await browser.newContext({viewport:{width:1440,height:900}});
    const page=await context.newPage();
    const state=async()=>{const r=await page.request.get(origin+'/api/state');if(!r.ok())throw new Error('Worker state unavailable.');return r.json();};
    let {run,capabilities}=await state();
    if(!capabilities.live)throw new Error(capabilities.reason);
    if(run && (receipt.runId && receipt.runId!==run.id || !receipt.runId && run.interview?.id!==receipt.interviewId))throw new Error('Worker session and recorded interview disagree.');
    if(!run && receipt.runId)throw new Error('The recorded run is missing from its worker session.');
    if(!run){
      log(theme,receipt.interviewId?'resuming interview':'starting interview');
      run=await interviewAndLaunch({page,origin,theme,receipt,save,dir,settings,signal:abort.signal,interviewOnly:values['interview-only']});
      if(!run){receipt.status='interviewed';await save();log(theme,'interview ready to confirm');return receipt.status;}
    }
    delete receipt.lastError;receipt.runId=run.id;receipt.status='building';receipt.config=run.config;
    await save();log(theme,'run '+run.id);
    let last='';
    for(;;) {
      while(run.status==='running'){
        abort.signal.throwIfAborted();
        const summary=[run.status,run.nodes.length,run.nodes.filter(n=>n.eligible).length,run.outputIds.length].join('/');
        if(summary!==last){log(theme,summary);last=summary;await report();}
        await delay(5000,undefined,{signal:abort.signal});
        ({run}=await state());
      }
      receipt.runStatus=run.status;receipt.runMessage=run.message;receipt.cycles=run.cycles;receipt.runUsage=run.usage;receipt.status='checking';receipt.reviewInvalidated=Boolean(run.reviewInvalidated);await save();
      const selected=run.outputIds.map(id=>run.nodes.find(n=>n.id===id)?.artifactKey||id).join('|');
      let result;
      try {
        result=await runReviewProcess({signal:abort.signal,onProgress:message=>log(theme,message.text),
          request:{origin,dir,batchDir,batch:values.batch,dashboard:dashboard.origin,themeId:theme.id,runId:run.id,selection:selected,playwrightPath}});
      } finally {
        // Only the reviewer writes the receipt while it owns the browser test.
        // Preserve its checkpoints even when a provider or browser interrupts it.
        Object.assign(receipt,await readJSON(file));
      }
      // Independent reviewers can reproduce a defect while the held-out
      // browser is open. Re-read the current selection before any pass.
      ({run}=await state());
      if(result.stale)continue;
      const latest=run.outputIds.map(id=>run.nodes.find(n=>n.id===id)?.artifactKey || id).join('|');
      const rejected=result.failures.length || result.pairs.length || run.reviewInvalidated;
      if(!rejected && (run.status==='running' || latest!==result.selection))continue;
      if(rejected && (run.status==='complete' || run.reviewInvalidated) && run.config.cycleLevels) {
        const before=result.selection;
        const {submitReview}=await import('../benchmarks/startup-themes/final-review.mjs?review='+await reviewRevision());
        await submitReview(child,{runId:run.id,failures:result.failures,pairs:result.pairs},abort.signal);
        ({run}=await state());
        const changed=run.outputIds.map(id=>run.nodes.find(n=>n.id===id)?.artifactKey || id).join('|')!==before;
        if(run.status==='running'||run.status==='complete' && changed || ['stopped','blocked'].includes(run.status)) {
          receipt.status=run.status==='running'?'building':'checking';await save();continue;
        }
        throw new Error('The worker did not advance its independently rejected selection.');
      }
      const completeCycle=values.smoke||run.config.branches===2&&run.config.cycleLevels===3&&run.config.outputs===3;
      receipt.status=result.uncertain?'unverified':run.status==='complete' && completeCycle && result.accepted>=expected && !rejected?'passed':'failed';
      receipt.finishedAt=timestamp();await save();log(theme,receipt.status+' '+result.accepted+'/'+expected+' independently checked');
      break;
    }
    return receipt.status;
  } catch(error){
    if(abort.signal.aborted)throw error;
    if(child?.signalCode==='SIGTERM'){
      const records=await readFile(join(dir,'restarts.jsonl'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
      const requested=records.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).findLast(c=>c.previousPid===child.pid&&c.runId===receipt.runId);
      if(requested){error.plannedRestart=true;log(theme,'restoring planned server checkpoint');throw error;}
    }
    receipt.lastError=error.message;await save();log(theme,'could not finish: '+error.message);
    throw error;
  } finally {
    if(context)await context.close().catch(()=>{});
    if(child?.connected){
      if(abort.signal.aborted||receipt.status==='building')child.kill();
      else child.send('shutdown');
    }
    await unlink(lock).catch(()=>{});
  }
}
const failed=new Set();
try{
  let queue=[...selected];
  for(let n=1;n<=attemptLimit&&queue.length;n++){
    const retry=[];
    const results=await Promise.allSettled(Array.from({length:Math.min(jobs,queue.length)},async()=>{
      while(queue.length&&!abort.signal.aborted){
        const theme=queue.shift();
        try {
          let status;
          let recoveries=0;
          for(;;) {
            try {
              status=await execute(theme,n);
              if(status==='busy'){await delay(5000,undefined,{signal:abort.signal});continue;}
              break;
            }
            catch(error){
              if(abort.signal.aborted)throw error;
              if(!error.plannedRestart && ++recoveries>1)throw error;
              log(theme,'retrying the same saved attempt');
            }
          }
          if(status==='failed'){failed.add(theme.id);retry.push(theme);}
          else if(status==='unverified')failed.add(theme.id);
          else if(status==='passed')failed.delete(theme.id);
        }
        catch(error){failed.add(theme.id);if(abort.signal.aborted)throw error;}
      }
    }));
    const rejected=results.find(r=>r.status==='rejected');if(rejected)throw rejected.reason;
    queue=retry;
  }
}finally{
  for(const child of running)if(child.connected)child.kill();
  await browser.close();
  console.log(await report());
}
if(failed.size){console.error('Incomplete trials: '+[...failed].join(', '));process.exitCode=1;}
