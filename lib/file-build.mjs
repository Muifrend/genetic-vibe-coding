// When a complete project cannot fit in one model reply, checkpoint a file
// plan and have the same builder deliver its files in dependency order.
import { normalizeProject } from './project.mjs';

// Measure the serialized chat turn (including the JSON string escaping) since
// the provider limits request bytes independently of its context window.
function sourceContext(shared, parent, completed) {
  const request = {...shared};
  const sources = [];
  if (parent?.files) {
    const {files, ...metadata} = parent;
    request.parent = {...metadata, files: files.map(({path, content}) => ({path, bytes: Buffer.byteLength(content || '')}))};
    files.forEach((file, i) => sources.push({file, entry: request.parent.files[i]}));
  } else if (parent) request.parent = parent;
  if (completed?.length) {
    request.completedFiles = completed.map(({path, content}) => ({path, bytes: Buffer.byteLength(content)}));
    // Prefer the latest dependencies of the requested file over ancestor code.
    completed.forEach((file, i) => sources.unshift({file, entry: request.completedFiles[i]}));
  }
  request.sourceCoverage = 'A path with bytes but no content is listed for reference; its source was omitted to fit this turn.';
  for (const {file, entry} of sources) {
    if (typeof file.content !== 'string') continue;
    entry.content = file.content;
    if (Buffer.byteLength(JSON.stringify({content: JSON.stringify(request)})) > 148000) delete entry.content;
  }
  return JSON.stringify(request);
}

export function fileBuildMessages(args) {
  const shared={brief:args.brief,criteria:args.criteria,direction:args.direction,genome:args.genome,
    design:args.designBrief,publicContract:args.verificationContract,
    siblingApproaches:args.siblingApproaches,feedback:args.qaFeedback || args.feedback};
  const parent=args.previousDraft || args.parentDesign;
  const system='You are implementing the supplied product. Keep its user-facing workflow and branch direction specific. Use local assets, labeled in-page controls and short meaningful sample data where required. For a browser deliver a directly runnable static HTML entry. The supplied workspace-foundation.css is assembled whenever linked. Never implement a task using native prompt(), alert() or confirm().';
  if (args.buildStep==='plan') return [
    {role:'system',content:system+' Your full-project reply exceeded the available output. Return only the concrete file plan as JSON {"name":"product name","approach":"implementation and tradeoff","runtime":{"kind":"web|node|python|source","entry":"entry path"},"instructions":"how to run","files":[{"path":"relative path","purpose":"role and integration points"}],"interfaces":"shared element IDs, functions, state, events, script loading order and data schema"}. Split presentation and behavior across small files. Aim for 3–7 files. List dependencies first. Omit generated foundation CSS. No source bodies in this reply.'},
    {role:'user',content:sourceContext(shared,parent)},
  ];
  return [
    {role:'system',content:system+' Write exactly the one complete file now requested. Honor the agreed interfaces and the actual dependency contents. Return {"path":"exact requested path","content":"entire file contents"} as one valid JSON object. Keep the code readable, focused and complete. Use relative paths and do not embed large binary data.'},
    {role:'user',content:sourceContext({...shared,plan:args.filePlan,requested:args.file},parent,args.completedFiles)},
  ];
}

export function validateFilePlan(value) {
  if (value?.files?.length && value.files.every(file=>typeof file.content==='string') && value.files.some(file=>file.content.trim())) {
    return normalizeProject({...value,files:value.files.map(({path,content})=>({path,content}))});
  }
  const interfaces=typeof value?.interfaces==='object' && value.interfaces && Object.keys(value.interfaces).length
    ? JSON.stringify(value.interfaces) : value?.interfaces;
  if(!Array.isArray(value?.files) || !value.files.length || value.files.length>20 ||
     value.files.some(f=>typeof f?.purpose!=='string' || !f.purpose.trim() || f.purpose.length>1800) ||
     typeof interfaces!=='string' || !interfaces.trim() || interfaces.length>8500) throw new Error('Return files as an array of {path,purpose} (1–20 items), and interfaces as a concise nonempty shared interface contract.');
  const project=normalizeProject({...value,files:value.files.map(f=>({path:f.path,content:''}))});
  return {...project,files:value.files.map((f,i)=>({path:project.files[i].path,purpose:f.purpose})),interfaces};
}

export function validateGeneratedFile(result, args) {
  if (result?.path!==args.file.path || typeof result.content!=='string' || !result.content.trim())
    throw new Error('Return the full content of the requested file in the content string, and its exact path.');
  const file={path:result.path,content:result.content};
  const completed=new Map([...args.completedFiles,file].map(f=>[f.path,f]));
  normalizeProject({...args.filePlan,files:args.filePlan.files.map(f=>completed.get(f.path) || {path:f.path,content:''})});
  return file;
}

export async function buildByFile({args,node,key,load,save,call,build,signal,progress}) {
  const planKey=key+'-plan';
  const plan=load(planKey) || await call('implementation',build,{...args,buildStep:'plan'},node);
  signal.throwIfAborted();save(planKey,plan);
  if (plan.files.every(file=>typeof file.content==='string')) return normalizeProject(plan);
  const files=[];
  for(const [index,file] of plan.files.entries()) {
    signal.throwIfAborted();
    const fileKey=key+'-file-'+index;
    let generated=load(fileKey);
    if(!generated) {
      progress('Building '+file.path+' ('+(index+1)+' of '+plan.files.length+')');
      generated=await call('implementation',build,{...args,buildStep:'file',filePlan:plan,file,completedFiles:files},node);
      signal.throwIfAborted();save(fileKey,generated);
    }
    files.push(generated);
  }
  return normalizeProject({...plan,files});
}
