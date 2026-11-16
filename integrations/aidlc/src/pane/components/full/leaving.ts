/**
 * Map nodes and edges that leave (mockup renderMap: a node that is no longer wanted gets `leave` and is
 * removed after 360 ms, a ghost after 160 ms, an edge gets `out` and goes after 260 ms; with motion off
 * they go at once). React owns the DOM, so a leaving item stays rendered, marked leaving, until its time
 * is up; an item that is wanted again before that is simply wanted again (it fades back in place).
 * Map nodes are absolutely placed, so a leaving node never holds up layout.
 */

import { useEffect, useRef, type RefObject } from 'react'
import type { MotionEngine } from '../../motion/engine.js'
import { useFrameRender, useMotion, usePresence, type PresenceEntry } from '../../motion/react.js'

export interface Present<T> { key: string; item: T; leaving: boolean }

/**
 * The wanted items in order, then the ones that are leaving. `live` false (first paint, reduced motion,
 * hidden tab): what is not wanted goes at once. `msOf` is how long an item takes to leave.
 */
export function useLeaving<T>(items: readonly T[], keyOf: (t: T) => string, live: boolean, msOf: (t: T) => number): Present<T>[] {
  const last = useRef(new Map<string, T>())
  const gone = useRef(new Map<string, { item: T; ms: number }>())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // a leave timer's re-render is a gate job: a fold that lands in the frame of a source push is that commit (D.1)
  const repaint = useFrameRender(useMotion().gate)
  const want = new Map<string, T>()
  for (const it of items) want.set(keyOf(it), it)
  for (const k of [...gone.current.keys()]) if (want.has(k) || !live) gone.current.delete(k)
  if (live) for (const [k, it] of last.current) if (!want.has(k) && !gone.current.has(k)) gone.current.set(k, { item: it, ms: msOf(it) })
  last.current = want
  const out: Present<T>[] = []
  for (const [k, it] of want) out.push({ key: k, item: it, leaving: false })
  for (const [k, g] of gone.current) out.push({ key: k, item: g.item, leaving: true })
  useEffect(() => {
    for (const [k, t] of [...timers.current]) if (!gone.current.has(k)) { clearTimeout(t); timers.current.delete(k) }
    for (const [k, g] of gone.current) {
      if (timers.current.has(k)) continue
      timers.current.set(k, setTimeout(() => { timers.current.delete(k); if (gone.current.delete(k)) repaint() }, g.ms))
    }
  })
  useEffect(() => () => { for (const t of timers.current.values()) clearTimeout(t); timers.current.clear() }, [])
  return out
}

/* ------------------------------------------------------------ keyed rows of a motion column that never revive */

/** What `freshKeys` remembers between renders: the generation of each base key and the bases wanted last time. */
export interface FreshState { gen: Map<string, number>; wanted: Set<string> }

/** A base key at a generation: the base itself at 0, then `base~1`, `base~2` (the `data-key` of the presence helper). */
function freshKey(base: string, gen: number): string {
  return gen ? `${base}~${String(gen)}` : base
}

/**
 * The bases wanted last time and now whose order among those kept changed: everything outside one longest
 * run that keeps its old order (so a line re-sorted to the top is the one moved, not the four it passed).
 * Empty, in O(n), when the kept bases are still in order (the usual render).
 */
export function movedBases(bases: readonly string[], prev: ReadonlySet<string>): Set<string> {
  const moved = new Set<string>()
  if (!prev.size) return moved
  const order = new Map<string, number>()
  let i = 0
  for (const b of prev) order.set(b, i++)
  const seq: { b: string; at: number }[] = []
  let sorted = true
  for (const b of bases) {
    const at = order.get(b)
    if (at === undefined) continue
    if (seq.length && seq[seq.length - 1]!.at > at) sorted = false
    seq.push({ b, at })
  }
  if (sorted) return moved
  // longest increasing run of old positions (patience sort, n log n)
  const tails: number[] = []
  const back = new Array<number>(seq.length).fill(-1)
  for (let k = 0; k < seq.length; k++) {
    let lo = 0, hi = tails.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (seq[tails[mid]!]!.at < seq[k]!.at) lo = mid + 1; else hi = mid }
    if (lo > 0) back[k] = tails[lo - 1]!
    tails[lo] = k
  }
  const keep = new Set<number>()
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = back[k]!) keep.add(k)
  seq.forEach((s, k) => { if (!keep.has(k)) moved.add(s.b) })
  return moved
}

/**
 * The presence key of each wanted base key, in order (mockup morphKids: a row that folds is never matched
 * again, so a key that comes back while its old row is still drawn gets a new row and the old one keeps
 * folding where it is). `drawn` holds the presence keys the last render drew, leaving rows included. A
 * base wanted last time keeps its key, unless its order among the kept bases changed (`movedBases`): then it
 * is drawn new at its new place and its old row folds where it was, because a keyed row that React moves
 * would jump by the rows it passed (A09 parity round 2: a re-stamped Recent line re-sorted 4 rows up). A
 * base that comes back takes the first generation not drawn. A base that is neither wanted nor drawn is
 * forgotten, so the state never grows past what is on screen.
 */
export function freshKeys(bases: readonly string[], state: FreshState, drawn: ReadonlySet<string>): string[] {
  const out: string[] = []
  const now = new Set<string>()
  const moved = movedBases(bases, state.wanted)
  for (const b of bases) {
    let g = state.gen.get(b) ?? 0
    if (!state.wanted.has(b) || moved.has(b)) while (drawn.has(freshKey(b, g))) g++
    state.gen.set(b, g)
    now.add(b)
    out.push(freshKey(b, g))
  }
  for (const [b, g] of state.gen) if (!now.has(b) && !drawn.has(freshKey(b, g))) state.gen.delete(b)
  state.wanted = now
  return out
}

/**
 * One row of `useFreshPresence`: the item and its motion key. `flip` is the row's `data-flip` and equals its
 * presence key (`data-key`): the base key at generation 0 (the usual render), `base~1`, `base~2` for a copy
 * drawn while an older copy of it still folds. It must be unique: the column's settle treats an element
 * that is new in this commit, but whose `data-flip` was in the snapshot, as a replacement of the element
 * drawn there, starting at that element's full height ('rep'). The old copy is in the snapshot (it starts
 * folding only after it), so a moved or returning copy with the base flip would be drawn at full height in
 * the commit frame and push every row below it down at once (A09 parity round 2, r-right 6 x 24 px). With
 * its own flip it is 'new' and grows from 0 while the old copy folds.
 */
export interface Fresh<T> { item: T; flip: string }

/**
 * The engine's presence helper with keys that never revive a folding row (see `freshKeys`). Render each
 * entry with `data-key={entry.key}` and `data-flip={entry.item.flip}` (the same string, see `Fresh`); a
 * block's own `data-flip` is its presence key too, never a fixed base. Why: a block that is wanted again
 * while it folds would otherwise grow back with its old rows, and the old row that leaves inside it would be
 * measured into the block's target and then removed, so the block (and all below it) would snap by that
 * row's height when it lands (A09 round 2 jump probe: "Tasks in flight" coming back, 50 px).
 */
export function useFreshPresence<T>(items: readonly T[], baseOf: (t: T) => string, box: RefObject<HTMLElement>, engine: MotionEngine): PresenceEntry<Fresh<T>>[] {
  const state = useRef<FreshState>({ gen: new Map(), wanted: new Set() })
  const drawn = useRef<ReadonlySet<string>>(new Set())
  const keys = freshKeys(items.map(baseOf), state.current, drawn.current)
  const rows = items.map((item, i) => ({ key: keys[i]!, row: { item, flip: keys[i]! } }))
  const shown = usePresence(rows, r => r.key, box, engine)
  drawn.current = new Set(shown.map(e => e.key))
  return shown.map(e => ({ key: e.key, item: e.item.row, leaving: e.leaving }))
}
