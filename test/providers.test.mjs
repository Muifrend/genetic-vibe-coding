import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_CRITERIA } from '../lib/evaluate.mjs';
import { estimateCallBudget, implementCandidate, judgeCandidate, planChoices, providerCapabilities } from '../lib/providers.mjs';

const keyPattern = /^(OPENAI_API_KEY|OPEN_AI_API_KEY|SHISA_API_KEY|IMPLEMENTER_.*|JUDGE_.*)$/;
const savedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => keyPattern.test(name)));
const realFetch = globalThis.fetch;
const source = {
  name: 'Town Desk',
  approach: 'Keep the resident form on one page and group worker tasks by status.',
  html: '<main><h1>Town Desk</h1><div id="status"></div></main>',
  css: 'main { max-width: 40rem; }',
  js: 'document.querySelector("#status").textContent = "Ready";',
};
const criterion = REQUIRED_CRITERIA[0];
const args = { brief: 'Help a resident report a broken light.', criteria: [criterion], direction: 'Simplicity', generation: 0, workflow: 'genetic', index: 0 };
const checks = [{ name: criterion, status: 'pass', detail: 'Browser confirmed a new submission.' }];
const goodVerdict = { criteria: checks, reason: 'The independent check passed.', stop: true, quality: 86 };
const use = { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 } };

function resetEnv() {
  for (const name of Object.keys(process.env)) if (keyPattern.test(name)) delete process.env[name];
}

beforeEach(() => {
  resetEnv();
  process.env.OPEN_AI_API_KEY = 'test-openai-key';
});
afterEach(() => {
  resetEnv();
  Object.assign(process.env, savedEnv);
  globalThis.fetch = realFetch;
});

function mockCompletion(value, capture = () => {}, usage = use) {
  globalThis.fetch = async (url, options) => {
    capture(url, options, JSON.parse(options.body));
    return Response.json({
      choices: [{ message: { content: JSON.stringify(value) }, finish_reason: 'stop' }],
      usage,
    });
  };
}

test('Shisa writes standalone source from parent state; custom price covers all reported token types', async () => {
  process.env.SHISA_API_KEY = 'test-shisa-key';
  process.env.IMPLEMENTER_INPUT_USD_PER_MILLION = '1';
  process.env.IMPLEMENTER_OUTPUT_USD_PER_MILLION = '2';
  process.env.IMPLEMENTER_CACHED_INPUT_USD_PER_MILLION = '0.5';
  process.env.IMPLEMENTER_CACHE_WRITE_USD_PER_MILLION = '1.25';
  const usage = [];
  mockCompletion(source, (url, options, body) => {
    assert.equal(url, 'https://api.shisa.ai/openai/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer test-shisa-key');
    assert.equal(body.model, 'shisa-ai/shisa-v2.1-llama3.3-70b');
    assert.equal(body.max_tokens, 8000);
    assert.equal(body.response_format, undefined);
    assert.equal(JSON.parse(body.messages[1].content).parentDesign.js, source.js);
    assert.match(body.messages[0].content, /#staff-save/);
  });
  const input = { ...args, parentDesign: source, onUsage: record => usage.push(record) };
  const result = await implementCandidate(input);
  assert.deepEqual(result, source);
  assert.equal(usage[0].role, 'implementation');
  assert.equal(usage[0].usd, (7 + 1 + 1.25 + 10) / 1e6);
  assert.ok(estimateCallBudget('implementation', input) > usage[0].usd);
});

test('Shisa without account rates has countable usage but unknown dollars', async () => {
  process.env.SHISA_API_KEY = 'test-shisa-key';
  const usage = [];
  mockCompletion(source);
  assert.equal(estimateCallBudget('implementation', args), null);
  await implementCandidate({ ...args, onUsage: r => usage.push(r) });
  assert.equal(usage[0].inputTokens, 10);
  assert.equal(usage[0].usd, null);
});

test('bad generated source still records a completed, billable call', async () => {
  const usage = [];
  mockCompletion({ name: 'Missing JS' });
  await assert.rejects(implementCandidate({ ...args, onUsage: r => usage.push(r) }), /must return/);
  assert.equal(usage.length, 1);
  assert.ok(usage[0].usd > 0);
});

test('judge uses a separate OpenAI model and full source and validates all criteria', async () => {
  const usage = [];
  mockCompletion(goodVerdict, (url, options, body) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-openai-key');
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.ok(body.max_completion_tokens > 0);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.deepEqual(JSON.parse(body.messages[1].content).design, source);
  });
  assert.deepEqual(await judgeCandidate({ ...args, checks, design: source, onUsage: r => usage.push(r) }), goodVerdict);
  assert.equal(usage[0].role, 'judge');
  assert.ok(estimateCallBudget('judge', { ...args, checks, design: source }) > usage[0].usd);
  const differentName = [{ ...checks[0], name: 'Something else' }];
  mockCompletion({ ...goodVerdict, criteria: differentName });
  await assert.rejects(judgeCandidate({ ...args, checks, design: source }), /one valid evidence statement/);
});

test('a judge cannot promote a required check with a failed result or missing browser evidence', async () => {
  mockCompletion(goodVerdict);
  for (const status of ['unverified', 'fail']) {
    const input = { ...args, checks: [{ name: criterion, status, detail: 'Browser evidence unavailable or failed.' }], design: source };
    const verdict = await judgeCandidate(input);
    assert.equal(verdict.stop, false);
    assert.equal(verdict.criteria[0].status, status);
  }
});

test('provider errors omit the body and report unknown billing once', async () => {
  globalThis.fetch = async () => new Response('should-never-be-printed', { status: 401 });
  const usage = [];
  await assert.rejects(implementCandidate({ ...args, onUsage: r => usage.push(r) }), { message: 'Implementation provider returned HTTP 401. Check the API key.' });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].usd, null);
  assert.equal(usage[0].outputTokens, null);
});

test('abort before dispatch makes no model call and records no usage', async () => {
  let attempted = false;
  globalThis.fetch = async () => { attempted = true; };
  const usage = [];
  await assert.rejects(implementCandidate({ ...args, signal: AbortSignal.abort(), onUsage: r => usage.push(r) }));
  assert.equal(attempted, false);
  assert.equal(usage.length, 0);
});

test('a custom endpoint cannot inherit the OpenAI judge key and identical models cannot self-judge', async () => {
  process.env.IMPLEMENTER_BASE_URL = 'https://example.invalid/v1';
  process.env.IMPLEMENTER_MODEL = 'example-model';
  assert.equal(providerCapabilities().live, false);
  process.env.IMPLEMENTER_BASE_URL = 'http://127.0.0.1:8080/v1';
  assert.equal(providerCapabilities().live, true);
  mockCompletion(source, (_, options) => assert.equal(options.headers.Authorization, undefined));
  await implementCandidate(args);
  process.env.IMPLEMENTER_MODEL = 'gpt-6.1-terra';
  assert.equal(providerCapabilities().live, false);
});

test('oversized body returns a bounded error without treating missing usage as zero', async () => {
  globalThis.fetch = async () => new Response('x'.repeat(270_000));
  const usage = [];
  await assert.rejects(implementCandidate({ ...args, onUsage: r => usage.push(r) }), /oversized response/);
  assert.equal(usage[0].usd, null);
});

test('choice planner uses the implementation provider and accounts for its own call', async () => {
  process.env.SHISA_API_KEY = 'test-shisa-key';
  process.env.IMPLEMENTER_INPUT_USD_PER_MILLION = '2';
  process.env.IMPLEMENTER_OUTPUT_USD_PER_MILLION = '3';
  const usage = [];
  const plan = {
    decision: 'How should staff prioritize new requests?',
    choices: [
      { direction: 'Chronological inbox', approach: 'Sort the queue by submission time, prioritizing age.' },
      { direction: 'Category triage', approach: 'Group new tickets by service team before ordering by age.' },
    ],
  };
  mockCompletion(plan, (url, options, body) => {
    assert.equal(url, 'https://api.shisa.ai/openai/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-shisa-key');
    assert.equal(body.max_tokens, 1500);
    const context = JSON.parse(body.messages[1].content);
    assert.deepEqual(context.parentDesign, source);
    assert.deepEqual(context.directions, ['Simplicity', 'Maintainability']);
    assert.deepEqual(context.feedback, 'Workers need to scan new reports faster.');
    assert.equal(context.count, 2);
  });
  const input = { ...args, directions: ['Simplicity', 'Maintainability'], count: 2, generation: 1, parentDesign: source, feedback: 'Workers need to scan new reports faster.', onUsage: r => usage.push(r) };
  assert.deepEqual(await planChoices(input), plan);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].role, 'orchestration');
  assert.equal(usage[0].usd, (10 * 2 + 5 * 3) / 1e6);
  assert.ok(estimateCallBudget('orchestration', input) > usage[0].usd);
});

test('invalid count makes no call; incomplete and duplicate returned plans are rejected and metered', async () => {
  const choice = { direction: 'Inbox', approach: 'Read requests from oldest to newest.' };
  const usage = [];
  const input = { ...args, directions: ['Simplicity'], count: 2, onUsage: r => usage.push(r) };
  mockCompletion({ decision: 'Pick an ordering.', choices: [choice] });
  await assert.rejects(planChoices({ ...input, count: 5 }), /between one and four/);
  assert.equal(usage.length, 0);
  await assert.rejects(planChoices(input), /exactly 2/);
  mockCompletion({ decision: 'Pick an ordering.', choices: [choice, { ...choice, direction: ' different ' }] });
  await assert.rejects(planChoices(input), /repeated/);
  assert.equal(usage.length, 2);
  assert.ok(usage.every(r => r.role === 'orchestration' && r.usd > 0));
});
