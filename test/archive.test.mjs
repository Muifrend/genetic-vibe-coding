import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { createCandidateArchive } from '../lib/archive.mjs'
import { createSeed } from '../candidate/model.mjs'

const source = {
  type: 'source', name: '../../A&B <demo>', approach: 'One-page report',
  html: '<main id="report">Borough service desk ☀</main>',
  css: 'main { color: teal; }', js: 'throw Error("candidate code runs only in the browser")'
}
const list = buffer => execFileSync('tar', ['-tf', '-'], { input: buffer, encoding: 'utf8' }).trim().split('\n')
const entry = (buffer, name) => execFileSync('tar', ['-xOf', '-', name], { input: buffer, encoding: 'utf8' })

test('source export contains the complete local app in flat, fixed paths', () => {
  const archive = createCandidateArchive({ ...source, ignored: 'private provider settings' })
  assert.deepEqual(list(archive).sort(), ['README.md', 'app.css', 'app.js', 'civic-store.js', 'index.html'])
  const index = entry(archive, 'index.html')
  assert.ok(index.includes('<title>../../A&amp;B &lt;demo&gt;</title>'))
  assert.ok(index.includes(source.html))
  assert.ok(index.indexOf(source.html) < index.indexOf('src="./app.js"'))
  assert.ok(index.includes('src="./civic-store.js"'))
  assert.ok(index.includes('href="./app.css"'))
  assert.equal(entry(archive, 'app.js'), source.js)
  assert.equal(entry(archive, 'app.css'), source.css)
  assert.ok(!archive.includes('private provider settings'))
  assert.match(entry(archive, 'README.md'), /python3 -m http.server/)
  assert.equal(archive.length % 512, 0)
})

test('exported bridge restores saved state and isolates exports sharing an origin', async () => {
  const state = new Map()
  const localStorage = {
    getItem: key => state.get(key) ?? null,
    setItem: (key, value) => state.set(key, value)
  }
  function connect(scope) {
    const archive = createCandidateArchive(source, { scope })
    const context = { window: {}, location: { pathname: '/' }, localStorage }
    runInNewContext(entry(archive, 'civic-store.js'), context)
    return context.window.civicStore
  }
  const store = connect('run1/A')
  assert.equal(await store.get(), null)
  assert.equal(await store.set([{ status: 'Received' }]), true)
  assert.equal((await connect('run1/A').get())[0].status, 'Received')
  assert.equal(await connect('run2/A').get(), null)
})

test('rehearsal bundle includes the runnable design, model and isolated browser scope', () => {
  const design = createSeed(2, 1)
  const archive = createCandidateArchive({ type: 'rehearsal', design })
  assert.deepEqual(list(archive).sort(), ['README.md', 'app.js', 'design.json', 'index.html', 'model.mjs', 'scope.js', 'style.css'])
  assert.deepEqual(JSON.parse(entry(archive, 'design.json')), design)
  const index = entry(archive, 'index.html')
  assert.ok(index.includes('src="./scope.js"'))
  assert.ok(index.includes('src="/app.js"'))
  assert.match(entry(archive, 'app.js'), /fetch\('\/design\.json'/)
  assert.match(entry(archive, 'model.mjs'), /export function updateStatus/)
  const other = createCandidateArchive({ type: 'rehearsal', design: createSeed(1) })
  assert.notEqual(entry(archive, 'scope.js'), entry(other, 'scope.js'))
})

test('invalid artifacts cannot become source archives', () => {
  assert.throws(() => createCandidateArchive({ type: 'shell' }), /Unsupported/)
  assert.throws(() => createCandidateArchive({ type: 'source' }), /Invalid/)
  assert.throws(() => createCandidateArchive({ type: 'rehearsal', design: {} }), /Field order/)
})

test('general source archive preserves Unicode, long paths and existing run instructions', () => {
  const long = 'projects/' + 'x'.repeat(105) + '/café.rs'
  const project = {
    type: 'project', name: 'Compiler', approach: 'Rust implementation', runtime: { kind: 'source', entry: long },
    instructions: 'Compile the included Rust project.',
    files: [{ path: long, content: 'fn main() {}\n' }, { path: 'README.md', content: 'Project notes' },
      { path: 'run.MD', content: 'Existing notes' }, { path: 'RUN-2.md/chapter', content: 'Existing directory' }]
  }
  const bytes = createCandidateArchive(project)
  const listed = list(bytes)
  // bsdtar on macOS presents filenames in decomposed Unicode.
  assert.deepEqual(new Set(listed.map(path => path.normalize('NFC'))), new Set([...project.files.map(f => f.path), 'RUN-3.md']))
  for (const f of project.files) assert.equal(entry(bytes, listed.find(path => path.normalize('NFC') === f.path)), f.content)
  assert.match(entry(bytes, 'RUN-3.md'), /Compile the included Rust/)
})

test('projectStore export inserts a working local bridge alongside a nested web entry', async () => {
  const project = {
    type: 'project', name: 'Web counter', approach: 'Store the count locally',
    runtime: { kind:'web', entry:'site/demo.html' }, instructions: 'Serve the project root.',
    files: [{ path:'site/demo.html', content:'<!doctype html><script src="../src/count.js"></script>' },
      { path:'src/count.js', content:'window.projectStore.get()' }, { path:'site/project-store.js', content:'// supplied file' }]
  }
  const bytes = createCandidateArchive(project)
  assert.match(entry(bytes, 'site/demo.html'), /<!doctype html><script src="\.\/project-store-2\.js"><\/script>/)
  assert.equal(entry(bytes, 'site/project-store.js'), '// supplied file')
  const records = new Map()
  const context = { window: {}, location: { pathname: '/site/demo.html' }, localStorage: { getItem: k => records.get(k) ?? null, setItem: (k,v) => records.set(k,v) } }
  runInNewContext(entry(bytes, 'site/project-store-2.js'), context)
  const store = context.window.projectStore
  assert.equal(await store.get(), null)
  assert.equal(await store.set({ clicks: 1 }), true)
  assert.equal((await store.get()).clicks, 1)
  assert.equal(await store.set('x'.repeat(70000)), false)
  assert.equal((await store.get()).clicks, 1)
})
