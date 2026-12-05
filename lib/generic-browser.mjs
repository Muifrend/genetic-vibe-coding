import { walkPreview } from './walkthrough.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Evaluated inside Chromium's isolated world. Coarse positions capture the
// arrangement of controls without retaining user text or counting theme changes.
function visibleLayout() {
  const roles = 'main,nav,aside,header,footer,form,fieldset,table,ul,ol,article,section,h1,h2,button,a,input,textarea,select,canvas,video,img,dialog,details';
  const elements = document.querySelectorAll(roles + ',[role]');
  const roleNames = new Set((roles + ',banner,complementary,navigation,tab,tabpanel,tablist,dialog,menu,menuitem,listbox,grid,tree,toolbar,searchbox,slider,checkbox,switch').split(','));
  const features = new Set();
  const quantize = value => Math.round(16 * value);
  for (let i = 0; i < Math.min(elements.length, 2500) && features.size < 128; i++) {
    const element = elements[i];
    const bounds = element.getBoundingClientRect();
    const left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
    const top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
    if (right - left < 4 || bottom - top < 4 || element.closest('[hidden],[aria-hidden="true"]')) continue;
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || Number(style.opacity) === 0) continue;
    let role = element.getAttribute('role');
    if (!roleNames.has(role)) role = element.localName;
    if (!roleNames.has(role)) continue;
    if (role === 'input') role += ':' + element.type;
    const box = [left / innerWidth, top / innerHeight, (right-left) / innerWidth, (bottom-top) / innerHeight];
    features.add(role + '|' + box.map(quantize).join(','));
  }
  return [...features].sort();
}

export async function runBrowserActions(previewUrl, actions, signal, navigate, offlineExport) {
  const chrome = process.env.CHROME_PATH ? (existsSync(process.env.CHROME_PATH) && process.env.CHROME_PATH) : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
  if (!chrome) return {status:'unverified', detail:'Chromium unavailable.'};
  let browser, profile, phase='opening screen';
  const diagnostics=[];
  function record(event) {
    let text;
    if (event.method==='Runtime.exceptionThrown') {
      const details=event.params.exceptionDetails;
      text=details.exception?.description || details.text;
    } else if (event.method==='Log.entryAdded') {
      const entry=event.params.entry;
      if (entry.source==='security' || entry.level==='error') text=entry.text;
    } else if (event.method==='Runtime.consoleAPICalled' && event.params.type==='error') {
      text=event.params.args.slice(0,3).map(a=>a.description || a.value).filter(v=>typeof v==='string').join(' ');
    }
    if (typeof text!=='string') return;
    const message=text.split('\n',1)[0].trim().slice(0,360);
    if (message && diagnostics.length<8 && !diagnostics.some(row=>row.message===message)) diagnostics.push({phase,message});
  }
  try {
    const url = new URL(previewUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Preview URL must be local HTTP(S).');
    profile = await mkdtemp(join(tmpdir(), 'gvc-browser-'));
    const isolation=offlineExport ? ['--proxy-server='+offlineExport.origin,'--proxy-bypass-list=<-loopback>','--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] : [];
    browser = spawn(chrome, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-pipe',...isolation,`--user-data-dir=${profile}`,'about:blank'], {stdio:['ignore','ignore','pipe','pipe','pipe']});
    let seq=0, buffer='', stopped; const pending=new Map(), childSessions=new Map();
    const stop = error => { stopped=error; for (const p of pending.values()) {clearTimeout(p.timer);p.reject(error);} pending.clear(); };
    browser.on('error',stop); browser.on('exit',code=>stop(new Error(`Chromium exited (${code}).`))); browser.stderr.resume();
    browser.stdio[4].on('data',chunk=>{
      buffer+=chunk;
      let end;
      while((end=buffer.indexOf('\0'))>=0) {
        const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);
        let event;
        try {event=JSON.parse(raw);} catch {continue;}
        if(event.method==='Target.attachedToTarget') {
          const session=event.params.sessionId;
          const enable=event.params.targetInfo.type==='iframe';
          if(enable)childSessions.set(event.params.targetInfo.targetId,session);
          // A fresh out-of-process frame must register error reporting before
          // its startup JavaScript runs. Resume every auto-attached target.
          const ready=enable ? Promise.all([cdp('Runtime.enable',{},session),cdp('Log.enable',{},session)]) : Promise.resolve();
          ready.catch(()=>{}).then(()=>{
            if(event.params.waitingForDebugger)return cdp('Runtime.runIfWaitingForDebugger',{},session);
          }).catch(()=>{});
        } else if(event.method==='Target.detachedFromTarget') {
          for(const [target,session] of childSessions) if(session===event.params.sessionId) childSessions.delete(target);
        }
        record(event);
        const request=pending.get(event.id);
        if(!request)continue;
        pending.delete(event.id);clearTimeout(request.timer);
        if(event.error)request.reject(new Error(event.error.message));
        else request.resolve(event.result);
      }
    });
    const abort=()=>stop(new Error('Browser check cancelled.'));signal?.addEventListener('abort',abort,{once:true});
    const cdp=(method,params={},sessionId)=>new Promise((resolve,reject)=>{if(stopped||signal?.aborted)return reject(stopped||new Error('Browser check cancelled.'));const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP timeout: ${method}`));},8000);pending.set(id,{resolve,reject,timer});browser.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0',error=>{if(error&&pending.has(id)){clearTimeout(timer);pending.delete(id);reject(error);}});});
    try {
      const {targetId}=await cdp('Target.createTarget',{url:'about:blank'});const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});await cdp('Page.enable',{},sessionId);await cdp('Runtime.enable',{},sessionId);await cdp('Log.enable',{},sessionId);await cdp('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true},sessionId);
      await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false},sessionId);
      const networkDown={offline:true,latency:0,downloadThroughput:0,uploadThroughput:0};
      if(offlineExport && !offlineExport.preloaded) {
        // The package remains reachable on loopback in a disconnected office.
        // Every other destination is denied by the process-wide proxy.
        await cdp('Network.overrideNetworkState',networkDown,sessionId);
      }
      const nav=await cdp('Page.navigate',{url:previewUrl},sessionId);if(nav.errorText)throw new Error(nav.errorText);
      async function context(){
        if(offlineExport) {
          const {frameTree}=await cdp('Page.getFrameTree',{},sessionId);
          const {executionContextId}=await cdp('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'gvc-export-verification'},sessionId);
          return {id:executionContextId,session:sessionId};
        }
        for(let i=0;i<100;i++){
          try {const doc=await cdp('DOM.getDocument',{},sessionId);const node=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#candidate-frame'},sessionId);if(node.nodeId){const info=await cdp('DOM.describeNode',{nodeId:node.nodeId},sessionId);if(info.node.frameId){const frameSession=childSessions.get(info.node.frameId)||sessionId;const world=await cdp('Page.createIsolatedWorld',{frameId:info.node.frameId,worldName:'gvc-generic-verification'},frameSession);return {id:world.executionContextId,session:frameSession};}}}catch(e){if(signal?.aborted)throw e;}
          await delay(100);
        } throw new Error('Preview frame unavailable.');
      }
      let ctx=await context();
      async function evaluate(expression){const r=await cdp('Runtime.evaluate',{expression,contextId:ctx.id,awaitPromise:true,returnByValue:true},ctx.session);if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value;}
      async function wait(expression){const until=Date.now()+5000;let result;while(Date.now()<until){if(signal?.aborted)throw new Error('Browser check cancelled.');try{result=await evaluate(expression);if(result)return true;}catch{}await delay(100);}return false;}
      async function ready() {
        const test=offlineExport ? "document.readyState==='complete' && location.origin==="+JSON.stringify(offlineExport.origin) :
          "document.readyState === 'complete' && document.documentElement.dataset.civicStoreReady === 'true'";
        for (let i=0; i<100; i++) {
          if (signal?.aborted) throw new Error('Browser check cancelled.');
          try { if (await evaluate(test)) return; } catch { ctx=await context(); }
          await delay(100);
        }
        throw new Error('Candidate frame did not become ready.');
      }
      await ready();
      if(offlineExport?.preloaded) {
        // Let the initially connected app finish installing any local worker.
        await evaluate("Promise.race([navigator.serviceWorker.ready.catch(()=>null),new Promise(r=>setTimeout(r,2000))]).then(()=>true)").catch(()=>{});
        offlineExport.disconnect();
        await cdp('Network.emulateNetworkConditions',networkDown,sessionId);
      }
      async function attestOffline(){
        if (offlineExport && !await evaluate('navigator.onLine===false && location.origin==='+JSON.stringify(offlineExport.origin))) throw new Error('Could not verify the exported document and disconnected browser state.');
      }
      await attestOffline();
      const captureLayout = () => evaluate('(' + visibleLayout.toString() + ')()').catch(() => []);
      async function reload() {
        await cdp('Page.reload',{},sessionId);
        await delay(300);
        ctx=await context();
        await ready();
        await attestOffline();
      }
      if (navigate) {
        async function observedNavigate(observation) {
          const batch=await navigate(observation);
          const actions=batch.map(action=> action.op==='drag' ?
            ['drag',observation.screen.dragSources?.[action.sourceId]?.label,'to',observation.screen.dropTargets?.[action.targetId]?.label].join(' ') :
            [action.op,observation.screen.controls[action.id]?.label].filter(Boolean).join(' '));
          phase=('view '+(observation.history.length+1)+' · '+actions.join(', ')).slice(0,200);
          return batch;
        }
        const result=await walkPreview({evaluate,send:(method,params)=>cdp(method,params,sessionId),captureLayout,navigate:observedNavigate,reload,signal});
        if(offlineExport){
          await attestOffline();
          const reopens=result.history.flatMap(row=>row.actions).filter(a=>a.op==='reload').length;
          result.detail='Browser recorded the exported app with navigator.onLine=false and all non-package network destinations denied. '+
            (offlineExport.preloaded?'The app was loaded before disconnection. Subsequent HTTP requests to the package server were also disabled.':'The exported files were served on loopback with the wide-area network already disconnected at initial open.')+
            ' Recorded '+reopens+' reload action(s). The judge must verify the requested behavior from the observed screens.';
        }
        return {...result,diagnostics};
      }
      const firstLayout = await captureLayout();
      for (let i=0;i<actions.length;i++) {
        const a=actions[i];
        phase=('browser action '+(i+1)+' · '+a.op+' '+(a.selector || '')).slice(0,200);
        if(a.op==='reload'){await reload();continue;}
        const sel=JSON.stringify(a.selector), value=JSON.stringify(a.value), count=JSON.stringify(a.count);
        if(a.op.startsWith('expect')){
          const expression=a.op==='expectCount'?`document.querySelectorAll(${sel}).length === ${count}`:a.op==='expectText'?`document.querySelector(${sel})?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && document.querySelector(${sel}).innerText.includes(${value})`:`!!document.querySelector(${sel}) && document.querySelector(${sel}).value === ${value}`;
          if(!await wait(expression))return {status:'fail',detail:`Browser assertion ${i+1} (${a.op} ${a.selector}) was not satisfied.`,diagnostics};
        } else {
          if(!await wait(`document.querySelector(${sel})?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && !document.querySelector(${sel}).matches(":disabled,[aria-disabled=true]")`))return {status:'fail',detail:`Browser action ${i+1}: ${a.selector} was not found.`,diagnostics};
          await evaluate(`(() => {const e=document.querySelector(${sel});${a.op==='click'?'e.click();':`e.value=${value};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));`}return true})()`);
        }
      }
      const lastLayout = await captureLayout();
      return {status:'pass',detail:`Browser completed ${actions.length} planned actions and assertions in the candidate frame.`,layoutSnapshots:[firstLayout,lastLayout].filter(items => items?.length),diagnostics};
    } finally {signal?.removeEventListener('abort',abort);}
  } catch(error){return {status:'unverified',detail:`Browser probe unavailable or interrupted: ${error.message}`,diagnostics};}
  finally {browser?.kill('SIGTERM');if(profile)await rm(profile,{recursive:true,force:true}).catch(()=>{});}
}
