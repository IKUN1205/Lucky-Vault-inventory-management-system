import React, { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchLocations,
  fetchUsers,
  fetchInventoryForRoom,
  createStreamCount,
  createStreamCountItems,
  softDeleteStreamCount,
  createUser,
  fetchRecentStreamCounts,
  fetchCountRoster,
  fetchStreamCountItems,
  fetchOpenSurplus,
  fetchStockElsewhere,
  touchInventoryLastUpdated,
  fetchStreamCountHead,
  patchStreamCount,
  fetchCountedItems,
  fetchMeasuredSince,
  fetchRoomQuantities,
  setQuantityIfUnchanged,
  fetchCountCatalog
} from '../lib/supabase'
import { ToastContainer, useToast } from '../components/Toast'
import Instructions from '../components/Instructions'
import CountSheet from '../components/count/CountSheet'
import { isLedgerRoomName } from '../lib/countRooms.js'
import { categoryOf, categoryRank } from '../lib/countCategories'
import { isCaseProduct, countUnitLabel, countUnitHint, countUnitWord } from '../lib/caseUnit.js'
import useCountImages from '../lib/useCountImages'
import {
  newCountId, emptyDraft, loadDraft, saveDraft, storedDraft, storedRev, worthKeeping, clearDraft,
  renewDraftId, savePending, loadPending, clearPending, listPending,
  blanksOf, countValue, rowsToRecheck, composeNotes, leftLine, withLeftLines, LEFT_RESERVE, stillStands
} from '../lib/countDraft'
import { runCount, runUndo, undoJob, newRow, needsCheck, pool, PARALLEL, CountNotSaved, CountAlreadySaved } from '../lib/countSubmit'
import { 
  ClipboardList, 
  Play, 
  AlertTriangle, 
  CheckCircle, 
  Package,
  ChevronDown,
  ChevronUp,
  History
} from 'lucide-react'

// Helper to extract Launch Name from full product name
const extractLaunchName = (fullName, category) => {
  if (!fullName) return ''
  if (!category) return fullName
  const categoryPattern = new RegExp(`\\s*${category}\\s*$`, 'i')
  return fullName.replace(categoryPattern, '').trim() || fullName
}

// `total_sold` is expected − actual, which is only a sales figure when
// `expected` was right. The report says so on screen and in Lark, but that
// qualifier used to live nowhere else: reopen the count tomorrow, or read
// `total_sold` from any report, and it is a bare number again that reads as
// measured fact.
//
// stream_count_items has no column to hold it (product_id, expected, actual,
// difference — that is the whole table) and there is no DDL path right now, so
// it goes into stream_counts.notes as a greppable marker, the same way
// RECOVERED_AT_COUNTER and COST_FLAGGED carry state the schema has no room
// for. Anything reading total_sold can find out what it is made of.
//
//   SOLD_MEASURE=unverified              — the surplus lookup failed outright
//   SOLD_MEASURE=at_least:<pid>,<pid>    — those SKUs' sold figures are floors
export const MAX_COUNT_NOTES = 1000
// A product_id is a 36-char uuid plus a comma, so the list has to be capped by
// COUNT and not by a trailing slice: slicing the whole string at 1000 cuts the
// 27th id in half and turns a machine-readable marker into a corrupt one.
const MAX_MARKED_IDS = 20

export const buildCountNotes = (freeText, items, carried, unknown) => {
  const marks = []
  if (unknown) {
    marks.push('SOLD_MEASURE=unverified (open-surplus lookup failed — sold figures not confirmed)')
  } else {
    const floors = items
      .filter(i => i.difference < 0 && carried?.[i.product_id])
      .map(i => i.product_id)
    if (floors.length) {
      const shown = floors.slice(0, MAX_MARKED_IDS)
      marks.push(`SOLD_MEASURE=at_least:${shown.join(',')}`
        + (floors.length > shown.length ? ` +${floors.length - shown.length}_more` : ''))
    }
  }
  const user = (freeText || '').trim()
  if (!marks.length) return user.slice(0, MAX_COUNT_NOTES) || null
  // Truncate the free text, never the marker: the marker is the part something
  // else has to parse.
  const marker = marks.join(' · ')
  const room = MAX_COUNT_NOTES - marker.length - 1
  const tail = room > 0 ? user.slice(0, room) : ''
  return [marker, tail].filter(Boolean).join('\n')
}

// Rooms that can be counted on this page (filter for only these).
// 2026-08-24 (Gary "做一个点货和直播间一样"): Front Store and Master join the
// list — same blind-count flow, same rules. Until now they were structurally
// excluded, which is why Master had literally zero app counts ever (Aldo
// counted on paper and sent photos the same morning this was added).
// Live rooms only. Front Store and Master Inventory were added on 2026-08-24
// ("做一个点货和直播间一样") and are removed again on 2026-09-06 (OL-023) on the
// usage record, not on principle:
//
//   in the 13 days they were available, live rooms were counted 43 times and
//   the two ledger rooms exactly ONCE -- 09-02, Master, 115 rows, 74 of them
//   negative, 1,686 units written off in one submit, retracted the next day.
//
// A blind sheet treats a blank row as zero, which is right for a stream room
// where the counter walks the whole shelf, and wrong for Master, where nobody
// counts 115 SKUs in one sitting and a skipped row is not an empty shelf. The
// safeguards that made this survivable (negatives from a ledger room are never
// read as sales, isLedgerRoomName in countRooms.js, the eight consumers taught
// to exclude them) all stay -- they still guard the historical rows and the
// retraction path. What goes away is the ability to start a new one here.
//
// Counting these rooms is still worth doing; it just cannot be a blind sheet.
const STREAM_ROOM_NAMES = [
  'Stream Room - eBay LuckyVaultUS',
  'Stream Room - eBay SlabbiePatty',
  'Stream Room - TikTok RocketsHQ',
  'Stream Room - TikTok Packheads',
  'Stream Room - PokeCasino',
  'Stream Room - PokeAuctionHouse'
]

// eBay rooms are run by a handful of people, so once one of these rooms is
// picked the Streamer / Counted By lists show only them (Gary 2026-10-09
// "ebay channel 就那么几个人 其实可以点了channel之后不要那么多人"). "Them" is
// read from the room's own counts, so the list follows whoever actually works
// there instead of a name list someone has to maintain. People added in the
// last couple of weeks are kept too, so a new hire can do a first count, and
// "Show everyone…" brings the full list back.
const ROSTER_ROOM_NAMES = [
  'Stream Room - eBay LuckyVaultUS',
  'Stream Room - eBay SlabbiePatty',
  'Stream Room - PokeCasino'
]
const ROSTER_DAYS = 60
const NEW_PERSON_DAYS = 14
const SHOW_EVERYONE = '__everyone'

// The catalog behind "Item not on the list": loaded the first time that is opened, kept until the page is reloaded.
let catalogPromise = null
const loadCatalog = () => {
  catalogPromise ||= fetchCountCatalog().catch(err => { catalogPromise = null; throw err })
  return catalogPromise
}

// Two tabs of one browser are kept apart by Web Locks, which every browser has had since March 2022. In an older one a count
// is not started at all (handleStartCount): anything home-made can run out while a phone sleeps, in the middle of a write.
const canLock = () => Boolean(navigator.locks?.request)
// One submit per room at a time.
const withRoomLock = (locationId, fn) =>
  navigator.locks.request(`lv-count:${locationId}`, { ifAvailable: true }, lock => (lock ? fn() : 'busy'))
// Two tabs opening the same sheet take turns, so the second one finds the id the first one made.
const withDraftLock = (locationId, counterId, fn) => navigator.locks.request(`lv-count-draft:${locationId}:${counterId}`, fn)

export default function StreamCounts() {
  const { toasts, addToast, removeToast } = useToast()
  
  // Data
  const [locations, setLocations] = useState([])
  const [users, setUsers] = useState([])
  const [inventory, setInventory] = useState([])
  const [recentCounts, setRecentCounts] = useState([])
  // Who counted where in the last ROSTER_DAYS — only used to work out who works each room.
  const [roster, setRoster] = useState([])
  const [showEveryone, setShowEveryone] = useState(false)
  // Surplus this room was already carrying BEFORE this count, keyed by product.
  // Loaded with the room's inventory and deliberately never rendered on the
  // counting screen — the count is blind, and showing it would leak how far off
  // the books are. It is used only to qualify the sold figures afterwards.
  const [carriedSurplus, setCarriedSurplus] = useState({})
  // Set when the surplus lookup failed. Kept separate from an empty map:
  // "this room was carrying nothing" and "we could not find out" produce the
  // same {} and must not produce the same report.
  const [surplusUnknown, setSurplusUnknown] = useState(false)
  
  // UI State
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [step, setStep] = useState(1) // 1 = select, 2 = count, 3 = report
  const [showHistory, setShowHistory] = useState(false)
  const [expandedReport, setExpandedReport] = useState(null)
  const [expandedReportItems, setExpandedReportItems] = useState([])
  
  // Form State.
  // count_date defaults to TODAY in the user's local timezone — using
  // toISOString() here would silently roll over to tomorrow once the
  // user is past UTC midnight (e.g. 5pm PDT = midnight UTC), and the
  // count_time below would be combined with the wrong date. We saw this
  // surface as "future-dated" counts in Audit History.
  const [form, setForm] = useState({
    location_id: '',
    streamer_id: '',
    counted_by_id: '',
    count_time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
    count_date: new Date().toLocaleDateString('en-CA') // YYYY-MM-DD, local time
  })
  
  // The open count sheet: { key, draft, restored }. The numbers themselves live in CountSheet and in the saved draft, so
  // typing one does not redraw this page.
  const [sheet, setSheet] = useState(null)
  // The id this count will be saved under. Made with the draft and kept through retries, so a repeated submit lands on the
  // same row instead of creating a second count.
  const countId = useRef(null)
  const draftRev = useRef(null)     // the stored draft as this tab last read or wrote it; null = none could be stored
  const sheetKey = useRef(null)     // the sheet whose numbers may still be stored
  const busy = useRef(false)
  // Counts that were recorded (or may have been) but whose stock updates did not finish.
  const [unfinished, setUnfinished] = useState(listPending)

  // For "Other" user option
  const [showNewStreamer, setShowNewStreamer] = useState(false)
  const [showNewCounter, setShowNewCounter] = useState(false)
  const [newStreamerName, setNewStreamerName] = useState('')
  const [newCounterName, setNewCounterName] = useState('')
  
  // Report data
  const [report, setReport] = useState(null)

  useEffect(() => {
    loadData()
    // On its own, so the page does not wait for it. Until it is here (or if it fails) the lists show everyone.
    fetchCountRoster(new Date(Date.now() - ROSTER_DAYS * 864e5).toISOString())
      .then(setRoster)
      .catch(err => console.warn('[roster] could not be loaded, showing everyone:', err))
  }, [])

  const loadData = async () => {
    try {
      const [locData, userData, countsData] = await Promise.all([
        fetchLocations('Physical'),
        fetchUsers(),
        fetchRecentStreamCounts(10)
      ])
      
      // Filter to only stream rooms
      const streamRooms = locData.filter(l => 
        STREAM_ROOM_NAMES.some(name => 
          l.name.toLowerCase() === name.toLowerCase()
        )
      )
      setLocations(streamRooms)
      setUsers(userData)
      setRecentCounts(countsData)
    } catch (error) {
      console.error('Error loading data:', error)
      addToast('Failed to load data', 'error')
    } finally {
      setLoading(false)
    }
  }

  // Returns the rows, or null when they could not be loaded.
  const loadInventoryForLocation = async (locationId) => {
    try {
      // One read of the open surplus for both uses: which rows are on the sheet, and how the sold figures are labelled.
      const surplus = fetchOpenSurplus(locationId)
      surplus.catch(() => {}) // each of the two readers deals with a failure itself
      const invData = await fetchInventoryForRoom(locationId, surplus)
      // Count-sheet ordering (Gary 2026-07-05, streamer feedback): rooms like TikTok carry a
      // long tail of inventory that hasn't moved in weeks, and re-counting it top-of-list every
      // session is painful. Put RECENTLY ACTIVE rows first (last_updated within 7 days = fresh
      // restocks + items that sold recently), then everything by inventory VALUE descending
      // (qty x market/cost) so the money sits at the top of each group. This exposes no system
      // quantities — the count stays blind; it only changes ROW ORDER.
      // 2026-08-21 (Gary "第一件事是分品类 op/pokemon/weiss/marvel 这种大品类"):
      // the PRIMARY grouping is now the product family, so a counter can walk
      // the room one shelf-family at a time instead of hunting through one
      // long mixed list. Within a family the old order stands: recently
      // active first, then by value. Category comes from the NAME, not the
      // brand column — brand is mislabeled on at least one SKU.
      const FRESH_MS = 7 * 24 * 3600 * 1000
      const decorated = invData.map(inv => ({
        ...inv,
        _cat: categoryOf(inv.product),
        _fresh: Boolean(inv.last_updated && (Date.now() - new Date(inv.last_updated).getTime()) < FRESH_MS),
        // Computed once here rather than per render: the type column on a case
        // row must NOT show products.category, which is "Booster Box" on every
        // case we own and contradicts the row's own name.
        _isCase: isCaseProduct(inv.product),
        _unitLabel: countUnitLabel(inv.product),
        _caseHint: countUnitHint(inv.product),
        _unit: countUnitWord(inv.product),
        _launch: extractLaunchName(inv.product?.name, inv.product?.category),
      })).sort((a, b) =>
        (categoryRank(a._cat) - categoryRank(b._cat)) ||
        (Number(b._fresh) - Number(a._fresh)) ||
        (a.product?.name || '').localeCompare(b.product?.name || ''))
      // Inside a family: recently-active first, then NAME. The old value
      // ordering (qty x price) is gone — with known prices a value order
      // lets a counter infer relative stock, which chips at the blind rule,
      // and a name order is stable session to session so the sheet reads
      // the same way every night.
      setInventory(decorated)
      
      // What this room was already counting above the books. Best-effort: a
      // failure here must never block a count, it only costs us the qualifier
      // on the sold numbers.
      try {
        const open = await surplus.catch(() => fetchOpenSurplus(locationId))
        const map = {}
        open.forEach(o => { map[o.product_id] = o })
        setCarriedSurplus(map)
        setSurplusUnknown(false)
      } catch (surplusErr) {
        // Never blocks the count — but it must not be silently downgraded to
        // "no surplus" either. Falling back to {} marked every sold figure
        // `exact`, i.e. a failed lookup manufactured certainty about numbers
        // it knew nothing about. Unknown is its own answer.
        console.warn('[open-surplus] lookup failed — sold figures will be reported as unverified:', surplusErr)
        setCarriedSurplus({})
        setSurplusUnknown(true)
      }
      return decorated
    } catch (error) {
      console.error('Error loading inventory:', error)
      addToast('Failed to load inventory', 'error')
      return null
    }
  }

  const handleFormChange = (e) => {
    const { name, value } = e.target
    if (value === SHOW_EVERYONE) {
      setShowEveryone(true)
      return
    }
    if (name === 'location_id') setShowEveryone(false)
    setForm(f => ({ ...f, [name]: value }))
    
    // Handle "other" selection
    if (name === 'streamer_id' && value === 'other') {
      setShowNewStreamer(true)
    } else if (name === 'streamer_id') {
      setShowNewStreamer(false)
    }
    
    if (name === 'counted_by_id' && value === 'other') {
      setShowNewCounter(true)
    } else if (name === 'counted_by_id') {
      setShowNewCounter(false)
    }
  }

  // Ledger rooms (Front Store / Master): same blind count, but nobody is
  // streaming and sales are already recorded elsewhere — the streamer field
  // disappears and every "sold" label becomes "short vs book".
  const ledgerRoom = isLedgerRoomName(locations.find(l => l.id === form.location_id)?.name)

  // People offered in the Streamer / Counted By lists for the picked room.
  const roomPeople = (() => {
    const roomName = locations.find(l => l.id === form.location_id)?.name || ''
    if (showEveryone || !ROSTER_ROOM_NAMES.some(n => n.toLowerCase() === roomName.toLowerCase())) return users
    const since = Date.now() - ROSTER_DAYS * 864e5
    const ids = new Set()
    for (const c of roster) {
      if (c.location_id !== form.location_id || !(new Date(c.count_time).getTime() >= since)) continue
      if (c.streamer_id) ids.add(c.streamer_id)
      if (c.counted_by_id) ids.add(c.counted_by_id)
    }
    if (ids.size === 0) return users            // nobody counted here lately: no basis to narrow
    const fresh = Date.now() - NEW_PERSON_DAYS * 864e5
    return users.filter(u => ids.has(u.id)
      || new Date(u.created_at).getTime() >= fresh
      || u.id === form.streamer_id || u.id === form.counted_by_id)
  })()
  const narrowed = roomPeople !== users

  const handleStartCount = async () => {
    // Validate form
    if (!form.location_id) {
      addToast('Please select a stream room', 'error')
      return
    }
    if (busy.current) return
    if (!canLock()) {
      addToast('This browser is too old for counting. Update it, or use another phone or computer.', 'error', { duration: 15000 })
      return
    }
    if (loadPending(form.location_id)) {
      setUnfinished(listPending())
      addToast('The last count of this room is not finished yet. Press "Finish now" first.', 'error')
      return
    }
    busy.current = true          // from here on: a second press while this is loading does nothing
    try { await startCount() } finally { busy.current = false }
  }

  const startCount = async () => {
    // Handle new streamer
    let streamerId = form.streamer_id
    if (showNewStreamer && newStreamerName.trim()) {
      try {
        const newUser = await createUser(newStreamerName.trim())
        streamerId = newUser.id
        setUsers(u => [...u, newUser])
        setForm(f => ({ ...f, streamer_id: newUser.id }))
        setShowNewStreamer(false)     // they are in the list now: a second Start must not create them again
        setNewStreamerName('')
      } catch (error) {
        addToast('Failed to create new user', 'error')
        return
      }
    }

    // Ledger rooms (Front Store / Master) have no streamer — nobody's sales
    // are being measured. The field is hidden for them; the counter stands in
    // as streamer_id (column is required) and reports exclude these rooms
    // from sales anyway (countRooms.js).
    if (!ledgerRoom && (!streamerId || streamerId === 'other')) {
      addToast('Please select or enter a streamer name', 'error')
      return
    }
    
    // Handle new counter
    let counterId = form.counted_by_id
    if (showNewCounter && newCounterName.trim()) {
      try {
        const existing = users.find(u => u.name.toLowerCase() === newCounterName.trim().toLowerCase())
        if (existing) {
          counterId = existing.id
        } else {
          const newUser = await createUser(newCounterName.trim())
          counterId = newUser.id
          setUsers(u => [...u, newUser])
        }
      } catch (error) {
        addToast('Failed to create new user', 'error')
        return
      }
    }
    
    if (!counterId || counterId === 'other') {
      addToast('Please select or enter who is counting', 'error')
      return
    }

    // Ledger count: the counter stands in for the (required) streamer column.
    if (ledgerRoom) streamerId = counterId

    await openSheet({ location_id: form.location_id, streamer_id: streamerId, counted_by_id: counterId })
  }

  // Loads the room and shows its sheet, with the saved numbers if there are any. If the room does not load, stay here:
  // the sheet would otherwise open on the rows of whichever room was opened before.
  const openSheet = async (who) => {
    const rows = await loadInventoryForLocation(who.location_id)
    if (!rows) return null
    return withDraftLock(who.location_id, who.counted_by_id, () => {
      const saved = loadDraft(who.location_id, who.counted_by_id, rows)
      // Stored even while it is empty, so a second tab of this browser works on the same count and not on a copy of it.
      const there = storedDraft(who.location_id, who.counted_by_id)
      const draft = saved || emptyDraft(who.counted_by_id, rows, there?.count_id)
      // The form decides which room and which people the count is filed under. It could be changed while the room was
      // loading, so put back what this sheet was opened for.
      setForm(f => ({ ...f, ...who }))
      showSheet(draft, there ? there.rev : saveDraft(who.location_id, draft), Boolean(saved))
      setStep(2)
      return draft
    })
  }

  const showSheet = (draft, rev, restored) => {
    const key = newCountId()
    countId.current = draft.count_id
    draftRev.current = rev || null
    sheetKey.current = key
    setSheet({ key, draft, restored })
  }

  const startOver = () => {
    const draft = emptyDraft(form.counted_by_id, inventory)
    showSheet(draft, saveDraft(form.location_id, draft), false)
  }

  // Has another tab of this browser done something with this count since this one last looked? An older tab must neither
  // write over that nor submit without it: it shows what the other one left, or stops if the count is being submitted
  // there, or has been.
  const followOther = (counterId) => {
    const there = storedDraft(form.location_id, counterId)
    const job = loadPending(form.location_id)?.id
    const sending = Boolean(job) && (job === countId.current || job === there?.count_id)
    if (!sending && storedRev(form.location_id, counterId) === draftRev.current) return false
    if (sending || !there) {
      sheetKey.current = null
      setUnfinished(listPending())
      setStep(1)
      addToast(sending
        ? 'This count is being submitted from another tab, so it cannot be changed here any more. What you just typed is not in it.'
        : 'This count was already submitted from another tab. Press Start Count for a new one.', 'info', { duration: 15000 })
      return true
    }
    const draft = loadDraft(form.location_id, counterId, inventory)
    showSheet(draft || emptyDraft(counterId, inventory, there.count_id), there.rev, Boolean(draft))
    addToast('This count was changed in another tab. These are the latest numbers.', 'info', { duration: 9000 })
    return true
  }

  // The notes column also carries the SOLD_MEASURE marker. How long that gets is only known at submit, and it depends on
  // which rows came in under the book — so the sheet reserves the longest it could be, and nothing the counter wrote is
  // ever cut off. LEFT_RESERVE is for the line about stock that could not be settled (withLeftLines).
  const notesMax = useMemo(() => {
    const worst = buildCountNotes('', inventory.map(i => ({ product_id: i.product_id, difference: -1 })), carriedSurplus, surplusUnknown)
    return MAX_COUNT_NOTES - LEFT_RESERVE - (worst ? worst.length + 1 : 0)
  }, [inventory, carriedSurplus, surplusUnknown])
  const images = useCountImages(inventory)
  const recheckIds = (counts) => rowsToRecheck(inventory, counts, carriedSurplus, surplusUnknown)
  // Looking and writing happen in one go, with nothing to wait for in between: the number is stored before the screen shows
  // it, so a page closed right after a digit loses nothing.
  // key = the sheet these numbers were typed on. One that has been replaced meanwhile has nothing more to store.
  const keepDraft = (d, key) => {
    if (key !== sheetKey.current || followOther(d.counter_id)) return true
    // Only the cursor moved on an empty sheet. Storing that would look like news to the other tabs.
    if (!worthKeeping(d) && storedDraft(form.location_id, d.counter_id)?.blank) return true
    draftRev.current = saveDraft(form.location_id, { ...d, count_id: countId.current }) || null
    return draftRev.current !== null
  }

  const handleSubmitCount = async (draft) => {
    const { counts, extras, notes: typedNotes } = draft
    // Every row needs a number (Gary 2026-12-22, approved on the test page). From 2026-07-03 until then a blank row was
    // recorded as 0 after a confirm; now "None left" is one tap, and a row nobody looked at stays visibly blank. The
    // sheet only offers Submit when nothing is blank and refuses an all-blank sheet by name (2026-07-06: a browser that
    // dropped every keystroke zeroed a whole room); this is the same rule once more, next to the write.
    if (busy.current || !inventory.length || blanksOf(inventory, counts).length) return
    if (followOther(draft.counter_id)) return
    const pressedOn = sheetKey.current

    // ---- Stale-room guard (L3) ----
    // If this room hasn't been counted in a long time, ANOTHER streamer
    // may have gone live in the gap and skipped counting. This count
    // would silently absorb that prior session — combined totals can
    // still pass audit but per-streamer attribution is meaningless.
    // L1 detects this server-side (merged_session_count), L2 alerts
    // proactively via cron — L3 is the last-line soft signal at submit
    // time. NEVER block; just confirm. Threshold tuned to typical
    // overnight gap (sessions are usually 12-18h apart) — 18h means
    // most legit counts skip the dialog entirely, only suspiciously
    // long gaps trigger it.
    const STALE_THRESHOLD_HOURS = 18
    try {
      const lastAtRoom = recentCounts
        .filter(c => c.location_id === form.location_id)
        .sort((a, b) => new Date(b.count_time) - new Date(a.count_time))[0]
      if (lastAtRoom?.count_time && !ledgerRoom) {
        // Ledger rooms have no sessions to merge — a long gap between
        // Master / Front Store counts is normal (weekly cadence), so the
        // "merged stream sessions" warning would only confuse the counter.
        const hoursAgo = (Date.now() - new Date(lastAtRoom.count_time).getTime()) / 3600000
        if (hoursAgo > STALE_THRESHOLD_HOURS) {
          const proceed = confirm(
            `⚠️ This room hasn't been counted in ${Math.round(hoursAgo)} hours.\n\n` +
            `If another streamer went live during this window without counting, this submission will merge multiple stream sessions and the audit won't be able to tell sales apart by streamer.\n\n` +
            `Click OK to submit anyway, or Cancel to double-check with the team first.`
          )
          if (!proceed) return  // user cancelled — don't even setSubmitting
        }
      }
    } catch (err) {
      // Guard is best-effort; never let it block a submit on its own bug.
      console.warn('[stale-room guard] failed, proceeding without prompt:', err)
    }

    busy.current = true
    setSubmitting(true)

    try {
      // Build count time from date and time inputs
      // Get local timezone offset and append it so Postgres doesn't convert to UTC
      const localDate = new Date(`${form.count_date}T${form.count_time}:00`)
      const tzOffset = -localDate.getTimezoneOffset()
      const tzHours = Math.floor(Math.abs(tzOffset) / 60).toString().padStart(2, '0')
      const tzMins = (Math.abs(tzOffset) % 60).toString().padStart(2, '0')
      const tzSign = tzOffset >= 0 ? '+' : '-'
      const countTimeString = `${form.count_date}T${form.count_time}:00${tzSign}${tzHours}:${tzMins}`
      
      // Calculate totals and build items
      let totalSold = 0
      let totalDiscrepancies = 0
      const items = []
      
      inventory.forEach(inv => {
        const expected = Math.floor(Number(inv.quantity)) || 0
        const actual = countValue(counts[inv.product_id])   // whole number, 0 to 100000; blanks never get this far
        const diff = actual - expected

        if (diff < 0) {
          totalSold += Math.abs(diff)
        } else if (diff > 0) {
          totalDiscrepancies += diff
        }

        items.push({
          id: newCountId(),       // made here so a request the browser sends twice cannot add the row twice
          product_id: inv.product_id,
          expected_qty: expected,
          actual_qty: actual,
          difference: diff
        })
      })
      
      const note = composeNotes(extras, typedNotes)
      const notes = buildCountNotes(note, items, carriedSurplus, surplusUnknown)
      if (note && !notes.endsWith(note)) {
        addToast('The notes are too long to save. Shorten them, then submit.', 'error')
        return
      }

      const nameOf = (id) => users.find(u => u.id === id)?.name
      const products = {}
      const carried = {}
      for (const inv of inventory) {
        const { id, name, brand, category, language } = inv.product || {}
        products[inv.product_id] = { id, name, brand, category, language }
        const c = carriedSurplus[inv.product_id]
        if (c) carried[inv.product_id] = { streak: c.streak, since: c.since }
      }

      // The whole job in one record. runCount writes it step by step and keeps it in localStorage, so a refresh or a lost
      // connection continues it instead of starting it again (src/lib/countSubmit.js).
      //
      // POLICY (Gary 2026-07-14 "先转库才可以有库存"): a stream count may only
      // DECREMENT room inventory (sales / shrink). It must NOT create inventory
      // upward. Stock only enters a room via a recorded transfer (Move
      // Inventory), which decrements the source location. Silently absorbing a
      // "+extra" here was the ROOT CAUSE of the dual-location double-count: the
      // room quantity went up but the source (e.g. Master) was never
      // decremented, so the same units were counted twice and the total
      // inflated over time. Positive diffs are still recorded in
      // stream_count_items (audit) + surfaced in the report/Lark as
      // "needs transfer-in", but they no longer touch inventory: `rows` only
      // holds the negative ones.
      const job = {
        id: countId.current,
        location_id: form.location_id,
        stage: 'header',
        header: {
          location_id: form.location_id,
          streamer_id: form.streamer_id,
          counted_by_id: form.counted_by_id,
          count_time: countTimeString,
          status: totalDiscrepancies > 0 ? 'has_discrepancies' : 'complete',
          total_sold: totalSold,
          total_discrepancies: totalDiscrepancies,
          notes
        },
        items,
        // A zero-grace row the counter found goods on: restart its 48h clock so
        // the row stays on the next sheet while the dispute is open (the found
        // units themselves are NOT written — positive diffs never are). Must
        // happen BEFORE the header is created or the R2 rule reads the stamp as
        // "book touched after the count" and voids this count's own surplus.
        touch: items.filter(i => i.expected_qty === 0 && i.actual_qty > 0).map(i => i.product_id),
        rows: items.filter(i => i.difference < 0).map(i => {
          const inv = inventory.find(r => r.product_id === i.product_id)
          return newRow(i.product_id, i.difference, { inv: inv.id, before: Number(inv.quantity), at: inv.last_updated ?? null })
        }),
        view: {
          room: locations.find(l => l.id === form.location_id)?.name,
          streamer: nameOf(form.streamer_id),
          counted_by: nameOf(form.counted_by_id),
          count_time: localDate.toISOString(),
          note, products, carried, surplusUnknown
        }
      }
      // Is the stock still what this sheet was opened with? (A row that is only on the sheet as a reminder has none.)
      const changed = (stock) => inventory.some(inv => {
        const now = stock.get(inv.product_id)
        const was = [Number(inv.quantity) || 0, '', inv.last_updated ?? null]
        return !stillStands(countValue(counts[inv.product_id]), was, now?.quantity ?? 0, now?.at ?? null)
      })
      const outcome = await withRoomLock(form.location_id, async () => {
        if (loadPending(form.location_id)) return 'busy'   // another tab is on it, or left one unfinished
        // Corrected in another tab since the button was pressed: that is what the sheet shows now, and not what is in `job`.
        if (sheetKey.current !== pressedOn || followOther(draft.counter_id)) return 'other'
        return writeAndReport(job, false, changed)         // its first act is to store the job, which closes the other tabs
      })
      if (outcome === 'moved') {
        // The stock of this room changed after this sheet was opened: goods were moved, or somebody else filed a count.
        // Read it again; the numbers stay, except on the rows that changed.
        keepDraft(draft, sheetKey.current)
        const next = await openSheet({ location_id: form.location_id, streamer_id: form.streamer_id, counted_by_id: form.counted_by_id })
        if (!next) setStep(1)
        else addToast(next.recheck.some(id => !next.counts[id])
          ? 'Something in this room was moved or counted by somebody else meanwhile. Please count the marked rows again, then submit.'
          : 'Something in this room was moved or counted by somebody else meanwhile. Check your numbers, then submit again.', 'info', { duration: 15000 })
      }
      if (outcome === 'busy') {
        setUnfinished(listPending())
        setStep(1)
        addToast('Another count of this room is not finished yet. Finish it first — your numbers are kept.', 'error')
      }
    } catch (error) {
      console.error('Error submitting count:', error)
      addToast('Failed to submit count', 'error')
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  // "Finish now": continue a count that was interrupted, from wherever it stopped.
  const finishUnfinished = async (locationId) => {
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    try {
      const outcome = await withRoomLock(locationId, async () => {
        const job = loadPending(locationId)          // read again: another tab may have finished it
        if (!job) return 'gone'
        await (job.kind === 'undo' ? undoCount(job) : writeAndReport(job, true))
      })
      if (outcome === 'busy') addToast('This count is being saved in another tab.', 'info')
      if (outcome === 'gone') addToast('This count is already finished.', 'info')
    } catch (error) {
      console.error('Error finishing count:', error)
      addToast('Could not finish the count. Check the internet and press "Finish now" again.', 'error')
    } finally {
      setUnfinished(listPending())
      busy.current = false
      setSubmitting(false)
    }
  }

  // What a count and its Undo both need.
  const stockIo = (room) => ({
    // The rows left alone go into the notes, for whoever follows up. Always built on what the counter wrote, so a repeat
    // writes the same text; an Undo adds its lines to those of the count.
    noteLeft: (p) => {
      const undo = p.kind === 'undo'
      const lines = p.rows.filter(needsCheck)
        .map(r => leftLine({ name: p.view.products[r.product_id]?.name, qty: Math.abs(r.delta), id: r.product_id, why: r.why, undo }))
      if (!undo) p.view.leftLines = lines
      const { notes, cut } = withLeftLines(p.header.notes || '', undo ? [...(p.view.leftLines || []), ...lines] : lines, MAX_COUNT_NOTES)
      p.view.leftCut = cut
      return patchStreamCount(p.id, { notes })
    },
    getHeader: fetchStreamCountHead,
    removeHeader: (id) => softDeleteStreamCount(id),
    measuredSince: fetchMeasuredSince,
    readQuantities: (ids) => fetchRoomQuantities(room, ids),
    writeIfUnchanged: setQuantityIfUnchanged
  })
  const NO_STORAGE = 'This browser cannot store anything more, so nothing was submitted. Close other tabs of this site or free some space, then try again.'

  const writeAndReport = async (job, resume, changed) => {
    const room = job.location_id
    const counter = job.header.counted_by_id
    try {
      await runCount(job, {
        save: () => savePending(job),
        recorded: () => {
          if (countId.current === job.id) sheetKey.current = null
          clearDraft(room, counter, job.id)
        },
        drop: ({ newId, saved } = {}) => {
          clearPending(room)
          if (saved) clearDraft(room, counter, job.id)
          // That id now belongs to a removed count, so the next try needs another one.
          if (newId) {
            countId.current = renewDraftId(room, counter)
            draftRev.current = storedRev(room, counter)
          }
        },
        // Best-effort: a failed stamp only means the row ages out on the old
        // clock — never block the count over it.
        touch: (ids) => pool(ids, PARALLEL, id => touchInventoryLastUpdated(id, room).catch(touchErr =>
          console.warn('[zero-grace] last_updated stamp failed (row will age out on the old clock):', touchErr))),
        insertHeader: createStreamCount,
        patchHeader: patchStreamCount,
        items: fetchCountedItems,
        insertItems: createStreamCountItems,
        ...stockIo(room)
      }, { resume, changed })
    } catch (error) {
      if (error instanceof CountAlreadySaved) {
        addToast('This count was already submitted.', 'info')
        setStep(1)
      } else if (error instanceof CountNotSaved && error.why === 'moved') {
        return 'moved'
      } else if (error instanceof CountNotSaved && error.why === 'storage') {
        addToast(NO_STORAGE, 'error', { duration: 15000 })
      } else if (error instanceof CountNotSaved && error.why === 'taken') {
        addToast('This room was already submitted from another tab, with other numbers. If yours is a new count, press Submit again — your numbers are still here.', 'error', { duration: 15000 })
      } else if (error instanceof CountNotSaved) {
        console.error('[stream-count] not saved:', error)
        addToast(
          !resume ? 'Not saved. Your numbers are still here — check the internet and submit again.'
            : error.why === 'newer' ? 'A newer count of this room was submitted, so this one was not added. If it is still needed, press Start Count — your numbers are still here.'
              : error.why === 'deleted' ? 'That count was deleted, so there is nothing left to finish.'
                : 'That count was never saved. Press Start Count — your numbers are still here.',
          'error', { duration: 9000 })
      } else {
        console.error('[stream-count] unfinished:', error)
        setUnfinished(listPending())
        setStep(1)
        addToast('The connection dropped before the count was finished. Press "Finish now" — nothing is counted twice.', 'error', { duration: 9000 })
      }
      return
    }
    try {
      await showReport(job)
    } catch (error) {
      console.error('[stream-count] saved, but the report failed:', error)
      clearPending(room)
      setStep(1)
      addToast('Your count is saved, but the report could not be shown. It is under Recent Counts.', 'info', { duration: 9000 })
    }
  }

  // Not awaited anywhere: a list that fails to reload must not make a saved count look failed.
  const refreshRecent = () => fetchRecentStreamCounts(10).then(setRecentCounts)
    .catch(err => console.warn('[stream-count] recent counts not refreshed:', err))

  // Undo gives back exactly the rows that were deducted, with the same protection and the same record as a submit, so
  // after a dropped connection or a closed page "Finish now" continues it instead of adding the stock twice.
  const undoCount = async (job) => {
    const { view } = job
    const room = job.location_id
    try {
      // Removing = soft-delete the count (set deleted=true). Hard-deleting was
      // the original cause of "Lark says X but DB has no row" — we
      // keep the row now so the audit trail matches the Lark
      // notification that already fired. The recent list hides
      // deleted rows so Session History stays clean.
      await runUndo(job, { save: () => savePending(job), drop: () => clearPending(room), ...stockIo(room) })
    } catch (error) {
      console.error('Undo failed:', error)
      if (error instanceof CountNotSaved) {
        addToast(error.why === 'storage' ? NO_STORAGE : 'That count was already removed.', 'error', { duration: 15000 })
        return
      }
      setUnfinished(listPending())
      setStep(1)
      addToast('Undo is not finished. Check the internet, then press "Finish now".', 'error', { duration: 15000 })
      return
    }
    clearPending(room)
    const missed = [...job.unsure, ...job.rows.filter(needsCheck).map(r => r.product_id)].map(id => view.products[id]?.name || id)
    if (missed.length) {
      addToast(`Count removed. The stock of these was changed by somebody else and was NOT given back — tell a manager: ${missed.join(', ')}${view.leftCut ? '. The notes were full, so write these down.' : ''}`, 'error', { duration: 60000 })
    } else {
      addToast('Undone — stream count reverted, inventory restored', 'info')
    }
    refreshRecent()
    // Send user back to step 1 so they can redo
    setStep(1)

    // Fire-and-forget Lark "undone" follow-up. The original
    // stream_count Lark already went out by the time the Undo
    // toast appears — Lark doesn't support recall, so we send a
    // second message so the room group knows the prior numbers
    // are void. Same dual-target dispatch as the original.
    try {
      fetch('/api/lark-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'stream_count_undone',
          roomName: view.room || 'Unknown room',
          streamerName: view.streamer || 'Unknown',
          countedByName: view.counted_by || 'Unknown',
        }),
      }).catch(err => console.error('[lark-notify] stream_count_undone request failed:', err))
    } catch (err) {
      console.error('[lark-notify] failed to build stream_count_undone payload:', err)
    }
  }

  // Everything that happens once a count is completely written: the report, the messages, Undo. Works from the job alone,
  // because after a refresh there is no form and no sheet to read from.
  const showReport = async (job) => {
      const { items, view } = job
      const room = job.location_id
      const { surplusUnknown, carried: carriedSurplus } = view
      const localDate = new Date(view.count_time)
      const totalSold = job.header.total_sold
      const totalDiscrepancies = job.header.total_discrepancies
      const ledger = isLedgerRoomName(view.room)

      // Rows whose stock was changed by somebody else while this count was being written: not touched, listed for a
      // manager here and in the notes (noteLeft). 'newer' ones need nothing: the later count already settled them.
      const stuck = job.rows.filter(r => r.state === 'manual').map(r => ({
        product: view.products[r.product_id], product_id: r.product_id, qty: -r.delta, before: r.before, now: r.now, why: r.why
      }))

      // Build report
      // Qualify every sold figure by how trustworthy the expected it came from
      // was. `sold` is expected - actual, so it is only a fact when expected was
      // a fact. A SKU the room was ALREADY counting above the books had a wrong
      // expected, and the surplus can hide an arbitrary amount of real selling
      // underneath it — reporting a bare number there is how 42 OP-13 blisters
      // left Packheads booked as zero sales (2026-08-05).
      const soldItems = items
        .filter(i => i.difference < 0)
        .map(i => {
          return {
            product: view.products[i.product_id],
            expected: i.expected_qty,
            actual: i.actual_qty,
            sold: Math.abs(i.difference),
            // 'at_least': the books were already short, so this is a floor.
            // 'unverified': the lookup that decides between the two failed, so
            // we do not know which this is. Calling it 'exact' would be an
            // assertion made out of an outage.
            measure: surplusUnknown
              ? 'unverified'
              : (carriedSurplus[i.product_id] ? 'at_least' : 'exact')
          }
        })

      // Still above the books after this count. Sales for these SKUs are not
      // zero — they are UNKNOWN, and stay unknown until a Move accounts for the
      // surplus. `streak` says how many counts in a row have reported it, which
      // is what turns "new discrepancy" into "nobody has fixed this since X".
      // Where else the company holds these SKUs. A surplus the rest of the
      // system can cover is a filing error — a Move closes it and the total
      // never changes. One it cannot cover has no source at all, and no amount
      // of moving stock will produce it. Looked up here rather than at load
      // time because it is only needed for the handful that came up over, and
      // a SKU can go surplus for the first time in this very count.
      let elsewhereMap = null
      try {
        elsewhereMap = await fetchStockElsewhere(
          items.filter(i => i.difference > 0).map(i => i.product_id),
          room
        )
      } catch (elsewhereErr) {
        // Leave it null. Reporting "no source anywhere" because a query failed
        // would send people to recount a room over an outage.
        console.warn('[open-surplus] elsewhere lookup failed — surplus will be reported unclassified:', elsewhereErr)
      }

      const discrepancyItems = items
        .filter(i => i.difference > 0)
        .map(i => {
          const carried = carriedSurplus[i.product_id]
          const other = elsewhereMap ? (elsewhereMap.get(i.product_id) || { units: 0, sources: [] }) : null
          return {
            product: view.products[i.product_id],
            expected: i.expected_qty,
            actual: i.actual_qty,
            extra: i.difference,
            streak: (carried?.streak || 0) + 1,
            since: carried?.since || null,
            // null = we could not check, which is neither "fixable" nor "no source"
            elsewhere: other ? other.units : null,
            sources: other ? other.sources.slice(0, 3) : [],
            fixable: other ? other.units >= i.difference : null
          }
        })
      
      setReport({
        stream_count_id: job.id,           // surface the saved ID so the
                                           // success screen can deep-link
                                           // into per-stream reconciliation
        location: view.room,
        location_name: view.room,
        streamer: view.streamer,
        counted_by: view.counted_by,
        count_time: localDate,
        total_sold: totalSold,
        total_discrepancies: totalDiscrepancies,
        sold_items: soldItems,
        discrepancy_items: discrepancyItems,
        stuck_items: stuck,
        stuck_cut: view.leftCut || 0,
        note: view.note || null,
        status: totalDiscrepancies > 0 ? 'has_discrepancies' : 'complete'
      })

      // From here on a refresh must not send the messages below a second time.
      clearPending(room)

      refreshRecent()

      const undo = async () => {
        if (busy.current) return
        busy.current = true
        try {
          const outcome = await withRoomLock(room, async () => {
            if (loadPending(room)) return 'busy'
            await undoCount(undoJob(job))
          })
          if (outcome === 'busy') addToast('Another count of this room is not finished yet. Press "Finish now" on it first.', 'error')
        } catch (err) {
          console.error('Undo failed:', err)
          addToast('Undo did not work. Check the internet and try again.', 'error', { duration: 60000, action: { label: 'Try again', onClick: undo } })
        } finally {
          busy.current = false
          setUnfinished(listPending())
        }
      }

      addToast(
        ledger
          ? `Count submitted! ${totalSold} short vs book (not sales).`
          : `Count submitted! ${totalSold} items sold.`,
        'success',
        { action: { label: 'Undo', onClick: undo } }
      )

      // Fire-and-forget Lark notification: brief to main group, detailed to
      // the room's group. Never block the UI on this; failures are logged but
      // never roll back the count.
      try {
        const roomName = view.room || 'Unknown room'
        const streamerName = view.streamer || 'Unknown'
        const countedByName = view.counted_by || 'Unknown'

        const formatProductName = (p) => {
          if (!p) return 'Unknown product'
          // Strip the trailing category from the product name to get the launch
          // (matches the convention used in the rest of the app)
          const launch = p.category && p.name
            ? p.name.replace(new RegExp(`\\s*${p.category}\\s*$`, 'i'), '').trim() || p.name
            : p.name || ''
          return `${p.brand || '?'} | ${launch} | ${p.category || '?'} | ${p.language || '?'}`
        }

        const soldForLark = soldItems.map(i => ({
          name: formatProductName(i.product),
          quantity: i.sold,
          atLeast: i.measure === 'at_least',
          unverified: i.measure === 'unverified'
        }))
        const discrepancyForLark = discrepancyItems.map(i => ({
          name: formatProductName(i.product),
          extra: i.extra,
          streak: i.streak,
          since: i.since,
          fixable: i.fixable,
          elsewhere: i.elsewhere,
          sources: i.sources
        }))

        fetch('/api/lark-notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'stream_count',
            roomName,
            streamerName,
            countedByName,
            totalSold,
            totalDiscrepancies,
            soldItems: soldForLark,
            discrepancyItems: discrepancyForLark,
            note: view.note.slice(0, 1000) || undefined
          })
        }).catch(err => console.error('[lark-notify] stream_count request failed:', err))
      } catch (err) {
        console.error('[lark-notify] failed to build stream_count payload:', err)
      }

      // Auto-reconcile — fire-and-forget. Only TikTok Packheads is wired
      // to the TikTok seller-center cookie + product mappings, so we gate
      // strictly on that one room. Other TikTok rooms (RocketsHQ, etc.)
      // would each need their own auth + mapping before they can be
      // reconciled, so don't even fire the request for them. The function
      // takes ~30s server-side; result shows up in /audit-history when
      // done, with failures persisted there as well.
      // Use sendBeacon when available so the request survives the user
      // closing the tab / navigating away immediately after submit. We saw
      // Yazi's 5/13 count never trigger reconciliation because the plain
      // fetch was cancelled by the browser before it reached Vercel.
      // sendBeacon is fire-and-forget by design and the browser guarantees
      // delivery even during unload — but it only supports POST + a Blob
      // body, so we don't get to inspect the response. The server still
      // writes a "running" row immediately so we can see the run started.
      // Fallback to fetch on older browsers (older Safari before iOS 13).
      try {
        const locName = view.room || ''
        if (/TikTok\s*Packheads/i.test(locName)) {
          const url = '/api/auto-reconcile'
          const payload = JSON.stringify({
            count_id: job.id,
            trigger: 'auto_after_count',
          })
          // fetch with keepalive, not sendBeacon: a beacon can't carry the
          // X-LV-Session header the route now requires (D-20261021-04), and
          // keepalive also lets the request outlive a page unload.
          fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: true,
          }).catch(err => console.error('[auto-reconcile] request failed:', err))
          addToast('Auto-reconcile started — check Audit History in ~30 seconds.', 'info')
        }
      } catch (err) {
        console.error('[auto-reconcile] failed to fire:', err)
      }

      setStep(3)
  }

  const handleNewCount = () => {
    setStep(1)
    setForm({
      location_id: '',
      streamer_id: '',
      counted_by_id: '',
      count_time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
      count_date: new Date().toLocaleDateString('en-CA') // local YYYY-MM-DD
    })
    setSheet(null)
    setReport(null)
    setShowNewStreamer(false)
    setShowNewCounter(false)
    setNewStreamerName('')
    setNewCounterName('')
  }

  const toggleReportExpand = async (countId) => {
    if (expandedReport === countId) {
      setExpandedReport(null)
      setExpandedReportItems([])
    } else {
      setExpandedReport(countId)
      try {
        const items = await fetchStreamCountItems(countId)
        setExpandedReportItems(items)
      } catch (error) {
        console.error('Error loading report items:', error)
      }
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="spinner"></div>
      </div>
    )
  }

  return (
    <div className="fade-in">
      {/* While counting they go to the top and above the phone's full-screen sheet: at the bottom they would cover Submit.
          (.toast is position:fixed at the bottom by itself, hence !static.) */}
      {createPortal(
        <ToastContainer toasts={toasts} removeToast={removeToast} place={step === 2 ? 'top-3 right-3 left-3 lg:left-auto lg:max-w-md z-[70] [&>.toast]:!static' : undefined} />,
        document.body
      )}
      
      {/* Header */}
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="font-display text-2xl font-bold text-white flex items-center gap-3">
            <ClipboardList className="text-vault-gold" />
            Stream Counts
          </h1>
          <p className="text-gray-400 mt-1">Count inventory before each stream to record what the previous session sold</p>
        </div>
      </div>

      <Instructions>
        <div className="space-y-3 text-gray-300">
          <p className="font-medium text-white">Before you start streaming, count what's left in the room from the previous session:</p>
          <ol className="list-decimal list-inside space-y-2 ml-2">
            <li>Select your <span className="text-vault-gold">Stream Room</span> from the dropdown</li>
            <li>Select <span className="text-vault-gold">Streamer</span> — <em className="text-gray-400 not-italic">the person who ran the PREVIOUS session (whose sales we're recording)</em></li>
            <li>Select <span className="text-vault-gold">Counted By</span> (you — the one doing the count right now)</li>
            <li>Click <span className="text-vault-gold">Start Count</span></li>
            <li>Physically count <span className="text-vault-gold">every product</span> in the room and enter the quantity you see. Each one needs a number</li>
            <li>None in the room = tap <span className="text-vault-gold">None left</span> on a phone, or type <span className="text-vault-gold">0</span> on a computer</li>
            <li>Something in the room that is not on the list? Use <span className="text-vault-gold">Item not on the list</span></li>
            <li>Click <span className="text-vault-gold">Submit count</span>. It may ask you to count a few products again — just enter what you see</li>
          </ol>
          <div className="mt-4 p-3 bg-vault-surface rounded border border-vault-border">
            <p className="font-medium text-white mb-2">This is a blind count:</p>
            <ul className="space-y-1">
              <li>You will <span className="text-white">not</span> see the system's expected numbers while counting — just enter what you physically count.</li>
              <li>Your numbers are saved on this device while you count. If the page closes, start the same room again within 12 hours and they come back.</li>
              <li>After you submit, the <span className="text-vault-gold">report</span> shows what sold and flags any discrepancies for the manager to review.</li>
            </ul>
          </div>
          <p className="text-amber-400 text-xs mt-3">⚠️ Count BEFORE your stream starts — do it as soon as you arrive at the room.</p>
        </div>
      </Instructions>

      {step !== 1 && (
        <div className="mb-4">
          <button onClick={handleNewCount} className="btn btn-secondary">
            New Count
          </button>
        </div>
      )}

      {step !== 2 && unfinished.map(p => {
        const open = p.rows.filter(r => r.state === 'todo').length
        const recorded = p.stage === 'deduct' || p.stage === 'finish'
        return (
          <div key={p.location_id} data-unfinished className="mb-4 flex flex-wrap items-center gap-4 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4">
            <div className="min-w-0 flex-1 text-sm text-amber-100">
              <p className="font-semibold text-amber-300">{p.kind === 'undo' ? 'Undo' : 'Count'} not finished: {p.view.room}</p>
              <p>{p.kind === 'undo'
                ? `The count is being taken back. ${open} stock update${open === 1 ? '' : 's'} still to do.`
                : recorded
                ? `The count is saved. ${open} stock update${open === 1 ? '' : 's'} still to do.`
                : 'The connection dropped while it was being saved.'}{' '}Press Finish now — nothing is counted twice.</p>
            </div>
            <button type="button" onClick={() => finishUnfinished(p.location_id)} disabled={submitting} className="btn btn-primary">
              {submitting ? 'Finishing…' : 'Finish now'}
            </button>
          </div>
        )
      })}

      {/* Step 1: Select Room & People */}
      {step === 1 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <div className="card">
              <h2 className="font-display text-lg font-semibold text-white mb-6">Start New Count</h2>
              
              {/* Stream Room */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Stream Room *
                </label>
                <select
                  name="location_id"
                  value={form.location_id}
                  onChange={handleFormChange}
                  required
                >
                  <option value="">Select stream room...</option>
                  {locations.map(loc => (
                    <option key={loc.id} value={loc.id}>{loc.name}</option>
                  ))}
                </select>
              </div>
              
              {/* Streamer (sales attributed to). Hidden for ledger rooms
                  (Front Store / Master) — nobody streams there and the diff
                  is shortfall, not anyone's sales. */}
              {!ledgerRoom && (
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Streamer (sales go to) *
                </label>
                <select
                  name="streamer_id"
                  value={showNewStreamer ? 'other' : form.streamer_id}
                  onChange={handleFormChange}
                  required
                >
                  <option value="">Select streamer...</option>
                  {roomPeople.map(user => (
                    <option key={user.id} value={user.id}>{user.name}</option>
                  ))}
                  {narrowed && <option value={SHOW_EVERYONE}>Show everyone…</option>}
                  <option value="other">+ Add New Streamer</option>
                </select>

                {showNewStreamer && (
                  <input
                    type="text"
                    value={newStreamerName}
                    onChange={(e) => setNewStreamerName(e.target.value)}
                    placeholder="Enter new streamer name..."
                    className="mt-2"
                    autoFocus
                  />
                )}
              </div>
              )}
              
              {/* Counted By */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Counted By *
                </label>
                <select
                  name="counted_by_id"
                  value={showNewCounter ? 'other' : form.counted_by_id}
                  onChange={handleFormChange}
                  required
                >
                  <option value="">Who is counting...</option>
                  {roomPeople.map(user => (
                    <option key={user.id} value={user.id}>{user.name}</option>
                  ))}
                  {narrowed && <option value={SHOW_EVERYONE}>Show everyone…</option>}
                  <option value="other">+ Add New Person</option>
                </select>
                
                {showNewCounter && (
                  <input
                    type="text"
                    value={newCounterName}
                    onChange={(e) => setNewCounterName(e.target.value)}
                    placeholder="Enter name..."
                    className="mt-2"
                    autoFocus
                  />
                )}
              </div>
              
              {/* Date & Time */}
              <div className="grid grid-cols-2 gap-4 mb-6">
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-2">
                    Date *
                  </label>
                  <input
                    type="date"
                    name="count_date"
                    value={form.count_date}
                    onChange={handleFormChange}
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-2">
                    Time *
                  </label>
                  <input
                    type="time"
                    name="count_time"
                    value={form.count_time}
                    onChange={handleFormChange}
                    required
                  />
                </div>
              </div>
              
              <button 
                onClick={handleStartCount}
                className="btn btn-primary w-full"
              >
                <Play size={20} />
                Start Count
              </button>
            </div>
          </div>
          
          {/* Recent Counts Sidebar */}
          <div>
            <div className="card">
              <button 
                onClick={() => setShowHistory(!showHistory)}
                className="w-full flex items-center justify-between text-left"
              >
                <h3 className="font-display text-lg font-semibold text-white flex items-center gap-2">
                  <History size={20} className="text-gray-400" />
                  Recent Counts
                </h3>
                {showHistory ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
              </button>
              
              {showHistory && (
                <div className="mt-4 space-y-3">
                  {recentCounts.length === 0 ? (
                    <p className="text-gray-500 text-sm">No counts yet</p>
                  ) : (
                    recentCounts.map(count => (
                      <div 
                        key={count.id} 
                        className="p-3 bg-vault-dark rounded-lg border border-vault-border cursor-pointer hover:border-vault-gold/30 transition-colors"
                        onClick={() => toggleReportExpand(count.id)}
                      >
                        <div className="flex justify-between items-start">
                          <div>
                            <p className="text-sm font-medium text-white">
                              {count.location?.name?.replace('Stream Room - ', '')}
                            </p>
                            <p className="text-xs text-gray-400">
                              {isLedgerRoomName(count.location?.name)
                                ? count.counted_by?.name || count.streamer?.name
                                : count.streamer?.name} • {new Date(count.count_time).toLocaleDateString()}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-medium text-vault-gold">
                              {count.total_sold} {isLedgerRoomName(count.location?.name) ? 'short vs book' : 'sold'}
                            </p>
                            {count.total_discrepancies > 0 && (
                              <p className="text-xs text-amber-400">
                                +{count.total_discrepancies} discrepancy
                              </p>
                            )}
                          </div>
                        </div>
                        
                        {expandedReport === count.id && (
                          <div className="mt-3 pt-3 border-t border-vault-border">
                            <p className="text-xs text-gray-400 mb-2">
                              Counted by: {count.counted_by?.name}
                            </p>
                            {expandedReportItems.filter(i => i.difference !== 0).length === 0 ? (
                              <p className="text-xs text-gray-500">No changes recorded</p>
                            ) : (
                              <div className="space-y-1">
                                {expandedReportItems
                                  .filter(i => i.difference !== 0)
                                  .map(item => (
                                    <div key={item.id} className="flex justify-between text-xs">
                                      <span className="text-gray-300 truncate mr-2">
                                        {item.product?.name}
                                      </span>
                                      <span className={item.difference < 0 ? 'text-green-400' : 'text-amber-400'}>
                                        {item.difference < 0
                                          ? `${Math.abs(item.difference)} ${isLedgerRoomName(count.location?.name) ? 'short' : 'sold'}`
                                          : `+${item.difference}`}
                                      </span>
                                    </div>
                                  ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Step 2: Count Sheet — src/components/count/CountSheet.jsx. It gets no book quantity on screen: the count is blind. */}
      {step === 2 && sheet && (inventory.length === 0 ? (
        <div className="card text-center py-12">
          <Package className="mx-auto text-gray-600 mb-4" size={48} />
          <p className="text-gray-400">No inventory in this room</p>
          <button onClick={handleNewCount} className="btn btn-secondary mt-4">
            Select Different Room
          </button>
        </div>
      ) : (
        <CountSheet
          key={sheet.key}
          rows={inventory}
          images={images}
          room={(locations.find(l => l.id === form.location_id)?.name || '').replace('Stream Room - ', '')}
          subtitle={`${ledgerRoom ? '' : `Streamer: ${users.find(u => u.id === form.streamer_id)?.name} • `}Counting: ${users.find(u => u.id === form.counted_by_id)?.name} • ${form.count_date} @ ${form.count_time}`}
          initial={sheet.draft}
          restored={sheet.restored}
          notesMax={notesMax}
          submitting={submitting}
          recheckIds={recheckIds}
          loadCatalog={loadCatalog}
          onDraft={(d) => keepDraft(d, sheet.key)}
          onSubmit={handleSubmitCount}
          onLeave={() => setStep(1)}
          onStartOver={startOver}
          say={addToast}
        />
      ))}

      {/* Step 3: Report */}
      {step === 3 && report && (
        <div className="max-w-2xl mx-auto">
          <div className="card">
            <div className="text-center mb-6">
              {report.status === 'complete' ? (
                <CheckCircle className="mx-auto text-green-400 mb-3" size={48} />
              ) : (
                <AlertTriangle className="mx-auto text-amber-400 mb-3" size={48} />
              )}
              <h2 className="font-display text-xl font-bold text-white">
                Count Submitted
              </h2>
            </div>
            
            {/* Report Header */}
            <div className="bg-vault-dark rounded-lg p-4 mb-6">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-gray-400">{isLedgerRoomName(report.location_name) ? 'Room' : 'Stream Room'}</p>
                  <p className="text-white font-medium">{report.location}</p>
                </div>
                {!isLedgerRoomName(report.location_name) && (
                <div>
                  <p className="text-gray-400">Streamer</p>
                  <p className="text-white font-medium">{report.streamer}</p>
                </div>
                )}
                <div>
                  <p className="text-gray-400">Counted By</p>
                  <p className="text-white font-medium">{report.counted_by}</p>
                </div>
                <div>
                  <p className="text-gray-400">Time</p>
                  <p className="text-white font-medium">
                    {report.count_time.toLocaleDateString()} @ {report.count_time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
            </div>

            {/* Notes from the counter — anomalies / extra items reported at
                count time. whitespace-pre-wrap keeps one-per-line entries on
                their own lines. */}
            {report.note && (
              <div className="bg-vault-dark rounded-lg p-4 mb-6">
                <p className="text-gray-400 text-sm mb-1">Notes</p>
                <p className="text-white whitespace-pre-wrap">{report.note}</p>
              </div>
            )}

            {/* Items Sold — or, for ledger rooms, unexplained shortfall */}
            {report.sold_items.length > 0 && (
              <div className="mb-6">
                <h3 className="font-display text-lg font-semibold text-white mb-3 flex items-center gap-2">
                  <CheckCircle size={20} className="text-green-400" />
                  {isLedgerRoomName(report.location_name)
                    ? `Short vs Book (${report.total_sold} total — NOT sales; the ledger already records sales)`
                    : `Items Sold (${report.total_sold} total)`}
                </h3>
                <div className="bg-green-400/10 rounded-lg border border-green-400/30 overflow-hidden">
                  <table>
                    <thead>
                      <tr className="border-b border-green-400/30">
                        <th className="text-green-400">Product</th>
                        <th className="text-right text-green-400">Was</th>
                        <th className="text-right text-green-400">Now</th>
                        <th className="text-right text-green-400">{isLedgerRoomName(report.location_name) ? 'Short' : 'Sold'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.sold_items.map((item, idx) => (
                        <tr key={idx} className="border-b border-green-400/10 last:border-0">
                          <td className="text-white">{item.product?.name}</td>
                          <td className="text-right text-gray-400">{item.expected}</td>
                          <td className="text-right text-gray-400">{item.actual}</td>
                          <td className="text-right text-green-400 font-medium">
                            {item.measure === 'at_least' ? `≥ ${item.sold}`
                              : item.measure === 'unverified' ? `${item.sold} ?` : item.sold}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {report.sold_items.some(i => i.measure === 'at_least') && (
                  <p className="text-xs text-green-400/80 mt-2">
                    <b>≥</b> — this room was already counting that SKU above the books, so
                    "Was" understates what was on the shelf and the real number sold can only
                    be higher.
                  </p>
                )}
                {report.sold_items.some(i => i.measure === 'unverified') && (
                  <p className="text-xs text-amber-400/80 mt-2">
                    <b>?</b> — we could not check whether this room was already above the
                    books, so none of these figures are confirmed. Treat them as unverified,
                    not exact.
                  </p>
                )}
              </div>
            )}
            
            {/* Discrepancies */}
            {report.discrepancy_items.length > 0 && (
              <div className="mb-6">
                <h3 className="font-display text-lg font-semibold text-white mb-3 flex items-center gap-2">
                  <AlertTriangle size={20} className="text-amber-400" />
                  Found beyond system
                </h3>
                <div className="bg-amber-400/10 rounded-lg border border-amber-400/30 overflow-hidden">
                  <table>
                    <thead>
                      <tr className="border-b border-amber-400/30">
                        <th className="text-amber-400">Product</th>
                        <th className="text-right text-amber-400">Expected</th>
                        <th className="text-right text-amber-400">Counted</th>
                        <th className="text-right text-amber-400">Extra</th>
                        <th className="text-amber-400">What to do</th>
                        <th className="text-right text-amber-400">Unresolved for</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.discrepancy_items.map((item, idx) => (
                        <tr key={idx} className="border-b border-amber-400/10 last:border-0">
                          <td className="text-white">{item.product?.name}</td>
                          <td className="text-right text-gray-400">{item.expected}</td>
                          <td className="text-right text-gray-400">{item.actual}</td>
                          <td className="text-right text-amber-400 font-medium">+{item.extra}</td>
                          {/* "Record a Move" is only an instruction where there is
                              somewhere to move stock FROM. Printing it against a SKU
                              the company holds nowhere else is why one of these has
                              now been reported eleven counts running. */}
                          <td className="text-xs">
                            {item.fixable === true ? (
                              <span className="text-emerald-300">
                                Move in from {(item.sources || []).map(s => `${s.name} (${s.qty})`).join(', ') || 'another room'}
                              </span>
                            ) : item.fixable === false ? (
                              <span className="text-amber-300">
                                No source anywhere — needs a physical recount, do not adjust stock
                              </span>
                            ) : (
                              <span className="text-gray-400">
                                Could not check other rooms — unresolved
                              </span>
                            )}
                          </td>
                          <td className="text-right text-amber-400/80">
                            {item.streak > 1
                              ? `${item.streak} counts in a row`
                              : 'first time'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-amber-400/80 mt-2">
                  ⚠️ These were <b>NOT</b> added to inventory — a count can't add stock.
                  Where the goods exist in another room, recording a <b>Move</b> into{' '}
                  {report.location_name || 'this room'} fixes the books and the company total
                  doesn't change. Where they don't, no Move can source them — that needs a
                  physical recount or the people in the room.
                </p>
                <p className="text-xs text-amber-400/80 mt-1">
                  {isLedgerRoomName(report.location_name)
                    ? <>Until then, <b>the book quantity for these SKUs is wrong</b> and every
                       future count here will keep reporting the same surplus.</>
                    : <>Until then, <b>sales for these SKUs are unknown, not zero</b>. A count measures
                       sales as expected − counted, which only works when expected is right — so stock
                       can keep leaving these SKUs and every session will report 0 sold.</>}
                </p>
              </div>
            )}
            
            {/* Stock somebody else changed while this count was being written: not touched. Only shown when there are any. */}
            {report.stuck_items?.length > 0 && (
              <div className="mb-6 rounded-lg border border-red-400/40 bg-red-400/10 p-4 text-sm text-red-100" data-stuck>
                <h3 className="font-display text-lg font-semibold text-red-300 mb-2">Stock not settled — show this to a manager</h3>
                <ul className="space-y-1">
                  {report.stuck_items.map(i => (
                    <li key={i.product_id}>
                      <b>{i.product?.name}</b> — sold {i.qty}, but the stock was {i.why === 'newer'
                        ? 'already settled by a newer count. Nothing to do.'
                        : i.why === 'missing' ? 'no longer listed in this room.'
                          : i.why === 'refused' ? 'not changed: the database refused it.'
                            : `changed by somebody else at the same time: ${i.before} before this count, ${i.now} now. Check whether these were taken off.`}
                    </li>
                  ))}
                </ul>
                {report.stuck_cut > 0 && <p className="mt-2 font-semibold">The notes were full: {report.stuck_cut} of these are only listed here. Write them down.</p>}
              </div>
            )}

            {/* No Changes */}
            {report.sold_items.length === 0 && report.discrepancy_items.length === 0 && (
              <div className="text-center py-6">
                <p className="text-gray-400">No changes from expected inventory</p>
              </div>
            )}
            
            {/* Actions */}
            <div className="mt-6 pt-6 border-t border-vault-border space-y-2">
              {/* TikTok Packheads gets reconciled automatically by
                  /api/auto-reconcile in the background. Surface a hint so
                  the streamer knows where to look for the result. Other
                  TikTok rooms aren't wired up yet, so don't show the hint
                  for them. */}
              {report.stream_count_id && /TikTok\s*Packheads/i.test(report.location_name || '') && (
                <div className="text-center text-xs text-gray-500 py-2 px-3 bg-vault-darker/40 rounded border border-vault-border/50">
                  Auto-reconcile running — check <span className="text-vault-gold">Audit History</span> in ~30 seconds.
                </div>
              )}
              <button onClick={handleNewCount} className="btn btn-primary w-full">
                <ClipboardList size={20} />
                Start New Count
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
