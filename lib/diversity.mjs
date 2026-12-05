// Approximate structural similarity from delivered source. This cannot establish visual or behavioral equivalence.
const sketchSize = 96;
const minimumDistance = 0.32;
const controls = new Set(('nav ul ol li table tr th td form fieldset input select option textarea button a dialog details summary canvas video audio output progress meter menu label datalist ' +
  'tablist tab tabpanel grid tree treeitem combobox listbox toolbar menuitem radiogroup checkbox switch slider searchbox').split(' '));
const single = new Set(['input', 'progress', 'meter']);
const programWords = new Set(('if else elif switch case match for while do break continue return yield async await function def class import from export require try except catch throw finally with lambda new in of ' +
  'map filter reduce sort sorted sum min max split join enumerate zip set dict list tuple heapq deque Counter Map Set Array append push pop slice splice read readline readlines open write fetch addEventListener createElement appendChild replaceChildren querySelector querySelectorAll').split(' '));
const eventName = /\b(?:on|addEventListener\(\s*["'])(click|submit|change|input|keydown|keyup|pointerdown|pointermove|drop|dragstart|touchstart|wheel|dblclick|hashchange|popstate)\b/gi;
const sourceExtension = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|cs|cpp|cc|c|h|sh|swift|kt|sql|php|lua)$/i;

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

function addShingles(features, tokens, width) {
  for (let i = 0; i < tokens.length; i++) {
    features.add(hash(tokens.slice(Math.max(0, i - width + 1), i + 1).join(' ')));
  }
}

function surfaceFeatures(markup, features) {
  const tokens = [];
  for (const [, close, name, attributes] of markup.matchAll(/<(\/?)([a-z][\w-]*)\b([^<>]*)>/gi)) {
    const role = /\brole\s*=\s*["']([\w-]+)["']/i.exec(attributes)?.[1].toLowerCase();
    const tag = controls.has(role) ? role : name.toLowerCase();
    if (!controls.has(tag)) continue;
    if (close && single.has(tag)) continue;
    let token = close ? '/' + tag : tag;
    if (!close && tag === 'input') token += ':' + (/\btype\s*=\s*["']?([\w-]+)/i.exec(attributes)?.[1].toLowerCase() || 'text');
    tokens.push(token);
  }
  for (const [, tag] of markup.matchAll(/\bcreateElement\(\s*["']([a-z]+)["']/gi)) {
    if (controls.has(tag.toLowerCase())) tokens.push(tag.toLowerCase());
  }
  for (const [, event] of markup.matchAll(eventName)) tokens.push('event:' + event.toLowerCase());
  addShingles(features, tokens, 3);
}

function codeFeatures(source, features) {
  // Drop comments; normalize text literals and local names. Retain control flow, operations and common APIs.
  const lexemes = source.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|=>|==|!=|<=|>=|\S/g) || [];
  const tokens = [];
  for (const item of lexemes) {
    if (/^(?:\/\/|\/\*|#|"""|''')/.test(item)) continue;
    if (/^["'`]/.test(item)) tokens.push('literal');
    else if (/^[a-z_$]/i.test(item)) tokens.push(programWords.has(item) ? item : 'name');
    else tokens.push(/^\d/.test(item) ? 'number' : item);
  }
  addShingles(features, tokens, 5);
}

const sketch = features => [...features].sort((a, b) => a - b).slice(0, sketchSize);

export function sourceProfile(artifact) {
  const surface = new Set(), program = new Set();
  // Project validation already bounds file count and total bytes. Independent sets keep file order immaterial.
  for (const { path, content } of artifact.files) {
    if (/(?:^|\/)(?:tests?|__tests__|fixtures?|node_modules|vendor)\//i.test(path) || /\.(?:test|spec)\.[^.]+$/.test(path)) continue;
    if (/\.html?$/i.test(path) || /\.(?:vue|svelte)$/i.test(path)) {
      for (const [, script] of content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) codeFeatures(script, program);
      surfaceFeatures(content.replace(/<!--[\s\S]*?-->|<(style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ''), surface);
    } else if (sourceExtension.test(path)) {
      codeFeatures(content, program);
      if (artifact.runtime.kind === 'web' || /\.[jt]sx$/i.test(path)) surfaceFeatures(content, surface);
    }
  }
  return { runtime: artifact.runtime.kind, surface: sketch(surface), program: sketch(program) };
}

// Both sorted sketches retain the smallest hashes. Compare only the smallest hashes of the union.
function distance(a, b) {
  let i = 0, j = 0, union = 0, overlap = 0;
  while (union < sketchSize && (i < a.length || j < b.length)) {
    const left = a[i] ?? Infinity, right = b[j] ?? Infinity;
    if (left <= right) i++;
    if (right <= left) j++;
    if (left === right) overlap++;
    union++;
  }
  return union ? 1 - overlap / union : 0;
}

// Compare visible controls by semantic role, position and size. Spread each observation over nearby
// cells so a one-unit spacing adjustment contributes less than moving a tool across the screen.
function screenProfile(snapshot) {
  const cells = new Map();
  let count = 0;
  const deposit = (role, x, y, weight) => {
    const column = Math.floor(x), row = Math.floor(y);
    for (const cx of [column, column + 1]) for (const cy of [row, row + 1]) {
      const mass = weight * (1 - Math.abs(cx - x)) * (1 - Math.abs(cy - y));
      if (!mass) continue;
      const key = role + '/' + cx + '/' + cy;
      cells.set(key, (cells.get(key) || 0) + mass);
    }
  };
  for (const feature of snapshot.slice(0, 128)) {
    const match = /^([a-z][a-z\d:-]*)\|(\d+),(\d+),(\d+),(\d+)$/.exec(feature);
    if (!match) continue;
    const [x, y, w, h] = match.slice(2).map(Number);
    if (Math.max(x, y, w, h) > 16) continue;
    deposit(match[1], (x + w / 2) / 4, (y + h / 2) / 4, 0.8);
    deposit(match[1] + ':size', w / 4, h / 4, 0.2);
    count++;
  }
  return count >= 3 ? { cells, count } : null;
}

function screenDistance(a, b) {
  let shared = 0;
  for (const [key, value] of a.cells) shared += Math.min(value, b.cells.get(key) || 0);
  return Math.max(0, 1 - (2 * shared) / (a.count + b.count));
}

const snapshotCache = new WeakMap();
function screensFor(snapshots) {
  if (!snapshots?.length) return [];
  if (snapshotCache.has(snapshots)) return snapshotCache.get(snapshots);
  const screens = [];
  // Keep representative views across the entire sequence, including the final observed result.
  const samples = Math.min(8, snapshots.length);
  for (let i = 0; i < samples; i++) {
    const index = Math.round(i * (snapshots.length - 1) / Math.max(1, samples - 1));
    const profile = screenProfile(snapshots[index]);
    if (profile && screens.every(other => screenDistance(profile, other) > 0.09)) screens.push(profile);
  }
  snapshotCache.set(snapshots, screens);
  return screens;
}

const comparisonCache = new WeakMap();
function observedDistance(a, b) {
  if (!a.length || !b.length) return null;
  let known = comparisonCache.get(a);
  if (!known) { known = new WeakMap(); comparisonCache.set(a, known); }
  if (known.has(b)) return known.get(b);
  // Match states in either direction; an implementation may use several steps for the same task.
  const nearestA = a.map(() => 1), nearestB = b.map(() => 1);
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    const gap = screenDistance(a[i], b[j]);
    nearestA[i] = Math.min(nearestA[i], gap);
    nearestB[j] = Math.min(nearestB[j], gap);
  }
  const mean = values => values.reduce((total, value) => total + value, 0) / values.length;
  const result = (mean(nearestA) + mean(nearestB)) / 2;
  known.set(b, result);
  return result;
}

function structuralSeparation(left, right) {
  const a = left.sourceProfile, b = right.sourceProfile;
  if (!a || !b || a.runtime !== b.runtime) return 1;
  const code = distance(a.program, b.program);
  const markup = distance(a.surface, b.surface);
  let structure = code;
  if (a.surface.length || b.surface.length) {
    structure = a.program.length || b.program.length ? 0.78 * markup + 0.22 * code : markup;
  }
  if (a.runtime !== 'web') return structure;
  const observed = observedDistance(screensFor(left.layoutSnapshots), screensFor(right.layoutSnapshots));
  return observed === null ? structure : 0.62 * observed + 0.38 * structure;
}

function separation(left, right) {
  if (left.signature && left.signature === right.signature) return 0;
  const externallySimilar=(node,peer)=>(node.independentComparisons||[]).some(entry=>entry.referenceId===peer.id &&
    entry.referenceKey===(peer.artifactKey || peer.id) && entry.artifactKey===(node.artifactKey || node.id));
  if(externallySimilar(left,right) || externallySimilar(right,left)) return 0;
  const structural = structuralSeparation(left, right);
  if (!Object.hasOwn(left,'visualReview') && !Object.hasOwn(right,'visualReview')) return structural;
  const isWeb = node => node.runtime?.kind === 'web' || node.sourceProfile?.runtime === 'web' || Object.hasOwn(node,'visualReview');
  if (!isWeb(left) || !isWeb(right)) return structural;
  const sameVersion=(entry,subject,ref)=>entry.referenceId===ref.id && (entry.subjectKey && entry.referenceKey
    ? entry.subjectKey===(subject.artifactKey || subject.id) && entry.referenceKey===(ref.artifactKey || ref.id) &&
      (!entry.subjectProofKey || entry.subjectProofKey===subject.proofKey) && (!entry.referenceProofKey || entry.referenceProofKey===ref.proofKey)
    : !(subject.comparisonEpoch || ref.comparisonEpoch));
  const pair = [
    ...(left.visualComparisons || []).filter(entry => sameVersion(entry,left,right)),
    ...(right.visualComparisons || []).filter(entry => sameVersion(entry,right,left)),
    ...(left.selectionComparisons || []).filter(entry => sameVersion(entry,left,right)),
    ...(right.selectionComparisons || []).filter(entry => sameVersion(entry,right,left)),
  ];
  if (!pair.length) return null;
  if (pair.some(entry => entry.distinct !== true || !Number.isInteger(entry.openingScore) ||
      !Number.isInteger(entry.workflowScore) || Math.min(entry.openingScore, entry.workflowScore) < 3 ||
      Math.max(entry.openingScore, entry.workflowScore) > 4)) return 0;
  const rendered = Math.min(...pair.map(entry => Math.min(entry.openingScore,entry.workflowScore))) / 4;
  return 0.8 * rendered + 0.2 * structural;
}

function rankEligible(nodes) {
  return nodes.filter(n => n.eligible && n.sourceUrl && (!Object.hasOwn(n,'visualReview') || n.visualReview?.ready === true))
    .sort((a, b) => b.score - a.score || b.generation - a.generation || a.sequence - b.sequence);
}

export function selectCandidates(nodes, limit) {
  const ranked=rankEligible(nodes);
  const gaps = ranked.map((node, i) => ranked.slice(0, i).map(other => separation(node, other) ?? 0));
  let best = [], bestValue = -Infinity, bestFamilies = 0;
  const group = [];
  // Compare feasible sets of up to four slots so that choosing a
  // middle-of-the-road candidate first cannot hide three mutually distinct, qualifying alternatives.
  function visit(start, quality, closest) {
    const size = group.length;
    const value = quality + 25 * Math.max(0, size - 1) * closest;
    const families = new Set(group.map(i => ranked[i].family)).size;
    if (size > best.length || (size === best.length && (value > bestValue || (value === bestValue && families > bestFamilies)))) {
      best = [...group]; bestValue = value; bestFamilies = families;
    }
    if (size === limit || size + ranked.length - start < best.length) return;
    for (let i = start; i < ranked.length; i++) {
      const gap = group.reduce((min, j) => Math.min(min, gaps[i][j]), closest);
      if (gap < minimumDistance) continue;
      group.push(i);
      visit(i + 1, quality + ranked[i].score, gap);
      group.pop();
    }
  }
  visit(0, 0, 1);
  return best.map(i => ranked[i]);
}

// Choose just one unanswered edge of a potentially complete set. The shortlist
// bounds CPU as a run grows. Only real comparisons can qualify its members.
export function missingSelectionPair(nodes, limit) {
  if (limit < 2) return null;
  const ranked=rankEligible(nodes).filter(n=>n.runtime?.kind==='web' && n.proofKey);
  if (ranked.length<limit) return null;
  const candidates=ranked.slice(0,8);
  const layouts=new Set(candidates.map(n=>n.genome?.workflow));
  for (const n of ranked.slice(8)) {
    if (!layouts.has(n.genome?.workflow)) {candidates.push(n);layouts.add(n.genome?.workflow);}
    if(candidates.length===12) break;
  }
  if(candidates.length<12) candidates.push(...ranked.slice(8).filter(n=>!candidates.includes(n)).slice(0,12-candidates.length));
  const edges=candidates.map((node,i)=>candidates.slice(0,i).map(other=>{
    const gap=separation(node,other);
    return {node,other,gap,estimate:gap ?? structuralSeparation(node,other)};
  }));
  let best, bestValue=-Infinity;
  function visit(selected,missing,score,closest,start) {
    if(selected.length===limit) {
      if(!missing.length)return;
      // Prefer one comparison that can finish a set, then prefer evidence
      // of different working surfaces and stronger individual quality.
      const value=-1000*missing.length+100*closest+score/limit;
      if(value>bestValue) {bestValue=value;best=missing.reduce((a,b)=>a.estimate<b.estimate?a:b);}
      return;
    }
    for(let i=start;i<=candidates.length-(limit-selected.length);i++) {
      const pairs=selected.map(j=>edges[i][j]);
      if(pairs.some(edge=>edge.gap!==null && edge.gap<minimumDistance)) continue;
      visit([...selected,i],[...missing,...pairs.filter(edge=>edge.gap===null)],
        score+candidates[i].score,Math.min(closest,...pairs.map(edge=>edge.estimate)),i+1);
    }
  }
  visit([],[],0,1,0);
  return best ? [best.node,best.other] : null;
}
