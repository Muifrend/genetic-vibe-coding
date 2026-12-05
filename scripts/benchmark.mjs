// Replay two independently written projects through the normal general search and isolated verifier.
// Only model responses are recorded. Selection, source export and sandboxed checks execute live.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../lib/storage.mjs';
import { createCandidateArchive } from '../lib/archive.mjs';
import { newRun, executeRun } from '../lib/search.mjs';
import { listPresets } from '../lib/presets.mjs';
import { rehearsalVerification } from '../lib/rehearsal-checks.mjs';

const specification = listPresets().find(p => p.id === 'supply');
const recorded = ['a','b'].map(id => JSON.parse(readFileSync(
  new URL('../benchmarks/supply/candidates/'+id+'.json', import.meta.url), 'utf8')));
const control = structuredClone(recorded[0]);
control.name = 'Negative control — discards shortages';
control.files.find(f=>f.path===control.runtime.entry).content = 'print("[]")\n';
const sources = [...recorded,control];
const work = mkdtempSync(join(tmpdir(),'gvc-benchmark-'));
try {
  const store = createStore(work);
  // Deliberately use the custom route: preset selection must play no role in the search.
  const run = newRun({mode:'live',workflow:'genetic',preset:'custom',brief:specification.brief,
    criteria:specification.criteria,branches:3,outputs:3,depth:0,maxCandidates:3,timeoutSeconds:180});
  await executeRun(run,{
    store, previews:{ensure(){throw new Error('A command-line app must not start a web preview.');}},
    verification:async () => rehearsalVerification('supply',run.criteria),
    plan:async () => ({decision:'Compare two recorded, independent builds and a negative control.',
      choices:['Maintainability','Date correctness','Negative control'].map(direction=>({direction,approach:direction}))}),
    build:async ({index})=>structuredClone(sources[index]),
    judge:async ({checks})=>({criteria:checks,stop:checks.every(c=>c.status==='pass'),quality:100,
      reason:'Benchmark verdict derived solely from independent executable assertions.'}),
  });
  for(const node of run.nodes) {
    console.log(node.id+' '+node.direction+' — '+node.status);
    for(const check of node.checks) console.log('  '+check.status+' '+check.name+' '+check.detail);
  }
  assert.equal(run.preset,'custom');
  assert.deepEqual(run.outputIds,['b1','b2'],'Both independent projects must pass. The broken control must fail. Install Docker and pull python:3.12-slim first.');
  assert.equal(run.nodes[2].checks.some(c=>c.status==='fail'),true);
  assert.deepEqual(run.previewIds,[]);
  for(const id of run.outputIds) {
    const archive=createCandidateArchive(store.loadArtifact(run.id,id));
    assert.ok(archive.includes(Buffer.from('src/plan.py')));
  }
  console.log('Verified two exportable Python apps and rejected the control. No model billing or participant effort was measured in this replay.');
} finally { rmSync(work,{recursive:true,force:true}); }
