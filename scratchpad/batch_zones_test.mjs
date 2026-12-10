// node scratchpad/batch_zones_test.mjs — Grading batches as zones (Will 12/09)
import { readFileSync } from 'fs'
import { ZONES, UNSORTED, STORE_ZONE, BATCH_ZONE_PATTERN, isBatchZone, zoneRank, planZoneSubmit } from '../src/lib/stockCheck.js'
let fail = 0
const ok = (n, c) => { if (!c) { fail++; console.log('FAIL', n) } }
for (const b of ['11/19 pokemon', '11/23 PART1', '11/23 part 6', '11/24 part1', 'redo batch 11/27', '11/30 Part 1', '11/30', '12/4', '12/5-12/9 buys', 'redo 12/3 pt.1']) ok(b, isBatchZone(b))
for (const z of [...ZONES, UNSORTED, STORE_ZONE, '', null, 'part 6', 'x'.repeat(40) + '12/4', "12/4'"]) ok(`not a batch: ${z}`, !isBatchZone(z))
ok('order', [STORE_ZONE, UNSORTED, '12/4', 'JPOP5', 'A1'].sort((a, b) => zoneRank(a) - zoneRank(b)).join() === 'A1,JPOP5,12/4,Unsorted,Store')
ok('migration carries the pattern', readFileSync(new URL('../scripts/stock_zones_batch_migration.sql', import.meta.url), 'utf8').includes(BATCH_ZONE_PATTERN))
// a count that finishes does not zero a copy recorded in a batch
const p = planZoneSubmit({ submit: new Set(['A1']), scans: new Map(), ledger: new Map([['12/4|1', { qty: 2, at: null }]]), rows: new Map([['1', [{ id: 'r', quantity: 2, status: 'in_inventory' }]]]), finishing: true })
ok('batch copies kept at finish', !p.fixes.length && !p.zeroed.length && !p.people.length)
// a batch card counted on a shelf leaves its batch; stock stays
const run = (stock, scans, ledger, more = {}) => {
  const q = planZoneSubmit({ submit: new Set(['A1', 'A2']), scans: new Map(Object.entries(scans).map(([z, n]) => [`${z}|1`, n])), ledger: new Map(Object.entries(ledger).map(([z, n]) => [`${z}|1`, { qty: n, at: null }])), rows: new Map([['1', [{ id: 'r', quantity: stock, status: 'in_inventory' }]]]), ...more })
  return JSON.stringify([Object.fromEntries((q.changes.get('1') || []).map(c => [c.zone, c.qty])), q.fixes.length + q.zeroed.length, q.raised.length])
}
const same = (n, got, want) => ok(`${n}: ${got}`, got === JSON.stringify(want))
for (const finishing of [false, true]) {
  same('one copy', run(1, { A1: 1 }, { '12/4': 1 }, { finishing }), [{ A1: 1, '12/4': 0 }, 0, 0])
  same('one of three', run(3, { A1: 1 }, { '12/4': 3 }, { finishing }), [{ A1: 1, '12/4': 2 }, 0, 0])
  same('shelf copy and batch copy are two copies', run(2, { A1: 1 }, { A1: 1, '12/4': 1 }, { finishing }), [{}, 0, 0])
  same('two batches', run(2, { A1: 2 }, { '11/30': 1, '12/4': 1 }, { finishing }), [{ A1: 2, '11/30': 0, '12/4': 0 }, 0, 0])
  same('may have come from B1, not submitted', run(2, { A2: 1 }, { B1: 1, '12/4': 1 }, { finishing }), [{ A2: 1 }, 0, 0])
  same('sold lately: batch left alone', run(1, { A1: 1 }, { '12/4': 1 }, { finishing, recentlySold: new Set(['1']) }), [{ A1: 1 }, 0, 0])
  same('more than stock: listed, needs the box', run(1, { A1: 2 }, { '12/4': 1 }, { finishing }), [{ A1: 2, '12/4': 0 }, 0, 1])
}
console.log(fail ? `${fail} FAILED` : 'all pass'); process.exit(fail ? 1 : 0)
