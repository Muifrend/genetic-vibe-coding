import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { createStore } from './lib/storage.mjs'
import { createPreviewPool } from './lib/previews.mjs'
import { createCandidateArchive } from './lib/archive.mjs'
import { providerCapabilities } from './lib/providers.mjs'
import { defaults, newRun, executeRun } from './lib/search.mjs'
import { createComparison, assertTrialAllowed, attachTrial, applyEffort, snapshotComparison } from './lib/effort.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] }
const clone = value => structuredClone(value)
const safeId = /^[A-Za-z0-9_-]+$/

// This service accepts injected storage, previews, clock and executor for socket-free tests.
export async function createService({ store = createStore(process.env.GVC_DATA_DIR || join(root, '.gvc')), previews, origin = 'http://127.0.0.1:4173', capabilities = providerCapabilities, execute = executeRun, now = Date.now, testOverrides = {}, heartbeatMs = 5000 } = {}) {
  const expected = new URL(origin)
  if (!['127.0.0.1', 'localhost'].includes(expected.hostname) || expected.protocol !== 'http:') throw new Error('Dashboard must use a loopback HTTP origin.')
  previews ||= createPreviewPool({ dashboardOrigin: expected.origin })
  let comparison = createComparison(), current = null, active = null, archivedId = null, backgroundError = null, closed = false
  let previewQueue = Promise.resolve()
  const withPreviews = operation => {
    const next = previewQueue.then(operation)
    previewQueue = next.catch(() => {})
    return next
  }
  const saveSession = () => store.saveSession({ currentId: current?.id || null, comparison, savedAt: now() })
  const persist = run => { store.saveRun(run); saveSession() }
  const session = store.loadSession()
  if (session) {
    comparison = session.comparison
    if (!comparison?.arms?.standard?.phases || !comparison?.arms?.genetic?.phases || !Array.isArray(comparison.order)) throw new Error('Stored comparison is invalid; preserve the data and repair it before restarting.')
    if (comparison.active) {
      const checkpoint = Math.max(comparison.active.startedAt, Number(session.savedAt))
      if (!Number.isFinite(checkpoint)) throw new Error('Stored timer checkpoint is invalid.')
      applyEffort(comparison, { workflow: comparison.active.workflow, action: 'pause' }, checkpoint)
    }
    if (session.currentId) {
      current = store.loadRun(session.currentId)
      if (!current) throw new Error('Stored current run is missing; preserve the data and repair it before restarting.')
      if (!Array.isArray(current.nodes) || !Array.isArray(current.previewIds) || !Array.isArray(current.outputIds)) throw new Error('Stored current run is invalid.')
      if (current.status === 'running') {
        current.status = 'stopped'; current.message = 'Interrupted by server restart. Existing results remain available.'; current.finishedAt = new Date(now()).toISOString()
        for (const n of current.nodes) if (['queued','building','checking'].includes(n.status)) { n.status = 'stopped'; n.reason = 'Interrupted by server restart.' }
        store.saveRun(current)
      }
      await restore(current)
    }
    saveSession()
  } else {
    current = newRun({ mode: 'rehearsal', workflow: 'genetic', preset: 'civic', depth: 1, maxCandidates: 6 })
    persist(current)
    await execute(current, { store, previews, changed: persist, controller: new AbortController(), ...testOverrides })
    persist(current)
  }
  async function restore(run) {
    for (const node of run.nodes || []) {
      node.previewUrl = null
      if (!node.sourceUrl) continue
      const artifact = store.loadArtifact(run.id, node.id)
      if (!artifact) { node.reason = 'The stored candidate artifact is unavailable.'; continue }
      if (artifact.type === 'project') {
        node.runtime = artifact.runtime
        node.instructions = artifact.instructions
        if (artifact.runtime?.kind !== 'web') {
          node.previewUnavailable = `This ${artifact.runtime.kind} project runs outside a browser. Download its source and follow the included instructions.`
          continue
        }
      }
      try { node.previewUrl = await previews.ensure(run.id, node.id, artifact) }
      catch { node.reason = 'The local preview could not be started.' }
    }
    run.previewIds = (run.previewIds || []).filter(id => run.nodes.some(n => n.id === id && n.previewUrl))
    return run
  }
  function state() { return { run: current, comparison: snapshotComparison(comparison, now()), capabilities: capabilities(), defaults } }
  async function launch(input) {
    if (closed) throw new Error('Server is shutting down.')
    if (active) throw new Error('A run is already active.')
    const run = newRun(input)
    if (run.mode === 'live' && !capabilities().live) throw new Error(capabilities().reason || 'Provider credentials are required for a live run.')
    assertTrialAllowed(comparison, run)
    if (run.mode === 'live' && comparison.brief !== null) {
      const pairedId = comparison.arms.standard.runId || comparison.arms.genetic.runId
      const paired = pairedId && (current?.id === pairedId ? current : store.loadRun(pairedId))
      if (pairedId && !paired) throw new Error('The paired trial is missing; preserve the data and repair it before starting another run.')
      const frozenPreset = comparison.preset ?? paired?.preset ?? 'civic'
      if (frozenPreset !== run.preset) throw new Error('Both trials must use the same frozen project type.')
    }
    // Claim the run before yielding so another request cannot pass the guard.
    const previousComparison = clone(comparison)
    attachTrial(comparison, run, now())
    if (run.mode === 'live') comparison.preset = run.preset
    const oldId = current?.id
    const previous = current
    current = run
    const controller = new AbortController()
    const task = { run, controller, job: null }
    active = task
    try { persist(run) } catch (error) { current = previous; comparison = previousComparison; active = null; throw error }
    task.job = withPreviews(async () => {
      if (archivedId) { await previews.closeRun?.(archivedId); archivedId = null }
      if (oldId && oldId !== run.id) await previews.closeRun?.(oldId)
    }).then(() => {
      controller.signal.throwIfAborted()
      return execute(run, { store, previews, changed: persist, controller, ...testOverrides })
    }).catch(error => {
      run.status = controller.signal.aborted ? 'stopped' : 'failed'
      run.message = error.message; run.finishedAt = new Date(now()).toISOString()
    }).finally(() => {
      try {
        const arm = comparison.arms[run.workflow]
        if (run.mode === 'live' && arm.runId === run.id) arm.cost = clone(run.cost)
        persist(run)
      } catch (error) { backgroundError = error.message }
      if (active === task) active = null
    })
    return run
  }
  async function getRun(runId) {
    if (!safeId.test(runId)) throw new Error('Invalid run identifier.')
    return withPreviews(async () => {
      if (closed) throw new Error('Server is shutting down.')
      if (current?.id === runId) return current
      const run = store.loadRun(runId)
      if (!run) return null
      if (archivedId && archivedId !== run.id) await previews.closeRun?.(archivedId)
      archivedId = run.id
      return restore(run)
    })
  }
  async function effort(body) {
    if (body?.action === 'reset' && active?.run.mode === 'live' && active.run.workflow === body.workflow) throw new Error('Stop the active trial before resetting this arm.')
    if ((body?.action === 'start' && body.phase === 'review') || body?.action === 'verdict') {
      const runId = comparison.arms?.[body.workflow]?.runId
      const trial = runId && (current?.id === runId ? current : store.loadRun(runId))
      if (!trial || !['complete', 'failed', 'stopped'].includes(trial.status)) throw new Error('Wait until the attached trial has finished before reviewing it.')
    }
    const next = clone(comparison)
    applyEffort(next, body, now())
    if (!next.arms.standard.runId && !next.arms.genetic.runId) next.preset = null
    comparison = next; saveSession()
    return snapshotComparison(comparison, now())
  }
  const timer = heartbeatMs > 0 ? setInterval(() => { try { if (comparison.active) saveSession() } catch (error) { backgroundError = error.message } }, heartbeatMs) : null
  timer?.unref()
  async function handle(request) {
    const { method = 'GET', url = '/', headers = {}, body } = request
    const host = headers.host
    if (host !== expected.host && !(expected.hostname === '127.0.0.1' && host === `localhost:${expected.port}`)) return { status: 403, body: { error: 'Invalid Host header.' } }
    if (host !== expected.host) {
      if (method !== 'GET' || !url.startsWith('/') || url.startsWith('//')) return { status: 403, body: { error: 'Use the canonical loopback origin.' } }
      return { status: 308, body: '', headers: { Location: expected.origin + url } }
    }
    if (method === 'POST') {
      if (headers.origin !== `http://${host}`) return { status: 403, body: { error: 'Invalid request origin.' } }
      if (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) return { status: 415, body: { error: 'Expected application/json.' } }
    }
    let pathname
    try { pathname = new URL(url, expected.origin).pathname } catch { return { status: 400, body: { error: 'Invalid URL.' } } }
    try {
      if (backgroundError) throw new Error('Persistence failed: ' + backgroundError)
      if (method === 'GET' && pathname === '/api/state') return { status: 200, body: state() }
      if (method === 'POST' && pathname === '/api/runs') return { status: 201, body: { run: await launch(body) } }
      if (method === 'POST' && pathname === '/api/stop') { if (!active) throw new Error('No active run.'); active.controller.abort(new Error('Stopped by the user.')); return { status: 200, body: { ok: true } } }
      if (method === 'POST' && pathname === '/api/effort') return { status: 200, body: { comparison: await effort(body) } }
      const source = /^\/api\/runs\/([A-Za-z0-9_-]+)\/nodes\/([A-Za-z0-9_-]+)\/source\.tar$/.exec(pathname)
      if (method === 'GET' && source) {
        const run = store.loadRun(source[1]); const node = run?.nodes?.find(n => n.id === source[2])
        if (!node) return { status: 404, body: { error: 'Candidate not found.' } }
        const artifact = store.loadArtifact(source[1], source[2]); if (!artifact) return { status: 404, body: { error: 'Candidate source unavailable.' } }
        return { status: 200, body: createCandidateArchive(artifact, { scope: `${source[1]}:${source[2]}` }), headers: { 'Content-Type': 'application/x-tar', 'Content-Disposition': `attachment; filename="candidate-${source[2]}.tar"` } }
      }
      const found = /^\/api\/runs\/([A-Za-z0-9_-]+)$/.exec(pathname)
      if (method === 'GET' && found) { const run = await getRun(found[1]); return run ? { status: 200, body: { run } } : { status: 404, body: { error: 'Run not found.' } } }
      if (method === 'GET' && Object.hasOwn(assets, pathname)) { const [file, type] = assets[pathname]; return { status: 200, body: await readFile(join(root, 'public', file)), headers: { 'Content-Type': type } } }
      return { status: 404, body: { error: 'Not found.' } }
    } catch (error) { return { status: 400, body: { error: error.message } } }
  }
  return { handle, async close() { closed = true; if (timer) clearInterval(timer); active?.controller.abort(new Error('Server shutting down.')); await active?.job; await previewQueue; await previews.close(); } }
}

export async function startApp({ port = Number(process.env.PORT || 4173), ...options } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid dashboard port.')
  const origin = `http://127.0.0.1:${port}`
  const service = await createService({ ...options, origin })
  const server = http.createServer(async (req, res) => {
    let body
    if (req.method === 'POST') {
      const chunks = []; let bytes = 0
      try {
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 100_000) { res.writeHead(413); res.end('Request too large'); return } chunks.push(chunk) }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch { res.writeHead(400); res.end('Invalid JSON'); return }
    }
    const result = await service.handle({ method: req.method, url: req.url, headers: req.headers, body })
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src http://127.0.0.1:*; connect-src 'self'; base-uri 'none'; object-src 'none'", ...result.headers }
    const payload = Buffer.isBuffer(result.body) ? result.body : JSON.stringify(result.body)
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json; charset=utf-8'
    res.writeHead(result.status, headers); res.end(payload)
  })
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) }) } catch (error) { await service.close(); throw error }
  return { server, service, async close() { await service.close(); await new Promise(resolve => server.close(resolve)) } }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile?.(join(root, '.env')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  startApp().then(({ server }) => console.log(`Genetic Vibe Coding running at http://127.0.0.1:${server.address().port}`)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
