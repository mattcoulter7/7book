// A dependency-free reference example for the plan. No app, DB, image or PDF processing.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const f = JSON.parse(readFileSync(new URL('./discovery-cases.json', import.meta.url), 'utf8'))
const expected = f.expected
const sorted = items => [...items].sort()
const all = new Map(f.photos.filter(p => p.owner === f.owner).map(p => [p.id, p]))
const key = p => p.place + '/' + p.day
const allowed = p => p && !p.reject && p.day && p.place && !f.hiddenPlaces.includes(p.place)
const visits = new Map()
for (const p of all.values()) {
  if (!allowed(p)) continue
  if (!visits.has(key(p))) visits.set(key(p), [])
  visits.get(key(p)).push(p)
}
assert.equal(visits.size, expected.eligibleVisitCount)
assert.deepEqual(visits.get('beach/2017-02-10').map(p => p.id), ['p1','p2'])
const occurrences = new Set(), covered = new Set(), unknown = new Set(), usedFamilies = new Set()
for (const s of f.history) {
  if (s.owner !== f.owner || !s.jobs.includes('done')) continue
  for (const [id, role, frozenVisit] of s.frames) {
    if (!['interior', 'cover'].includes(role)) continue
    const p = all.get(id)
    assert.ok(p, 'No cross-owner reference')
    occurrences.add([s.snapshot, id, role].join('/'))
    usedFamilies.add(p.family)
    if (role !== 'interior') continue
    if (frozenVisit) covered.add(frozenVisit)
    // This fixture bounds the possible ambiguity to the one affected cohort.
    // The current visit is withheld, never used as proof of the old location.
    if (!frozenVisit && allowed(p)) unknown.add(key(p))
  }
}
assert.deepEqual(sorted(occurrences), expected.occurrences)
assert.deepEqual(sorted(covered), expected.covered)
assert.deepEqual(sorted(unknown), expected.unknown)
const unused = p => !usedFamilies.has(p.family)
assert.equal(unused(all.get('copied')), false)
assert.equal(unused(all.get('p3')), false)
assert.equal(unused(all.get('p4')), true)
const fresh = [], gapEligible = []
for (const [visit, group] of visits) {
  if (covered.has(visit)) fresh.push(...group.filter(unused).map(p => p.id))
  else if (!unknown.has(visit) && group.some(unused)) gapEligible.push(visit)
}
assert.deepEqual(sorted(fresh),expected.unusedInCovered)
assert.deepEqual(sorted(gapEligible),expected.claims)
// ISO days are already verified local labels, never timestamps inferred from a device.
const days = (a, b) => (Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000
const byPlace = new Map()
for (const group of visits.values()) {
  const {place, day} = group[0]
  if (!byPlace.has(place)) byPlace.set(place, [])
  byPlace.get(place).push(day)
}
const recurring = []
for (const [place, values] of byPlace) {
  const dates = sorted(values)
  if (dates.length >= 3 && days(dates[0], dates.at(-1)) >= 90 &&
    new Set(dates.map(d => d.slice(0,7))).size >= 2) recurring.push(place)
}
assert.deepEqual(sorted(recurring), expected.recurringPlaces)
function qualifies(pair) {
  const x = all.get(pair.a), y = all.get(pair.b)
  return Boolean(allowed(x) && allowed(y) && x.family !== y.family && x.place === y.place &&
    days(x.day, y.day) >= 365 && pair.geometry && pair.crop && pair.printable && pair.dated &&
    pair.pageB === pair.pageA + 1 && pair.leftSide === 'left' && pair.rightSide === 'right')
}
for (const c of f.pairs) assert.equal(qualifies({...f.pairDefaults, ...c}), c.expect, c.case)
const overlap = (a,b) => f.overlapByStory[sorted([a.story,b.story]).join('/')] ?? 0
function slate({pair = true, hidden = []} = {}) {
  const results = []
  const pool = f.candidates.filter(c => c.base >= .70 && !hidden.includes(c.story) && (pair || c.key !== 'paired'))
  while (results.length < 3) {
    const ranked = pool.filter(c => !results.some(r => r.story === c.story))
      .map(c => ({...c, score:c.base - .30 * Math.max(0, ...results.map(r => overlap(r,c)))}))
      .sort((a,b) => b.score-a.score || a.key.localeCompare(b.key))
    if (!ranked.length || ranked[0].score < .65) break
    results.push(ranked[0])
  }
  return results.map(v => v.key)
}
assert.deepEqual(slate(), expected.slate)
assert.deepEqual(slate({pair:false}), expected.fallback)
assert.deepEqual(slate({hidden:['beach']}), ['spring','annual'])
assert.deepEqual(slate({hidden:['spring','annual','beach']}), [])
assert.deepEqual(slate(),expected.slate)
console.log('PASS — ' + visits.size + ' trusted visits, use history and exclusions, ' + f.pairs.length + ' pair cases, stable and fallback shelves. Synthetic facts only.')
