// These example-only checks are never used to plan verification for a new live brief.
import { readFileSync } from 'node:fs';
import { listPresets } from './presets.mjs';

const submitExpense = [
  {op:'fill',selector:'#expense-name',value:'Lunch'},
  {op:'fill',selector:'#expense-amount',value:'12.50'},
  {op:'click',selector:'#add-expense'}
];
function pythonCase(path, {stdin,expected}) {
  return {kind:'cli',executable:'python3',path,stdin,expected:JSON.stringify(expected),format:'json'};
}
function exampleSteps(id) {
  if (id==='expense') return [
    [{kind:'browser',actions:[...submitExpense,{op:'expectText',selector:'#total',value:'$12.50'}]}],
    [{kind:'browser',actions:[...submitExpense,{op:'fill',selector:'#participants',value:'2'},{op:'expectText',selector:'#share',value:'$6.25'}]}],
  ];
  if (id==='text') return [
    [pythonCase('src/count.py',{stdin:'hello world\nlast\n',expected:{lines:2,words:3}})],
    [pythonCase('src/count.py',{stdin:'',expected:{lines:0,words:0}})],
  ];
  if (id==='supply') {
    const rows=JSON.parse(readFileSync(new URL('../benchmarks/supply/cases.json',import.meta.url),'utf8'))
      .map(row=>({name:row.name,stdin:JSON.stringify(row.input),expected:row.expected}));
    return [[0,5],[1,5],[2,3,4]].map(indexes=>indexes.map(i=>pythonCase('src/plan.py',rows[i])));
  }
  return [];
}
export function rehearsalVerification(id,criteria) {
  const preset=listPresets().find(item=>item.id===id);
  const steps=exampleSteps(id);
  return {criteria:criteria.map(name=>({name,steps:steps[preset?.criteria.indexOf(name)] ?? []}))};
}
