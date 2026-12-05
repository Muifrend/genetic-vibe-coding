import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createStore } from '../lib/storage.mjs'
import { createService } from '../server.mjs'
import { inventoryReply, inventoryVariants } from '../scripts/fixtures/inventory-completions.mjs'

const catalog = {
  brief: 'Create a catalog template in data/catalog.tsv with a tab-separated id and label header.',
  path: 'data/catalog.tsv', content: 'id\tlabel\n', criterion: 'Include the id and label header in data/catalog.tsv.',
}
const glossary = {
  brief: 'Write a short glossary with a term for a spare in docs/glossary.md.',
  path: 'docs/glossary.md', content: '# Glossary\nSpare: a replacement part.\n', criterion: 'Include the term Spare in docs/glossary.md.',
}

async function workspace(t, providerReply) {
  const directory = await mkdtemp(join(tmpdir(), 'gvc-standalone-test-'))
  const env = {
    OPENAI_API_KEY: 'fixture-key', IMPLEMENTER_API_KEY: 'fixture-key',
    IMPLEMENTER_BASE_URL: 'http://127.0.0.1:9999', IMPLEMENTER_MODEL: 'fixture-builder', JUDGE_MODEL: 'fixture-judge',
  }
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { messages, model } = JSON.parse(options.body)
    const args = JSON.parse(messages[1].content)
    const role = args.checks ? 'judge' : args.index !== undefined ? 'build' : args.count ? 'fork' : 'verify'
    calls.push({ role, model, args })
    const result = providerReply(role, args)
    return Response.json({
      choices: [{ message: { content: JSON.stringify(result) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 25 },
    })
  })
  const service = await createService({
    store: createStore(directory), heartbeatMs: 0,
    previews: { ensure: async () => 'http://127.0.0.1:9998/', close: async () => {} },
  })
  t.after(() => service.close())
  const headers = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'content-type': 'application/json' }
  const get = url => service.handle({ method: 'GET', url, headers })
  const post = (url, body) => service.handle({ method: 'POST', url, headers, body })
  async function build(brief, settings = {}) {
    const response = await post('/api/runs', {
      mode: 'live', workflow: 'genetic', preset: 'custom', trackEffort: false, brief,
      branches: 1, outputs: 1, depth: 1, maxCandidates: 2, ...settings,
    })
    assert.equal(response.status, 201, JSON.stringify(response.body.error))
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      await nextTurn()
      const { body } = await get('/api/state')
      if (body.run.status !== 'running') return body
    }
    assert.fail('Build did not finish')
  }
  return { get, post, build, calls }
}

function sourceReply(role, args) {
  const spec = args.brief === catalog.brief ? catalog : glossary
  if (role === 'verify') {
    return { criteria: (args.criteria.length ? args.criteria : [spec.criterion]).map(name => ({
      name, steps: [{ kind: 'file', path: spec.path, contains: spec.content.trim() }],
    })) }
  }
  if (role === 'fork') {
    return { decision: 'Choose a layout for the requested file.', choices: [{ direction: 'Minimal', approach: 'Keep the template portable.' }] }
  }
  if (role === 'build') {
    const content = spec === catalog && !args.parentDesign ? 'placeholder\n' : spec.content
    return {
      name: 'Starter template', approach: 'A single portable reference file.',
      runtime: { kind: 'source', entry: spec.path }, instructions: 'Open ' + spec.path + ' in a text editor.',
      files: [{ path: spec.path, content }],
    }
  }
  return { criteria: args.checks, quality: 80, stop: args.checks.every(check => check.status === 'pass'), reason: 'Inspected the delivered file.' }
}

test('one submission derives checks, repairs a failed build and exports source without changing the measured trial', async t => {
  const { build, get, post, calls } = await workspace(t, sourceReply)
  const measured = await build(glossary.brief, { workflow: 'standard', trackEffort: true, criteria: [glossary.criterion] })
  assert.equal(measured.run.outputIds.length, 1)
  assert.equal(measured.comparison.arms.standard.runId, measured.run.id)
  await post('/api/effort', { action: 'respond', workflow: 'standard', phase: 'requirements' })
  const before = (await get('/api/state')).body.comparison
  assert.equal(before.arms.standard.phases.requirements.interactions, 1)

  const { run, comparison } = await build(catalog.brief)
  assert.deepEqual(comparison, before)
  const requests = calls.filter(call => call.args.brief === catalog.brief)
  assert.deepEqual(requests.map(call => call.role), ['verify', 'fork', 'build', 'judge', 'fork', 'build', 'judge'])
  assert.deepEqual(requests[0].args.criteria, [])
  assert.deepEqual(run.criteria, [catalog.criterion])
  for (const { role, model, args } of requests) {
    assert.equal(model, role === 'verify' || role === 'judge' ? 'fixture-judge' : 'fixture-builder')
    if (role !== 'verify') assert.deepEqual(args.criteria, run.criteria)
  }
  const [parent, child] = run.nodes
  assert.equal(parent.checks[0].status, 'fail')
  assert.equal(child.parentId, parent.id)
  assert.deepEqual(run.outputIds, [child.id])
  const repair = requests.filter(call => call.role === 'build')[1].args
  assert.equal(repair.parentDesign.files[0].content, 'placeholder\n')
  assert.ok(repair.feedback.includes(catalog.path))
  assert.equal(child.checks[0].status, 'pass')
  assert.ok(run.usage.length > 0)
  const archive = await get(child.sourceUrl)
  assert.equal(archive.status, 200)
  assert.equal(execFileSync('tar', ['-xOf', '-', catalog.path], { input: archive.body, encoding: 'utf8' }), catalog.content)

  const criterion = 'Provide the definition of Spare in docs/glossary.md.'
  const next = await build(glossary.brief, { criteria: [criterion] })
  assert.deepEqual(next.run.criteria, [criterion])
  assert.equal(next.run.outputIds.length, 1)
  assert.deepEqual(next.comparison, before)
  assert.equal((await get(child.sourceUrl)).status, 200)
})

test('empty or invalid model-derived criteria terminate the build before generation', async t => {
  const { build, calls } = await workspace(t, (_role, args) => ({
    criteria: args.brief === 'Empty plan' ? [] : [{ name: '   ', steps: [] }],
  }))
  for (const brief of ['Empty plan', 'Blank criterion']) {
    const { run } = await build(brief)
    assert.equal(run.status, 'failed')
    assert.deepEqual(run.nodes, [])
    assert.deepEqual(run.outputIds, [])
  }
  assert.ok(calls.every(call => call.role === 'verify'))
})


test('default genetic tree produces three parents and nine descendants through the live API', async t => {
  const { build, get, calls } = await workspace(t, (role, args) => {
    const reply = inventoryReply(role, args)
    // This test's brief requests only these files. Browser smoke independently
    // exercises each candidate's interactions in Chromium.
    if (role === 'verify') reply.criteria = reply.criteria.filter(item => item.steps.every(step => step.kind === 'file'))
    return reply
  })
  const brief = 'Provide a receiving template consisting of index.html and controls.js.'
  const { run } = await build(brief, { branches: 3, depth: 1, outputs: 3, maxCandidates: 12 })
  assert.equal(run.status, 'complete', run.message)
  assert.equal(run.nodes.length, 12)
  const roots = run.nodes.filter(node => node.parentId === null)
  assert.equal(roots.length, 3)
  for (const root of roots) {
    const children = run.nodes.filter(node => node.parentId === root.id)
    assert.equal(children.length, 3)
    assert.ok(children.every(node => node.generation === 1 && node.signature !== root.signature))
  }
  assert.equal(calls.filter(call => call.role === 'fork').length, 4)
  assert.equal(calls.filter(call => call.role === 'build' && call.args.parentDesign).length, 9)
  assert.deepEqual(new Set(run.outputIds.map(id => run.nodes.find(node => node.id === id).label)),
    new Set(inventoryVariants.map(variant => variant.name)))
  const history = (await get('/api/runs')).body.runs
  assert.equal(history.length, 1)
  assert.equal(history[0].id, run.id)
  assert.equal(history[0].outputCount, 3)

  // Continue from the explicitly chosen implementation even when several
  // branches passed. The original build stays available for comparison.
  const parent = run.nodes.find(node => node.id === run.outputIds[1])
  const change = 'Add a printable receipt while preserving this layout.'
  const originalArchive = (await get(parent.sourceUrl)).body
  const revision = (await build(change, { parentRunId: run.id, parentNodeId: parent.id, revision: change, depth: 0 })).run
  assert.equal(revision.status, 'complete', revision.message)
  assert.equal(revision.revision.runId, run.id)
  assert.equal(revision.revision.nodeId, parent.id)
  assert.ok(revision.brief.includes(brief))
  assert.ok(revision.brief.includes(change))
  const continued = calls.filter(call => call.args.brief === revision.brief)
  for (const role of ['fork', 'build']) {
    const inherited = continued.find(call => call.role === role).args.parentDesign
    assert.equal(inherited.name, parent.label)
    const originalScript = execFileSync('tar', ['-xOf', '-', 'controls.js'], { input: originalArchive, encoding: 'utf8' })
    assert.equal(inherited.files.find(file => file.path === 'controls.js').content, originalScript)
  }
  assert.deepEqual((await get(parent.sourceUrl)).body, originalArchive)
  const revisedHistory = (await get('/api/runs')).body.runs
  assert.deepEqual(new Set(revisedHistory.map(record => record.id)), new Set([run.id, revision.id]))
})

test('follow-up builds retain prior explicit criteria and revisions, and reject unknown parents', async t => {
  const brief = 'Create a handbook for receiving staff.'
  const keep = 'Provide a docs/safety.md file.'
  const oldCriterion = 'Title docs/guide.md Receiving.'
  const newCriterion = 'Title docs/guide.md Receiving v2.'
  const firstChange = 'Add docs/contact.md with the receiving desk contact.'
  const replaceTitle = 'Change the title of docs/guide.md to Receiving v2, replacing the original title.'
  const { build, get, post, calls } = await workspace(t, (role, args) => {
    const title = args.brief.includes(replaceTitle) ? 'Receiving v2' : 'Receiving'
    const contact = args.brief.includes(firstChange)
    const entries = [
      [keep, 'docs/safety.md', 'Safety'], [title === 'Receiving' ? oldCriterion : newCriterion, 'docs/guide.md', '# ' + title + '\n'],
    ]
    if (contact) entries.push([firstChange, 'docs/contact.md', 'Desk'])
    if (role === 'verify') return { criteria: entries.map(([name, path, contains]) => ({ name, steps: [{ kind: 'file', path, contains }] })) }
    if (role === 'build') return {
      name: 'Handbook', approach: 'Plain Markdown.', runtime: { kind: 'source', entry: 'docs/guide.md' }, instructions: 'Open docs/guide.md.',
      files: entries.map(([, path, content]) => ({ path, content })),
    }
    return sourceReply(role, args)
  })
  const settings = { criteria: [keep, oldCriterion], workflow: 'standard', depth: 0 }
  const { run: first } = await build(brief, settings)
  const original = first.nodes[0]
  const archive = (await get(original.sourceUrl)).body
  async function revise(parent, revision) {
    return (await build(revision, { parentRunId: parent.id, revision, workflow: 'standard', depth: 0 })).run
  }
  const second = await revise(first, firstChange)
  const third = await revise(second, replaceTitle)
  const planRequest = calls.filter(call => call.role === 'verify').at(-1).args
  assert.deepEqual(planRequest.criteria, [])
  for (const text of [brief, keep, oldCriterion, firstChange, replaceTitle]) assert.ok(planRequest.brief.includes(text), text)
  assert.deepEqual(third.criteria, [keep, newCriterion, firstChange])
  assert.deepEqual(third.turns.map(turn => turn.runId), [first.id, second.id])
  assert.equal(third.outputIds.length, 1, third.message)
  const revised = (await get(third.nodes[0].sourceUrl)).body
  assert.equal(execFileSync('tar', ['-xOf', '-', 'docs/guide.md'], { input: revised, encoding: 'utf8' }), '# Receiving v2\n')
  assert.deepEqual((await get(original.sourceUrl)).body, archive)
  for (const parent of [{ parentRunId: 'missing-run' }, { parentRunId: first.id, parentNodeId: 'missing-node' }]) {
    const response = await post('/api/runs', { ...parent, revision: 'Revise the layout.' })
    assert.equal(response.status, 400)
  }
  assert.equal((await get('/api/state')).body.run.id, third.id)
  assert.equal((await get('/api/runs')).body.runs.length, 3)
})
