import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProject, projectLimits } from '../lib/project.mjs'

const file = (path, content = '') => ({ path, content })
const project = {
  name: 'Color sampler', approach: 'A static reference sheet',
  runtime: { kind: 'web', entry: 'site/main.htm' },
  files: [file('site/main.htm', '<link rel="stylesheet" href="../styles/app.css">'), file('styles/app.css')],
  instructions: 'Serve the root and open /site/main.htm.'
}

test('project parser retains arbitrary nested regular files and independent copies', () => {
  const input = { ...project, files: [...project.files, file('.editorconfig'), file('利用例/你好.md', 'Hello あ')] }
  const normalized = normalizeProject(input)
  assert.deepEqual(normalized, input)
  normalized.files[0].content = 'changed'
  assert.notEqual(input.files[0].content, 'changed')
})

test('project parser forbids alias, unsafe, reserved and unbounded paths', () => {
  for (const path of ['/abs.md', '../host', 'lib//empty', './entry', '.GIT/config', '.git./HEAD', 'git~1/HEAD', 'C:/x',
    'lib\\x.js', 'AUX.txt', 'run/COM1', 'folder./file', 'with%2fescape', 'name?query', 'bad#frag', 'a\0b', 'fake\u200bpath', 'e\u0301.txt',
    'a'.repeat(256), ('subdirectory/').repeat(85) + 'f']) {
    assert.throws(() => normalizeProject({ ...project, files: [...project.files, file(path)] }), /path/, path)
  }
  for (const path of ['site', 'site/main.htm', 'Site/main-2.htm', 'site/Main.htm', 'styles/app.css/child']) {
    assert.throws(() => normalizeProject({ ...project, files: [...project.files, file(path)] }), /Conflicting/, path)
  }
  assert.throws(() => normalizeProject({ ...project, files: [file('x'), file('X/a')] }), /Conflicting/)
  assert.throws(() => normalizeProject({ ...project, files: [...project.files, { path: 'link', content: '', type: 'symlink' }] }), /regular/)
})

test('manifest bounds apply before delivery and only supported runtime entries are accepted', () => {
  assert.throws(() => normalizeProject({ ...project, files: [file('file', '\x00')] }), /UTF-8/)
  assert.throws(() => normalizeProject({ ...project, files: [file('file', '\ud800')] }), /UTF-8/)
  assert.throws(() => normalizeProject({ ...project, files: [file('file', 'é'.repeat(projectLimits.fileBytes))] }), /size limit/)
  const piece = 'x'.repeat(projectLimits.fileBytes)
  assert.throws(() => normalizeProject({ ...project, files: Array.from({ length: 9 }, (_, n) => file('f' + n, piece)) }), /size limit/)
  assert.throws(() => normalizeProject({ ...project, files: Array.from({ length: 101 }, (_, n) => file('f' + n)) }), /files/)
  assert.throws(() => normalizeProject({ ...project, runtime: {kind:'python', entry:'site/main.htm'} }), /extension/)
  assert.throws(() => normalizeProject({ ...project, runtime: {kind:'web', entry:'site/missing.html'} }), /included file/)
  for (const [kind, entry] of [['python','src/count.py'], ['node','cli/index.cjs'], ['source','Cargo.toml']]) {
    assert.deepEqual(normalizeProject({ ...project, runtime: { kind, entry }, files: [file(entry)] }).runtime, { kind, entry })
  }
})
