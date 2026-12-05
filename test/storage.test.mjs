import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../lib/storage.mjs'

test('round-trips runs, immutable separate artifacts, and session with private permissions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-storage-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  assert.equal(store.loadRun('run-1'), null)
  assert.equal(store.loadArtifact('run-1', 'node_1'), null)
  assert.equal(store.loadSession(), null)
  store.saveRun({ id: 'run-1', status: 'running' })
  store.saveArtifact('run-1', 'node_1', { design: { layout: 'guided' } })
  store.saveArtifact('run-1', 'node_1', { design: { layout: 'guided' } })
  store.saveArtifact('run-1', 'node_2', { design: { layout: 'compact' } })
  assert.throws(() => store.saveArtifact('run-1', 'node_1', { design: { layout: 'queue' } }), /immutable/)
  store.saveRun({ id: 'run-1', status: 'complete' })
  store.saveSession({ currentId: 'run-1', comparison: { first: 'standard' }, savedAt: '2026-12-05T00:00:00Z' })
  const restored = createStore(dir)
  assert.equal(restored.loadRun('run-1').status, 'complete')
  assert.deepEqual(restored.loadArtifact('run-1', 'node_1'), { design: { layout: 'guided' } })
  assert.equal(restored.loadSession().currentId, 'run-1')
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  for (const file of ['runs/run-1.json', 'artifacts/run-1/node_1.json', 'session.json']) assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600)
  assert.equal(readdirSync(dir).includes('.env'), false)
})

test('rejects unsafe identifiers and keeps artifact paths unambiguous', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-storage-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  for (const bad of ['../escape', '.env', 'a/b', '', 'a.b', 'a\\b']) {
    assert.throws(() => store.loadRun(bad), /identifier/)
    assert.throws(() => store.saveArtifact('run', bad, {}), /identifier/)
    assert.throws(() => store.saveSession({ currentId: bad, comparison: null, savedAt: 0 }), /currentId/)
  }
  store.saveArtifact('a--b', 'c', { value: 1 })
  store.saveArtifact('a', 'b--c', { value: 2 })
  assert.equal(store.loadArtifact('a--b', 'c').value, 1)
  assert.equal(store.loadArtifact('a', 'b--c').value, 2)
})

test('reports malformed existing data instead of overwriting it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-storage-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  store.saveRun({ id: 'run' }); store.saveArtifact('run', 'node', { valid: true }); store.saveSession({ currentId: null, comparison: null, savedAt: 1 })
  for (const [file, load, save] of [
    ['runs/run.json', () => store.loadRun('run'), () => store.saveRun({ id: 'run' })],
    ['artifacts/run/node.json', () => store.loadArtifact('run', 'node'), () => store.saveArtifact('run', 'node', { valid: true })],
    ['session.json', () => store.loadSession(), () => store.saveSession({ currentId: null, comparison: null, savedAt: 1 })]
  ]) {
    const path = join(dir, file); writeFileSync(path, '{bad')
    assert.throws(load, /Invalid stored/); assert.throws(save, /Invalid stored/)
    assert.equal(readFileSync(path, 'utf8'), '{bad')
  }
})
