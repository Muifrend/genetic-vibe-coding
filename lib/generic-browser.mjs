import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function runBrowserActions(previewUrl, actions, signal) {
  const chrome = process.env.CHROME_PATH ? (existsSync(process.env.CHROME_PATH) && process.env.CHROME_PATH) : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
  if (!chrome) return {status:'unverified', detail:'Chromium unavailable.'};
  let browser, profile;
  try {
    const url = new URL(previewUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Preview URL must be local HTTP(S).');
    profile = await mkdtemp(join(tmpdir(), 'gvc-browser-'));
    browser = spawn(chrome, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-pipe',`--user-data-dir=${profile}`,'about:blank'], {stdio:['ignore','ignore','pipe','pipe','pipe']});
    let seq=0, buffer='', stopped; const pending=new Map(), childSessions=new Map();
    const stop = error => { stopped=error; for (const p of pending.values()) {clearTimeout(p.timer);p.reject(error);} pending.clear(); };
    browser.on('error',stop); browser.on('exit',code=>stop(new Error(`Chromium exited (${code}).`))); browser.stderr.resume();
    browser.stdio[4].on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\0'))>=0){const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);let m;try{m=JSON.parse(raw);}catch{continue;}if(m.method==='Target.attachedToTarget' && m.params.targetInfo.type==='iframe') childSessions.set(m.params.targetInfo.targetId,m.params.sessionId); else if(m.method==='Target.detachedFromTarget') for(const [target,session] of childSessions) if(session===m.params.sessionId) childSessions.delete(target);const p=pending.get(m.id);if(!p)continue;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}});
    const abort=()=>stop(new Error('Browser check cancelled.'));signal?.addEventListener('abort',abort,{once:true});
    const cdp=(method,params={},sessionId)=>new Promise((resolve,reject)=>{if(stopped||signal?.aborted)return reject(stopped||new Error('Browser check cancelled.'));const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP timeout: ${method}`));},8000);pending.set(id,{resolve,reject,timer});browser.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0',error=>{if(error&&pending.has(id)){clearTimeout(timer);pending.delete(id);reject(error);}});});
    try {
      const {targetId}=await cdp('Target.createTarget',{url:'about:blank'});const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});await cdp('Page.enable',{},sessionId);await cdp('Runtime.enable',{},sessionId);await cdp('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true},sessionId);const nav=await cdp('Page.navigate',{url:previewUrl},sessionId);if(nav.errorText)throw new Error(nav.errorText);
      async function context(){
        for(let i=0;i<100;i++){
          try {const doc=await cdp('DOM.getDocument',{},sessionId);const node=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#candidate-frame'},sessionId);if(node.nodeId){const info=await cdp('DOM.describeNode',{nodeId:node.nodeId},sessionId);if(info.node.frameId){const frameSession=childSessions.get(info.node.frameId)||sessionId;const world=await cdp('Page.createIsolatedWorld',{frameId:info.node.frameId,worldName:'gvc-generic-verification'},frameSession);return {id:world.executionContextId,session:frameSession};}}}catch(e){if(signal?.aborted)throw e;}
          await delay(100);
        } throw new Error('Preview frame unavailable.');
      }
      let ctx=await context();
      async function evaluate(expression){const r=await cdp('Runtime.evaluate',{expression,contextId:ctx.id,awaitPromise:true,returnByValue:true},ctx.session);if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value;}
      async function wait(expression){const until=Date.now()+5000;let result;while(Date.now()<until){if(signal?.aborted)throw new Error('Browser check cancelled.');try{result=await evaluate(expression);if(result)return true;}catch{}await delay(100);}return false;}
      async function ready() {
        for (let i=0; i<100; i++) {
          if (signal?.aborted) throw new Error('Browser check cancelled.');
          try { if (await evaluate("document.readyState === 'complete' && document.documentElement.dataset.civicStoreReady === 'true'")) return; } catch { ctx=await context(); }
          await delay(100);
        }
        throw new Error('Candidate frame did not become ready.');
      }
      await ready();
      for (let i=0;i<actions.length;i++) {
        const a=actions[i];
        if(a.op==='reload'){await cdp('Page.reload',{},sessionId);await delay(300);ctx=await context();await ready();continue;}
        const sel=JSON.stringify(a.selector), value=JSON.stringify(a.value), count=JSON.stringify(a.count);
        if(a.op.startsWith('expect')){
          const expression=a.op==='expectCount'?`document.querySelectorAll(${sel}).length === ${count}`:a.op==='expectText'?`!!document.querySelector(${sel}) && document.querySelector(${sel}).textContent.includes(${value})`:`!!document.querySelector(${sel}) && document.querySelector(${sel}).value === ${value}`;
          if(!await wait(expression))return {status:'fail',detail:`Browser assertion ${i+1} (${a.op} ${a.selector}) was not satisfied.`};
        } else {
          if(!await wait(`!!document.querySelector(${sel})`))return {status:'fail',detail:`Browser action ${i+1}: ${a.selector} was not found.`};
          await evaluate(`(() => {const e=document.querySelector(${sel});${a.op==='click'?'e.click();':`e.value=${value};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));`}return true})()`);
        }
      }
      return {status:'pass',detail:`Browser completed ${actions.length} planned actions and assertions in the candidate frame.`};
    } finally {signal?.removeEventListener('abort',abort);}
  } catch(error){return {status:'unverified',detail:`Browser probe unavailable or interrupted: ${error.message}`};}
  finally {browser?.kill('SIGTERM');if(profile)await rm(profile,{recursive:true,force:true}).catch(()=>{});}
}
