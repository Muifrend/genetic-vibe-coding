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
