const workflows = ['standard', 'genetic'];
const phases = ['requirements', 'implementation', 'review'];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const fail = message => { throw new Error(message); };
const phaseData = () => Object.fromEntries(phases.map(p => [p, { seconds: 0, interactions: 0, timed: false }]));
const arm = () => ({ phases: phaseData(), verdict: null, note: '', cost: null, runId: null });
export function createComparison() {
  return { arms: { standard: arm(), genetic: arm() }, active: null, order: [], brief: null, criteria: [] };
}
function validTime(now) { if (!Number.isFinite(now) || now < 0) fail('Invalid timestamp'); }
function workflowOf(value) { if (!workflows.includes(value)) fail('Invalid workflow'); return value; }
function phaseOf(value) { if (!phases.includes(value)) fail('Invalid phase'); return value; }
function normalizedBrief(value) {
  if (typeof value !== 'string' || !value.trim()) fail('A nonempty trial brief is required');
  return value.trim();
}
function normalizedCriteria(value) {
  if (!Array.isArray(value) || !value.length || value.some(c => typeof c !== 'string' || !c.trim())) fail('At least one nonempty trial criterion is required');
  return value.map(c => c.trim());
}
function inputs({ brief, criteria, workflow, mode }) {
  workflowOf(workflow);
  if (mode !== 'live' && mode !== 'rehearsal') fail('Invalid run mode');
  return { brief: normalizedBrief(brief), criteria: normalizedCriteria(criteria) };
}
export function assertTrialAllowed(comparison, run) {
  if (!run || typeof run !== 'object') fail('Invalid run');
  const normalized = inputs(run);
  if (run.mode === 'rehearsal') return;
  if (comparison.arms[run.workflow].runId && comparison.arms[run.workflow].runId !== run.id) fail('Reset this arm before starting another trial');
  if (comparison.brief !== null && (comparison.brief !== normalized.brief || JSON.stringify(comparison.criteria) !== JSON.stringify(normalized.criteria))) fail('Both trials must use the same frozen brief and criteria');
}
function validCost(cost) {
  if (cost === null) return null;
  if (!cost || typeof cost !== 'object' || (cost.usd !== null && (!Number.isFinite(cost.usd) || cost.usd < 0)) || typeof cost.detail !== 'string') fail('Invalid cost');
  return { usd: cost.usd, detail: cost.detail };
}
export function attachTrial(comparison, run, now = Date.now()) {
  validTime(now);
  assertTrialAllowed(comparison, run);
  if (run.mode === 'rehearsal') return comparison;
  if (typeof run.id !== 'string' || !run.id.trim()) fail('Trial run ID is required');
  const cost = own(run, 'cost') ? validCost(run.cost) : undefined;
  const target = comparison.arms[run.workflow];
  if (comparison.brief === null) {
    comparison.brief = normalizedBrief(run.brief);
    comparison.criteria = normalizedCriteria(run.criteria);
  }
  if (comparison.active?.workflow === run.workflow) stop(comparison, now);
  if (!target.runId) {
    target.runId = run.id;
    comparison.order.push(run.workflow);
  }
  if (cost !== undefined) target.cost = cost;
  return comparison;
}
function stop(comparison, now) {
  if (!comparison.active) fail('No active timer');
  const { workflow, phase, startedAt } = comparison.active;
  if (now < startedAt) fail('Timestamp precedes active timer');
  comparison.arms[workflow].phases[phase].seconds += (now - startedAt) / 1000;
  comparison.active = null;
}
export function applyEffort(comparison, body, now = Date.now()) {
  validTime(now);
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Invalid action');
  const workflow = workflowOf(body.workflow);
  const target = comparison.arms[workflow];
  if (body.note !== undefined && typeof body.note !== 'string') fail('Invalid note');
  if (body.action === 'reset') {
    if (comparison.active?.workflow === workflow) comparison.active = null;
    comparison.arms[workflow] = arm();
    comparison.order = comparison.order.filter(w => w !== workflow);
    if (!comparison.arms.standard.runId && !comparison.arms.genetic.runId) { comparison.brief = null; comparison.criteria = []; }
    return comparison;
  }
  if (!target.runId && !(body.action === 'pause' || (['start', 'respond'].includes(body.action) && body.phase === 'requirements'))) fail('Attach a trial before recording this phase');
  if (body.action === 'start') {
    const phase = phaseOf(body.phase);
    if (comparison.active) fail('Pause the active timer first');
    if (target.verdict) fail('Reset the arm before recording after a verdict');
    target.phases[phase].timed = true;
    comparison.active = { workflow, phase, startedAt: now };
  } else if (body.action === 'pause') {
    if (!comparison.active || comparison.active.workflow !== workflow) fail('This arm has no active timer');
    stop(comparison, now);
  } else if (body.action === 'respond') {
    const phase = phaseOf(body.phase);
    if (target.verdict) fail('Reset the arm before recording after a verdict');
    if (comparison.active && (comparison.active.workflow !== workflow || comparison.active.phase !== phase)) fail('Pause the other active timer first');
    target.phases[phase].interactions++;
    if (body.note !== undefined) target.note = body.note;
  } else if (body.action === 'verdict') {
    if (!['accepted', 'needs-work'].includes(body.verdict)) fail('Invalid verdict');
    if (target.verdict) fail('A verdict has already been recorded');
    if (!comparison.active || comparison.active.workflow !== workflow || comparison.active.phase !== 'review') fail('Start the review timer before recording a verdict');
    stop(comparison, now);
    target.phases.review.interactions++;
    target.verdict = body.verdict;
    if (body.note !== undefined) target.note = body.note;
  } else fail('Invalid action');
  return comparison;
}
export function snapshotComparison(comparison, now = Date.now()) {
  validTime(now);
  const copy = JSON.parse(JSON.stringify(comparison));
  if (copy.active) stop(copy, now);
  copy.active = comparison.active ? { ...comparison.active } : null;
  return copy;
}
