// Chromium runs these functions inside the candidate frame. Keep DOM references
// private to that frame; the navigator gets numbered, visible labels only.
export function readDragSurface() {
  function visible(element) {
    if (!element?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
        element.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],:disabled')) return false;
    const box = element.getBoundingClientRect();
    return box.width >= 6 && box.height >= 6 && box.right>0 && box.bottom>0 && box.left<innerWidth && box.top<innerHeight;
  }
  function label(element) {
    return (element.getAttribute('aria-label') || element.querySelector('h1,h2,h3,h4,[role="heading"]')?.innerText ||
      element.innerText || '').trim().replace(/\s+/g,' ').slice(0,160);
  }
  const sources = [...document.querySelectorAll('[draggable="true"]')].filter(el=>visible(el)&&label(el)).slice(0,24);
  const targets = new Set();
  if (sources.length) {
    for (const el of document.querySelectorAll('[ondrop],[aria-dropeffect],[data-droppable],[data-drop-target]')) targets.add(el);
    // Native drop listeners need no HTML attribute. Named visible containers
    // are candidate drop locations; only the resulting screen can prove a drop.
    for (const heading of document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')) targets.add(heading.parentElement);
    for (const item of document.querySelectorAll('article,li,[role="listitem"],[aria-label][role="region"]')) targets.add(item);
  }
  const destinations = [...targets].filter(el=>el!==document.body && el!==document.documentElement && visible(el) && label(el) &&
    !sources.every(source=>source===el || source.contains(el) || el.contains(source))).slice(0,32);
  window.__gvcDragSources=sources;
  window.__gvcDropTargets=destinations;
  return {dragSources:sources.map((el,id)=>({id,label:label(el)})),dropTargets:destinations.map((el,id)=>({id,label:label(el)}))};
}

export function dragCoordinates({sourceId,targetId}) {
  const source=window.__gvcDragSources?.[sourceId], target=window.__gvcDropTargets?.[targetId];
  if (!source?.isConnected || !target?.isConnected || !source.draggable || source===target || source.contains(target) || target.contains(source)) return null;
  function point(element) {
    if (!element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) || element.closest('[inert],[aria-hidden="true"],[aria-disabled="true"],:disabled')) return null;
    const box=element.getBoundingClientRect(), left=Math.max(0,box.left), top=Math.max(0,box.top);
    const width=Math.min(innerWidth,box.right)-left, height=Math.min(innerHeight,box.bottom)-top;
    if(width<6 || height<6)return null;
    for (const [dx,dy] of [[.5,.25],[.3,.15],[.5,.5],[.75,.75],[.12,.1]]) {
      const x=left+width*dx,y=top+height*dy, hit=document.elementFromPoint(x,y);
      if(hit && element.contains(hit) && !hit.closest('input,button,a,select,textarea,[contenteditable=true]'))return {x,y};
    }
    return null;
  }
  const start=point(source),end=point(target);
  return start && end ? {start,end} : null;
}

export async function dispatchDrag(points, mouse) {
  const {start,end}=points;
  await mouse('mouseMoved',start,0);
  await mouse('mousePressed',start,1);
  try {
    for (let i=1; i<=8; i++) {
      const progress=i/8;
      await mouse('mouseMoved',{x:start.x+(end.x-start.x)*progress,y:start.y+(end.y-start.y)*progress},1);
    }
    // A second movement inside the destination lets Chromium issue dragover.
    await mouse('mouseMoved',end,1);
  } finally {
    await mouse('mouseReleased',end,0);
  }
}
