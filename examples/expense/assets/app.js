'use strict'
const byId = id => document.getElementById(id)
const money = cents => '$' + (cents / 100).toFixed(2)
const view = document.body.dataset.view
const ledger = []
function draw() {
  const total = ledger.reduce((sum, entry) => sum + entry.cents, 0)
  const people = byId('participants').valueAsNumber
  const valid = Number.isInteger(people) && people > 0 && people <= 1000
  byId('total').textContent = money(total)
  byId('share').textContent = valid ? money(Math.round(total / people)) : '—'
  let note = valid ? '' : 'Enter a whole number from 1 to 1000.'
  if (valid && view === 'settlement' && total % people) {
    const remainder = total % people
    const floor = Math.floor(total / people)
    note = remainder + ' pay ' + money(floor + 1) + ', ' + (people - remainder) + ' pay ' + money(floor) + '.'
  }
  byId('allocation').textContent = note
  let entries = ledger
  if (view === 'groups') {
    const grouped = new Map()
    for (const { name, cents } of ledger) grouped.set(name, (grouped.get(name) || 0) + cents)
    entries = [...grouped].map(([name, cents]) => ({ name, cents }))
  }
  byId('items').replaceChildren(...entries.map(({name, cents}) => {
    const item = document.createElement('li')
    item.textContent = name + ' · ' + money(cents)
    return item
  }))
}
byId('expense-form').addEventListener('submit', event => {
  event.preventDefault()
  const name = byId('expense-name').value.trim()
  const amount = byId('expense-amount').value
  if (!name || !/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > 10000000) {
    byId('feedback').textContent = 'Enter a name and a positive amount in dollars and cents.'
    return
  }
  const [whole, fraction = ''] = amount.split('.')
  ledger.push({ name, cents: Number(whole) * 100 + Number(fraction.padEnd(2, '0')) })
  event.currentTarget.reset()
  byId('feedback').textContent = name + ' added.'
  draw()
})
byId('participants').addEventListener('input', draw)
draw()
