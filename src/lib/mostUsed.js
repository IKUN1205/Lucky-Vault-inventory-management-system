// Pages this person opens most on this device. Order is read once per app load, so the sidebar never moves under the mouse.
const KEY = (id) => `lv:page-visits:${id}`
const read = (id) => { try { return JSON.parse(localStorage.getItem(KEY(id))) || {} } catch { return {} } }

export function countVisit(id, path) {
  const v = read(id)
  v[path] = (v[path] || 0) + 1
  try { localStorage.setItem(KEY(id), JSON.stringify(v)) } catch { /* private mode */ }
}

export function mostUsed(id, max = 4) {
  return Object.entries(read(id)).filter(([path, n]) => path !== '/' && n >= 3).sort((a, b) => b[1] - a[1]).slice(0, max).map(([path]) => path)
}
