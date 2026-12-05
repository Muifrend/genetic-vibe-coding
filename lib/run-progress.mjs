// A generation can have queued grandchildren while workers still finish their
// parents. Report the generations actually working and the queued frontier.
export function liveProgress(run) {
  if(run?.status!=='running' || !run.config?.cycleLevels || !run.nodes.length)return run;
  const level=n=>n.searchGeneration??n.generation;
  const levels=run.config.cycleLevels;
  const last=Math.max(...run.nodes.map(level));
  const cycle=Math.floor(last/levels);
  const current=run.nodes.filter(n=>Math.floor(level(n)/levels)===cycle);
  const active=current.filter(n=>n.status==='building'||n.status==='checking');
  const activeLevels=[...new Set(active.map(n=>1+level(n)%levels))].sort((a,b)=>a-b);
  const frontier=current.filter(n=>level(n)===last);
  const queued=frontier.filter(n=>n.status==='queued');
  const newest=1+last%levels;
  let summary='Generation '+newest+' of '+levels;
  if(activeLevels.length) {
    summary='Generation'+(activeLevels.length>1?'s ':' ')+activeLevels.join(' & ')+' of '+levels+' active';
    if(queued.length && !activeLevels.includes(newest))summary+=' · Generation '+newest+' queued';
  } else if(queued.length)summary+=' queued';
  const progressLabel='Cycle '+(cycle+1)+' · '+summary;
  const built=frontier.filter(n=>n.sourceUrl).length;
  let message='Generation '+newest+' has '+built+' of '+frontier.length+' branches with source available.';
  if(queued.length)message+=' '+queued.length+' '+(queued.length===1?'is':'are')+' queued.';
  return {...run,progressLabel,message};
}
