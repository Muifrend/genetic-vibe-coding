import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVerificationPlan, verifyProject } from '../lib/verify-project.mjs';

const artifact={files:[{path:'src/count.py',content:'print(1)'},{path:'index.html',content:'<h1>Expense splitter</h1>'}]};
test('plan normalization preserves requested criterion order and validates two domains',()=>{
  const plan={criteria:[{name:'Count words',steps:[{kind:'command',executable:'python3',code:'print(1)'}]},{name:'Split expenses',steps:[{kind:'browser',actions:[{op:'fill',selector:'#amount',value:'10'},{op:'expectText',selector:'#share',value:'5'}]}]}],contract:'Independent probes'};
  const normalized=validateVerificationPlan(plan,['Split expenses','Count words']);
  assert.deepEqual(normalized.criteria.map(c=>c.name),['Split expenses','Count words']);
  assert.equal(normalized.contract,'Independent probes');
});
test('invalid plans and traversal paths are rejected',()=>{
  const make=steps=>({criteria:[{name:'Requirement',steps}]});
  assert.throws(()=>validateVerificationPlan(make([{kind:'file',path:'../secret'}]),['Requirement']));
  assert.throws(()=>validateVerificationPlan(make([{kind:'browser',actions:[{op:'click',selector:'button'}]}]),['Requirement']));
  assert.throws(()=>validateVerificationPlan(make([{kind:'command',executable:'bash',code:'echo hi'}]),['Requirement']));
  assert.throws(()=>validateVerificationPlan({criteria:[{name:'Requirement',steps:[]},{name:'Requirement',steps:[]}]},['Requirement']));
});
test('file evidence only proves explicit file requirements and incomplete plans stay unverified',async()=>{
  const criteria=['File src/count.py exists','Works for all text','Unplanned'];
  const plan={criteria:[{name:criteria[0],steps:[{kind:'file',path:'src/count.py'}]},{name:criteria[1],steps:[{kind:'file',path:'src/count.py',contains:'print'}]},{name:criteria[2],steps:[]}]};
  const result=await verifyProject({artifact,criteria,plan});
  assert.deepEqual(result.checks.map(c=>c.status),['pass','unverified','unverified']);
});
test('missing browser preview is unverified',async()=>{
  const criteria=['Split expenses'];const plan={criteria:[{name:criteria[0],steps:[{kind:'browser',actions:[{op:'expectText',selector:'#total',value:'10'}]}]}]};
  assert.equal((await verifyProject({artifact,criteria,plan})).checks[0].status,'unverified');
});

const sharedCriterion = 'Saving a note shows its saved status.';
const savePath = selector => [
  {op:'click',selector},
  {op:'expectText',selector:selector+'-status',value:'Saved'},
];
const pathPlan = (alternatives, moreSteps=[]) => ({criteria:[{name:sharedCriterion, steps:[
  {kind:'browser',alternatives}, ...moreSteps,
]}]});

test('alternative browser paths require distinct bounded sequences with matching end-state assertions', () => {
  const a = savePath('#toolbar'), b = savePath('#wizard');
  const validate = paths => validateVerificationPlan(pathPlan(paths),[sharedCriterion]);
  assert.deepEqual(validate([a,b]).criteria[0].steps[0].alternatives,[a,b]);
  const outcome = b[1];
  for (const paths of [
    [a], [a,b,a,b], [a,a], [a,[outcome]],
    [a,[b[0],{...outcome,value:'Draft'}]], [a,[b[0],{...outcome,op:'expectValue'}]],
    [a,[outcome,b[0]]], [a,[b[0],{...outcome,value:''}]],
    [[{op:'expectCount',selector:'#one',count:0}],[{op:'expectCount',selector:'#two',count:0}]],
    [a, [...Array(30).fill(b[0]),outcome]],
    [[...Array(22).fill(a[0]),a[1]],[...Array(22).fill(b[0]),b[1]]],
  ]) assert.throws(()=>validate(paths));
  const ambiguous=pathPlan([a,b]);
  ambiguous.criteria[0].steps[0].actions=a;
  assert.throws(()=>validateVerificationPlan(ambiguous,[sharedCriterion]),/either/);
});

test('a second verified path qualifies the step and contributes only successful layout observations', async () => {
  const paths = [savePath('#toolbar'),savePath('#wizard'),savePath('#menu')];
  const attempts = [];
  const result = await verifyProject({
    artifact, criteria:[sharedCriterion], plan:pathPlan(paths), previewUrl:'http://localhost/preview',
  }, {browserProbe:async (url,actions,signal) => {
    attempts.push({actions,signal});
    return actions[0].selector==='#wizard'
      ? {status:'pass',detail:'Observed the saved status.',layoutSnapshots:[['initial'],['final'],['initial']]}
      : {status:'fail',detail:'Entry point absent.',layoutSnapshots:[['discard']]};
  }});
  assert.equal(attempts.length,2);
  assert.notEqual(attempts[0].signal,attempts[1].signal);
  assert.deepEqual(attempts.map(a=>a.actions),paths.slice(0,2));
  assert.equal(result.checks[0].status,'pass');
  assert.match(result.evidence,/path 1 of 3 fail.*path 2 of 3 pass/i);
  assert.deepEqual(result.layoutSnapshots,[['initial'],['final']]);
});

test('a successful alternative cannot excuse another required step and unavailable paths cannot establish a failure', async () => {
  const paths = [savePath('#toolbar'),savePath('#wizard')];
  for (const [statuses,expected] of [
    [['fail','fail'],'fail'], [['fail','unverified'],'unverified'], [['unverified','fail'],'unverified'],
    [['pass','fail'],'fail'],
  ]) {
    const results=[...statuses];
    const required = statuses[0]==='pass' ? [{kind:'browser',actions:savePath('#other-requirement')}] : [];
    const result=await verifyProject({
      artifact,criteria:[sharedCriterion],plan:pathPlan(paths,required),previewUrl:'http://localhost/preview',
    }, {browserProbe:async () => ({status:results.shift(),detail:'Test probe.'})});
    assert.equal(result.checks[0].status,expected);
    assert.equal(results.length,0);
  }
});
test('isolated runner is never claimed to pass if its image is unavailable',async()=>{
  const previous=process.env.GVC_NODE_IMAGE;process.env.GVC_NODE_IMAGE='gvc-nonexistent-image:never';
  try {const criteria=['Counts words'];const plan={criteria:[{name:criteria[0],steps:[{kind:'command',executable:'node',code:'process.exit(0)'}]}]};const result=await verifyProject({artifact,criteria,plan});assert.equal(result.checks[0].status,'unverified',result.evidence);}
  finally {if(previous===undefined)delete process.env.GVC_NODE_IMAGE;else process.env.GVC_NODE_IMAGE=previous;}
});

test('Docker independently checks text counts and expense totals when images are present', async t => {
  const { spawnSync } = await import('node:child_process');
  const py=process.env.GVC_PYTHON_IMAGE||'python:3.12-slim', node=process.env.GVC_NODE_IMAGE||'node:22-bookworm-slim';
  if ([py,node].some(image=>spawnSync('docker',['image','inspect',image],{stdio:'ignore'}).status!==0)) return t.skip('Docker or required local images unavailable');
  const criteria=['Count text','Calculate expense total'];
  const plan={criteria:[
    {name:criteria[0],steps:[{kind:'command',executable:'python3',code:"import subprocess\nr=subprocess.run(['python3','/project/count.py'], input='one two three', text=True, capture_output=True, check=True)\nassert r.stdout.strip() == '3'"}]},
    {name:criteria[1],steps:[{kind:'command',executable:'node',code:"const assert=require('node:assert/strict'); const {execFileSync}=require('node:child_process'); assert.equal(execFileSync('node',['/project/total.cjs'],{encoding:'utf8'}).trim(),'15')"}]}
  ]};
  const artifact={files:[{path:'count.py',content:'import sys\nprint(len(sys.stdin.read().split()))'}, {path:'total.cjs',content:'console.log(7 + 8)'}]};
  const result=await verifyProject({artifact,criteria,plan});
  assert.deepEqual(result.checks.map(c=>c.status),['pass','pass'],result.evidence);
});

test('generic browser verifies an expense calculator through an isolated preview', async t => {
  const { existsSync }=await import('node:fs');
  const chrome=process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome'].find(existsSync);
  if(!chrome||!existsSync(chrome))return t.skip('Chromium unavailable');
  const { createPreviewPool }=await import('../lib/previews.mjs');
  const pool=createPreviewPool({dashboardOrigin:'http://127.0.0.1:9876'});
  const artifact={type:'project',name:'Expense split',approach:'Simple arithmetic',instructions:'Enter amount and participants.',runtime:{kind:'web',entry:'index.html'},files:[{path:'index.html',content:`<!doctype html><html><body><input id="amount" type="number"><input id="people" type="number"><button id="split">Split</button><button id="quick">Quick split</button><output id="share"></output><p id="initial"></p><script>
    window.projectStore.get().then(data=>{document.querySelector('#initial').textContent=data?'Previous expense':'Fresh session'});
    document.querySelector('#quick').onclick=async()=>{await window.projectStore.set({last:60});document.querySelector('#share').textContent='30'};
    document.querySelector('#split').onclick=()=>{document.querySelector('#share').textContent=String(Number(document.querySelector('#amount').value)/Number(document.querySelector('#people').value))}</script></body></html>`}]};
  let previewUrl;
  try {previewUrl=await pool.ensure('generic-browser-test','candidate-1',artifact);} catch(error) {await pool.close();if(['EPERM','EACCES'].includes(error.code))return t.skip('Local loopback binding restricted');throw error;}
  try {
    const criteria=['Split a shared expense']; const plan={criteria:[{name:criteria[0],steps:[{kind:'browser',actions:[{op:'fill',selector:'#amount',value:'60'},{op:'fill',selector:'#people',value:'3'},{op:'click',selector:'#split'},{op:'expectText',selector:'#share',value:'20'}]}]}]};
    const result=await verifyProject({artifact,criteria,plan,previewUrl});
    assert.equal(result.checks[0].status,'pass',result.evidence);

    const fullForm=plan.criteria[0].steps[0].actions;
    const alternatives=[
      [{op:'click',selector:'#quick'},fullForm.at(-1)],
      [{op:'expectText',selector:'#initial',value:'Fresh session'},...fullForm],
    ];
    const alternate=await verifyProject({artifact,criteria,previewUrl,
      plan:{criteria:[{name:criteria[0],steps:[{kind:'browser',alternatives}]}]}});
    assert.equal(alternate.checks[0].status,'pass',alternate.evidence);
    assert.match(alternate.evidence,/path 1 of 2 fail.*path 2 of 2 pass/i);
  } finally {await pool.close();}
});

test('cancelled command removes named container and temporary mounts', async () => {
  const { mkdtemp, writeFile, readFile, rm, access }=await import('node:fs/promises');
  const { tmpdir }=await import('node:os'); const { join }=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'gvc-fake-docker-')); const log=join(dir,'log');
  const old=process.env.PATH;
  // Fake Docker records commands only; it never runs the candidate or test script.
  await writeFile(join(dir,'docker'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nif [ "$1" = run ]; then exec /bin/sleep 10; fi\nexit 0\n`, {mode:0o755});
  process.env.PATH=dir;
  try {
    const controller=new AbortController();const criteria=['Check file'];
    const plan={criteria:[{name:criteria[0],steps:[{kind:'command',executable:'node',code:'throw Error("not executed")'}]}]};
    const promise=verifyProject({artifact,criteria,plan,signal:controller.signal});
    for(let i=0;i<100;i++){const data=await readFile(log,'utf8').catch(()=>'');if(data.includes('dst=/project,readonly')) break;await new Promise(resolve=>setTimeout(resolve,30));}controller.abort();
    const result=await promise; assert.equal(result.checks[0].status,'unverified',result.evidence);
    const args=await readFile(log,'utf8').catch(error=>{throw new Error(result.evidence+' '+error.message)});assert.match(args,/\nrm\n-f\ngvc-verify-/,result.evidence);
    const mount=args.match(/type=bind,src=([^,]+),dst=\/project,readonly/);assert.ok(mount);
    await assert.rejects(access(mount[1]));
  } finally {process.env.PATH=old;await rm(dir,{recursive:true,force:true});}
});

test('shell toolchain stays unverified until an operator configures an image',async()=>{
  const old=process.env.GVC_SHELL_IMAGE;delete process.env.GVC_SHELL_IMAGE;
  try {const criteria=['Runs a portable tool'];const plan={criteria:[{name:criteria[0],steps:[{kind:'command',executable:'sh',code:'test -f /project/src/count.py'}]}]};const result=await verifyProject({artifact,criteria,plan});assert.equal(result.checks[0].status,'unverified');assert.match(result.evidence,/not configured/);}
  finally {if(old!==undefined)process.env.GVC_SHELL_IMAGE=old;}
});

test('operator shell image runs portable verification with writable workdir',async t=>{
  const image=process.env.GVC_SHELL_IMAGE;
  if(!image) return t.skip('Shell toolchain image not configured');
  const {spawnSync}=await import('node:child_process');
  if(spawnSync('docker',['image','inspect',image],{stdio:'ignore'}).status!==0)return t.skip('Docker or shell image unavailable');
  const criteria=['Read a text file'];
  const plan={criteria:[{name:criteria[0],steps:[{kind:'command',executable:'sh',code:'cp /project/note.txt /work/out && test "$(cat /work/out)" = "hello"'}]}]};
  const result=await verifyProject({artifact:{files:[{path:'note.txt',content:'hello'}]},criteria,plan});
  assert.equal(result.checks[0].status,'pass',result.evidence);
});

test('trusted CLI comparison checks stdout, JSON and stderr isolation',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'gvc-cli-fake-'));const old=process.env.PATH;
  // A fixed fake Docker process simulates runner output; candidate code is not executed on the host.
  await writeFile(join(dir,'docker'),`#!/bin/sh\nif [ "$1" = run ]; then /bin/cat; echo diagnostic >&2; fi\nexit 0\n`,{mode:0o755});process.env.PATH=dir;
  try {
    async function check(stdin,expected,format='text') { const criteria=['CLI'];return (await verifyProject({artifact,criteria,plan:{criteria:[{name:'CLI',steps:[{kind:'cli',executable:'python3',path:'src/count.py',stdin,expected,format}]}]}})).checks[0]; }
    assert.equal((await check('hello\r\n','hello\n')).status,'pass');
    assert.equal((await check('hello','goodbye')).status,'fail');
    assert.equal((await check('{"a":1,"b":2}','{"b":2,"a":1}','json')).status,'pass');
    assert.equal((await check('{"a":2}','{"a":1}','json')).status,'fail');
    assert.equal((await check('not-json','{}','json')).status,'fail');
  } finally {process.env.PATH=old;await rm(dir,{recursive:true,force:true});}
});

test('CLI missing image is unverified and malformed expected JSON is rejected',async()=>{
  const criteria=['CLI'];const step={kind:'cli',executable:'node',path:'src/count.py',stdin:'',expected:'{}',format:'json'};
  assert.throws(()=>validateVerificationPlan({criteria:[{name:'CLI',steps:[{...step,expected:'no'}]}]},criteria));
  const old=process.env.GVC_NODE_IMAGE;process.env.GVC_NODE_IMAGE='nonexistent-cli-test:never';
  try {const result=await verifyProject({artifact,criteria,plan:{criteria:[{name:'CLI',steps:[step]}]}});assert.equal(result.checks[0].status,'unverified');}
  finally {if(old===undefined)delete process.env.GVC_NODE_IMAGE;else process.env.GVC_NODE_IMAGE=old;}
});

test('trusted CLI assertions run against real Docker candidate when available',async t=>{
  const {spawnSync}=await import('node:child_process');const image=process.env.GVC_PYTHON_IMAGE||'python:3.12-slim';
  if(spawnSync('docker',['image','inspect',image],{stdio:'ignore'}).status!==0)return t.skip('Docker or Python image unavailable');
  const artifact={files:[{path:'count.py',content:'import sys,json\nprint(json.dumps({"count":len(sys.stdin.read().split())}))'}]};
  const criteria=['Correct count','Incorrect count'];const plan={criteria:criteria.map((name,i)=>({name,steps:[{kind:'cli',executable:'python3',path:'count.py',stdin:'one two',expected:i?' {"count":3}':'{"count":2}',format:'json'}]}))};
  const result=await verifyProject({artifact,criteria,plan});assert.deepEqual(result.checks.map(c=>c.status),['pass','fail'],result.evidence);
});
