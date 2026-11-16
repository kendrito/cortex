/**
 * Structural sharing for the fake source (MASTER-PLAN D.1 "keys and identity"): the scripted run is
 * converted to contract shapes afresh on every step, and `share(prev, next)` hands back `prev` (or the
 * untouched parts of it) wherever the new value is deep-equal, so the pane's memoised rows see the same
 * object identity the real source's fold keeps for untouched blocks. Plain JSON data only.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Key of a list item, so a list that gained or lost an item still shares the items that stayed. */
function itemKey(v: unknown): string | null {
  if (!isObj(v)) return null
  for (const k of ['id', 'agentId', 'key'] as const) {
    const x = v[k]; if (typeof x === 'string' || typeof x === 'number') return `${k}:${String(x)}`
  }
  return null
}

/** `next` with every deep-equal part replaced by the matching part of `prev`. */
export function share<T>(prev: T | undefined, next: T): T {
  if (prev === undefined || prev === null || next === null || typeof next !== 'object') return Object.is(prev, next) ? prev as T : next
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next
    const byKey = new Map<string, unknown>()
    for (const item of prev as unknown[]) { const k = itemKey(item); if (k !== null) byKey.set(k, item) }
    let same = prev.length === next.length
    const out = next.map((item: unknown, i) => {
      const k = itemKey(item); const old = k !== null ? byKey.get(k) : (prev as unknown[])[i]
      const shared = share(old, item); if (shared !== (prev as unknown[])[i]) same = false
      return shared
    })
    return (same ? prev : out) as T
  }
  if (!isObj(prev)) return next
  const keys = Object.keys(next as Record<string, unknown>)
  let same = keys.length === Object.keys(prev).length
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const shared = share(prev[k], (next as Record<string, unknown>)[k]); out[k] = shared
    if (shared !== prev[k] || !Object.prototype.hasOwnProperty.call(prev, k)) same = false
  }
  return (same ? prev : out) as T
}
