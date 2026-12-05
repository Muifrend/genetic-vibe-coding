import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStore } from '../lib/storage.mjs'
import { createService } from '../server.mjs'

const origin = 'http://127.0.0.1:4173'
const headers = { host: '127.0.0.1:4173' }
const jsonHeaders = { ...headers, origin, 'content-type': 'application/json' }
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

test('rehearsal is ready and source is exportable, with strict local request boundaries', async t => {
  const { service, get, post } = await setup(t, { capabilities: () => ({ live: false, reason: 'Test: provider disabled' }) })
  const state = (await get('/api/state')).body
  assert.equal(state.run.mode, 'rehearsal')
  assert.equal(state.run.status, 'complete')
  assert.equal(state.run.previewIds.length, 3)
  assert.equal(state.run.nodes.length, 3)
  const node = state.run.nodes[0]
  const archive = await get(`/api/runs/${state.run.id}/nodes/${node.id}/source.tar`)
  assert.equal(archive.status, 200); assert.equal(archive.headers['Content-Type'], 'application/x-tar'); assert.ok(Buffer.isBuffer(archive.body))
  assert.equal((await get('/.env')).status, 404)
  assert.equal((await service.handle({ method: 'GET', url: '/api/state', headers: { host: 'evil.test' } })).status, 403)
  assert.equal((await service.handle({ method: 'POST', url: '/api/stop', headers: { ...jsonHeaders, origin: 'https://evil.test' }, body: {} })).status, 403)
  assert.equal((await service.handle({ method: 'POST', url: '/api/stop', headers: { ...jsonHeaders, 'content-type': 'text/plain' }, body: {} })).status, 415)
  assert.equal((await post('/api/runs', { mode: 'live', workflow: 'genetic' })).status, 400)
})

test('freezes paired trial inputs, prevents concurrent runs and records cost without pausing another timer', async t => {
  let finish
  const execute = async (run, { changed }) => { if (run.mode === 'rehearsal') { run.status = 'complete'; changed(run); return run } await new Promise(r => { finish = r }); run.status = 'complete'; run.cost = { usd: .1, detail: 'test' }; changed(run); return run }
  let time = 1000
  const { get, post } = await setup(t, { execute, capabilities: () => ({ live: true }), now: () => time })
  const defaults = (await get('/api/state')).body.defaults
  const payload = { ...defaults, mode: 'live', workflow: 'standard' }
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

test('restart closes timers at checkpoint and recovers preview URLs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-restart-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  let now = 1000
  let service = await createService({ store, previews: fakePool(), origin, heartbeatMs: 0, now: () => now })
  const first = (await service.handle({ method: 'GET', url: '/api/state', headers })).body.run
  await service.handle({ method: 'POST', url: '/api/effort', headers: jsonHeaders, body: { action: 'start', workflow: 'standard', phase: 'requirements' } })
  await service.close()
  now = 8000
  service = await createService({ store, previews: fakePool(), origin, heartbeatMs: 0, now: () => now }); t.after(() => service.close())
  const state = (await service.handle({ method: 'GET', url: '/api/state', headers })).body
  assert.equal(state.comparison.active, null)
  assert.equal(state.comparison.arms.standard.phases.requirements.seconds, 0)
  assert.equal(state.run.id, first.id)
  assert.equal(state.run.previewIds.length, 3)
})
