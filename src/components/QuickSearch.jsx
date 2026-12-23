import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { supabase, fetchAllPages } from '../lib/supabase'

const CACHE_MS = 10 * 60 * 1000
const MAX_PRODUCTS = 12
let cached = null, cachedAt = 0

// Names only, for matching. Stock is never cached: it is read when a product is picked.
function loadProducts(fresh = false) {
  if (!cached || fresh || Date.now() - cachedAt > CACHE_MS) {
    cachedAt = Date.now()
    cached = fetchAllPages(() => supabase.from('products')
      .select('id, name, brand, category, type, language, short_code, aliases').eq('active', true).order('id'))
    cached.catch(() => { cached = null })
  }
  return cached
}

const haystack = (p) => [p.name, p.brand, p.category, p.type, p.language, p.short_code, ...(Array.isArray(p.aliases) ? p.aliases : [])]
  .filter(Boolean).join(' ').toLowerCase()

// Ctrl+K from any page: jump to a page, or type a product and see how many each room holds.
// Never takes focus by itself, so a barcode scanner keeps typing where it was.
export default function QuickSearch({ pages, showStock, collapsed, onExpand, onNavigate }) {
  const navigate = useNavigate()
  const input = useRef(null)
  const box = useRef(null)
  const request = useRef(0)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [products, setProducts] = useState(null)
  const [failed, setFailed] = useState(false)
  const [active, setActive] = useState(0)
  const [stock, setStock] = useState(null)     // { product, rows | null, error }
  const refetched = useRef('')
  const cameFrom = useRef(null)                // where typing was before Ctrl+K, so a scanner gets it back

  const dropStock = () => { request.current++; setStock(null) }
  const close = () => { setOpen(false); dropStock() }

  const load = (fresh) => {
    setFailed(false)
    loadProducts(fresh).then(setProducts).catch(() => setFailed(true))
  }

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        // A pop-up or count sheet is open: the scanner belongs to it.
        if ([...document.querySelectorAll('.fixed.inset-0, [aria-modal="true"], [data-sheet]')].some(el => el.getClientRects().length)) return
        if (!box.current?.contains(document.activeElement)) cameFrom.current = document.activeElement
        onExpand()
        setTimeout(() => { input.current?.focus(); input.current?.select() }, 0)
      }
    }
    const onDown = (e) => { if (!box.current?.contains(e.target)) { cameFrom.current = null; close() } }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [])

  useEffect(() => { if (!showStock) dropStock() }, [showStock])

  const terms = q.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const key = terms.join(' ')
  const hit = (text) => terms.every(t => text.includes(t))
  const pageHits = useMemo(() => key ? pages.filter(p => hit(p.label.toLowerCase())).slice(0, 5) : [], [key, pages])
  const productHits = useMemo(() => (key && showStock && products) ? products.filter(p => hit(haystack(p))) : [], [key, products, showStock])
  const results = [...pageHits.map(p => ({ page: p })), ...productHits.slice(0, MAX_PRODUCTS).map(p => ({ product: p }))]

  // Nothing found: the product may have been created a minute ago. Read the list again once for this text.
  useEffect(() => {
    if (key.length < 3 || !showStock || !products || productHits.length || refetched.current === key) return
    const t = setTimeout(() => { refetched.current = key; load(true) }, 600)
    return () => clearTimeout(t)
  }, [key, products, productHits.length, showStock])

  const change = (v) => { setQ(v); setActive(0); dropStock(); setOpen(true) }
  const focus = () => { setOpen(true); if (showStock) load(false) }

  const pick = async (r) => {
    if (!r) return
    if (r.page) {
      close(); setQ(''); cameFrom.current = null
      onNavigate(); navigate(r.page.path)
      return
    }
    if (!showStock) return
    const mine = ++request.current
    setStock({ product: r.product, rows: null })
    try {
      const { data, error } = await supabase.from('inventory').select('quantity, location:locations(name)')
        .eq('product_id', r.product.id).gt('quantity', 0).or('deleted.is.null,deleted.eq.false')
      if (error) throw error
      if (mine !== request.current) return
      const byRoom = {}
      for (const row of data) { const n = row.location?.name || 'Unknown room'; byRoom[n] = (byRoom[n] || 0) + row.quantity }
      setStock({ product: r.product, rows: Object.entries(byRoom).sort((a, b) => b[1] - a[1]) })
    } catch {
      if (mine === request.current) setStock({ product: r.product, rows: null, error: true })
    }
  }

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (stock) { dropStock(); return }
      close()
      const back = cameFrom.current
      cameFrom.current = null
      if (back?.isConnected && back !== document.body) back.focus()
      else input.current?.blur()
      return
    }
    if (stock) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
    if (e.key === 'Enter') { e.preventDefault(); pick(results[active]) }
  }

  if (collapsed) {
    return (
      <button type="button" title="Search (Ctrl+K)" aria-label="Search" className="hidden lg:flex w-full justify-center py-2.5 text-gray-400 hover:text-white"
        onClick={() => { onExpand(); setTimeout(() => input.current?.focus(), 0) }}><Search size={18} /></button>
    )
  }

  return (
    <div ref={box} className="relative">
      <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
      <input ref={input} value={q} onChange={e => change(e.target.value)} onFocus={focus} onKeyDown={onKeyDown}
        aria-label="Search" autoComplete="off" placeholder={showStock ? 'Find stock or page' : 'Find page'} style={{ paddingLeft: 34, paddingRight: 52 }}
        className="w-full text-sm" />
      <kbd className="hidden lg:block absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-gray-500 pointer-events-none">Ctrl K</kbd>
      {open && key && (
        <div className="absolute left-0 top-full mt-1 z-50 w-[calc(100vw-3rem)] max-w-sm lg:w-96 lg:max-w-none max-h-[70vh] overflow-y-auto rounded-lg border border-vault-border bg-vault-surface shadow-2xl py-1">
          {stock && showStock ? (
            <div className="p-3">
              <p className="text-sm font-medium text-white">{stock.product.name}</p>
              <p className="text-xs text-gray-400 mb-2">{[stock.product.language, stock.product.category].filter(Boolean).join(' · ')}</p>
              {stock.error ? <p className="text-sm text-red-300">Stock did not load. <button type="button" className="underline" onClick={() => pick({ product: stock.product })}>Try again</button></p>
                : !stock.rows ? <p className="text-sm text-gray-400">Loading…</p>
                : !stock.rows.length ? <p className="text-sm text-gray-400">No stock in any room.</p>
                : stock.rows.map(([room, n]) => (
                  <div key={room} className="flex justify-between gap-4 py-1.5 text-sm border-t border-vault-border/50">
                    <span className="text-gray-300">{room}</span><span className="font-semibold text-white tabular-nums">{n}</span>
                  </div>))}
              <button type="button" className="mt-2 text-xs text-gray-400 hover:text-white" onClick={dropStock}>Back to results</button>
            </div>
          ) : (
            <>
              {results.map((r, i) => (
                <button type="button" key={r.page ? r.page.path : r.product.id} onMouseEnter={() => setActive(i)} onClick={() => pick(r)}
                  className={`w-full text-left px-3 py-2.5 text-sm ${i === active ? 'bg-vault-gold/10 text-white' : 'text-gray-300'}`}>
                  {r.page ? <span>Open {r.page.label}</span> : <>
                    <span className="block">{r.product.name}</span>
                    <span className="block text-xs text-gray-500">{[r.product.language, r.product.category].filter(Boolean).join(' · ')}</span></>}
                </button>))}
              {productHits.length > MAX_PRODUCTS && <p className="px-3 py-2 text-xs text-gray-500">{productHits.length - MAX_PRODUCTS} more. Type another word to narrow it down.</p>}
              {failed && <p className="px-3 py-2 text-sm text-red-300">Products did not load. <button type="button" className="underline" onClick={() => load(true)}>Try again</button></p>}
              {!results.length && !failed && <p className="px-3 py-2 text-sm text-gray-400">{showStock && !products ? 'Loading…' : 'Nothing found.'}</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
