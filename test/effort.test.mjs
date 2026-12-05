import test from 'node:test';
import assert from 'node:assert/strict';
import { createComparison, attachTrial, assertTrialAllowed, applyEffort, snapshotComparison } from '../lib/effort.mjs';
const run = (workflow = 'standard', extra = {}) => ({ id: workflow + '-1', workflow, mode: 'live', brief: 'A service app', criteria: ['Submit', 'Review'], ...extra });
test('measures only active time and counts review verdict', () => {
  const c = createComparison(); attachTrial(c, run(), 0);
  applyEffort(c, { action: 'start', workflow: 'standard', phase: 'requirements' }, 1000);
  applyEffort(c, { action: 'respond', workflow: 'standard', phase: 'requirements' }, 2000);
  assert.equal(snapshotComparison(c, 4000).arms.standard.phases.requirements.seconds, 3);
  assert.equal(c.arms.standard.phases.requirements.seconds, 0);
  applyEffort(c, { action: 'pause', workflow: 'standard' }, 5000);
  applyEffort(c, { action: 'start', workflow: 'standard', phase: 'review' }, 15000);
  applyEffort(c, { action: 'verdict', workflow: 'standard', verdict: 'needs-work', note: 'Missing status' }, 18000);
  assert.deepEqual(c.arms.standard.phases.requirements, { seconds: 4, interactions: 1, timed: true });
  assert.deepEqual(c.arms.standard.phases.review, { seconds: 3, interactions: 1, timed: true });
  assert.equal(c.arms.standard.note, 'Missing status'); assert.equal(c.active, null);
});
test('freezes inputs, prevents overwrite, accepts same-run cost update', () => {
  const c = createComparison(); attachTrial(c, run());
  assert.throws(() => assertTrialAllowed(c, run('genetic', { brief: 'Different' })));
  assert.throws(() => attachTrial(c, run('standard', { id: 'another' })));
  attachTrial(c, run('standard', { cost: { usd: 0.25, detail: 'Measured' } }));
  attachTrial(c, run('genetic')); assert.deepEqual(c.order, ['standard', 'genetic']);
  assert.equal(c.arms.standard.cost.usd, 0.25);
  applyEffort(c, { action: 'reset', workflow: 'standard' });
  assert.throws(() => attachTrial(c, run('standard', { brief: 'Different' })));
  applyEffort(c, { action: 'reset', workflow: 'genetic' });
  assert.equal(c.brief, null);
});
test('rehearsals never attach or alter metrics', () => {
  const c = createComparison(); attachTrial(c, run('standard', { mode: 'rehearsal' }));
  assert.deepEqual(c, createComparison());
  assert.throws(() => applyEffort(c, { action: 'start', workflow: 'standard', phase: 'review' }));
});
test('rejects invalid actions and preserves active state on invalid timing', () => {
  const c = createComparison(); attachTrial(c, run());
  applyEffort(c, { action: 'start', workflow: 'standard', phase: 'review' }, 100);
  assert.throws(() => applyEffort(c, { action: 'start', workflow: 'standard', phase: 'review' }, 110));
  assert.throws(() => applyEffort(c, { action: 'pause', workflow: 'standard' }, 99));
  assert.throws(() => applyEffort(c, { action: 'respond', workflow: 'standard', phase: 'implementation' }, 110));
  assert.ok(c.active);
});
test('captures requirements before launch and distinguishes untimed responses', () => {
  const c = createComparison();
  applyEffort(c, { action: 'respond', workflow: 'standard', phase: 'requirements' }, 10);
  assert.equal(c.arms.standard.phases.requirements.timed, false);
  applyEffort(c, { action: 'start', workflow: 'standard', phase: 'requirements' }, 1000);
  attachTrial(c, run('standard', { cost: { usd: null, detail: 'Unavailable' } }), 4000);
  assert.equal(c.active, null);
  assert.deepEqual(c.arms.standard.phases.requirements, { seconds: 3, interactions: 1, timed: true });
  assert.equal(c.arms.standard.cost.usd, null);
});
