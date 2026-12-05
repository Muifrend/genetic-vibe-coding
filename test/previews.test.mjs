import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createPreviewHandler, createPreviewPool } from '../lib/previews.mjs';
const artifact={type:'source',name:'Demo',approach:'simple',html:'<h1>Hi</h1>',css:'h1{color:red}',js:'document.body.dataset.ready=1'};
const handler=createPreviewHandler({dashboardOrigin:'http://127.0.0.1:4000',runId:'r',nodeId:'n',artifact,host:'127.0.0.1:1234'});
async function request(path='/',options={}) { let result={}; await (options.handler || handler)({url:path,method:options.method||'GET',headers:{host:options.host||'127.0.0.1:1234',...(options.origin?{origin:options.origin}:{})}},{writeHead:(status,headers)=>Object.assign(result,{status,headers}),end:body=>result.body=body}); return result; }
test('preview routes guard methods, host and origin',async()=>{assert.equal((await request('/',{method:'POST'})).status,405);assert.equal((await request('/',{host:'evil'})).status,403);assert.equal((await request('/',{origin:'https://evil.test'})).status,403);assert.equal((await request('/secret')).status,404)});
test('rehearsal modules accept the exact preview origin in direct and embedded loads', async () => {
  const dashboardOrigin = 'http://127.0.0.1:4000';
  const previewOrigin = 'http://127.0.0.1:1234';
  const design = { layout: 'compact' };
  const rehearsal = createPreviewHandler({
    dashboardOrigin, runId: 'r', nodeId: 'rehearsal',
    artifact: { type: 'rehearsal', design }, host: '127.0.0.1:1234',
  });
  const index = await request('/', { handler: rehearsal, origin: dashboardOrigin });
  assert.equal(index.status, 200);
  assert.match(index.headers['Content-Security-Policy'], /frame-ancestors http:\/\/127\.0\.0\.1:4000;/);
  for (const path of ['/app.js', '/model.mjs']) {
    const result = await request(path, { handler: rehearsal, origin: previewOrigin });
    assert.equal(result.status, 200);
    assert.match(result.headers['Content-Type'], /^text\/javascript/);
  }
  const configuration = await request('/design.json', { handler: rehearsal, origin: previewOrigin });
  assert.equal(configuration.status, 200);
  assert.deepEqual(JSON.parse(configuration.body), design);
  assert.equal((await request('/bridge.js', { origin: 'null' })).status, 200);
  assert.equal((await request('/app.js', { handler: rehearsal, origin: 'http://127.0.0.1:1235' })).status, 403);
});
test('generated content remains sandboxed with strict network policy',async()=>{const a=await request('/');assert.match(a.body,/id="candidate-frame"/);assert.match(a.body,/sandbox="allow-scripts"/);const b=await request('/inner');assert.match(b.body,/<h1>Hi<\/h1>/);assert.match(b.headers['Content-Security-Policy'],/connect-src 'none'/);assert.match(b.headers['Content-Security-Policy'],/frame-ancestors http:\/\/127\.0\.0\.1:4000 http:\/\/127\.0\.0\.1:1234;/);assert.match(b.headers['Content-Security-Policy'],/sandbox allow-scripts;/);assert.equal(b.headers['X-Candidate-Scope'],'r:n');assert.equal((await request('/app.js')).body,artifact.js)});

test('source bridge waits for persisted state and acknowledges writes', async () => {
  const previewOrigin = 'http://127.0.0.1:1234';
  const bridge = (await request('/bridge.js')).body;
  const html = (await request('/')).body;
  const shell = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const stored = new Map();
  const localStorage = {
    getItem: key => stored.get(key),
    setItem: (key, value) => stored.set(key, value),
  };
  function boot() {
    const toParent = [], toChild = [];
    let parentMessage, childMessage;
    const child = {
      postMessage: (data, target) => {
        assert.equal(target, '*');
        toChild.push(() => childMessage({ source: parent, origin: previewOrigin, data }));
      },
    };
    const parent = {
      postMessage: (data, target) => {
        assert.equal(target, previewOrigin);
        toParent.push(() => parentMessage({ source: child, origin: 'null', data }));
      },
    };
    runInNewContext(shell, {
      document: { getElementById: () => ({ contentWindow: child }) },
      localStorage,
      addEventListener: (_event, handler) => { parentMessage = handler; },
    });
    const window = {};
    runInNewContext(bridge, {
      window,
      parent,
      structuredClone,
      document: { documentElement: { dataset: {} } },
      location: { origin: previewOrigin },
      addEventListener: (_event, handler) => { childMessage = handler; },
    });
    return {
      store: window.civicStore,
      async deliverMessage() { await Promise.resolve(); toParent.shift()(); toChild.shift()(); },
    };
  }
  const first = boot();
  let initialized = false;
  const initial = first.store.get().then(value => { initialized = true; return value; });
  await Promise.resolve();
  assert.equal(initialized, false);
  await first.deliverMessage();
  assert.equal(await initial, null);

  const state = { status: 'In progress' };
  const saved = first.store.set(state);
  assert.equal(stored.size, 0);
  await first.deliverMessage();
  assert.equal(await saved, true);
  const second = boot();
  const restored = second.store.get();
  await second.deliverMessage();
  assert.deepEqual(await restored, state);
});
test('loopback pool closes superseded runs while keeping other previews', async t => {
  const pool = createPreviewPool({ dashboardOrigin: 'http://127.0.0.1:4000' });
  try {
    const oldUrl = await pool.ensure('old', 'n', artifact);
    assert.equal(await pool.ensure('old', 'n', artifact), oldUrl);
    const currentUrl = await pool.ensure('current', 'n', artifact);
    const response = await fetch(oldUrl);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /candidate-frame/);
    await pool.closeRun('old');
    await assert.rejects(fetch(oldUrl));
    const current = await fetch(currentUrl);
    assert.equal(current.status, 200);
    await current.text();
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Loopback binding prohibited');
    throw error;
  } finally {
    await pool.close();
  }
});
