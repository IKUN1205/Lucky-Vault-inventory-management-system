import { lazy } from 'react'

const KEY = 'lv:chunk-reload'

// One page = one download. After a deploy, a tab that was already open asks for a file that is gone:
// reload once to pick up the new version. A second failure within a minute is a real error and is thrown.
export function lazyPage(load) {
  return lazy(() => load().catch((err) => {
    let last = Date.now()
    try { last = Number(sessionStorage.getItem(KEY)) || 0 } catch { /* storage blocked: never loop */ }
    if (Date.now() - last > 60000) {
      try { sessionStorage.setItem(KEY, String(Date.now())) } catch { throw err }
      window.location.reload()
      return new Promise(() => {})
    }
    throw err
  }))
}
