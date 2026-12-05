import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runBrowserActions } from './generic-browser.mjs';
import { offlineRequirement,serveOfflineExport } from './offline-export.mjs';

const OPS = new Set(['click','fill','select','expectText','expectValue','reload','expectCount']);
const safePath = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 && value.isWellFormed() && value === value.normalize('NFC') && !/[\p{Cc}\p{Cf}<>#%:"\\|?*]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && Buffer.byteLength(part) <= 255 && !/^(?:\.git|git~[0-9]+|(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$))/i.test(part));
const bounded = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isAssertion = action => ['expectText','expectValue','expectCount'].includes(action?.op);

function browserActions(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 30 || !raw.some(isAssertion)) {
    throw new Error('Browser steps require bounded actions and an assertion.');
  }
  return raw.map(action => {
    if (!action || !OPS.has(action.op)) throw new Error('Invalid browser action.');
    const {op,selector,value,count} = action;
    if (op === 'reload') return {op};
    if (!bounded(selector,500)) throw new Error('Invalid selector.');
    if (op === 'expectCount') {
      if (!Number.isInteger(count) || count < 0 || count > 10000) throw new Error('Invalid expected count.');
      return {op,selector,count};
    }
    if (op === 'click') return {op,selector};
    if (typeof value !== 'string' || value.length > 2000) throw new Error('Invalid browser value.');
    return {op,selector,value};
  });
}

function browserStep(step) {
  if (!Object.hasOwn(step,'alternatives')) return {kind:'browser', actions:browserActions(step.actions)};
  if (Object.hasOwn(step,'actions') || !Array.isArray(step.alternatives) || step.alternatives.length < 2 || step.alternatives.length > 3) {
    throw new Error('Supply either one browser action sequence or two to three alternative paths.');
  }
  const alternatives = step.alternatives.map(browserActions);
  if (alternatives.reduce((sum,path) => sum + path.length,0) > 45 || new Set(alternatives.map(path => JSON.stringify(path))).size !== alternatives.length) {
    throw new Error('Alternative browser paths must be distinct and total at most 45 actions.');
  }
  const outcomes = alternatives.map(path => {
    const terminal = path.slice(path.findLastIndex(action => !isAssertion(action)) + 1);
    const interactive = path.some(action => ['click','select','fill'].includes(action.op));
    if (!terminal.length || terminal.some(a => a.op === 'expectText' && !a.value.trim()) ||
        (!interactive && terminal.every(a => a.op === 'expectCount' && a.count === 0))) {
      throw new Error('Each alternative path must end with observable assertions for the same outcome.');
    }
    return [interactive, terminal.map(a => [a.op, a.op === 'expectCount' ? a.count : a.value])];
  });
  if (!outcomes.every(outcome => isDeepStrictEqual(outcome,outcomes[0]))) {
    throw new Error('Alternative browser paths must verify the same final assertions and observed values.');
  }
  return {kind:'browser', alternatives};
}

export function validateVerificationPlan(plan, criteria) {
  if (criteria === undefined) {
    criteria = Array.isArray(plan?.criteria) ? plan.criteria.map(item => item?.name) : [];
    if (!criteria.length || criteria.length > 20 || criteria.some(name => !bounded(name,400) || name !== name.trim())) {
      throw new Error('The verification planner must derive one to twenty distinct, nonempty criteria from the brief.');
    }
  }
  if (!Array.isArray(criteria) || criteria.some(c=>!bounded(c,1000)) || new Set(criteria).size!==criteria.length) throw new Error('Criteria must be distinct nonempty strings.');
  if (!plan || !Array.isArray(plan.criteria) || plan.criteria.length!==criteria.length || (plan.contract!==undefined && (typeof plan.contract!=='string'||plan.contract.length>5000))) throw new Error('Plan must contain every criterion once.');
  const names = new Set();
  const entries = plan.criteria.map(item => {
    if (!item || !criteria.includes(item.name) || names.has(item.name) || !Array.isArray(item.steps) || item.steps.length>8) throw new Error('Invalid, duplicate, or unknown plan criterion.');
    names.add(item.name);
    const steps=item.steps.map(step=>{
      if (!step || typeof step!=='object') throw new Error('Invalid verification step.');
      if(step.kind==='walkthrough'){
        if (!bounded(step.task,1200)) throw new Error('Describe a concrete user task and the outcome to observe.');
        return {kind:'walkthrough',task:step.task};
      }
      if(step.kind==='file'){
        if(!safePath(step.path) || (step.contains!==undefined && !bounded(step.contains,2000))) throw new Error('Invalid file step.');
        return {kind:'file',path:step.path,...(step.contains!==undefined?{contains:step.contains}:{})};
      }
      if(step.kind==='cli'){
        if(!['node','python3'].includes(step.executable) || !safePath(step.path) || !['json','text'].includes(step.format) || typeof step.stdin!=='string' || step.stdin.length>16000 || typeof step.expected!=='string' || step.expected.length>16000) throw new Error('Invalid CLI step.');
        if(step.format==='json') { try { JSON.parse(step.expected); } catch { throw new Error('Expected CLI JSON must be valid.'); } }
        return {kind:'cli',executable:step.executable,path:step.path,stdin:step.stdin,expected:step.expected,format:step.format};
      }
      if(step.kind==='command'){
        if(!['node','python3','sh'].includes(step.executable) || !bounded(step.code,16000) || (step.stdin!==undefined && (typeof step.stdin!=='string'||step.stdin.length>16000))) throw new Error('Invalid command step.');
        return {kind:'command',executable:step.executable,code:step.code,...(step.stdin!==undefined?{stdin:step.stdin}:{})};
      }
      if(step.kind==='browser') return browserStep(step);
      throw new Error('Unknown verification step.');
    });
    return {name:item.name,steps};
  });
  return {criteria:criteria.map(name=>entries.find(e=>e.name===name)),...(plan.contract!==undefined?{contract:plan.contract}:{})};
}

function runProcess(command,args,{stdin='',signal,timeout=15000}={}) {
  return new Promise(resolve=>{
    if(signal?.aborted)return resolve({kind:'unverified',text:'Verification cancelled.'});
    let stdout=Buffer.alloc(0), stderr=Buffer.alloc(0), overflow=false, done=false, timedOut=false; const child=spawn(command,args,{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH||'/usr/bin:/bin',HOME:'/nonexistent'}});
    const finish=result=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(result);};
    const abort=()=>{child.kill('SIGKILL');finish({kind:'unverified',text:'Verification cancelled.'});};
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeout);
    signal?.addEventListener('abort',abort,{once:true});
    const collect=(old,chunk)=>{if(old.length+chunk.length>65536)overflow=true;return Buffer.concat([old,chunk]).subarray(0,65536);};child.stdout.on('data',chunk=>{stdout=collect(stdout,chunk);});child.stderr.on('data',chunk=>{stderr=collect(stderr,chunk);});
    child.on('error',e=>finish({kind:'unverified',text:`Cannot start isolated runner: ${e.message}`}));
    child.on('close',code=>finish(timedOut?{kind:'unverified',text:'Isolated command timed out.'}:overflow?{kind:'fail',text:'Isolated command exceeded the output limit.'}:{kind:code===0?'pass':[125,126,127,null].includes(code)?'unverified':'fail',stdout,stderr,text:`Isolated command exited ${code}.${stderr.length?' Stderr: '+stderr.toString('utf8').slice(0,1000):''}`}));
    child.stdin.on('error',()=>{});child.stdin.end(stdin);
  });
}

async function commandStep(step,files,signal) {
  const image=step.executable==='node'?(process.env.GVC_NODE_IMAGE||'node:22-bookworm-slim'):step.executable==='python3'?(process.env.GVC_PYTHON_IMAGE||'python:3.12-slim'):process.env.GVC_SHELL_IMAGE;
  if(!image) return {status:'unverified',detail:'Shell toolchain image is not configured by the operator.'};
  if(!/^[\w][\w./:@-]{0,199}$/.test(image))return {status:'unverified',detail:'Invalid isolated runner image.'};
  let dir;
  try {
    dir=await mkdtemp(join(tmpdir(),'gvc-verify-'));await chmod(dir,0o755);
    const project=join(dir,'project'),check=join(dir,'check');await mkdir(project,{mode:0o755});await mkdir(check,{mode:0o755});
    for(const f of files){const dest=join(project,f.path);await mkdir(dirname(dest),{recursive:true,mode:0o755});await writeFile(dest,f.content,{mode:0o444});}
    const script=step.executable==='node'?'test.cjs':step.executable==='python3'?'test.py':'test.sh';
    if(step.kind==='cli'&&!files.some(f=>f.path===step.path))return {status:'fail',detail:`CLI entry ${step.path} is missing.`};
    if(step.kind!=='cli') await writeFile(join(check,script),step.code,{mode:0o444});
    const imageCheck=await runProcess('docker',['image','inspect',image],{signal,timeout:5000});
    if(imageCheck.kind!=='pass') return {status:'unverified',detail:'Docker or the required local image is unavailable. '+imageCheck.text};
    const containerName=`gvc-verify-${randomUUID()}`;
    const result=await runProcess('docker',['run','--interactive','--name',containerName,'--pull=never','--rm','--network=none','--cap-drop=ALL','--security-opt=no-new-privileges','--read-only','--pids-limit=64','--memory=256m','--cpus=1','--user=65534:65534','--workdir=/project','--mount',`type=bind,src=${project},dst=/project,readonly`,...(step.kind==='cli'?[]:['--mount',`type=bind,src=${check},dst=/check,readonly`]),'--tmpfs','/tmp:rw,noexec,nosuid,size=16m','--tmpfs','/work:rw,exec,nosuid,mode=1777,size=64m',image,step.executable,step.kind==='cli'?`/project/${step.path}`:`/check/${script}`],{stdin:step.stdin,signal});
    if(result.kind === 'fail' && /cannot connect to the docker daemon|failed to connect to the docker API|docker: error response from daemon/i.test(result.text)) result.kind='unverified';
    await runProcess('docker',['rm','-f',containerName],{timeout:5000});
    if(step.kind==='cli' && result.kind==='pass') {
      let actual; try { actual=new TextDecoder('utf-8',{fatal:true}).decode(result.stdout); } catch { return {status:'fail',detail:'CLI stdout is not valid UTF-8.'}; }
      if(step.format==='json') {
        try { if(!isDeepStrictEqual(JSON.parse(actual),JSON.parse(step.expected))) return {status:'fail',detail:'CLI JSON output did not match the expected value.'}; }
        catch { return {status:'fail',detail:'CLI output was not valid JSON.'}; }
      } else if(actual.replace(/\r\n/g,'\n').replace(/\n+$/,'')!==step.expected.replace(/\r\n/g,'\n').replace(/\n+$/,'')) return {status:'fail',detail:'CLI text output did not match the expected value.'};
      return {status:'pass',detail:`CLI exited successfully and ${step.format} stdout matched the expected value.`};
    }
    return {status:result.kind,detail:result.text};
  } catch(error){return {status:'unverified',detail:`Isolated command could not start: ${error.message}`};}
  finally {if(dir)await rm(dir,{recursive:true,force:true}).catch(()=>{});}
}

function collectDiagnostics(target, rows) {
  for (const row of rows || []) {
    if (target.length >= 8) break;
    if (typeof row?.message !== 'string' || target.some(item=>item.message===row.message)) continue;
    target.push({phase:String(row.phase || 'browser').slice(0,200),message:row.message.slice(0,360)});
  }
}

async function checkBrowser(step, previewUrl, signal, probe) {
  if (!previewUrl) return {status:'unverified', detail:'Browser preview unavailable.'};
  if (step.actions) return probe(previewUrl,step.actions,signal);
  const deadline = AbortSignal.timeout(45000);
  const groupSignal = signal ? AbortSignal.any([signal,deadline]) : deadline;
  const observations = [], diagnostics = [];
  let unavailable = false;
  for (const [index,path] of step.alternatives.entries()) {
    if (groupSignal.aborted) return {status:'unverified', detail:[...observations,'Browser path verification interrupted.'].join(' '),diagnostics};
    // A probe starts a new Chromium profile, including fresh storage for this candidate.
    const pathSignal = AbortSignal.any([groupSignal,AbortSignal.timeout(20000)]);
    const result = await probe(previewUrl,path,pathSignal);
    collectDiagnostics(diagnostics,result.diagnostics);
    const label = 'Browser path '+(index+1)+' of '+step.alternatives.length;
    if (pathSignal.aborted) {
      unavailable = true;
      observations.push(label+' unverified. Verification interrupted.');
      continue;
    }
    observations.push(label+' '+result.status+'. '+result.detail);
    if (result.status === 'pass') return {...result, detail:observations.join(' '),diagnostics};
    if (result.status !== 'fail') unavailable = true;
  }
  return {status:unavailable?'unverified':'fail', detail:observations.join(' '),diagnostics};
}

export async function verifyProject({artifact,criteria,plan,previewUrl,signal,navigate}={}, {browserProbe=runBrowserActions}={}) {
  const validated=validateVerificationPlan(plan,criteria);
  if(!Array.isArray(artifact?.files)||artifact.files.length>200||artifact.files.some(f=>!safePath(f?.path)||typeof f.content!=='string')||new Set(artifact.files.map(f=>f.path)).size!==artifact.files.length||Buffer.byteLength(JSON.stringify(artifact.files))>2_000_000) throw new Error('Invalid candidate files.');
  const checks=[];const evidence=[];const layoutSnapshots=[];const diagnostics=[];
  const tasks=validated.criteria.flatMap(c=>c.steps.filter(s=>s.kind==='walkthrough').map(s=>({criterion:c.name,task:s.task})));
  let walkthrough=null;
  if (!tasks.length && artifact.runtime?.kind==='web' && previewUrl && navigate) {
    for (const item of validated.criteria) tasks.push({criterion:item.name,task:'Exercise this requirement in the running interface and observe the resulting state.'});
  }
  if (tasks.length && previewUrl && navigate) {
    walkthrough=await browserProbe(previewUrl,[],signal,observation=>navigate({...observation,tasks}));
    collectDiagnostics(diagnostics,walkthrough.diagnostics);
  }
  const offlineItems=artifact.runtime?.kind==='web' ? validated.criteria.filter(c=>offlineRequirement(c.name)) : [];
  let offline;
  if(offlineItems.length && navigate && !signal?.aborted){
    const names=offlineItems.map(item=>item.name);
    const offlineTasks=names.map(criterion=>({criterion,task:'Exercise this confirmed offline requirement through the exported interface. Show the actual result of a meaningful user action while disconnected.'}));
    let packed;
    try {
      packed=await serveOfflineExport(artifact,names);
      const requireReopen=names.some(name=>/reopen|reload|refresh|revisit|across (?:browser )?sessions/i.test(name)) ||
        !packed.preloaded && validated.criteria.some(c=>/persist|reopen|reload|refresh|across sessions/i.test(c.name));
      if(requireReopen)offlineTasks.push({task:'Save a uniquely named item, reload the disconnected app and find that same item with its changed value. Record the observable result.'});
      else if(packed.preloaded)offlineTasks.push({task:'Continue using the initially loaded app after disconnecting. Exercise an available action and inspect the changed state within this visit.'});
      offline=await browserProbe(packed.entry,[],signal,observation=>navigate({...observation,tasks:offlineTasks}),packed);
      collectDiagnostics(diagnostics,offline.diagnostics);
    } catch(error){offline={status:'unverified',detail:'Disconnected export check unavailable. '+error.message};}
    finally{if(packed)await packed.close();}
  }
  for(const item of validated.criteria){
    let status='pass';const details=[];
    if(!item.steps.length){status='unverified';details.push('No independent check was planned.');}
    for(const step of item.steps){
      let result;
      if(signal?.aborted) result={status:'unverified',detail:'Verification cancelled.'};
      else if(step.kind==='walkthrough') result=walkthrough?.history?.length ? walkthrough :
        {status:'unverified',detail:walkthrough?.detail || 'Browser walkthrough unavailable.'};
      else if(step.kind==='file'){
        // A path match alone cannot prove a behavioral criterion.
        if(!item.name.toLowerCase().includes(step.path.toLowerCase())) result={status:'unverified',detail:'File inspection is only evidence for an explicit file requirement.'};
        else {const file=artifact.files.find(f=>f.path===step.path);result=file && (step.contains===undefined||file.content.includes(step.contains))?{status:'pass',detail:`Inspected required file ${step.path}.`}:{status:'fail',detail:`Required file or expected content not found: ${step.path}.`};}
      } else if(step.kind==='command'||step.kind==='cli') result=await commandStep(step,artifact.files,signal);
      else result=await checkBrowser(step,previewUrl,signal,browserProbe);
      if (result.status==='pass' && Array.isArray(result.layoutSnapshots)) {
        for (const snapshot of result.layoutSnapshots) {
          if (layoutSnapshots.length===24) break;
          if (Array.isArray(snapshot) && snapshot.length && !layoutSnapshots.some(saved=>isDeepStrictEqual(saved,snapshot))) layoutSnapshots.push(snapshot);
        }
      }
      collectDiagnostics(diagnostics,result.diagnostics);
      details.push(result.detail);if(result.status==='fail')status='fail';else if(result.status==='unverified'&&status!=='fail')status='unverified';
    }
    if(offlineItems.includes(item)){
      details.push(offline?.detail || 'No disconnected browser observation was available.');
      if(!offline?.history?.length && status!=='fail')status=offline?.status==='fail'?'fail':'unverified';
    }
    const detail=details.join(' ');checks.push({name:item.name,status,detail});evidence.push(`${item.name}: ${status}. ${detail}`);
  }
  const walks=[walkthrough,offline].filter(w=>w?.history?.length);
  const screenshots=[], screenshotViews=[],log=[];
  for(const walk of walks){
    const offset=log.length;
    for(const {view,screen,actions} of walk.history)log.push({view:offset+view,...(walk===offline && {environment:'disconnected export'}),text:screen.text,controls:screen.controls,lowContrast:screen.lowContrast,actions});
    const images=walk.screenshots||[],count=Math.min(images.length,walks.length>1?3:6);
    for(let i=0;i<count;i++){
      const index=Math.round(i*(images.length-1)/Math.max(1,count-1));
      screenshots.push(images[index]);screenshotViews.push(offset+walk.screenshotViews[index]);
    }
    if(walk===offline)evidence.push('Disconnected export observations start at view '+(offset+1)+'. '+walk.detail);
  }
  if (log.length) {
    evidence.push('Recorded browser observations: '+JSON.stringify(log));
    evidence.push('Attached screenshots show views '+screenshotViews.join(', ')+'.');
  }
  if(diagnostics.length)evidence.push('Observed browser diagnostics: '+JSON.stringify(diagnostics));
  const interactionObserved=Boolean(walkthrough?.history?.slice(0,-1).some(view=>view.actions.some(action=>!action.result && action.op!=='reload')));
  return {checks,evidence:evidence.join('\n'),interactionObserved,hitTurnLimit:walkthrough?.hitTurnLimit===true,layoutSnapshots,diagnostics,screenshots,screenshotViews};
}
