import test from 'node:test'
import assert from 'node:assert/strict'
import { executeRun, newRun } from '../lib/search.mjs'
import { REQUIRED_CRITERIA } from '../lib/evaluate.mjs'

function evidence(criteria, status = 'pass', detail = 'Independent browser observation.') {
  return criteria.map(name => ({ name, status, detail }))
}

function fixture() {
  const artifacts = new Map()
  const calls = { plan: [], build: [], judge: [], inspect: [], preview: [] }
  const store = {
    saveArtifact(run, node, artifact) { artifacts.set(run + '/' + node, structuredClone(artifact)) },
    loadArtifact(run, node) { return structuredClone(artifacts.get(run + '/' + node)) }
  }
  const previews = {
    async ensure(run, node, artifact) {
      calls.preview.push({ run, node, artifact })
      return 'http://localhost:1111/' + run + '/' + node
    }
  }
  function bill(args, role, usd) {
    args.onUsage({ role, model: 'offline-test-' + role, inputTokens: 40, outputTokens: 20, usd })
  }
  const dependencies = {
    store, previews,
    async plan(args) {
      calls.plan.push(args)
      bill(args, 'orchestration', 0.001)
      return {
        decision: 'Branch on how the resident enters a request.',
        choices: Array.from({ length: args.count }, (_, i) => ({
          direction: args.directions[i % args.directions.length], approach: 'Explore intake option ' + (i + 1)
        }))
      }
    },
    async build(args) {
      calls.build.push(args)
      bill(args, 'implementation', 0.002)
      return {
        name: 'Civic ' + args.index, approach: 'Resident intake ' + args.index,
        html: '<main id="intake">Service desk ' + args.index + '</main>',
        css: 'main { color: teal }', js: 'document.title = "Civic service";'
      }
    },
    async inspect(args) {
      calls.inspect.push(args)
      return { checks: evidence(args.criteria) }
    },
    async judge(args) {
      calls.judge.push(args)
      bill(args, 'judge', 0.003)
      return {
        stop: true, reason: 'The independent judge accepted the result.',
        quality: 80 + args.index, criteria: evidence(args.criteria, 'pass', 'Judged passing.')
      }
    }
  }
  return { store, calls, artifacts, dependencies }
}

function createRun(overrides) {
  return newRun({ mode: 'live', workflow: 'genetic', ...overrides })
}

test('default rehearsal presents three distinct outputs with complete snapshots and zero model usage', async () => {
  const { calls, store, dependencies } = fixture()
  const run = createRun({ mode: 'rehearsal' })
  await executeRun(run, dependencies)
  assert.equal(run.status, 'complete')
  assert.equal(run.outputIds.length, 3)
  assert.equal(run.previewIds.length, 3)
  assert.equal(run.nodes.length, 12)
  assert.deepEqual(run.usage, [])
  assert.equal(run.cost.usd, 0)
  for (const role of ['build', 'judge', 'plan', 'inspect']) assert.equal(calls[role].length, 0)
  const layouts = new Set()
  for (const id of run.outputIds) {
    const node = run.nodes.find(n => n.id === id)
    const artifact = store.loadArtifact(run.id, id)
    assert.equal(node.status, 'selected')
    assert.ok(node.eligible && node.previewUrl && node.sourceUrl)
    assert.equal(artifact.type, 'rehearsal')
    layouts.add(artifact.design.layout)
  }
  assert.deepEqual([...layouts].sort(), ['compact', 'guided', 'queue'])
  for (const node of run.nodes) assert.ok(store.loadArtifact(run.id, node.id))
})

test('preview count stays three when the configured final-output count is one', async () => {
  const run = createRun({ mode: 'rehearsal', outputs: 1, depth: 0 })
  await executeRun(run, fixture().dependencies)
  assert.equal(run.outputIds.length, 1)
  assert.equal(run.previewIds.length, 3)
  assert.ok(run.previewIds.includes(run.outputIds[0]))
})

test('candidate cap produces a partial result and explains the shortfall', async () => {
  const run = createRun({ mode: 'rehearsal', outputs: 4, branches: 4, depth: 2, maxCandidates: 2 })
  await executeRun(run, fixture().dependencies)
  assert.equal(run.nodes.length, 2)
  assert.equal(run.outputIds.length, 2)
  assert.equal(run.previewIds.length, 2)
  assert.match(run.message, /2 of 4/i)
  assert.match(run.message, /too few|limit|budget|distinct/i)
})

test('a custom unverified rehearsal criterion blocks every output', async () => {
  const extra = 'Residents receive an email confirmation.'
  const run = createRun({ mode: 'rehearsal', depth: 0, criteria: [...REQUIRED_CRITERIA, extra] })
  await executeRun(run, fixture().dependencies)
  assert.deepEqual(run.outputIds, [])
  assert.deepEqual(run.previewIds, [])
  assert.ok(run.nodes.every(node => node.checks.some(c => c.name === extra && c.status === 'unverified')))
  assert.match(run.message, /0 of 3/i)
})

test('a positive model judgment cannot override a failed or missing baseline observation', async () => {
  const { calls, store, dependencies } = fixture()
  dependencies.inspect = async ({ previewUrl, criteria }) => {
    const nodeId = previewUrl.split('/').at(-1)
    const checks = evidence(criteria)
    if (nodeId === 'b1') checks[0] = { ...checks[0], status: 'fail', detail: 'The submit button did not create a reference.' }
    if (nodeId === 'b2') checks.splice(1, 1)
    return { checks }
  }
  const run = createRun({ depth: 0 })
  await executeRun(run, dependencies)
  assert.deepEqual(run.outputIds, ['b3'])
  assert.deepEqual(run.previewIds, ['b3'])
  assert.equal(calls.judge.length, 3)
  for (const [i, node] of run.nodes.entries()) {
    assert.equal(store.loadArtifact(run.id, node.id).type, 'source')
    assert.ok(node.sourceUrl.endsWith('/source.tar'))
    assert.equal(node.eligible, i === 2)
  }
  assert.equal(run.nodes[0].checks[0].status, 'fail')
  assert.equal(run.nodes[1].checks[1].status, 'unverified')
  assert.equal(run.nodes[0].score, null)
  assert.match(run.nodes[0].reason, /submit button did not create a reference/)
  assert.match(run.message, /submit button did not create a reference/)
  assert.equal(calls.plan.length, 1)
  assert.equal(calls.plan[0].count, 3)
  assert.equal(calls.plan[0].brief, run.brief)
  assert.deepEqual(calls.plan[0].criteria, run.criteria)
  assert.deepEqual(calls.plan[0].directions, run.config.directions)
  assert.ok(run.nodes.every((node, i) => node.plannedApproach === 'Explore intake option ' + (i + 1)))
  assert.ok(calls.build.every(args => args.direction.includes('Explore intake option')))
  assert.deepEqual(run.usage.filter(call => call.role === 'orchestration').map(call => call.nodeId), ['root'])
  const total = run.usage.reduce((sum, call) => sum + call.usd, 0)
  assert.ok(total >= 0.015)
  assert.equal(run.cost.knownUsd, total)
  assert.equal(run.cost.usd, total)
  assert.equal(run.usage.filter(call => call.role === 'judge').length, 3)
  assert.equal(run.usage.filter(call => call.role === 'implementation').length, 3)
})

test('a live repair inherits the parent snapshot and independent feedback', async () => {
  const { calls, store, dependencies } = fixture()
  dependencies.inspect = async ({ previewUrl, criteria }) => ({
    checks: evidence(criteria, previewUrl.endsWith('/b1') ? 'fail' : 'pass', 'Intake interaction observation.')
  })
  const run = createRun({ branches: 1, outputs: 1, depth: 1 })
  await executeRun(run, dependencies)
  assert.equal(run.nodes.length, 2)
  const [parent, child] = run.nodes
  assert.equal(child.parentId, parent.id)
  assert.equal(child.generation, parent.generation + 1)
  assert.equal(calls.plan.length, 2)
  assert.equal(calls.plan[0].generation, 0)
  assert.equal(calls.plan[1].generation, 1)
  assert.deepEqual(calls.plan[1].parentDesign, store.loadArtifact(run.id, parent.id))
  assert.match(calls.plan[1].feedback, /Intake interaction observation/)
  assert.equal(calls.build[0].parentDesign, null)
  assert.deepEqual(calls.build[1].parentDesign, store.loadArtifact(run.id, parent.id))
  assert.match(calls.build[1].feedback, /Intake interaction observation/)
  assert.deepEqual(run.outputIds, [child.id])
  assert.ok(!parent.eligible && child.eligible)
  assert.notDeepEqual(store.loadArtifact(run.id, child.id), store.loadArtifact(run.id, parent.id))
})

test('standard workflow stays on one path and stops after the first viable implementation', async () => {
  const { calls, dependencies } = fixture()
  const run = createRun({ workflow: 'standard', branches: 4, outputs: 4, depth: 2 })
  await executeRun(run, dependencies)
  assert.equal(calls.plan.length, 0)
  assert.equal(calls.build.length, 1)
  assert.equal(calls.judge.length, 1)
  assert.equal(run.nodes.length, 1)
  assert.equal(run.nodes[0].parentId, null)
  assert.deepEqual(run.outputIds, [run.nodes[0].id])
  assert.equal(run.config.outputs, 1)
})

test('aborting an in-flight run stops expansion and records no final output', async () => {
  const controller = new AbortController()
  const { calls, dependencies } = fixture()
  dependencies.build = async ({ signal }) => {
    controller.abort(new Error('Stopped by operator.'))
    signal.throwIfAborted()
  }
  const run = createRun({ branches: 1, outputs: 1, depth: 2 })
  await executeRun(run, { ...dependencies, controller })
  assert.equal(run.status, 'stopped')
  assert.equal(run.nodes.length, 1)
  assert.match(run.message, /Stopped by operator/)
  assert.equal(calls.judge.length, 0)
  assert.deepEqual(run.outputIds, [])
  assert.deepEqual(run.previewIds, [])
})

test('unknown-priced model usage leaves the full cost unknown and preserves the known portion', async () => {
  const { dependencies } = fixture()
  const build = dependencies.build
  dependencies.build = args => build({
    ...args,
    onUsage: usage => args.onUsage({ ...usage, usd: null })
  })
  const run = createRun({ outputs: 1, branches: 1, depth: 0 })
  await executeRun(run, dependencies)
  assert.deepEqual(run.outputIds, ['b1'])
  assert.equal(run.cost.usd, null)
  assert.equal(run.cost.knownUsd, 0.004)
  assert.match(run.cost.detail, /unknown/i)
})

test('budget reservation prevents parallel calls from overspending the configured limit', async () => {
  const { calls, dependencies } = fixture()
  dependencies.estimate = role => role === 'orchestration' ? 0.001 : 0.003
  const run = createRun({ maxUsd: 0.004, branches: 3, depth: 0 })
  await executeRun(run, dependencies)
  assert.equal(calls.plan.length, 1)
  assert.equal(calls.build.length, 1)
  assert.equal(calls.judge.length, 0)
  assert.ok(run.cost.usd <= run.config.maxUsd)
  assert.ok(run.nodes.every(node => !node.eligible))
  assert.match(run.message, /dollar limit/)
})
