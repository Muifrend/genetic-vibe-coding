import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runBrowserActions } from './generic-browser.mjs';

const OPS = new Set(['click','fill','select','expectText','expectValue','reload','expectCount']);
const safePath = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 && value.isWellFormed() && value === value.normalize('NFC') && !/[\p{Cc}\p{Cf}<>#%:"\\|?*]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && Buffer.byteLength(part) <= 255 && !/^(?:\.git|git~[0-9]+|(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$))/i.test(part));
const bounded = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

export function validateVerificationPlan(plan, criteria) {
  if (!Array.isArray(criteria) || criteria.some(c=>!bounded(c,1000)) || new Set(criteria).size!==criteria.length) throw new Error('Criteria must be distinct nonempty strings.');
  if (!plan || !Array.isArray(plan.criteria) || plan.criteria.length!==criteria.length || (plan.contract!==undefined && (typeof plan.contract!=='string'||plan.contract.length>5000))) throw new Error('Plan must contain every criterion once.');
  const names = new Set();
  const entries = plan.criteria.map(item => {
    if (!item || !criteria.includes(item.name) || names.has(item.name) || !Array.isArray(item.steps) || item.steps.length>8) throw new Error('Invalid, duplicate, or unknown plan criterion.');
    names.add(item.name);
    const steps=item.steps.map(step=>{
      if (!step || typeof step!=='object') throw new Error('Invalid verification step.');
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
      if(step.kind==='browser'){
        if(!Array.isArray(step.actions)||step.actions.length<1||step.actions.length>30||!step.actions.some(a=>['expectText','expectValue','expectCount'].includes(a?.op))) throw new Error('Browser steps require bounded actions and an assertion.');
        const actions=step.actions.map(a=>{
          if(!a || !OPS.has(a.op)) throw new Error('Invalid browser action.');
          if(a.op==='reload') return {op:a.op};
          if(!bounded(a.selector,500)) throw new Error('Invalid selector.');
          if(['fill','select','expectText','expectValue'].includes(a.op) && (typeof a.value!=='string'||a.value.length>2000)) throw new Error('Invalid browser value.');
          if(a.op==='expectCount' && (!Number.isInteger(a.count)||a.count<0||a.count>10000)) throw new Error('Invalid expected count.');
          return {op:a.op,selector:a.selector,...(['fill','select','expectText','expectValue'].includes(a.op)?{value:a.value}:{}),...(a.op==='expectCount'?{count:a.count}:{})};
        });
        return {kind:'browser',actions};
      }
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

export async function verifyProject({artifact,criteria,plan,previewUrl,signal}={}) {
  const validated=validateVerificationPlan(plan,criteria);
  if(!Array.isArray(artifact?.files)||artifact.files.length>200||artifact.files.some(f=>!safePath(f?.path)||typeof f.content!=='string')||new Set(artifact.files.map(f=>f.path)).size!==artifact.files.length||Buffer.byteLength(JSON.stringify(artifact.files))>2_000_000) throw new Error('Invalid candidate files.');
  const checks=[];const evidence=[];
  for(const item of validated.criteria){
    let status='pass';const details=[];
    if(!item.steps.length){status='unverified';details.push('No independent check was planned.');}
    for(const step of item.steps){
      let result;
      if(signal?.aborted) result={status:'unverified',detail:'Verification cancelled.'};
      else if(step.kind==='file'){
        // A path match alone cannot prove a behavioral criterion.
        if(!item.name.toLowerCase().includes(step.path.toLowerCase())) result={status:'unverified',detail:'File inspection is only evidence for an explicit file requirement.'};
        else {const file=artifact.files.find(f=>f.path===step.path);result=file && (step.contains===undefined||file.content.includes(step.contains))?{status:'pass',detail:`Inspected required file ${step.path}.`}:{status:'fail',detail:`Required file or expected content not found: ${step.path}.`};}
      } else if(step.kind==='command'||step.kind==='cli') result=await commandStep(step,artifact.files,signal);
      else if(!previewUrl) result={status:'unverified',detail:'Browser preview unavailable.'};
      else result=await runBrowserActions(previewUrl,step.actions,signal);
      details.push(result.detail);if(result.status==='fail')status='fail';else if(result.status==='unverified'&&status!=='fail')status='unverified';
    }
    const detail=details.join(' ');checks.push({name:item.name,status,detail});evidence.push(`${item.name}: ${status}. ${detail}`);
  }
  return {checks,evidence:evidence.join('\n')};
}
