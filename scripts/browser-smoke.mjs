#!/usr/bin/env node
// End-to-end smoke test using Chrome's DevTools pipe; no npm dependencies.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { createCandidateArchive } from '../lib/archive.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'

const root = fileURLToPath(new URL('..', import.meta.url))
const candidates = [process.env.CHROME_PATH, process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean)
const chrome = candidates.find(existsSync)
if (!chrome) throw new Error('Chrome or Chromium was not found. Set CHROME_BIN to its executable path.')
const port = Number(process.env.SMOKE_PORT || 18764)
const base = `http://127.0.0.1:${port}`
const profile = await mkdtemp(join(tmpdir(), 'gvc-smoke-'))
let server, browser
const staticServers = []

async function openArchive(bytes, folder) {
  const path = join(profile, folder)
  await mkdir(path)
  // Both archives originate from this smoke run's export path.
  execFileSync('tar', ['-xf', '-', '-C', path], { input: bytes, timeout: 10000 })
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' }
  const staticServer = createServer(async (request, response) => {
    const route = new URL(request.url, 'http://localhost').pathname
    const name = route === '/' ? 'index.html' : route.slice(1)
    if (!/^[a-z][a-z0-9.-]*$/.test(name) || !mime[extname(name)]) {
      response.writeHead(404).end()
      return
    }
    try {
      const body = await readFile(join(path, name))
      response.writeHead(200, { 'Content-Type': mime[extname(name)], 'Cache-Control': 'no-store' }).end(body)
    } catch { response.writeHead(404).end() }
  })
  staticServer.listen(0, '127.0.0.1')
  await once(staticServer, 'listening')
  staticServers.push(staticServer)
  return 'http://127.0.0.1:' + staticServer.address().port + '/'
}
try {
  await mkdir(join(profile, 'data'))
  server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', GVC_DATA_DIR: join(profile, 'data') }, stdio: ['ignore', 'pipe', 'pipe'] })
  let serverLog = ''
  server.stdout.on('data', x => serverLog += x); server.stderr.on('data', x => serverLog += x)
  const deadline = Date.now() + 15000
  while (true) {
    // Never inspect another service if the configured port was already occupied.
    if (serverLog.includes('Genetic Vibe Coding running at ' + base)) break
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`Server did not become ready at ${base}.${/EPERM|EACCES/.test(serverLog) ? ' Local loopback binding may be restricted; run this script outside the sandbox.' : ''} Server output: ${serverLog}`)
    await delay(200)
  }
  browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${join(profile, 'chrome')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
  let stderr = '', buffer = '', seq = 0
  browser.stderr.on('data', x => stderr += x)
  const pending = new Map()
  browser.stdio[4].on('data', chunk => {
    buffer += chunk.toString()
    let end
    while ((end = buffer.indexOf('\0')) >= 0) {
      const packet = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1)
      if (!packet.id || !pending.has(packet.id)) continue
      const { resolve, reject, timer } = pending.get(packet.id); pending.delete(packet.id); clearTimeout(timer)
      packet.error ? reject(new Error(packet.error.message)) : resolve(packet.result)
    }
  })
  browser.on('exit', (code) => { for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error(`Chromium exited (${code}): ${stderr}`)) } pending.clear() })
  function cdp(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}. ${stderr}`)) }, 15000)
      pending.set(id, { resolve, reject, timer })
      browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0')
    })
  }
  async function page(url) {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true })
    await cdp('Page.enable', {}, sessionId); await cdp('Runtime.enable', {}, sessionId)
    await cdp('Page.navigate', { url }, sessionId)
    return { sessionId, targetId }
  }
  async function evaluate(p, expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, p.sessionId)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  async function waitFor(p, expression, label, timeout = 10000) {
    const until = Date.now() + timeout
    let last
    while (Date.now() < until) {
      try { last = await evaluate(p, expression); if (last) return last } catch (e) { last = e.message }
      await delay(100)
    }
    const visible = await evaluate(p, "({url:location.href,title:document.title,text:document.body?.innerText.slice(0,1200)})").catch(error => error.message)
    throw new Error(`Timed out waiting for ${label}; last result: ${JSON.stringify(last)}. Page: ${JSON.stringify(visible)}`)
  }
  const initial = await (await fetch(base + '/api/state', { signal: AbortSignal.timeout(8000) })).json()
  if (initial.run?.mode !== 'rehearsal' || initial.run.workflow !== 'genetic' || initial.run.status !== 'complete') {
    throw new Error('The temporary workspace did not start with a completed fictional rehearsal.')
  }
  const dashboard = await page(base)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, dashboard.sessionId)
  await waitFor(dashboard, "document.readyState === 'complete' && document.querySelectorAll('#graph .tree-node').length >= 4 && document.querySelectorAll('#graph path').length >= 3", 'dashboard lineage with three branches')
  console.log('PASS dashboard loads and renders lineage')
  // Candidate-specific interactions are below.
  const sources = await waitFor(dashboard, `(() => { const frames = [...document.querySelectorAll('#previewGrid iframe')]; return frames.length === 3 && frames.every(f => f.src) ? frames.map(f => f.src) : null })()`, 'three preview iframes', 15000)
  if (new Set(sources).size !== 3) throw new Error('Preview slots do not point to three distinct candidates.')
  console.log('PASS three distinct preview iframe URLs')
  if (process.env.GVC_SCREENSHOT_PATH) {
    for (const source of sources) {
      const preview = await page(source)
      await waitFor(preview, "document.body.dataset.layout && document.querySelector('h1')", 'fresh civic preview at ' + source)
      await cdp('Target.closeTarget', { targetId: preview.targetId })
    }
    await cdp('Page.bringToFront', {}, dashboard.sessionId)
    await evaluate(dashboard, "document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))")
    const shot = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true }, dashboard.sessionId)
    const output = resolve(process.env.GVC_SCREENSHOT_PATH)
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, Buffer.from(shot.data, 'base64'))
    console.log('PASS captured fresh rehearsal dashboard at 1440 × 1000')
  }
  async function exerciseCivicApp(source) {
    const p = await page(source)
    const layout = await waitFor(p, "document.body.dataset.layout", `candidate at ${source}`)
    const click = async label => evaluate(p, `(() => { const e = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === ${JSON.stringify(label)}); if (!e) throw Error('Missing button ' + ${JSON.stringify(label)}); e.click(); return true })()`)
    const input = async (selector, value) => evaluate(p, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) throw Error('Missing field ' + ${JSON.stringify(selector)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
    if (layout === 'queue') await click('Report')
    const fill = async () => evaluate(p, `(() => { for (const e of document.querySelectorAll('.report-form [name]')) { e.value = e.name === 'category' ? e.options[1].value : e.name === 'location' ? 'Smoke test location' : 'Smoke test broken light'; e.dispatchEvent(new Event('input', { bubbles: true })); } return true })()`)
    if (layout === 'guided') {
      for (let i = 0; i < 3; i++) { await fill(); await evaluate(p, "document.querySelector('.report-form').requestSubmit()") }
    } else { await fill(); await evaluate(p, "document.querySelector('.report-form').requestSubmit()") }
    const reference = await waitFor(p, "document.querySelector('.reference')?.textContent", `${layout} receipt`)
    await click('Track this request')
    await waitFor(p, `document.querySelector('.lookup-result')?.textContent.includes(${JSON.stringify(reference)}) && document.querySelector('.lookup-result')?.textContent.includes('Received')`, `${layout} initial tracking`)
    await click('Staff')
    await input(`[id="status-${reference}"]`, 'Resolved')
    await evaluate(p, `(() => { const e = document.getElementById(${JSON.stringify('status-' + reference)}); e.closest('.ticket').querySelector('button').click(); return true })()`)
    await waitFor(p, `document.querySelector('#announcement')?.textContent.includes(${JSON.stringify(reference + ' is Resolved')})`, `${layout} staff save`)
    const previousDocument = await evaluate(p, 'performance.timeOrigin')
    await cdp('Page.reload', {}, p.sessionId)
    await waitFor(p, `performance.timeOrigin !== ${previousDocument} && document.body?.dataset.layout && document.querySelector('.nav')`, `${layout} reload`)
    await click('Track')
    await input('#tracking', reference)
    await click('Find request')
    await waitFor(p, `document.querySelector('.lookup-result')?.textContent.includes(${JSON.stringify(reference)}) && document.querySelector('.lookup-result')?.textContent.includes('Resolved')`, `${layout} persisted tracking`)
    console.log(`PASS ${layout}: submit, track, staff update, reload, track updated status`)
    await cdp('Target.closeTarget', { targetId: p.targetId })
    return layout
  }
  const layouts = new Set()
  for (const source of sources) layouts.add(await exerciseCivicApp(source))
  for (const expected of ['guided', 'compact', 'queue']) if (!layouts.has(expected)) throw new Error(`Expected the seeded ${expected} layout among previews; got ${[...layouts].join(', ')}.`)
  const selected = initial.run.nodes.find(node => node.id === initial.run.outputIds[0])
  if (!selected?.sourceUrl) throw new Error('Selected rehearsal output is missing its source download.')
  const exportResponse = await fetch(new URL(selected.sourceUrl, base), { signal: AbortSignal.timeout(10000) })
  if (!exportResponse.ok || !exportResponse.headers.get('content-type')?.includes('tar')) {
    throw new Error('Source download failed with HTTP ' + exportResponse.status)
  }
  const independent = await openArchive(Buffer.from(await exportResponse.arrayBuffer()), 'rehearsal-archive')
  await exerciseCivicApp(independent)
  console.log('PASS downloaded rehearsal archive runs independently on a plain static server')

  // A fixed source-format fixture exercises the exported storage bridge without model credentials.
  const archive = createCandidateArchive({
    type: 'source', name: 'Fixture desk', approach: 'Small saved message',
    html: '<label>Issue <input id="issue"></label><button id="save">Save</button><p id="saved"></p>',
    css: 'p { font-weight: bold; }',
    js: `(async () => {
      const saved = document.querySelector('#saved');
      saved.textContent = (await civicStore.get())?.issue || 'No reports';
      document.querySelector('#save').addEventListener('click', async () => {
        const issue = document.querySelector('#issue').value;
        if (await civicStore.set({ issue })) saved.textContent = issue;
      });
    })();`,
  }, { scope: 'export-smoke' })
  const sourceOrigin = await openArchive(archive, 'source-archive')
  const sourcePage = await page(sourceOrigin)
  await waitFor(sourcePage, "document.querySelector('#saved')?.textContent === 'No reports'", 'fresh exported source')
  await evaluate(sourcePage, "document.querySelector('#issue').value = 'Elm Street fixture'; document.querySelector('#save').click(); true")
  await waitFor(sourcePage, "document.querySelector('#saved')?.textContent === 'Elm Street fixture'", 'exported bridge save')
  await cdp('Page.navigate', { url: 'about:blank' }, sourcePage.sessionId)
  await waitFor(sourcePage, "location.href === 'about:blank'", 'leaving exported source')
  await cdp('Page.navigate', { url: sourceOrigin }, sourcePage.sessionId)
  await waitFor(sourcePage, "document.querySelector('#saved')?.textContent === 'Elm Street fixture'", 'independent persisted source')
  await cdp('Target.closeTarget', { targetId: sourcePage.targetId })
  console.log('PASS exported source fixture and storage bridge survive reopening the standalone app')

  const sourceProbe = spawn(process.execPath, ['--test', 'test/browser-checks.test.mjs'], {
    cwd: root,
    env: { ...process.env, CHROME_PATH: chrome, GVC_BROWSER_SMOKE_REQUIRED: '1' },
    stdio: 'inherit',
  })
  const [probeExit] = await once(sourceProbe, 'exit')
  if (probeExit !== 0) throw new Error('Generated source preview did not pass the browser probe.')
  console.log('All browser smoke checks passed.')
} catch (error) {
  console.error(`FAIL ${error.stack || error}`)
  process.exitCode = 1
} finally {
  browser?.kill('SIGTERM')
  server?.kill('SIGTERM')
  for (const service of staticServers) {
    service.closeAllConnections()
    await new Promise(resolveClose => service.close(resolveClose))
  }
  await delay(200)
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
