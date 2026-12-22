import { useEffect, useMemo, useState } from 'react'
import useProductImages from './useProductImages'

// Pictures for the count sheet: { "<uuid8>": { "large": url, "thumb": url } }, 480px and about 120px, transparent,
// each one looked at. A product without one falls back to the picture every other page shows, then to "no picture".
// null = show no picture: the other pages' picture is wrong for this product (a pack for a box, say).
const COUNT_IMAGES_URL = 'https://lv-slabs.luckyvault.us/kaitori/count_images.json'

let promise = null
const load = () => {
  promise ||= fetch(COUNT_IMAGES_URL)
    .then(r => (r.ok ? r.json() : {}))
    .then(m => (m && typeof m === 'object' ? m : {}))
    .catch(() => ({}))
  return promise
}

// The maps are remote JSON: only https links may become an image source.
const https = (u) => {
  try { return new URL(u).protocol === 'https:' ? u : null } catch { return null }
}
// Shopify makes the small size for us; the shared map asks for 400px.
const small = (u) => (u && /cdn\.shopify\.com/.test(u) ? u.replace(/([?&])width=\d+/, '$1width=120') : u)

// product_id -> { large: [url, …], thumb: [url, …] }, best first. Built once for the whole sheet, so rows can be memoised.
export default function useCountImages(rows) {
  const shared = useProductImages()
  const [own, setOwn] = useState({})
  useEffect(() => {
    let gone = false
    load().then(m => { if (!gone) setOwn(m) })
    return () => { gone = true }
  }, [])
  return useMemo(() => {
    const out = {}
    for (const r of rows) {
      const id = String(r.product_id).slice(0, 8)
      const old = own[id] === null ? null : https(shared[id])
      const list = (...u) => [...new Set(u.map(https).filter(Boolean))]
      out[r.product_id] = { large: list(own[id]?.large, old), thumb: list(own[id]?.thumb, small(old)) }
    }
    return out
  }, [rows, own, shared])
}
