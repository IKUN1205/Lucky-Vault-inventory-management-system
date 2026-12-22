// A stand-in for Supabase, /api and the built app, in memory, for the count sheet tests. Nothing in it can reach the
// real database: the build it serves has VITE_SUPABASE_URL pointing at this very port (.env.local, never committed).
//
//   node scratchpad/count_mock_server.mjs <port> [data.json]      serves dist/ + /rest/v1 + /api + /__ctl
//
// /__ctl/reset  POST {}                    back to the starting data
// /__ctl/plan   POST {latency, rules:[]}   rule = {method, table, mode, times, after, where, set}
//     mode 'fail'  the request never arrives · 'lost' it is applied but the answer never comes back
//          'error' answers 500 · 'edit' changes the matched row after answering (somebody else at work)
// /__ctl/state  GET                        { db, log }
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const split = (s) => {                       // commas outside brackets
  const out = []; let depth = 0; let cur = ''
  for (const c of s) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && !depth) { out.push(cur); cur = '' } else cur += c
  }
  if (cur) out.push(cur)
  return out
}
const asTime = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d[T ]/.test(v) ? Date.parse(v) : v)
const cmp = (a, b) => {
  const x = asTime(a), y = asTime(b)
  if (typeof x === 'number' && !Number.isNaN(Number(y))) return x - Number(y)
  return x < y ? -1 : x > y ? 1 : 0
}
const test = (row, col, expr) => {
  const m = /^(eq|neq|gt|gte|lt|lte|in|is)\.(.*)$/s.exec(expr)
  if (!m) throw new Error('mock: filter not supported: ' + col + '=' + expr)
  const v = row[col] ?? null
  const [, op, raw] = m
  if (op === 'is') return raw === 'null' ? v === null : String(v) === raw
  if (v === null) return false               // SQL: a comparison with NULL is never true
  if (op === 'in') return split(raw.slice(1, -1)).map(s => s.replace(/^"|"$/g, '')).includes(String(v))
  if (op === 'eq') return String(v) === raw || (asTime(v) !== v && asTime(v) === asTime(raw))
  if (op === 'neq') return String(v) !== raw
  const c = cmp(v, raw)
  return op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0
}
const either = (row, body) => split(body).some(part => one(row, part))
const one = (row, part) => {
  if (part.startsWith('and(')) return split(part.slice(4, -1)).every(p => one(row, p))
  if (part.startsWith('or(')) return either(row, part.slice(3, -1))
  const i = part.indexOf('.')
  return test(row, part.slice(0, i), part.slice(i + 1))
}
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'or', 'columns'])
const filter = (rows, q) => rows.filter(r => {
  for (const [k, v] of q) {
    if (k === 'or') { if (!either(r, v.slice(1, -1))) return false } else if (!RESERVED.has(k) && !test(r, k, v)) return false
  }
  return true
})

export function createMock({ data, dist = null, user }) {
  const start = JSON.stringify(data)
  let db = JSON.parse(start)
  let log = []
  let latency = 0
  let rules = []

  const project = (row, select) => {
    if (!select) return { ...row }
    const out = {}
    for (const raw of split(select.replace(/\s+/g, ''))) {
      const m = /^(?:(\w+):)?(\w+)(?:!\w+)?\((.*)\)$/.exec(raw)
      if (m) {
        const alias = m[1] || m[2]
        const key = { location: 'location_id', streamer: 'streamer_id', counted_by: 'counted_by_id', product: 'product_id' }[alias]
        const hit = db[m[2]].find(x => x.id === row[key])
        out[alias] = hit ? project(hit, m[3]) : null
      } else if (raw === '*') Object.assign(out, row)
      else out[raw] = row[raw] ?? null
    }
    return out
  }
  const rest = (method, table, q, body, headers) => {
    const t = db[table]
    if (!t) return [404, { message: 'mock: no table ' + table }]
    const select = q.get('select')
    const single = /vnd\.pgrst\.object/.test(headers.accept || '')
    const back = /return=representation/.test(headers.prefer || '')
    const answer = (rows, status = 200) => {
      if (single) return rows.length === 1 ? [status, project(rows[0], select)] : [406, { code: 'PGRST116', message: 'not one row' }]
      return [status, rows.map(r => project(r, select))]
    }
    for (const k of q.keys()) {
      if (!RESERVED.has(k) && t[0] && !(k in t[0])) return [400, { code: '42703', message: `column ${table}.${k} does not exist` }]
    }
    if (method === 'GET') {
      let rows = filter(t, q)
      for (const o of (q.get('order') || '').split(',').filter(Boolean).reverse()) {
        const [col, dir] = o.split('.')
        rows = [...rows].sort((a, b) => (dir === 'desc' ? -1 : 1) * cmp(a[col] ?? '', b[col] ?? ''))
      }
      const off = Number(q.get('offset') || 0)
      return answer(rows.slice(off, off + Math.min(1000, Number(q.get('limit') || 1000))))   // the real page size
    }
    if (method === 'POST') {
      const rows = [].concat(body).map(r => ({ id: randomUUID(), created_at: new Date().toISOString(), ...(table === 'stream_counts' ? { deleted: false } : {}), ...r }))
      if (rows.some(r => t.some(x => x.id === r.id))) return [409, { code: '23505', message: 'duplicate key value violates unique constraint' }]
      t.push(...rows)
      return back ? answer(rows, 201) : [201, null]
    }
    if (method === 'PATCH') {
      const rows = filter(t, q)
      rows.forEach(r => Object.assign(r, body))
      return back ? answer(rows) : [204, null]
    }
    return [405, { message: 'mock: ' + method }]
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    let text = ''
    for await (const c of req) text += c
    const body = text ? JSON.parse(text) : null
    const send = (status, obj, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' })
      res.end(obj === null || obj === undefined ? '' : type === 'application/json' ? JSON.stringify(obj) : obj)
    }
    if (req.method === 'OPTIONS') return send(204, null)
    const p = url.pathname
    if (p === '/__ctl/reset') { db = JSON.parse(start); log = []; rules = []; latency = 0; return send(200, {}) }
    if (p === '/__ctl/plan') { latency = body.latency ?? latency; rules = body.rules ?? rules; return send(200, {}) }
    if (p === '/__ctl/patch') { Object.assign(db[body.table].find(r => r.id === body.id), body.set); return send(200, {}) }
    if (p === '/__ctl/state') return send(200, { db, log })

    if (p.startsWith('/rest/v1/') || p.startsWith('/api/')) {
      const table = p.replace('/rest/v1/', '')
      const entry = { at: Date.now(), method: req.method, table, q: url.search, body }
      log.push(entry)
      if (latency) await new Promise(r => setTimeout(r, latency))
      const rule = rules.find(r => r.method === req.method && r.table === table && (!r.where || url.search.includes(r.where)) && (r.after ? r.after-- <= 0 : true) && r.times > 0)
      if (rule) { rule.times--; entry.mode = rule.mode }
      if (rule?.mode === 'fail') return req.socket.destroy()
      if (rule?.mode === 'error') return send(500, { code: 'XX000', message: 'mock error' })
      if (p.startsWith('/api/')) {
        if (p === '/api/auth') return send(200, { ok: true, user, token: 'mock' })
        if (p === '/api/users-admin') {
          const made = { id: randomUUID(), name: body.name, active: true, created_at: new Date().toISOString() }
          db.users.push(made)
          return send(200, { ok: true, user: made })
        }
        return send(200, { ok: true })
      }
      const [status, out] = rest(req.method, table, url.searchParams, body, req.headers)
      entry.status = status
      if (rule?.mode === 'edit') filter(db[table], url.searchParams).forEach(r => Object.assign(r, rule.set))
      if (rule?.mode === 'lost') return req.socket.destroy()
      return send(status, out)
    }
    if (!dist) return send(404, { message: 'mock: ' + p })
    const file = path.join(dist, p)
    const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }
    if (p !== '/' && file.startsWith(dist) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(200, fs.readFileSync(file), TYPE[path.extname(file)] || 'application/octet-stream')
    }
    return send(200, fs.readFileSync(path.join(dist, 'index.html')), 'text/html')
  })
  return { server, get db() { return db }, set latency(v) { latency = v }, set rules(v) { rules = v }, get log() { return log } }
}

/* ---------- made-up starting data: six rooms, enough shapes to exercise every rule ---------- */
export function fixture(now = Date.now()) {
  const ago = (h) => new Date(now - h * 3600e3).toISOString()
  const uid = (a, n) => `${a.repeat(8).slice(0, 8)}-0000-4000-8000-${String(n).padStart(12, '0')}`
  const ROOMS = ['eBay LuckyVaultUS', 'eBay SlabbiePatty', 'TikTok RocketsHQ', 'TikTok Packheads', 'PokeCasino', 'PokeAuctionHouse']
  const locations = ROOMS.map((n, i) => ({ id: uid('a', i + 1), name: (i < 4 ? 'Stream Room - ' : 'Stream Room - ') + n, type: 'Physical', active: true }))
  locations.push({ id: uid('a', 9), name: 'Master Inventory', type: 'Physical', active: true })
  const users = ['Host One', 'Counter Two', 'Counter Three'].map((name, i) => ({ id: uid('b', i + 1), name, active: true, created_at: ago(9999) }))
  const products = []
  const P = (o) => { const p = { id: `${String(products.length + 1).padStart(8, '0')}-0000-4000-8000-000000000000`, brand: 'Pokemon', type: 'Sealed', category: 'Booster Box', language: 'EN', active: true, breakable: false, packs_per_box: null, barcode: null, short_code: null, aliases: null, variant: null, ...o }; products.push(p); return p }
  const main = [
    P({ name: 'Paldea Evolved Booster Box', barcode: '820650853418', breakable: true, packs_per_box: 36 }),
    P({ name: 'Paldea Evolved Booster Pack', type: 'Pack', category: 'Booster Pack' }),
    P({ name: 'CASE · Journey Together', packs_per_box: 6 }),
    P({ name: 'Slaking Tin', category: 'Tin' }),
    P({ name: '[JP] OP-15 Adventure Booster Box', brand: 'One Piece', language: 'JP' }),
    P({ name: 'OP-16 Double Packs Set', brand: 'One Piece', category: 'Packs Set' }),
    ...Array.from({ length: 14 }, (_, i) => P({ name: `Set ${String.fromCharCode(65 + i)} Booster Pack`, type: 'Pack', category: 'Booster Pack' })),
  ]
  P({ name: 'Retired Booster Box', active: false })
  const lost = P({ name: '[JP] OP-13 Carrying On His Will Booster Pack', brand: 'One Piece', language: 'JP', type: 'Pack', category: 'Booster Pack', barcode: '4521329432274' })
  const pinned = ['4dc01fec-b577-48b3-8cd3-7d13efc5dc06', '047ce18c-f0cd-45b4-b477-09b788667511', '9547821f-f426-47a9-a2e0-3ad835699a93', '703616c7-66e0-4e2d-b943-ac6395a64b22', 'e9287a75-d8bd-4a89-b0e9-e87550395f6a', 'a8656675-ad8b-45df-a049-45f4fa277965', '3a468a57-f9a7-44c8-bc81-ab0b25e05a9a']
  pinned.forEach((id, i) => P({ id, name: `Pinned loose pack ${i + 1}`, brand: 'One Piece', type: 'Pack', category: 'Booster Pack', active: i !== 3 }))
  for (let i = 0; i < 1020; i++) P({ name: `Catalog item ${i} Booster Box` })          // past one page of 1,000
  P({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Last Page Special Tin', category: 'Tin' })

  const inventory = []; const stream_counts = []; const stream_count_items = []
  locations.forEach((l, li) => main.forEach((p, i) => {
    if (i === 1 && li % 2) return                                                        // no pack row: the box brings it on
    const quantity = i === 3 ? 0 : i === 4 && li === 3 ? 0 : 5 + ((i * 7 + li) % 23)
    inventory.push({ id: uid('c', inventory.length + 1), product_id: p.id, location_id: l.id, quantity, avg_cost_basis: 1, last_updated: ago(i === 3 ? 10 + 30 * li : 20 + i * 20) })
  }))
  inventory.push({ id: uid('c', 900), product_id: products.find(p => p.active === false).id, location_id: locations[0].id, quantity: 0, last_updated: ago(2) })
  locations.slice(0, 5).forEach((l, li) => [30, 60, 90].forEach((h, k) => {
    const id = uid('d', li * 10 + k + 1)
    stream_counts.push({ id, location_id: l.id, streamer_id: users[0].id, counted_by_id: users[1].id, count_time: ago(h), created_at: ago(h), total_sold: 3, total_discrepancies: 0, deleted: k === 2, notes: null })
    ;[[main[4], 4], [main[7], 60], [lost, 9]].forEach(([p, actual_qty], n) => stream_count_items.push({
      id: uid('e', stream_count_items.length + 1), stream_count_id: id, product_id: p.id, expected_qty: 0, actual_qty: n === 1 && li ? 0 : actual_qty, difference: n === 1 && li ? -3 : actual_qty }))
  }))
  return { locations, users, products, inventory, stream_counts, stream_count_items }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : fixture()
  const user = { id: data.users[0].id, name: 'Test', allowed_pages: ['/users', '/stream-counts'] }
  createMock({ data, dist: path.resolve('dist'), user }).server.listen(Number(process.argv[2]), '127.0.0.1', () => console.log('ready'))
}
