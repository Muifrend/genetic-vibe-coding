import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createPresetArtifact, listPresets } from '../lib/presets.mjs'
import { createCandidateArchive } from '../lib/archive.mjs'

test('rehearsal catalogue serves only the named examples and every preset has three distinct alternatives', () => {
  const presets = listPresets()
  assert.deepEqual(presets.map(item => item.id), ['civic', 'expense', 'text', 'supply'])
  for (const preset of presets) {
    assert.ok(preset.brief.length && preset.criteria.length)
    const variants = Array.from({length:3}, (_, i) => createPresetArtifact(preset.id, i))
    assert.equal(new Set(variants.map(v => JSON.stringify(v.files ?? v.design))).size, 3)
    assert.deepEqual(createPresetArtifact(preset.id, 0), variants[0])
  }
  assert.throws(() => createPresetArtifact('custom'), /known rehearsal/)
  presets[0].criteria.length = 0
  assert.ok(listPresets()[0].criteria.length)
})

// Execute only the repository's fixed, hand-authored rehearsal sources in these tests.
function withExample(name, variant, exercise) {
  const dir = mkdtempSync(join(tmpdir(), 'gvc-example-'))
  try {
    const artifact = createPresetArtifact(name, variant)
    execFileSync('tar', ['-xf', '-', '-C', dir], { input:createCandidateArchive(artifact) })
    exercise(input => JSON.parse(execFileSync('python3', ['-B', artifact.runtime.entry], { cwd:dir, input, encoding:'utf8', timeout:4000 })))
  } finally {
    rmSync(dir, {recursive:true, force:true})
  }
}

test('all exported text counters handle empty input, trailing whitespace and long lines', () => {
  for (let i = 0; i < 3; i++) {
    withExample('text', i, count => {
      assert.deepEqual(count(''), { lines:0, words:0 })
      assert.deepEqual(count('hello world\nlast\n'), { lines:2, words:3 })
      assert.deepEqual(count('one\t다섯  \n\n' + 'a'.repeat(70000)), { lines:3, words:3 })
    })
  }
})

test('all procurement exports account for late shipments, deadline order, ties and year boundaries', () => {
  const part = (sku, required, onHand, leadDays, incoming = []) => ({ sku, required, onHand, leadDays, incoming })
  const snapshot = {
    needBy:'2027-01-02',
    parts:[
      part('RACK', 10, 3, 1, [{ arrival:'2027-01-02', quantity:2 }, { arrival:'2027-01-03', quantity:12 }]),
      part('CABLE', 4, 0, 5), part('BOARD', 3, 0, 5),
      part('UPS', 2, 1, 0, [{arrival:'2026-12-15', quantity:1}])
    ]
  }
  for (let i = 0; i < 3; i++) {
    withExample('supply', i, plan => {
      assert.deepEqual(plan(JSON.stringify(snapshot)), [
        {sku:'BOARD', quantity:3, orderBy:'2026-12-28'},
        {sku:'CABLE', quantity:4, orderBy:'2026-12-28'},
        {sku:'RACK', quantity:5, orderBy:'2027-01-01'}
      ])
      assert.deepEqual(plan(JSON.stringify({ ...snapshot, parts:[part('UPS', 1, 2, 0)] })), [])
    })
  }
})

test('expense forms keep integer cent totals and update the split for every variant', () => {
  for (let i = 0; i < 3; i++) {
    const project = createPresetArtifact('expense', i)
    const html = project.files.find(file => file.path === project.runtime.entry).content
    const script = project.files.find(file => file.path.endsWith('app.js')).content
    const controls = new Map()
    class Element {
      value = ''
      textContent = ''
      listeners = {}
      get valueAsNumber() { return Number(this.value) }
      addEventListener(type, listener) { this.listeners[type] = listener }
      replaceChildren(...items) { this.children = items }
      reset() { controls.get('expense-name').value = ''; controls.get('expense-amount').value = '' }
    }
    for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) controls.set(id, new Element())
    controls.get('participants').value = '2'
    const document = { createElement:() => new Element(), getElementById:id => controls.get(id), body:{dataset:{view:html.match(/data-view="([^"]+)"/)[1]}} }
    runInNewContext(script, { document })
    function add(name, amount) {
      controls.get('expense-name').value = name
      controls.get('expense-amount').value = amount
      const form = controls.get('expense-form')
      form.listeners.submit({ preventDefault() {}, currentTarget:form })
    }
    add('Lunch','12.50')
    assert.equal(controls.get('total').textContent, '$12.50')
    assert.equal(controls.get('share').textContent, '$6.25')
    add('Lunch','2.50')
    controls.get('participants').value = '3'
    controls.get('participants').listeners.input()
    assert.equal(controls.get('total').textContent, '$15.00')
    assert.equal(controls.get('share').textContent, '$5.00')
  }
})
