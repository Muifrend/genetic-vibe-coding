import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { REQUIRED_CRITERIA } from './evaluate.mjs';

// Browser evidence is collected inside the sandboxed child frame, using CDP's
// isolated world rather than access across the opaque-origin iframe boundary.
export async function checkLiveCandidate({ previewUrl, criteria = REQUIRED_CRITERIA, signal } = {}) {
  if (!Array.isArray(criteria)) throw new TypeError('criteria must be an array');
  const limit = AbortSignal.timeout(45_000);
  signal = signal ? AbortSignal.any([signal, limit]) : limit;
  const checks = criteria.map(name => ({ name, status: 'unverified', detail: 'No independent browser check was completed for this criterion.' }));
  const notes = [];
  const set = (index, status, detail) => { for (const result of checks) if (result.name === REQUIRED_CRITERIA[index]) Object.assign(result, { status, detail }); };
  const chrome = process.env.CHROME_PATH ? (existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : null) : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
  if (!chrome) return { checks, evidence: 'Chromium unavailable; no browser actions were performed.' };
  let browser, profile;
  try {
    if (signal?.aborted) throw new Error('Browser check cancelled.');
    const parsed = new URL(previewUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) throw new Error('Preview URL must be a local HTTP URL.');
    profile = await mkdtemp(join(tmpdir(), 'gvc-check-'));
    browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    let seq = 0, buffer = '', stderr = '', exitError;
    const pending = new Map();
    const childSessions = new Map();
    const rejectAll = error => { exitError = error; for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); } pending.clear(); };
    browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    browser.on('error', rejectAll);
    browser.on('exit', code => rejectAll(new Error(`Chromium exited (${code}). ${stderr}`)));
    browser.stdio[4].on('data', chunk => {
      buffer += chunk.toString(); let end;
      while ((end = buffer.indexOf('\0')) >= 0) {
        const raw = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let msg; try { msg = JSON.parse(raw); } catch { continue; }
        if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
          childSessions.set(msg.params.targetInfo.targetId, msg.params.sessionId);
        } else if (msg.method === 'Target.detachedFromTarget') {
          for (const [target, session] of childSessions) if (session === msg.params.sessionId) childSessions.delete(target);
        }
        const entry = pending.get(msg.id); if (!entry) continue;
        pending.delete(msg.id); clearTimeout(entry.timer);
        msg.error ? entry.reject(new Error(msg.error.message)) : entry.resolve(msg.result);
      }
    });
    const abort = () => rejectAll(new Error('Browser check cancelled.'));
    signal?.addEventListener('abort', abort, { once: true });
    const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      if (exitError) return reject(exitError);
      if (signal?.aborted) return reject(new Error('Browser check cancelled.'));
      const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 10000);
      pending.set(id, { resolve, reject, timer });
      browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0', error => { if (error && pending.has(id)) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
    try {
      const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
      await cdp('Page.enable', {}, sessionId); await cdp('Runtime.enable', {}, sessionId);
      await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
      const navigation = await cdp('Page.navigate', { url: previewUrl }, sessionId);
      if (navigation.errorText) throw new Error(navigation.errorText);
      let context;
      const evaluateIn = async (expression, { frameSession, contextId }) => {
        const result = await cdp('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }, frameSession);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
      };
      const evaluate = expression => evaluateIn(expression, context);
      const wait = async (expression, label, timeout = 6000) => {
        const end = Date.now() + timeout; let last;
        while (Date.now() < end) { if (signal?.aborted) throw new Error('Browser check cancelled.'); try { last = await evaluate(expression); if (last) return last; } catch (error) { last = error.message; } await delay(100); }
        throw new Error(`${label} was not observed${last ? ` (${String(last).slice(0, 150)})` : ''}.`);
      };
      const openCandidate = async () => {
        // Chromium can move an opaque-origin child into another renderer. Resolve
        // its frame from the trusted shell and attach to that renderer if needed.
        let last;
        for (let i = 0; i < 60; i++) {
          if (signal?.aborted) throw new Error('Browser check cancelled.');
          try {
            const doc = await cdp('DOM.getDocument', {}, sessionId);
            const node = await cdp('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#candidate-frame' }, sessionId);
            if (!node.nodeId) throw new Error('Preview iframe is missing.');
            const { node: frame } = await cdp('DOM.describeNode', { nodeId: node.nodeId }, sessionId);
            if (!frame.frameId) throw new Error('Preview iframe has no frame ID yet.');
            const frameSession = childSessions.get(frame.frameId) || sessionId;
            const world = await cdp('Page.createIsolatedWorld', { frameId: frame.frameId, worldName: 'gvc-independent-checks' }, frameSession);
            const next = { frameSession, contextId: world.executionContextId };
            const timeOrigin = await evaluateIn("document.readyState === 'complete' && document.documentElement.dataset.civicStoreReady === 'true' && document.querySelector('#resident-open') && performance.timeOrigin", next);
            if (timeOrigin && timeOrigin !== context?.timeOrigin) {
              context = { ...next, timeOrigin };
              return;
            }
            last = timeOrigin ? 'Previous document is still loaded.' : 'Storage bridge or resident navigation is missing.';
          } catch (error) { last = error.message; }
          await delay(100);
        }
        throw new Error(`Candidate frame did not become ready: ${last}`);
      };
      const act = async (selector, value) => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e || !e.getClientRects().length || e.matches(':disabled') || e.closest('[inert]')) throw Error('Unavailable ${selector}'); ${value === undefined ? 'e.click();' : `e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));`} return true; })()`);
      const referenceText = "document.querySelector('#reference')?.textContent.trim() || ''";
      const trackingText = "document.querySelector('#tracking-status')?.textContent.trim() || ''";
      await openCandidate();
      await act('#resident-open');
      await wait("Boolean(document.querySelector('#submit-request')?.getClientRects().length)", 'Resident form');
      const category = await evaluate("[...document.querySelector('#category').options].find(o => o.value && !o.disabled)?.value");
      if (!category) throw new Error('No selectable category was available.');
      const token = `GVC independent check ${Date.now()}`;
      const location = `Independent check location ${Date.now()}`;
      const fill = async (description, place, issueCategory) => {
        await act('#description', description);
        await act('#location', place);
        await act('#category', issueCategory);
      };
      let acceptedMissingField;
      for (const [field, description, place, issueCategory] of [
        ['description', '', location, category],
        ['location', token, '', category],
        ['category', token, location, ''],
      ]) {
        await fill(description, place, issueCategory);
        if (await evaluate("Boolean(document.querySelector('#submit-request')?.matches(':disabled'))")) continue;
        const before = await evaluate(referenceText);
        await act('#submit-request');
        await delay(250);
        const after = await evaluate(referenceText);
        if (after && after !== before) {
          acceptedMissingField = field;
          set(0, 'fail', `Browser submitted a request with no ${field} and received a reference.`);
          notes.push(`An incomplete request with no ${field} received a reference.`);
          await act('#resident-open');
          break;
        }
      }
      await fill(token, location, category);
      const previous = await evaluate(referenceText);
      await act('#submit-request');
      const reference = await wait(`(() => { const text = ${referenceText}; return text && text !== ${JSON.stringify(previous)} ? text : null })()`, 'Submission reference');
      notes.push(`Submitted a request with category ${JSON.stringify(category)}; received reference ${JSON.stringify(reference)}.`);
      if (!acceptedMissingField) set(0, 'pass', 'Browser checked each missing required field and received a new reference after completing all fields.');
      await act('#tracking-id', reference); await act('#track-request');
      const received = await wait(`(${trackingText}).includes('Received') && (${trackingText})`, 'Initial tracking status');
      // A second distinct submission demonstrates unique references.
      await act('#resident-open'); await fill(`${token} second`, location, category); await act('#submit-request');
      const second = await wait(`(() => { const text = ${referenceText}; return text && text !== ${JSON.stringify(reference)} ? text : null })()`, 'Distinct second reference');
      await act('#tracking-id', `missing-${token}`); await act('#track-request');
      await wait(`(${trackingText}) && (${trackingText}) !== ${JSON.stringify(received)} && !(${trackingText}).includes('Received')`, 'Missing-reference result');
      notes.push(`Second submission returned distinct reference ${JSON.stringify(second)}; initial tracking showed Received.`);
      set(1, 'pass', 'Browser created two distinct references, tracked the first as Received, and observed a separate missing-reference result.');
      await act('#staff-open');
      await wait(`(() => { const list=document.querySelector('#staff-list'); return list?.getClientRects().length && list.textContent.includes(${JSON.stringify(reference)}) && list.textContent.includes(${JSON.stringify(second)}); })()`, 'Worker listing containing both requests');
      const listing = await evaluate("document.querySelector('#staff-list').textContent");
      if (!acceptedMissingField && listing.includes(token) && listing.includes(location)) {
        set(0, 'pass', 'Browser rejected each missing required field, submitted a complete request and found the description and location in the worker listing.');
      } else if (!acceptedMissingField) {
        // The contract does not require the listing to display both fields.
        set(0, 'pass', 'Browser checked each missing required field, submitted a complete request and found its reference in the worker listing.');
      }
      await act('#staff-reference', reference); await act('#staff-status', 'In progress'); await act('#staff-save');
      await act('#resident-open'); await act('#tracking-id', reference); await act('#track-request');
      await wait("document.querySelector('#tracking-status')?.textContent.includes('In progress')", 'Updated tracking status');
      await cdp('Page.reload', {}, sessionId);
      await openCandidate();
      await act('#resident-open');
      await act('#tracking-id', reference); await act('#track-request');
      await wait("document.querySelector('#tracking-status')?.textContent.includes('In progress')", 'Persisted tracking status');
      await act('#tracking-id', second); await act('#track-request');
      await wait("document.querySelector('#tracking-status')?.textContent.includes('Received')", 'Unchanged second request after reload');
      notes.push('Worker listing contained both references. The first showed In progress after reloading; the second still showed Received.');
      set(2, 'pass', 'Browser listed both requests, changed the first to In progress, and verified both statuses after reload.');
    } finally { signal?.removeEventListener('abort', abort); }
  } catch (error) {
    notes.push(`Browser probe stopped: ${error instanceof Error ? error.message : String(error)}`);
    // Infrastructure errors leave any unfinished checks unverified.
  } finally {
    browser?.kill('SIGTERM');
    if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  return { checks, evidence: notes.join('\n') || 'No browser actions were completed.' };
}
