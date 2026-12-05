import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStore } from '../lib/storage.mjs'
import { createService } from '../server.mjs'
import { createComparison } from '../lib/effort.mjs'

const origin = 'http://127.0.0.1:4173'
const headers = { host: '127.0.0.1:4173' }
const jsonHeaders = { ...headers, origin, 'content-type': 'application/json' }
const projectInput = { mode: 'live', workflow: 'genetic', trackEffort: false, preset: 'custom', brief: 'Build an inventory report.' }
const finishRun = async (run, { changed }) => { run.status = 'complete'; changed(run) }
const fakePool = () => ({ ensure: async (run,node) => `http://127.0.0.1:5555/${run}/${node}`, close: async () => {}, closeRun: async () => {} })
async function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-server-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  const service = await createService({ store, previews: fakePool(), origin, heartbeatMs: 0, ...extra })
  t.after(() => service.close())
  const get = url => service.handle({ method: 'GET', url, headers })
  const post = (url, body) => service.handle({ method: 'POST', url, headers: jsonHeaders, body })
  return { service, get, post, store }
}

test('fresh workspace is empty and accepts live builds only, with strict local request boundaries', async t => {
  const { service, get, post } = await setup(t, { capabilities: () => ({ live: false, reason: 'Provider disabled for test.' }) })
  assert.equal((await get('/api/state')).body.run, null)
  assert.deepEqual((await get('/api/runs')).body.runs, [])
  assert.equal((await post('/api/runs', { ...projectInput, mode: 'rehearsal' })).status, 400)
  const disabled = await post('/api/runs', projectInput)
  assert.equal(disabled.status, 400)
  assert.match(disabled.body.error, /provider/i)
  assert.equal((await get('/.env')).status, 404)
  const alias = await service.handle({ method: 'GET', url: '/?test=1', headers: { host: 'localhost:4173' } })
  assert.equal(alias.status, 308); assert.equal(alias.headers.Location, `${origin}/?test=1`)
  assert.equal((await service.handle({ method: 'GET', url: '/api/state', headers: { host: 'evil.test' } })).status, 403)
  assert.equal((await service.handle({ method: 'POST', url: '/api/stop', headers: { ...jsonHeaders, origin: 'https://evil.test' }, body: {} })).status, 403)
  assert.equal((await service.handle({ method: 'POST', url: '/api/stop', headers: { ...jsonHeaders, 'content-type': 'text/plain' }, body: {} })).status, 415)
  assert.equal((await post('/api/runs', { mode: 'live', workflow: 'genetic' })).status, 400)
})

test('freezes paired trial inputs, prevents concurrent runs and records cost without pausing another timer', async t => {
  let finish
  const execute = async (run, { changed }) => { await new Promise(r => { finish = r }); run.status = 'complete'; run.cost = { usd: .1, detail: 'test' }; changed(run); return run }
  let time = 1000
  const { get, post } = await setup(t, { execute, capabilities: () => ({ live: true }), now: () => time })
  const payload = { ...projectInput, trackEffort: true, criteria: ['Report inventory totals.'], workflow: 'standard' }
  const started = await post('/api/runs', payload); assert.equal(started.status, 201)
  assert.equal((await post('/api/runs', { ...payload, workflow: 'genetic' })).status, 400)
  assert.equal((await post('/api/effort', { action: 'start', workflow: 'standard', phase: 'review' })).status, 400)
  assert.equal((await post('/api/effort', { action: 'start', workflow: 'genetic', phase: 'requirements' })).status, 200)
  time += 2000; finish(); await new Promise(resolve => setImmediate(resolve))
  let state = (await get('/api/state')).body
  assert.equal(state.comparison.arms.standard.cost.usd, .1)
  assert.equal(state.comparison.active.workflow, 'genetic')
  assert.equal((await post('/api/runs', { ...payload, workflow: 'genetic', brief: 'Different' })).status, 400)
  assert.equal((await post('/api/runs', payload)).status, 400)
  state = (await get('/api/state')).body
  assert.equal(state.comparison.brief, payload.brief)
})

test('restart discards an old rehearsal as the current project and closes a timer at its checkpoint', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-restart-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  const id = 'old-demo'
  store.saveRun({ id, mode: 'rehearsal', status: 'complete', nodes: [], outputIds: [], previewIds: [] })
  const comparison = createComparison()
  comparison.active = { workflow: 'standard', phase: 'requirements', startedAt: 1000 }
  store.saveSession({ currentId: id, comparison, savedAt: 3000 })
  const service = await createService({ store, previews: fakePool(), origin, heartbeatMs: 0, now: () => 8000 })
  t.after(() => service.close())
  const state = (await service.handle({ method: 'GET', url: '/api/state', headers })).body
  assert.equal(state.run, null)
  assert.equal(state.comparison.active, null)
  assert.equal(state.comparison.arms.standard.phases.requirements.seconds, 2)
  const history = await service.handle({ method: 'GET', url: '/api/runs', headers })
  assert.deepEqual(history.body.runs, [])
})

test('archive cleanup cannot admit concurrent launches and shutdown waits for cleanup', async t => {
  let release, blocked = false, entered
  const enteredCleanup = new Promise(resolve => { entered = resolve })
  const pool = { ...fakePool(), closeRun: async () => { if (blocked) { entered(); await new Promise(resolve => { release = resolve }) } } }
  const { service, get, post } = await setup(t, { previews: pool, execute: finishRun, capabilities: () => ({ live: true }) })
  async function startProject(brief) {
    const { status, body } = await post('/api/runs', { ...projectInput, brief })
    assert.equal(status, 201)
    await new Promise(resolve => setImmediate(resolve))
    return body.run.id
  }
  const older = await startProject('First project')
  const current = await startProject('Second project')
  const history = await get('/api/runs')
  assert.deepEqual(new Set(history.body.runs.map(run => run.id)), new Set([older, current]))
  assert.equal((await get(`/api/runs/${older}`)).status, 200)
  blocked = true
  const one = post('/api/runs', projectInput)
  const two = post('/api/runs', projectInput)
  assert.deepEqual((await Promise.all([one, two])).map(x => x.status).sort(), [201, 400])
  await enteredCleanup
  let closed = false
  const closing = service.close().then(() => { closed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closed, false)
  blocked = false; release(); await closing
  assert.equal(closed, true)
})

test('generic CLI trial retains downloadable nested files, survives restart, and freezes the paired project', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-generic-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  const artifact = { type: 'project', name: 'Inventory totals', approach: 'A small command-line program', files: [
    { path: 'src/main.js', content: "console.log('inventory totals')\n" },
    { path: 'data/example.json', content: '{"items":[]}\n' }
  ], runtime: { kind: 'node', entry: 'src/main.js' }, instructions: 'Run node src/main.js.' }
  const execute = async (run, { store, changed }) => {
    store.saveArtifact(run.id, 'b1', artifact)
    run.nodes.push({ id: 'b1', label: artifact.name, parentId: null, status: 'selected', eligible: true, score: 100, previewUrl: null, sourceUrl: `/api/runs/${run.id}/nodes/b1/source.tar`, reason: 'Checks passed.' })
    run.outputIds = ['b1']; run.previewIds = []; run.status = 'complete'; changed(run); return run
  }
  let ensureCount = 0
  const previews = () => ({ ensure: async () => { ensureCount++; throw new Error('CLI projects should not need preview servers') }, close: async () => {}, closeRun: async () => {} })
  const options = { store, previews: previews(), origin, heartbeatMs: 0, execute, capabilities: () => ({ live: true }) }
  let service = await createService(options)
  const get = url => service.handle({ method: 'GET', url, headers })
  const post = (url, body) => service.handle({ method: 'POST', url, headers: jsonHeaders, body })
  const input = { mode: 'live', workflow: 'standard', preset: 'custom', brief: 'Make an inventory reporting command.', criteria: ['Report the inventory totals.'] }
  const start = await post('/api/runs', input)
  assert.equal(start.status, 201)
  while ((await get('/api/state')).body.run.status === 'running') await new Promise(resolve => setImmediate(resolve))
  const runId = start.body.run.id
  const download = await get(`/api/runs/${runId}/nodes/b1/source.tar`)
  assert.equal(download.status, 200)
  assert.ok(download.body.includes(Buffer.from('src/main.js')))
  assert.ok(download.body.includes(Buffer.from('data/example.json')))
  assert.ok(download.body.includes(Buffer.from('inventory totals')))
  assert.equal((await get('/api/state')).body.comparison.preset, 'custom')
  await service.close()
  service = await createService({ ...options, previews: previews() }); t.after(() => service.close())
  const restored = (await get('/api/state')).body.run
  assert.equal(restored.outputIds[0], 'b1')
  assert.equal(restored.nodes[0].previewUrl, null)
  assert.equal(restored.nodes[0].reason, 'Checks passed.')
  assert.equal(ensureCount, 0)
  const otherPreset = await post('/api/runs', { ...input, workflow: 'genetic', preset: 'text' })
  assert.equal(otherPreset.status, 400)
  assert.match(otherPreset.body.error, /project|preset/i)
  const different = await post('/api/runs', { ...input, workflow: 'genetic', brief: 'A different request' })
  assert.equal(different.status, 400)
  const reset = await post('/api/effort', { action: 'reset', workflow: 'standard' })
  assert.equal(reset.status, 200); assert.equal(reset.body.comparison.preset, null)
})
