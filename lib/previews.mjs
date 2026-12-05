import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join } from 'node:path';
import { installPreviewStorage } from './web-storage.mjs';
import { normalizeProject } from './project.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'candidate');
const escape = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json = x => JSON.stringify(x).replace(/</g, '\\u003c');
const mime = { '/': 'text/html; charset=utf-8', '/index.html': 'text/html; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8', '/style.css': 'text/css; charset=utf-8', '/model.mjs': 'text/javascript; charset=utf-8', '/design.json': 'application/json; charset=utf-8', '/inner': 'text/html; charset=utf-8', '/bridge.js': 'text/javascript; charset=utf-8' };
const projectMime = new Map([
  ['.html', mime['/']], ['.htm', mime['/']], ['.js', mime['/app.js']], ['.mjs', mime['/app.js']],
  ['.css', mime['/style.css']], ['.json', mime['/design.json']], ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'], ['.csv', 'text/csv; charset=utf-8'],
]);
export const projectUrl = path => '/files/' + path.split('/').map(encodeURIComponent).join('/');
const injectProjectBridge = html => {
  const script = '<script src="/project-bridge.js"></script>';
  // Keep the candidate doctype ahead of generated markup and the bridge ahead
  // of candidate scripts, including scripts in the document head.
  const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype\s+[^>]+>/i.exec(html);
  return doctype ? html.slice(0, doctype[0].length) + script + html.slice(doctype[0].length) : script + html;
};
function validate(runId, nodeId, artifact) {
  if (typeof runId !== 'string' || !runId || typeof nodeId !== 'string' || !nodeId) throw new Error('Run and node IDs are required');
  if (!artifact || !['source', 'rehearsal', 'project'].includes(artifact.type)) throw new Error('Invalid preview artifact');
  if (artifact.type === 'source' && ['name','approach','html','css','js'].some(k => typeof artifact[k] !== 'string')) throw new Error('Invalid source artifact');
  if (artifact.type === 'rehearsal' && (!artifact.design || typeof artifact.design !== 'object')) throw new Error('Invalid rehearsal design');
  if (artifact.type === 'project') return { type: 'project', ...normalizeProject(artifact) };
  if (Buffer.byteLength(JSON.stringify(artifact)) > 2_000_000) throw new Error('Preview artifact exceeds size limit');
  return artifact;
}
const bridge = (store,dashboardOrigin) => `(() => {
  const ns = 'civic-preview-v1';
  let origin = location.origin;
  try { if (JSON.parse(window.name).parentOrigin === ${json(dashboardOrigin)}) origin=${json(dashboardOrigin)}; } catch {}
  ${store==='projectStore' ? `let initialStorage={};
  try {initialStorage=JSON.parse(window.name).storage;} catch {}
  window.name='';
  (${installPreviewStorage.toString()})(message=>parent.postMessage({...message,ns},origin),initialStorage);` : ''}
  let receiveInitial, sequence = 0;
  const initial = new Promise(resolve => { receiveInitial = resolve; });
  const writes = new Map();
  let value;
  window[${json(store)}] = Object.freeze({
    async get() {
      await initial;
      return structuredClone(value);
    },
    async set(next) {
      await initial;
      try {
        const serialized = JSON.stringify(next);
        if (serialized === undefined || serialized.length > 65536) return false;
        const id = ++sequence;
        value = JSON.parse(serialized);
        return new Promise(resolve => {
          writes.set(id, resolve);
          parent.postMessage({ ns, kind: 'set', id, serialized }, origin);
        });
      } catch { return false; }
    }
  });
  addEventListener('message', event => {
    const data = event.data;
    if (event.source !== parent || event.origin !== origin || data?.ns !== ns) return;
    if (data.kind === 'init' && receiveInitial) {
      value = data.value;
      receiveInitial();
      receiveInitial = null;
      document.documentElement.dataset.civicStoreReady = 'true';
    } else if (data.kind === 'saved' && writes.has(data.id)) {
      writes.get(data.id)(data.ok);
      writes.delete(data.id);
    }
  });
  parent.postMessage({ ns, kind: 'ready' }, origin);
})();`;
function shell(runId, nodeId, artifact, entry = '/inner') {
  const key = 'civic-preview:' + createHash('sha256').update(JSON.stringify([runId,nodeId])).digest('hex');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(artifact.name)}</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0}</style></head><body><script>
    const key = ${json(key)}, ns = 'civic-preview-v1';
    addEventListener('message', event => {
      const frame = document.getElementById('candidate-frame');
      const data = event.data;
      if (!frame || event.source !== frame.contentWindow || event.origin !== 'null' || data?.ns !== ns) return;
      if (data.kind==='storage' && (data.area==='localStorage' || data.area==='sessionStorage')) {
        const storage=data.area==='localStorage' ? localStorage : sessionStorage;
        const areaKey=key+':'+data.area;
        try {
          const values=Object.assign(Object.create(null),JSON.parse(storage.getItem(areaKey)||'{}'));
          if(data.op==='clear') storage.removeItem(areaKey);
          else if(typeof data.key==='string' && data.key.length<=65536) {
            if(data.op==='removeItem') delete values[data.key];
            else if(data.op==='setItem' && typeof data.value==='string' && data.value.length<=65536) values[data.key]=data.value;
            else return;
            const content=JSON.stringify(values);
            if(content.length<=65536) storage.setItem(areaKey,content);
          }
        } catch {}
      } else if (data.kind === 'ready') {
        let value = null;
        try { value = JSON.parse(localStorage.getItem(key)); } catch {}
        event.source.postMessage({ ns, kind: 'init', value }, '*');
      } else if (data.kind === 'set' && Number.isSafeInteger(data.id)) {
        let ok = false;
        try {
          if (typeof data.serialized === 'string' && data.serialized.length <= 65536) {
            JSON.parse(data.serialized);
            localStorage.setItem(key, data.serialized);
            ok = true;
          }
        } catch {}
        event.source.postMessage({ ns, kind: 'saved', id: data.id, ok }, '*');
      }
    });
    const frame=document.createElement('iframe');
    frame.id='candidate-frame';frame.title=${json(artifact.name)};
    frame.setAttribute('sandbox',${json(artifact.type === 'project' ? 'allow-scripts allow-forms' : 'allow-scripts')});
    const storage={};
    if(${json(artifact.type==='project')}) {
      for(const area of ['localStorage','sessionStorage']) {
        try {storage[area]=JSON.parse(window[area].getItem(key+':'+area)||'{}');} catch {}
      }
      frame.name=JSON.stringify({storage,parentOrigin:location.origin});
    }
    frame.src=${json(entry)};document.body.append(frame);
  </script></body></html>`;
}
// Keep the public location and its browser storage stable while a fresh,
// isolated origin serves the generated files after a service restart.
export function linkedProjectShell({runId,nodeId,artifact,previewOrigin,dashboardOrigin}) {
  const child=new URL(previewOrigin).origin;
  return {status:200,body:Buffer.from(shell(runId,nodeId,artifact,child+projectUrl(artifact.runtime.entry))),headers:{
    'Content-Type':mime['/'],'X-Candidate-Scope':runId+':'+nodeId,'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors "+dashboardOrigin+"; frame-src "+child,
  }};
}
export function createPreviewHandler({ dashboardOrigin, runId, nodeId, artifact, host }) {
  artifact = validate(runId,nodeId,artifact);
  const origin = new URL(dashboardOrigin).origin;
  const previewOrigin = host ? new URL(`http://${host}`).origin : null;
  const allowedOrigins = new Set([origin, 'null']);
  if (previewOrigin) allowedOrigins.add(previewOrigin);
  const files = artifact.type === 'project' ? new Map(artifact.files.map(file => [projectUrl(file.path), file])) : null;
  const base = "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'";
  const shellPolicy = `${base}; frame-ancestors ${origin}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'`;
  const projectPolicy = `${base}; frame-ancestors ${origin} ${previewOrigin}; sandbox allow-scripts allow-forms; script-src 'unsafe-inline' ${previewOrigin}/files/ ${previewOrigin}/project-bridge.js; style-src 'unsafe-inline' ${previewOrigin}/files/; img-src ${previewOrigin}/files/ data:; font-src ${previewOrigin}/files/ data:; media-src ${previewOrigin}/files/; connect-src ${previewOrigin}/files/; worker-src 'none'; frame-src 'none'`;
  return async (req,res) => {
    const reply = (status, body, headers={}) => { res.writeHead(status, {'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-DNS-Prefetch-Control':'off','X-Candidate-Scope':encodeURIComponent(runId)+':'+encodeURIComponent(nodeId), ...headers}); res.end(req.method === 'HEAD' ? undefined : body); };
    try {
      if (host && req.headers.host !== host) return reply(403,'Forbidden');
      if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return reply(403,'Forbidden');
      if (!['GET','HEAD'].includes(req.method)) return reply(405,'Method not allowed',{'Allow':'GET, HEAD'});
      const path = new URL(req.url, 'http://localhost').pathname;
      if (files) {
        if (artifact.runtime.kind !== 'web') return reply(404, 'Not found');
        if (path === '/' || path === '/index.html') {
          return reply(200, shell(runId, nodeId, artifact, projectUrl(artifact.runtime.entry)), {
            'Content-Type': mime['/'], 'Content-Security-Policy': shellPolicy,
          });
        }
        if (path === '/project-bridge.js') return reply(200, bridge('projectStore',origin), { 'Content-Type': mime['/app.js'] });
        const file = files.get(path);
        if (!file) return reply(404, 'Not found');
        const contentType = projectMime.get(extname(file.path).toLowerCase()) || 'text/plain; charset=utf-8';
        const body = contentType === mime['/'] ? injectProjectBridge(file.content) : file.content;
        return reply(200, body, {
          'Content-Type': contentType, 'Content-Security-Policy': projectPolicy,
          'Access-Control-Allow-Origin': '*',
        });
      }
      if (!Object.hasOwn(mime,path)) return reply(404,'Not found');
      let body, csp;
      if (artifact.type === 'rehearsal') {
        if (path === '/design.json') body = JSON.stringify(artifact.design);
        else if (['/','/index.html','/app.js','/style.css','/model.mjs'].includes(path)) body = await readFile(join(root,path === '/' ? 'index.html' : path.slice(1)));
        else return reply(404,'Not found');
        csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors ${origin}; base-uri 'none'; object-src 'none'`;
      } else {
        if (path === '/' || path === '/index.html') { body = shell(runId,nodeId,artifact); csp = shellPolicy; }
        else if (path === '/inner') { body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(artifact.name)}</title><link rel="stylesheet" href="/style.css"><script src="/bridge.js"></script></head><body>${artifact.html}<script src="/app.js"></script></body></html>`; csp = `${base}; frame-ancestors ${origin} ${previewOrigin}; sandbox allow-scripts; script-src ${previewOrigin}/bridge.js ${previewOrigin}/app.js; style-src ${previewOrigin}/style.css; img-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'`; }
        else if (path === '/bridge.js') body = bridge('civicStore',origin);
        else if (path === '/app.js') body = artifact.js;
        else if (path === '/style.css') body = artifact.css;
        else return reply(404,'Not found');
      }
      reply(200,body,{'Content-Type':mime[path], ...(csp ? {'Content-Security-Policy':csp} : {}), 'Access-Control-Allow-Origin':'*'});
    } catch { if (!res.headersSent) reply(500,'Preview unavailable'); else res.end(); }
  };
}
export function createPreviewPool({ dashboardOrigin, onError } = {}) {
  new URL(dashboardOrigin);
  const entries = new Map();
  let closing = false;
  async function closeEntry(key, entry) {
    entry.closed ??= entry.promise.then(() => new Promise(resolve => {
      entry.server.close(resolve);
      entry.server.closeIdleConnections();
    })).catch(() => {});
    await entry.closed;
    if (entries.get(key) === entry) entries.delete(key);
  }
  return {
    async ensure(runId,nodeId,artifact) {
      artifact = validate(runId,nodeId,artifact);
      if (closing) throw new Error('Preview pool is closed');
      if (artifact.type === 'project' && artifact.runtime.kind !== 'web') return null;
      const key = JSON.stringify([runId,nodeId]);
      const fingerprint = createHash('sha256').update(JSON.stringify(artifact)).digest('hex');
      const existing = entries.get(key);
      if (existing) { if (existing.fingerprint !== fingerprint) throw new Error('Preview artifact is immutable for this candidate'); return existing.promise; }
      const entry = { fingerprint, runId };
      entry.promise = new Promise((resolve,reject) => {
        let handler;
        const server = http.createServer((req,res) => handler(req,res)); entry.server = server;
        server.on('error',error => { onError?.(error); reject(error); });
        server.listen(0,'127.0.0.1',() => { const port=server.address().port; const host=`127.0.0.1:${port}`; handler=createPreviewHandler({dashboardOrigin,runId,nodeId,artifact,host}); resolve(`http://${host}/`); });
      }).catch(error => { entries.delete(key); throw error; });
      entries.set(key,entry); return entry.promise;
    },
    async closeRun(runId) {
      await Promise.all([...entries].filter(([, entry]) => entry.runId === runId).map(([key, entry]) => closeEntry(key, entry)));
    },
    async close() {
      closing = true;
      await Promise.all([...entries].map(([key, entry]) => closeEntry(key, entry)));
    }
  };
}
