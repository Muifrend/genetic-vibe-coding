import { readFileSync } from 'node:fs'
import { createSeed } from '../candidate/model.mjs'
import { REQUIRED_CRITERIA } from './evaluate.mjs'
import { normalizeProject } from './project.mjs'

const presets = [
  { id: 'civic', label: 'Civic service requests', brief: 'Build a local government service-request app. Residents report an issue and track its status. Municipal workers review requests and update their progress.', criteria: [...REQUIRED_CRITERIA] },
  { id: 'expense', label: 'Shared expense splitter', brief: 'Build a browser expense splitter for a group. Add named expenses, choose how many people are sharing them, and see the total and equal share in USD.', criteria: ['Add named expenses and display their total in USD.', 'Split the total evenly among a positive number of participants.'] },
  { id: 'text', label: 'Text statistics CLI', brief: 'Build a Python command-line tool that reads plain text from standard input and emits JSON line and word counts, including for empty input.', criteria: ['Count the input lines and words from standard input.', 'Return JSON counts for empty input.'] },
  { id: 'supply', label: 'Data center procurement planner', brief: 'Build a Python procurement planner for a data center build. Read a JSON snapshot from standard input with needBy and parts. Each part contains sku, required, onHand, incoming deliveries with quantity and arrival dates, and leadDays. Include inbound quantities arriving on or before the build date. Output only shortages as a JSON array with sku, quantity, and orderBy, calculated by subtracting calendar lead days from needBy. Sort by order date then SKU.', criteria: ['Count only inventory and inbound deliveries available by the build date.', 'Report each shortage quantity and its latest order date.', 'Sort shortages by order date then SKU and omit fully supplied parts.'] }
]

export function listPresets() {
  return structuredClone(presets)
}

const asset = path => readFileSync(new URL('../examples/' + path, import.meta.url), 'utf8')
const file = (path, content) => ({ path, content })

function expenses(index) {
  const [view, name, approach] = [
    ['ledger', 'Shared tab', 'Keep a chronological line-item ledger so each expense can be checked against a receipt.'],
    ['groups', 'Grouped expenses', 'Combine expenses with the same name into one subtotal for a shorter review.'],
    ['settlement', 'Settle the tab', 'Show the exact whole-cent allocation when an equal split leaves a rounding remainder.']
  ][index % 3]
  const html = asset('expense/index.html').replace('data-view="ledger"', 'data-view="' + view + '"').replace('<h1>Shared tab</h1>', '<h1>' + name + '</h1>')
  return {
    name, approach, runtime: { kind: 'web', entry: 'index.html' },
    files: [file('index.html', html), file('assets/style.css', asset('expense/assets/style.css')), file('assets/app.js', asset('expense/assets/app.js'))],
    instructions: 'From the extracted directory run `python3 -m http.server 8100 --bind 127.0.0.1` and open http://127.0.0.1:8100/. Add expenses and set the participant count. The average share is rounded to the nearest cent. Entries last for this visit.'
  }
}

function textCounts(index) {
  const [variant, name, approach] = [
    ['stream', 'Line counter', 'Read one line at a time; memory use scales with the longest line.'],
    ['bulk', 'Document counter', 'Read the document into memory and use built-in string operations for short inputs.'],
    ['chunks', 'Chunk counter', 'Count word transitions in fixed-size blocks, bounding memory for very long lines.']
  ][index % 3]
  return {
    name, approach, runtime: { kind: 'python', entry: 'src/count.py' },
    files: [file('src/count.py', asset('text/' + variant + '.py'))],
    instructions: "Run `python3 src/count.py < document.txt` with Python 3. The JSON result contains the number of lines and whitespace-separated words. Empty input returns zero for both."
  }
}

function procurement(index) {
  const [variant, name, approach] = [
    ['direct', 'Procurement list', 'Calculate net shortages first, then sort the resulting order recommendations.'],
    ['batches', 'Purchasing batches', 'Group shortages by deadline before sorting each purchasing batch by SKU.'],
    ['priority', 'Order priority queue', 'Insert shortages into an earliest-deadline priority queue as parts are processed.']
  ][index % 3]
  return {
    name, approach, runtime: { kind: 'python', entry: 'src/plan.py' },
    files: [file('src/plan.py', asset('supply/' + variant + '.py')), file('src/inventory.py', asset('supply/inventory.py'))],
    instructions: 'Run `python3 src/plan.py < snapshot.json` from the extracted directory with Python 3. Input is an object with a calendar date `needBy` and a `parts` array. Each part has `sku`, `required`, `onHand`, `leadDays`, and `incoming` records with `arrival` and `quantity`. Dates use YYYY-MM-DD. Output is a JSON array of shortages ordered by purchasing deadline and SKU.'
  }
}

export function createPresetArtifact(presetId, index = 0, round = 0) {
  if (![index, round].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid rehearsal candidate index.')
  if (presetId === 'civic') return { type: 'rehearsal', design: createSeed(index, round) }
  const builders = { expense: expenses, text: textCounts, supply: procurement }
  if (!Object.hasOwn(builders, presetId)) throw new Error('Choose a known rehearsal preset. Custom projects use live mode.')
  return { type: 'project', ...normalizeProject(builders[presetId](index)) }
}
