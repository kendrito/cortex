/**
 * Structural sharing for the view model (MASTER-PLAN D.1 "keys and identity"): after a derive, every
 * part of the new view that is deeply equal to the same part of the previous view is replaced by
 * the previous object, so `React.memo` components skip everything an update did not touch (an
 * activity-only frame re-renders only that agent's row and node).
 *
 * Arrays of objects that carry a `key` or `id` are matched by that key, so a row keeps its
 * identity when rows before it arrive or leave. Plain data only (the view holds no functions,
 * dates, maps or class instances).
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json | undefined }

function keyOf(v: unknown): string | null {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    if (typeof o.key === 'string') return 'k:' + o.key
    if (typeof o.id === 'string' || typeof o.id === 'number') return 'i:' + String(o.id)
  }
  return null
}

/** Returns `next` with every deeply equal part swapped for its counterpart in `prev`. */
export function share<T>(prev: unknown, next: T): T {
  return shareAny(prev as Json, next as unknown as Json) as unknown as T
}

/**
 * Returns `prev` when `next` is deeply equal to it; otherwise `next`, or a copy of `next` whose
 * equal parts are swapped for their counterparts in `prev`. A copy is made only when a part was
 * swapped, and `next` is never written to (parts of it may belong to an earlier view, D.1).
 */
function shareAny(prev: Json | undefined, next: Json): Json {
  if (prev === next) return next
  if (next === null || typeof next !== 'object' || prev === null || prev === undefined || typeof prev !== 'object') return next
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next
    let byKey: Map<string, Json> | null = null
    let same = prev.length === next.length
    let out: Json[] | null = null
    for (let i = 0; i < next.length; i++) {
      const n = next[i]!
      const k = keyOf(n)
      let p: Json | undefined
      if (k != null) {
        const atI = prev[i]
        if (atI !== undefined && keyOf(atI) === k) p = atI
        else {
          if (!byKey) { byKey = new Map(); for (const x of prev) { const kx = keyOf(x); if (kx != null) byKey.set(kx, x) } }
          p = byKey.get(k)
        }
      } else p = prev[i]
      const s = shareAny(p, n)
      if (s !== n) { if (!out) out = next.slice(); out[i] = s }
      if (same && s !== prev[i]) same = false
    }
    return same ? prev : (out ?? next)
  }
  if (Array.isArray(prev)) return next
  const po = prev as { [k: string]: Json | undefined }
  const no = next as { [k: string]: Json | undefined }
  const nk = Object.keys(no)
  let same = nk.length === Object.keys(po).length
  let out: { [k: string]: Json | undefined } | null = null
  for (const k of nk) {
    const n = no[k]
    if (n === undefined) { if (same && (po[k] !== undefined || !(k in po))) same = false; continue }
    const s = shareAny(po[k], n)
    if (s !== n) { if (!out) out = { ...no }; out[k] = s }
    if (same && (s !== po[k] || !(k in po))) same = false
  }
  return same ? prev : (out ?? next)
}

/**
 * Deep equality of plain data (arrays, plain objects, primitives), as JSON would see it except that
 * a key holding undefined still counts as a key. Stops at the first difference.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const ak = Object.keys(ao)
  if (ak.length !== Object.keys(bo).length) return false
  for (const k of ak) if (!Object.prototype.hasOwnProperty.call(bo, k) || !sameData(ao[k], bo[k])) return false
  return true
}
