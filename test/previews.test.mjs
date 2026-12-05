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

const web = {
  type: 'project', name: 'Inventory', approach: 'Capture stock changes', instructions: 'Open the web preview.',
  runtime: { kind: 'web', entry: 'web/start.html' },
  files: [
    { path: 'web/start.html', content: '<!doctype html><link rel="stylesheet" href="site.css"><h1>Stock</h1><img src="../assets/icon.svg"><script type="module" src="./app.mjs"></script>' },
    { path: 'web/site.css', content: 'h1 { color: teal; }' },
    { path: 'web/app.mjs', content: "import '../assets/supply list.mjs'" },
    { path: 'assets/supply list.mjs', content: 'export const levels = [1, 2];' },
    { path: 'assets/icon.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
  ],
};
const projectOptions = { dashboardOrigin: 'http://127.0.0.1:4000', runId: 'r', nodeId: 'n', host: '127.0.0.1:1234' };

test('web projects use the sandboxed wrapper and serve only listed files at their relative paths', async () => {
  const projectHandler = createPreviewHandler({ ...projectOptions, artifact: web });
  const get = (path, origin) => request(path, { handler: projectHandler, origin });
  const shell = await get('/');
  assert.match(shell.body, /sandbox="allow-scripts" src="\/files\/web\/start\.html"/);
  assert.doesNotMatch(shell.body, /<h1>Stock/);
  const entry = await get('/files/web/start.html');
  assert.match(entry.body, /^<!doctype html><script src="\/project-bridge\.js"><\/script>/);
  assert.match(entry.body, /href="site.css"/);
  assert.match(entry.body, /src="\.\.\/assets\/icon\.svg"/);
  const policy = entry.headers['Content-Security-Policy'];
  assert.match(policy, /sandbox allow-scripts;/);
  assert.match(policy, /frame-ancestors http:\/\/127\.0\.0\.1:4000 http:\/\/127\.0\.0\.1:1234;/);
  assert.match(policy, /script-src 'unsafe-inline' http:\/\/127\.0\.0\.1:1234\/files\//);
  assert.match(policy, /connect-src http:\/\/127\.0\.0\.1:1234\/files\/;/);
  assert.match((await get('/project-bridge.js')).body, /window\["projectStore"\]/);
  const module = await get('/files/assets/supply%20list.mjs', 'null');
  assert.equal(module.status, 200);
  assert.equal(module.headers['Access-Control-Allow-Origin'], '*');
  assert.match(module.headers['Content-Type'], /^text\/javascript/);
  assert.equal((await get('/files/web/site.css')).headers['Content-Type'], 'text/css; charset=utf-8');
  assert.equal((await get('/files/assets/icon.svg')).headers['Content-Type'], 'image/svg+xml');
  assert.equal((await get('/files/assets/icon.svg', 'https://unrelated.example')).status, 403);
  for (const path of ['/files/web/not-listed.js', '/files/../../../candidate/app.js', '/files/web%2Fapp.mjs', '/app.js']) {
    assert.equal((await get(path)).status, 404);
  }
});

test('invalid web entries and unsafe file paths are rejected before serving', () => {
  const create = artifact => createPreviewHandler({ ...projectOptions, artifact });
  assert.throws(() => create({ ...web, runtime: { kind: 'web', entry: 'web/app.mjs' } }), /does not match the runtime/);
  assert.throws(() => create({ ...web, runtime: { kind: 'web', entry: 'missing.html' } }), /must name an included file/);
  assert.throws(() => create({ ...web, files: [...web.files, { path: '../secret.txt', content: 'bad' }] }), /Invalid portable project path/);
  assert.throws(() => create({ ...web, files: [...web.files, web.files[0]] }), /Conflicting project paths/);
});

test('non-web projects do not allocate a preview listener', async () => {
  const pool = createPreviewPool(projectOptions);
  try {
    for (const [kind, entry] of [['node', 'app.mjs'], ['python', 'app.py'], ['source', 'README.md']]) {
      const project = { ...web, files: [{ path: entry, content: '' }], runtime: { kind, entry } };
      assert.equal(await pool.ensure('r', kind, project), null);
    }
  } finally {
    await pool.close();
  }
});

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
