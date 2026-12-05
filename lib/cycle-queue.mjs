// A parent with saved source can fork as soon as its own review finishes.
// Only selection waits for the entire three-level cycle.
export async function runPipelinedCycle({run,first,last,seeds,explore,planFamily,plannedNode,emit,signal,blocked,concurrency}) {
  const queue=[],inFlight=new Set(),scheduledNodes=new Set(),scheduledFamilies=new Set();
  const generation=n=>n.searchGeneration??n.generation;
  const cycleNodes=()=>run.nodes.filter(n=>generation(n)>=first && generation(n)<=last);
  const unfinished=n=>['queued','checking','building'].includes(n.status);
  function enqueueFamily(parent,level) {
    const key=(parent?.id || 'root')+'/'+level;
    if (level>last || scheduledFamilies.has(key)) return;
    scheduledFamilies.add(key);
    const children=cycleNodes().filter(n=>generation(n)===level && n.parentId===(parent?.id??null));
    if(children.length) {
      children.forEach(enqueueNode);
      return;
    }
    queue.push(async()=>{
      const count=parent?run.config.branches:3;
      const others=parent?run.nodes.filter(n=>generation(n)===generation(parent)):[];
      const plan=await planFamily(parent,count,level,others);
      signal.throwIfAborted();
      if(blocked()) {
        run.interruptedFamily={parentId:parent?.id??null,generation:level};
        emit();
        throw new Error(blocked());
      }
      const family=Array.from({length:count},(_,slot)=>plannedNode(parent,slot,plan,level));
      if(run.interruptedFamily?.parentId===(parent?.id??null) && run.interruptedFamily.generation===level)delete run.interruptedFamily;
      run.searchGeneration=Math.max(level,run.searchGeneration??first);
      run.message='Cycle '+(1+Math.floor(first/run.config.cycleLevels))+' · generation '+
        (1+run.searchGeneration-first)+' of '+run.config.cycleLevels+'.';
      emit();
      family.forEach(enqueueNode);
    });
  }
  function enqueueNode(node) {
    if(scheduledNodes.has(node.id)) return;
    scheduledNodes.add(node.id);
    const expand=()=>{if(node.sourceUrl && node.status!=='stopped')enqueueFamily(node,generation(node)+1);};
    if(unfinished(node)) queue.push(async()=>{await explore(node);expand();});
    else expand();
  }
  // Resume saved work at every level of this cycle, including older workers'
  // breadth-first checkpoints. A family is allocated in one synchronous write.
  const existing=cycleNodes();
  run.searchGeneration=Math.max(first,...existing.map(generation));
  run.message='Cycle '+(1+Math.floor(first/run.config.cycleLevels))+' · generation '+
    (1+run.searchGeneration-first)+' of '+run.config.cycleLevels+'.';
  emit();
  for(const node of existing.filter(n=>n.status==='building'||n.status==='checking'))enqueueNode(node);
  for(const parent of seeds)enqueueFamily(parent,first);
  existing.forEach(enqueueNode);
  let failure;
  while((queue.length || inFlight.size) && !failure && !signal.aborted && !blocked()) {
    while(queue.length && inFlight.size<concurrency) {
      const work=queue.shift();
      const task=Promise.resolve().then(work).catch(e=>{failure=e;}).finally(()=>inFlight.delete(task));
      inFlight.add(task);
    }
    await Promise.race(inFlight);
  }
  await Promise.all(inFlight);
  signal.throwIfAborted();
  if(failure)throw failure;
  if(blocked())throw new Error(blocked());
  return cycleNodes();
}
