// The sheet's rows must be EXACTLY what they were before the reads were started together: the old supabase.js (from git)
// and the new one run against the same mock data with a stopped clock, for all six rooms, also with each read failing.
//   node scratchpad/count_room_rows_test.mjs [data.json]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { createMock, fixture } from './count_mock_server.mjs'

const OLD = 'e6889b7'
const PORT = 54398
const data = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : fixture()
const mock = createMock({ data, user: {} })
await new Promise(r => mock.server.listen(PORT, '127.0.0.1', r))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'count-rows-'))
const load = async (contents, name) => {
  const outfile = path.join(dir, name + '.mjs')
  await build({
    stdin: { contents, resolveDir: path.resolve('src/lib'), loader: 'js' }, bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error',
    define: { 'import.meta.env.VITE_SUPABASE_URL': `"http://127.0.0.1:${PORT}"`, 'import.meta.env.VITE_SUPABASE_ANON_KEY': '"x"' },
    banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" }
  })
  return import(pathToFileURL(outfile).href)
}
const before = await load(execFileSync('git', ['show', OLD + ':src/lib/supabase.js'], { encoding: 'utf8', maxBuffer: 1e8 }), 'old')
const after = await load(fs.readFileSync('src/lib/supabase.js', 'utf8'), 'new')

const T = Date.now(); Date.now = () => T
console.warn = () => {}
let bad = 0
const clock = () => performance.now()
const map = async (p) => { try { return Object.fromEntries((await p).map(o => [o.product_id, o])) } catch { return 'unknown' } }
const oldPage = async (id) => [await before.fetchInventoryForRoom(id), await map(before.fetchOpenSurplus(id))]
const newPage = async (id) => {
  const s = after.fetchOpenSurplus(id); s.catch(() => {})
  const rows = await after.fetchInventoryForRoom(id, s)
  return [rows, await map(s.catch(() => after.fetchOpenSurplus(id)))]
}
const run = async (fn, id) => { try { return JSON.stringify(await fn(id)) } catch (e) { return 'threw ' + e.message } }

const CASES = {
  'all reads work': [],
  'surplus: counts fail': [{ method: 'GET', table: 'stream_counts' }],
  'surplus: items fail': [{ method: 'GET', table: 'stream_count_items' }],
  'pack list fails': [{ method: 'GET', table: 'products', where: 'type=eq.Pack' }],
  'room name fails': [{ method: 'GET', table: 'locations' }],
  'pinned products fail': [{ method: 'GET', table: 'products', where: 'id=in.' }],
  'stock fails (must refuse)': [{ method: 'GET', table: 'inventory', where: 'or=' }],
}
const rooms = data.locations.filter(l => /^Stream Room - /.test(l.name)).slice(0, 6)
for (const [name, rules] of Object.entries(CASES)) {
  const sizes = []
  for (const room of rooms) {
    const arm = () => { mock.rules = rules.map(r => ({ ...r, mode: 'error', times: 99 })) }
    arm(); const a = await run(oldPage, room.id)
    arm(); const b = await run(newPage, room.id)
    if (a !== b) { bad++; console.log('  FAIL', name, room.name, a.length, b.length) }
    sizes.push(a.startsWith('threw') ? 'refused' : JSON.parse(a)[0].length)
  }
  console.log(`  ${name}: rows per room ${sizes.join(' / ')}`)
}
mock.rules = []; mock.latency = 90
const time = async (fn) => { const t = clock(); for (const r of rooms) await fn(r.id); return Math.round((clock() - t) / rooms.length) }
console.log(`  opening a room at 90 ms per request: before ${await time(oldPage)} ms, now ${await time(newPage)} ms`)
mock.server.close(); fs.rmSync(dir, { recursive: true, force: true })
console.log(bad ? `${bad} rooms differ` : `identical in all ${rooms.length} rooms, ${Object.keys(CASES).length} situations each`)
process.exit(bad ? 1 : 0)
