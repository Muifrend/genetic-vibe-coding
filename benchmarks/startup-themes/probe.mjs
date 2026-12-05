import {readDragSurface,dragCoordinates,dispatchDrag} from '../../lib/drag-surface.mjs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {sourceModels} from '../../public/model-identity.js';
import {heldoutSteps,observedContradiction} from './themes.mjs';
import { compareInterfaces, judgeCandidate, navigatePreview, RetryableProviderError } from '../../lib/providers.mjs';

const controls='button, input:not([type=hidden]):not([type=file]):not([type=password]), textarea, select, a[href], summary, [aria-expanded], tr[tabindex], [role="row"][tabindex], [role="button"], [role="tab"], [role="option"], [contenteditable="true"]';

// Return only visible DOM evidence. Typed text inside editable controls does not
// establish that the app saved a record. Keep evidence near the fixture name so
// status badges on unrelated seed rows cannot satisfy the workflow.
function observe({selector,key,reveal}) {
  const visible=el=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.getClientRects().length && !el.closest('[inert],[aria-hidden="true"]');
  const candidates=[...document.querySelectorAll(selector)].map((el,index)=>({el,index})).filter(({el})=>visible(el)&&!el.matches(':disabled,[aria-disabled="true"]')).slice(0,120);
  const controls=candidates.map(({el,index},id)=>({
    id,index,type:el.getAttribute('role')||el.type||el.localName,
    label:(el.getAttribute('aria-label')||[...(el.labels||[])].map(l=>l.innerText).join(' ')||el.innerText||(el.matches('input[type=checkbox],input[type=radio]')&&el.nextSibling?.nodeType===Node.TEXT_NODE?el.nextSibling.textContent.trim():'')||el.placeholder||el.name||el.title||el.id||el.value||'').trim().slice(0,170),
    value:String(el.value??'').slice(0,130),
    ...(el.matches('input[type=checkbox],input[type=radio]')?{checked:el.checked}:{}),
    ...(el.hasAttribute('aria-pressed')?{pressed:el.getAttribute('aria-pressed')}:{}),
    ...(el.hasAttribute('aria-selected')?{selected:el.getAttribute('aria-selected')}:{}),
    ...(el.hasAttribute('aria-expanded')?{expanded:el.getAttribute('aria-expanded')}:{}),
    ...(el.options?{options:[...el.options].slice(0,60).map(o=>[o.value,o.text])}:{})
  }));
  const textNodes=[];
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let n=walker.nextNode();n;n=walker.nextNode()){
    const el=n.parentElement,value=n.textContent.trim();
    if(!el||!value||el.closest('script,style,select,textarea,input,[contenteditable=true],template,noscript')||!visible(el))continue;
    const interactive=el.closest('button,[role="button"],label,[role="option"]');
    if(interactive&&!value.toLowerCase().includes(key.toLowerCase()))continue;
    textNodes.push({el,value});
  }
  const matches=textNodes.filter(n=>n.value.toLowerCase().includes(key.toLowerCase())).slice(0,8);
  const scopes=[];
  for(const match of matches){
    for(let p=match.el;p&&p!==document.body;p=p.parentElement){
      let text=textNodes.filter(n=>p.contains(n.el)).map(n=>n.value).join(' ').replace(/\s+/g,' ');
      if(p.matches('tr,[role=row]')){
        const table=p.closest('table,[role=table],[role=grid]');
        const headers=[...table?.querySelectorAll('thead tr:last-child th,[role=columnheader]')||[]];
        const cells=[...p.querySelectorAll(':scope > td,:scope > [role=cell],:scope > [role=gridcell]')];
        for(const [index,cell] of cells.entries()){
          const label=cell.getAttribute('data-label') || headers[index]?.innerText?.trim();
          const check=cell.querySelector('input[type=checkbox],[role=checkbox]');
          const positive=check ? visible(check) && (check.checked || check.getAttribute('aria-checked')==='true') : /^(?:yes|true|✓|✔)$/i.test(cell.innerText.trim());
          if(label && positive)text+=' '+label+': yes';
        }
      }
      if(text.length>950)break;
      if(!scopes.includes(text))scopes.push(text);
      // Stop at an identified record boundary, never at a table/list of records.
      if(p.matches('tr,li,article,[role=row],[role=listitem]')||p.parentElement?.matches('tbody,ol,ul,[role=list],[role=grid]'))break;
      const siblings=[...(p.parentElement?.children||[])].filter(e=>e!==p && e.localName===p.localName && p.className && typeof p.className==='string'&&e.className===p.className);
      if(siblings.length && text.length>key.length+6)break;
    }
  }
  // An editable worksheet may display the record name and saved fields only in
  // inputs. Bind values to one structural row before submitting them as evidence.
  const fieldGroups=[];
  const identities=candidates.filter(({el})=>el.matches('input:not([type=search]), textarea') && String(el.value).toLowerCase()===key.toLowerCase() &&
    !/search|filter|look up/i.test(el.getAttribute('aria-label')||el.placeholder||el.name||''));
  for(const {el} of identities){
    let row=el.parentElement;
    while(row && row!==document.body){
      const fields=[...row.querySelectorAll('input:not([type=hidden]),textarea,select')].filter(visible);
      const siblings=[...(row.parentElement?.children||[])].filter(other=>other!==row && other.localName===row.localName);
      const repeated=siblings.some(other=>[...row.classList].some(token=>other.classList.contains(token)));
      if(fields.length>=2 && (row.matches('tr,li,article,[role=row],[role=listitem]')||repeated)){
        fieldGroups.push({record:key,text:row.innerText.slice(0,650),fields:fields.slice(0,20).map(field=>({
          label:field.getAttribute('aria-label') || [...(field.labels||[])].map(l=>l.innerText).join(' ') || field.placeholder || field.name,
          value:String(field.value).slice(0,160),...(field.type==='checkbox'&&{checked:field.checked})
        }))});
        if(reveal)row.scrollIntoView({block:'center',behavior:'instant'});
        break;
      }
      row=row.parentElement;
    }
  }
  if(reveal && !fieldGroups.length && matches.length)matches[0].el.scrollIntoView({block:'center',behavior:'instant'});
  return {text:document.body.innerText.slice(0,9500),controls,scopes,fieldGroups};
}

async function askProvider(fn,args) {
  try{return await fn(args);}
  catch(error){
    if(!(error instanceof RetryableProviderError))throw error;
    await delay(error.delayMs||1000,undefined,{signal:args.signal});
    return fn({...args,correction:error.correction});
  }
}

function sample(rows,limit) {
  const count=Math.min(rows.length,limit);
  return Array.from({length:count},(_,i)=>rows[Math.round(i*(rows.length-1)/Math.max(1,count-1))]);
}

function readOnlyAction(action,control) {
  if(action.op==='reload')return true;
  if(action.op==='drag' || !control)return false;
  const label=control.label || '';
  if(action.op==='fill')return control.type==='search' || /search|find|filter|look up/i.test(label);
  if(action.op==='select')return /view|filter|search|choose (?:mission|project)|sort/i.test(label);
  return !['checkbox','radio','switch'].includes(control.type) &&
    !/^(?:save|submit|delete|remove|discard|clear\b|×$|create|add\b|approve|mark\b|revoke|withdraw|activate|use as|set as|publish|resolve|complete\b|order\b|update\b|confirm|select for publication|toggle)/i.test(label);
}

async function driveAction({page,frame,screen,drag,action,readOnly,appFrame,record}) {
  const control=screen.controls[action.id];
  const entry={op:action.op,label:action.op==='drag' ? drag.dragSources[action.sourceId]?.label : control?.label,
    ...(action.op==='drag' && {target:drag.dropTargets[action.targetId]?.label}),...(action.value!==undefined && {value:action.value})};
  record.actions.push(entry);
  try {
    if(readOnly && !readOnlyAction(action,control))throw new Error('This observation only allows viewing, navigation or search.');
    if(action.op==='reload'){await page.reload();return await appFrame();}
    if(action.op==='drag'){
      const points=await frame.evaluate(dragCoordinates,action),handle=await frame.frameElement(),box=await handle.boundingBox();
      await handle.dispose();
      if(!points || !box)throw new Error('Drag source or destination unavailable.');
      await dispatchDrag(points,async(type,point)=>{
        if(type==='mouseMoved')await page.mouse.move(box.x+point.x,box.y+point.y);
        else if(type==='mousePressed')await page.mouse.down();
        else await page.mouse.up();
      });
    }else{
      if(!control)throw new Error('The numbered control disappeared.');
      const target=frame.locator(controls).nth(control.index);
      if(action.op==='fill')await target.fill(action.value,{timeout:2200});
      else if(action.op==='select')await target.selectOption(action.value,{timeout:2200});
      else await target.click({timeout:2200});
    }
  }catch(error){entry.result=error.message.split('\n',1)[0];}
  return frame;
}

async function assessStage({run,step,previous,history,images,signal,onUsage}) {
  const name=step.expect;
  const moments=sample(images,4);
  const evidence={
    previousStageEvidence:previous?.observed,
    exercisedTask:step.task,
    reviewInstruction:'Verify this stage on the same record. A control offering an action, a typed value without a committed record, or a claim in page copy is insufficient. If an unrelated edit, deletion and re-addition, or other workaround is required to correct a stale result, mark the requested transition fail. Cite record names and states. '+(step.reopen?'This is the persistence stage. Require actual post-reload readback of the requested values. A visible field value in an identified saved record after reload is direct browser evidence.':'Assess the transition in this browser visit. Persistence, when requested by the brief, has a separate stage with an actual host-performed reload.'),
    orderedScreenshotViews:moments.map(frame=>frame.view),
    reopened:history.some(row=>row.reopened),
    observedSteps:sample(history,9).map(row=>({view:row.view,text:row.text.slice(0,1900),controls:row.controls?.slice(0,24),
      recordScopes:row.scopes?.slice(-2).map(scope=>scope.slice(0,700)),fieldGroups:row.fieldGroups,actions:row.actions})),
  };
  const result=await askProvider(judgeCandidate,{brief:'This is an independent held-out observation of the confirmed browser workflow. '+run.brief.slice(0,4000),
    criteria:[name],verificationPlan:{criteria:[{name,steps:[{kind:'walkthrough',task:step.task}]}]},
    checks:[{name,status:'pass',detail:'Fresh browser actions and resulting views were recorded. Decide from the observations whether the requested outcome was actually shown.'}],
    browserEvidence:JSON.stringify(evidence),screenshots:moments.map(frame=>frame.image.toString('base64')),signal,onUsage});
  return result.criteria[0];
}

export async function checkOutput({theme,node,run,origin,dir,browser,signal,driverRevision}) {
  const id=node.id,artifactKey=node.artifactKey || id;
  const attempt=node.iterations?.find(row=>row.artifactKey===artifactKey)?.attempt;
  if(artifactKey!==id && !Number.isInteger(attempt))throw new Error('Missing reviewed source version for '+id);
  const versionBase='/api/runs/'+encodeURIComponent(run.id)+'/nodes/'+encodeURIComponent(id)+(attempt?'/versions/'+attempt:'');
  const outputDir=join(dir,id),versionRoot=join(outputDir,artifactKey);
  await mkdir(versionRoot,{recursive:true});
  const versionDir=await mkdtemp(join(versionRoot,'review-'));
  const relativeDir=artifactKey+'/'+versionDir.split('/').at(-1);
  const key='Juniper '+createHash('sha256').update(run.id+'/'+artifactKey).digest('hex').slice(0,6).toUpperCase();
  const steps=heldoutSteps(theme,run,key);
  const stages=steps.map(s=>s.task),history=[],usage=[],frames=[],proof=[],stageVerdicts=[];
  const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>{if(errors.length<25)errors.push(error.message.slice(0,800));});
  let status='unverified',reason='The held-out workflow remains unverified.';
  const capture=async(name,image,view)=>{
    const file=relativeDir+'/'+name+'.jpg';
    await writeFile(join(outputDir,file),image);
    if(!frames.some(frame=>frame.view===view))frames.push({file,view});
  };
  async function appFrame(){
    const handle=await page.locator('#candidate-frame').elementHandle(),frame=await handle.contentFrame();
    await handle.dispose();
    if(!frame)throw new Error('The preview is missing its application frame.');
    await frame.waitForFunction(()=>document.documentElement.dataset.civicStoreReady==='true',undefined,{timeout:12000});
    return frame;
  }
  try{
    const response=await page.goto(origin+versionBase+'/preview');
    if(!response?.ok() || response.headers()['x-candidate-scope']!==run.id+':'+artifactKey)throw new Error('Could not open the exact held-out source version '+artifactKey+'.');
    let frame=await appFrame();
    const onUsage=item=>usage.push(item);
    for(const [index,step] of steps.entries()){
      if(step.reopen){await page.reload();frame=await appFrame();}
      const images=[],turns=[],seen=new Map();
      let didAct=false,retryAdvice='';
      for(let turn=0;turn<19;turn++){
        signal.throwIfAborted();
        const screen=await frame.evaluate(observe,{selector:controls,key,reveal:step.reopen && !turn});
        const drag=await frame.evaluate(readDragSurface);
        const view=history.length+1;
        const record={view,stage:index+1,text:screen.text,scopes:screen.scopes.slice(0,8),fieldGroups:screen.fieldGroups,controls:screen.controls.slice(0,60).map(c=>({
          type:c.type,label:c.label,value:c.value,checked:c.checked,pressed:c.pressed,selected:c.selected})),actions:[]};
        if(!turn && step.reopen)record.reopened=true;
        history.push(record);turns.push(record);
        const image=await page.screenshot({type:'jpeg',quality:70,animations:'disabled',timeout:12000});
        images.push({view,image});
        if(view===1){
          await capture('opening',image,view);
          if(screen.scopes.length)throw new Error('The held-out marker unexpectedly existed before the test.');
        }
        const contradiction=observedContradiction(theme,key,record);
        if(contradiction){
          status='failed';reason=contradiction;
          stageVerdicts.push({stage:index+1,view,status:'fail',detail:reason});
          await capture('last',image,view);
          break;
        }
        const fingerprint=JSON.stringify([screen.text,record.controls]);
        const repeats=(seen.get(fingerprint)||0)+1;
        seen.set(fingerprint,repeats);
        const atLimit=turn===18 || repeats>=4;
        const tasks=[step.task, 'Stop with an empty actions list once this stage is visibly demonstrated. Check before and after on the same record. '+step.expect,
          proof.at(-1)?.observed && 'Observed in previous stage: '+proof.at(-1).observed,retryAdvice].filter(Boolean);
        const actions=atLimit ? [] : await askProvider(navigatePreview,{tasks,screen:{text:screen.text,controls:screen.controls,fieldGroups:screen.fieldGroups,...drag},
          history:turns.slice(-8,-1).map(r=>({view:r.view,text:r.text.slice(0,700),actions:r.actions})),signal,onUsage});
        if(!actions.length){
          const verdict=!didAct && !step.readOnly ? {status:'unverified',detail:'No successful user interaction was observed in this mutation stage.'} :
            await assessStage({run,step,previous:proof.at(-1),history:turns,images,signal,onUsage});
          stageVerdicts.push({stage:index+1,view,status:verdict.status,detail:verdict.detail});
          if(verdict.status==='pass'){
            proof.push({stage:index+1,view,observed:verdict.detail});
            await capture(step.reopen?'reopened':index===0?'created':index===1?'result':'stage-'+(index+1),image,view);
            break;
          }
          if(!retryAdvice && !atLimit && verdict.status==='unverified'){
            retryAdvice='The independent observer still needs: '+verdict.detail.slice(0,500);
            continue;
          }
          status=verdict.status==='fail'?'failed':'unverified';
          reason='Stage '+(index+1)+' '+verdict.status+'. '+verdict.detail;
          await capture('last',image,view);break;
        }
        for(const action of actions){
          frame=await driveAction({page,frame,screen,drag,action,readOnly:step.readOnly,appFrame,record});
          if(!record.actions.at(-1).result && action.op!=='reload')didAct=true;
          if(['click','drag','reload'].includes(action.op)||record.actions.at(-1).result)break;
        }
        await delay(200,undefined,{signal});
      }
      if(proof.length!==index+1)break;
    }
    if(proof.length===steps.length){status='passed';reason='An independent reviewer verified each held-out stage on the pinned source version.';}
  }finally{await context.close();}
  const workflowStatus=status;
  const issues=await readFile(join(dir,'independent-issues.json'),'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const knownIssues=[...issues,...(node.independentReview?[node.independentReview]:[])].filter(issue=>issue.status==='failed' && issue.nodeId===id && issue.artifactKey===artifactKey);
  if(knownIssues.length){status='failed';reason=[...new Set(knownIssues.map(i=>i.detail || i.reason).filter(Boolean))].join(' ');}
  const models=sourceModels(node,run.usage);
  const implementations=run.usage.filter(call=>{
    const receipt=call.receipt;
    if(call.nodeId!==id || call.role!=='implementation' || receipt?.httpStatus!==200 ||
      receipt.validated===false || receipt.finishReason==='length')return false;
    if(models.exact && (!receipt.validated || receipt.artifactKey!==artifactKey))return false;
    if(!models.exact && receipt.artifactKey && receipt.artifactKey!==artifactKey)return false;
    return models.ids.includes(receipt.returnedModel || call.model);
  }).map(u=>({model:u.model,returnedModel:u.receipt.returnedModel,host:u.receipt.host,requestId:u.receipt.requestId,startedAt:u.receipt.startedAt}));
  const output={id,artifactKey,...(driverRevision && {driverRevision}),implementationModels:models.ids,modelScope:models.exact?'artifact':'branch',proofFile:relativeDir+'/workflow.json',previewPath:versionBase+'/preview',label:node.label,implementations,
    workflowStatus,knownIssues,approach:node.plannedApproach||node.approach,genome:node.genome,status,reason,key,stages,proof,stageVerdicts,frames,visualReview:node.visualReview,visualComparisons:node.visualComparisons};
  const report=JSON.stringify({...output,history,usage,errors},null,2)+'\n';
  await writeFile(join(versionDir,'workflow.json'),report);
  await writeFile(join(outputDir,'workflow.json'),report);
  return output;
}

export async function compareOutputs({run,outputs,dir,signal}) {
  const usage=[],pairs=[];
  const candidates=[];
  for(const output of outputs.filter(o=>o.status==='passed')){
    const record=JSON.parse(await readFile(join(dir,output.id,output.proofFile || 'workflow.json'),'utf8'));
    candidates.push({id:output.id,screenshotViews:record.frames.map(f=>f.view),
      screenshots:await Promise.all(record.frames.map(f=>readFile(join(dir,output.id,f.file),'base64'))),
      browserEvidence:'Recorded browser observations: '+JSON.stringify(record.history.map(r=>({...r,text:r.text.slice(0,900)})))});
  }
  for(let i=1;i<candidates.length;i++){
    const review=await askProvider(compareInterfaces,{brief:run.brief,criteria:run.criteria,subject:candidates[i],references:candidates.slice(0,i),signal,onUsage:row=>usage.push(row)});
    pairs.push(...review.comparisons.map(pair=>({...pair,subjectId:candidates[i].id})));
  }
  return {pairs,usage,distinct:pairs.length===candidates.length*(candidates.length-1)/2 && pairs.every(p=>p.distinct)};
}
