// The count sheet's rules without a screen: the submit that can be repeated, the "count again" rule, the notes lines.
//   node scratchpad/count_sheet_logic_test.mjs
import { runCount, runUndo, undoJob, newRow, needsCheck, sameMoment, CountNotSaved, CountUnfinished, CountAlreadySaved } from '../src/lib/countSubmit.js'
import {
  rowsToRecheck, composeNotes, offListLine, catalogName, isFilled, countValue, matches, searchText,
  leftLine, withLeftLines, LEFT_RESERVE, scanGuard, stillStands,
  loadDraft, saveDraft, storedCountId, draftTab, claimDraft, clearDraft, renewDraftId, savePending, loadPending, emptyDraft, newCountId, DRAFT_MAX_AGE_MS
} from '../src/lib/countDraft.js'
import { countUnitWord } from '../src/lib/caseUnit.js'

let pass = 0
const fails = []
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fails.push(name); console.log('  FAIL ' + name + '  ' + detail) }
}
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`)

/* ---------- a tiny database that can lose answers ---------- */
let tick = 0
const T = () => new Date(Date.UTC(2026, 0, 1) + 1000 * ++tick).toISOString()
const world = (stock) => {
  const db = { inv: new Map(Object.entries(stock).map(([k, quantity]) => [k, { quantity, at: T() }])), heads: new Map(), items: [], writes: [], notes: null }
  const plan = {}                         // plan[op] = [fn | null, ...] consumed one call at a time
  const run = async (op, real) => {
    const step = plan[op]?.length ? plan[op].shift() : null
    if (step === 'fail') throw new Error('Failed to fetch')
    if (step?.code) throw step
    const out = await real()
    if (step === 'twice') return real()                          // it landed, and the browser sent it again by itself
    if (step === 'lost') throw new Error('Failed to fetch')      // it landed, the answer did not come back
    return out
  }
  const alive = () => [...db.heads.values()].filter(h => !h.deleted).sort((x, y) => (x.created_at < y.created_at ? 1 : -1))
  // Somebody else: a count from another phone (with or without its items), or stock that is moved.
  const other = (id, products) => {
    db.heads.set(id, { id, deleted: false, created_at: T() })
    products.forEach(k => db.items.push({ id: `${id}-${k}`, stream_count_id: id, product_id: k }))
  }
  const move = (k, by) => { const x = db.inv.get(k); db.inv.set(k, { quantity: x.quantity + by, at: T() }) }
  const look = () => Object.fromEntries([...db.inv].map(([k, x]) => [k, { ...x }]))
  // Runs `then` right after io[op] has done its work: the moment between two of our own requests.
  const after = (io, op, then) => { const real = io[op]; io[op] = async (...a) => { const out = await real(...a); io[op] = real; then(); return out } }
  // One browser tab. Two tabs of one browser share `log.disk`.
  const log = { saves: 0, dropped: null, recorded: 0, touched: [], disk: null, full: false }
  const tab = () => {
    let p
    const io = {
      save: () => { if (log.full) return false; log.saves++; log.disk = JSON.stringify(p); return true },
      drop: (o = {}) => { log.dropped = o; log.disk = null },
      recorded: () => { log.recorded++ },
      touch: async (ids) => { log.touched.push(...ids) },
      insertHeader: (h) => run('insertHeader', () => {
        if (db.heads.has(h.id)) throw Object.assign(new Error('duplicate key'), { code: '23505' })
        db.heads.set(h.id, { ...h, deleted: false, created_at: T() })
      }),
      patchHeader: (id, h) => run('patchHeader', () => { Object.assign(db.heads.get(id), h) }),
      getHeader: (id) => run('getHeader', () => db.heads.get(id) || null),
      items: (id) => run('items', () => db.items.filter(i => i.stream_count_id === id)),
      insertItems: (list) => run('insertItems', () => {
        if (list.some(i => db.items.some(x => x.id === i.id))) throw Object.assign(new Error('duplicate key'), { code: '23505' })
        db.items.push(...list)
      }),
      removeHeader: (id) => run('removeHeader', () => { db.heads.get(id).deleted = true }),
      measuredSince: (_, since, id) => run('measuredSince', () => {
        const later = alive().filter(h => h.created_at > since && h.id !== id).map(h => h.id)
        return new Set(db.items.filter(i => later.includes(i.stream_count_id)).map(i => i.product_id))
      }),
      noteLeft: (q) => run('noteLeft', () => { db.notes = q.rows.filter(needsCheck).map(x => `${x.why} ${x.product_id}`) }),
      readQuantities: (ids) => run('readQuantities', () =>
        new Map(ids.filter(i => db.inv.has(i)).map(i => [i, { id: 'row-' + i, ...db.inv.get(i) }]))),
      writeIfUnchanged: (row, after) => run('write', () => {
        const k = row.inv.slice(4); const x = db.inv.get(k)
        if (!x || x.quantity !== row.before || x.at !== row.at) return false
        db.inv.set(k, { quantity: after, at: row.stamp }); db.writes.push([k, row.before, after]); return true
      }),
    }
    // sheet = the stock as it was when the sheet was opened (w.look()); a delta of 0 or more is counted but not deducted.
    const start = (deltas, id = 'c1', sheet = look()) => {
      const mine = `${id}-${++tick}`
      const all = Object.entries(deltas)
      p = {
        id, location_id: 'L', header: { total_sold: 1 }, stage: 'header', touch: [], view: {},
        items: all.map(([k, delta]) => ({ id: `${mine}-${k}`, product_id: k, actual_qty: sheet[k].quantity + delta })),
        rows: all.filter(([, delta]) => delta < 0).map(([k, delta]) => newRow(k, delta, { inv: 'row-' + k, before: sheet[k].quantity, at: sheet[k].at })),
      }
      const changed = (now) => all.some(([k, delta]) =>
        !stillStands(sheet[k].quantity + delta, [sheet[k].quantity, '', sheet[k].at], now.get(k)?.quantity ?? 0, now.get(k)?.at ?? null))
      Object.defineProperty(p, 'changed', { value: changed })        // like in the page: not part of the stored job
      return p
    }
    const reload = () => { p = JSON.parse(log.disk); return p }     // what a page refresh would find
    const undo = () => { p = undoJob(p); return p }
    return { io, start, reload, undo }
  }
  return { db, plan, log, other, move, look, after, tab, ...tab() }
}
const named = (e) => e.constructor.name + (e.why ? ':' + e.why : '')
const go = async (p, io, o = {}) => { try { await runCount(p, io, { pause: 0, changed: p.changed, ...o }); return 'ok' } catch (e) { return named(e) } }
const S = () => ({ a: 10, b: 20, c: 30, d: 40 })
const D = { a: -1, b: -2, c: -3, d: -4 }
const AFTER = { a: 9, b: 18, c: 27, d: 36 }
const back = async (p, io) => { try { await runUndo(p, io, { pause: 0 }); return 'ok' } catch (e) { return named(e) } }
const stock = (w) => Object.fromEntries([...w.db.inv].map(([k, x]) => [k, x.quantity]))
const no = (n) => Array(n).fill('fail')
const why = (p) => p.rows.map(r => r.why || r.state)

console.log('submit')
{
  const w = world(S()); const r = await go(w.start(D), w.io)
  eq('plain submit', [r, stock(w), w.db.heads.size, w.db.items.length, w.db.writes.length, w.log.recorded], ['ok', AFTER, 1, 4, 4, 1])
}
{
  const w = world(S()); w.plan.write = [null, 'fail', 'fail', null, 'fail', 'fail']
  const r = await go(w.start(D), w.io)
  eq('two rows fail twice: unfinished, two applied', [r, w.db.writes.length], ['CountUnfinished', 2])
  const again = await go(w.reload(), w.io, { resume: true })
  eq('finish after a refresh: every row exactly once', [again, stock(w), w.db.writes.length, w.db.heads.size, w.db.items.length], ['ok', AFTER, 4, 1, 4])
}
{
  const w = world(S()); w.plan.write = ['lost', null, 'lost', null]
  const r = await go(w.start(D), w.io)
  eq('answer lost on writes that landed: not written again', [r, stock(w), w.db.writes.length], ['ok', AFTER, 4])
}
{
  const w = world(S()); w.plan.write = ['lost', 'lost', 'lost', 'lost']; w.plan.readQuantities = [null, 'fail']
  const r = await go(w.start(D), w.io)
  const again = await go(w.reload(), w.io, { resume: true })
  eq('answers lost, page refreshed, finished', [r, again, stock(w), w.db.writes.length], ['CountUnfinished', 'ok', AFTER, 4])
}
{
  const w = world(S()); w.plan.write = ['fail', 'fail']; const p = w.start({ a: -1 })
  const r = await go(p, w.io); w.move('a', -3)              // somebody moved 3 out meanwhile
  const q = w.reload(); const again = await go(q, w.io, { resume: true })
  eq('row changed by somebody else: left alone, for a manager', [r, again, stock(w).a, q.rows[0].why, q.rows[0].now, w.db.notes], ['CountUnfinished', 'ok', 7, 'changed', 7, ['changed a']])
}
{
  const w = world(S()); const p = w.start({ a: -1 }); w.after(w.io, 'insertItems', () => w.move('a', -4))
  const r = await go(p, w.io)
  eq('row changed between our check and our write', [r, stock(w).a, p.rows[0].why, w.db.notes], ['ok', 6, 'changed', ['changed a']])
}
{
  const w = world({ a: 10 }); const p = w.start({ a: -1 }); w.after(w.io, 'insertItems', () => w.db.inv.delete('a')); const r = await go(p, w.io)
  eq('stock row gone meanwhile: nothing is created', [r, w.db.inv.size, p.rows[0].why], ['ok', 0, 'missing'])
}
{
  const w = world(S()); w.plan.write = [Object.assign(new Error('check'), { code: '23514' })]
  const p = w.start({ a: -1 }); const r = await go(p, w.io)
  eq('the database refuses a row: does not loop for ever', [r, p.rows[0].why], ['ok', 'refused'])
}

console.log('header and items')
{
  const w = world(S()); w.plan.insertHeader = ['lost']
  const r = await go(w.start(D), w.io)
  eq('answer lost on the header: one count, no error', [r, w.db.heads.size, w.db.items.length, stock(w)], ['ok', 1, 4, AFTER])
}
{
  const w = world(S()); w.plan.insertHeader = ['fail']
  const r = await go(w.start(D), w.io)
  eq('header never landed: nothing saved, same id next time', [r, w.db.heads.size, w.log.dropped, stock(w)], ['CountNotSaved', 0, {}, S()])
  const r2 = await go(w.start(D), w.io)
  eq('submit again works', [r2, w.db.heads.size, stock(w)], ['ok', 1, AFTER])
}
{
  const w = world(S()); w.plan.insertHeader = ['lost']; w.plan.getHeader = [null, 'fail']
  const r = await go(w.start(D), w.io)
  const again = await go(w.reload(), w.io, { resume: true })
  eq('offline right after the header: finished later, once', [r, again, w.db.heads.size, w.db.items.length, stock(w)], ['CountUnfinished', 'ok', 1, 4, AFTER])
}
{
  const w = world(S()); w.plan.insertItems = ['fail']
  const r = await go(w.start(D), w.io)
  eq('items failed: header taken back, new id', [r, w.db.heads.get('c1').deleted, w.log.dropped, stock(w)], ['CountNotSaved', true, { newId: true }, S()])
}
{
  const w = world(S()); w.plan.insertItems = ['lost']
  const r = await go(w.start(D), w.io)
  eq('answer lost on the items: items once', [r, w.db.items.length, stock(w)], ['ok', 4, AFTER])
}
{
  const w = world(S()); w.plan.insertHeader = ['twice']; w.plan.insertItems = ['twice']; w.plan.write = ['twice', 'twice', 'twice', 'twice']
  const r = await go(w.start(D), w.io)
  eq('every write sent twice by the browser: everything once', [r, w.db.heads.size, w.db.items.length, stock(w)], ['ok', 1, 4, AFTER])
}
{
  const w = world(S()); w.plan.insertItems = ['fail']; w.plan.items = ['fail']
  const r = await go(w.start(D), w.io); w.other('x1', ['a', 'b'])
  const again = await go(w.reload(), w.io, { resume: true })
  eq('items missing and somebody counted since: taken back, not added', [r, again, w.db.heads.get('c1').deleted, w.db.items.length, stock(w), w.log.dropped, w.log.recorded], ['CountUnfinished', 'CountNotSaved:newer', true, 2, S(), { newId: true }, 0])     // draft untouched, so the numbers are still there
}
{
  const w = world(S()); const opened = w.look(); await go(w.start(D), w.io)
  const two = w.tab(); const p = two.start(D, 'c1', opened); p.touch.push('z'); w.log.touched.length = 0
  const r = await go(p, two.io)                               // the same draft submitted from a second tab
  eq('same count id twice: refused, nothing deducted or stamped again', [r, w.db.heads.size, w.db.items.length, stock(w), w.log.touched, w.log.dropped], ['CountAlreadySaved', 1, 4, AFTER, [], { saved: true }])
  const three = w.tab(); const r3 = await go(three.start({ a: -5, b: 0, c: 0, d: 0 }, 'c1', opened), three.io)
  eq('same id, other numbers: not thrown away, gets its own id', [r3, w.db.items.length, stock(w), w.log.dropped], ['CountNotSaved:taken', 4, AFTER, { newId: true }])
  eq('... and is then measured against the stock as it is', await go(three.start({ a: -5, b: 0, c: 0, d: 0 }, 'c9', opened), three.io), 'CountNotSaved:moved')
}
{
  // The second tab loses its connection in the middle of finding that out, then "Finish now".
  for (const op of ['getHeader', 'readQuantities', 'items']) {
    const w = world(S()); await go(w.start(D), w.io)
    const two = w.tab(); w.plan[op] = ['fail', 'fail']
    const r = await go(two.start(D), two.io)
    const again = w.log.disk ? await go(two.reload(), two.io, { resume: true }) : 'nothing to finish'
    ok(`second tab interrupted at ${op}: "not saved", still deducted once`, r === 'CountNotSaved' && again === 'nothing to finish' && JSON.stringify(stock(w)) === JSON.stringify(AFTER) && w.db.items.length === 4, JSON.stringify([r, again, stock(w)]))
  }
}
{
  const w = world(S()); w.plan.insertHeader = ['lost']; w.plan.getHeader = [null, 'fail']
  const one = w.start(D); const r = await go(one, w.io)            // header is in, this tab does not know
  const kept = w.log.disk; const two = w.tab(); await go(two.start(D), two.io)     // another tab saves the same count completely
  w.log.disk = kept; const again = await go(w.reload(), w.io, { resume: true })
  eq('the other tab finished the same count first: this one stops', [r, again, stock(w), w.db.items.length], ['CountUnfinished', 'CountAlreadySaved', AFTER, 4])
}
{
  // Both tabs at the very same moment (a browser without Web Locks, and the check for an open job passed in both).
  const w = world(S()); const two = w.tab(); const sheet = w.look()
  const r = await Promise.all([go(w.start(D, 'c1', sheet), w.io), go(two.start(D, 'c1', sheet), two.io)])
  eq('two tabs at once: one header, stock deducted once', [stock(w), w.db.heads.size, w.db.writes.length], [AFTER, 1, 4]); void r
}
{
  // Two sheets opened empty, both filled in, both submitted.
  const w = world(S()); const two = w.tab(); const sheet = w.look(); await go(w.start(D, 'c1', sheet), w.io)
  const r = await go(two.start(D, 'c2', sheet), two.io)
  eq('a sheet opened before another count was filed: nothing is written', [r, stock(w), w.db.heads.size, w.log.dropped], ['CountNotSaved:moved', AFTER, 1, {}])
  const again = await go(two.start({ a: -1 }, 'c2'), two.io)
  eq('opened again: it works', [again, stock(w).a], ['ok', 8])
}
{
  // The other count was filed before this sheet was opened, but its deductions finish only now.
  const w = world(S()); w.plan.write = no(8); await go(w.start(D), w.io)
  const two = w.tab(); const sheet = w.look(); const late = await go(w.reload(), w.io, { resume: true })
  eq('an older count finishes while this sheet is open', [late, await go(two.start(D, 'c2', sheet), two.io), stock(w)], ['ok', 'CountNotSaved:moved', AFTER])
}
{
  // Sold down and restocked to the same number while the sheet was open.
  const w = world(S()); const sheet = w.look(); w.move('a', -2); w.move('a', +2)
  eq('restocked to the same number: not deducted from', [await go(w.start({ a: -1 }, 'c1', sheet), w.io), stock(w).a], ['CountNotSaved:moved', 10])
  eq('... but a row that is not deducted may stay', [await go(w.start({ a: 0, b: -1 }, 'c1', sheet), w.io), stock(w).a, stock(w).b], ['ok', 10, 19])
}
{
  const w = world(S()); w.db.heads.set('c1', { id: 'c1', deleted: true, created_at: T() }); const p = w.start(D); p.touch.push('z')
  eq('the id belongs to a removed count: refused before anything is stamped, new id', [await go(p, w.io), w.log.dropped, w.log.touched, stock(w)], ['CountNotSaved:deleted', { newId: true }, [], S()])
}
{
  // The browser sent the update a second time by itself, and somebody changed the row in between.
  const w = world(S()); const p = w.start({ a: -1 }); const real = w.io.writeIfUnchanged
  w.io.writeIfUnchanged = async (...a) => { await real(...a); w.move('a', -3); return real(...a) }
  eq('landed, changed, sent again: "check", and never written twice', [await go(p, w.io), stock(w).a, why(p)], ['ok', 6, ['changed']])
}
{
  const w = world(S()); w.plan.write = no(8)
  const r = await go(w.start(D), w.io); w.other('x1', ['a', 'b', 'c', 'd'])
  const q = w.reload(); const again = await go(q, w.io, { resume: true })
  eq('newer count before finishing: rows left alone', [r, again, stock(w), why(q), w.db.notes], ['CountUnfinished', 'ok', S(), ['newer', 'newer', 'newer', 'newer'], null])
}
{
  // The newer count is only a header, or did not measure every row.
  const w = world(S()); w.plan.write = no(8)
  const r = await go(w.start(D), w.io); w.other('x1', []); w.other('x2', ['a'])
  const q = w.reload(); const again = await go(q, w.io, { resume: true })
  eq('newer count that did not measure a row does not cancel it', [r, again, stock(w), why(q)], ['CountUnfinished', 'ok', { ...AFTER, a: 10 }, ['newer', 'done', 'done', 'done']])
}
{
  // The write landed, the answer did not, and a restock brings the row back to the old number.
  const w = world(S()); w.plan.write = ['lost']; w.plan.readQuantities = [null, 'fail']
  const r = await go(w.start({ a: -2 }), w.io); w.move('a', +2)
  const q = w.reload(); const again = await go(q, w.io, { resume: true })
  eq('restocked to the old number: not deducted again', [r, again, stock(w).a, why(q)], ['CountUnfinished', 'ok', 10, ['changed']])
}
{
  // Landed, answer lost, then 5 moved in. We cannot know; say so instead of "not deducted".
  const w = world(S()); w.plan.write = ['lost']; w.plan.readQuantities = [null, 'fail']
  await go(w.start({ a: -2 }), w.io); w.move('a', +5)
  const q = w.reload(); await go(q, w.io, { resume: true })
  eq('landed and then changed: "check", not "not deducted"', [stock(w).a, why(q), w.db.notes], [13, ['changed'], ['changed a']])
}
{
  // The browser cannot store the job.
  const w = world(S()); w.log.full = true; const r = await go(w.start(D), w.io)
  eq('storage full: nothing is started', [r, w.db.heads.size, stock(w)], ['CountNotSaved:storage', 0, S()])
  const v = world(S()); const p = v.start(D); const real = v.io.insertItems
  v.io.insertItems = async (l) => { await real(l); v.log.full = true }
  const r2 = await go(p, v.io); const before = stock(v); v.log.full = false
  const again = await go(v.reload(), v.io, { resume: true })
  eq('storage full halfway: no stock is written until it can be stored', [r2, before, again, stock(v)], ['CountUnfinished', S(), 'ok', AFTER])
}
{
  // The same, but full from the moment the header is in: the record on disk is one step behind the database.
  const w = world(S()); const p = w.start(D); const real = w.io.insertHeader
  w.io.insertHeader = async (h) => { await real(h); w.log.full = true }
  const r = await go(p, w.io); const before = stock(w); w.log.full = false
  const again = await go(w.reload(), w.io, { resume: true })
  eq('storage full after the header: finished later, once', [r, before, again, stock(w), w.db.items.length], ['CountUnfinished', S(), 'ok', AFTER, 4])
}
{
  // The note about a row left alone does not get through.
  const w = world(S()); w.plan.noteLeft = ['fail']; const p = w.start({ a: -1, b: -2 })
  w.after(w.io, 'insertItems', () => w.move('a', -4))
  const r = await go(p, w.io); const again = await go(w.reload(), w.io, { resume: true })
  eq('the note is tried again before the count is called finished', [r, again, w.db.notes, stock(w).b], ['CountUnfinished', 'ok', ['changed a'], 18])
}
{
  const w = world(S()); w.plan.write = no(8)
  await go(w.start(D), w.io); w.db.heads.get('c1').deleted = true
  const again = await go(w.reload(), w.io, { resume: true })
  eq('count deleted before finishing: stops', [again, stock(w)], ['CountNotSaved:deleted', S()])
}

console.log('two phones, one row, the same mark')
{
  const real = crypto.getRandomValues
  // Both clocks behind the row's stamp and the dice loaded: the two phones make the very same mark.
  crypto.getRandomValues = (a) => a.fill(0)
  const w = world({ a: 10 }); w.db.inv.get('a').at = '2099-01-01T00:00:00.123456+00:00'
  const one = w.start({ a: -2 }, 'c1'); const phone2 = world({}); const io2 = { ...w.io, save: phone2.io.save, drop: phone2.io.drop, recorded: () => {} }
  const w2 = w.tab(); const two = w2.start({ a: -3 }, 'c2'); io2.save = () => true
  w.after(io2, 'insertItems', () => {}); const realWrite = io2.writeIfUnchanged
  io2.writeIfUnchanged = async (row, q) => { await go(one, w.io); return realWrite(row, q) }     // the first phone gets there first
  const r = await go(two, io2)
  eq('the loser does not take the winner for itself', [r, stock(w).a, why(one), why(two), one.rows[0].stamp === two.rows[0].stamp], ['ok', 8, ['done'], ['changed'], true])
  const u = undoJob(two); await runUndo(u, io2, { pause: 0 })
  eq('and its Undo gives nothing back', [stock(w).a, u.unsure], [8, ['a']])
  crypto.getRandomValues = real
  const marks = new Set(); let later = true
  for (let i = 0; i < 300; i++) {
    const v = world({ a: 10 }); v.db.inv.get('a').at = '2099-01-01T00:00:00.123456+00:00'; const p = v.start({ a: -1 }); await go(p, v.io)
    marks.add(p.rows[0].stamp); later = later && p.rows[0].stamp > '2099-01-01T00:00:00.123456' && /\.\d{6}Z$/.test(p.rows[0].stamp)
  }
  ok('without loaded dice the marks differ, are later, and are exact to the microsecond', marks.size >= 298 && later, String(marks.size))
  eq('the same moment, as we write it and as the database gives it back', [
    sameMoment('2026-12-22T17:00:00.123450Z', '2026-12-22T17:00:00.12345+00:00'), sameMoment('2026-12-22T17:00:00.000000Z', '2026-12-22T17:00:00+00:00'),
    sameMoment('2026-12-22T17:00:00.123456Z', '2026-12-22T17:00:00.123457+00:00'), sameMoment('2026-12-22T17:00:00.123456Z', null)], [true, true, false, false])
}

console.log('undo')
{
  // What did not fit in the notes is still known when the answer to the last step is lost and the page is refreshed.
  const w = world(S()); await go(w.start(D), w.io); const p = w.undo(); w.move('b', 5); w.db.inv.get('b').quantity = 0
  w.plan.write = ['twice']; w.after(w.io, 'readQuantities', () => w.move('b', 1))
  const note = w.io.noteLeft; w.io.noteLeft = async (q) => { await note(q); q.view.leftCut = 2 }
  w.plan.removeHeader = ['lost']; const r = await back(p, w.io); const q = w.reload(); const again = await back(q, w.io)
  {
    const v = world(S()); await go(v.start(D), v.io); const u = v.undo(); v.after(v.io, 'readQuantities', () => v.move('b', 1))
    const n = v.io.noteLeft; v.io.noteLeft = async (q) => { await n(q); q.view.leftCut = 2; v.log.full = true }
    const first = await back(u, v.io); const alive = !v.db.heads.get('c1').deleted; v.log.full = false; v.io.noteLeft = async (q) => { await n(q); q.view.leftCut = 2 }
    const x = v.reload(); eq('undo: the storage is full at that moment: the count stays until it is stored', [first, alive, await back(x, v.io), x.view.leftCut, stock(v)], ['CountUnfinished', true, 'ok', 2, { ...S(), b: 19 }])
  }
  eq('undo: what was cut from the notes survives a refresh', [r, again, q.view.leftCut, why(q).filter(x => x === 'changed').length], ['CountUnfinished', 'ok', 2, 1])
}
{
  const w = world(S()); await go(w.start(D), w.io); const r = await back(w.undo(), w.io)
  eq('gives back exactly what was taken, count removed', [r, stock(w), w.db.heads.get('c1').deleted], ['ok', S(), true])
}
{
  // The page is closed in the middle of an undo.
  const w = world(S()); await go(w.start(D), w.io); const p = w.undo(); w.plan.write = [null, 'lost', 'fail', 'fail', 'fail', 'fail']; w.plan.readQuantities = [null, 'fail']
  const r = await back(p, w.io); const half = stock(w); const again = await back(w.reload(), w.io)
  eq('stopped halfway', half, { ...S(), c: 27, d: 36 })
  eq('finished later: every row back once', [r, again, stock(w), w.db.heads.get('c1').deleted], ['CountUnfinished', 'ok', S(), true])
}
{
  const w = world(S()); await go(w.start(D), w.io); const p = w.undo(); w.plan.removeHeader = ['lost']
  const r = await back(p, w.io); const again = await back(w.reload(), w.io)
  eq('answer lost on the removal: nothing is given back twice', [r, again, stock(w)], ['CountUnfinished', 'ok', S()])
}
{
  const w = world(S()); await go(w.start(D), w.io); const p = w.undo(); w.db.heads.get('c1').deleted = true
  eq('somebody else removed the count: stock untouched', [await back(p, w.io), stock(w)], ['CountNotSaved:deleted', AFTER])
}
{
  const w = world(S()); await go(w.start(D), w.io); const p = w.undo(); w.log.full = true
  eq('storage full: the undo is not started', [await back(p, w.io), stock(w)], ['CountNotSaved:storage', AFTER])
}
{
  // A count filed between the submit and the undo found more than the book: that row was never raised.
  const w = world({ a: 10 }); await go(w.start({ a: -2 }), w.io); const u = w.undo(); w.plan.getHeader = ['fail']; const r = await back(u, w.io)
  w.other('x1', ['a']); const q = w.reload(); const again = await back(q, w.io)
  eq('counted again before the undo went through: not given back, and said', [r, again, stock(w).a, why(q), w.db.notes], ['CountUnfinished', 'ok', 8, ['newer'], ['newer a']])
}
{
  // One row was left alone, one was refused: only the first is uncertain, neither is given back.
  const w = world(S()); const p = w.start({ a: -1, b: -2, c: -3 }); w.after(w.io, 'insertItems', () => w.move('a', -4))
  w.plan.write = [null, Object.assign(new Error('check'), { code: '23514' })]
  await go(p, w.io); const u = w.undo()
  eq('rows nobody can be sure about are named, not given back', [await back(u, w.io), u.unsure, stock(w)], ['ok', ['a'], { ...S(), a: 6 }])
}
ok('error classes are the ones the page checks', new CountNotSaved() instanceof Error && new CountUnfinished() instanceof Error && new CountAlreadySaved() instanceof Error)

console.log('count again')
const R = (id, quantity) => ({ product_id: id, quantity })
const rows = [R('more', 5), R('same', 5), R('less', 5), R('known', 0), R('new0', 0), R('zero12', 12), R('zero9', 9), R('blank', 5)]
const C = { more: '7', same: '5', less: '3', known: '4', new0: '2', zero12: '0', zero9: '0', blank: '' }
eq('new surplus and zero against ten or more', rowsToRecheck(rows, C, { known: {} }, false), ['more', 'new0', 'zero12'])
eq('surplus lookup failed: only the zero rule', rowsToRecheck(rows, C, {}, true), ['zero12'])
eq('blank is not zero', [isFilled(''), isFilled(' '), isFilled(undefined), isFilled('0'), isFilled('1.5'), isFilled('-1')], [false, false, false, true, false, false])
eq('value', [countValue('007'), countValue(''), countValue('100001')], [7, null, 100000])

console.log('notes')
eq('line with a product', offListLine({ name: 'OP-13  Booster\nPack', qty: 9, id: 'a8656675-ad8b' }), 'NOT ON LIST: 9 x OP-13 Booster Pack (a8656675)')
eq('line typed by hand', offListLine({ name: 'mystery tin', qty: 1, id: null }), 'NOT ON LIST: 1 x mystery tin (no SKU)')
eq('language in front once', [catalogName({ name: '[JP] OP-13', language: 'JP' }), catalogName({ name: 'Paldea', language: 'EN' })], ['[JP] OP-13', '[EN] Paldea'])
eq('lines go before the free text', composeNotes([{ name: 'A', qty: 1, id: '12345678' }], ' box is wet '), 'NOT ON LIST: 1 x A (12345678)\nbox is wet')

eq('rows left alone', [leftLine({ name: 'A', qty: 2, id: '12345678', why: 'refused' }), leftLine({ name: 'A', qty: 2, id: '12345678', why: 'changed' }), leftLine({ name: 'A', qty: 2, id: '12345678', why: 'missing', undo: true })],
  ['NOT DEDUCTED: 2 x A (12345678)', 'CHECK STOCK: 2 x A (12345678)', 'UNDO CHECK STOCK: 2 x A (12345678)'])
eq('they go after the notes', withLeftLines('wet', ['L1', 'L2'], 100), { notes: 'wet\nL1\nL2', cut: 0 })
{
  const lines = Array.from({ length: 9 }, (_, i) => `NOT DEDUCTED: 2 x ${'x'.repeat(60)} (0000000${i})`)
  const full = withLeftLines('n'.repeat(1000 - LEFT_RESERVE), lines, 1000); const half = withLeftLines('n'.repeat(700), lines, 1000)
  ok('no room: said in the notes, never dropped without a word', full.cut === 9 && /STOCK NOT SETTLED: 9 more/.test(full.notes) && full.notes.length <= 1000 && half.cut > 0 && half.cut < 9 && half.notes.length <= 1000 && half.notes.includes(`${half.cut} more`), JSON.stringify([full.cut, half.cut]))
}
{
  const g = scanGuard(40, 40); const a = g.busy(); g.trip(); const b = g.busy(); await new Promise(r => setTimeout(r, 25)); const c = g.busy(); await new Promise(r => setTimeout(r, 60))
  eq('scanner: the rest of the run is ignored, then typing works again', [a, b, c, g.busy()], [false, true, true, false])
  const type = (g, t, shown) => [...t].map(c => g.digit(c, shown)).pop()
  const h = scanGuard(40); const five = type(h, '12345'); h.reset(); const next = type(h, '99')
  eq('numbers typed fast on two rows are not a barcode', [five, next], ['12345', '99'])
  eq('a barcode with zeros in front keeps them', type(scanGuard(40), '000012'), '000012')
  const k = scanGuard(40); k.digit('6', '8'); await new Promise(r => setTimeout(r, 60)); const run = type(k, '820650', '6')
  eq('corrected to 6, then a scan: the run is only the scan, and 6 is what goes back', [run, k.was()], ['820650', '6'])
}

console.log('search')
const P = { name: 'Paldea Evolved Booster Box', brand: 'Pokemon', language: 'EN', barcode: '820650853418', aliases: ['PAL'] }
ok('words in any order', matches(searchText(P), 'box paldea'))
ok('barcode', matches(searchText(P), '820650853418'))
ok('alias', matches(searchText(P), 'pal '))
ok('no match', !matches(searchText(P), 'paldea tin'))

console.log('draft')
{
  const mem = new Map()
  globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }
  const list = rows.map(r => ({ ...r, product: { name: 'N ' + r.product_id, language: 'EN' } }))
  const was = [...list, { product_id: 'gone', quantity: 4, product: { name: '[JP] Gone', language: 'JP' } }]
  const d = { ...emptyDraft('u1', was), counts: { more: '7', gone: '3', same: '' }, at: 'gone', skipped: ['less', 'gone'] }
  saveDraft('L', d)
  const back = loadDraft('L', 'u1', list)
  eq('restored', [back.counts, back.skipped, back.at, back.count_id === d.count_id, back.recheck], [{ more: '7' }, ['less'], null, true, []])
  eq('counted, but no longer on the list: kept as an off-list item', back.extras, [{ name: '[JP] Gone', qty: 3, id: 'gone' }])
  // 5 were moved in between typing and coming back.
  const later = loadDraft('L', 'u1', list.map(r => (r.product_id === 'more' ? { ...r, quantity: 10 } : r)))
  eq('typed against another quantity: empty again and marked', [later.counts, later.recheck, later.basis.more[0]], [{}, ['more'], 10])
  eq('another counter does not get it', loadDraft('L', 'u2', rows), null)
  eq('twelve hours later it is gone', loadDraft('L', 'u1', rows, Date.now() + DRAFT_MAX_AGE_MS + 1000), null)
  // Restocked to the same number: a number that would be deducted does not stand, one that would not does.
  const at = (t) => list.map(r => ({ ...r, last_updated: t }))
  saveDraft('L', { ...emptyDraft('u3', at('t1')), counts: { more: '7', less: '3' } })
  const re = loadDraft('L', 'u3', at('t2')); eq('same quantity, other stamp', [re.counts, re.recheck], [{ more: '7' }, ['less']])
  // Two people on one phone: each has their own.
  saveDraft('L', { ...emptyDraft('u2', list), counts: { more: '1' } })
  eq('two counters keep their own numbers', [loadDraft('L', 'u1', list).counts, loadDraft('L', 'u2', list).counts], [{ more: '7' }, { more: '1' }])
  clearDraft('L', 'u2', 'another-count'); const kept = loadDraft('L', 'u2', list) !== null; const id2 = renewDraftId('L', 'u2')
  eq('cleared only for the count it belongs to', [kept, loadDraft('L', 'u2', list).count_id === id2, (clearDraft('L', 'u2', id2), loadDraft('L', 'u2', list))], [true, true, null])
  saveDraft('L', emptyDraft('u1')); eq('an untouched sheet is not a draft', loadDraft('L', 'u1', rows), null)
  savePending({ id: 'x', location_id: 'L' })
  saveDraft('L', { ...emptyDraft('u1', list), counts: { more: '7' } })
  localStorage.setItem = () => { throw new Error('full') }
  eq('numbers that cannot be stored: said, and the older ones do not come back as if they were current',
    [saveDraft('L', { ...emptyDraft('u1', list), counts: { more: '8' } }), loadDraft('L', 'u1', list)], [false, null])
  eq('a failed save says so and keeps the last good record', [savePending({ id: 'y', location_id: 'L' }), loadPending('L').id], [false, 'x'])
  localStorage.setItem = (k, v) => mem.set(k, v)
  // The last opened sheet has the draft; the id is shared from the start and stays the same person's for twelve hours.
  const e = emptyDraft('u1', list); saveDraft('M', { ...e, tab: 't1' })
  eq('an empty sheet already has its id and its tab on record', [loadDraft('M', 'u1', list), storedCountId('M', 'u1') === e.count_id, draftTab('M', 'u1')], [null, true, 't1'])
  const id = renewDraftId('M', 'u1'); eq('a new id leaves it with the same tab', [storedCountId('M', 'u1') === id, id !== e.count_id, draftTab('M', 'u1')], [true, true, 't1'])
  {
    // Opened by another tab while one product cannot be looked up: the sheet shows less, what is stored stays whole.
    saveDraft('P', { ...emptyDraft('u1', was), counts: { more: '7', gone: '0' }, tab: 't1' }); const less = loadDraft('P', 'u1', list)
    const took = claimDraft('P', 'u1', 't2'); const again = loadDraft('P', 'u1', was)
    eq('taken over: only the tab changes', [took, draftTab('P', 'u1'), less.counts, again.counts], [true, 't2', { more: '7' }, { more: '7', gone: '0' }])
    localStorage.setItem = () => { throw new Error('full') }
    eq('no room to take it over: said, and nothing is lost', [claimDraft('P', 'u1', 't3'), draftTab('P', 'u1'), loadDraft('P', 'u1', was).counts], [false, 't2', { more: '7', gone: '0' }])
    localStorage.setItem = (k, v) => mem.set(k, v)
  }
  {
    // Review round 9: a pinned pack counted as none, which cannot be looked up for a while.
    const row = (id, quantity) => ({ product_id: id, quantity, last_updated: id === 'pinned' ? null : 't', product: { name: id, language: 'EN' } })
    const all = [row('ordinary', 10), row('other', 6), row('pinned', 0)]; const short = all.slice(0, 2)
    saveDraft('Q', { ...emptyDraft('u1', all), counts: { ordinary: '8', pinned: '0' } })
    const gone = loadDraft('Q', 'u1', short); saveDraft('Q', { ...gone, counts: { ...gone.counts, other: '5' } })
    const still = loadDraft('Q', 'u1', short); saveDraft('Q', still)                      // and a second time without it
    const back = loadDraft('Q', 'u1', all)
    eq('a zero for a product that is missing for a while comes back', [gone.counts, gone.extras, back.counts, back.recheck, back.parked], [{ ordinary: '8' }, [], { pinned: '0', ordinary: '8', other: '5' }, [], {}])
    const now = loadDraft('Q', 'u1', [...short, row('pinned', 4)]); eq('unless its stock has changed: then it is counted again', [now.counts, now.recheck, now.parked], [{ ordinary: '8', other: '5' }, ['pinned'], {}])
    saveDraft('Q', { ...emptyDraft('u1', all), counts: { pinned: '0' } }); const only = loadDraft('Q', 'u1', short); saveDraft('Q', { ...only, counts: { other: '5' } })
    eq('also when that zero was the only number', loadDraft('Q', 'u1', all).counts, { pinned: '0', other: '5' })
    saveDraft('Q', emptyDraft('u1', short)); eq('started over: it does not come back', loadDraft('Q', 'u1', all), null)
  }
  eq('yesterday: no id to go on with', storedCountId('M', 'u1', Date.now() + DRAFT_MAX_AGE_MS + 1000), null)
  eq('gone: nobody has it', [(clearDraft('M', 'u1'), draftTab('M', 'u1')), storedCountId('M', 'u1')], [null, null])
  ok('id looks like a uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(newCountId()))
}

console.log('unit word')
const U = (name, category, type = 'Sealed') => countUnitWord({ name, category, type })
eq('units', [U('CASE · OP-17', 'Booster Box'), U('THE RIVALS (Case)', 'Booster Box'), U('OP-17 Booster Box', 'Booster Box'), U('OP-13 Booster Pack', 'Booster Pack', 'Pack'),
  U('TS03 Tin', 'Tin'), U('Tin Set Vol 2 Collection', 'Collection'), U('OP Double Packs Set', 'Packs Set'), U('Destined Rivals PC ETB', 'ETB'), U('x', '')],
['CASE', 'CASE', 'BOX', 'PACK', 'TIN', 'TIN', 'SET', 'BOX', 'SET'])

console.log(`\n${pass} ok, ${fails.length} failed`)
if (fails.length) process.exit(1)
