import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCandidates, sourceProfile } from '../lib/diversity.mjs';

function web(markup, script = '', css = '') {
  return {runtime: {kind: 'web', entry: 'index.html'}, files: [
    {path: 'index.html', content: markup}, {path: 'app.js', content: script}, {path: 'style.css', content: css},
  ]};
}
function node(id, project, score = 90, extra = {}) {
  return { id, score, sequence: Number(id.slice(1)), generation: 0, sourceUrl: '/source/' + id,
    eligible: true, signature: id, family: id, sourceProfile: sourceProfile(project), ...extra };
}
const list = web('<main class="shell"><h1>Work</h1><form><label>Find <input id="find"></label><button>Search</button></form><ul><li><a href="#record">Open</a></li></ul></main>',
  "const field = document.querySelector('#find'); field.addEventListener('input', () => update(field.value));", 'body { background: white; }');
const restyle = web('<main class="pitch"><h2>Field notes</h2><div><form><label>Discover <input id="q"></label><button>Go</button></form><ul><li><a href="#note">Read</a></li></ul></div></main>',
  "const search = document.querySelector('#q'); search.addEventListener('input', () => show(search.value));", 'body { background: #181818; }');
const sheet = web('<table><thead><tr><th>Item</th><th>Count</th></tr></thead><tbody><tr><td><input></td><td><input type="number"></td></tr></tbody></table><button>Apply all</button>');
const wizard = web('<nav><button>Back</button></nav><form><fieldset><select><option>Inventory</option></select></fieldset><button>Next</button></form><dialog><output>Saved</output></dialog>');

test('colors, copy, identifiers, layout wrappers and purported family names cannot create another result', () => {
  const clone = structuredClone(restyle);
  clone.name = 'Totally different visual workspace';
  clone.instructions = 'Use this completely different workspace.';
  clone.files.push({ path: 'README.md', content: 'a new unique design' }, { path: 'test/diversity.js', content: 'while (true) console.log(7);' });
  const candidates = [node('b1', list, 90), node('b2', clone, 96)];
  assert.deepEqual(selectCandidates(candidates, 3).map(n => n.id), ['b2']);
  assert.deepEqual(sourceProfile(list), sourceProfile(clone));
});

test('selection presents distinct workflows and keeps the best passing member of a cosmetic family', () => {
  const candidates = [node('b1',list,95),node('b2',restyle,97),node('b3',sheet,92),node('b4',wizard,89),node('b5',sheet,100,{eligible:false})];
  assert.deepEqual(selectCandidates(candidates, 3).map(n => n.id), ['b2','b3','b4']);
  assert.deepEqual(selectCandidates(candidates, 1).map(n => n.id), ['b2']);
});

test('different program structure counts, changing only CLI names, comments and literals does not', () => {
  const app = content => ({runtime: {kind: 'python', entry: 'main.py'}, files: [{path: 'main.py', content}]});
  const batch = app("import sys\nprint(sum(map(int, sys.stdin.read().split())))");
  const renamed = app("# Batch routine\nimport sys\nprint(sum(map(int, sys.stdin.read().split())))");
  const streaming = app("import sys\ntotal = 0\nfor line in sys.stdin:\n    for item in line.split():\n        total += int(item)\nprint(total)");
  assert.deepEqual(selectCandidates([node('b1', batch),node('b2', renamed),node('b3', streaming)], 3).map(n => n.id), ['b1','b3']);
});

test('source profiles bound stored evidence for a large generated project', () => {
  const profile = sourceProfile(web('<ul><li><a>Open</a></li></ul>'.repeat(3000), 'for (const item of list) show(item);'.repeat(5000)));
  assert.ok(JSON.stringify(profile).length < 2600);
});

test('old run nodes still select using exact artifact signatures, eligibility and quality', () => {
  const nodes = [node('b1',list,93),node('b2',restyle,94),node('b3',sheet,89)];
  for (const n of nodes) delete n.sourceProfile;
  nodes[0].signature = nodes[1].signature;
  assert.deepEqual(selectCandidates(nodes, 3).map(n => n.id), ['b2','b3']);
});

test('large observed layout changes can distinguish the same DOM, but mild CSS drift and repeated states cannot', () => {
  const left = ['nav|0,0,5,16','input:text|1,1,4,1','button|1,3,3,1','list|6,2,9,12'];
  const nudged = ['nav|0,0,5,16','input:text|1,2,4,1','button|1,4,3,1','list|6,3,9,12'];
  const bottom = ['nav|0,14,16,2','input:text|7,12,7,2','button|14,12,2,2','list|1,0,14,10'];
  const candidates = [node('b1',list,94,{layoutSnapshots:[left,left]}),node('b2',restyle,92,{layoutSnapshots:[nudged]}),node('b3',list,90,{layoutSnapshots:[bottom]})];
  assert.deepEqual(selectCandidates(candidates,3).map(n => n.id), ['b1','b3']);
  candidates[2].signature = candidates[0].signature;
  assert.deepEqual(selectCandidates([candidates[0], candidates[2]],2).map(n => n.id), ['b1']);
});

test('when the browser sees the same task UI, invisible source rearrangement has limited weight', () => {
  const snapshot = ['form|0,0,8,6','input:text|1,1,4,1','button|1,3,3,1','list|8,1,7,10'];
  const unseen = structuredClone(list);
  unseen.files[0].content += '<template><dialog><form><input type="date"><button>Save</button></form></dialog></template>';
  const a = node('b1', list, 94, {layoutSnapshots:[snapshot]});
  const b = node('b2', unseen, 92, {layoutSnapshots:[snapshot]});
  assert.deepEqual(selectCandidates([a,b],2).map(n => n.id), ['b1']);
  // A nearly empty screenshot cannot veto useful source evidence.
  assert.deepEqual(selectCandidates([a, node('b3', sheet, 91, {layoutSnapshots:[['main|0,0,16,16']]})],2).map(n => n.id), ['b1','b3']);
});
