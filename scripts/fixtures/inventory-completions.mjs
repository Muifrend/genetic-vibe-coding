// Deterministic model replies for tests. The production server never imports this module.
export const inventoryBrief = 'Prototype an inventory counter for a storeroom. Deliver index.html and controls.js. Staff need to record received units.'
const criteria = ['Provide the entry page in index.html.', 'Provide local interaction code in controls.js.', 'Record a received unit and show the updated count.']
const storeCount = 'const total = document.querySelector("#total"); const add = n => { total.textContent = String(Number(total.textContent) + n) };'
const variants = [
  {
    name: 'Receiving tally', direction: 'Count at the receiving desk', approach: 'Give the receiver a large single-unit tally button.',
    body: '<main><h1>Receiving tally</h1><p>Units received</p><output id="total">0</output><p><button id="add">Count one unit</button></p></main>',
    style: 'main{text-align:center;padding:3rem}output{font-size:4rem}button{padding:1rem 2rem}',
    js: 'document.querySelector("#add").onclick = () => add(1);',
    selector: 'main > output', action: 'document.querySelector("#add").click()', expected: '1',
  },
  {
    name: 'Batch ledger', direction: 'Enter incoming batches', approach: 'Record each batch as a ledger row with its quantity.',
    body: '<header><h1>Batch ledger</h1></header><main><table><thead><tr><th>Receipt</th><th>Units</th></tr></thead><tbody></tbody><tfoot><tr><th>Total</th><td id="total">0</td></tr></tfoot></table><form><label>Quantity <input type="number" id="qty" min="1" value="1"></label><button id="add">Post receipt</button></form></main>',
    style: 'main{padding:1rem}table{border-collapse:collapse;width:100%}td,th{padding:.5rem;border-bottom:1px solid #999;text-align:left}form{margin-top:1rem}',
    js: 'document.querySelector("form").onsubmit = e => { e.preventDefault(); const n = Number(document.querySelector("#qty").value); if (!Number.isInteger(n) || n < 1) return; const row = document.querySelector("tbody").insertRow(); row.insertCell().textContent = "Delivery"; row.insertCell().textContent = n; add(n) };',
    selector: 'main table', action: 'document.querySelector("#qty").value = "4"; document.querySelector("#add").click()', expected: '4',
  },
  {
    name: 'Bin board', direction: 'Receive into a bin', approach: 'Choose a shelf location and update its individual unit count.',
    body: '<header><h1>Bin board</h1><div>Total received <span id="total">0</span></div></header><section><article><h2>North shelf</h2><p>Units <b>0</b></p><button id="add">Receive here</button></article><article><h2>South shelf</h2><p>Units <b>0</b></p><button id="south">Receive here</button></article></section>',
    style: 'section{display:flex;gap:1rem}article{border:1px solid #abc;padding:1rem;flex:1}header{margin-bottom:1rem}',
    js: 'document.querySelector("section").onclick = e => { if (!e.target.closest("button")) return; const count = e.target.closest("article").querySelector("b"); count.textContent = String(Number(count.textContent) + 1); add(1) };',
    selector: 'section > article', action: 'document.querySelector("#south").click(); document.querySelector("#add").click()', expected: '2',
  },
]
const refinements = [
  { direction: 'Print a receipt', approach: 'Offer a printable count summary.', label: 'Print receipt', handler: 'window.print()' },
  { direction: 'Flag empty stock', approach: 'Call out whether the count is empty.', label: 'Check stock', handler: 'document.querySelector("#note").textContent = Number(total.textContent) ? "Stock received" : "Empty"' },
  { direction: 'Capture a snapshot', approach: 'Copy the current total into a dated snapshot.', label: 'Snapshot', handler: 'document.querySelector("#note").textContent = new Date().toISOString().slice(0,10) + " · " + total.textContent' },
]
export const inventoryVariants = variants.map(({ name, selector, action, expected }) => ({ name, selector, action, expected }))

export function inventoryReply(role, args) {
  if (role === 'verify') {
    const steps = [[{ kind: 'file', path: 'index.html' }], [{ kind: 'file', path: 'controls.js' }],
      [{ kind: 'browser', actions: [{ op: 'click', selector: '#add' }, { op: 'expectText', selector: '#total', value: '1' }] }]]
    return { contract: 'Click #add to receive one unit. Show the count in #total.', criteria: criteria.map((name, i) => ({ name, steps: steps[i] })) }
  }
  if (role === 'fork') return {
    decision: 'Choose how receiving staff enter stock.',
    choices: (args.parentDesign ? refinements : variants).slice(0, args.count).map(({ direction, approach }) => ({ direction, approach })),
  }
  if (role === 'build') {
    const variant = args.parentDesign ? variants.find(v => v.name === args.parentDesign.name) : variants[args.index]
    const extra = args.parentDesign && refinements.find(option => args.direction.includes(option.direction))
    const footer = extra ? '<footer><button id="action">' + extra.label + '</button><output id="note"></output></footer>' : ''
    const js = storeCount + '\n' + variant.js + (extra ? '\ndocument.querySelector("#action").onclick = () => {' + extra.handler + '};' : '')
    const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + variant.name +
      '</title><link rel="stylesheet" href="screen.css"><script src="controls.js" defer></script></head><body>' + variant.body + footer + '</body></html>'
    return {
      name: variant.name, approach: variant.approach, runtime: { kind: 'web', entry: 'index.html' },
      instructions: 'Open index.html locally and use the receiving controls to record units.',
      files: [{ path: 'index.html', content: html }, { path: 'controls.js', content: js },
        { path: 'screen.css', content: 'body{font:16px system-ui;margin:1rem;color:#203246}button{cursor:pointer}' + variant.style }],
    }
  }
  if (role !== 'judge') throw new Error('Unknown smoke provider role.')
  return { criteria: args.checks, reason: 'Independent checks exercised the receiving flow.', quality: 90, stop: args.checks.every(c => c.status === 'pass') }
}
