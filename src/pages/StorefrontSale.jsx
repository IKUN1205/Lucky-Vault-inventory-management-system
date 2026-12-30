import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  fetchPaymentMethods,
  lookupScannedCode, onlineOrderBlock,
  getFrontStoreLocationId,
  submitStorefrontTransaction,
  fetchStorefrontDailySummary,
  updateStorefrontTransaction,
  searchProductsForStorefront,
  searchSinglesForStorefront,
  searchSlabsForStorefront,
} from '../lib/supabase'
import { useAuth } from '../lib/AuthContext'
import { labelText } from '../lib/stockCheck'
import { ToastContainer, useToast } from '../components/Toast'
import Instructions from '../components/Instructions'
import useMarketPrices from '../lib/useMarketPrices'
import { marketFor } from '../lib/marketPct'
import {
  ScanLine, X, Trash2, Loader2, Package, Diamond, Layers,
  AlertTriangle, CreditCard, Save, ShoppingCart, TrendingUp, RefreshCw,
  ChevronDown, ChevronUp, ArrowLeftRight, Coins, Search, Plus,
  Edit2,
} from 'lucide-react'

// ============================================================================
// StorefrontSale — unified POS checkout
// ============================================================================
// Scan-first POS handling sealed boxes + slabs + raw singles in one cart.
// Two transaction types: Sale (cash in) and Trade (customer brings items,
// net cash can be positive / negative / zero).
//
// Behaviour decisions (per directive 2026-05-21):
//   - Cashier hidden from UI (still recorded silently for audit)
//   - Price is a required field per line; empty rejects on submit
//   - Sale (default) vs Trade tabs at top of cart
//   - Trade: extra Trade-in value input; net cash = cart total − trade-in
//   - Daily summary widget at top of page (sales count, cash by method)
//   - Sealed not at Front Store → silent auto-Move from Master
//   - Submit partial fail → ok lines drop, failed stay in cart
//   - One Lark message per cart submit
// ============================================================================

const today = () => new Date().toLocaleDateString('en-CA')

// ---- Summary date-range helpers (Day / Week / Month / Custom) ----
const ymd = (d) => d.toLocaleDateString('en-CA')
// Mon–Sun week containing dateStr.
const weekMonSun = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00`)
  const dow = (d.getDay() + 6) % 7
  const mon = new Date(d); mon.setDate(d.getDate() - dow)
  const sun = new Date(mon); sun.setDate(mon.getDate() + 6)
  return { from: ymd(mon), to: ymd(sun) }
}
// 1st–last day of dateStr's month.
const monthRange = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00`)
  return {
    from: ymd(new Date(d.getFullYear(), d.getMonth(), 1)),
    to: ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0)),
  }
}
// Resolve a {mode, anchor, from, to} range spec into concrete {from, to}.
const resolveSummaryWindow = ({ mode, anchor, from, to }) => {
  if (mode === 'week') return weekMonSun(anchor)
  if (mode === 'month') return monthRange(anchor)
  if (mode === 'custom') {
    const f = from || to || anchor, t = to || from || anchor
    return f <= t ? { from: f, to: t } : { from: t, to: f }
  }
  return { from: anchor, to: anchor }   // day
}

const KIND_META = {
  sealed:        { icon: Package, color: 'text-amber-300',   label: 'Sealed'    },
  slab:          { icon: Diamond, color: 'text-emerald-300', label: 'Slab'      },
  single:        { icon: Layers,  color: 'text-blue-300',    label: 'Single'    },
  // Manual lines (no inventory writes). Buy: cashier types description because the item isn't
  // in our cards inventory yet (cert / TCG ID not captured). These rows are
  // recorded in storefront_sales only; no slabs / singles row is created.
  slab_manual:   { icon: Diamond, color: 'text-emerald-300', label: 'Slab (manual)' },
  single_manual: { icon: Layers,  color: 'text-blue-300',    label: 'Single (manual)' },
  single_pending: { icon: Layers, color: 'text-amber-300',   label: 'Single (from Inventory)' },
}

const fmtUsd = (n) => {
  const v = Number(n) || 0
  const abs = Math.abs(v).toFixed(2)
  return v < 0 ? `-$${abs}` : `$${abs}`
}

// Distribute a single cart total across cart lines so per-line writers
// can stamp a sale_price each. Strategy:
//   - If EVERY line has our_price > 0 → reference-weighted (our_price × qty).
//     Mixed values stay proportional ($200 box + $10 pack sold for $215 →
//     box gets ~\$195, pack ~\$20).
//   - Otherwise → equal-per-unit (qty-weighted). Simple, deterministic.
// Returns a new cart array (doesn't mutate input). line.price is per-unit.
function distributeCartTotal(cart, total) {
  if (!Array.isArray(cart) || cart.length === 0) return cart
  const t = Number(total) || 0
  if (t <= 0) return cart.map(l => ({ ...l, price: 0 }))
  const totalUnits = cart.reduce((s, l) => s + (Number(l.quantity ?? 1) || 1), 0)
  if (totalUnits === 0) return cart.map(l => ({ ...l, price: 0 }))
  const allHaveRef = cart.every(l => Number(l.our_price) > 0)
  const weights = allHaveRef
    ? cart.map(l => Number(l.our_price) * (Number(l.quantity ?? 1) || 1))
    : cart.map(l => Number(l.quantity ?? 1) || 1)
  const sumW = weights.reduce((s, w) => s + w, 0)
  if (sumW === 0) {
    // degenerate — split equally per unit
    const perUnit = t / totalUnits
    return cart.map(l => ({ ...l, price: perUnit }))
  }
  return cart.map((l, i) => {
    const lineShare = t * (weights[i] / sumW)
    const qty = Number(l.quantity ?? 1) || 1
    return { ...l, price: lineShare / qty }
  })
}

export default function StorefrontSale() {
  const { toasts, addToast, removeToast } = useToast()
  // Sealed market prices for the "sold at N% of market" line. Singles and
  // slabs carry their own price on the row; sealed does not, so it comes from
  // the pinned-id feed.
  const { prices: marketPrices } = useMarketPrices()
  const { user } = useAuth()

  const [paymentMethods, setPaymentMethods] = useState([])
  const [paymentMethodId, setPaymentMethodId] = useState('')
  // Split-payment state — when enabled, two methods + two amounts.
  // Default amount1 = "(due − amount2)" computed on the fly so the
  // cashier only has to type one number. Disabled automatically when
  // the transaction direction is "we pay customer" (Buy or trade w/
  // negative net cash) since the user-selected scope is sale + trade-w/-positive-net only.
  const [splitPayment, setSplitPayment] = useState(false)
  const [paymentMethodId2, setPaymentMethodId2] = useState('')
  const [splitAmount2, setSplitAmount2] = useState('')   // string so input stays controlled
  const [saleDate, setSaleDate] = useState(today())
  const [scanValue, setScanValue] = useState('')
  const [scanning, setScanning] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [cart, setCart] = useState([])
  const [unknownCode, setUnknownCode] = useState(null)
  // Checkout was refused before writing anything — one entry per bad line.
  const [blockers, setBlockers] = useState(null)
  // Checkout wrote, but charged more than it recorded. Stays until dismissed.
  const [shortfall, setShortfall] = useState(null)

  // Transaction type: 'sale' (default), 'trade', or 'buy'.
  //   - sale  : customer pays us. cart total = customer pays.
  //   - trade : items exchanged. trade-in value input shows; net cash signed.
  //   - buy   : we pay customer. cart shows what we're buying (sealed via
  //             scan, slabs/singles via Manual Line button). net cash = -gross.
  const [transactionType, setTransactionType] = useState('sale')
  const [tradeInValue, setTradeInValue] = useState('')   // string so the input stays controlled
  // One required input for the WHOLE cart (directive 2026-05-29). Reference
  // prices per line still show as a small hint, but the cashier types the
  // grand total once instead of per-item. Distribution to per-line
  // sale_price happens at submit by reference-weighted share, with
  // equal-per-unit fallback when references are missing.
  const [cartTotal, setCartTotal] = useState('')
  // Some cashiers prefer typing a price per line (directive 2026-06-04 —
  // staff request). Toggle persisted per-browser so the choice survives
  // refreshes. 'total' = single grand-total input + auto-distribute (legacy).
  // 'per_line' = each cart row has its own price input; the grand total
  // becomes read-only and auto-sums.
  const [priceMode, setPriceMode] = useState(() => {
    try { return localStorage.getItem('lv:sf-price-mode') === 'per_line' ? 'per_line' : 'total' }
    catch { return 'total' }
  })
  useEffect(() => {
    try { localStorage.setItem('lv:sf-price-mode', priceMode) } catch {}
  }, [priceMode])
  const [manualLineDraft, setManualLineDraft] = useState(null)  // open modal state

  // Sales-data summary widget. Has its OWN date range (decoupled from the
  // cart's saleDate) so staff can check Day / Week / Month / Custom totals
  // while the cart still logs to saleDate. Re-fetched after each submit/edit.
  const [summary, setSummary] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  // { mode: 'day'|'week'|'month'|'custom', anchor, from, to }
  const [sumRange, setSumRange] = useState({ mode: 'day', anchor: today(), from: today(), to: today() })

  // Edit-transaction modal state — null when closed; the full txn object
  // when staff clicks the pencil on a row.
  const [editTxn, setEditTxn] = useState(null)
  const [cashCountOpen, setCashCountOpen] = useState(false)

  const inputRef = useRef(null)

  // Resolve the picked mode/anchor/custom-dates into concrete {from, to}.
  const sumWindow = useMemo(() => resolveSummaryWindow(sumRange), [sumRange])

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true)
    try {
      const data = await fetchStorefrontDailySummary(sumWindow.from, sumWindow.to)
      setSummary(data)
    } catch (err) {
      console.error('[StorefrontSale] summary load failed:', err)
    } finally {
      setSummaryLoading(false)
    }
  }, [sumWindow.from, sumWindow.to])

  useEffect(() => {
    fetchPaymentMethods()
      .then(rows => {
        setPaymentMethods(rows)
        const cash = rows.find(r => /^cash$/i.test(r.name))
        if (cash) setPaymentMethodId(cash.id)
      })
      .catch(err => addToast(`Failed to load payment methods: ${err.message}`, 'error'))
    inputRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Re-fetch whenever the summary window changes (mode / anchor / custom).
  useEffect(() => {
    loadSummary()
  }, [loadSummary])

  // Per-line mode: cart total auto-sums from each row's price × qty.
  // Total mode: cashier owns one number (legacy behavior).
  const perLineTotal = useMemo(() => cart.reduce((sum, line) => {
    const p = Number(line.price) || 0
    const q = Number(line.quantity ?? 1) || 1
    return sum + p * q
  }, 0), [cart])
  const cartGross = priceMode === 'per_line'
    ? perLineTotal
    : (Number(cartTotal) || 0)

  const cartTotalUnits = useMemo(() => {
    return cart.reduce((sum, line) => sum + (Number(line.quantity ?? 1) || 0), 0)
  }, [cart])

  // Sum of (our_price × qty) across the cart, for the dim hint shown
  // next to the total input. Lines without a reference don't contribute.
  const cartReferenceTotal = useMemo(() => {
    return cart.reduce((sum, line) => {
      const op = Number(line.our_price) || 0
      const qty = Number(line.quantity ?? 1) || 0
      return op > 0 ? sum + op * qty : sum
    }, 0)
  }, [cart])

  // Net cash direction by transaction type:
  //   sale  → +cartGross (customer pays us)
  //   trade → cartGross − tradeIn  (signed; can be negative)
  //   buy   → -cartGross           (we pay customer the full amount)
  const tradeInNum = Number(tradeInValue) || 0
  const netCash =
    transactionType === 'buy'   ? -cartGross
    : transactionType === 'trade' ? (cartGross - tradeInNum)
    :                              cartGross

  // Split-payment is only meaningful when CUSTOMER pays US (sale, or trade
  // with positive net cash). When direction is "we pay customer" (buy or
  // trade w/ negative net) we keep the single-method dropdown — the user
  // explicitly scoped split out of those cases.
  const customerPaysIn =
    transactionType === 'sale' ||
    (transactionType === 'trade' && netCash > 0)
  const splitEligible = customerPaysIn && cartGross > 0

  // Amount due from customer (positive). For trades with positive net,
  // that's the net cash; for sale, the full gross.
  const amountDueFromCustomer = transactionType === 'trade' ? Math.max(0, netCash) : cartGross

  // Selected payment method's display name — so the net line says how the
  // money moves (e.g. "Net · Zelle") instead of always saying "cash".
  const selectedPaymentName = paymentMethods.find(p => p.id === paymentMethodId)?.name || null

  const amount2Num = Number(splitAmount2) || 0
  const amount1Num = Math.max(0, +(amountDueFromCustomer - amount2Num).toFixed(2))
  const splitSum = amount1Num + amount2Num
  const splitMismatch = splitPayment && splitEligible
    ? Math.abs(splitSum - amountDueFromCustomer) > 0.01
    : false
  const splitMethodsClash = splitPayment && splitEligible && paymentMethodId && paymentMethodId2 && paymentMethodId === paymentMethodId2

  // When the transaction direction flips away from "customer pays in",
  // collapse the split UI so the next checkout starts clean.
  useEffect(() => {
    if (!splitEligible && splitPayment) {
      setSplitPayment(false)
      setPaymentMethodId2('')
      setSplitAmount2('')
    }
  }, [splitEligible, splitPayment])

  // ---------- cart line builders (unchanged from v1) ----------

  const addOrIncrementSealed = (lookup) => {
    const { product, inventory } = lookup
    const totalAvailable = inventory.reduce((s, i) => s + (i.quantity || 0), 0)
    // Same dead-end the singles path had: the box is on the counter but the
    // books say zero, so the sale simply stops being recorded. Storm Emeralda
    // is the proof this happens — Master's receipts are 0 yet 68 moved out and
    // 41 shipped, i.e. stock was hand-added. Ask instead of refusing.
    let sealedAdjust = false
    if (totalAvailable <= 0) {
      const ok = confirm(
        `The app shows 0 "${product.name}" anywhere.\n\n` +
        `If you are holding it, the sale goes through and Front Store stock is ` +
        `corrected at checkout.\n\nSell it?`
      )
      if (!ok) return
      sealedAdjust = true
    }
    // The confirm below MUST run outside setCart — a confirm inside a state
    // updater double-fires under StrictMode (same reason noted on the singles
    // path), so decide first and let the updater be pure.
    const existing = cart.find(l => l.kind === 'sealed' && l.product.id === product.id)
    if (existing) {
      const nextQty = (existing.quantity || 1) + 1
      let adjust = existing.stock_adjust || sealedAdjust
      if (!adjust && nextQty > totalAvailable) {
        const ok = confirm(
          `App only shows ${totalAvailable} of "${product.name}" in stock, but you scanned another.\n\n` +
          `Add it anyway? Stock will be corrected to ${nextQty} at checkout.`
        )
        if (!ok) return
        adjust = true
      }
      // Increment from `prev`, not from the render-time `nextQty` — the same
      // race already fixed on the singles path below. Two scans off one render
      // both compute 2, the second overwrites instead of adding, and a box is
      // sold without being charged or deducted.
      setCart(prev => prev.map(l =>
        (l.kind === 'sealed' && l.product.id === product.id)
          ? { ...l, quantity: (l.quantity || 1) + 1, stock_adjust: l.stock_adjust || adjust }
          : l
      ))
      addToast(`${product.name} ×${nextQty}${adjust ? ' (stock will be corrected)' : ''}`, adjust ? 'info' : 'success')
      return
    }
    setCart(prev => {
      // Re-check against the LATEST cart, not the render-time copy read above.
      // Two scans fired from the same render both see "not in cart" and would
      // each append, giving one product two lines — which then either
      // oversells it or gets the whole checkout rejected by the preflight.
      // The decision (confirm) stays outside; the update itself is idempotent.
      const i = prev.findIndex(l => l.kind === 'sealed' && l.product.id === product.id)
      if (i >= 0) {
        const next = [...prev]
        next[i] = {
          ...next[i],
          quantity: (next[i].quantity || 1) + 1,
          stock_adjust: next[i].stock_adjust || sealedAdjust,
        }
        return next
      }
      return [
        ...prev,
        {
          kind: 'sealed',
          key: `sealed-${product.id}-${Date.now()}`,
          product, inventory,
          available: totalAvailable,
          quantity: 1,
          our_price: null,   // sealed has no stored reference price
          scanned_code: product.barcode,
          stock_adjust: sealedAdjust,
        },
      ]
    })
    addToast(`Added: ${product.brand} ${product.name}`, 'success')
  }

  const addSlab = (slab) => {
    if (slab.status === 'sold') {
      addToast(`Slab #${slab.cert_number} already sold`, 'error')
      return
    }
    if (slab.status !== 'in_inventory' && slab.status !== 'listed') {
      addToast(`Slab status "${slab.status}" — can't sell from here`, 'error')
      return
    }
    setCart(prev => {
      if (prev.find(l => l.kind === 'slab' && l.slab.id === slab.id)) {
        addToast(`Slab #${slab.cert_number} already in cart`, 'info')
        return prev
      }
      const ourPrice =
        slab.market_price_usd != null ? Number(slab.market_price_usd)
          : slab.lv_price_usd != null ? Number(slab.lv_price_usd)
          : slab.list_price_usd != null ? Number(slab.list_price_usd)
          : null
      return [
        ...prev,
        {
          kind: 'slab',
          key: `slab-${slab.id}`,
          slab,
          quantity: 1,
          our_price: ourPrice,
          scanned_code: slab.cert_number,
        },
      ]
    })
    addToast(`Added: ${slab.item_name}`, 'success')
  }

  // Gary 2026-11-05: Front Store short means the copy is moved from Inventory to Front Store at checkout, then sold (Will 12/29).
  // If Inventory can't cover it either, the sale still goes through and waits on Stock Check.
  const addStockPending = (single) => {
    const key = `single_pending-${single.tcg_id}${single.label_printing ? `-${single.label_printing}` : ''}`
    setCart(prev => {
      const i = prev.findIndex(l => l.key === key)
      if (i >= 0) {
        const next = [...prev]
        next[i] = { ...next[i], quantity: (next[i].quantity || 1) + 1 }
        return next
      }
      return [...prev, {
        kind: 'single_pending',
        key,
        source: single,
        quantity: 1,
        our_price: single.current_market_price_usd != null ? Number(single.current_market_price_usd) : null,
        scanned_code: single.tcg_id,
      }]
    })
    addToast(`${single.card_name}: Front Store has no more. Checkout moves this one from Inventory to the store, then sells it.`, 'info')
  }

  const addOrIncrementSingle = async (single) => {
    // Gary 2026-11-05: an online order holds the last copy: the register cannot sell it.
    if (single.tcg_id) {
      const inCart = cart.reduce((s, l) => s + (
        (l.kind === 'single_pending' ? l.source?.tcg_id : l.kind === 'single' ? l.single?.tcg_id : null) === single.tcg_id
          ? (Number(l.quantity) || 1) : 0), 0)
      try {
        const block = await onlineOrderBlock(single.tcg_id, inCart + 1, single.card_name)
        if (block) { addToast(block, 'error'); return }
      } catch (err) {
        addToast(`Lookup failed: ${err.message || err}`, 'error')
        return
      }
    }
    // "Already sold" used to be a dead end here, and a dead end at the
    // register does not mean the card doesn't sell — it means the sale
    // stops being recorded. On 08-05 the storefront reported this five
    // times in one shift and $360 of cash sales never reached the system.
    // Same principle as the over-scan confirm below (directive 2026-06-09,
    // 实物为准): the cashier is holding the card, so the card exists.
    // Checkout books it as a NEW row and leaves the old sale untouched.
    let soldOverride = false
    if (single.status === 'sold') {
      const when = single.sale_date ? ` on ${single.sale_date}` : ''
      const much = single.sale_price_usd != null ? ` for $${single.sale_price_usd}` : ''
      const ok = confirm(
        `The app has "${single.card_name}" as SOLD${when}${much}.\n\n` +
        `If you are holding the physical card, this sale will be recorded as its own ` +
        `line and the earlier sale will be left exactly as it is.\n\n` +
        `Sell it?`
      )
      if (!ok) return
      soldOverride = true
    } else if (single.status !== 'in_inventory' && single.status !== 'listed') {
      addToast(`Status "${single.status}" — can't sell from here`, 'error')
      return
    }
    let frontId = null
    if (!soldOverride) {
      try {
        frontId = await getFrontStoreLocationId()
        // A pick from manual search can be any room's row: Front Store still goes first.
        if (single.location_id !== frontId && single.tcg_id) {
          const r = await lookupScannedCode(labelText(single.tcg_id, single.label_printing), { preferLocationId: frontId })
          if (r.kind === 'single' && r.single.status !== 'sold') single = r.single
        }
      } catch (err) {
        addToast(`Lookup failed: ${err.message || err}`, 'error')
        return
      }
    }
    const available = single.quantity || 1
    const existing = cart.find(l => l.kind === 'single' && l.single.id === single.id)
    if (!soldOverride) {
      const frontHas = single.location_id === frontId && !single.label_missing ? (Number(single.quantity) || 0) : 0
      if ((existing?.quantity || 0) + 1 > frontHas) {
        addStockPending(single)
        return
      }
    }
    if (existing) {
      const nextQty = (existing.quantity || 1) + 1
      const stockAdjust = existing.stock_adjust || false
      // Increment from `prev`, not from the render-time `nextQty`: two scans
      // fired off the same render otherwise both compute the same number and
      // the second one overwrites instead of adding, losing a card.
      setCart(prev => prev.map(l =>
        (l.kind === 'single' && l.single.id === single.id)
          ? { ...l, quantity: (l.quantity || 1) + 1, stock_adjust: l.stock_adjust || stockAdjust }
          : l
      ))
      addToast(`${single.card_name} ×${nextQty}${stockAdjust ? ' (stock will be corrected)' : ''}`, 'success')
      return
    }
    const ourPrice = single.current_market_price_usd != null
      ? Number(single.current_market_price_usd) : null
    setCart(prev => {
      // Same idempotence as the sealed path: the lookup above ran against the
      // render-time cart, so a second fast scan must merge here rather than
      // append a duplicate line for the same card.
      const i = prev.findIndex(l => l.kind === 'single' && l.single.id === single.id)
      if (i >= 0) {
        const next = [...prev]
        next[i] = {
          ...next[i],
          quantity: (next[i].quantity || 1) + 1,
          sold_override: next[i].sold_override || soldOverride,
        }
        return next
      }
      return [
        ...prev,
        {
          kind: 'single',
          key: `single-${single.id}`,
          single, available,
          quantity: 1,
          our_price: ourPrice,
          scanned_code: single.tcg_id,
          sold_override: soldOverride,
        },
      ]
    })
    addToast(
      soldOverride
        ? `Added: ${single.card_name} — app had it as sold, booking a new line`
        : `Added: ${single.card_name}`,
      soldOverride ? 'info' : 'success')
  }

  // ---------- scan handler ----------

  const handleScan = async (e) => {
    e?.preventDefault?.()
    const code = scanValue.trim()
    if (!code) return
    // "bulk" SKU (boss directive 2026-06-11): searching "bulk" adds a
    // record-only Bulk Singles line — many commons bought/sold as one
    // stack, one price, never tracked per-card in the singles table.
    // Buy mode routes through the existing Bulk Buy modal (count matters
    // for the Cards Scan intake); sale/trade just drops the line in the
    // cart, qty + price editable there like any other line.
    if (/^bulk$/i.test(code)) {
      setScanValue('')
      if (transactionType === 'buy') {
        openManualLine('bulk_single')
      } else {
        const key = `single_manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
        setCart(prev => [
          ...prev,
          { kind: 'single_manual', key, description: 'Bulk singles', quantity: 1, our_price: null, bulk: true },
        ])
        addToast('Bulk singles added — set qty + price in the cart', 'success')
        setTimeout(() => inputRef.current?.focus(), 0)
      }
      return
    }
    setScanning(true)
    setUnknownCode(null)
    try {
      // Resolve scans to the Front Store copy first — the same tcg_id can be
      // live in several rooms, and the register must sell (and decrement) the
      // copy at the counter, not a bigger stack in a stream room. Cached
      // after the first call, so this adds no per-scan round-trip.
      const result = await lookupScannedCode(code, {
        preferLocationId: await getFrontStoreLocationId(),
      })
      if (result.kind === 'sealed') {
        addOrIncrementSealed(result)
      } else if (result.kind === 'slab') {
        // In Buy mode, scanning an existing slab's cert# doesn't make sense
        // — customer is selling us a NEW slab that isn't in our system yet.
        // Tell the cashier to use the manual-line button so they capture
        // the right description (no auto-create into slabs table).
        if (transactionType === 'buy') {
          addToast('In Buy mode, add slabs via + Add Manual Line (we don\'t auto-create slab records)', 'info')
        } else {
          addSlab(result.slab)
        }
      } else if (result.kind === 'single') {
        if (transactionType === 'buy') {
          addToast('In Buy mode, add singles via + Add Manual Line', 'info')
        } else {
          await addOrIncrementSingle(result.single)
        }
      } else if (result.kind === 'unknown') {
        setUnknownCode(code)
      }
    } catch (err) {
      console.error('[StorefrontSale] lookup failed:', err)
      addToast(`Lookup failed: ${err.message || err}`, 'error')
    } finally {
      setScanning(false)
      setScanValue('')
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  // Open the manual-line modal (Buy mode only). The modal handles the form;
  // saveManualLine validates + appends a slab_manual / single_manual cart
  // line. `subKind` accepts:
  //   'slab'        → per-slab description (cashier types item name)
  //   'single'      → per-single description
  //   'bulk_single' → quick mode: only enter total qty (e.g. customer
  //                   sells us 20 cards). Description auto-fills as
  //                   "Bulk buy: N cards"; storefront_sales row is the
  //                   same as a regular single_manual buy, so Cards Scan
  //                   intake later is on a parallel track that doesn't
  //                   touch the singles inventory table from here.
  const openManualLine = (subKind /* 'slab' | 'single' | 'bulk_single' | 'not_in_system' */) => {
    // 'not_in_system' (Gary 2026-08-21): SALE-side manual card. The card is
    // physically at the counter with a price sticker but has no row anywhere
    // (nine label batches proved this happens; Luna sold one for $20 cash
    // with nowhere to record it). Cashier types name + number + price; the
    // sale row carries a greppable pending-reconcile marker so the money is
    // never lost while the card's identity gets booked properly later.
    if (subKind === 'not_in_system') {
      setManualLineDraft({
        subKind: 'single', bulk: false, notInSystem: true,
        description: '', cardName: '', cardNumber: '', price: '',
        quantity: 1,
      })
      return
    }
    const isBulk = subKind === 'bulk_single'
    setManualLineDraft({
      subKind: isBulk ? 'single' : subKind,
      bulk: isBulk,
      description: '',
      quantity: 1,
    })
  }
  const saveManualLine = ({ stayOpen = false } = {}) => {
    const draft = manualLineDraft
    if (!draft) return
    const qty = Math.max(1, parseInt(draft.quantity) || 1)
    if (draft.notInSystem) {
      // '|' and '=' are the reconcile marker's field delimiters. Strip them
      // HERE, not just in the writer — the raw name is also embedded in the
      // line's description, which precedes the marker in the sale notes, so
      // an unsanitized "A | name=X" there could forge a field (Codex 8/21 r2).
      const clean = (s) => (s || '').trim().replace(/[|=]/g, '/')
      const name = clean(draft.cardName)
      const number = clean(draft.cardNumber)
      const price = Number(draft.price)
      if (!name) { addToast('Card name is required', 'error'); return }
      // The whole point is capturing the money — a 0 here would record a
      // giveaway that looks like a sale nobody priced.
      if (!Number.isFinite(price) || price <= 0) { addToast('Enter what it sold for (must be > 0)', 'error'); return }
      const desc = `Not in system: ${name}${number ? ` #${number}` : ''}`
      const key = `single_manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setCart(prev => [
        ...prev,
        {
          // qty is pinned to 1: one typed identity = one physical card. Two
          // copies = two lines, each with its own reconcile marker (Codex
          // 8/21: an editable qty would double the money in per-line mode
          // while the marker still names a single card).
          kind: 'single_manual', key, description: desc, quantity: 1,
          notInSystem: true, card_name: name, card_number: number || null,
          // price drives per-line mode directly. our_price doubles as the
          // "Our:" reference (the sticker price IS our asking price, not a
          // fake system match) and as this line's weight when total-mode
          // distribution runs in reference-weighted form — which it only
          // does when EVERY cart line has an our_price; mixed carts fall
          // back to equal-per-unit, and the row's sale_price is then a
          // distributed share. That is why sold_for exists: the number the
          // cashier typed goes into the reconcile marker verbatim, whatever
          // the distribution does. It follows per-line price edits (see the
          // updateLine call in the price input).
          price, our_price: price, sold_for: price,
        },
      ])
      addToast(`Added: ${desc} — $${price.toFixed(2)}`, 'success')
      if (stayOpen) {
        setManualLineDraft({ subKind: 'single', bulk: false, notInSystem: true, description: '', cardName: '', cardNumber: '', price: '', quantity: 1 })
      } else {
        setManualLineDraft(null)
      }
      return
    }
    let desc
    if (draft.bulk) {
      // Bulk buy — description is auto-derived from qty. Cashier just
      // entered the count; the actual card identities get captured later
      // by Cards Scan against the photo in Lark.
      desc = `Bulk buy: ${qty} card${qty === 1 ? '' : 's'} (pending Cards Scan intake)`
    } else {
      desc = (draft.description || '').trim()
      if (!desc) { addToast('Description is required', 'error'); return }
    }
    const kind = draft.subKind === 'slab' ? 'slab_manual' : 'single_manual'
    const key = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    setCart(prev => [
      ...prev,
      { kind, key, description: desc, quantity: draft.subKind === 'slab' ? 1 : qty, our_price: null, bulk: !!draft.bulk },
    ])
    addToast(draft.bulk ? `Added: bulk buy of ${qty} cards` : `Added: ${draft.subKind} — ${desc}`, 'success')
    if (stayOpen) {
      // Reset to a fresh blank entry of the same kind so the cashier can
      // keep typing the next item without losing focus / context.
      setManualLineDraft({ subKind: draft.subKind, bulk: !!draft.bulk, description: '', quantity: 1 })
    } else {
      setManualLineDraft(null)
    }
  }

  // ---------- cart editing ----------

  const updateLine = (key, patch) => {
    setCart(prev => prev.map(l => l.key === key ? { ...l, ...patch } : l))
  }
  const removeLine = (key) => {
    setCart(prev => prev.filter(l => l.key !== key))
  }
  const clearCart = () => {
    if (cart.length === 0) return
    if (!confirm('Clear entire cart?')) return
    setCart([])
    setTradeInValue('')
  }

  // ---------- submit ----------

  const validateCart = () => {
    if (cart.length === 0) return 'Cart is empty'
    // An even trade (net cash = 0) moves no money, so no payment method needed.
    if (!paymentMethodId && netCash !== 0) return 'Pick a payment method'
    if (!saleDate) return 'Pick a date'
    if (splitPayment && splitEligible) {
      if (!paymentMethodId2) return 'Pick the second payment method (or turn off Split payment)'
      if (paymentMethodId === paymentMethodId2) return 'Split payments must use two different methods'
      if (amount2Num <= 0) return 'Second payment amount must be greater than 0'
      if (amount1Num <= 0) return 'First payment amount must be greater than 0'
      if (Math.abs(splitSum - amountDueFromCustomer) > 0.01) {
        return `Payment split ($${splitSum.toFixed(2)}) doesn't match amount due ($${amountDueFromCustomer.toFixed(2)})`
      }
    }
    // In total mode the cashier types ONE total at the bottom of the cart.
    // In per-line mode each row has its own price input that auto-sums.
    // Either way the resulting cartGross must be > 0.
    if (priceMode === 'per_line') {
      if (cartGross <= 0) return 'Enter a price > 0 on at least one cart line'
      // Reject lines with missing/zero price so the cashier doesn't ship a
      // record with sale_price=0 by accident.
      for (const line of cart) {
        const p = Number(line.price)
        if (!p || p <= 0) return 'One or more cart lines missing a price'
      }
    } else {
      const totalNum = Number(cartTotal)
      if (cartTotal === '' || cartTotal == null || isNaN(totalNum) || totalNum <= 0) {
        const label =
          transactionType === 'buy'   ? 'Total we pay'
          : transactionType === 'trade' ? 'Cart value'
          :                              'Customer pays'
        return `Enter ${label} (must be > 0)`
      }
    }
    for (const line of cart) {
      const qty = Number(line.quantity ?? 1)
      if (line.kind !== 'slab' && (!qty || qty < 1)) {
        return 'Quantity must be at least 1'
      }
      if ((line.kind === 'slab_manual' || line.kind === 'single_manual') && !(line.description || '').trim()) {
        return 'Manual line missing description'
      }
      // A not-in-system line is a SALE record. Switching the transaction to
      // Buy would route it through _buyManualLine — money OUT instead of in,
      // and the reconcile marker silently dropped (Codex 8/21).
      if (line.kind === 'single_pending' && transactionType === 'buy') {
        return 'Remove the card coming out of Inventory first: it records a sale, not a buy'
      }
      if (line.notInSystem && transactionType === 'buy') {
        return 'Remove the "not in system" card line first — it records a sale, not a buy'
      }
    }
    if (transactionType === 'trade') {
      const tv = Number(tradeInValue)
      if (tradeInValue === '' || isNaN(tv) || tv < 0) {
        return 'Trade-in value required for a trade (use 0 for "we gave them goods, they gave nothing")'
      }
    }
    return null
  }

  const handleSubmit = async () => {
    const validationErr = validateCart()
    if (validationErr) { addToast(validationErr, 'error'); return }
    setBlockers(null)   // stale reasons from the previous attempt
    setSubmitting(true)
    // Total mode: distribute the single cart total across lines so per-line
    // writers (sealed deduct / slab sold / single sold) can stamp a sensible
    // sale_price each. Reference-weighted when all lines have an our_price,
    // equal-per-unit otherwise.
    // Per-line mode: each line.price was set directly by the cashier — use
    // the cart as-is, no distribution needed.
    const distributedCart = priceMode === 'per_line'
      ? cart.map(l => ({ ...l, price: Number(l.price) || 0 }))
      : distributeCartTotal(cart, Number(cartTotal) || 0)
    // Build the payments array. Single-method: [{ method, amount: due }].
    // Split: [{ method1, amount1 }, { method2, amount2 }].
    const submittedPayments = (() => {
      if (netCash === 0) return []   // even trade — no cash moves, record no payment
      if (splitPayment && splitEligible) {
        return [
          { payment_method_id: paymentMethodId,  amount: amount1Num },
          { payment_method_id: paymentMethodId2, amount: amount2Num },
        ]
      }
      return [{ payment_method_id: paymentMethodId, amount: Math.abs(netCash) }]
    })()
    try {
      const result = await submitStorefrontTransaction({
        cart: distributedCart,
        paymentMethodId,
        payments: submittedPayments,
        cashierId: user?.id || null,
        saleDate,
        transactionType,
        tradeInValue: transactionType === 'trade' ? Number(tradeInValue) || 0 : null,
      })

      const { ok, failed, transaction_id, net_cash } = result
      const failedKeys = new Set(failed.map(f => f.line.key))
      setCart(prev => prev.filter(l => failedKeys.has(l.key)))

      if (ok.length > 0) {
        const verb = transactionType === 'trade' ? 'trade' : 'sale'
        addToast(
          `${ok.length} item${ok.length === 1 ? '' : 's'} ${verb}d${failed.length > 0 ? `, ${failed.length} failed (kept in cart)` : ''}`,
          failed.length > 0 ? 'info' : 'success'
        )
        // Lark notification (fire-and-forget)
        try {
          const lineItems = ok.map(({ line }) => {
            if (line.kind === 'sealed') {
              // Pinned AND fuzzy prices both count, and the message says when
              // any of them was fuzzy — the same contract the buy form already
              // uses ("match not verified yet").
              //
              // Pinned-only was the first version and it was too strict to be
              // useful: only 94 of the feed's 316 entries are pinned, so seven
              // out of ten sealed sales would have reported "no market price on
              // file" for a product we do have a price for. A caveat people can
              // see beats a silence they cannot.
              const mk = marketFor(line.product.id, marketPrices)
              const mkv = mk && Number(mk.market) > 0 ? Number(mk.market) : null
              return {
                kind: 'sealed',
                product_id: line.product.id,
                name: `${line.product.brand} | ${line.product.name}`,
                quantity: Number(line.quantity) || 1,
                price: Number(line.price) || 0,
                market: mkv,
                market_verified: mkv == null ? null : !!mk.pinned,
              }
            }
            if (line.kind === 'slab') {
              return {
                kind: 'slab',
                name: line.slab.item_name,
                // cert link in the Lark message → 1 click opens the grader's
                // official cert page with slab photos (Gary 2026-07-13)
                cert_number: line.slab.cert_number || null,
                grading_company: line.slab.grading_company || null,
                quantity: 1,
                price: Number(line.price) || 0,
                market: line.slab.market_price_usd != null
                  ? Number(line.slab.market_price_usd) : null,
              }
            }
            if (line.kind === 'single') {
              const rawSet = String(line.single.set?.name || '').trim()
              const cleanSet = rawSet && !/^unknown\s+set\b|sheet\s+import/i.test(rawSet) ? rawSet : ''
              const setLabel = cleanSet ? ` (${cleanSet})` : ''
              return {
                kind: 'single',
                name: `${line.single.card_name}${line.single.card_number ? ` #${line.single.card_number}` : ''}${setLabel}`,
                quantity: Number(line.quantity) || 1,
                price: Number(line.price) || 0,
                // Market value of what left the shelf, so the message can say
                // what the sale was worth rather than only what was collected.
                // null when the card has no price on file — the notification
                // reports coverage instead of quietly treating it as $0.
                market: line.single.current_market_price_usd != null
                  ? Number(line.single.current_market_price_usd) : null,
              }
            }
            if (line.kind === 'single_pending') {
              return {
                kind: 'single',
                name: `${line.source.card_name}${line.source.card_number ? ` #${line.source.card_number}` : ''}`,
                quantity: Number(line.quantity) || 1,
                price: Number(line.price) || 0,
                market: line.source?.current_market_price_usd != null
                  ? Number(line.source.current_market_price_usd) : null,
                stock_note: 'Front Store short',
              }
            }
            // Manual lines (slab_manual / single_manual) — Lark/Discord gets clean
            // card name + structured stock_note flag for reconciliation.
            if (line.notInSystem) {
              return {
                kind: line.kind,
                name: `${line.card_name || line.description}${line.card_number ? ` #${line.card_number}` : ''}`,
                quantity: Number(line.quantity) || 1,
                price: Number(line.price) || 0,
                stock_note: 'Not in system',
              }
            }
            return {
              kind: line.kind,
              name: line.description || '(no description)',
              quantity: Number(line.quantity) || 1,
              price: Number(line.price) || 0,
            }
          })
          const gross = lineItems.reduce((s, it) => s + (it.price * it.quantity), 0)
          // For Lark, pass either the single method name OR a split[] so
          // the message can render "Cash $30 + Store Credit $60" naturally.
          const paymentName = paymentMethods.find(p => p.id === paymentMethodId)?.name || 'Unknown'
          const splitForLark = (splitPayment && splitEligible && paymentMethodId2)
            ? submittedPayments.map(p => ({
                method: paymentMethods.find(m => m.id === p.payment_method_id)?.name || 'Unknown',
                amount: p.amount,
              }))
            : null
          fetch('/api/lark-notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'storefront_transaction',
              transaction_id,
              transaction_type: transactionType,
              payment_method: paymentName,
              payment_split: splitForLark,
              date: saleDate,
              items: lineItems,
              total: gross,
              total_units: lineItems.reduce((s, it) => s + it.quantity, 0),
              trade_in_value: transactionType === 'trade' ? (Number(tradeInValue) || 0) : null,
              net_cash,
            }),
          }).catch(err => console.error('[lark-notify] storefront_transaction failed:', err))
        } catch (err) {
          console.error('[StorefrontSale] failed to build Lark payload:', err)
        }
        // Refresh today's summary widget so the cashier sees the update.
        loadSummary()
        // Reset trade-in input + split-payment state when the cart fully cleared
        if (cart.length === ok.length) {
          setTradeInValue('')
          setCartTotal('')
          setSplitPayment(false)
          setPaymentMethodId2('')
          setSplitAmount2('')
        }
      }

      if (failed.length > 0) {
        for (const f of failed) addToast(`Line failed: ${f.error}`, 'error')
      }
      // Charged more than we managed to record. The preflight above makes
      // this rare (it can only happen on a mid-write fault now), but it is
      // the exact condition that silently cost $1,081 across five July
      // sales — so it gets a banner that stays on screen, not a toast that
      // scrolls away while the next customer is served.
      if ((result.shortfall || 0) > 0.01) {
        setShortfall({
          transaction_id: result.transaction_id,
          charged: result.gross_value,
          recorded: result.recorded_value,
          missing: result.shortfall,
          failed: failed.map(f => ({
            name: f.line?.single?.card_name || f.line?.slab?.item_name
                  || f.line?.product?.name || f.line?.description || 'item',
            error: f.error,
          })),
        })
      }
    } catch (err) {
      console.error('[StorefrontSale] submit threw:', err)
      if (err.blockers?.length) {
        // Rejected before anything was written — show every reason at once
        // so the cashier can fix the cart while the customer is still here.
        setBlockers(err.blockers)
      } else {
        addToast(`Submit failed: ${err.message || err}`, 'error')
      }
    } finally {
      setSubmitting(false)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  // Submit-button caption captures the most useful number for the cashier
  // at-a-glance: how much money is changing hands and which direction.
  const submitLabel = (() => {
    if (transactionType === 'sale') return `Complete Sale (${fmtUsd(cartGross)})`
    if (transactionType === 'buy')  return `Complete Buy (we pay ${fmtUsd(cartGross)})`
    if (netCash > 0) return `Complete Trade (customer pays ${fmtUsd(netCash)})`
    if (netCash < 0) return `Complete Trade (we pay ${fmtUsd(Math.abs(netCash))})`
    return 'Complete Trade (even)'
  })()

  return (
    <div className="fade-in">
      <ToastContainer toasts={toasts} removeToast={removeToast} />

      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-white flex items-center gap-3">
          <ShoppingCart className="text-vault-gold" />
          Storefront Sale
        </h1>
        <p className="text-gray-400 mt-1">
          Scan any UPC, slab cert#, or single TCG ID. Sale or Trade — net cash either way.
        </p>
      </div>

      {/* Sales-data summary widget — Day / Week / Month / Custom */}
      <DailySummaryCard
        summary={summary}
        loading={summaryLoading}
        range={sumRange}
        onRangeChange={setSumRange}
        onEditTransaction={(txn) => setEditTxn(txn)}
        onRefresh={() => loadSummary()}
      />

      {/* Cash drawer audit — big, obvious full-width button so morning/
          evening staff can't miss it (boss directive 2026-06-17). */}
      <button
        type="button"
        onClick={() => setCashCountOpen(true)}
        className="w-full mb-4 px-5 py-4 rounded-xl border-2 border-emerald-500/60 bg-emerald-500/10 hover:bg-emerald-500/20 transition flex items-center justify-center gap-3 text-emerald-200 font-semibold text-lg shadow-lg"
        title="Count the cash drawer and check it against the system"
      >
        <span className="text-2xl">💵</span>
        Count Cash Drawer
        <span className="text-sm font-normal text-emerald-300/70">(morning &amp; evening)</span>
      </button>

      <Instructions>
        <div className="space-y-2 text-gray-300 text-sm">
          <p>
            <span className="text-vault-gold font-medium">Scan-first POS</span>: scanner gun fills the box automatically. One trigger-pull adds the item to the cart.
          </p>
          <ul className="list-disc list-inside space-y-1 ml-2">
            <li>📦 Sealed box / pack → UPC barcode</li>
            <li>💎 Graded slab → cert#</li>
            <li>🎴 Raw single → TCG ID</li>
          </ul>
          <p className="text-xs text-gray-500">
            Trade mode: customer brings items + maybe extra cash. Enter the value of what they brought; net cash auto-computes (signed). Items they brought aren't added to inventory here — intake those via Cards Scan if needed.
          </p>
        </div>
      </Instructions>

      {/* Header row: date + payment method (cashier hidden) */}
      <div className="card mb-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">Date</label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  // Shift saleDate by N days. Parse as local YYYY-MM-DD to
                  // avoid UTC drift (new Date('YYYY-MM-DD') is parsed as UTC
                  // midnight, which can land you on the previous day in PT).
                  const [y, m, d] = saleDate.split('-').map(Number)
                  const dt = new Date(y, m - 1, d)
                  dt.setDate(dt.getDate() - 1)
                  setSaleDate(dt.toLocaleDateString('en-CA'))
                }}
                disabled={submitting}
                className="px-2 py-1.5 text-sm border border-vault-border rounded hover:bg-vault-darker disabled:opacity-50"
                title="Previous day"
              >◀</button>
              <input
                type="date"
                value={saleDate}
                onChange={(e) => setSaleDate(e.target.value)}
                disabled={submitting}
                className="flex-1"
              />
              <button
                type="button"
                onClick={() => {
                  const [y, m, d] = saleDate.split('-').map(Number)
                  const dt = new Date(y, m - 1, d)
                  dt.setDate(dt.getDate() + 1)
                  setSaleDate(dt.toLocaleDateString('en-CA'))
                }}
                disabled={submitting || saleDate >= today()}
                className="px-2 py-1.5 text-sm border border-vault-border rounded hover:bg-vault-darker disabled:opacity-50"
                title="Next day"
              >▶</button>
              <button
                type="button"
                onClick={() => setSaleDate(today())}
                disabled={submitting || saleDate === today()}
                className="px-2 py-1.5 text-xs border border-vault-gold/40 text-vault-gold rounded hover:bg-vault-gold/10 disabled:opacity-50"
                title="Jump to today"
              >Today</button>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              <CreditCard size={14} className="inline mr-1" /> Payment Method <span className="text-red-400">*</span>
            </label>
            {!splitPayment ? (
              <select
                value={paymentMethodId}
                onChange={(e) => setPaymentMethodId(e.target.value)}
                disabled={submitting}
                className={!paymentMethodId ? 'border-red-500/50' : ''}
              >
                <option value="">— pick —</option>
                {paymentMethods.map(pm => (
                  <option key={pm.id} value={pm.id}>{pm.name}</option>
                ))}
              </select>
            ) : (
              // Split-payment UI: two side-by-side rows. The first row's
              // amount is auto-computed (due − second amount); cashier
              // only types the second number. Visual cue if the methods
              // collide or the math doesn't add up.
              <div className="space-y-2">
                <div className="grid grid-cols-5 gap-2 items-center">
                  <select
                    value={paymentMethodId}
                    onChange={(e) => setPaymentMethodId(e.target.value)}
                    disabled={submitting}
                    className={`col-span-3 ${!paymentMethodId || splitMethodsClash ? 'border-red-500/50' : ''}`}
                  >
                    <option value="">— pick method 1 —</option>
                    {paymentMethods.map(pm => (
                      <option key={pm.id} value={pm.id}>{pm.name}</option>
                    ))}
                  </select>
                  <div className="col-span-2 px-3 py-2 bg-vault-darker/50 border border-vault-border rounded-md text-right text-white text-sm font-mono">
                    ${amount1Num.toFixed(2)}
                  </div>
                </div>
                <div className="grid grid-cols-5 gap-2 items-center">
                  <select
                    value={paymentMethodId2}
                    onChange={(e) => setPaymentMethodId2(e.target.value)}
                    disabled={submitting}
                    className={`col-span-3 ${!paymentMethodId2 || splitMethodsClash ? 'border-red-500/50' : ''}`}
                  >
                    <option value="">— pick method 2 —</option>
                    {paymentMethods.map(pm => (
                      <option key={pm.id} value={pm.id}>{pm.name}</option>
                    ))}
                  </select>
                  <div className="col-span-2 relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={splitAmount2}
                      onChange={(e) => setSplitAmount2(e.target.value)}
                      disabled={submitting}
                      placeholder="0.00"
                      className="w-full pl-5 pr-2 py-2 text-right font-mono"
                    />
                  </div>
                </div>
                <div className={`text-xs ${splitMismatch || splitMethodsClash ? 'text-red-400' : 'text-gray-500'}`}>
                  {splitMethodsClash
                    ? 'Pick two different payment methods'
                    : splitMismatch
                      ? `Paid $${splitSum.toFixed(2)} / Due $${amountDueFromCustomer.toFixed(2)}`
                      : `Paid $${splitSum.toFixed(2)} / Due $${amountDueFromCustomer.toFixed(2)} ✓`}
                </div>
              </div>
            )}
            {/* Split toggle — only available when customer pays us. Hidden
                for Buy and Trade-where-we-pay-customer (no money coming in). */}
            {splitEligible && (
              <label className="flex items-center gap-2 mt-2 text-xs text-gray-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={splitPayment}
                  onChange={(e) => {
                    setSplitPayment(e.target.checked)
                    if (!e.target.checked) {
                      setPaymentMethodId2('')
                      setSplitAmount2('')
                    }
                  }}
                  disabled={submitting}
                  className="cursor-pointer"
                />
                Split payment (e.g. half cash + half store credit)
              </label>
            )}
          </div>
        </div>
      </div>

      {/* Scan input */}
      <div className="card mb-4">
        <form onSubmit={handleScan} className="bg-vault-darker/40 border border-vault-border rounded-lg p-3 space-y-2">
          <div className="flex items-center gap-2">
            <ScanLine size={20} className="text-vault-gold flex-shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              disabled={scanning || submitting}
              placeholder="Scan UPC, slab cert#, or single TCG ID…"
              autoComplete="off"
              spellCheck={false}
              inputMode="numeric"
              className="flex-1 px-3 py-2 bg-vault-darker border border-vault-border rounded-md text-white text-base focus:outline-none focus:border-vault-gold disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={scanning || submitting || !scanValue.trim()}
              className="px-4 py-2 bg-vault-gold/20 border border-vault-gold/40 text-vault-gold rounded-md text-sm hover:bg-vault-gold/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {scanning ? <Loader2 size={14} className="animate-spin" /> : 'Add'}
            </button>
          </div>
          <div className="text-[11px] text-gray-500">
            Auto-detects: UPC → sealed, cert# → slab, TCG ID → single.
          </div>
        </form>

        {unknownCode && (
          <div className="mt-3 p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg flex items-start gap-3">
            <AlertTriangle size={18} className="text-amber-300 flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-sm">
              <div className="text-amber-200">
                <code className="bg-vault-darker px-1.5 py-0.5 rounded text-vault-gold">{unknownCode}</code> — not in system.
              </div>
              <div className="text-xs text-gray-300 mt-1">
                📦 Sealed → register UPC on <a href="/product-barcodes" target="_blank" rel="noreferrer" className="text-blue-400 hover:text-blue-300 underline">Product Barcodes</a>.
                {' '}💎 Slab / 🎴 Single → ask the storefront team to intake it first.
              </div>
              {/* 12/13 digits = a UPC/EAN, i.e. a SEALED product with an
                  unregistered barcode. Selling a box through the card path
                  would skip its inventory decrement and hand the reconcile
                  queue a "card" that is a box — so for UPC-shaped codes the
                  registration hint above is the only path offered. */}
              {transactionType !== 'buy' && !/^\d{12,13}$/.test(unknownCode) && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => { setUnknownCode(null); openManualLine('not_in_system') }}
                  className="mt-2 text-xs px-2.5 py-1 border border-blue-500/40 text-blue-300 rounded hover:bg-blue-500/10 disabled:opacity-50"
                >
                  🎴 Selling it right now? Record it manually (name + number + price)
                </button>
              )}
            </div>
            <button onClick={() => setUnknownCode(null)} className="p-1 text-gray-400 hover:text-white">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Checkout refused — NOTHING was written. Every reason is listed so
            the cart can be fixed in one pass while the customer waits. */}
        {blockers?.length > 0 && (
          <div className="mt-3 p-3 bg-amber-500/10 border border-amber-500/40 rounded-lg flex items-start gap-3">
            <AlertTriangle size={18} className="text-amber-300 flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-sm">
              <div className="text-amber-200 font-semibold">
                Nothing was recorded — {blockers.length} item{blockers.length === 1 ? '' : 's'} can’t be sold right now.
              </div>
              <ul className="mt-1.5 space-y-1 text-xs text-gray-200">
                {blockers.map((b, i) => (
                  <li key={b.key || i}>
                    <span className="text-white">{b.name}</span> — {b.reason}
                    {b.fixable === 'sold_override' && (
                      <span className="text-gray-400"> · re-scan the card and confirm the prompt to sell it anyway</span>
                    )}
                    {b.fixable === 'lower_qty' && (
                      <span className="text-gray-400"> · lower the quantity on this line, then scan the extra copies again: they will wait for John or Gary</span>
                    )}
                    {b.fixable === 'stock_adjust' && (
                      <span className="text-gray-400"> · scan the extra copies and confirm the prompt to correct stock</span>
                    )}
                    {b.fixable === 'move_stock' && (
                      <span className="text-gray-400"> · record a Move into Front Store or Master first — the register can only sell from those two</span>
                    )}
                  </li>
                ))}
              </ul>
              <div className="text-[11px] text-gray-400 mt-1.5">
                Nothing was charged and nothing was deducted. Fix these lines, then press Complete again.
              </div>
            </div>
            <button onClick={() => setBlockers(null)} className="p-1 text-gray-400 hover:text-white">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Charged more than we recorded. Sticky on purpose — this is the
            failure that used to be invisible. */}
        {shortfall && (
          <div className="mt-3 p-3 bg-red-500/15 border border-red-500/50 rounded-lg flex items-start gap-3">
            <AlertTriangle size={18} className="text-red-300 flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-sm">
              <div className="text-red-200 font-semibold">
                {fmtUsd(shortfall.missing)} charged but NOT recorded — tell a manager before the next sale.
              </div>
              <div className="text-xs text-gray-200 mt-1">
                Charged {fmtUsd(shortfall.charged)}, recorded {fmtUsd(shortfall.recorded)} of items.
                {' '}Transaction <code className="bg-vault-darker px-1 rounded text-vault-gold">{shortfall.transaction_id}</code>.
              </div>
              {shortfall.failed.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-xs text-gray-300">
                  {shortfall.failed.map((f, i) => (
                    <li key={i}><span className="text-white">{f.name}</span> — {f.error}</li>
                  ))}
                </ul>
              )}
              <div className="text-[11px] text-gray-400 mt-1.5">
                The money is in the drawer and is recorded. The items above are not — their stock was never deducted.
              </div>
            </div>
            <button onClick={() => setShortfall(null)} className="p-1 text-gray-400 hover:text-white">
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Manual entry — fallback for items without a barcode / cert# / TCG ID.
          Same downstream code path as scanning: clicking a result feeds the
          existing add-to-cart handlers. Sealed → storefront/inventory, single
          + slab → cards inventory. Singles/Slabs disabled in Buy mode (use
          the existing "Add Manual Line" button instead, which records the
          buy without trying to look up an existing record). */}
      <ManualEntrySection
        transactionType={transactionType}
        onPickSealed={(result) => addOrIncrementSealed(result)}
        onPickSingle={(single) => addOrIncrementSingle(single)}
        onPickSlab={(slab) => addSlab(slab)}
        disabled={submitting}
      />

      {/* Cart with Sale/Trade tabs */}
      <div className="card mb-4">
        {/* Type tabs */}
        <div className="flex items-center gap-2 mb-3">
          <div className="inline-flex rounded-lg border border-vault-border p-0.5 bg-vault-darker/40">
            <button
              type="button"
              onClick={() => { setTransactionType('sale'); setTradeInValue('') }}
              disabled={submitting}
              className={`px-4 py-1.5 text-sm rounded-md transition flex items-center gap-2 ${
                transactionType === 'sale'
                  ? 'bg-vault-gold text-vault-dark font-semibold'
                  : 'text-gray-400 hover:text-white'
              }`}
            >
              Sale
            </button>
            <button
              type="button"
              onClick={() => setTransactionType('trade')}
              disabled={submitting}
              className={`px-4 py-1.5 text-sm rounded-md transition flex items-center gap-2 ${
                transactionType === 'trade'
                  ? 'bg-vault-gold text-vault-dark font-semibold'
                  : 'text-gray-400 hover:text-white'
              }`}
            >
              Trade
            </button>
            <button
              type="button"
              onClick={() => { setTransactionType('buy'); setTradeInValue('') }}
              disabled={submitting}
              className={`px-4 py-1.5 text-sm rounded-md transition flex items-center gap-2 ${
                transactionType === 'buy'
                  ? 'bg-vault-gold text-vault-dark font-semibold'
                  : 'text-gray-400 hover:text-white'
              }`}
            >
              Buy
            </button>
          </div>

          {/* Buy mode only: manual-line button — slabs/singles entered by
              hand here, since they aren't in our cards inventory yet. */}
          {transactionType === 'buy' && (
            <>
              <button
                type="button"
                onClick={() => openManualLine('slab')}
                disabled={submitting}
                className="text-xs px-2.5 py-1 border border-emerald-500/40 text-emerald-300 rounded hover:bg-emerald-500/10 disabled:opacity-50"
              >
                + Slab (manual)
              </button>
              <button
                type="button"
                onClick={() => openManualLine('single')}
                disabled={submitting}
                className="text-xs px-2.5 py-1 border border-blue-500/40 text-blue-300 rounded hover:bg-blue-500/10 disabled:opacity-50"
              >
                + Single (manual)
              </button>
              {/* Bulk Buy — for many-card purchases where typing each name
                  is unrealistic. Cashier just enters qty; Cards Scan team
                  intakes the cards later off the Lark photo. Doesn't touch
                  the singles inventory table, parallel track. */}
              <button
                type="button"
                onClick={() => openManualLine('bulk_single')}
                disabled={submitting}
                className="text-xs px-2.5 py-1 border border-purple-500/40 text-purple-300 rounded hover:bg-purple-500/10 disabled:opacity-50"
                title="Many cards at once — just enter total count"
              >
                + Bulk Buy
              </button>
            </>
          )}

          {/* Sale/trade: the card is physically here with a sticker but has
              no row anywhere (un-intaken batch, lost row). Record the sale
              with typed name + number so the money is captured now and the
              identity can be reconciled later — the alternative is a chat
              message and $0 recorded (Luna, 2026-08-21). */}
          {transactionType !== 'buy' && (
            <button
              type="button"
              onClick={() => openManualLine('not_in_system')}
              disabled={submitting}
              className="text-xs px-2.5 py-1 border border-blue-500/40 text-blue-300 rounded hover:bg-blue-500/10 disabled:opacity-50"
              title="Card has a sticker but the scan finds nothing — type name + number + price"
            >
              + Card not in system
            </button>
          )}

          <div className="flex-1" />

          <h2 className="font-display text-lg font-semibold text-white">
            Cart {cart.length > 0 && (
              <span className="text-sm font-normal text-gray-400 ml-1">
                ({cart.length} {cart.length === 1 ? 'line' : 'lines'} · {cartTotalUnits} units)
              </span>
            )}
          </h2>

          {cart.length > 0 && (
            <button
              type="button"
              onClick={clearCart}
              disabled={submitting}
              className="text-xs text-gray-400 hover:text-red-400 disabled:opacity-50"
            >
              Clear cart
            </button>
          )}
        </div>

        {/* Price-mode toggle — defaults to whatever this terminal used last.
            Total = single grand-total input (legacy). Per-line = each row
            gets its own price input (staff request 2026-06-04). */}
        {cart.length > 0 && (
          <div className="flex justify-end mb-2">
            <div className="inline-flex rounded-lg border border-vault-border p-0.5 bg-vault-darker/40 text-xs">
              <button
                type="button"
                onClick={() => setPriceMode('total')}
                disabled={submitting}
                className={`px-3 py-1 rounded-md transition ${
                  priceMode === 'total'
                    ? 'bg-vault-gold text-vault-dark font-semibold'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Total only
              </button>
              <button
                type="button"
                onClick={() => setPriceMode('per_line')}
                disabled={submitting}
                className={`px-3 py-1 rounded-md transition ${
                  priceMode === 'per_line'
                    ? 'bg-vault-gold text-vault-dark font-semibold'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Per-line price
              </button>
            </div>
          </div>
        )}

        {cart.length === 0 ? (
          <p className="text-center py-12 text-gray-500 text-sm">
            Cart is empty. Scan an item above to start.
          </p>
        ) : (
          <div className="space-y-2">
            {cart.map(line => (
              <CartRow
                key={line.key}
                line={line}
                onUpdate={(patch) => updateLine(line.key, patch)}
                onRemove={() => removeLine(line.key)}
                disabled={submitting}
                priceMode={priceMode}
              />
            ))}

            {/* Cart total (single required input) + trade-in / net cash math */}
            <div className="pt-3 mt-3 border-t border-vault-border space-y-2">
              <div className="flex justify-between items-center gap-3">
                <label className="flex flex-col text-sm text-gray-300">
                  <span className="flex items-center gap-2">
                    {transactionType === 'buy' ? 'Total we pay' :
                     transactionType === 'trade' ? 'Cart value (items going to customer)' :
                     'Customer pays'}
                    {' '}<span className="text-red-400">*</span>
                  </span>
                  {cartReferenceTotal > 0 && (
                    <span className="text-[11px] text-gray-500 mt-0.5">
                      Reference (sum of our prices): {fmtUsd(cartReferenceTotal)}
                    </span>
                  )}
                  {priceMode === 'per_line' && (
                    <span className="text-[11px] text-vault-gold/80 mt-0.5">
                      auto-sum from per-line prices
                    </span>
                  )}
                </label>
                <div className="relative">
                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                  {priceMode === 'per_line' ? (
                    <div className={`w-36 text-right pl-5 pr-2 py-2 font-mono rounded border bg-vault-darker/40 ${
                      perLineTotal > 0 ? 'border-vault-gold/40 text-vault-gold' : 'border-red-500/50 text-gray-500'
                    }`}>
                      {perLineTotal.toFixed(2)}
                    </div>
                  ) : (
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cartTotal}
                      onChange={(e) => setCartTotal(e.target.value)}
                      placeholder="0.00"
                      disabled={submitting}
                      className={`w-36 text-right pl-5 font-mono ${
                        cartTotal === '' || cartTotal == null || Number(cartTotal) <= 0 ? 'border-red-500/50' : ''
                      }`}
                    />
                  )}
                </div>
              </div>

              {transactionType === 'trade' && (
                <>
                  <div className="flex justify-between items-center text-sm text-gray-300">
                    <label className="flex items-center gap-2">
                      Trade-in value <span className="text-red-400">*</span>
                      <span className="text-xs text-gray-500">(value of what customer brought)</span>
                    </label>
                    <div className="relative">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={tradeInValue}
                        onChange={(e) => setTradeInValue(e.target.value)}
                        placeholder="0.00"
                        disabled={submitting}
                        className={`w-36 text-right pl-5 font-mono ${
                          tradeInValue === '' || tradeInValue == null ? 'border-red-500/50' : ''
                        }`}
                      />
                    </div>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-vault-border/50">
                    <span className="text-sm text-gray-300">
                      Net {selectedPaymentName
                        ? <span className="text-gray-400">· {selectedPaymentName}</span>
                        : 'cash'}
                    </span>
                    <span className={`text-xl font-bold ${
                      netCash > 0 ? 'text-emerald-300' : netCash < 0 ? 'text-red-300' : 'text-gray-300'
                    }`}>
                      {fmtUsd(netCash)}
                      {netCash > 0 && <span className="text-xs text-gray-400 ml-2">(customer pays us{selectedPaymentName ? ` via ${selectedPaymentName}` : ''})</span>}
                      {netCash < 0 && <span className="text-xs text-gray-400 ml-2">(we pay customer{selectedPaymentName ? ` via ${selectedPaymentName}` : ''})</span>}
                      {netCash === 0 && <span className="text-xs text-gray-400 ml-2">(even trade)</span>}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Submit */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleSubmit}
          disabled={
            submitting
            || cart.length === 0
            || !paymentMethodId
            || cartGross <= 0
            || (splitPayment && splitEligible && (splitMismatch || splitMethodsClash || !paymentMethodId2))
          }
          className="btn btn-primary px-6 py-3 text-base"
        >
          {submitting
            ? <><Loader2 size={18} className="animate-spin" /> Processing…</>
            : <><Save size={18} /> {submitLabel}</>
          }
        </button>
      </div>

      {/* Manual buy-line modal (Buy mode only) */}
      {manualLineDraft && (
        <ManualLineModal
          draft={manualLineDraft}
          onChange={(patch) => setManualLineDraft(d => ({ ...d, ...patch }))}
          onSave={(opts) => saveManualLine(opts)}
          onCancel={() => setManualLineDraft(null)}
        />
      )}

      {editTxn && (
        <EditTransactionModal
          txn={editTxn}
          paymentMethods={paymentMethods}
          onClose={() => setEditTxn(null)}
          onSaved={() => {
            setEditTxn(null)
            loadSummary()
          }}
          addToast={addToast}
        />
      )}

      {cashCountOpen && (
        <CashCountModal
          user={user}
          onClose={() => setCashCountOpen(false)}
          addToast={addToast}
        />
      )}
    </div>
  )
}

// ============================================================================
// CashCountModal — twice-daily cash-drawer audit. BLIND COUNT (Gary 2026-07-11):
// staff enter their physical count WITHOUT seeing the system-expected balance
// (a visible target makes "matches" self-fulfilling — same principle as the
// blind stream counts). The GET uses ?blind=1 so the amount never even reaches
// the browser; the POST computes the diff server-side and reveals the result
// after submit (toast + Lark to the Storefront group, unchanged).
// ============================================================================
function CashCountModal({ user, onClose, addToast }) {
  const guessPeriod = () => {
    // PT hour → morning before 14:00, evening after
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hour12: false }).format(new Date()))
    return h < 14 ? 'morning' : 'evening'
  }
  const [loading, setLoading] = useState(true)
  const [info, setInfo] = useState(null)      // blind: { ok, baseline } only — no amounts
  const [period, setPeriod] = useState(guessPeriod())
  const [counted, setCounted] = useState('')
  const [removed, setRemoved] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch('/api/cash-count?blind=1')   // blind: no expected amount reaches the browser
        const d = await r.json()
        if (cancelled) return
        if (d.outcome === 'not_migrated') { setErr('Cash audit not enabled yet — run scripts/add_cash_counts.sql in Supabase.'); setInfo(null) }
        else setInfo(d)
      } catch (e) { if (!cancelled) setErr(e.message || 'Failed to load') }
      finally { if (!cancelled) setLoading(false) }
    })()
    return () => { cancelled = true }
  }, [])

  const money = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const countedNum = counted === '' ? null : Number(counted)

  const submit = async () => {
    if (countedNum == null || !Number.isFinite(countedNum)) { addToast('Enter the counted amount', 'error'); return }
    setSubmitting(true)
    try {
      const r = await fetch('/api/cash-count', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          period, counted_amount: countedNum,
          cash_removed_usd: removed === '' ? 0 : Number(removed),
          counted_by_id: user?.id || null, counted_by_name: user?.name || null,
          notes: notes || null,
        }),
      })
      const d = await r.json()
      if (!r.ok || d.ok === false) { addToast(d.error || 'Failed to record count', 'error'); setSubmitting(false); return }
      if (d.baseline) addToast(`Baseline cash count set: ${money(countedNum)}`, 'success')
      else if (d.matches) addToast(`✅ Cash matches (expected ${money(d.expected)})`, 'success')
      else addToast(`⚠️ Off by ${money(Math.abs(d.difference))} — sent to group`, 'info')
      onClose()
    } catch (e) {
      addToast(e.message || 'Failed to record count', 'error')
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-vault-surface border border-emerald-500/40 rounded-xl max-w-md w-full p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold text-base text-white mb-1">💵 Cash drawer count</h3>
        <p className="text-xs text-gray-500 mb-4">Count the drawer, the system checks it, and the result goes to the Storefront group.</p>

        {loading && <div className="text-sm text-gray-400 py-6 text-center">Loading…</div>}
        {err && <div className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/40 rounded p-3 mb-3">{err}</div>}

        {!loading && info && (
          <>
            {/* period toggle */}
            <div className="inline-flex rounded-lg border border-vault-border p-0.5 bg-vault-darker/40 mb-4">
              {['morning', 'evening'].map(p => (
                <button key={p} type="button" onClick={() => setPeriod(p)}
                  className={`px-4 py-1.5 text-sm rounded-md capitalize ${period === p ? 'bg-vault-gold text-vault-dark font-semibold' : 'text-gray-400 hover:text-white'}`}>
                  {p}
                </button>
              ))}
            </div>

            {/* blind-count note — the expected balance is deliberately NOT shown */}
            <div className="bg-vault-darker/40 border border-vault-border rounded-lg p-3 mb-3 text-sm">
              {info.baseline ? (
                <div className="text-cyan-300">First count — no prior balance. This sets the baseline; future counts compare to it.</div>
              ) : (
                <div className="text-gray-400 space-y-0.5">
                  <div>💵 Please count and enter today's cash amount.</div>
                  <div>本日のレジ現金を数えて入力してください。</div>
                  <div>请清点并输入今天的现金金额。</div>
                </div>
              )}
            </div>

            {/* counted amount */}
            <label className="block text-xs text-gray-400 mb-1">Counted in drawer <span className="text-red-400">*</span></label>
            <input type="number" inputMode="decimal" step="0.01" autoFocus value={counted}
              onChange={(e) => setCounted(e.target.value)} placeholder="0.00" className="w-full mb-3" />

            {/* optional removed + notes */}
            <label className="block text-xs text-gray-400 mb-1">Cash removed now <span className="text-gray-600">(handed to owner / deposited — optional)</span></label>
            <input type="number" inputMode="decimal" step="0.01" value={removed}
              onChange={(e) => setRemoved(e.target.value)} placeholder="0.00" className="w-full mb-2 max-w-[10rem]" />

            <label className="block text-xs text-gray-400 mb-1">Notes <span className="text-gray-600">(optional)</span></label>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. found a $20 under the tray" className="w-full mb-4" />

            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="px-3 py-2 text-sm text-gray-300 hover:text-white">Cancel</button>
              <button type="button" onClick={submit} disabled={submitting || countedNum == null}
                className="px-4 py-2 text-sm bg-emerald-500/20 border border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/30 rounded-lg disabled:opacity-50">
                {submitting ? 'Recording…' : 'Record & send to group'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// ManualLineModal — used in Buy mode to add a slab / single without an
// existing card record. Cashier types description + qty + price. We don't
// auto-create slabs/singles rows — that's a separate Cards Scan intake.
// ============================================================================
function ManualLineModal({ draft, onChange, onSave, onCancel }) {
  if (!draft) return null
  const isSlab = draft.subKind === 'slab'
  const isBulk = !!draft.bulk
  const isNotInSystem = !!draft.notInSystem
  if (isNotInSystem) {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        onClick={onCancel}
      >
        <form
          onSubmit={(e) => { e.preventDefault(); onSave({ stayOpen: true }) }}
          className="bg-vault-surface border border-vault-gold/40 rounded-xl max-w-md w-full p-5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 mb-3">
            <Layers size={18} className="text-blue-300" />
            <h3 className="font-semibold text-base text-white">Card not in system — record the sale</h3>
          </div>
          <p className="text-xs text-gray-500 mb-3">
            Copy the name + number straight off the price sticker. This goes
            into the cart — the sale is recorded when you press Complete Sale,
            and the back office matches the card up later. Inventory is not
            touched.
          </p>

          <label className="block text-xs text-gray-400 mb-1">
            Card name <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            value={draft.cardName}
            onChange={(e) => onChange({ cardName: e.target.value })}
            placeholder="e.g. Eevee"
            autoFocus
            className="w-full mb-3"
          />

          <div className="grid grid-cols-2 gap-3 mb-3">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Card number</label>
              <input
                type="text"
                value={draft.cardNumber}
                onChange={(e) => onChange({ cardNumber: e.target.value })}
                placeholder="e.g. 101/149"
                className="w-full"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">
                Sold for $ <span className="text-red-400">*</span>
              </label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={draft.price}
                onChange={(e) => onChange({ price: e.target.value })}
                placeholder="20.00"
                className="w-full"
              />
            </div>
          </div>

          <div className="flex justify-between items-center gap-2 mt-4">
            <button type="button" onClick={onCancel} className="px-3 py-2 text-sm text-gray-300 hover:text-white">
              Cancel
            </button>
            <div className="flex gap-2">
              {/* Enter = Add & next: a stack of unscannable cards is the
                  common case now that qty is pinned to one line per card. */}
              <button
                type="submit"
                className="px-3 py-2 text-sm border border-vault-border text-gray-200 hover:bg-vault-darker rounded-lg"
                title="Or press Enter"
              >
                Add &amp; next
              </button>
              <button
                type="button"
                onClick={() => onSave({ stayOpen: false })}
                className="px-3 py-2 text-sm bg-vault-gold/20 border border-vault-gold/60 text-vault-gold hover:bg-vault-gold/30 rounded-lg"
              >
                Add &amp; close
              </button>
            </div>
          </div>
        </form>
      </div>
    )
  }
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <form
        onSubmit={(e) => { e.preventDefault(); onSave({ stayOpen: true }) }}
        className="bg-vault-surface border border-vault-gold/40 rounded-xl max-w-md w-full p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 mb-3">
          {isBulk
            ? <Layers size={18} className="text-purple-300" />
            : isSlab
              ? <Diamond size={18} className="text-emerald-300" />
              : <Layers size={18} className="text-blue-300" />}
          <h3 className="font-semibold text-base text-white">
            {isBulk ? 'Bulk buy — just enter total count' : `Buy ${isSlab ? 'slab' : 'single'} — manual entry`}
          </h3>
        </div>
        <p className="text-xs text-gray-500 mb-3">
          {isBulk
            ? 'For many-card buys where typing each name isn\'t realistic. We just record the count + total \$ paid; Cards Scan team intakes each card properly later using the Lark photo. Doesn\'t touch the singles inventory.'
            : `The ${isSlab ? 'slab' : 'single'} isn't in our cards inventory yet, so we just record the money out. The store staff intakes the card properly later via Cards Scan.`}
        </p>

        {!isBulk && (
          <>
            <label className="block text-xs text-gray-400 mb-1">
              Description <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={draft.description}
              onChange={(e) => onChange({ description: e.target.value })}
              placeholder={isSlab ? 'e.g. PSA 10 Charizard Base Set #4' : 'e.g. NM Pikachu Promo'}
              autoFocus
              className="w-full mb-3"
            />
          </>
        )}

        <div className="mb-3">
          <label className="block text-xs text-gray-400 mb-1">
            {isBulk ? 'Total cards bought' : 'Qty'} {isSlab && <span className="text-gray-600">(slab = 1)</span>}
          </label>
          <input
            type="number"
            min="1"
            value={draft.quantity}
            onChange={(e) => onChange({ quantity: parseInt(e.target.value) || 1 })}
            disabled={isSlab}
            autoFocus={isBulk}
            className="w-full max-w-[8rem]"
          />
          {/* Per-line price removed — cashier types one cart total below. */}
        </div>

        <div className="flex justify-between items-center gap-2 mt-4">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-2 text-sm text-gray-300 hover:text-white"
          >
            Cancel
          </button>
          <div className="flex gap-2">
            {/* "Add & next" = form submit = Enter key. Bulk-friendly default. */}
            <button
              type="submit"
              className="px-3 py-2 text-sm border border-vault-border text-gray-200 hover:bg-vault-darker rounded-lg"
              title="Or press Enter"
            >
              Add &amp; next
            </button>
            <button
              type="button"
              onClick={() => onSave({ stayOpen: false })}
              className="px-3 py-2 text-sm bg-vault-gold/20 border border-vault-gold/60 text-vault-gold hover:bg-vault-gold/30 rounded-lg"
            >
              Add &amp; close
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}

// ============================================================================
// ManualEntrySection — search-by-name fallback when no barcode/cert#/TCG ID.
// ============================================================================
// Three tabs (Sealed / Single / Slab) each with a debounced search input
// against the corresponding table. Clicking a result invokes the SAME
// add-to-cart handler the scan path uses, so cart behavior is identical
// regardless of how the item got added. Default collapsed to keep the
// scan-first UX prominent; click the header to expand.
//
// Buy-mode notes:
//   - Sealed: search works (we're buying inventory to add to Front Store).
//   - Single/Slab: search is HIDDEN since Buy lines don't reference existing
//     singles/slabs records — those go through the "+ Add Manual Line"
//     button on the cart instead.
// ============================================================================
function ManualEntrySection({ transactionType, onPickSealed, onPickSingle, onPickSlab, disabled }) {
  const [expanded, setExpanded] = useState(false)
  const [tab, setTab] = useState('sealed')   // 'sealed' | 'single' | 'slab'
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState(null)

  // Reset query + results when switching tabs or transaction type changes.
  useEffect(() => {
    setQuery('')
    setResults([])
    setSearchError(null)
  }, [tab, transactionType])

  // Buy mode locks the tabs to Sealed only — switch back automatically if
  // the cashier had Single/Slab open and then flipped to Buy.
  useEffect(() => {
    if (transactionType === 'buy' && tab !== 'sealed') setTab('sealed')
  }, [transactionType, tab])

  // Debounced search. Wait 250 ms after the last keystroke before firing
  // so we don't hammer Supabase on every character. Cancel any in-flight
  // fetch when the query changes.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setResults([])
      setSearching(false)
      setSearchError(null)
      return
    }
    setSearching(true)
    setSearchError(null)
    let cancelled = false
    const t = setTimeout(async () => {
      try {
        let rows = []
        if (tab === 'sealed') rows = await searchProductsForStorefront(q)
        else if (tab === 'single') rows = await searchSinglesForStorefront(q)
        else if (tab === 'slab')   rows = await searchSlabsForStorefront(q)
        if (!cancelled) setResults(rows)
      } catch (err) {
        if (!cancelled) {
          console.error('[ManualEntrySection] search failed:', err)
          setSearchError(err.message || 'Search failed')
          setResults([])
        }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [query, tab])

  const handlePick = (row) => {
    if (row.kind === 'sealed') onPickSealed(row)              // expects {product, inventory}
    else if (row.kind === 'single') onPickSingle(row.single)
    else if (row.kind === 'slab') onPickSlab(row.slab)
    // Clear the query after picking so the cashier can start the next search.
    setQuery('')
    setResults([])
  }

  const isBuy = transactionType === 'buy'
  const placeholder = tab === 'sealed' ? 'Type a brand or product name…'
    : tab === 'single' ? 'Type card name, number, or TCG ID…'
    : 'Type slab name or cert#…'

  return (
    <div className="card mb-4">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        className="flex items-center justify-between w-full text-left"
      >
        <div className="flex items-center gap-2">
          <Search size={16} className="text-vault-gold" />
          <span className="text-sm font-semibold text-white">Manual entry (no barcode)</span>
          <span className="text-xs text-gray-500">
            — search by name when scanner can't find it
          </span>
        </div>
        {expanded ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          {/* Sub-tabs: Sealed / Single / Slab. In Buy mode only Sealed is
              shown (singles/slabs use "+ Add Manual Line" instead). */}
          <div className="flex items-center gap-1 border-b border-vault-border/50 pb-2">
            <ManualTab active={tab === 'sealed'} onClick={() => setTab('sealed')} icon={Package} label="Sealed" color="text-amber-300" />
            {!isBuy && (
              <>
                <ManualTab active={tab === 'single'} onClick={() => setTab('single')} icon={Layers}  label="Single" color="text-blue-300" />
                <ManualTab active={tab === 'slab'}   onClick={() => setTab('slab')}   icon={Diamond} label="Slab"   color="text-emerald-300" />
              </>
            )}
            {isBuy && (
              <span className="ml-auto text-[11px] text-gray-500 italic">
                Buy mode — slabs/singles via the "+ Add Manual Line" button on the cart
              </span>
            )}
          </div>

          {/* Search input */}
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={disabled}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              className="w-full pl-9 pr-3 py-2 bg-vault-darker border border-vault-border rounded-md text-white text-sm focus:outline-none focus:border-vault-gold disabled:opacity-50"
            />
            {searching && (
              <Loader2 size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 animate-spin" />
            )}
          </div>

          {/* Results / status */}
          {searchError && (
            <div className="text-xs text-red-400">{searchError}</div>
          )}
          {!searchError && query.trim().length > 0 && query.trim().length < 2 && (
            <div className="text-xs text-gray-500">Type at least 2 characters…</div>
          )}
          {!searchError && query.trim().length >= 2 && !searching && results.length === 0 && (
            <div className="text-xs text-gray-500">No matches.</div>
          )}
          {results.length > 0 && (
            <ul className="max-h-72 overflow-y-auto divide-y divide-vault-border/50 border border-vault-border rounded-md">
              {results.map((row, i) => (
                <li key={i}>
                  <ManualResultRow row={row} onPick={handlePick} disabled={disabled} isBuy={isBuy} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

// Tab button used inside ManualEntrySection. Keeps the JSX flat above.
function ManualTab({ active, onClick, icon: Icon, label, color }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
        active
          ? `bg-vault-darker/60 ${color}`
          : 'text-gray-400 hover:text-white'
      }`}
    >
      <Icon size={14} />
      {label}
    </button>
  )
}

// Single row in the results list. Renders kind-specific fields and an
// Add button. For sealed in Sale mode, show a "no stock" warning when the
// product has no inventory anywhere (still allows adding — addOrIncrementSealed
// will surface its own toast).
function ManualResultRow({ row, onPick, disabled, isBuy }) {
  let icon, color, title, sub, warning
  if (row.kind === 'sealed') {
    const totalQty = (row.inventory || []).reduce((s, r) => s + (r.quantity || 0), 0)
    icon = Package; color = 'text-amber-300'
    const launchName = row.product.category && row.product.name
      ? row.product.name.replace(new RegExp(`\\s*${row.product.category}\\s*$`, 'i'), '').trim() || row.product.name
      : row.product.name
    title = `${row.product.brand} | ${launchName}`
    sub = `${row.product.category || row.product.type || 'Sealed'} · ${row.product.language || '—'} · ${row.product.barcode ? 'UPC ' + row.product.barcode : 'no barcode'}`
    if (!isBuy && totalQty === 0) warning = 'No stock anywhere'
  } else if (row.kind === 'single') {
    icon = Layers; color = 'text-blue-300'
    const num = row.single.card_number ? ` #${row.single.card_number}` : ''
    const setName = row.single.set?.name ? ` · ${row.single.set.name}` : ''
    title = `${row.single.card_name}${num}`
    sub = `${row.single.condition || 'raw'}${setName} · TCG ${row.single.tcg_id} · qty ${row.single.quantity || 1}`
  } else if (row.kind === 'slab') {
    icon = Diamond; color = 'text-emerald-300'
    title = row.slab.item_name
    sub = `${row.slab.grading_company || '?'} · cert #${row.slab.cert_number}`
    if (row.slab.sheet_note) sub += ` · 📝 ${row.slab.sheet_note}`
  } else {
    return null
  }
  const Icon = icon

  return (
    <div className="flex items-center gap-3 px-3 py-2 bg-vault-darker/30 hover:bg-vault-darker/60 transition-colors">
      <Icon size={16} className={`${color} flex-shrink-0`} />
      <div className="flex-1 min-w-0">
        <div className="text-sm text-white truncate">{title}</div>
        <div className="text-xs text-gray-500 truncate">{sub}</div>
        {warning && <div className="text-[11px] text-amber-400 mt-0.5">⚠ {warning}</div>}
      </div>
      <button
        type="button"
        onClick={() => onPick(row)}
        disabled={disabled}
        className="flex-shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-vault-gold/20 border border-vault-gold/40 text-vault-gold rounded-md hover:bg-vault-gold/30 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <Plus size={12} />
        Add
      </button>
    </div>
  )
}

// ============================================================================
// DailySummaryCard — running today-so-far KPIs at top of the page
// ============================================================================
// Shows:
//   - sale count + total cash from sales
//   - trade count + net cash from trades (signed; sum may be negative if we
//     paid customers more than they paid us)
//   - net cash today across all transactions
//   - breakdown by payment method (so the cashier can reconcile the drawer)
// Refreshes after each successful submit. Manual refresh button for the
// rare case where another tab on another machine wrote rows.
// ============================================================================
function DailySummaryCard({ summary, loading, range, onRangeChange, onRefresh, onEditTransaction }) {
  // Toggle for the collapsible per-transaction breakdown. Default
  // collapsed so the card stays compact; one click expands to show
  // every sale/trade/buy with its items.
  const [showDetails, setShowDetails] = useState(false)

  // Range controls (Day / Week / Month / Custom) drive the parent's fetch.
  const r = range || { mode: 'day', anchor: today(), from: today(), to: today() }
  const setMode = (mode) => onRangeChange?.({ ...r, mode })
  const patch = (p) => onRangeChange?.({ ...r, ...p })

  if (loading && !summary) {
    return (
      <div className="card mb-4 flex items-center justify-center py-6 text-gray-500 text-sm">
        <Loader2 size={14} className="animate-spin mr-2" /> Loading sales…
      </div>
    )
  }
  if (!summary) return null

  const { totals = {}, by_payment = {}, transactions = [] } = summary
  const rangeLabel = summary.range_label || summary.date || ''
  // A range counts as "live" if it includes PT today; otherwise tint amber
  // so it's obvious you're looking at historical numbers, not the live drawer.
  const isLive = (summary.from || '') <= today() && (summary.to || '') >= today()
  const paymentEntries = Object.entries(by_payment)
    .sort((a, b) => (b[1].total_net_cash || 0) - (a[1].total_net_cash || 0))

  const hasActivity = (totals.sale_count || 0) > 0
    || (totals.trade_count || 0) > 0
    || (totals.buy_count || 0) > 0

  const sign = (n) => (n || 0) > 0 ? 'text-emerald-300' : (n || 0) < 0 ? 'text-red-300' : 'text-gray-300'
  const inputCls = 'text-xs py-1 px-1.5 bg-vault-darker/40 border border-vault-border rounded text-white'

  return (
    <div className={`card mb-4 ${isLive ? 'border-vault-gold/20' : 'border-amber-500/40'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <TrendingUp size={16} className={isLive ? 'text-vault-gold' : 'text-amber-300'} />
          <h2 className="font-display text-sm font-semibold text-white uppercase tracking-wider">Sales data</h2>
          <span className="text-xs text-gray-400">{rangeLabel}</span>
          {!isLive && (
            <span className="text-[10px] uppercase tracking-wider text-amber-300 bg-amber-500/15 border border-amber-500/30 rounded px-1.5 py-0.5">
              Past
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-vault-border p-0.5 bg-vault-darker/40">
            {['day', 'week', 'month', 'custom'].map(m => (
              <button key={m} type="button" onClick={() => setMode(m)}
                className={`px-2.5 py-1 text-xs rounded-md capitalize transition ${r.mode === m ? 'bg-vault-gold text-vault-dark font-semibold' : 'text-gray-400 hover:text-white'}`}>
                {m}
              </button>
            ))}
          </div>
          {r.mode === 'custom' ? (
            <div className="flex items-center gap-1">
              <input type="date" value={r.from} max={today()} onChange={(e) => patch({ from: e.target.value })} className={inputCls} />
              <span className="text-gray-500 text-xs">→</span>
              <input type="date" value={r.to} max={today()} onChange={(e) => patch({ to: e.target.value })} className={inputCls} />
            </div>
          ) : (
            <input type="date" value={r.anchor} max={today()} onChange={(e) => patch({ anchor: e.target.value })} className={inputCls} />
          )}
          <button type="button" onClick={onRefresh} disabled={loading}
            className="text-xs text-gray-400 hover:text-white p-1 disabled:opacity-50" title="Refresh">
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
        </div>
      </div>

      {!hasActivity ? (
        <p className="text-sm text-gray-500 text-center py-2">No transactions in this range.</p>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {/* Sales — value of goods sold */}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Sales</div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-2xl font-bold text-vault-gold">{fmtUsd(totals.sale_value)}</span>
              <span className="text-xs text-gray-400">/ {totals.sale_count} sale{totals.sale_count === 1 ? '' : 's'}</span>
            </div>
          </div>

          {/* Trades — NET VALUE (goods moved, always ≥0); signed cash beneath.
              A trade where we paid cash out is no longer read as a loss. */}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Trades (net value)</div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-2xl font-bold text-emerald-300">{fmtUsd(totals.trade_value)}</span>
              <span className="text-xs text-gray-400">/ {totals.trade_count} trade{totals.trade_count === 1 ? '' : 's'}</span>
            </div>
            {(totals.trade_count || 0) > 0 && (
              <div className="text-[11px] text-gray-500 mt-0.5">
                cash <span className={sign(totals.trade_net_cash)}>{fmtUsd(totals.trade_net_cash)}</span>
              </div>
            )}
          </div>

          {/* Buys — cash flows OUT, so usually negative */}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Buys</div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className={`text-2xl font-bold ${(totals.buy_net_cash || 0) < 0 ? 'text-red-300' : 'text-gray-300'}`}>
                {fmtUsd(totals.buy_net_cash)}
              </span>
              <span className="text-xs text-gray-400">/ {totals.buy_count} buy{totals.buy_count === 1 ? '' : 's'}</span>
            </div>
          </div>

          {/* Totals — value sold (positive headline) + signed net cash */}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">Value sold</div>
            <div className="text-2xl font-bold text-vault-gold">{fmtUsd(totals.total_value_sold)}</div>
            <div className="text-[11px] text-gray-500 mt-0.5">
              net cash <span className={sign(totals.total_net_cash)}>{fmtUsd(totals.total_net_cash)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Payment-method breakdown row */}
      {paymentEntries.length > 0 && (
        <div className="mt-3 pt-3 border-t border-vault-border/50">
          <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-2">By payment method</div>
          <div className="flex flex-wrap gap-3">
            {paymentEntries.map(([name, info]) => (
              <div key={name} className="flex items-baseline gap-1.5 px-3 py-1.5 bg-vault-darker/60 rounded border border-vault-border">
                <span className="text-xs text-gray-400">{name}</span>
                <span className={`text-sm font-semibold ${
                  info.total_net_cash > 0 ? 'text-emerald-300'
                    : info.total_net_cash < 0 ? 'text-red-300'
                    : 'text-white'
                }`}>
                  {fmtUsd(info.total_net_cash)}
                </span>
                <span className="text-[10px] text-gray-500">({info.count})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible per-transaction details — only render the toggle when
          there's actually something to show. Click expands the panel with
          every sale/trade/buy + its items, time, and payment method. */}
      {transactions.length > 0 && (
        <div className="mt-3 pt-3 border-t border-vault-border/50">
          <button
            type="button"
            onClick={() => setShowDetails(v => !v)}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white"
          >
            {showDetails ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            {showDetails ? 'Hide details' : 'Show details'}
            <span className="text-gray-600">({transactions.length} transaction{transactions.length === 1 ? '' : 's'})</span>
          </button>

          {showDetails && (
            <div className="mt-3 space-y-2">
              {transactions.map((t) => (
                <TransactionDetail
                  key={t.transaction_id}
                  txn={t}
                  onEdit={onEditTransaction}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// One row in the expanded daily-summary details: header with type +
// payment method + time + signed net cash, then the item bullets.
// Self-service edits are only allowed for 5 minutes after a transaction is
// logged (Gary 2026-07-06 — Paradox Rift Card/Cash mixup). Admins (anyone
// with Team Management access) can edit anytime. Missing timestamp = locked.
const EDIT_WINDOW_MS = 5 * 60 * 1000
const withinEditWindow = (txn) =>
  Boolean(txn?.timestamp) && (Date.now() - new Date(txn.timestamp).getTime()) <= EDIT_WINDOW_MS

function TransactionDetail({ txn, onEdit }) {
  const { isAdmin } = useAuth()
  const canEdit = isAdmin() || withinEditWindow(txn)
  const KIND_ICON_TXT = {
    sealed: '📦', slab: '💎', single: '🎴',
    slab_manual: '💎', single_manual: '🎴',
  }
  const headerMeta = (() => {
    if (txn.type === 'trade') {
      const nc = Number(txn.net_cash || 0)
      const direction =
        nc > 0 ? `customer paid $${nc.toFixed(2)}`
        : nc < 0 ? `we paid $${Math.abs(nc).toFixed(2)}`
        : 'even'
      return {
        Icon: ArrowLeftRight,
        label: 'Trade',
        color: 'text-blue-300',
        money: `${fmtUsd(nc)}`,
        sub: direction,
        netColor: nc > 0 ? 'text-emerald-300' : nc < 0 ? 'text-red-300' : 'text-gray-300',
      }
    }
    if (txn.type === 'buy') {
      const nc = Number(txn.net_cash || 0)
      return {
        Icon: Coins,
        label: 'Buy',
        color: 'text-orange-300',
        money: `${fmtUsd(nc)}`,
        sub: `we paid $${Math.abs(nc).toFixed(2)}`,
        netColor: 'text-red-300',
      }
    }
    const nc = Number(txn.net_cash || 0)
    return {
      Icon: ShoppingCart,
      label: 'Sale',
      color: 'text-vault-gold',
      money: `${fmtUsd(nc)}`,
      sub: null,
      netColor: 'text-emerald-300',
    }
  })()

  const { Icon } = headerMeta
  const timeStr = txn.timestamp
    ? new Date(txn.timestamp).toLocaleTimeString('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : null

  // Payment label: when we have split data with 2+ rows, render
  // "Cash $30 + Store Credit $60". When we have 1 split row or no split
  // data, render the legacy single method name.
  const paymentLabel = (() => {
    if (Array.isArray(txn.payments) && txn.payments.length >= 2) {
      return txn.payments
        .map(p => `${p.method_name} $${Number(p.amount).toFixed(2)}`)
        .join(' + ')
    }
    return txn.payment_method
  })()

  return (
    <div className="bg-vault-darker/40 border border-vault-border rounded px-3 py-2 text-sm">
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <Icon size={14} className={`${headerMeta.color} flex-shrink-0`} />
          <span className={`font-semibold ${headerMeta.color}`}>{headerMeta.label}</span>
          {timeStr && <span className="text-xs text-gray-500">{timeStr}</span>}
          <span className="text-xs text-gray-500">·</span>
          <span className="text-xs text-gray-400 truncate">{paymentLabel}</span>
        </div>
        <div className="flex items-baseline gap-1.5 flex-shrink-0">
          <span className={`font-semibold ${headerMeta.netColor}`}>{headerMeta.money}</span>
          {headerMeta.sub && <span className="text-[10px] text-gray-500">({headerMeta.sub})</span>}
          {onEdit && canEdit && (
            <button
              type="button"
              onClick={() => onEdit(txn)}
              className="ml-1.5 p-1 text-gray-500 hover:text-vault-gold hover:bg-vault-gold/10 rounded"
              title="Fix payment method, total, or trade-in"
            >
              <Edit2 size={12} />
            </button>
          )}
          {onEdit && !canEdit && (
            <span
              className="ml-1.5 p-1 text-gray-600 cursor-not-allowed select-none text-[11px] leading-none"
              title="Edit window (5 min) has passed — ask an admin to fix this transaction / 超过5分钟编辑窗口，请找管理员修改"
            >
              🔒
            </span>
          )}
        </div>
      </div>
      {txn.items && txn.items.length > 0 && (
        <ul className="space-y-0.5 pl-1">
          {txn.items.map((it, i) => {
            const qty = Number(it.quantity) || 1
            const sub = Number(it.subtotal) || 0
            return (
              <li key={i} className="text-xs text-gray-300 flex items-center gap-1.5">
                <span className="flex-shrink-0">{KIND_ICON_TXT[it.kind] || '•'}</span>
                <span className="truncate flex-1 min-w-0">
                  {it.name}{qty > 1 ? ` ×${qty}` : ''}
                </span>
                <span className="text-gray-500 flex-shrink-0">${sub.toFixed(2)}</span>
              </li>
            )
          })}
        </ul>
      )}
      {txn.type === 'trade' && Number(txn.trade_in_value || 0) > 0 && (
        <div className="text-[11px] text-gray-500 mt-1 pl-1">
          Customer brought ${Number(txn.trade_in_value).toFixed(2)} in trade-in
        </div>
      )}
    </div>
  )
}

// ============================================================================
// EditTransactionModal — fix a logged transaction's payment method, total,
// or trade-in value. Backed by updateStorefrontTransaction in supabase.js.
// We can't edit transaction type or the cart items themselves (would
// require reversing inventory effects) — those need delete + redo.
// ============================================================================
function EditTransactionModal({ txn, paymentMethods, onClose, onSaved, addToast }) {
  const { isAdmin } = useAuth()
  // Current state read off the txn passed in. payment_method_id comes
  // from the legacy header column (always set when a single method was
  // picked at checkout). If the txn was a split-payment, paymentName
  // shows the multi-method label and we warn before overwriting.
  const wasSplit = Array.isArray(txn.payments) && txn.payments.length >= 2
  const initialMethodId = (() => {
    if (!wasSplit && Array.isArray(txn.payments) && txn.payments[0]?.payment_method_id) {
      return txn.payments[0].payment_method_id
    }
    return txn.payment_method_id || ''
  })()
  const isTrade = txn.type === 'trade'
  const isBuy = txn.type === 'buy'

  const initialTotal = (() => {
    // For sale / buy the total = absolute net_cash. For trade the
    // "items going to customer" total = net_cash + trade_in_value.
    const nc = Math.abs(Number(txn.net_cash) || 0)
    if (isTrade) return nc + (Number(txn.trade_in_value) || 0)
    return nc
  })()

  const [paymentMethodId, setPaymentMethodId] = useState(initialMethodId)
  const [total, setTotal] = useState(String(initialTotal.toFixed(2)))
  const [tradeIn, setTradeIn] = useState(isTrade ? String(Number(txn.trade_in_value || 0).toFixed(2)) : '')
  const [saving, setSaving] = useState(false)

  const onSave = async () => {
    const totalNum = Number(total)
    if (!Number.isFinite(totalNum) || totalNum < 0) {
      addToast('Total must be a non-negative number', 'error')
      return
    }
    if (isTrade) {
      const tNum = Number(tradeIn)
      if (!Number.isFinite(tNum) || tNum < 0) {
        addToast('Trade-in value must be a non-negative number', 'error')
        return
      }
    }
    if (wasSplit && paymentMethodId && paymentMethodId !== initialMethodId) {
      if (!confirm('This transaction had a SPLIT payment. Saving will collapse it into a single payment method. Continue?')) return
    }
    // re-check the 5-min window at save time — the modal may have sat open
    if (!isAdmin() && !withinEditWindow(txn)) {
      addToast('Edit window (5 min) has passed — ask an admin / 超过5分钟编辑窗口，请找管理员修改', 'error')
      return
    }
    setSaving(true)
    try {
      const patch = {}
      if (paymentMethodId !== initialMethodId) patch.payment_method_id = paymentMethodId || null
      if (Math.abs(totalNum - initialTotal) > 0.005) patch.total = totalNum
      if (isTrade) {
        const tNum = Number(tradeIn) || 0
        if (Math.abs(tNum - (Number(txn.trade_in_value) || 0)) > 0.005) patch.trade_in_value = tNum
      }
      if (Object.keys(patch).length === 0) {
        addToast('No changes to save', 'info')
        setSaving(false)
        return
      }
      const result = await updateStorefrontTransaction(txn.transaction_id, patch)
      addToast(`Updated ${result.affected_rows} row${result.affected_rows === 1 ? '' : 's'} · new net $${(result.new_net_cash || 0).toFixed(2)}`, 'success')
      onSaved()
    } catch (err) {
      console.error('[edit-txn] save failed:', err)
      addToast(`Save failed: ${err.message}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  const txTypeLabel = isBuy ? 'Buy' : isTrade ? 'Trade' : 'Sale'

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-vault-surface border border-vault-gold/40 rounded-xl max-w-md w-full p-5 shadow-2xl my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="font-semibold text-base text-white">Edit {txTypeLabel}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white text-xs">close</button>
        </div>
        <p className="text-[11px] text-gray-500 mb-4 font-mono">
          TXN <span className="text-gray-400">{String(txn.transaction_id || '').slice(0, 8)}…</span>
        </p>

        {wasSplit && (
          <div className="mb-3 p-2 bg-amber-500/10 border border-amber-500/30 rounded text-[11px] text-amber-300">
            ⚠ This was a split payment. Editing here will collapse it into a single payment method.
          </div>
        )}

        <div className="space-y-4">
          {/* Payment method */}
          <div>
            <label className="block text-xs uppercase tracking-wider text-gray-500 mb-1">
              Payment method
            </label>
            <select
              value={paymentMethodId}
              onChange={(e) => setPaymentMethodId(e.target.value)}
              disabled={saving}
              className="w-full text-sm py-2 px-2"
            >
              <option value="">— pick a method —</option>
              {paymentMethods.map(pm => (
                <option key={pm.id} value={pm.id}>{pm.name}</option>
              ))}
            </select>
          </div>

          {/* Total */}
          <div>
            <label className="block text-xs uppercase tracking-wider text-gray-500 mb-1">
              {isBuy ? 'Total we paid' : isTrade ? 'Cart value (items going to customer)' : 'Customer paid'}
            </label>
            <div className="relative">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                disabled={saving}
                className="w-full pl-5 text-sm font-mono py-2"
              />
            </div>
            <p className="text-[10px] text-gray-500 mt-1">
              Was {fmtUsd(initialTotal)}. Changing this scales every cart line proportionally.
            </p>
          </div>

          {/* Trade-in (only for trade) */}
          {isTrade && (
            <div>
              <label className="block text-xs uppercase tracking-wider text-gray-500 mb-1">
                Trade-in value (what customer brought)
              </label>
              <div className="relative">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">$</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={tradeIn}
                  onChange={(e) => setTradeIn(e.target.value)}
                  disabled={saving}
                  className="w-full pl-5 text-sm font-mono py-2"
                />
              </div>
            </div>
          )}

          <p className="text-[11px] text-gray-500">
            Can't edit transaction type (sale/trade/buy) or the items — that needs delete + re-create. Inventory effects from the original transaction stay as they were.
          </p>
        </div>

        <div className="flex justify-end gap-2 mt-5 pt-3 border-t border-vault-border/50">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="text-xs px-3 py-1.5 text-gray-300 hover:text-white border border-vault-border rounded"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="text-xs px-4 py-1.5 bg-vault-gold/25 border border-vault-gold/50 text-vault-gold rounded hover:bg-vault-gold/35 disabled:opacity-50 font-semibold flex items-center gap-1"
          >
            {saving ? <><Loader2 size={12} className="animate-spin" /> Saving…</> : <><Save size={12} /> Save changes</>}
          </button>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// CartRow — single cart entry (sealed / slab / single)
// ============================================================================
function CartRow({ line, onUpdate, onRemove, disabled, priceMode }) {
  const meta = KIND_META[line.kind]
  const Icon = meta.icon

  let title, sub, available, qtyEditable
  if (line.kind === 'sealed') {
    const launchName = line.product.category && line.product.name
      ? line.product.name.replace(new RegExp(`\\s*${line.product.category}\\s*$`, 'i'), '').trim() || line.product.name
      : line.product.name
    title = `${line.product.brand} | ${launchName}`
    sub = `${line.product.category || line.product.type} · ${line.product.language} · UPC ${line.product.barcode}`
    // A confirmed physical count outranks the books, so the qty cap has to
    // move with it — otherwise the cart silently clamps back to the number
    // the cashier just told us was wrong.
    available = line.stock_adjust
      ? Math.max(line.available || 0, line.quantity || 1)
      : line.available
    if (line.stock_adjust) sub += ' · ⚠ stock will be corrected at checkout'
    qtyEditable = true
  } else if (line.kind === 'slab') {
    title = line.slab.item_name
    sub = `${line.slab.grading_company} · cert #${line.slab.cert_number}`
    if (line.slab.sheet_note) sub += ` · 📝 ${line.slab.sheet_note}`
    available = 1
    qtyEditable = false
  } else if (line.kind === 'single') {
    const setLine = line.single.set?.name ? ` · ${line.single.set.name}` : ''
    title = `${line.single.card_name}${line.single.card_number ? ` #${line.single.card_number}` : ''}`
    sub = `${line.single.condition || 'raw'}${setLine} · TCG ${line.single.tcg_id}${line.single.label_printing ? ` · ${line.single.label_printing}` : ''}`
    // stock_adjust lines were confirmed-over-scanned (physical copies in
    // hand beyond app stock) — let the qty stay above the app's count.
    available = (line.stock_adjust || line.sold_override)
      ? Math.max(line.available || 1, line.quantity || 1)
      : line.available
    if (line.stock_adjust) sub += ' · ⚠ stock will be corrected at checkout'
    // The cashier confirmed this one past an "already sold" — say so on the
    // line, so it is obvious in the cart what was overridden and why.
    if (line.sold_override) sub += ' · ⚠ app had this SOLD — booking a new line, old sale untouched'
    qtyEditable = true
  } else if (line.kind === 'single_pending') {
    title = `${line.source.card_name}${line.source.card_number ? ` #${line.source.card_number}` : ''}`
    sub = `⚠ Front Store has no more · checkout moves it from Inventory to the store, then sells it · TCG ${line.source.tcg_id}${line.source.label_printing ? ` · ${line.source.label_printing}` : ''}`
    available = 999
    qtyEditable = true
  } else if (line.kind === 'slab_manual') {
    // Buy mode manual entry — only description (cashier-typed) to show.
    title = line.description || '(no description)'
    sub = 'Manual buy — not yet in slabs inventory (intake separately via Cards Scan)'
    available = 1
    qtyEditable = false
  } else if (line.kind === 'single_manual') {
    title = line.description || '(no description)'
    sub = line.notInSystem
      ? '⚠ NOT in system — records at checkout for later reconciliation, inventory untouched'
      : line.bulk
        ? 'Bulk buy — Cards Scan team will intake individually from Lark photo'
        : 'Manual buy — not yet in singles inventory (intake separately via Cards Scan)'
    // No DB-side cap for manual singles — qty is whatever cashier typed.
    // EXCEPT a not-in-system sale: one typed identity = one card; a second
    // copy gets its own line so each carries its own reconcile marker.
    available = line.notInSystem ? 1 : 999
    qtyEditable = !line.notInSystem
  } else {
    title = '(unknown line kind)'
    sub = ''
    available = 1
    qtyEditable = false
  }

  const qty = Number(line.quantity ?? 1) || 1
  const ourPrice = Number(line.our_price) || 0
  // Show "Our: $X" when we have a reference, or "Our: —" when we don't.
  // Lets cashiers see "system doesn't know" at a glance and not assume the
  // price display is broken (slabs without sheet MP, sealed by design, etc.)
  const ourPriceLabel = ourPrice > 0 ? `$${ourPrice.toFixed(2)}` : '—'

  // In per-line mode the price input takes a column; we shrink the
  // product-info column from 9 → 7 to make room. Total layout still 12 cols.
  const isPerLine = priceMode === 'per_line'
  const linePrice = Number(line.price) || 0
  return (
    <div className="grid grid-cols-12 gap-3 items-center p-3 bg-vault-darker/40 border border-vault-border rounded-lg">
      <div className={`${isPerLine ? 'col-span-7' : 'col-span-9'} flex items-center gap-3 min-w-0 ${meta.color}`}>
        <Icon size={20} className="flex-shrink-0" />
        <div className="min-w-0">
          <div className="text-white font-medium truncate">{title}</div>
          <div className="text-xs text-gray-500 truncate">
            <span className="text-gray-400">Our: {ourPriceLabel} · </span>
            {sub}
          </div>
        </div>
      </div>

      <div className="col-span-2">
        <label className="block text-[10px] uppercase tracking-wider text-gray-500">
          Qty {available > 1 && <span className="text-gray-600 normal-case">/ {available}</span>}
        </label>
        {qtyEditable ? (
          <input
            type="number"
            min="1"
            max={available}
            value={qty}
            onChange={(e) => {
              const v = Math.max(1, Math.min(available, parseInt(e.target.value) || 1))
              onUpdate({ quantity: v })
            }}
            disabled={disabled}
            className="w-full px-2 py-1 text-sm"
          />
        ) : (
          <div className="px-2 py-1 text-sm text-gray-400">1</div>
        )}
      </div>

      {isPerLine && (
        <div className="col-span-2">
          <label className="block text-[10px] uppercase tracking-wider text-gray-500">
            Price (per unit)
          </label>
          <div className="relative">
            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 text-xs pointer-events-none">$</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={line.price ?? ''}
              onChange={(e) => {
                const v = e.target.value === '' ? '' : Number(e.target.value)
                // A not-in-system line's reconcile marker records sold_for —
                // it must follow a per-line edit, or the marker keeps the
                // modal price while the row books the edited one (Codex r2).
                onUpdate(line.notInSystem ? { price: v, sold_for: v } : { price: v })
              }}
              placeholder={ourPrice > 0 ? ourPrice.toFixed(2) : '0.00'}
              disabled={disabled}
              className={`w-full pl-5 pr-1 py-1 text-sm text-right font-mono ${
                linePrice <= 0 ? 'border-red-500/40' : ''
              }`}
            />
          </div>
          {linePrice > 0 && qty > 1 && (
            <div className="text-[10px] text-gray-500 text-right mt-0.5">
              line: ${(linePrice * qty).toFixed(2)}
            </div>
          )}
        </div>
      )}

      <div className="col-span-1 text-right">
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          className="p-1.5 text-gray-400 hover:text-red-400 disabled:opacity-50"
          title="Remove from cart"
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  )
}
