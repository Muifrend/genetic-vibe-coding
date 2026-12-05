import * as model from '../candidate/model.mjs';

// These checks exercise the candidate's data model. They do not verify its UI,
// browser accessibility, persistence, security, or suitability for production.
export const REQUIRED_CRITERIA = Object.freeze([
  'Residents can submit an issue with a description, category, and location.',
  'Requests have unique references and can be found for status tracking.',
  'Workers can list requests and change their status.',
]);

function ensure(condition, detail) {
  if (!condition) throw new Error(detail);
}

function runCheck(name, check) {
  try {
    return { name, status: 'pass', detail: `${check()} This is data-model evidence; the browser UI was not verified.` };
  } catch (error) {
    return { name, status: 'fail', detail: `Data-model check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function fixture(design) {
  return { description: 'Broken streetlight on Oak Road', category: design.categories[0], location: 'Oak Road' };
}

function validRecord(record, categories = model.CATEGORIES) {
  return record && typeof record.id === 'string' && record.id.trim() &&
    typeof record.description === 'string' && record.description.trim() &&
    typeof record.category === 'string' && categories.includes(record.category) &&
    typeof record.location === 'string' && record.location.trim() &&
    model.STATUSES.includes(record.status) && typeof record.createdAt === 'string' &&
    !Number.isNaN(Date.parse(record.createdAt));
}

const checks = [
  design => {
    const input = fixture(design);
    const result = model.submitRequest([], input, design.categories);
    ensure(validRecord(result, design.categories), 'Submission did not produce a valid request.');
    ensure(result.description === input.description && result.category === input.category && result.location === input.location, 'Submission did not preserve the supplied fields.');
    ensure(result.status === 'Received', 'A new request must start as Received.');
    for (const key of ['description', 'category', 'location']) {
      let rejected = false;
      try { const value = model.submitRequest([], { ...input, [key]: '' }, design.categories); rejected = !value; } catch { rejected = true; }
      ensure(rejected, `An empty ${key} was accepted.`);
    }
    return 'Submitted a request and checked required fields and initial status.';
  },
  design => {
    const first = model.submitRequest([], fixture(design), design.categories);
    const second = model.submitRequest([first], fixture(design), design.categories);
    ensure(validRecord(first, design.categories) && validRecord(second, design.categories) && first.id !== second.id, 'Two submissions did not yield distinct valid references.');
    const records = [first, second];
    ensure(model.findRequest(records, first.id)?.id === first.id && model.findRequest(records, second.id)?.id === second.id, 'A submitted request could not be found by reference.');
    ensure(model.findRequest(records, '__missing_reference__') == null, 'A missing reference unexpectedly matched a request.');
    return 'Created two requests and looked them up using distinct references.';
  },
  design => {
    const first = model.submitRequest([], fixture(design), design.categories);
    const second = model.submitRequest([first], fixture(design), design.categories);
    const records = [first, second];
    const listing = model.listRequests(records);
    ensure(Array.isArray(listing) && records.every(r => listing.some(x => x.id === r.id)), 'Worker listing omitted a request.');
    const target = model.STATUSES.find(s => s !== first.status);
    ensure(target, 'No alternative status is available.');
    const changed = model.updateStatus(records, first.id, target);
    ensure(Array.isArray(changed) && model.findRequest(changed, first.id)?.status === target, 'Status update was not reflected in the returned records.');
    ensure(model.findRequest(changed, second.id)?.status === second.status, 'Updating one request changed another.');
    return 'Listed requests and updated one request without changing another.';
  },

];

export function evaluateCandidate(design, criteria = REQUIRED_CRITERIA) {
  if (!Array.isArray(criteria)) throw new TypeError('criteria must be an array');
  return criteria.map(name => {
    const index = REQUIRED_CRITERIA.indexOf(name);
    if (index < 0) return { name, status: 'unverified', detail: 'No independent check is available for this criterion.' };
    return runCheck(name, () => checks[index](design));
  });
}
