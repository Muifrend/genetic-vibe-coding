import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const stylesheet='workspace-foundation.css';
const css=readFileSync(new URL('./web/interface.css',import.meta.url),'utf8');
const patterns = [
  {layout:'desk',name:'Split workspace',structure:'A dark masthead and an overview. Put the primary working queue, list or result on the left and a task-specific entry form or detail inspector on the right. Both work surfaces must be visible on first use. Use .split with two .panel sections and a purposeful .empty state when no records exist.'},
  {layout:'guide',name:'Guided task',structure:'Use the editorial .guide-grid: a purpose-specific serif heading and orientation on the left, the current action in one focused .panel on the right. Separate the other role or mode using real tabs or navigation in the masthead. After a submission, replace the task panel with a receipt and relevant next actions; offer the next entry or review from there.'},
  {layout:'board',name:'Collection board',structure:'Start from the objects or their states rather than opening on a form. Use .lanes with .lane sections whose names, counts and actions match the real domain. An explicit primary action opens a focused inline panel or dialog for editing/creation, then returns to the collection. Make moving, comparing, or acting on an object the distinguishing workflow.'},
  {layout:'worksheet',name:'Editable worksheet',structure:'Put editable domain records directly in an accessible table or worksheet. Change a value where it appears and immediately show its derived result in the same row. Create another row from the worksheet. If committing is required, apply or discard that row’s change in place. On narrow screens keep the primary columns usable.'},
  {layout:'compare',name:'Decision comparison',structure:'Open on a concrete choice. Place its current state beside a working proposal in a .comparison grid. Let the person vary the proposal and see affected results before applying it. Return the updated object to its collection. Give the before and after panels genuinely different working roles; avoid a pair of decorative statistics.'},
  {layout:'ledger',name:'Activity ledger',structure:'Use a chronological working record as the main screen. Let the person select a relevant event, inspect its source object and append the next action directly from that context. New entries appear with the underlying object and its resulting state. On first use make it clear how to create a first entry.'},
];
export function designDirection(index) {
  const pattern=patterns[index%patterns.length];
  return {...pattern,guide:`Deliver a finished user-facing product for the supplied people and task. Use the assigned composition: ${pattern.name}. ${pattern.structure}
The factory packages a local stylesheet called ${stylesheet} for responsive forms, controls and the assigned layout. To use it, include <link rel="stylesheet" href="${stylesheet}"> in the entry head and <body data-layout="${pattern.layout}">. Put your own CSS in a separate file or style block. Choose the outer structure from this product's task: a worksheet can begin at the editable grid, a guided task at its first decision, a ledger at the actual event stream. Choose task-specific navigation, type, proportions and controls. The available .mast, .page-head, .panel, .stack, .row, .status, .empty, .receipt, .tabs and .tools classes are optional. The user must be able to read a full saved value, find the primary action and see its outcome on both mobile and desktop. For an initially empty collection, put the first working action in context. Use sample records only where the confirmed brief permits them. Preserve the parent's verified behavior while making the branch's own interaction visible from first use.
Adapt or replace this foundation for non-workspace projects such as games, creative tools, or a specifically prescribed design. A specialized interface must still have an intentional layout, typography, responsive states and clear task actions. The visual judge sees the rendered screens, including first use and populated states.`};
}
export function packageStyles(project) {
  if (project.runtime?.kind!=='web') return project;
  const dirs=new Set(project.files.filter(f=>/\.html?$/i.test(f.path) && /<link\b[^>]*href\s*=\s*["'](?:\.\/)?workspace-foundation\.css["']/i.test(f.content)).map(f=>posix.dirname(f.path)));
  const files=[...project.files];
  for(const dir of dirs){
    const path=posix.join(dir,stylesheet);
    const existing=files.findIndex(file=>file.path===path);
    if (existing===-1) files.push({path,content:css});
    else {
      const custom=files[existing].content;
      const meaningful=custom.replace(/\/\*[\s\S]*?\*\//g,'').trim();
      files[existing]={path,content:custom.startsWith(css) ? custom : meaningful ? css+'\n'+custom : css};
    }
  }
  return {...project,files};
}
export function editableParent(project) {
  if (!project?.files) return project;
  return {...project,files:project.files.flatMap(file=>{
    if (posix.basename(file.path)!==stylesheet || !file.content.startsWith(css)) return [file];
    const custom=file.content.slice(css.length).trim();
    return custom ? [{...file,content:custom}] : [];
  })};
}
