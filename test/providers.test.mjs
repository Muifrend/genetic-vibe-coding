import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCallBudget, implementCandidate, judgeCandidate, planChoices, planVerification, providerCapabilities, publicVerificationContract, RetryableProviderError } from '../lib/providers.mjs';

const keyPattern = /^(OPENAI_API_KEY|OPEN_AI_API_KEY|SHISA_API_KEY|IMPLEMENTER_.*|JUDGE_.*|GVC_SHELL_IMAGE|GVC_TOOLCHAIN_DESCRIPTION)$/;
const savedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => keyPattern.test(name)));
const realFetch = globalThis.fetch;
const source = {
  name: 'Word Count',
  approach: 'Stream input from standard input so pipelines can process large files.',
  files: [{ path: 'count.py', content: 'import sys\nprint(sum(len(line.split()) for line in sys.stdin))\n' }],
  runtime: { kind: 'python', entry: 'count.py' },
  instructions: 'Run python3 count.py and provide text on standard input.',
};
const criterion = 'Running the command counts whitespace-separated words from standard input.';
const args = { general: true, brief: 'Build a Python word count command.', criteria: [criterion], direction: 'Simplicity', generation: 0, workflow: 'genetic', index: 0 };
const checks = [{ name: criterion, status: 'pass', detail: 'An independent Python harness confirmed the correct word count.' }];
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
    assert.equal(body.max_tokens, 12000);
    assert.equal(body.response_format, undefined);
    assert.deepEqual(JSON.parse(body.messages[1].content).parentDesign.files, source.files);
    assert.match(body.messages[0].content, /Python command/);
    assert.doesNotMatch(body.messages[0].content, /civic|municipal|#staff-save/i);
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
  await assert.rejects(implementCandidate({ ...args, onUsage: r => usage.push(r) }), /must contain/);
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

test('protocol errors carry targeted correction feedback, accounted for in the next prompt', async () => {
  const usage = [];
  const input = { ...args, onUsage: record => usage.push(record) };
  for (const [content, expected] of [['{broken', /JSON/], [JSON.stringify({ files: [] }), /files/i]]) {
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content } }], usage: use });
    const failure = await implementCandidate(input).then(() => assert.fail('Expected validation failure'), error => error);
    assert.ok(failure instanceof RetryableProviderError);
    assert.match(failure.correction, expected);
    const corrected = { ...input, correction: failure.correction };
    mockCompletion(source, (_, options, body) => {
      assert.equal(JSON.parse(body.messages.at(-1).content).validationFailure, failure.correction);
    });
    assert.ok(estimateCallBudget('implementation', corrected) > estimateCallBudget('implementation', input));
    assert.deepEqual(await implementCandidate(corrected), source);
  }
  assert.equal(usage.length, 4);
  assert.ok(usage.every(record => record.usd > 0));
});

test('transient status, rate limits and cooldowns are distinguished from quota and permanent errors', async () => {
  for (const [status, code, after, retry] of [
    [503, 'server_error', '2', true], [429, 'rate_limit_exceeded', '2', true],
    [429, 'insufficient_quota', '2', false], [429, 'unknown', '2', false],
    [503, 'server_error', '3600', false], [400, 'invalid_request', '2', false],
  ]) {
    globalThis.fetch = async () => Response.json({ error: { code, message: 'private response' } }, {
      status, headers: { 'Retry-After': after },
    });
    await assert.rejects(implementCandidate(args), error => {
      assert.equal(error instanceof RetryableProviderError, retry);
      if (retry) assert.equal(error.delayMs, 2000);
      assert.doesNotMatch(error.message, /private response/);
      return true;
    });
  }
  globalThis.fetch = async () => Response.json({ choices: [{ message: { refusal: 'declined' }, finish_reason: 'stop' }] });
  await assert.rejects(implementCandidate(args), error => !(error instanceof RetryableProviderError) && /declined/.test(error.message));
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

test('verification plan uses the independent judge before code, with separate cost and a public interface', async () => {
  process.env.SHISA_API_KEY = 'test-shisa-key';
  const criteria = [criterion, 'Display the count in the requested web view.', 'Include README.md.'];
  const plan = {
    contract: 'Command entry: python3 count.py, read UTF-8 stdin and print the count. The optional web view uses #input and #count.',
    criteria: [
      { name: criterion, steps: [{ kind: 'command', executable: 'python3', code: 'assert private_fixture == 93', stdin: 'private words' }] },
      { name: criteria[1], steps: [{ kind: 'browser', actions: [{ op: 'fill', selector: '#input', value: 'private UI fixture' }, { op: 'expectText', selector: '#count', value: '93' }] }] },
      { name: criteria[2], steps: [{ kind: 'file', path: 'README.md', contains: 'private fixture text' }] },
    ],
  };
  const usage = [];
  mockCompletion(plan, (url, options, body) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-openai-key');
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.deepEqual(JSON.parse(body.messages[1].content), { brief: args.brief, criteria });
    assert.doesNotMatch(body.messages[0].content, /civic|municipal|streetlight/i);
  });
  const input = { ...args, criteria, design: source, parentDesign: source, onUsage: r => usage.push(r) };
  const result = await planVerification(input);
  assert.deepEqual(result, plan);
  const contract = publicVerificationContract(result);
  assert.match(contract, /python3 count.py/);
  assert.match(contract, /#count/);
  assert.match(contract, /README.md/);
  assert.doesNotMatch(contract, /93|private|assert /);
  assert.equal(usage[0].role, 'verification');
  assert.ok(estimateCallBudget('verification', input) > usage[0].usd);
});

test('invalid verification checks never become a passing plan', async () => {
  mockCompletion({ criteria: [{ name: criterion, steps: [{ kind: 'file', path: '../outside' }] }] });
  await assert.rejects(planVerification(args), /Invalid file step/);
  mockCompletion({ criteria: [{ name: criterion, steps: [] }] });
  assert.deepEqual((await planVerification(args)).criteria[0].steps, []);
});

test('general projects honor public interfaces and return complete portable sources in the chosen language', async () => {
  const cases = [
    { runtime: { kind: 'web', entry: 'index.html' }, files: [{ path: 'index.html', content: '<button id="add">Add item</button>' }] },
    { runtime: { kind: 'node', entry: 'src/main.cjs' }, files: [{ path: 'src/main.cjs', content: 'process.stdout.write("OK");' }] },
    { runtime: { kind: 'source', entry: 'Cargo.toml' }, files: [{ path: 'Cargo.toml', content: '[package]\nname = "task-list"\nversion = "0.1.0"' }, { path: 'src/main.rs', content: 'fn main() {}' }] },
  ];
  for (const entry of cases) {
    const project = { ...source, ...entry };
    mockCompletion(project, (_, options, body) => {
      const context = JSON.parse(body.messages[1].content);
      assert.equal(context.verificationContract, 'Public convention.');
      assert.equal(context.privatePlan, undefined);
      assert.doesNotMatch(body.messages[0].content, /civic|municipal|streetlight/i);
    });
    const actual = await implementCandidate({ ...args, privatePlan: 'secret', verificationContract: 'Public convention.' });
    assert.deepEqual(actual, project);
  }
  mockCompletion({ ...source, files: [{ path: '../outside', content: 'invalid' }] });
  await assert.rejects(implementCandidate(args), /path/i);
});

test('verification planner offers the offline shell toolchain only when the operator configures its image', async () => {
  const privateImage = 'registry.invalid/internal/build-tools:2026.12';
  const description = 'Rust stable, Cargo with vendored crates. ';
  process.env.GVC_TOOLCHAIN_DESCRIPTION = description + 'x'.repeat(500) + 'truncated-sentinel';
  process.env.SHISA_API_KEY = 'secret-test-implementation-token';
  const shellPlan = {
    criteria: [{ name: criterion, steps: [{ kind: 'command', executable: 'sh', code: 'test "$(cat /project/answer.txt)" = yes' }] }],
  };
  const unavailablePlan = { criteria: [{ name: criterion, steps: [] }] };
  function mockPlan(enabled) {
    mockCompletion(enabled ? shellPlan : unavailablePlan, (_, options, body) => {
      const prompt = body.messages[0].content;
      if (enabled) {
        assert.match(prompt, /Additional command executable: sh/);
        assert.match(prompt, /\/check\/test\.sh/);
        assert.match(prompt, /\/project contains read-only/);
        assert.match(prompt, /\/work for writable/);
        assert.match(prompt, /Network access is disabled/);
        assert.ok(prompt.includes(description));
      } else {
        assert.match(prompt, /Available command executables: node and python3/);
        assert.doesNotMatch(prompt, /\/check\/test\.sh|Rust stable/);
      }
      const payload = JSON.stringify(body);
      for (const hidden of [privateImage, 'test-openai-key', 'secret-test-implementation-token', 'truncated-sentinel', 'candidate-controlled-image']) {
        assert.equal(payload.includes(hidden), false);
      }
    });
  }
  for (const image of ['', '--bad-ref', privateImage]) {
    process.env.GVC_SHELL_IMAGE = image;
    const enabled = image === privateImage;
    mockPlan(enabled);
    const result = await planVerification({ ...args, image: 'candidate-controlled-image' });
    assert.deepEqual(result, enabled ? shellPlan : unavailablePlan);
  }
});

test('direct CLI cases are visible to the judge while builders get only the invocation and output format', async () => {
  const plan = { criteria: [{ name: criterion, steps: [{
    kind: 'cli', executable: 'python3', path: 'count.py', stdin: 'private-test-case-7A',
    expected: '{"private-result-8B":17}', format: 'json',
  }] }] };
  mockCompletion(plan, (_, options, body) => {
    assert.match(body.messages[0].content, /preferred for deterministic stdin\/stdout/);
    assert.match(body.messages[0].content, /serialized JSON text/);
  });
  const normalized = await planVerification(args);
  assert.deepEqual(normalized, plan);
  const verificationContract = publicVerificationContract(normalized);
  assert.match(verificationContract, /python3 count.py/);
  assert.match(verificationContract, /json stdout/);
  assert.doesNotMatch(verificationContract, /private-test-case-7A|private-result-8B/);

  mockCompletion(source, (_, options, body) => {
    assert.doesNotMatch(JSON.stringify(body), /private-test-case-7A|private-result-8B/);
    assert.equal(JSON.parse(body.messages[1].content).verificationContract, verificationContract);
  });
  await implementCandidate({ ...args, verificationPlan: normalized, verificationContract });

  mockCompletion(goodVerdict, (_, options, body) => {
    assert.deepEqual(JSON.parse(body.messages[1].content).verificationPlan, plan);
    assert.match(body.messages[0].content, /vacuous/);
    assert.match(body.messages[0].content, /zero exit status alone/);
  });
  await judgeCandidate({ ...args, checks, design: source, verificationPlan: normalized });
});

test('a branching UI contract exposes alternative controls as choices while keeping fixture values private', () => {
  const contract = publicVerificationContract({ criteria: [{ name: 'Save a report', steps: [{
    kind: 'browser', alternatives: [
      [{op:'fill',selector:'#sheet',value:'fixture-c12'}, {op:'click',selector:'#apply'}, {op:'expectText',selector:'#receipt',value:'saved-c12'}],
      [{op:'click',selector:'#new'}, {op:'fill',selector:'#details',value:'fixture-c12'}, {op:'expectText',selector:'#confirmation',value:'saved-c12'}],
    ],
  }] }] });
  assert.match(contract, /support one UI path: \(#sheet, #apply, #receipt\) OR \(#new, #details, #confirmation\)/);
  assert.doesNotMatch(contract, /fixture-c12|saved-c12|Public UI selectors/);
});

test('a builder sees its specific branch direction and the alternative decisions assigned to siblings', async () => {
  const siblingApproaches = [{direction:'Batch import',approach:'Edit multiple rows before committing a single batch.'}];
  mockCompletion(source, (_url, _opts, body) => {
    assert.deepEqual(JSON.parse(body.messages[1].content).siblingApproaches, siblingApproaches);
    assert.equal(JSON.parse(body.messages[1].content).direction,'Step-by-step entry');
  });
  await implementCandidate({...args,direction:'Step-by-step entry',siblingApproaches});
});
