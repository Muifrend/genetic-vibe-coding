import { STATUSES, findRequest, initialRequests, listRequests, normalizeDesign, submitRequest, updateStatus } from './model.mjs'

const app = document.querySelector('#app')
const announcement = document.querySelector('#announcement')
let design, storageKey, pane, storageWarning = ''
let memoryRecords = initialRequests()
let sessionOnly = false
let draft = {}
let step = 0
let tracking = ''
let lookupDone = false
let receipt
let selectedStatus = 'All'

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name === 'class') node.className = value
    else if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value)
    else if (value !== undefined) node.setAttribute(name, String(value))
  }
  for (const child of children.flat()) if (child != null) node.append(child)
  return node
}

function button(label, handler, cls = 'secondary') {
  return el('button', { type: 'button', class: cls, onclick: handler }, label)
}

function speak(text) { announcement.textContent = text }

function go(next) {
  pane = next
  render()
  app.querySelector('h1')?.focus()
}

function issue(error) {
  const target = document.querySelector('#error')
  target.textContent = error.message || 'Something went wrong. Please try again.'
  target.scrollIntoView({ block: 'nearest' })
}

function getRecords() {
  if (sessionOnly) return memoryRecords
  const stored = localStorage.getItem(storageKey)
  if (stored === null) return initialRequests()
  const rows = JSON.parse(stored)
  if (!Array.isArray(rows) || rows.some(row => !row || ['id', 'location', 'category', 'description', 'createdAt'].some(key => typeof row[key] !== 'string') || !STATUSES.includes(row.status))) {
    throw new Error('Saved requests could not be read in this browser.')
  }
  return rows
}

async function changeRecords(operation) {
  const save = () => {
    const next = operation(getRecords())
    if (sessionOnly) memoryRecords = next
    else localStorage.setItem(storageKey, JSON.stringify(next))
  }
  if (navigator.locks?.request) await navigator.locks.request(storageKey, save)
  else save()
}

function mark() {
  const icon = el('span', { class: 'city-mark', 'aria-hidden': 'true' })
  for (const height of ['low','tall','mid','short']) icon.append(el('i', { class: height }))
  return icon
}

function topbar() {
  const homePane = design.layout === 'queue' ? 'staff' : 'report'
  const home = button('', () => go(homePane), 'brand')
  home.append(mark(), el('span', {}, design.name))
  const nav = el('nav', { class: 'nav', 'aria-label': 'Service desk' })
  for (const [key, label] of [['report','Report'], ['track','Track'], ['staff','Staff']]) {
    const tab = button(label, () => go(key), 'nav-item')
    if (key === pane) tab.setAttribute('aria-current', 'page')
    nav.append(tab)
  }
  return el('header', { class: 'topbar' }, home, nav)
}

function hero(title, intro, label) {
  return el('div', { class: 'hero' },
    el('span', { class: 'eyebrow' }, label),
    el('h1', { tabindex: '-1' }, title),
    el('p', {}, intro))
}

const fieldLabels = { description: 'What is the issue?', location: 'Where is it?', category: 'Type of issue' }

function field(key) {
  const shared = { id: 'f-' + key, name: key, required: true }
  let input
  if (key === 'description') {
    input = el('textarea', { ...shared, rows: 3, maxlength: 1200, placeholder: 'Describe what needs attention' })
  } else if (key === 'location') {
    input = el('input', { ...shared, maxlength: 160, placeholder: 'Street, intersection or landmark' })
  } else {
    input = el('select', shared, el('option', { value: '' }, 'Select a category'),
      design.categories.map(category => el('option', { value: category }, category)))
  }
  input.value = draft[key] || ''
  input.addEventListener('input', () => { draft[key] = input.value; input.setCustomValidity('') })
  return el('div', { class: 'field' }, el('label', { for: shared.id }, fieldLabels[key]), input)
}

function receiptPanel() {
  return el('section', { class: 'panel confirmation' },
    el('span', { class: 'eyebrow' }, 'Request submitted'),
    el('h1', { tabindex: '-1' }, 'You’re all set.'),
    el('p', {}, 'Keep this reference to check for updates.'),
    el('strong', { class: 'reference' }, receipt.id),
    button('Track this request', () => { tracking = receipt.id; lookupDone = true; go('track') }, 'primary'),
    button('Report another issue', () => { receipt = null; go('report') }, 'text-button'))
}

function report() {
  if (receipt) return receiptPanel()
  const guided = design.layout === 'guided'
  const form = el('form', { class: 'panel report-form' })
  const visible = guided ? [design.fieldOrder[step]] : design.fieldOrder
  if (guided) {
    const progress = el('div', { class: 'progress', 'aria-hidden': 'true' })
    design.fieldOrder.forEach((_, i) => progress.append(el('i', { class: i <= step ? 'on' : '' })))
    form.append(el('div', { class: 'step-line' }, el('span', {}, `Step ${step + 1} of 3`), progress))
  }
  form.append(...visible.map(field))
  const last = !guided || step === design.fieldOrder.length - 1
  const actions = el('div', { class: 'actions' })
  if (guided && step > 0) actions.append(button('Back', () => { step--; render(); app.querySelector('[name]')?.focus() }))
  const submit = el('button', { type: 'submit', class: 'primary' }, last ? 'Submit request' : 'Continue →')
  actions.append(submit)
  form.append(actions)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    for (const name of visible) {
      const input = form.elements.namedItem(name)
      draft[name] = input.value.trim()
      if (!draft[name]) {
        input.setCustomValidity('Please fill out this field.')
        input.reportValidity()
        return
      }
    }
    if (!last) { step++; render(); app.querySelector('[name]')?.focus(); return }
    submit.disabled = true
    try {
      let saved
      await changeRecords(rows => {
        saved = submitRequest(rows, draft, design.categories)
        return [saved, ...rows]
      })
      receipt = saved; draft = {}; step = 0
      go('report')
      speak('Request submitted. Your reference is ' + saved.id)
    } catch (error) { issue(error); submit.disabled = false }
  })
  return el('section', {}, hero(design.headline, design.intro, 'Resident services'), form)
}

function badge(status) {
  return el('span', { class: 'badge s-' + STATUSES.indexOf(status) }, el('i', { 'aria-hidden': 'true' }), status)
}

function singleRequest(record) {
  return el('article', { class: 'ticket' },
    el('div', { class: 'ticket-top' }, el('strong', { class: 'ticket-id' }, record.id), badge(record.status)),
    el('h3', {}, record.category), el('p', { class: 'place' }, record.location),
    el('p', { class: 'details' }, record.description))
}

function track(rows) {
  const primary = el('input', { id: 'tracking', required: true, maxlength: 30, placeholder: 'e.g. CIV-1003', autocapitalize: 'characters' })
  primary.value = tracking
  primary.addEventListener('input', () => { tracking = primary.value; lookupDone = false; app.querySelector('.lookup-result')?.remove() })
  const form = el('form', { class: 'panel' },
    el('div', { class: 'field' }, el('label', { for: 'tracking' }, 'Reference number'), primary),
    el('button', { class: 'primary', type: 'submit' }, 'Find request'))
  form.addEventListener('submit', event => { event.preventDefault(); tracking = primary.value; lookupDone = true; render(); speak('Lookup complete.') })
  const record = lookupDone && findRequest(rows, tracking)
  const result = lookupDone ? el('div', { class: 'lookup-result', role: 'status' }, record ? singleRequest(record) : el('p', { class: 'notice' }, 'No request found. Check the reference number and try again.')) : null
  return el('section', {}, hero('Track a request', 'See the latest status using your request reference.', 'Resident services'),
    form, result)
}

function workerTicket(record) {
  const ticket = singleRequest(record)
  const id = 'status-' + record.id
  const select = el('select', { id, 'aria-label': 'Status for ' + record.id },
    STATUSES.map(status => el('option', { value: status }, status)))
  select.value = record.status
  const save = button('Save', async () => {
    save.disabled = true
    try {
      await changeRecords(rows => updateStatus(rows, record.id, select.value))
      render()
      document.getElementById(id)?.focus()
      speak(record.id + ' is ' + select.value + '.')
    } catch (error) { issue(error); save.disabled = false }
  })
  ticket.append(el('div', { class: 'status-actions' }, select, save))
  return ticket
}

function staff(rows) {
  const sorted = listRequests(rows)
  const section = el('section', {}, hero('Service inbox', 'Review reports and update their progress.', 'Staff workspace'))
  if (design.staffView === 'board') {
    const board = el('div', { class: 'board' })
    for (const status of STATUSES) {
      const bucket = sorted.filter(row => row.status === status)
      board.append(el('section', { class: 'lane' },
        el('h2', {}, status, el('span', { class: 'count' }, String(bucket.length))),
        bucket.length ? bucket.map(workerTicket) : el('p', { class: 'empty' }, 'No requests.')))
    }
    section.append(board)
  } else {
    const filter = el('select', { id: 'filter' }, ['All', ...STATUSES].map(status => el('option', { value: status }, status)))
    filter.value = selectedStatus
    filter.addEventListener('change', () => { selectedStatus = filter.value; render(); document.getElementById('filter')?.focus() })
    const visible = sorted.filter(row => selectedStatus === 'All' || row.status === selectedStatus)
    section.append(el('div', { class: 'filter' }, el('label', { for: 'filter' }, 'Filter by status'), filter),
      el('div', { class: 'ticket-list' }, visible.length ? visible.map(workerTicket) : el('p', { class: 'empty' }, 'No matching requests.')))
  }
  return section
}

function render() {
  const rows = getRecords()
  const body = pane === 'report' ? report() : pane === 'track' ? track(rows) : staff(rows)
  app.replaceChildren(topbar(), el('div', { class: 'content' },
    storageWarning ? el('p', { class: 'notice', role: 'status' }, storageWarning) : null,
    el('div', { id: 'error', role: 'alert' }), body),
    el('footer', {}, 'Local demo · Sample requests · Staff access is simulated'))
}

async function boot() {
  const response = await fetch('/design.json', { cache: 'no-store' })
  if (!response.ok) throw new Error('The branch design could not be loaded.')
  design = normalizeDesign(await response.json())
  const scope = response.headers.get('X-Candidate-Scope') || new URL(location.href).searchParams.get('scope') || 'local'
  storageKey = 'civic-requests:v1:' + scope
  try { localStorage.getItem(storageKey) } catch {
    sessionOnly = true
    storageWarning = 'Browser storage is unavailable. Requests last for this visit only.'
  }
  pane = design.layout === 'queue' ? 'staff' : 'report'
  document.title = design.name + ' · Service requests'
  document.body.dataset.accent = design.accent
  document.body.dataset.layout = design.layout
  window.addEventListener('storage', event => {
    if ((event.key === storageKey || event.key === null) && pane !== 'report') render()
  })
  render()
}
boot().catch(error => {
  app.replaceChildren(el('p', { class: 'notice', role: 'alert' }, error.message))
})
