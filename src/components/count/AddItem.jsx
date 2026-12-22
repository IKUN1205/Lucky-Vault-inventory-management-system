import React, { useEffect, useMemo, useRef, useState } from 'react'
import { catalogName, isFilled, matches, MAX_DIGITS, NOT_A_COUNT, scanGuard, searchText } from '../../lib/countDraft'

// "Item not on the list": search the catalog, a quantity, done. The catalog is loaded when this opens, not before.
export default function AddItem({ rows, loadCatalog, startWith = '', onAdd, onGoTo, onClose }) {
  const [catalog, setCatalog] = useState(null)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState(startWith)
  const [pick, setPick] = useState(null)
  const [qty, setQty] = useState('')
  const [full, setFull] = useState(false)
  const [scanned, setScanned] = useState(false)
  const scan = useMemo(() => scanGuard(), [])
  const qtyRef = useRef(null)

  useEffect(() => {
    let gone = false
    loadCatalog().then(list => {
      if (!gone) setCatalog(list.map(p => ({ ...p, label: catalogName(p), text: searchText(p) })))
    }).catch(err => {
      console.warn('[count] catalog did not load:', err)
      if (!gone) { setCatalog([]); setFailed(true) }
    })
    return () => { gone = true }
  }, [loadCatalog])

  const onSheet = useMemo(() => new Set(rows.map(r => r.product_id)), [rows])
  const found = !pick && query.trim() && catalog ? catalog.filter(p => matches(p.text, query)).slice(0, 30) : []
  const name = pick ? pick.label : query.trim()
  const ready = isFilled(qty) && Number(qty) > 0 && name && catalog

  const add = () => {
    if (!ready) return
    if (onAdd({ name, qty: Number(qty), id: pick?.id || null })) onClose()
    else setFull(true)
  }
  const typeQty = (raw) => {
    if (scan.busy()) return
    const v = raw.trim()
    if (v !== '' && !isFilled(v)) return
    if (v.length <= qty.length) scan.reset()
    const tooLong = v.length > MAX_DIGITS || (v.length > qty.length && scan.digit(v.slice(-1)).length > MAX_DIGITS)
    if (tooLong) scan.trip()
    setScanned(tooLong)
    setQty(tooLong ? '' : v)
  }
  const choose = (p) => {
    if (onSheet.has(p.id)) return onGoTo(p.id)
    setPick(p)
    setQuery(p.label)
    qtyRef.current?.focus()
  }

  return (
    <div className="fixed inset-0 z-[65] flex items-stretch justify-center bg-black/60 lg:items-center" role="dialog" aria-label="Item not on the list"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className="flex w-full flex-col bg-vault-dark text-white lg:h-[560px] lg:max-w-xl lg:rounded-2xl lg:border lg:border-vault-border">
        <div className="px-4 pb-2 pt-4">
          <h2 className="font-display text-xl font-semibold">Item not on the list</h2>
          <input autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setPick(null) }} autoComplete="off"
            placeholder="Search a name or scan, e.g. OP-13" aria-label="Search products" className="mt-3" />
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4">
          {!catalog && <p className="py-4 text-sm text-gray-400">Loading products…</p>}
          {failed && <p className="py-2 text-sm text-amber-300">The product list did not load. Type the name and add it anyway.</p>}
          {found.map(p => (
            <button key={p.id} type="button" onClick={() => choose(p)}
              className="block w-full border-b border-vault-border/50 py-2.5 text-left text-sm hover:text-vault-gold">
              {p.label}
              {onSheet.has(p.id) && <span className="ml-2 text-xs font-semibold text-emerald-400">on your list — tap to go there</span>}
            </button>
          ))}
          {catalog && !pick && query.trim() && !found.length && (
            <p className="py-3 text-sm text-gray-400">No product with that name. You can add it as you typed it.</p>
          )}
          {scanned && <p className="py-3 text-sm font-semibold text-red-300">{NOT_A_COUNT}</p>}
          {full && <p className="py-3 text-sm font-semibold text-red-300">The notes are full. Shorten the notes or remove a line, then add this one.</p>}
        </div>
        <div className="grid grid-cols-[88px_96px_1fr] gap-2 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <button type="button" onClick={onClose} className="rounded-xl bg-vault-surface">Cancel</button>
          <input ref={qtyRef} value={qty} inputMode="numeric" placeholder="Qty" aria-label="Quantity" autoComplete="off"
            onChange={(e) => typeQty(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !scan.busy()) add() }} className="!px-2 text-center text-lg" />
          <button type="button" onClick={add} disabled={!ready} className="rounded-xl bg-emerald-700 py-3 font-semibold disabled:bg-vault-surface disabled:text-gray-500">Add</button>
        </div>
      </div>
    </div>
  )
}
