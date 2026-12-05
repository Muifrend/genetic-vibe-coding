import test from 'node:test'
import assert from 'node:assert/strict'
import { executeRun, newRun } from '../lib/search.mjs'
import { REQUIRED_CRITERIA } from '../lib/evaluate.mjs'

function evidence(criteria, status = 'pass', detail = 'Independent browser observation.') {
  return criteria.map(name => ({ name, status, detail }))
}

const plot = {
  brief: 'Build a browser dashboard for a solar array owner to view monthly energy production.',
  criteria: ['Display the monthly energy chart.', 'Give the chart an accessible unit label.']
}
const meter = {
  brief: 'Build a Python command that sums CSV meter readings from standard input.',
  criteria: ['Sum the integer readings supplied on stdin.', 'Output zero for empty input.']
}

function fixture(kind = 'web') {
  const artifacts = new Map()
  const calls = { verification: [], plan: [], build: [], judge: [], inspect: [], preview: [] }
  const events = []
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
    async verification(args) {
      events.push('verification')
      calls.verification.push(args)
      bill(args, 'verification', 0.001)
      const criteria = args.criteria.map((name, i) => {
        if (kind === 'web') {
          const selector = i === 0 ? '#chart' : '#unit'
          return { name, steps: [{ kind: 'browser', actions: [{ op: 'expectCount', selector, count: 1 }] }] }
        }
        const input = i === 0 ? '12,3,4' : ''
        const expected = i === 0 ? 19 : 0
        const code = "import subprocess\nr = subprocess.run(['python3','meter.py'], input=" + JSON.stringify(input) +
          ", text=True, capture_output=True, check=True)\nassert int(r.stdout.strip()) == " + expected
        return { name, steps: [{ kind: 'command', executable: 'python3', code }] }
      })
      return { contract: kind === 'web' ? 'Show the chart in #chart and the unit in #unit.' : 'Run python3 meter.py with comma-separated integers on stdin.', criteria }
    },
    async plan(args) {
      events.push('plan')
      calls.plan.push(args)
      bill(args, 'orchestration', 0.001)
      return {
        decision: 'Choose how to process and present the requested data.',
        choices: Array.from({ length: args.count }, (_, i) => ({
          direction: args.directions[i % args.directions.length], approach: 'Explore implementation option ' + (i + 1)
        }))
      }
    },
    async build(args) {
      events.push('implementation')
      calls.build.push(args)
      bill(args, 'implementation', 0.002)
      if (kind === 'python') {
        return {
          name: 'Meter total ' + args.index, approach: 'Sum each CSV value.',
          runtime: { kind: 'python', entry: 'meter.py' }, instructions: 'Run python3 meter.py with CSV on stdin.',
          files: [{ path: 'meter.py', content: 'import sys\nprint(sum(int(s) for s in sys.stdin.read().strip().split(",") if s))\n' }]
        }
      }
      return {
        name: 'Solar monitor ' + args.index, approach: 'Plot monthly readings.',
        runtime: { kind: 'web', entry: 'index.html' }, instructions: 'Open index.html in a browser.',
        files: [{ path: 'index.html', content: '<main id="chart" data-variant="' + args.index + '"><p id="unit">kWh</p></main>' }]
      }
    },
    async inspect(args) {
      events.push('inspect')
      calls.inspect.push(args)
      return { checks: evidence(args.criteria), evidence: 'Offline independent observations.' }
    },
    async judge(args) {
      events.push('judge')
      calls.judge.push(args)
      bill(args, 'judge', 0.003)
      return {
        stop: true, reason: 'The independent judge accepted the result.',
        quality: 80 + args.index, criteria: evidence(args.criteria, 'pass', 'Judged passing.')
      }
    }
  }
  return { store, calls, events, artifacts, dependencies }
}

function createRun(overrides) {
  const spec = overrides.mode === 'rehearsal' ? { preset: 'civic' } : { ...plot, preset: 'custom' }
  return newRun({ mode: 'live', workflow: 'genetic', ...spec, ...overrides })
}

test('civic sample rehearsal presents three distinct outputs with complete snapshots and zero model usage', async () => {
  const { calls, store, dependencies } = fixture()
  const run = createRun({ mode: 'rehearsal' })
  await executeRun(run, dependencies)
  assert.equal(run.status, 'complete')
  assert.equal(run.outputIds.length, 3)
  assert.equal(run.previewIds.length, 3)
  assert.equal(run.nodes.length, 12)
  assert.deepEqual(run.usage, [])
  assert.equal(run.cost.usd, 0)
  for (const role of ['verification', 'build', 'judge', 'plan', 'inspect']) assert.equal(calls[role].length, 0)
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

test('a positive model judgment cannot override failed, missing or unverified custom criteria', async () => {
  const { calls, store, dependencies } = fixture()
  dependencies.inspect = async ({ previewUrl, criteria, plan, artifact, signal }) => {
    assert.ok(signal instanceof AbortSignal)
    assert.equal(artifact.runtime.kind, 'web')
    assert.deepEqual(plan.criteria.map(item => item.name), criteria)
    const nodeId = previewUrl.split('/').at(-1)
    const checks = evidence(criteria)
    if (nodeId === 'b1') checks[0] = { ...checks[0], status: 'fail', detail: 'The requested chart was missing.' }
    if (nodeId === 'b2') checks.splice(1, 1)
    if (nodeId === 'b4') checks[1].status = 'unverified'
    return { checks }
  }
  const run = createRun({ depth: 0, branches: 4 })
  await executeRun(run, dependencies)
  assert.deepEqual(run.outputIds, ['b3'])
  assert.deepEqual(run.previewIds, ['b3'])
  assert.equal(calls.judge.length, 4)
  for (const [i, node] of run.nodes.entries()) {
    assert.equal(store.loadArtifact(run.id, node.id).type, 'project')
    assert.ok(node.sourceUrl.endsWith('/source.tar'))
    assert.equal(node.eligible, i === 2)
  }
  assert.equal(run.nodes[0].checks[0].status, 'fail')
  assert.equal(run.nodes[1].checks[1].status, 'unverified')
  assert.equal(run.nodes[0].score, null)
  assert.match(run.nodes[0].reason, /requested chart was missing/)
  assert.match(run.message, /requested chart was missing/)
  assert.equal(calls.plan.length, 1)
  assert.equal(calls.plan[0].count, 4)
  assert.equal(calls.plan[0].brief, run.brief)
  assert.deepEqual(calls.plan[0].criteria, run.criteria)
  assert.deepEqual(calls.plan[0].directions, run.config.directions)
  assert.ok(run.nodes.every((node, i) => node.plannedApproach === 'Explore implementation option ' + (i + 1)))
  assert.ok(calls.build.every(args => args.direction.includes('Explore implementation option')))
  assert.deepEqual(run.usage.filter(call => call.role === 'orchestration').map(call => call.nodeId), ['root'])
  const total = run.usage.reduce((sum, call) => sum + call.usd, 0)
  assert.ok(total >= 0.015)
  assert.equal(run.cost.knownUsd, total)
  assert.equal(run.cost.usd, total)
  assert.equal(run.usage.filter(call => call.role === 'judge').length, 4)
  assert.equal(run.usage.filter(call => call.role === 'implementation').length, 4)
})

test('a live repair inherits the parent snapshot and independent feedback', async () => {
  const { calls, store, dependencies } = fixture()
  dependencies.inspect = async ({ previewUrl, criteria }) => ({
    checks: evidence(criteria, previewUrl.endsWith('/b1') ? 'fail' : 'pass', 'Chart accessibility observation.')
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
  assert.match(calls.plan[1].feedback, /Chart accessibility observation/)
  assert.equal(calls.build[0].parentDesign, null)
  assert.deepEqual(calls.build[1].parentDesign, store.loadArtifact(run.id, parent.id))
  assert.match(calls.build[1].feedback, /Chart accessibility observation/)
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
  assert.equal(run.cost.knownUsd, 0.005)
  assert.match(run.cost.detail, /unknown/i)
})

test('budget reservation prevents parallel calls from overspending the configured limit', async () => {
  const { calls, dependencies } = fixture()
  dependencies.estimate = role => ['verification', 'orchestration'].includes(role) ? 0.001 : 0.003
  const run = createRun({ maxUsd: 0.005, branches: 3, depth: 0 })
  await executeRun(run, dependencies)
  assert.equal(calls.verification.length, 1)
  assert.equal(calls.plan.length, 1)
  assert.equal(calls.build.length, 1)
  assert.equal(calls.judge.length, 0)
  assert.ok(run.cost.usd <= run.config.maxUsd)
  assert.ok(run.nodes.every(node => !node.eligible))
  assert.match(run.message, /dollar limit/)
})

test('unrelated live projects use the supplied brief, criteria, and generated repository', async () => {
  const results = []
  for (const [kind, spec, preset] of [['python', meter, 'custom'], ['web', plot, 'civic']]) {
    const { calls, events, store, dependencies } = fixture(kind)
    const run = createRun({ ...spec, preset, workflow: 'standard' })
    await executeRun(run, dependencies)
    assert.equal(run.status, 'complete')
    assert.deepEqual(run.outputIds, ['b1'])
    assert.deepEqual(events, ['verification', 'implementation', 'inspect', 'judge'])
    const [request] = calls.verification
    assert.equal(request.brief, spec.brief)
    assert.deepEqual(request.criteria, spec.criteria)
    assert.equal(request.parentDesign, undefined)
    assert.equal(request.design, undefined)
    assert.equal(calls.build[0].general, true)
    assert.equal(calls.build[0].brief, spec.brief)
    assert.deepEqual(calls.build[0].criteria, spec.criteria)
    assert.ok(calls.build[0].verificationContract)
    assert.doesNotMatch(calls.build[0].verificationContract, /assert int|subprocess/)
    assert.equal(calls.build[0].verificationPlan, undefined)
    assert.equal(calls.build[0].plan, undefined)
    const [node] = run.nodes
    const artifact = store.loadArtifact(run.id, node.id)
    assert.equal(artifact.type, 'project')
    assert.equal(artifact.runtime.kind, kind)
    assert.ok(artifact.files.some(file => file.path === artifact.runtime.entry))
    assert.equal(calls.inspect[0].artifact.name, artifact.name)
    assert.deepEqual(calls.inspect[0].plan, run.verificationPlan)
    assert.deepEqual(calls.inspect[0].criteria, spec.criteria)
    assert.equal(calls.inspect[0].previewUrl, node.previewUrl)
    assert.ok(calls.inspect[0].signal instanceof AbortSignal)
    assert.equal(calls.judge[0].browserEvidence, 'Offline independent observations.')
    assert.deepEqual(run.usage.map(call => call.role), ['verification', 'implementation', 'judge'])
    assert.equal(run.usage[0].nodeId, 'root')
    assert.ok(node.eligible && node.sourceUrl && node.instructions)
    if (kind === 'python') {
      assert.equal(node.previewUrl, null)
      assert.deepEqual(run.previewIds, [])
      assert.equal(calls.preview.length, 0)
      assert.match(node.previewUnavailable, /outside a browser/)
    } else {
      assert.deepEqual(run.previewIds, [node.id])
      assert.equal(calls.preview.length, 1)
    }
    results.push(artifact)
  }
  assert.notDeepEqual(results[0].files, results[1].files)
})

test('invalid independent verification plan aborts before planning or building candidates', async () => {
  const { calls, dependencies } = fixture()
  dependencies.verification = async () => ({ criteria: [{ name: 'Unrelated requirement', steps: [] }] })
  const run = createRun({ branches: 2, depth: 1 })
  await executeRun(run, dependencies)
  assert.equal(run.status, 'failed')
  assert.deepEqual(run.nodes, [])
  assert.deepEqual(run.outputIds, [])
  assert.equal(calls.plan.length, 0)
  assert.equal(calls.build.length, 0)
  assert.match(run.message, /criterion/i)
})
