import { readFile, writeFile, readdir, rename, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { themes } from './themes.mjs';
import { modelBadge,sourceModels } from '../../public/model-identity.js';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link=(url,title)=>'<a href="'+esc(url)+'">'+esc(title)+'</a>';
function productBase(runBase, node) {
  const version=/^b\d+-v(\d+)$/.exec(node.artifactKey || '');
  return runBase+'/nodes/'+encodeURIComponent(node.id)+(version?'/versions/'+version[1]:'');
}
function builderBadges(calls, node) {
  const {ids,exact}=sourceModels(node,calls);
  return ids.length?(exact?'Built by ':'Branch model ')+ids.map(modelBadge).join(' '):'';
}
function reviewedScreens(base,node) {
  const screens=[{asset:'opening.jpg',target:'preview',caption:'Opening screen'}];
  const view=node.visualReview?.workingView;
  if(node.visualReview?.ready && Number.isInteger(view) && view>1)screens.push({asset:'working.jpg',target:'working.jpg',caption:'After interaction · View '+view});
  return '<div class="shots">'+screens.map(({asset,target,caption})=>'<figure><a href="'+esc(base+'/'+target)+'"><img loading="lazy" src="'+esc(base+'/'+asset)+
    '" alt="'+esc(caption+' of '+node.label)+'"></a><figcaption>'+esc(caption)+'</figcaption></figure>').join('')+'</div>';
}
async function exists(path){try{await access(path);return true;}catch{return false;}}
export async function renderGallery({batchDir,dashboard,batch}) {
  const sections=[];
  for(const theme of themes){
    const root=join(batchDir,theme.id);
    if(!await exists(root))continue;
    const attempts=(await readdir(root)).filter(d=>/^attempt-\d+$/.test(d)).sort((a,b)=>Number(b.slice(8))-Number(a.slice(8)));
    for(const attempt of attempts){
      const dir=join(root,attempt), path=theme.id+'/'+attempt+'/';
      if(!await exists(join(dir,'receipt.json')))continue;
      const receipt=JSON.parse(await readFile(join(dir,'receipt.json'),'utf8'));
      const runBase=dashboard+'/api/runs/'+encodeURIComponent(receipt.runId);
      const info=[link(path+'receipt.json','Trial receipt')];
      if(await exists(join(dir,'interview.json')))info.push(link(path+'interview.json','Interview transcript'),link(path+'interview.png','Confirmation screen'));
      if(await exists(join(dir,'manual-review','review.md')))info.push(link(path+'manual-review/review.md','Manual browser review'));
      if(receipt.runId)info.push(link(dashboard+'/?run='+encodeURIComponent(receipt.runId)+'#workspace','Open run dashboard'));
      const issues=await readFile(join(dir,'independent-issues.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
      const issueRows=issues.map(issue=>'<li>'+esc(issue.artifactKey+' · '+issue.detail)+' '+link(path+issue.evidence,'Browser evidence')+'</li>').join('');
      let inProgress='';
      if(receipt.runId && ['building','checking'].includes(receipt.status)){
        const runFile=join(batchDir,'..','..','runs',receipt.runId+'.json');
        if(await exists(runFile)){
          const run=JSON.parse(await readFile(runFile,'utf8'));
          const accepted=run.nodes.filter(n=>n.eligible && n.sourceUrl && n.runtime?.kind==='web' && !issues.some(i=>i.status==='failed'&&i.artifactKey===(n.artifactKey||n.id)));
          const artifacts=run.nodes.filter(n=>n.sourceUrl);
          inProgress='<p>'+esc(run.message)+' '+artifacts.length+' implementation'+(artifacts.length===1?'':'s')+' saved, '+accepted.length+' eligible.</p>';
          if(accepted.length)inProgress+='<div class="cards">'+accepted.map(n=>{
            const base=productBase(runBase,n);
            return '<article>'+reviewedScreens(base,n)+'<h3>'+esc(n.label)+'</h3><p>'+builderBadges(run.usage,n)+'</p><p>'+esc([n.genome?.priority,n.genome?.workflow].filter(Boolean).join(' · '))+'</p>'+link(base+'/preview','Open eligible '+n.id)+'</article>';
          }).join('')+'</div>';
        }
      }
      const cards=receipt.outputs.map(out=>{
        const prefix=path+out.id+'/',base=productBase(runBase,out);
        const modelIds=out.implementationModels || [...new Set((out.implementations||[]).map(u=>u.returnedModel||u.model).filter(Boolean))];
        const models=modelIds.length ? (out.modelScope==='artifact'?'Built by ':'Branch model ')+modelIds.map(modelBadge).join(' ') : '';
        return '<article><h3>'+esc(out.label||out.id)+' · '+esc(out.id)+'</h3><p>'+esc([out.genome?.priority,out.genome?.workflow].filter(Boolean).join(' · ')||out.approach)+'</p>'+(models?'<p class="meta">'+models+'</p>':'')+'<p><strong>'+esc(out.status)+'</strong> '+esc(out.reason)+'</p><div class="shots">'+out.frames.map(f=>'<figure><a href="'+esc(prefix+f.file)+'"><img loading="lazy" src="'+esc(prefix+f.file)+'" alt="'+esc(f.file+' screen of '+out.id)+'"></a><figcaption>'+esc(f.file.replace('.jpg',''))+'</figcaption></figure>').join('')+'</div><p class="links">'+[link(base+'/preview','Open '+out.id+' implementation'),link(base+'/source.tar','Download source'),link(prefix+(out.proofFile||'workflow.json'),'Held-out browser evidence')].join(' · ')+'</p></article>';
      }).join('');
      const pairs=(receipt.comparison?.pairs||receipt.outputs.flatMap(o=>o.comparisons||[])).map(p=>'<li>'+esc(p.subjectId+' / '+p.referenceId+' — '+(p.distinct?'distinct':'similar')+'. '+p.openingDifference+' '+p.workflowDifference)+'</li>').join('');
      sections.push('<section><p class="meta">'+esc(theme.id+' · '+attempt+' · '+receipt.mode)+'</p><h2>'+esc(theme.title)+'</h2><p>'+esc(theme.brief)+'</p><p><strong>'+esc(receipt.status)+'</strong> '+esc(receipt.lastError||receipt.runMessage||'')+'</p><p class="links">'+info.join(' · ')+'</p>'+inProgress+(issueRows?'<h3>Independent browser findings</h3><ul>'+issueRows+'</ul>':'')+'<div class="cards">'+cards+'</div>'+(pairs?'<details><summary>Compare the observed workflows</summary><ul>'+pairs+'</ul></details>':'')+'</section>');
    }
  }
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Startup app trials</title><link rel="stylesheet" href="/model-badges.css"><style>*{box-sizing:border-box}body{margin:0;background:#f4f2eb;color:#192c29;font:16px/1.5 system-ui,sans-serif}main{max-width:1500px;margin:auto;padding:36px clamp(16px,4vw,72px)}h1,h2,h3{line-height:1.16;margin:0 0 .5em}section{border-top:2px solid #43564e;padding:28px 0}.meta,figcaption{font-size:.82rem;color:#53675f}.cards,.shots{display:grid;gap:14px}.cards{grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))}article>h3{margin-top:.8em}article{border:1px solid #c7cec2;padding:16px;border-radius:8px;background:white}.shots{grid-template-columns:1fr 1fr}.shots figure:first-child{grid-column:1/-1}figure{margin:0}img{display:block;width:100%;border:1px solid #ccd4c9}a{color:#11644e;text-underline-offset:3px}.links{line-height:1.9}details{margin:12px 0}</style></head><body><main><h1>Startup app trials</h1><p>'+esc(batch)+'</p>'+sections.join('')+'</main></body></html>';
  return html;
}
export async function writeGallery(options) {
  const html=await renderGallery(options);
  const file=join(options.batchDir,'gallery.html'),temp=file+'.'+randomUUID()+'.tmp';
  await writeFile(temp,html);await rename(temp,file);return file;
}
