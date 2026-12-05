const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export const modelIcons={
  deepseek:'<path d="m6 0 6 6-6 6-6-6z"/>',
  glm:'<path d="m3 1 6 0 3 5-3 5H3L0 6z"/>',
  qwen:'<circle cx="6" cy="6" r="5.3"/>',
  shisa:'<rect x="1.5" y="1.5" width="9" height="9" rx=".5"/>',
  other:'<path fill="none" stroke="currentColor" stroke-width="1.8" d="m6 1 5 9H1z"/>',
};
export function modelIdentity(id){
  if(/deepseek/i.test(id))return {key:'deepseek',name:/v4[.-]1.*flash.*1017/i.test(id)?'DeepSeek V4.1 Flash 1017':id,short:'DeepSeek'};
  if(/glm[-_.]?5[.-]2/i.test(id))return {key:'glm',name:'GLM-5.2',short:'GLM-5.2'};
  if(/qwen4[-_.]?35b[-_.]?a3b/i.test(id))return {key:'qwen',name:'Qwen4-35B-A3B',short:'Qwen4'};
  if(/shisa.*llama/i.test(id))return {key:'shisa',name:/70b/i.test(id)?'Shisa Llama 70B':id,short:'Shisa Llama'};
  return {key:'other',name:id,short:id.split('/').at(-1)};
}

export function modelBadge(id){
  const {key,name}=modelIdentity(id);
  return '<span class="model-badge model-'+key+'" title="'+esc(id)+'"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">'+modelIcons[key]+'</svg>'+esc(name)+'</span>';
}
export function sourceModels(node,usage=[]) {
  if(node.implementationModels?.length) return {ids:node.implementationModels,exact:true};
  if(!node.sourceUrl) return {ids:[],exact:false};
  const rows=usage.filter(u=>u.role==='implementation' && u.nodeId===node.id && u.receipt?.httpStatus===200 &&
    u.receipt.validated!==false && u.receipt.finishReason!=='length');
  const sameVersion=rows.filter(u=>u.receipt.validated && u.receipt.artifactKey===node.artifactKey);
  const receipts=sameVersion.length ? sameVersion : rows.filter(u=>!u.receipt.artifactKey);
  return {ids:[...new Set(receipts.map(u=>u.receipt.returnedModel || u.model).filter(Boolean))],exact:Boolean(sameVersion.length)};
}
