// Stock Check rules, kept apart from the page so they can be tested alone.

// Will 11/13: some labels carry the plain card's TCGplayer id, but the card is the 30th Celebration Classic Collection
// reprint (the inventory row was corrected, the printed label was not). A scan of such a label counts as the 30th card.
// Only add an id here when we hold none of the plain card.
export const LABEL_ALIASES = {
  '85665': '716158',   // Genesect EX (Team Plasma) 11/101: Plasma Blast -> 30th Celebration Classic Collection
  '149080': '716193',  // Buzzwole GX 57/111: Crimson Invasion -> 30th Celebration Classic Collection
  '9910015': '9910072', // Will 11/18: Japanese Sabo OP09-027 labelled 9910015 is the 3 Brothers Pack version (own id 9910072)
}
// Will 12/29「1st 印 84665-1ST，Unlimited 印 84665-UNL 没问题」: a label may carry the printing after the id (also -H Holo / -RH Reverse Holo / -N Normal). Counts and zones
// still go by the id alone; the register and the moves use the printing to take the right row.
const LABEL_WITH_PRINTING = /^(\d+)-(1ST|UNL|H|RH|N)$/i
export const labelPrinting = (raw) => {
  const p = String(raw ?? '').trim().match(LABEL_WITH_PRINTING)?.[2].toUpperCase() || null
  return p === 'H' ? 'HOLO' : p === 'N' ? 'NORMAL' : p
}
// The printing of a stock row, from the PRINTING= tag in its notes; null when the row does not say.
export const rowPrinting = (row) => {
  const p = String(row?.notes || '').match(/PRINTING=\s*([^·]+)/)?.[1].trim() || ''
  return /^1st/i.test(p) ? '1ST' : /^unl/i.test(p) ? 'UNL' : /^reverse/i.test(p) ? 'RH' : /^holo/i.test(p) ? 'HOLO' : /^normal/i.test(p) ? 'NORMAL' : /^foil/i.test(p) ? 'FOIL' : null
}
// Two printings that cannot be the same card. An old card noted only Holofoil / Normal can still be an Unlimited one, so that is no conflict; Reverse is.
export const printingsConflict = (a, b) => {
  if (!a || !b || a === b) return false
  if (a === '1ST' || b === '1ST') return true
  if (a === 'RH' || b === 'RH') return true
  if ([a, b].every(x => x === 'HOLO' || x === 'FOIL')) return false     // two words for foil
  return a !== 'UNL' && b !== 'UNL'
}
// 'Unlimited' and 'Unlimited Holofoil' are both UNL: a Normal label must not take the holo one, nor a Holo label the plain one.
const finishConflict = (row, printing) => {
  if (rowPrinting(row) !== 'UNL') return false
  const holo = /PRINTING=\s*Unl[^·]*holo/i.test(row.notes)
  return (printing === 'NORMAL' && holo) || (printing === 'HOLO' && !holo)
}
// The rows a scan of that printing may take: rows that say so, else rows that do not contradict it. Never another printing's row.
export const rowsOfPrinting = (rows, printing) => {
  if (!printing) return rows
  const same = rows.filter(r => rowPrinting(r) === printing)
  return same.length ? same : rows.filter(r => !printingsConflict(rowPrinting(r), printing) && !finishConflict(r, printing))
}
// The label text again, for a second lookup of the same card.
export const labelText = (id, printing) => (printing ? `${id}-${{ HOLO: 'H', NORMAL: 'N' }[printing] || printing}` : `${id}`)
export const PRINTING_NAME = { '1ST': '1st Edition', UNL: 'Unlimited', HOLO: 'Holofoil', RH: 'Reverse Holofoil', NORMAL: 'Normal' }
export const labelId = (raw) => {
  const id = String(raw ?? '').trim().replace(LABEL_WITH_PRINTING, '$1')
  return Object.hasOwn(LABEL_ALIASES, id) ? LABEL_ALIASES[id] : id
}

// Will 12/18 (LV page)「master的宝可梦分区再帮我做两个新的 字母往后延续2个」: K and L added (K1-K5, L1-L5); 20:43「再给我两个」: M and N.
export const ZONE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N']
const five = (code) => [1, 2, 3, 4, 5].map(n => `${code}${n}`)
// Will 11/11 (Gary's permissions): Dragon Ball 1-5; One Piece by its six colours, 1-5 each; one more for One Piece leaders and DON!!, 1-5.
// The codes are short because the packing slip prints them (lv-finance/single_slip.py). A row is one line of five on the page.
export const ONE_PIECE_ROWS = [['BLU', 'Blue / 蓝'], ['PUR', 'Purple / 紫'], ['RED', 'Red / 红'], ['GRN', 'Green / 绿'], ['YEL', 'Yellow / 黄'], ['BLK', 'Black / 黑'], ['LD', 'Leader + DON!!'], ['JPOP', 'Japanese / 日文']]
// Will 11/24: one more row for Japanese One Piece, 1-5 (JPOP1-JPOP5); the packing slip prints it as JP OP.
export const ZONE_GROUPS = [
  { name: 'Pokemon / 宝可梦', rows: ZONE_LETTERS.map(l => ({ zones: five(l) })) },
  { name: 'Dragon Ball / 龙珠', rows: [{ zones: five('DB') }] },
  { name: 'One Piece / 海贼王', rows: ONE_PIECE_ROWS.map(([code, label]) => ({ label, zones: five(code) })) },
]
export const ZONES = ZONE_GROUPS.flatMap(g => g.rows.flatMap(r => r.zones))
// Will 11/12: on the page a zone is written out (Blue 1, Dragon Ball 1). Only what is shown: the code stays the key in the
// database and what the packing slip prints.
const ZONE_WORDS = { DB: 'Dragon Ball', BLU: 'Blue', PUR: 'Purple', RED: 'Red', GRN: 'Green', YEL: 'Yellow', BLK: 'Black', LD: 'Leader + DON!!', JPOP: 'JP One Piece' }
export function zoneLabel(z) {
  if (z === UNSORTED) return 'Unsorted / 未分区'
  if (z === STORE_ZONE) return 'Store / 门店'
  if (STORE_ZONES.includes(z)) return `Showcase ${z.slice(2)} / 展柜 ${z.slice(2)}`
  const m = /^([A-Z]+)([1-5])$/.exec(z || '')
  return m && ZONE_WORDS[m[1]] ? `${ZONE_WORDS[m[1]]} ${m[2]}` : (z || '')
}
// Will 11/12: the colour of a zone in this round. done = finished in this round (green); empty = nothing scanned and no copies
// recorded there (grey); todo = scanned or recorded, not finished yet (red).
export function zoneState({ done, scanned, held }) {
  if (done) return 'done'
  return (scanned || 0) > 0 || (held || 0) > 0 ? 'todo' : 'empty'
}
// The same names the database lets in: stock_check_scans.zone and stock_zone_qty.zone (scripts/stock_zones_games_migration.sql).
// Will 12/03 + 12/09 (D-20261203-14): a Grading batch taken into stock is a zone of its own, named as the batch ('11/24 part1'), until its
// cards are moved to their real zones on the Grading page. Only stock_zone_qty lets these in (scripts/stock_zones_batch_migration.sql): a batch
// is never counted on Stock Check. A batch name has a date in it; no real zone has a slash.
export const BATCH_ZONE_PATTERN = '^[A-Za-z0-9 ./_-]*[0-9]{1,2}/[0-9]{1,2}[A-Za-z0-9 ./_-]*$'
export const BATCH_ZONE_LENGTH = 40
export const isBatchZone = (z) => !!z && z.length <= BATCH_ZONE_LENGTH && new RegExp(BATCH_ZONE_PATTERN).test(z)
// The order copies leave by a sale or a move: small zones, then batches, then Unsorted, then the showcases SC1-SC4, then the store.
export const zoneRank = (z) => {
  const i = ZONES.indexOf(z)
  if (i >= 0) return i
  const s = STORE_ZONES.indexOf(z)
  return ZONES.length + (isBatchZone(z) ? 0 : z === UNSORTED ? 1 : s >= 0 ? 2 + s : 2 + STORE_ZONES.length)
}
export const ZONE_PATTERN = '^([A-N][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$'
// The games John checks. Gary 11/04 set Pokemon only; Will 11/11 added the two games that got zones.
export const STOCK_BRANDS = ['Pokemon', 'One Piece', 'Dragon Ball Fusion World']
export const UNSORTED = 'Unsorted'        // Gary 11/05: Inventory has one big zone for cards not in a small zone yet
export const STORE_ZONE = 'Store'         // Gary 11/05: the store has no small zones, one big zone
// 2026-12-15, Will 12/15 (D-20261215-05): Front Store singles are kept in 4 showcases, SC1-SC4; stock check and moves go by showcase.
// 'Store' stays: a card in the store not given a showcase yet (every store card before the first showcase round)
// (scripts/stock_zones_showcase_migration.sql must run first). A showcase holds the store's limit for now.
export const STORE_ZONES = ['SC1', 'SC2', 'SC3', 'SC4']
export const isStoreZone = (z) => z === STORE_ZONE || STORE_ZONES.includes(z)
export const ZONE_MAX = 120               // Gary: a small zone holds 100-120 singles; more means the zone needs checking again
export const BIG_ZONE_MAX = 5000          // Gary 11/05: Unsorted 500; Will 11/26 (D-20261126-04): 5000, new Roca cards all go through Unsorted
export const STORE_ZONE_MAX = 1500        // Gary 11/05: the store
export const MAX_LOWERED_SHARE = 0.3      // more than this looks like a mistake, not a real loss
export const RECENT_SALE_DAYS = 3         // a copy sold this recently may still be on the shelf, waiting to be picked
export const isBigZone = (z) => z === UNSORTED || z === STORE_ZONE
export const zoneMax = (z) => (isStoreZone(z) ? STORE_ZONE_MAX : isBigZone(z) ? BIG_ZONE_MAX : ZONE_MAX)
export const isOverLimit = (z, count) => count > zoneMax(z)
// Will 12/15: the zone that opens after this one is done. A showcase leads to the next showcase, never into Inventory's zones.
export const nextZone = (z) => {
  const list = STORE_ZONES.includes(z) ? STORE_ZONES : ZONES.includes(z) ? ZONES : null
  return (list && list[list.indexOf(z) + 1]) || null
}
// 'Store' holds every store card until its showcase has been counted. Closing it says "the cards still recorded here were not
// found", which is only true once all four showcases are done: until then it stays out of every submit and cannot be marked done.
export const showcasesLeft = (done) => STORE_ZONES.filter(z => !done.has(z))
// The store is submitted (and its round finished) only with all four showcases done (Codex 12/15): a sale takes its copy off the
// first showcase's record, which may not be the showcase it left, and a card nobody recorded may sit in a showcase not counted
// yet. With the four together neither can lower a card. Returns the showcases still to do; nothing for another room.
export const storeWaitsFor = (roomZones, done) => (roomZones.some(z => STORE_ZONES.includes(z)) ? showcasesLeft(done) : [])
// The zones one submit holds: every done zone of the round with scans or records. 'Store' waits for the four showcases.
export const submitZones = ({ roomZones, done, withScans, withRecords }) => {
  const storeWaits = storeWaitsFor(roomZones, done).length > 0
  return new Set(roomZones.filter(z => done.has(z) && (withScans.has(z) || withRecords.has(z)) && !(z === STORE_ZONE && storeWaits)))
}
export const dayOf = (at) => new Date(at).toLocaleDateString('en-CA')

// Gary 11/05: stock is kept by zone. A submit replaces only the zones submitted; every other zone keeps what
// it had, so a card spread over several zones does not read low in between.
//   submit:  Set of zones in this submit
//   scans:   Map "zone|id" -> qty      this round's scans
//   ledger:  Map "zone|id" -> { qty, at }   what each zone held when it was last submitted
//   rows:    Map id -> [{ id, quantity, status }]   read just now: this room's rows of the games checked (STOCK_BRANDS)
//   names:   Map id -> name
//   recentlySold: Set of ids sold in this room since the round began or in the last RECENT_SALE_DAYS, whichever is longer
//   movedIds: Set of ids moved between rooms since the round began: their scans may be older than the move
//   finishing: the round ends: also list cards holding more than all zones add up to
//   movedAt: Map id -> time of its last move between rooms. A move takes its copies from the front zone, which may not be the zone they left. So a zone whose
//            record is older than the move and now scans lower may only be showing that copy: it lowers nothing by itself. The zones are still saved, and
//            when the round finishes a copy that no zone holds is listed and needs the box ticked.
//
// Stock does not follow the zones' sum: sales and moves between rooms don't touch the ledger, so the sum of zones not scanned
// lately runs high by what left since, and a sum would put those copies back on sale.
//   rise: never by itself, because a scan cannot prove an extra copy exists (scanned twice, sold and not shipped). When the copies
//         counted in the submitted zones alone exceed stock, the card is listed and needs a box ticked. One more in A2 may be a
//         copy moved from a zone not submitted yet (Unsorted into A2 is the everyday case), so it is not even listed until then.
//         A submit holds every done zone of the round, so a real extra shows once that card's zones are all in.
//   drop: first takes up what the zones hold above stock (already left on the books). Only the rest is a drop.
// A drop reads the two numbers as they are now, so one sale can excuse one missing copy only: after it is taken up the zones no
// longer run high. Which zone a sold copy came from is not known, so a real loss here can be excused by a sale from another
// zone; it shows when that other zone is scanned.
export function planZoneSubmit({ submit, scans, ledger, rows, names = new Map(), recentlySold = new Set(), movedIds = new Set(), movedAt = new Map(), finishing = false }) {
  const plan = { fixes: [], zeroed: [], raised: [], people: [], extras: [], same: 0, soldOk: 0, filled: 0, totalNow: 0, changes: new Map(), hold: new Set(), holdUnlessTicked: new Set() }
  const split = (k) => { const i = k.indexOf('|'); return [k.slice(0, i), k.slice(i + 1)] }
  const scanOf = new Map()       // id -> { zone: qty } of the submitted zones
  const oldOf = new Map()        // id -> { zone: { qty, at } } of the submitted zones
  const othersOf = new Map()     // id -> copies in zones not in this submit
  const batchOf = new Map()      // id -> [{ zone, qty, at }] of grading batches (never counted themselves) and of 'Store' while it is not in the submit
  for (const [k, q] of scans) {
    const [z, id] = split(k)
    if (!submit.has(z) || q <= 0) continue
    if (!scanOf.has(id)) scanOf.set(id, {})
    scanOf.get(id)[z] = q
  }
  for (const [k, v] of ledger) {
    const [z, id] = split(k)
    if (submit.has(z)) {
      if (!oldOf.has(id)) oldOf.set(id, {})
      oldOf.get(id)[z] = v
    } else {
      othersOf.set(id, (othersOf.get(id) || 0) + (Number(v.qty) || 0))
      // Will 12/15: the store's old 'Store' record is a pool too. A card counted in a showcase leaves it, so it is not held twice.
      if (isBatchZone(z) || z === STORE_ZONE) batchOf.set(id, [...(batchOf.get(id) || []), { zone: z, qty: Number(v.qty) || 0, at: v.at }])
    }
  }
  const sum = (o, f) => Object.values(o || {}).reduce((s, v) => s + f(v), 0)
  const afterRow = new Map()     // id -> stock after this submit, for the finishing check
  for (const id of new Set([...scanOf.keys(), ...oldOf.keys()])) {
    const scan = scanOf.get(id) || {}
    const old = oldOf.get(id) || {}
    const zoneChanges = []
    for (const z of new Set([...Object.keys(scan), ...Object.keys(old)])) {
      if ((scan[z] || 0) !== (Number(old[z]?.qty) || 0)) zoneChanges.push({ zone: z, qty: scan[z] || 0 })
    }
    if (zoneChanges.length) plan.changes.set(id, zoneChanges)
    const newZ = sum(scan, v => v)
    const oldZ = sum(old, v => Number(v.qty) || 0)
    const others = othersOf.get(id) || 0
    const d = newZ - oldZ
    const rs = rows.get(id) || []
    const now = rs.reduce((s, r) => s + (Number(r.quantity) || 0), 0)
    const name = names.get(id) || ''
    if (!rs.length) {
      if (newZ > 0) plan.extras.push({ id, scanned: newZ, name })
      continue
    }
    const line = { id, name, start: oldZ, now, scanned: newZ, others, to: now }
    let to = now
    if (newZ > now && d >= 0) to = newZ
    else if (d < 0) to = Math.max(0, now - Math.max(0, -d - Math.max(0, others + oldZ - now)))
    const moved = movedAt.get(id)
    if (to < now && moved && Object.entries(old).some(([z, v]) => (scan[z] || 0) < (Number(v.qty) || 0) && (!v.at || new Date(v.at) < new Date(moved)))) to = now
    // These scans may be older than the sale or the move, so they prove nothing. Unchanged zones have nothing new to say.
    const doubt = recentlySold.has(id) ? `sold in the last ${RECENT_SALE_DAYS} days or this round: the extra copy may be waiting to ship`
      : movedIds.has(id) ? 'moved between rooms during this round: scan it again' : null
    if (to > now && doubt && d === 0) to = now
    // A batch card put on the shelf without the Grading page: counted here and still recorded in its batch. The copies counted plus
    // the batch cannot be more than stock, so the rest leaves the batch. Other zones are left out: a copy may have come from one not
    // submitted yet. After a sale or a move the counted copy may be the one leaving, so nothing is taken then.
    if (newZ > 0 && !doubt) {
      const batches = batchOf.get(id) || []
      let over = newZ + batches.reduce((s, b) => s + b.qty, 0) - to
      for (const b of batches) {
        const take = Math.min(b.qty, over)
        if (take <= 0) continue
        over -= take
        plan.changes.set(id, [...(plan.changes.get(id) || []), { zone: b.zone, qty: b.qty - take, at: b.at }])
        othersOf.set(id, othersOf.get(id) - take)
      }
    }
    if (to === now) {
      if (d > 0) plan.filled++
      else if (d < 0) plan.soldOk++
      else plan.same++
      afterRow.set(id, now)
      continue
    }
    const l = { ...line, to }
    const hold = (reason) => { plan.people.push({ ...l, reason }); plan.hold.add(id); afterRow.set(id, now) }
    if (rs.length !== 1) hold(`${rs.length} stock rows for this id`)
    else if (rs[0].status !== 'in_inventory') hold(`status is ${rs[0].status}`)
    else if (to > now && doubt) hold(doubt)
    else if (finishing && to < now && movedIds.has(id)) hold('moved between rooms during this round: scan it again')
    else if (to > now) {
      plan.raised.push({ ...l, rowId: rs[0].id, rowQty: now })
      plan.holdUnlessTicked.add(id)
      afterRow.set(id, now)
    } else if (to === 0) {
      plan.zeroed.push({ ...l, rowId: rs[0].id, rowQty: now })
      plan.holdUnlessTicked.add(id)
      afterRow.set(id, now)
    } else {
      plan.fixes.push({ ...l, rowId: rs[0].id, rowQty: now })
      afterRow.set(id, to)
    }
  }
  plan.totalNow = [...rows.values()].flat().reduce((s, r) => s + (Number(r.quantity) || 0), 0)
  if (finishing) {
    // The whole room has been through: copies no zone holds are listed, and need the box ticked like a card going to 0.
    const totalOf = (id) => others(id) + sum(scanOf.get(id), v => v)
    const others = (id) => othersOf.get(id) || 0
    for (const [id, rs] of rows) {
      if (plan.hold.has(id) || plan.holdUnlessTicked.has(id)) continue
      const now = rs.reduce((s, r) => s + (Number(r.quantity) || 0), 0)
      const cur = afterRow.has(id) ? afterRow.get(id) : now
      const held = totalOf(id)
      if (cur <= held) continue
      const l = { id, name: names.get(id) || '', start: 0, now: cur, scanned: held, others: others(id), to: held }
      if (movedIds.has(id)) {
        const fix = plan.fixes.findIndex(f => f.id === id)
        if (fix >= 0) plan.fixes.splice(fix, 1)
        plan.people.push({ ...l, reason: 'moved between rooms during this round: scan it again' })
        plan.hold.add(id)
        continue
      }
      if (rs.length !== 1) { plan.people.push({ ...l, reason: `${rs.length} stock rows for this id` }); plan.hold.add(id); continue }
      if (rs[0].status !== 'in_inventory') { plan.people.push({ ...l, reason: `status is ${rs[0].status}` }); plan.hold.add(id); continue }
      const already = plan.fixes.findIndex(f => f.id === id)
      if (already >= 0) plan.fixes.splice(already, 1)
      // unheld: copies no zone record holds and the round did not find. Will 11/26: they go without the box (see StockCheck.jsx).
      plan.zeroed.push({ ...l, now, rowId: rs[0].id, rowQty: now, unheld: true })
    }
  }
  return plan
}

export function loweredShare(plan, includeZeroed) {
  const lines = includeZeroed ? [...plan.fixes, ...plan.zeroed] : plan.fixes
  const lowered = lines.reduce((s, l) => s + Math.max(0, l.now - l.to), 0)
  return plan.totalNow > 0 ? lowered / plan.totalNow : 0
}

export function resultCsv(lines) {
  const header = ['group', 'id', 'card', 'zones_before', 'app_before', 'zones_scanned', 'other_zones', 'changed_to', 'outcome', 'zones']
  const rows = lines.map(l => [l.group, l.id, l.name, l.start ?? '', l.now ?? '', l.scanned ?? '', l.others ?? '', l.to ?? '', l.outcome ?? '', l.zones ?? ''])
  const text = [header, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n')
  return '﻿' + text
}
