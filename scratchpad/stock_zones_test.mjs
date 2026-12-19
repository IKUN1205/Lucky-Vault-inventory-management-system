// node scratchpad/stock_zones_test.mjs   — the zone names of the page, the database and the plan rule agree (Will 11/11: Dragon Ball and One Piece zones)
import { readFileSync } from 'fs'
import { ZONES, ZONE_GROUPS, ZONE_PATTERN, BATCH_ZONE_PATTERN, STOCK_BRANDS, UNSORTED, STORE_ZONE, STORE_ZONES, STORE_ZONE_MAX, zoneMax, zoneRank, isBigZone, isStoreZone, isOverLimit, planZoneSubmit, zoneLabel, zoneState, nextZone, showcasesLeft, storeWaitsFor, submitZones } from '../src/lib/stockCheck.js'

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra) } }

const re = new RegExp(ZONE_PATTERN)
ok('115 small zones (Will 12/18: K, L, M, N)', ZONES.length === 115, ZONES.length)
ok('no zone twice', new Set(ZONES).size === ZONES.length)
ok('the 70 Pokemon zones first (A-N)', ZONES.slice(0, 70).join() === 'ABCDEFGHIJKLMN'.split('').flatMap(l => [1, 2, 3, 4, 5].map(n => l + n)).join())
ok('Dragon Ball 1-5', ['DB1', 'DB2', 'DB3', 'DB4', 'DB5'].every(z => ZONES.includes(z)))
for (const c of ['BLU', 'PUR', 'RED', 'GRN', 'YEL', 'BLK', 'LD', 'JPOP']) ok(`One Piece ${c} 1-5`, [1, 2, 3, 4, 5].every(n => ZONES.includes(c + n)))
ok('every zone passes the pattern', [...ZONES, ...STORE_ZONES, UNSORTED, STORE_ZONE].every(z => re.test(z)), [...ZONES, ...STORE_ZONES].filter(z => !re.test(z)).join())
// the pattern lets in nothing the page does not have
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
const tries = [...letters.flatMap(a => [0, 1, 5, 6].map(n => a + n)), ...letters.flatMap(a => letters.flatMap(b => [0, 1, 5, 6].map(n => a + b + n))),
  ...['BLU', 'PUR', 'RED', 'GRN', 'YEL', 'BLK', 'BLUE', 'LDR', 'DON', 'OP', 'DBS'].flatMap(c => [0, 1, 5, 6, 11].map(n => c + n)), 'unsorted', 'store', 'Unsorted ', ' A1', 'A1 ', 'A11', 'DB1\n', '']
const pageZones = [...ZONES, ...STORE_ZONES]   // Will 12/15: the showcases SC1-SC4
ok('the pattern lets in only the page zones', tries.filter(t => re.test(t)).every(t => pageZones.includes(t)), tries.filter(t => re.test(t) && !pageZones.includes(t)).join())
// 11/24: the newest migration carries the live pattern; the older files hold the patterns they set at their time.
// 12/15: the newest is the showcase one; its stock_zone_qty check also keeps the batch alternative (stock_zones_batch_migration.sql).
for (const f of ['scripts/stock_zones_mn_migration.sql']) {     // 12/18: the newest is M / N
  const found = [...readFileSync(new URL('../' + f, import.meta.url), 'utf8').matchAll(/zone ~ '([^']+)'/g)].map(m => m[1])
  ok(`${f} has the pattern twice and the batch pattern once`, found.length === 3 && found[0] === ZONE_PATTERN && found[1] === ZONE_PATTERN && found[2] === BATCH_ZONE_PATTERN, found.join(' | '))
}
ok('groups cover the zones in order', ZONE_GROUPS.flatMap(g => g.rows.flatMap(r => r.zones)).join() === ZONES.join())
ok('every row is five zones', ZONE_GROUPS.every(g => g.rows.every(r => r.zones.length === 5)))
ok('a new zone holds 120', zoneMax('BLU3') === 120 && zoneMax('DB1') === 120 && !isBigZone('LD5'))
ok('brands', STOCK_BRANDS.join() === 'Pokemon,One Piece,Dragon Ball Fusion World')

// the plan rule treats a new zone as any zone
const rows = new Map([['OP1', [{ id: 'r1', quantity: 4, status: 'in_inventory' }]], ['DB9', [{ id: 'r2', quantity: 2, status: 'in_inventory' }]], ['PK1', [{ id: 'r3', quantity: 3, status: 'in_inventory' }]]])
let p = planZoneSubmit({ submit: new Set(['BLU1']), scans: new Map([['BLU1|OP1', 4]]), ledger: new Map([['A1|PK1', { qty: 3, at: '2026-11-05' }]]), rows })
ok('first scan of a One Piece card equal to stock changes nothing', p.fixes.length === 0 && p.zeroed.length === 0 && p.raised.length === 0 && p.changes.get('OP1')?.[0]?.zone === 'BLU1' && p.changes.get('OP1')[0].qty === 4)
p = planZoneSubmit({ submit: new Set(['BLU1']), scans: new Map([['BLU1|OP1', 3]]), ledger: new Map(), rows })
ok('a part scan (3 of 4) lowers nothing: the rest may sit in a zone not scanned yet', p.fixes.length === 0 && p.zeroed.length === 0)
p = planZoneSubmit({ submit: new Set(['BLU1', 'DB1']), scans: new Map([['BLU1|OP1', 3], ['DB1|DB9', 2]]), ledger: new Map([['A1|PK1', { qty: 3, at: '2026-11-05' }]]), rows, finishing: true })
ok('finishing lists the copy no zone holds, and only that', p.zeroed.length === 1 && p.zeroed[0].id === 'OP1' && p.zeroed[0].to === 3 && p.fixes.length === 0)
ok('a copy no zone holds is marked unheld at the finish', p.zeroed[0].unheld === true)
p = planZoneSubmit({ submit: new Set(['RED2']), scans: new Map([['RED2|OP1', 6]]), ledger: new Map(), rows })
ok('more than stock is never added by itself', p.raised.length === 1 && p.holdUnlessTicked.has('OP1') && p.fixes.length === 0)
p = planZoneSubmit({ submit: new Set(['DB2']), scans: new Map([['DB2|XX', 1]]), ledger: new Map(), rows })
ok('a card of a game not checked is an extra, not changed', p.extras.length === 1 && p.fixes.length === 0)

// Will 11/12: zones written out on the page; the codes stay what is stored
ok('label: Blue 1', zoneLabel('BLU1') === 'Blue 1')
ok('label: Dragon Ball 5', zoneLabel('DB5') === 'Dragon Ball 5')
ok('label: Purple / Red / Green / Yellow / Black', ['PUR2', 'RED3', 'GRN4', 'YEL5', 'BLK1'].map(zoneLabel).join(',') === 'Purple 2,Red 3,Green 4,Yellow 5,Black 1')
ok('label: Leader + DON!! 3', zoneLabel('LD3') === 'Leader + DON!! 3')
ok('label: JP One Piece 2', zoneLabel('JPOP2') === 'JP One Piece 2')
ok('JPOP0 / JPOP6 / JPO1 refused', !['JPOP0', 'JPOP6', 'JPO1', 'JP1'].some(z => new RegExp(ZONE_PATTERN).test(z)))
ok('label: Pokemon zones as they are', zoneLabel('A1') === 'A1' && zoneLabel('J5') === 'J5')
ok('label: big zones', zoneLabel(UNSORTED).startsWith('Unsorted') && zoneLabel(STORE_ZONE).startsWith('Store'))
ok('every zone has a label, all different', new Set(ZONES.map(zoneLabel)).size === ZONES.length && ZONES.every(z => zoneLabel(z)))
ok('no label is a code of the pattern except Pokemon', ZONES.filter(z => new RegExp(ZONE_PATTERN).test(zoneLabel(z))).every(z => /^[A-N][1-5]$/.test(z)))
ok('state: finished = done', zoneState({ done: true, scanned: 0, held: 5 }) === 'done')
ok('state: nothing scanned, nothing recorded = empty', zoneState({ done: false, scanned: 0, held: 0 }) === 'empty')
ok('state: recorded, not finished = todo', zoneState({ done: false, scanned: 0, held: 3 }) === 'todo')
ok('state: scanned, not finished = todo', zoneState({ done: false, scanned: 2, held: 0 }) === 'todo')

// Will 12/15 (D-20261215-05): the store's four showcases
ok('showcases SC1-SC4', STORE_ZONES.join() === 'SC1,SC2,SC3,SC4' && STORE_ZONES.every(z => !ZONES.includes(z)))
ok('label: Showcase 1-4', STORE_ZONES.map(zoneLabel).join() === 'Showcase 1 / 展柜 1,Showcase 2 / 展柜 2,Showcase 3 / 展柜 3,Showcase 4 / 展柜 4')
ok('label: Store unchanged', zoneLabel(STORE_ZONE) === 'Store / 门店')
ok('pattern takes SC1-SC4', STORE_ZONES.every(z => re.test(z)))
ok('pattern refuses SC0 / SC5 / sc1 / SC / SC11 / Showcase1', !['SC0', 'SC5', 'sc1', 'Sc1', 'SC', 'SC11', ' SC1', 'SC1 ', 'Showcase1'].some(z => re.test(z)))
ok('isStoreZone: Store and SC1-SC4 only', [STORE_ZONE, ...STORE_ZONES].every(isStoreZone) && ![UNSORTED, 'A1', 'JPOP5', '12/4', 'SC5', 'sc1', '', null, undefined].some(isStoreZone))
const order = ['Store', 'SC4', 'SC2', 'Unsorted', 'SC1', '12/4', 'SC3', 'JPOP5', 'A1', 'DB1'].sort((a, b) => zoneRank(a) - zoneRank(b))
ok('rank: small zones, batches, Unsorted, SC1-SC4, Store', order.join() === 'A1,DB1,JPOP5,12/4,Unsorted,SC1,SC2,SC3,SC4,Store', order.join())
ok('rank: the old zones keep their order', [...ZONES].every((z, i) => zoneRank(z) === i) && zoneRank('12/4') < zoneRank(UNSORTED) && zoneRank(UNSORTED) < zoneRank(STORE_ZONE))
ok('a showcase holds the store limit', STORE_ZONES.every(z => zoneMax(z) === STORE_ZONE_MAX) && zoneMax(STORE_ZONE) === STORE_ZONE_MAX && !isOverLimit('SC1', STORE_ZONE_MAX) && isOverLimit('SC1', STORE_ZONE_MAX + 1))
ok('isBigZone unchanged in this step', isBigZone(STORE_ZONE) && isBigZone(UNSORTED) && !STORE_ZONES.some(isBigZone))

// Will 12/15 (D-20261215-07): the first showcase round. Every store card is recorded in 'Store'; a showcase count moves it out.
const sr = (q) => [{ id: 'r' + q, quantity: q, status: 'in_inventory' }]
const quiet = (pl) => pl.fixes.length === 0 && pl.zeroed.length === 0 && pl.raised.length === 0 && pl.people.length === 0
const zq = (pl, id) => Object.fromEntries((pl.changes.get(id) || []).map(c => [c.zone, c.qty]))
p = planZoneSubmit({ submit: new Set(['SC1']), scans: new Map([['SC1|X', 1]]), ledger: new Map([['Store|X', { qty: 1, at: '2026-12-02' }]]), rows: new Map([['X', sr(1)]]) })
ok('Store 1, SC1 scans 1: stock stays, the card leaves Store', quiet(p) && zq(p, 'X').SC1 === 1 && zq(p, 'X').Store === 0, JSON.stringify([...p.changes]))
p = planZoneSubmit({ submit: new Set(['SC1']), scans: new Map([['SC1|X', 1]]), ledger: new Map([['Store|X', { qty: 2, at: '2026-12-02' }]]), rows: new Map([['X', sr(2)]]) })
ok('stock 2, Store 2, SC1 scans 1: one stays in Store with its old date', quiet(p) && zq(p, 'X').SC1 === 1 && zq(p, 'X').Store === 1 && p.changes.get('X').find(c => c.zone === 'Store').at === '2026-12-02', JSON.stringify([...p.changes]))
p = planZoneSubmit({ submit: new Set(['SC1', 'SC2']), scans: new Map([['SC1|X', 1], ['SC2|X', 1]]), ledger: new Map([['SC2|X', { qty: 1, at: '2026-12-15' }], ['Store|X', { qty: 1, at: '2026-12-02' }]]), rows: new Map([['X', sr(2)]]) })
ok('second showcase submitted later: Store gives up the second copy too', quiet(p) && zq(p, 'X').SC1 === 1 && zq(p, 'X').Store === 0, JSON.stringify([...p.changes]))
p = planZoneSubmit({ submit: new Set(['SC1']), scans: new Map([['SC1|X', 1]]), ledger: new Map([['Store|X', { qty: 1, at: '2026-12-02' }]]), rows: new Map([['X', sr(1)]]), recentlySold: new Set(['X']) })
ok('sold lately: Store is left alone', quiet(p) && zq(p, 'X').SC1 === 1 && !('Store' in zq(p, 'X')), JSON.stringify([...p.changes]))
p = planZoneSubmit({ submit: new Set(['SC1']), scans: new Map([['SC1|X', 2]]), ledger: new Map([['Store|X', { qty: 1, at: '2026-12-02' }]]), rows: new Map([['X', sr(1)]]) })
ok('SC1 scans more than stock: listed with a box, never raised by itself', p.raised.length === 1 && p.holdUnlessTicked.has('X') && p.fixes.length === 0)
p = planZoneSubmit({ submit: new Set(['SC1']), scans: new Map([['SC1|Y', 1]]), ledger: new Map(), rows: new Map() })
ok('scanned in a showcase, no store row: listed as extra, nothing written to stock', p.extras.length === 1 && p.extras[0].id === 'Y' && quiet(p))
// Store may only be submitted once the four showcases are done: its records are all that protect a showcase not counted yet.
const led = new Map([['Store|X', { qty: 2, at: '2026-12-02' }], ['Store|Z', { qty: 1, at: '2026-12-02' }]])
const room = [...STORE_ZONES, STORE_ZONE]
const recs = new Set(['Store'])
let sub = submitZones({ roomZones: room, done: new Set(['SC1', 'SC2', 'SC4', 'Store']), withScans: new Set(['SC1']), withRecords: recs })
ok('SC3 not done: Store stays out of the submit', sub.has('SC1') && !sub.has('Store') && showcasesLeft(new Set(['SC1', 'SC2', 'SC4', 'Store'])).join() === 'SC3')
p = planZoneSubmit({ submit: sub, scans: new Map([['SC1|X', 1]]), ledger: led, rows: new Map([['X', sr(2)], ['Z', sr(1)]]), finishing: true })
ok('SC3 not done, round finished: nothing lowered (second copy may be in SC3)', quiet(p) && zq(p, 'X').Store === 1 && !p.changes.has('Z'), JSON.stringify([p.fixes, p.zeroed]))
sub = submitZones({ roomZones: room, done: new Set([...STORE_ZONES, 'Store']), withScans: new Set(['SC1']), withRecords: recs })
ok('all four done + Store done: Store goes in', sub.has('Store') && sub.has('SC1') && !sub.has('SC2') && showcasesLeft(new Set(STORE_ZONES)).length === 0)
p = planZoneSubmit({ submit: sub, scans: new Map([['SC1|X', 1]]), ledger: led, rows: new Map([['X', sr(2)], ['Z', sr(1)]]), finishing: true })
ok('all done: the copy not found lowers 2 to 1, the card not found is listed to go to 0 with a box', p.fixes.length === 1 && p.fixes[0].id === 'X' && p.fixes[0].to === 1 && p.zeroed.length === 1 && p.zeroed[0].id === 'Z' && p.holdUnlessTicked.has('Z') && zq(p, 'X').Store === 0, JSON.stringify([p.fixes, p.zeroed]))
sub = submitZones({ roomZones: room, done: new Set(STORE_ZONES), withScans: new Set(['SC1']), withRecords: recs })
p = planZoneSubmit({ submit: sub, scans: new Map([['SC1|X', 1]]), ledger: led, rows: new Map([['X', sr(2)], ['Z', sr(1)]]), finishing: true })
ok('all four done, Store not marked done: its records stay, nothing lowered', !sub.has('Store') && quiet(p) && zq(p, 'X').Store === 1)
sub = submitZones({ roomZones: [...ZONES, UNSORTED], done: new Set(['A1', UNSORTED]), withScans: new Set(['A1']), withRecords: new Set([UNSORTED]) })
ok('Inventory submits as before', [...sub].join() === 'A1,Unsorted')
ok('next zone: showcase to showcase, never A1', nextZone('SC1') === 'SC2' && nextZone('SC3') === 'SC4' && nextZone('SC4') === null && nextZone(STORE_ZONE) === null && nextZone(UNSORTED) === null)
ok('next zone: Inventory as before', nextZone('A1') === 'A2' && nextZone('J5') === 'K1' && nextZone('L5') === 'M1' && nextZone('N5') === ZONES[70] && nextZone(ZONES[ZONES.length - 1]) === null && nextZone('12/4') === null)

// Codex 12/15: the store is submitted whole
ok('store waits for the showcases left', storeWaitsFor(room, new Set(['SC1', 'SC2'])).join() === 'SC3,SC4' && storeWaitsFor(room, new Set(STORE_ZONES)).length === 0)
ok('Inventory never waits', storeWaitsFor([...ZONES, UNSORTED], new Set()).length === 0)
// a sale took its copy off SC1's record though it left SC2: with the four showcases in one submit nothing is lowered
p = planZoneSubmit({ submit: new Set(STORE_ZONES), scans: new Map([['SC1|X', 1], ['SC2|X', 1]]), ledger: new Map([['SC2|X', { qty: 2, at: '2026-12-15' }]]), rows: new Map([['X', sr(2)]]) })
ok('sale decremented the wrong showcase: all four together lower nothing', quiet(p) && zq(p, 'X').SC1 === 1 && zq(p, 'X').SC2 === 1, JSON.stringify([p.fixes, [...p.changes]]))
p = planZoneSubmit({ submit: new Set(STORE_ZONES), scans: new Map([['SC1|X', 1], ['SC2|X', 1]]), ledger: new Map([['SC1|X', { qty: 1, at: '2026-12-10' }], ['Store|X', { qty: 1, at: '2026-12-02' }]]), rows: new Map([['X', sr(2)]]) })
ok('SC1 1 + Store 1 from before, the Store copy now in SC2: Store gives it up, 2 records for 2 copies', quiet(p) && zq(p, 'X').SC2 === 1 && zq(p, 'X').Store === 0, JSON.stringify([...p.changes]))

console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
