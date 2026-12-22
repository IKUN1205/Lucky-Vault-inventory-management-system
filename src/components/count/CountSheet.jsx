import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus, Search, X } from 'lucide-react'
import AddItem from './AddItem'
import { CountRow, Picture, RowHints, UnitWord } from './parts'
import { LangChip } from '../ProductChips'
import { categoryLabel } from '../../lib/countCategories'
import { blanksOf, composeNotes, isFilled, matches, MAX_DIGITS, NOT_A_COUNT, scanGuard, searchText } from '../../lib/countDraft'

// Step 2 of Stream Counts. Phone: one product per screen, then the whole list to check. Computer: table and picture.
//
// Blind count: nothing here receives or shows a book quantity. `recheckIds(counts)` is asked once and answers only with
// WHICH rows to count again; the screen does not say why, because the reason is the number we are hiding.

const ALL_BLANK = 'Every box is blank — nothing to submit. If typing does nothing, refresh the page or restart the browser and try again.'

const useDesk = () => {
  const [desk, setDesk] = useState(() => window.matchMedia('(min-width:1024px)').matches)
  useEffect(() => {
    const m = window.matchMedia('(min-width:1024px)')
    const on = () => setDesk(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return desk
}

export default function CountSheet({
  rows, images, room, subtitle, initial, restored, notesMax, submitting,
  recheckIds, loadCatalog, onDraft, onSubmit, onLeave, onStartOver, say
}) {
  const desk = useDesk()
  const [d, setD] = useState(initial)          // the draft: counts, extras, notes, where the counter is
  const [walk, setWalk] = useState(null)       // phone: only these product_ids are being walked (null = all of them)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(null)   // null = closed, a string = open with that search
  const [banner, setBanner] = useState(restored)
  const root = useRef(null)
  const searchBox = useRef(null)
  const goButton = useRef(null)
  const headBar = useRef(null)                 // computer: the two bars that stay on screen
  const footBar = useRef(null)

  const live = useRef({})
  // Every change goes through here. While the count is being saved there are none: what is on screen is what was sent.
  const update = useCallback((patch) => {
    if (!live.current.submitting) setD(p => ({ ...p, ...(typeof patch === 'function' ? patch(p) : patch) }))
  }, [])
  const [kept, setKept] = useState(true)       // false: this browser could not store the numbers
  useEffect(() => { if (d !== initial) setKept(onDraft(d)) }, [d])

  const { counts, extras, notes, recheck, skipped } = d
  const byId = useMemo(() => new Map(rows.map((r, i) => [r.product_id, { inv: r, no: i + 1, text: searchText(r.product) }])), [rows])
  const blanks = blanksOf(rows, counts)
  const done = rows.length - blanks.length
  const again = new Set(recheck)
  const againLeft = blanks.filter(r => again.has(r.product_id)).length

  // Sections, in the order they are shown: count again, skipped, then family by family as before.
  const sections = useMemo(() => {
    const first = new Set(recheck)
    const second = new Set(skipped.filter(id => !first.has(id)))
    const out = [
      { key: 'again', rows: rows.filter(r => first.has(r.product_id)) },
      { key: 'skipped', rows: rows.filter(r => second.has(r.product_id)) }
    ]
    for (const r of rows) {
      if (first.has(r.product_id) || second.has(r.product_id)) continue
      if (out[out.length - 1].key !== r._cat) out.push({ key: r._cat, rows: [] })
      out[out.length - 1].rows.push(r)
    }
    return out.filter(s => s.rows.length)
  }, [rows, recheck, skipped])
  const shown = desk && query.trim()
    ? sections.map(s => ({ ...s, rows: s.rows.filter(r => matches(byId.get(r.product_id).text, query)) })).filter(s => s.rows.length)
    : sections
  const order = shown.flatMap(s => s.rows.map(r => r.product_id))

  const deck = walk || rows.map(r => r.product_id)
  const here = deck.includes(d.at) ? d.at : deck[0]
  const at = desk ? (d.at || rows[0]?.product_id) : here

  // The next two large pictures, before they are needed.
  useEffect(() => {
    const line = desk ? order : deck
    const i = line.indexOf(at)
    for (const id of line.slice(i + 1, i + 3)) {
      const src = images[id]?.large[0]
      if (src) new Image().src = src
    }
  }, [at, images, desk])

  live.current = { d, desk, order, query, submitting, sections, say }
  const scan = useMemo(() => scanGuard(), [])

  const focusRow = (id) => {
    const el = root.current?.querySelector(`[data-count="${id}"]`)
    if (!el) return
    if (!live.current.desk) {
      el.focus()
      el.scrollIntoView({ block: 'nearest' })
      return
    }
    // Computer: keep the row clear of the search box above and the bar below, with the next row in sight.
    // (Chrome does not count scroll-margin here, so the edges are measured.)
    el.focus({ preventScroll: true })
    const box = el.getBoundingClientRect()
    const over = box.top - 60 - headBar.current.getBoundingClientRect().bottom
    const under = box.bottom + 60 - footBar.current.getBoundingClientRect().top
    const by = over < 0 ? over : under > 0 ? under : 0
    if (by) el.closest('main')?.scrollBy(0, by)
  }

  // Handlers that never change, so the rows stay memoised.
  const on = useMemo(() => ({
    change: (id, raw, { data, inputType }) => {
      if (live.current.submitting || scan.busy()) return
      const v = raw.trim()
      if (v !== '' && !isFilled(v)) return
      const shown = live.current.d.counts[id] ?? ''
      // One digit was put in: anywhere in the number, or over all or part of it. (`data` is what was typed. Some phone
      // keyboards also fill it on a deletion, but do not call that insertText.)
      const digit = /\d$/.exec(data || '')?.[0]
      const put = digit && (inputType === 'insertText' || v.length > shown.length || v.length === 1)
      const run = put ? scan.digit(digit, shown) : (scan.reset(), '')
      if (v.length > MAX_DIGITS || run.length > MAX_DIGITS) {
        // Nobody has 100,000 packs: a scanner went off while a count box was focused. Put back the number from before the
        // scan and search. Pasted: nobody knows which part was the count, so the box is empty again.
        update(p => ({ counts: { ...p.counts, [id]: run ? scan.was() : '' } }))
        // One or two digits on top of a long number are not a barcode yet. They are not taken; the next ones will tell.
        if (run && run.length <= 2) return
        if (!live.current.desk) {
          scan.trip()
          live.current.say(NOT_A_COUNT, 'error')
          return
        }
        setQuery(run || v)
        searchBox.current?.focus()
        return
      }
      update(p => ({ counts: { ...p.counts, [id]: v.replace(/^0+(?=\d)/, '') } }))
    },
    focus: (id, el) => {
      scan.reset()
      el.select()
      if (live.current.d.at !== id) update({ at: id })
    },
    key: (id, e) => {
      const { order: line, query: q } = live.current
      const i = line.indexOf(id)
      if (e.key === 'Enter' && scan.busy()) return e.preventDefault()
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault()
        if (i < line.length - 1) focusRow(line[i + 1])
        else if (q.trim()) searchBox.current?.select()
        else if (live.current.desk) goButton.current?.focus()
        else e.target.blur()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (i > 0) focusRow(line[i - 1])
        else searchBox.current?.select()
      } else if (e.key === 'Escape' && q) {
        setQuery('')
      }
    },
    open: (id) => {
      if (live.current.submitting) return       // the numbers being saved must not change under it
      if (live.current.desk) return focusRow(id)
      setWalk([id])
      update({ view: 'one', at: id })
    }
  }), [update])

  // Put the cursor in the first empty box when the computer table opens.
  useEffect(() => {
    if (desk && !submitting) focusRow(blanks.find(r => r.product_id === d.at)?.product_id || blanks[0]?.product_id)
  }, [desk])

  const walkThrough = (ids) => {
    if (desk) {
      setQuery('')
      setTimeout(() => focusRow(ids[0]))       // after the filter is gone the row is on screen again
      return
    }
    setWalk(ids)
    update({ view: 'one', at: ids[0] })
  }

  const finish = () => {
    if (submitting) return
    if (blanks.length) {
      if (blanks.length === rows.length && !againLeft) say(ALL_BLANK, 'error')
      const line = sections.flatMap(s => s.rows).filter(r => !isFilled(counts[r.product_id])).map(r => r.product_id)
      return walkThrough(line)
    }
    if (composeNotes(extras, notes).length > notesMax) {
      say('The notes are too long to save. Shorten them, then submit.', 'error')
      return
    }
    if (!d.asked) {
      const ids = recheckIds(counts)
      if (ids.length) {
        const cleared = { ...counts }
        ids.forEach(id => { delete cleared[id] })
        update({ asked: true, recheck: ids, counts: cleared, view: 'list', at: ids[0] })
        setQuery('')
        if (desk) setTimeout(() => focusRow(ids[0]))
        else root.current?.querySelector('[data-scroll]')?.scrollTo(0, 0)
        return
      }
      update({ asked: true })
    }
    onSubmit(d)
  }

  const addExtra = (x) => {
    if (submitting) return false
    if (composeNotes([...extras, x], notes).length > notesMax) return false
    update(p => ({ extras: [...p.extras, x] }))
    return true
  }
  const startOver = () => { if (confirm('Clear every number in this count and start over?')) onStartOver() }

  const goLabel = submitting ? 'Saving…'
    : againLeft && againLeft === blanks.length ? `Count again (${againLeft})`
      : blanks.length ? `${blanks.length} still blank` : 'Submit count'

  const allFilled = (s) => s.rows.every(r => isFilled(counts[r.product_id]))
  const sectionTitle = (s) => (
    s.key === 'again'
      ? <span className="text-amber-300">Please count these again {!allFilled(s) && <span className="font-normal text-amber-200/80">— just enter what you see</span>}</span>
      : s.key === 'skipped'
        ? <span className="text-amber-300">Skipped {!allFilled(s) && <span className="font-normal text-amber-200/80">— these still need a number</span>}</span>
        : <span className="text-vault-gold">{categoryLabel(s.key)} <span className="font-normal text-gray-400">· {s.rows.length}</span></span>
  )
  const list = shown.map(s => (
    <section key={s.key} data-section={s.key} className="mb-2">
      <h3 className="border-b border-vault-gold/30 px-2 pb-1 pt-3 text-sm font-bold tracking-wide">{sectionTitle(s)}</h3>
      {s.rows.map(r => (
        <CountRow key={r.product_id} inv={r} no={byId.get(r.product_id).no} value={counts[r.product_id] ?? ''}
          active={desk && at === r.product_id} mark={s.key === 'again' ? 'again' : s.key === 'skipped' ? 'skipped' : null}
          thumbs={images[r.product_id]?.thumb} on={on} locked={submitting} />
      ))}
    </section>
  ))

  const linesLength = composeNotes(extras, '').length
  const notesRoom = Math.max(0, notesMax - linesLength - (linesLength ? 1 : 0))
  const extraBlock = (
    <div className="mt-4 px-2">
      <h3 className="text-sm font-bold tracking-wide text-vault-gold">Items not on the list</h3>
      {extras.map((x, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-vault-border/50 py-2 text-sm text-white" data-extra>
          <span className="min-w-0 flex-1">{x.name}</span>
          <b className="text-lg">{x.qty}</b>
          <button type="button" aria-label={`Remove ${x.name}`} disabled={submitting} className="rounded-lg bg-vault-dark p-2 text-gray-300"
            onClick={() => update(p => ({ extras: p.extras.filter((_, k) => k !== i) }))}><X size={16} /></button>
        </div>
      ))}
      <button type="button" disabled={submitting} onClick={() => setAdding('')}
        className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-vault-border py-3 text-sm font-semibold text-gray-200">
        <Plus size={16} /> Item not on the list
      </button>
      <label htmlFor="count-notes" className="mb-1 mt-4 block text-sm font-medium text-gray-300">Notes (optional)</label>
      <textarea id="count-notes" rows={2} maxLength={notesRoom} disabled={submitting} value={notes}
        onChange={(e) => update({ notes: e.target.value.slice(0, notesRoom) })} placeholder="Damaged box, anything the manager should know" />
      {notesRoom - notes.length < 60 && (
        <p className={`text-xs ${notesRoom <= notes.length ? 'font-semibold text-red-300' : 'text-amber-300'}`}>
          {notesRoom <= notes.length ? 'The notes are full. Shorten them or remove a line to add more.' : `${notesRoom - notes.length} characters left`}
        </p>
      )}
      <button type="button" disabled={submitting} onClick={startOver} className="mt-3 text-xs text-gray-400 underline">Start over</button>
    </div>
  )
  const picked = !kept ? (
    <p role="alert" className="rounded-lg bg-red-500/20 px-3 py-2 text-sm font-semibold text-red-200">
      This browser is full, so your numbers are not being kept. Do not refresh or close this page before you submit.
    </p>
  ) : banner && (
    <div className="flex items-center gap-3 rounded-lg bg-sky-500/15 px-3 py-2 text-sm text-sky-200">
      <span className="flex-1">Picked up where you left off.</span>
      <button type="button" onClick={startOver} disabled={submitting} className="font-semibold underline">Start over</button>
      <button type="button" aria-label="Hide this message" onClick={() => setBanner(false)}><X size={16} /></button>
    </div>
  )
  const addDialog = adding !== null && createPortal(
    <AddItem rows={rows} loadCatalog={loadCatalog} startWith={adding} onAdd={addExtra} onClose={() => setAdding(null)}
      onGoTo={(id) => { setAdding(null); setQuery(''); setTimeout(() => on.open(id)) }} />, document.body)

  /* ---------- computer ---------- */
  if (desk) {
    const inv = byId.get(at)?.inv
    return (
      <div ref={root} className="card !p-0" data-sheet="desk">
        <div className="flex items-center justify-between gap-4 px-5 pt-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">{room}</h2>
            <p className="text-sm text-gray-400">{subtitle}</p>
          </div>
          <div className="text-right text-sm text-gray-400">
            <p>Type the number, press <b className="text-gray-200">Enter</b> for the next row.</p>
            <p>Not in your room? Type <b className="text-gray-200">0</b>. Count what you physically see.</p>
          </div>
        </div>
        {picked && <div className="px-5 pt-3">{picked}</div>}
        <div className="grid grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_400px]">
          <div className="min-w-0 px-3 pb-6">
            <div ref={headBar} className="sticky top-0 z-10 bg-vault-surface px-2 py-3">
              <div className="relative">
                <Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                <input ref={searchBox} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" aria-label="Search or scan"
                  placeholder="Search or scan — Enter goes to the first match, Esc clears" className="!py-2.5 !pl-10"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setQuery('')
                    else if ((e.key === 'Enter' || e.key === 'ArrowDown') && order.length) { e.preventDefault(); focusRow(order[0]) }
                  }} />
              </div>
            </div>
            {list}
            {!order.length && (
              <p className="px-2 py-6 text-sm text-gray-300">
                Nothing on this list matches.{' '}
                <button type="button" disabled={submitting} className="font-semibold text-vault-gold underline" onClick={() => setAdding(query)}>Add it as an item not on the list</button>
              </p>
            )}
            {extraBlock}
          </div>
          <div className="border-l border-vault-border">
            <div className="sticky top-0 flex max-h-[calc(100vh-90px)] flex-col items-center px-6 py-5 text-center" data-side>
              <div className="flex h-[min(46vh,420px)] w-full items-center justify-center">
                <Picture key={at} srcs={images[at]?.large} className="max-h-full max-w-full drop-shadow-2xl"
                  empty={<div className="flex h-48 w-full items-center justify-center rounded-xl border border-dashed border-vault-border text-sm text-gray-400">No picture for this product yet</div>} />
              </div>
              {inv && (
                <>
                  <p className="mt-4 text-xl font-semibold leading-snug text-white">{inv._launch}<LangChip lang={inv.product?.language} /></p>
                  <UnitWord word={inv._unit} className={`mt-3 px-5 py-1 ${inv._unit === 'CASE' ? 'text-4xl' : 'text-2xl'}`} />
                  <p className={`mt-1 text-sm ${inv._isCase ? 'text-red-300' : 'text-gray-400'}`}>{inv._unitLabel}</p>
                  <RowHints inv={inv} className="mt-2 text-sm" />
                </>
              )}
            </div>
          </div>
        </div>
        <div ref={footBar} className="sticky bottom-0 z-10 flex items-center gap-4 rounded-b-2xl border-t border-vault-border bg-vault-surface px-5 py-3">
          <p className="font-display text-lg font-bold text-white" data-progress>Counted: {done} / {rows.length}</p>
          <div className="h-1.5 flex-1 overflow-hidden rounded bg-vault-dark"><div className="h-full bg-emerald-500" style={{ width: `${100 * done / rows.length}%` }} /></div>
          <button ref={goButton} type="button" onClick={finish} disabled={submitting} data-go
            className={`btn min-w-[200px] ${blanks.length ? 'btn-secondary' : 'btn-primary'}`}>{goLabel}</button>
        </div>
        {addDialog}
      </div>
    )
  }

  /* ---------- phone ---------- */
  const oneView = d.view === 'one' && !submitting     // while saving: the list, where everything is switched off
  const top = (right) => (
    <>
      <div className="flex items-center gap-2 px-3 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <button type="button" onClick={onLeave} disabled={submitting} aria-label="Leave the count" className="rounded-lg bg-vault-surface p-2 text-gray-300"><X size={18} /></button>
        <b className="min-w-0 flex-1 truncate text-[15px]">{room}</b>
        <span className="shrink-0 text-sm tabular-nums text-gray-300" data-progress>{oneView ? `${deck.indexOf(at) + 1} / ${deck.length}` : `${done} / ${rows.length}`}</span>
        {right}
      </div>
      <div className="mx-3 h-1 shrink-0 overflow-hidden rounded bg-vault-surface"><div className="h-full bg-emerald-500 transition-[width]" style={{ width: `${100 * done / rows.length}%` }} /></div>
      {picked && <div className="px-3 pt-2">{picked}</div>}
    </>
  )
  const topButton = 'shrink-0 rounded-lg bg-vault-surface px-3 py-2 text-[13px] font-semibold'
  const phone = (
    <div ref={root} data-sheet="phone" className="fixed inset-0 z-[60] flex justify-center bg-vault-darker text-white">
      <div className="flex h-[100dvh] w-full max-w-[560px] flex-col overflow-hidden bg-vault-dark">
        {oneView ? (
          <>
            {top(<button type="button" className={topButton} onClick={() => { setWalk(null); update({ view: 'list' }) }}>Full list</button>)}
            <OneByOne
              key={walk ? walk.join() : 'all'} deck={deck} at={at} byId={byId} images={images} again={again} counts={counts}
              paused={adding !== null} scan={scan} say={say}
              setCount={(id, v) => { setBanner(false); update(p => ({ counts: { ...p.counts, [id]: v } })) }}
              go={(id) => update({ at: id })}
              skip={(id) => update(p => ({ counts: { ...p.counts, [id]: '' }, skipped: p.skipped.includes(id) ? p.skipped : [...p.skipped, id] }))}
              end={() => { setWalk(null); update({ view: 'list' }) }}
            />
          </>
        ) : (
          <>
            {top(<button type="button" className={topButton} disabled={submitting}
              onClick={() => { setWalk(null); update({ view: 'one', at: blanks[0]?.product_id || rows[0].product_id }) }}>One by one</button>)}
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-4" data-scroll>{list}{extraBlock}</div>
            <div className="px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
              <button type="button" onClick={finish} disabled={submitting} data-go
                className={`h-14 w-full rounded-xl text-lg font-semibold ${blanks.length ? 'bg-amber-500 text-black' : 'bg-emerald-700 text-white'} disabled:opacity-60`}>{goLabel}</button>
            </div>
          </>
        )}
      </div>
      {addDialog}
    </div>
  )
  return createPortal(phone, document.body)
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'none', '0', 'del']

function OneByOne({ deck, at, byId, images, again, counts, paused, scan, say, setCount, go, skip, end }) {
  const i = deck.indexOf(at)
  const { inv } = byId.get(at)
  const value = counts[at] ?? ''
  const card = useRef(null)
  const fresh = useRef(true)      // the first digit on a card replaces what was there
  const quiet = useRef(0)         // a second "None left" before this time is a double tap on the card that just left
  const swipe = useRef(null)
  // Keys answer when the finger lands, so fast typing with two thumbs loses nothing. The click that follows is the same
  // tap and must not count again; a click without a finger is a keyboard or a screen reader. Per key: thumbs overlap.
  const touched = useRef({})
  const leaving = useRef(false)   // "None left" on the last card: it shows the 0 for a moment, nothing may change it
  useEffect(() => { fresh.current = true; scan.reset() }, [at])

  const forward = () => (i < deck.length - 1 ? go(deck[i + 1]) : end())
  const back = () => { if (i > 0) go(deck[i - 1]) }
  const next = () => {
    if (isFilled(value)) return forward()
    card.current?.animate([{ transform: 'translateX(-7px)' }, { transform: 'translateX(7px)' }, { transform: 'none' }], { duration: 220 })
  }
  const press = (k) => {
    if (leaving.current || scan.busy()) return
    if (k === 'none') {
      if (Date.now() < quiet.current) return
      setCount(at, '0')
      quiet.current = Date.now() + 300   // only this key: a digit must never be swallowed
      // At once, so a digit typed right after it belongs to the next card and cannot replace this 0.
      if (i < deck.length - 1) return forward()
      leaving.current = true
      setTimeout(end, 130)
      return
    }
    if (k === 'del') { scan.reset(); setCount(at, fresh.current ? '' : value.slice(0, -1)) }
    else if (scan.digit(k).length > MAX_DIGITS || (!fresh.current && value.length >= MAX_DIGITS)) {
      scan.trip()
      setCount(at, '')
      say(NOT_A_COUNT, 'error')
    }
    else setCount(at, fresh.current || value === '0' ? k : value + k)
    fresh.current = false
  }

  const act = useRef({})
  act.current = { press, next, back, paused }
  useEffect(() => {
    const onKey = (e) => {
      const a = act.current
      if (a.paused || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test(e.target.tagName)) return
      if (e.key === 'Enter' && scan.busy()) return e.preventDefault()
      if (e.key === 'Enter' && e.target.tagName === 'BUTTON') return      // that button's own click
      if (/^\d$/.test(e.key)) a.press(e.key)
      else if (e.key === 'Backspace') a.press('del')
      else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); a.next() }
      else if (e.key === 'ArrowLeft') a.back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <div ref={card} data-card={at} className="flex min-h-0 flex-1 touch-pan-y select-none flex-col items-center px-4 pt-2 text-center"
        onPointerDown={(e) => { swipe.current = [e.clientX, e.clientY] }}
        onPointerCancel={() => { swipe.current = null }}
        onPointerUp={(e) => {
          if (!swipe.current) return
          const dx = e.clientX - swipe.current[0]
          const dy = e.clientY - swipe.current[1]
          swipe.current = null
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) dx < 0 ? next() : back()
        }}>
        <p className="text-xs font-semibold text-gray-400">
          {again.has(at) ? <span className="text-sm text-amber-300">Please count this again</span> : <>{categoryLabel(inv._cat)}{inv._fresh && ' · 🆕'}</>}
        </p>
        <div className="relative flex min-h-[64px] w-full flex-1 items-center justify-center py-1">
          <Picture key={at} srcs={images[at]?.large} className="absolute inset-0 h-full w-full p-1 drop-shadow-xl"
            empty={<div className="flex h-full max-h-52 w-full items-center justify-center rounded-xl border border-dashed border-vault-border text-sm text-gray-400">No picture for this product yet</div>} />
        </div>
        <UnitWord word={inv._unit} className={inv._unit === 'CASE' ? 'px-6 py-0.5 text-4xl' : 'px-4 py-0.5 text-2xl'} />
        <p className="mt-1.5 text-[17px] font-semibold leading-tight">{inv._launch}<LangChip lang={inv.product?.language} /></p>
        <p className={`text-xs ${inv._isCase ? 'text-red-300' : 'text-gray-400'}`}>{inv._unitLabel}</p>
        <RowHints inv={inv} className="text-xs leading-tight" />
        <p className={`flex h-12 items-center justify-center tabular-nums ${value === '' ? 'text-base text-gray-500' : 'text-4xl font-bold'}`} data-value>
          {value === '' ? 'How many do you see?' : value}
        </p>
      </div>
      <div className="grid grid-cols-3 gap-1.5 px-3">
        {KEYS.map(k => (
          <button key={k} type="button" data-key={k} onPointerDown={(e) => { e.preventDefault(); touched.current[k] = true; press(k) }}
            onClick={() => { if (touched.current[k]) touched.current[k] = false; else press(k) }}
            className={`h-[52px] touch-manipulation rounded-xl font-semibold active:brightness-125 [@media(max-height:700px)]:h-11
              ${k === 'none' ? 'bg-amber-900/70 text-[15px] text-amber-200' : 'bg-vault-surface text-2xl'}`}>
            {k === 'none' ? 'None left' : k === 'del' ? '⌫' : k}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-[1fr_1.15fr_1.5fr] gap-1.5 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
        <button type="button" onClick={back} disabled={i === 0} className="h-14 rounded-xl bg-vault-surface text-[15px] font-semibold disabled:opacity-40">← Back</button>
        <button type="button" onClick={() => { skip(at); forward() }} className="h-14 rounded-xl bg-vault-surface text-[15px] font-semibold leading-tight text-amber-200">Skip / Unsure</button>
        <button type="button" onClick={next} disabled={value === ''} data-next className="h-14 rounded-xl bg-emerald-700 text-lg font-semibold disabled:bg-vault-surface disabled:text-gray-500">
          {i < deck.length - 1 ? 'Next' : 'Check list'}
        </button>
      </div>
    </>
  )
}
