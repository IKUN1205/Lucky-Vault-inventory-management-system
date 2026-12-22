// What the count sheet remembers and decides, without any screen or database in it (scratchpad/count_sheet_logic_test.mjs).
//
//   draft    numbers typed so far, one per room and counter, so a refresh or a dropped phone loses nothing
//   pending  a count that is being written, so a refresh can finish it instead of writing it again (countSubmit.js)

const DRAFT = 'lv_count_draft_v1:'
const PENDING = 'lv_count_pending_v1:'
export const DRAFT_MAX_AGE_MS = 12 * 3600 * 1000

const read = (key) => {
  try { return JSON.parse(localStorage.getItem(key)) || null } catch { return null }
}
const remove = (key) => {
  try { localStorage.removeItem(key) } catch { /* private mode */ }
}
// False when it could not be stored (full, or switched off). What was there before stays, and is still true: countSubmit
// writes nothing to the stock unless the step before it was stored.
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false }
}

export const newCountId = () => {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/* ---------- draft ---------- */

// The stock the numbers are measured against, as it was when the sheet was opened: product_id -> [quantity, name, stamp].
const basisOf = (rows) => Object.fromEntries(rows.map(r =>
  [r.product_id, [Number(r.quantity) || 0, r.product ? catalogName(r.product) : '', r.last_updated ?? null]]))

// Does a typed number still stand? Not if the row holds another quantity now. And not if the row was touched at all and
// this number would be deducted: 10 sold down to 8 and restocked to 10 looks the same and is not.
export const stillStands = (typed, was, quantity, at) =>
  Boolean(was) && was[0] === quantity && (typed >= was[0] || was[2] === at)

export const emptyDraft = (counterId, rows = [], countId = newCountId()) => ({
  counter_id: counterId,
  basis: basisOf(rows),
  count_id: countId,        // the id the count will be saved under, fixed before the first try
  counts: {},               // product_id -> digits as typed; no key or '' = not counted yet
  parked: {},               // product_id -> ['0', its stock]: counted as none, but not on the list this time
  extras: [],               // [{ name, qty, id }] things on the shelf that are not on the list
  notes: '',
  skipped: [],              // product_ids the counter skipped, shown first on the check screen
  asked: false,             // "please count again" has been worked out; it is only worked out once
  recheck: [],              // product_ids to count again
  view: 'one',              // phone: 'one' (card by card) or 'list'
  at: null                  // product_id the counter is on
})

const draftKey = (locationId, counterId) => `${DRAFT}${locationId}:${counterId}`

// draft.tab = the open sheet it belongs to: the one opened last. Every other tab with this count sees that it is no longer
// theirs, before it stores or submits anything (draftTab).
//
// False = these numbers are not stored. Then the older ones must not stay either: they would come back as if they were
// the last word. (Taking them away also makes room, so it is tried once more.)
export const saveDraft = (locationId, draft) => {
  const key = draftKey(locationId, draft.counter_id)
  const value = { ...draft, saved_at: Date.now() }
  if (write(key, value)) return true
  remove(key)
  return write(key, value)
}
export const draftTab = (locationId, counterId) => read(draftKey(locationId, counterId))?.tab ?? null

// Only the same person, only within twelve hours: yesterday's numbers must never look like tonight's.
const usable = (locationId, counterId, now) => {
  const raw = read(draftKey(locationId, counterId))
  return raw && raw.counter_id === counterId && now - raw.saved_at < DRAFT_MAX_AGE_MS ? raw : null
}
// The id the stored draft will be saved under, also when nothing has been counted yet; or null.
export const storedCountId = (locationId, counterId, now = Date.now()) => usable(locationId, counterId, now)?.count_id ?? null
// Hands the stored draft to another tab and touches nothing else in it: what a sheet shows can be less than what was typed
// (a product that could not be looked up this time). False = it could not be stored; then everything is as it was.
export const claimDraft = (locationId, counterId, tab) => {
  const key = draftKey(locationId, counterId)
  return write(key, { ...read(key), tab })
}
// countId: only if the draft is still the one that was saved under this id.
export const clearDraft = (locationId, counterId, countId = null) => {
  const key = draftKey(locationId, counterId)
  if (!countId || read(key)?.count_id === countId) remove(key)
}

// The old id now belongs to a removed count. Returns the new one.
export const renewDraftId = (locationId, counterId) => {
  const id = newCountId()
  const key = draftKey(locationId, counterId)
  const raw = read(key)
  if (raw) write(key, { ...raw, count_id: id })
  return id
}

const hasContent = (d) => d.extras.length > 0 || d.notes.trim() !== '' || d.skipped.length > 0 ||
  Object.values(d.counts).some(isFilled) || Object.keys(d.parked).length > 0

// `rows` is the stock as it is now. A number typed against stock that has changed since (goods were moved, or somebody else
// filed a count) would be deducted wrongly, so those rows come back empty, marked "please count these again".
export const loadDraft = (locationId, counterId, rows, now = Date.now()) => {
  const raw = usable(locationId, counterId, now)
  if (!raw) return null
  const onSheet = new Set(rows.map(r => r.product_id))
  const basis = basisOf(rows)
  // product_id -> [digits, the stock they were typed against], with the parked ones of last time.
  const typed = Object.entries({
    ...raw.parked,
    ...Object.fromEntries(Object.entries(raw.counts || {}).filter(([, v]) => isFilled(v)).map(([id, v]) => [id, [v, raw.basis?.[id]]]))
  })
  const moved = typed.filter(([id, [v, was]]) => onSheet.has(id) && !stillStands(countValue(v), was, basis[id][0], basis[id][2]))
    .map(([id]) => id)
  const keep = (list) => (Array.isArray(list) ? list.filter(id => onSheet.has(id)) : [])
  const d = { ...emptyDraft(counterId), ...raw }
  delete d.saved_at
  delete d.tab
  d.basis = basis
  d.counts = Object.fromEntries(typed.filter(([id]) => onSheet.has(id) && !moved.includes(id)).map(([id, [v]]) => [id, v]))
  d.extras = Array.isArray(raw.extras) ? [...raw.extras] : []
  // Counted, but the product is not on the list: keep the number as an item that is not on the list. A zero says nothing
  // there, so it waits: the product may only have been impossible to look up this time.
  d.parked = Object.fromEntries(typed.filter(([id, [v]]) => !onSheet.has(id) && Number(v) === 0))
  for (const [id, [v]] of typed) {
    if (!onSheet.has(id) && Number(v) > 0 && !d.extras.some(x => x.id === id)) {
      d.extras.push({ name: raw.basis?.[id]?.[1] || 'Product no longer on the list', qty: Number(v), id })
    }
  }
  d.notes = typeof raw.notes === 'string' ? raw.notes : ''
  d.skipped = keep(raw.skipped)
  d.recheck = [...new Set([...keep(raw.recheck), ...moved])]
  if (!onSheet.has(d.at)) d.at = null
  return hasContent(d) || d.recheck.length || d.asked ? d : null
}

/* ---------- pending ---------- */

export const savePending = (p) => write(PENDING + p.location_id, p)
export const loadPending = (locationId) => read(PENDING + locationId)
export const clearPending = (locationId) => remove(PENDING + locationId)
export const listPending = () => {
  try {
    return Object.keys(localStorage).filter(k => k.startsWith(PENDING)).map(read).filter(p => p?.id && p.location_id)
  } catch { return [] }
}

/* ---------- numbers ---------- */

export const MAX_DIGITS = 5

// A barcode scanner types like a keyboard: a long run of digits, a few milliseconds apart, then Enter.
//   digit(c, shown)  every digit goes through here, with what the box showed before it. Answers with the run so far. It
//                    keeps its own copy, because the box drops leading zeros and many barcodes start with them.
//   was()            what the box showed before this run: the number to put back when the run turns out to be a barcode.
//   reset()          another box, or something was deleted: the next digit starts a new run.
//   trip()           from now on busy() answers true until the run is over, so no part of a barcode is ever kept.
export const scanGuard = (gap = 150, hold = 250) => {
  let run = ''
  let before = ''
  let last = 0
  let until = 0
  return {
    digit: (c, shown = '') => {
      const t = Date.now()
      if (!run || t - last >= gap) { run = ''; before = shown }
      run += c
      last = t
      return run
    },
    was: () => before,
    reset: () => { run = '' },
    trip: () => { until = Date.now() + hold },
    busy: () => { if (Date.now() >= until) return false; until = Date.now() + hold; return true }
  }
}
export const NOT_A_COUNT = 'That looked like a barcode, not a count. Type how many you see.'

export const isFilled = (v) => /^\d+$/.test(String(v ?? '').trim())
export const countValue = (v) => (isFilled(v) ? Math.min(Number(v), 100000) : null)
export const blanksOf = (rows, counts) => rows.filter(r => !isFilled(counts[r.product_id]))
const bookOf = (row) => Math.floor(Number(row.quantity)) || 0

// Rows to count a second time. Two shapes, and the screen never says which one a row is or by how much:
//   - more than the book says, and this room was not already known to hold extra of it. Skipped entirely when that
//     lookup failed: we would be asking about surpluses everyone already knows.
//   - a row the book has plenty of, counted 0. Usually a shelf nobody looked at.
export const ZERO_RECHECK_FROM = 10
export const rowsToRecheck = (rows, counts, carriedSurplus, surplusUnknown) => rows.filter(r => {
  const n = countValue(counts[r.product_id])
  if (n === null) return false
  const book = bookOf(r)
  if (n === 0) return book >= ZERO_RECHECK_FROM
  return !surplusUnknown && n > book && !carriedSurplus?.[r.product_id]
}).map(r => r.product_id)

/* ---------- things that are not on the list ---------- */

const id8 = (id) => String(id || '').slice(0, 8)
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim()

export const catalogName = (p) => {
  const name = oneLine(p.name)
  return p.language && !name.startsWith('[') ? `[${p.language}] ${name}` : name
}

// One fixed shape, so whoever follows up can read it back out of stream_counts.notes:
//   NOT ON LIST: <qty> x <name> (<first 8 of the product id>)      or (no SKU) when it was typed by hand
//   CHECK STOCK: <qty> x <name> (<first 8 of the product id>)       sold, but somebody changed the row at the same time:
//                                                                  look whether these were taken off
//   NOT DEDUCTED: <qty> x <name> (<first 8 of the product id>)      sold, and the database refused the change
//   UNDO CHECK STOCK / UNDO NOT DEDUCTED: ...                       the same, while a count was being taken back
export const offListLine = (x) => `NOT ON LIST: ${x.qty} x ${oneLine(x.name)} (${id8(x.id) || 'no SKU'})`
export const leftLine = (x) =>
  `${x.undo ? 'UNDO ' : ''}${x.why === 'refused' ? 'NOT DEDUCTED' : 'CHECK STOCK'}: ${x.qty} x ${oneLine(x.name)} (${id8(x.id)})`

// Adds those lines to the notes. What does not fit is counted in a last line, never dropped without a word; the sheet
// keeps LEFT_RESERVE characters free for it.
export const LEFT_RESERVE = 50
export const withLeftLines = (notes, lines, max) => {
  const join = (...list) => list.filter(Boolean).join('\n')
  for (let n = lines.length; n >= 0; n--) {
    const rest = lines.length - n
    const text = join(notes, ...lines.slice(0, n), rest && `STOCK NOT SETTLED: ${rest} more, see the report`)
    if (text.length <= max) return { notes: text, cut: rest }
  }
  return { notes, cut: lines.length }
}

// The lines go before the free text: buildCountNotes cuts from the end.
export const composeNotes = (extras, notes) =>
  [...extras.map(offListLine), String(notes || '').trim()].filter(Boolean).join('\n')

/* ---------- search ---------- */

export const searchText = (p) => [
  p?.name, p?.brand, p?.language, p?.category, p?.short_code, p?.barcode, ...(Array.isArray(p?.aliases) ? p.aliases : [])
].filter(Boolean).join(' ').toLowerCase()

export const matches = (haystack, query) =>
  String(query || '').toLowerCase().split(/\s+/).filter(Boolean).every(w => haystack.includes(w))
