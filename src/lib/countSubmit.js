// Writes one stream count (or takes one back), and can be run again after any failure without writing anything twice.
//
// Until 2026-12-22 a submit was header -> items -> one deduction after another. When the network dropped halfway the page
// said "Failed to submit count"; the counter pressed Submit again, and the rows already deducted were deducted a second
// time under a second header. What stops that here:
//
//   1. A number only counts against the stock it was typed against. If a row has changed since the sheet was opened (a
//      move, a restock, another count, another count's late deductions), nothing is written and that row is counted again.
//   2. The deduction itself says "set the quantity to N, stamped S, if the row is still exactly as it was then". The whole
//      job, with S, is stored before the first write leaves. After a lost answer we read the row: N with stamp S -> it
//      landed; still as it was -> write it; anything else -> leave it alone and show it for a manager. The quantity alone
//      would not do: a restock can bring a row back to the old number. Nor would a stamp that is only the time: two phones
//      counting the same row could make the same one, and an Undo would then give back what was never deducted.
//   3. The ids of the count and of its item rows are made on the phone, so a repeated insert is refused as a duplicate.
//      This is not only about a second press: Chrome itself sends a POST again when a kept-open connection drops.
//   4. Only the job whose own item rows are under the count may touch the stock. The same sheet submitted from a second
//      tab finds rows with other ids and stops.
//
// No database and no React in here: `io` is handed in (see StreamCounts.jsx; the test hands in a fake one).
//
// p = { id, location_id, header, items, stage: 'header' | 'items' | 'deduct' | 'finish', touch: [product_id], rows, view }
// row = { product_id, delta, inv, before, at,      what the row was when the sheet was opened (inv = its id)
//         stamp, sent,                             our mark, and whether a write may have left already
//         state: 'todo' | 'done' | 'manual', now, why }
//
// why a row was left alone:
//   changed   somebody changed it. Ours may still have landed just before that, so: check.
//   missing   the row is gone from the room. Check as well.
//   refused   the database said no. Not deducted.
//   newer     a later count measured the row again, so a deduction needs nothing. Giving stock back does: a later count
//             that found more than the book did not raise the row, so it may still be short. Somebody has to look.

// Nothing is recorded. why: undefined = it never got through; 'storage' = this browser cannot keep the job, so it was not
// started; 'moved' = the stock changed since the sheet was opened; 'taken' = another tab has filed other numbers under this
// id; 'deleted' / 'newer' = somebody removed or overtook it.
export class CountNotSaved extends Error {
  constructor(message, why) { super(message); this.why = why }
}
export class CountUnfinished extends Error {}    // recorded or maybe recorded; run it again to finish
export class CountAlreadySaved extends Error {}  // this very count is already in the system

export const PARALLEL = 6
const wait = (ms) => new Promise(r => setTimeout(r, ms))
const textOf = (e) => String(e?.message || e)

// The database understood the request and said no (check constraint, bad value, no permission). Asking again changes nothing.
const refused = (e) => /^(22|23|42)/.test(String(e?.code || ''))

export async function pool(list, limit, fn) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) await fn(list[next++])
  }))
}

// was = { inv, before, at } as the sheet showed it. Without it (Undo) the row is read first.
export const newRow = (product_id, delta, was = { inv: null, before: null, at: null }) =>
  ({ product_id, delta, ...was, stamp: null, sent: false, state: 'todo' })

const leave = (row, why, now = null) => { row.state = 'manual'; row.why = why; row.now = now }
// Our mark: later than the stamp it replaces, whatever this device's clock says, by up to two random seconds down to the
// microsecond (which is what the database keeps). Two million possibilities, so no other phone makes the same one.
const dice = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n
const stampAfter = (at) =>
  new Date(Math.max(Date.now(), Date.parse(at) || 0) + 1 + dice(1999)).toISOString().replace('Z', `${String(dice(1000)).padStart(3, '0')}Z`)
// The same moment to the microsecond, however it is written: the database drops trailing zeros, Date.parse the last three.
const micros = (t) => (/\.(\d+)/.exec(t)?.[1] || '').padEnd(6, '0').slice(0, 6)
export const sameMoment = (a, b) => Date.parse(a) === Date.parse(b) && micros(a) === micros(b)
const ours = (row, cur) => row.sent && cur.quantity === row.before + row.delta && sameMoment(cur.at, row.stamp)
const same = (row, cur) => cur.quantity === row.before && cur.at === row.at

// settled: product_ids a later count has measured again.
export async function applyDeltas(rows, io, { limit = PARALLEL, settled = new Set() } = {}) {
  const open = rows.filter(r => r.state === 'todo')
  if (!open.length) return
  const ask = open.filter(r => r.sent || r.before === null)
  const read = ask.length ? await io.readQuantities(ask.map(r => r.product_id)) : new Map()
  const writes = []
  for (const row of open) {
    if (ask.includes(row)) {
      const cur = read.get(row.product_id)
      if (cur && ours(row, cur)) { row.state = 'done'; continue }
      if (settled.has(row.product_id)) { leave(row, 'newer'); continue }
      if (!cur) { leave(row, 'missing'); continue }
      if (row.sent && !same(row, cur)) { leave(row, 'changed', cur.quantity); continue }
      Object.assign(row, { inv: cur.id, before: cur.quantity, at: cur.at })
    } else if (settled.has(row.product_id)) { leave(row, 'newer'); continue }
    row.stamp = row.stamp || stampAfter(row.at)
    row.sent = true
    writes.push(row)
  }
  // On record before the first write leaves; everything needed to settle any of these rows later is in this one save.
  if (io.save() === false) {
    writes.forEach(row => { row.sent = false })
    throw new Error('this browser could not store the count')
  }
  await pool(writes, limit, async (row) => {
    try {
      if (await io.writeIfUnchanged(row, row.before + row.delta)) row.state = 'done'
      else {
        // Not matched: somebody changed the row, or our own write landed and the browser sent it a second time.
        const cur = (await io.readQuantities([row.product_id])).get(row.product_id)
        if (cur && ours(row, cur)) row.state = 'done'
        else leave(row, cur ? 'changed' : 'missing', cur ? cur.quantity : null)
      }
    } catch (e) {
      if (refused(e)) leave(row, 'refused')
      else row.error = textOf(e)            // unknown: stays 'todo', settled by the next read
    }
    io.save()
  })
}

const left = (p) => p.rows.filter(r => r.state === 'todo').length
export const needsCheck = (row) => row.state === 'manual' && (row.why !== 'newer' || row.delta > 0)

// A question whose answer we need before going on. No answer: stop, everything so far is on record.
const need = async (promise) => {
  try { return await promise } catch (e) { throw new CountUnfinished(textOf(e)) }
}

async function settleRows(p, io, { passes, pause, settled }) {
  for (let pass = 0; pass < passes && left(p); pass++) {
    if (pass) await wait(pause)
    try { await applyDeltas(p.rows, io, { settled }) } catch (e) { p.error = textOf(e) }
  }
  if (left(p)) throw new CountUnfinished(`${left(p)} stock updates are not finished`)
  if (p.rows.some(needsCheck)) {
    await need(io.noteLeft(p))
    // What did not fit in the notes has to be said, also after a refresh. An Undo removes the count next, and then there is
    // no second chance: it waits until this is stored.
    if (io.save() === false && p.kind === 'undo') throw new CountUnfinished('this browser could not store the undo')
  }
}

// changed(stock) gets a fresh reading of the room (Map product_id -> { id, quantity, at }) and says whether anything the
// numbers rest on is different from what the sheet was opened with.
export async function runCount(p, io, { resume = false, passes = 2, pause = 800, changed = () => false } = {}) {
  // Whose item rows are under this count? null = nobody's yet.
  const owner = async () => {
    const there = await need(io.items(p.id))
    return !there.length ? null : there.some(i => i.id === p.items[0].id) ? 'us' : 'another'
  }
  const already = () => { io.drop({ saved: true }); return new CountAlreadySaved(p.id) }
  const sameAs = (there) => there.length === p.items.length &&
    p.items.every(i => there.some(x => x.product_id === i.product_id && x.actual_qty === i.actual_qty))
  const removed = () => { io.drop({ newId: true }); return new CountNotSaved('that count was removed', 'deleted') }
  let head = null

  if (p.stage === 'header') {
    let problem = null
    if (resume) {
      head = await need(io.getHeader(p.id))
      if (!head) { io.drop(); throw new CountNotSaved('nothing was recorded') }
    } else {
      // Stored before anything else happens, so a second tab sees that this room is being written.
      if (io.save() === false) throw new CountNotSaved('this browser could not store the count', 'storage')
      let stock
      let there = []
      try {
        ;[head, stock] = await Promise.all([io.getHeader(p.id), io.readQuantities(p.items.map(i => i.product_id))])
        if (head && !head.deleted) there = await io.items(p.id)
      } catch (e) { io.drop(); throw new CountNotSaved(textOf(e)) }
      if (head?.deleted) throw removed()
      if (there.length) {
        if (sameAs(there)) throw already()
        // A tab left open since before that count was filed, with a new count in it. Not lost: it gets its own id.
        io.drop({ newId: true })
        throw new CountNotSaved('other numbers are saved under this id', 'taken')
      }
      if (changed(stock)) { io.drop(); throw new CountNotSaved('the stock changed meanwhile', 'moved') }
      if (!head) {
        await io.touch(p.touch)             // before the header exists: a later stamp would void this count's own surplus
        try { await io.insertHeader({ id: p.id, ...p.header }) } catch (e) {
          problem = e
          head = await need(io.getHeader(p.id))
          if (!head) { io.drop(); throw new CountNotSaved(textOf(problem)) }
        }
      }
    }
    if (head) {                             // there already, from an earlier try, perhaps with other numbers
      if (head.deleted) throw removed()
      if (await owner() === 'another') throw already()
      await need(io.patchHeader(p.id, p.header))
    }
    p.stage = 'items'
    io.save()
  }

  if (p.stage === 'items') {
    let who = null
    if (resume) {
      head = head || await need(io.getHeader(p.id))
      if (!head || head.deleted) throw removed()
      who = await owner()
      if (who === 'another') throw already()
      // Another count was filed meanwhile. Adding this one behind it would report the same sales twice. The draft is still
      // there: opening the room again shows these numbers, with the rows that changed marked to be counted again.
      if (!who && (await need(io.measuredSince(p.location_id, head.created_at, p.id))).size) {
        await need(io.removeHeader(p.id))
        io.drop({ newId: true })
        throw new CountNotSaved('a newer count was filed for this room', 'newer')
      }
    }
    if (!who) {
      try { await io.insertItems(p.items.map(i => ({ ...i, stream_count_id: p.id }))) } catch (e) {
        who = await owner()
        if (who === 'another') throw already()
        if (!who) {
          // A header with no items still counts in every report, so take it back (2026-06-30: six of those).
          await need(io.removeHeader(p.id))
          io.drop({ newId: true })
          throw new CountNotSaved(textOf(e))
        }
      }
    }
    p.stage = 'deduct'
    io.save()
    io.recorded()                           // the numbers are in the system: the draft has done its job
  }

  if (p.stage === 'deduct') {
    let settled
    if (resume) {
      head = head || await need(io.getHeader(p.id))
      if (!head || head.deleted) throw removed()
      settled = await need(io.measuredSince(p.location_id, head.created_at, p.id))
    }
    await settleRows(p, io, { passes, pause, settled })
    p.stage = 'finish'
    io.save()
  }
  return p
}

// Undo: give back exactly the rows that were deducted, then remove the count. The same record and the same protection, so
// a page closed in the middle can finish it. `unsure` = rows of the count that nobody can say were deducted or not: they
// are not given back, and the person is told.
export const undoJob = (p) => ({
  kind: 'undo', id: p.id, location_id: p.location_id, stage: 'deduct', view: p.view, header: p.header,
  rows: p.rows.filter(r => r.state === 'done').map(r => newRow(r.product_id, -r.delta)),
  unsure: p.rows.filter(r => needsCheck(r) && r.why !== 'refused').map(r => r.product_id)
})

export async function runUndo(p, io, { passes = 2, pause = 800 } = {}) {
  if (io.save() === false) throw new CountNotSaved('this browser could not store the undo', 'storage')
  const head = await need(io.getHeader(p.id))
  // We remove the count only after every row is back. Removed with rows still open = somebody else did it, stock included.
  if (!head || (head.deleted && left(p))) { io.drop(); throw new CountNotSaved('that count was removed', 'deleted') }
  if (head.deleted) return p
  const settled = await need(io.measuredSince(p.location_id, head.created_at, p.id))
  await settleRows(p, io, { passes, pause, settled })
  await need(io.removeHeader(p.id))
  return p
}
