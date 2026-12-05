import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'candidate');
const escape = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json = x => JSON.stringify(x).replace(/</g, '\\u003c');
const mime = { '/': 'text/html; charset=utf-8', '/index.html': 'text/html; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8', '/style.css': 'text/css; charset=utf-8', '/model.mjs': 'text/javascript; charset=utf-8', '/design.json': 'application/json; charset=utf-8', '/inner': 'text/html; charset=utf-8', '/bridge.js': 'text/javascript; charset=utf-8' };
function validate(runId, nodeId, artifact) {
  if (typeof runId !== 'string' || !runId || typeof nodeId !== 'string' || !nodeId) throw new Error('Run and node IDs are required');
  if (!artifact || !['source', 'rehearsal'].includes(artifact.type)) throw new Error('Invalid preview artifact');
  if (artifact.type === 'source' && ['name','approach','html','css','js'].some(k => typeof artifact[k] !== 'string')) throw new Error('Invalid source artifact');
  if (artifact.type === 'rehearsal' && (!artifact.design || typeof artifact.design !== 'object')) throw new Error('Invalid rehearsal design');
  if (Buffer.byteLength(JSON.stringify(artifact)) > 2_000_000) throw new Error('Preview artifact exceeds size limit');
}
const bridge = `(() => {
  const ns = 'civic-preview-v1';
  const origin = location.origin;
  let receiveInitial, sequence = 0;
  const initial = new Promise(resolve => { receiveInitial = resolve; });
  const writes = new Map();
  let value;
  window.civicStore = Object.freeze({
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
function shell(runId, nodeId, artifact) {
  const key = 'civic-preview:' + createHash('sha256').update(JSON.stringify([runId,nodeId])).digest('hex');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(artifact.name)}</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0}</style></head><body><script>
    const key = ${json(key)}, ns = 'civic-preview-v1';
    addEventListener('message', event => {
      const frame = document.getElementById('candidate-frame');
      const data = event.data;
      if (!frame || event.source !== frame.contentWindow || event.origin !== 'null' || data?.ns !== ns) return;
      if (data.kind === 'ready') {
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
  </script><iframe id="candidate-frame" title="${escape(artifact.name)}" sandbox="allow-scripts" src="/inner"></iframe></body></html>`;
}
export function createPreviewHandler({ dashboardOrigin, runId, nodeId, artifact, host }) {
  validate(runId,nodeId,artifact);
  const origin = new URL(dashboardOrigin).origin;
  const previewOrigin = host ? new URL(`http://${host}`).origin : null;
  const allowedOrigins = new Set([origin, 'null']);
  if (previewOrigin) allowedOrigins.add(previewOrigin);
  return async (req,res) => {
    const reply = (status, body, headers={}) => { res.writeHead(status, {'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','X-Candidate-Scope':encodeURIComponent(runId)+':'+encodeURIComponent(nodeId), ...headers}); res.end(req.method === 'HEAD' ? undefined : body); };
    try {
      if (host && req.headers.host !== host) return reply(403,'Forbidden');
      if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return reply(403,'Forbidden');
      if (!['GET','HEAD'].includes(req.method)) return reply(405,'Method not allowed',{'Allow':'GET, HEAD'});
      const path = new URL(req.url, 'http://localhost').pathname;
      if (!Object.hasOwn(mime,path)) return reply(404,'Not found');
      let body, csp;
      if (artifact.type === 'rehearsal') {
        if (path === '/design.json') body = JSON.stringify(artifact.design);
        else if (['/','/index.html','/app.js','/style.css','/model.mjs'].includes(path)) body = await readFile(join(root,path === '/' ? 'index.html' : path.slice(1)));
        else return reply(404,'Not found');
        csp = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors ${origin}; base-uri 'none'; object-src 'none'`;
      } else {
        const base = `default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'`;
        if (path === '/' || path === '/index.html') { body = shell(runId,nodeId,artifact); csp = `${base}; frame-ancestors ${origin}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'`; }
        else if (path === '/inner') { body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(artifact.name)}</title><link rel="stylesheet" href="/style.css"><script src="/bridge.js"></script></head><body>${artifact.html}<script src="/app.js"></script></body></html>`; csp = `${base}; frame-ancestors ${origin} ${previewOrigin}; sandbox allow-scripts; script-src ${previewOrigin}/bridge.js ${previewOrigin}/app.js; style-src ${previewOrigin}/style.css; img-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'`; }
        else if (path === '/bridge.js') body = bridge;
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
      validate(runId,nodeId,artifact);
      if (closing) throw new Error('Preview pool is closed');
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
