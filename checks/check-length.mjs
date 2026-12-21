// Independent exhaustive check of tiny synthetic menus. No production code.
import {readFileSync} from 'node:fs';
import {deepStrictEqual as equal, ok} from 'node:assert/strict';
const source = JSON.parse(readFileSync(new URL('./length-cases.json', import.meta.url), 'utf8'));
const ids = new Set();
const observedPath = process.argv[2];
const actual = observedPath ? JSON.parse(readFileSync(observedPath, 'utf8')) : null;
let tested = 0;
for (const c of source.cases) {
  ok(!ids.has(c.id)); ids.add(c.id);
  const pages = new Set();
  function walk(index, inside) {
    if (index === c.visits.length) {
      if (index > 0) pages.add(inside + Number(c.closing));
      return;
    }
    const menu = c.visits[index][inside % 2 ? 'R' : 'L'];
    for (const count of menu) {
      ok(Number.isSafeInteger(count) && count > 0);
      walk(index+1, inside+count);
    }
  }
  walk(0, c.map + c.directory);
  const inside = [...pages].sort((a,b)=>a-b);
  const exported = inside.map(n=>n+Number(c.cover));
  equal(inside, c.expectedInside, c.id+' inside');
  equal(exported, c.expectedExported, c.id+' exported');
  const targets = {};
  for (const [key, expected] of Object.entries(c.targets)) {
    const n = Number(key);
    const lower = inside.filter(p=>p<n).at(-1);
    const higher = inside.find(p=>p>n);
    targets[key] = pages.has(n) ? [n] : [lower,higher].filter(v=>v!==undefined);
    equal(targets[key],expected,c.id+' target '+key);
    tested++;
  }
  if (observedPath) equal(actual[c.id], {inside,exported,targets}, c.id+' implementation comparison');
  console.log(c.id, inside.join(', ') || 'no complete path');
}
if (observedPath) equal(Object.keys(actual).sort(),[...ids].sort(),'case IDs');
console.log(ids.size, 'abstract menus and',tested,'target checks passed.');
console.log(observedPath ? 'Compared supplied solver results.' : 'Fixture self-check only. No 7book implementation executed.');
