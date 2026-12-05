import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeed } from '../candidate/model.mjs';
import { evaluateCandidate, REQUIRED_CRITERIA } from '../lib/evaluate.mjs';

test('each candidate passes the independently exercised model checks', () => {
  for (let index = 0; index < 3; index++) {
    const results = evaluateCandidate(createSeed(index), REQUIRED_CRITERIA);
    assert.deepEqual(results.map(r => r.name), REQUIRED_CRITERIA);
    assert.deepEqual(results.map(r => [r.name, r.status, r.detail]).filter(([, status]) => status !== 'pass'), []);
    assert.ok(results.every(r => r.detail.includes('browser UI was not verified')));
  }
});

test('unknown criteria remain unverified and order and duplicates are preserved', () => {
  const criteria = ['A custom criterion', REQUIRED_CRITERIA[0], 'A custom criterion'];
  const results = evaluateCandidate(createSeed(0), criteria);
  assert.deepEqual(results.map(r => r.name), criteria);
  assert.deepEqual(results.map(r => r.status), ['unverified', 'pass', 'unverified']);
});

test('custom design categories are used for submission and tracking checks', () => {
  const design = { ...createSeed(0), categories: ['Flooding', 'Graffiti'] };
  const results = evaluateCandidate(design);
  assert.deepEqual(results.filter(r => r.status !== 'pass'), []);
});

test('invalid input criteria is rejected', () => {
  assert.throws(() => evaluateCandidate(createSeed(0), 'criterion'), TypeError);
});
