import {readDragSurface,dragCoordinates,dispatchDrag} from './drag-surface.mjs';
import {readControlContrast} from './control-contrast.mjs';

// Runs inside the isolated world of the candidate frame.
function readScreen() {
  const available = [...document.querySelectorAll('button, input, textarea, select, a[href], summary, [role="button"], [role="tab"], [contenteditable="true"]')].filter(el =>
    el.getClientRects().length && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
    !el.closest('[inert],[aria-hidden="true"]') && !el.matches(':disabled,[aria-disabled="true"],input[type=file],input[type=password]'));
  window.__gvcControls = available.slice(0, 100);
  function controlLabel(el) {
    const labelledBy=(el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.textContent || '').join(' ').trim();
    const labels=[...el.labels || []].map(label=>label.innerText).join(' ').trim();
    const checkable=el.matches('input[type="checkbox"],input[type="radio"]');
    const adjacent=checkable && el.nextSibling?.nodeType===Node.TEXT_NODE ? el.nextSibling.textContent.trim() : '';
    const cell=checkable && el.closest('td');
    const column=cell && cell.closest('table')?.tHead?.rows[0]?.cells[cell.cellIndex]?.innerText;
    return (el.getAttribute('aria-label') || labelledBy || labels || el.innerText || adjacent || column ||
      el.placeholder || el.name || el.id || (checkable ? '' : el.value) || '').trim().slice(0,140);
  }
  const controls = window.__gvcControls.map((el,id) => ({
    id, type: el.getAttribute('role') || el.type || el.localName,
    label: controlLabel(el),
    ...(el.matches('input[type="checkbox"],input[type="radio"]') ? {checked:el.indeterminate?'mixed':el.checked} : {}),
    ...Object.fromEntries(['aria-checked','aria-pressed','aria-selected'].filter(attr=>el.hasAttribute(attr)).map(attr=>[attr,el.getAttribute(attr)])),
    value: String(el.value ?? '').slice(0,140),
    ...(el.required ? {required:true} : {}),
    ...(el.min ? {min:el.min} : {}), ...(el.max ? {max:el.max} : {}),
    ...(el.validity && !el.validity.valid ? {validation:el.validationMessage.slice(0,140)} : {}),
    ...(el.options ? {options:[...el.options].slice(0,40).map(o=>[o.value,o.text])} : {}),
  }));
  return {text:document.body.innerText.slice(0,5000),controls};
}

// The model chooses IDs from the last observation. No model-generated script runs.
function targetPoint(action) {
  const el = window.__gvcControls[action.id];
  if (!el?.isConnected || el.disabled || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return null;
  el.scrollIntoView({block:'center',inline:'nearest'});
  const box=el.getBoundingClientRect(), x=box.left+box.width/2, y=box.top+box.height/2;
  const hit=document.elementFromPoint(x,y);
  if (!hit || (hit!==el && !el.contains(hit))) return null;
  if (action.op==='fill' && !el.matches('textarea,input:not([type=file]):not([type=password]),[contenteditable="true"]')) return null;
  if (action.op==='select') {
    if (!(el instanceof HTMLSelectElement) || ![...el.options].some(o=>!o.disabled && o.value===action.value)) return null;
    el.value=action.value;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  if (action.op==='fill' && el instanceof HTMLInputElement &&
      ['date','datetime-local','time','month','week','range','color'].includes(el.type)) {
    el.value=action.value;
    if(!el.value && action.value) return null;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    return {valueSet:true};
  }
  return {x,y};
}

function selectForTyping(id) {
  const element=window.__gvcControls[id];
  if (!element?.isConnected || document.activeElement!==element) return false;
  if (element.isContentEditable) {
    const range=document.createRange();
    range.selectNodeContents(element);
    const selection=getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  } else element.select();
  return true;
}

export async function walkPreview({evaluate,send,captureLayout,navigate,reload,signal}) {
  const history=[], screenshots=[], layoutSnapshots=[];
  let previous='', repeated=0;
  const turnLimit=24;
  for (let turn=0;turn<=turnLimit;turn++) {
    signal?.throwIfAborted();
    const screen=await evaluate('('+readScreen.toString()+')()');
    const dragSurface=await evaluate('('+readDragSurface.toString()+')()');
    if(dragSurface.dragSources.length) Object.assign(screen,dragSurface);
    screen.lowContrast=await evaluate('('+readControlContrast.toString()+')()');
    const fingerprint=JSON.stringify(screen);
    repeated = previous===fingerprint ? repeated+1 : 0;
    const snapshot=await send('Page.captureScreenshot',{format:'jpeg',quality:55});
    const record={view:turn+1,screen,actions:[]};
    history.push(record);
    screenshots.push(snapshot.data);
    layoutSnapshots.push(await captureLayout());
    if (repeated>=2 || turn===turnLimit) break;
    previous=fingerprint;
    const actions=await navigate({screen,history:history.slice(0,-1).map(({view,screen,actions})=>({view,text:screen.text.slice(0,1000),actions}))});
    if (!actions.length) break;
    for (const action of actions) {
      if (action.op==='drag') {
        const entry={op:'drag',label:screen.dragSources?.[action.sourceId]?.label,target:screen.dropTargets?.[action.targetId]?.label};
        const points=await evaluate('('+dragCoordinates.toString()+')('+JSON.stringify({sourceId:action.sourceId,targetId:action.targetId})+')');
        if(points) await dispatchDrag(points,(type,point,buttons)=>send('Input.dispatchMouseEvent',{type,...point,buttons,
          button:buttons || type==='mouseReleased'?'left':'none',...(type==='mouseMoved'?{}:{clickCount:1})}));
        else entry.result='Drag source or destination unavailable';
        record.actions.push(entry);
        break;
      }
      if (action.op==='reload') {
        await reload();
        record.actions.push({op:'reload',label:'Reloaded the preview'});
        break;
      }
      const point=await evaluate('('+targetPoint.toString()+')('+JSON.stringify(action)+')');
      const entry={op:action.op,label:screen.controls[action.id]?.label,value:action.value};
      if (!point) {record.actions.push({...entry,result:'Control unavailable'});break;}
      if (action.op==='click' || action.op==='fill' && !point.valueSet) {
        await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
        await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
      }
      if (action.op==='fill' && !point.valueSet) {
        // Chromium routes keyboard input to the frame activated by a real
        // pointer event. Focusing an isolated-world element alone loses the
        // first edit when the outer preview still has keyboard focus.
        const focused=await evaluate('('+selectForTyping.toString()+')('+JSON.stringify(action.id)+')');
        if (!focused) {record.actions.push({...entry,result:'Field did not receive focus'});break;}
        if (action.value) await send('Input.insertText',{text:action.value});
        else {
          await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
          await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
        }
      }
      record.actions.push(entry);
      if (action.op==='click') break;
    }
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  const count=Math.min(screenshots.length,6);
  const indices=Array.from({length:count},(_,i)=>Math.round(i*(screenshots.length-1)/Math.max(1,count-1)));
  return {status:'pass',detail:'Browser observation recorded for independent judgment.',hitTurnLimit:history.length===turnLimit+1,history,layoutSnapshots,
    screenshots:indices.map(i=>screenshots[i]), screenshotViews:indices.map(i=>i+1)};
}
