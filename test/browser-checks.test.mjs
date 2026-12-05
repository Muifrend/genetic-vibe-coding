import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLiveCandidate } from '../lib/browser-checks.mjs';
import { REQUIRED_CRITERIA } from '../lib/evaluate.mjs';

test('unavailable browser never fabricates evidence or passes', async () => {
  const old = process.env.CHROME_PATH;
  process.env.CHROME_PATH = '/nonexistent/chromium-for-test';
  try {
    const criteria = [...REQUIRED_CRITERIA, 'Custom requirement'];
    const result = await checkLiveCandidate({ previewUrl: 'http://localhost:12345', criteria });
    assert.deepEqual(result.checks.map(c => c.name), criteria);
    assert.ok(result.checks.every(c => c.status === 'unverified'));
    assert.match(result.evidence, /unavailable/);
  } finally { if (old === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = old; }
});

test('criteria must be an array', async () => {
  await assert.rejects(checkLiveCandidate({ criteria: 'wrong' }), TypeError);
});

test('browser probe observes real sandboxed frame actions', async t => {
  const { existsSync } = await import('node:fs');
  const required = process.env.GVC_BROWSER_SMOKE_REQUIRED === '1';
  const chrome = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
  if (!chrome || !existsSync(chrome)) {
    if (required) throw new Error('Chromium is unavailable');
    return t.skip('Chromium is unavailable');
  }
  const { createPreviewPool } = await import('../lib/previews.mjs');
  const previews = createPreviewPool({ dashboardOrigin: 'http://127.0.0.1:4000' });
  const artifact = {
    type: 'source',
    name: 'Generated source fixture',
    approach: 'Provide both workflows on one screen.',
    html: `<button id="resident-open">Resident</button><button id="staff-open">Worker</button>
      <input id="description"><input id="location"><select id="category"><option value="">Choose</option><option value="Roads">Roads</option></select>
      <button id="submit-request">Send</button><div id="reference"></div>
      <input id="tracking-id"><button id="track-request">Track</button><div id="tracking-status"></div>
      <div id="staff-list"></div><input id="staff-reference"><select id="staff-status"><option>In progress</option></select>
      <button id="staff-save">Save</button>`,
    css: 'body { color: #222; }',
    js: `(async () => {
      const $ = id => document.getElementById(id);
      const records = await window.civicStore.get() || {};
      const list = () => $('staff-list').textContent = Object.values(records).map(record => [record.id, record.description, record.category, record.location].join(' ')).join(' | ');
      $('resident-open').onclick = () => { $('reference').textContent = ''; };
      $('staff-open').onclick = list;
      $('submit-request').onclick = async () => {
        const description = $('description').value;
        const location = $('location').value;
        const category = $('category').value;
        if (!description || !location || !category) return;
        const id = 'REF-' + String(Object.keys(records).length + 1).padStart(3, '0');
        records[id] = { id, description, location, category, status: 'Received' };
        if (!await window.civicStore.set(records)) throw new Error('Could not persist request.');
        $('reference').textContent = id;
      };
      $('track-request').onclick = () => {
        $('tracking-status').textContent = records[$('tracking-id').value]?.status || 'No request found';
      };
      $('staff-save').onclick = async () => {
        records[$('staff-reference').value].status = $('staff-status').value;
        if (!await window.civicStore.set(records)) throw new Error('Could not persist status.');
      };
    })();`,
  };
  try {
    const previewUrl = await previews.ensure('live-probe', 'source', artifact);
    const result = await checkLiveCandidate({ previewUrl, criteria: [...REQUIRED_CRITERIA, 'Custom'] });
    assert.deepEqual(result.checks.map(c => c.status), ['pass', 'pass', 'pass', 'unverified'], result.evidence);
    const invalid = { ...artifact, js: artifact.js.replace('!description || !location || !category', '!description || !location') };
    const invalidUrl = await previews.ensure('live-probe', 'missing-validation', invalid);
    const failed = await checkLiveCandidate({ previewUrl: invalidUrl });
    assert.equal(failed.checks[0].status, 'fail', failed.evidence);
  } catch (error) {
    if (!required && ['EPERM', 'EACCES'].includes(error.code)) return t.skip('Local loopback binding is restricted');
    throw error;
  } finally {
    await previews.close();
  }
});
