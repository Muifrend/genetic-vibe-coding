/** Declarative civic application. Candidate designs contain data and never run code. */
export const CATEGORIES = Object.freeze(['Streetlights', 'Waste collection', 'Roads & sidewalks', 'Parks', 'Other'])
export const STATUSES = Object.freeze(['Received', 'In progress', 'Resolved'])
const fields = ['description', 'category', 'location']
const layouts = ['guided', 'compact', 'queue']
const colors = ['teal', 'blue', 'plum', 'amber', 'forest', 'slate']
const staffViews = ['list', 'board']

export const designContract = `Return one JSON object containing:
name: a 1–55 character civic service name;
layout: "guided" (one resident form field per step), "compact" (single-page resident form), or "queue" (worker-first inbox with a resident form);
accent: "teal", "blue", "plum", "amber", "forest", or "slate";
headline: a concise resident-facing title of 1–85 characters;
intro: one plain-language instruction of 1–170 characters;
categories: 1–8 distinct nonempty category names up to 40 characters each;
staffView: "list" (chronological inbox) or "board" (group requests by status);
fieldOrder: a permutation of ["description","category","location"].
The runtime provides local submission, reference lookup, a worker inbox, status updates, and persistence in this browser. Text is displayed as text. Designs cannot define other behaviors.`

function cleanText(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new Error(`${label} must contain 1–${limit} characters.`)
  }
  return value.trim()
}

function choice(value, options, label) {
  if (!options.includes(value)) throw new Error(`Unsupported ${label}.`)
  return value
}

export function normalizeDesign(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('Expected a design object.')
  if (!Array.isArray(input.fieldOrder) || input.fieldOrder.length !== fields.length ||
      !fields.every(field => input.fieldOrder.includes(field))) throw new Error('Field order must contain all three fields once.')
  if (!Array.isArray(input.categories) || input.categories.length < 1 || input.categories.length > 8) {
    throw new Error('Include 1–8 service categories.')
  }
  const categories = input.categories.map(category => cleanText(category, 40, 'Category'))
  if (new Set(categories.map(category => category.toLowerCase())).size !== categories.length) {
    throw new Error('Service categories must be distinct.')
  }
  return {
    name: cleanText(input.name, 55, 'Name'),
    layout: choice(input.layout, layouts, 'layout'),
    accent: choice(input.accent, colors, 'accent'),
    headline: cleanText(input.headline, 85, 'Headline'),
    intro: cleanText(input.intro, 170, 'Intro'),
    categories,
    staffView: choice(input.staffView, staffViews, 'staff view'),
    fieldOrder: [...input.fieldOrder]
  }
}

const seeds = [
  { name: 'Civic Guide', layout: 'guided', accent: 'forest', headline: 'What needs a fix?', intro: 'Tell us what you noticed. We’ll help you send it to the right team.', staffView: 'list', fieldOrder: ['category', 'location', 'description'] },
  { name: 'Town Desk', layout: 'compact', accent: 'blue', headline: 'Report a local issue', intro: 'Give your local service team the details in one short form.', staffView: 'list', fieldOrder: ['description', 'location', 'category'] },
  { name: 'Borough Works', layout: 'queue', accent: 'plum', headline: 'Request a city service', intro: 'Describe the issue and where our crew can find it.', staffView: 'board', fieldOrder: ['location', 'category', 'description'] }
]

export function createSeed(index, round = 0) {
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(round) || round < 0) {
    throw new Error('Candidate index and round must be nonnegative integers.')
  }
  const seed = seeds[index % seeds.length]
  const fieldOffset = round % fields.length
  const staffView = round % 2 ? staffViews.find(view => view !== seed.staffView) : seed.staffView
  return normalizeDesign({
    ...seed, categories: CATEGORIES, staffView,
    fieldOrder: [...seed.fieldOrder.slice(fieldOffset), ...seed.fieldOrder.slice(0, fieldOffset)]
  })
}

export function initialRequests() {
  return [
    { id: 'CIV-1003', category: 'Streetlights', location: 'Elm Street & Third Avenue', description: 'The streetlight beside the crossing is out.', status: 'Received', createdAt: '2026-01-12T12:00:00.000Z' },
    { id: 'CIV-1002', category: 'Waste collection', location: 'Cedar Square', description: 'A public bin by the bus stop is overflowing.', status: 'In progress', createdAt: '2026-01-11T10:30:00.000Z' },
    { id: 'CIV-1001', category: 'Parks', location: 'Willow Park, north entrance', description: 'The latch on the park gate needs repair.', status: 'Resolved', createdAt: '2026-01-10T08:00:00.000Z' }
  ]
}

export function listRequests(records) {
  return records.map(record => ({ ...record })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function findRequest(records, reference) {
  if (typeof reference !== 'string') return null
  const record = records.find(row => row.id === reference.trim().toUpperCase())
  return record ? { ...record } : null
}

export function submitRequest(records, values, categories = CATEGORIES) {
  const category = choice(values?.category, categories, 'category')
  const description = cleanText(values?.description, 1200, 'Description')
  const location = cleanText(values?.location, 160, 'Location')
  let id
  do {
    id = 'CIV-' + crypto.randomUUID().slice(0, 8).toUpperCase()
  } while (findRequest(records, id))
  return { id, description, category, location, status: STATUSES[0], createdAt: new Date().toISOString() }
}

export function updateStatus(records, reference, status) {
  choice(status, STATUSES, 'status')
  const match = findRequest(records, reference)
  if (!match) throw new Error('Request not found.')
  return records.map(record => record.id === match.id ? { ...record, status } : record)
}
