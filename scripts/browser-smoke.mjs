#!/usr/bin/env node
// End-to-end smoke test using Chrome's DevTools pipe; no npm dependencies.
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
try {
  await mkdir(join(profile, 'data'))
  server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', GVC_DATA_DIR: join(profile, 'data') }, stdio: ['ignore', 'pipe', 'pipe'] })
  let serverLog = ''
  server.stdout.on('data', x => serverLog += x); server.stderr.on('data', x => serverLog += x)
  const deadline = Date.now() + 15000
  while (true) {
    try { const response = await fetch(`${base}/api/state`); if (response.ok) break } catch {}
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
    throw new Error(`Timed out waiting for ${label}; last result: ${JSON.stringify(last)}`)
  }
  const dashboard = await page(base)
  await waitFor(dashboard, "document.readyState === 'complete' && document.querySelectorAll('#graph .tree-node').length >= 4 && document.querySelectorAll('#graph path').length >= 3", 'dashboard lineage with three branches')
  console.log('PASS dashboard loads and renders lineage')
  // Candidate-specific interactions are below.
  const sources = await waitFor(dashboard, `(() => { const frames = [...document.querySelectorAll('#previewGrid iframe')]; return frames.length === 3 && frames.every(f => f.src) ? frames.map(f => f.src) : null })()`, 'three preview iframes', 15000)
  if (new Set(sources).size !== 3) throw new Error('Preview slots do not point to three distinct candidates.')
  console.log('PASS three distinct preview iframe URLs')
  const layouts = new Set()
  for (const source of sources) {
    const p = await page(source)
    const layout = await waitFor(p, "document.body.dataset.layout", `candidate at ${source}`)
    layouts.add(layout)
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
    await cdp('Page.reload', {}, p.sessionId)
    await waitFor(p, "document.body.dataset.layout && document.querySelector('.nav')", `${layout} reload`)
    await click('Track')
    await input('#tracking', reference)
    await click('Find request')
    await waitFor(p, `document.querySelector('.lookup-result')?.textContent.includes(${JSON.stringify(reference)}) && document.querySelector('.lookup-result')?.textContent.includes('Resolved')`, `${layout} persisted tracking`)
    console.log(`PASS ${layout}: submit, track, staff update, reload, track updated status`)
    await cdp('Target.closeTarget', { targetId: p.targetId })
  }
  for (const expected of ['guided', 'compact', 'queue']) if (!layouts.has(expected)) throw new Error(`Expected the seeded ${expected} layout among previews; got ${[...layouts].join(', ')}.`)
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
  await delay(200)
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
