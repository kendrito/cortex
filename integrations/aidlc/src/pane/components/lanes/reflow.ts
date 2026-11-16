/**
 * Lane headers and agent rows whose height changes with no render glide too (FINAL-DESIGN 11.10 "nothing
 * jumps"; MASTER-PLAN C.2 step 3; A09 parity round 6, docked general with scrollbars shown).
 *
 * The column's motion (engine snap and settle around a render) covers every height that a render changes.
 * A height can also change between two renders, in either direction, when the docked column's scrollbar
 * comes or goes while content is gliding:
 * - the scrollbar goes (the traced case): content that is gliding shorter drops to the height of the
 *   scroll area, the column is a scrollbar wider, a status word that had wrapped under the gate rail
 *   (`.lane-h .l2` wraps) hops back beside it, and the header loses that line (16 px) in one frame; its
 *   agent rows, and everything under them, moved up by it at once;
 * - the scrollbar comes: content gliding taller passes the height of the scroll area, the column is a
 *   scrollbar narrower, and a status word, a title or an agent row's name line wraps to one more line.
 *
 * Two rules, one per kind of lane:
 *
 * 1. A lane that is not folding out. While layout motion is in flight (and for a moment after a lane
 *    opens or closes, whose detail moves on a CSS transition), this module reads the height of every lane
 *    header and agent row of the column once a frame, in the frame clock's `once` slot: after that
 *    frame's motion steps have been written, inside the same frame callback, so before anything is drawn.
 *    A header or row that is at rest (the engine is not moving it) and whose height differs from the
 *    frame before, taller or shorter, is handed to the engine as a block that changed size: the engine
 *    draws it at the height it had and glides it to the new one on the column's budget, and what is under
 *    it follows. The resting layout is untouched (the engine restores the element's own styles when the
 *    glide lands).
 * 2. A lane that folds out (`holdWidth`, called by Lane.tsx). The engine holds a folding lane's height and
 *    leaves everything inside it out of its settle, so rule 1 cannot glide a header in there: the header
 *    would change height in one frame inside the clipped lane and the lingering rows under it would move
 *    with it (the traced move: a task lane folding out of the flight, its Integrator row up 16 px). So a
 *    lane that starts to fold keeps the width it was painted with (an inline px width on its header,
 *    detail and agents box) until it is gone: nothing in it wraps differently while it leaves, whatever
 *    the column width does. A lane that is wanted again while it folds gets its own widths back.
 *
 * Cost (MASTER-PLAN D.1): nothing while the pane is idle, no frame of its own (it stops in the frame the
 * last motion lands, or when the short hold after a lane toggle ends), no work under reduced motion. Per
 * frame in flight: one selector query and one height read per lane header and agent row; the layout those
 * reads need is the one the frame would compute anyway. The width hold is at most three reads and three
 * writes once, when a lane starts to fold; nothing per frame.
 */

import { FOLDING, ROOTS, type MotionEngine } from '../../motion/engine.js'
import { MS } from '../../motion/rules.js'
import { clsSel } from '../../styles/cls.js'

/** The blocks watched: each lane's header, and its agent rows with the "+n more agents" row. All are engine-tracked. */
const WATCHED = [
  `${clsSel('lane')} > ${clsSel('lane-h')}`,
  `${clsSel('lane')} > ${clsSel('agents')} > ${clsSel('arow')}`,
  `${clsSel('lane')} > ${clsSel('agents')} > ${clsSel('more-row')}`,
].join(',')

/** ms: how long the watch is held after a lane opens or closes (the detail's CSS transition, with a margin). */
export const OPEN_HOLD_MS = MS.laneOpen + 100
/** A hold never lasts more frames than this, whatever the clock says (a clock that stands still ends too). */
const HOLD_FRAMES = 120
/** ms: a booked check that has not run for this long was dropped with its clock (a disposed engine used again). */
const STALE_MS = 250

interface Watch {
  /** The running booking (0: none). A check whose token is not this one does nothing. */
  token: number
  bookedAt: number
  untilT: number
  untilF: number
  /** Per column: the resting height of every watched block in the frame before (null: not read yet). */
  roots: Map<Element, Map<HTMLElement, number> | null>
}

const watches = new WeakMap<MotionEngine, Watch>()
let tokens = 0

/**
 * Watches the column around `from` while layout motion is in flight, and for `holdMs` more when given.
 * Cheap to call on every render: it returns at once when motion is off, when nothing moves and no hold is
 * asked for, or when the watch already runs.
 */
export function watchReflow(engine: MotionEngine, from: Element | null, holdMs = 0): void {
  if (!from || !engine.live()) return
  if (holdMs <= 0 && engine.size === 0) return
  const root = from.closest(ROOTS)
  if (!root) return
  let w = watches.get(engine)
  if (!w) { w = { token: 0, bookedAt: 0, untilT: -Infinity, untilF: -Infinity, roots: new Map() }; watches.set(engine, w) }
  if (!w.roots.has(root)) w.roots.set(root, null)
  const t = engine.clock.now()
  if (holdMs > 0) {
    w.untilT = Math.max(w.untilT, t + holdMs)
    w.untilF = Math.max(w.untilF, engine.clock.frameCount + HOLD_FRAMES)
  }
  if (w.token !== 0 && t - w.bookedAt < STALE_MS) return
  book(engine, w)
}

function book(engine: MotionEngine, w: Watch): void {
  const token = ++tokens
  w.token = token
  w.bookedAt = engine.clock.now()
  // `once` runs after the frame's motion steps, in the same frame callback
  engine.clock.once(() => { if (w.token === token) check(engine, w) })
}

function check(engine: MotionEngine, w: Watch): void {
  w.token = 0
  if (!engine.live()) { w.roots.clear(); return }
  for (const [root, was] of [...w.roots]) {
    if (!root.isConnected) { w.roots.delete(root); continue }
    w.roots.set(root, reflow(engine, root, was))
  }
  const hold = engine.clock.now() < w.untilT && engine.clock.frameCount < w.untilF
  if (w.roots.size > 0 && (engine.size > 0 || hold)) book(engine, w)
  // at rest: the heights are read again from scratch next time (they may change unseen meanwhile)
  else w.roots.clear()
}

/**
 * One frame of one column. Returns the resting heights to compare with in the next frame. Exposed for tests.
 * `was` null: the first frame, nothing to compare with.
 */
export function reflow(engine: MotionEngine, root: Element, was: Map<HTMLElement, number> | null): Map<HTMLElement, number> {
  const now = new Map<HTMLElement, number>()
  let moved: [HTMLElement, number][] | null = null
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(WATCHED))) {
    // a folding lane keeps its painted width (holdWidth): nothing in it changes height, and the engine leaves it out
    if (el.closest('.' + FOLDING)) continue
    const it = engine.itemOf(el)
    if (it) {
      // the engine moves it (a render changed it): it rests at its target; a block growing in is read once it has landed
      if (it.mode === 'size' && !it.empty) now.set(el, it.tgt)
      continue
    }
    const h = el.offsetHeight
    // not drawn (a hidden pane, no layout): nothing to compare
    if (!h) continue
    now.set(el, h)
    const h0 = was?.get(el)
    if (h0 !== undefined && Math.abs(h - h0) >= 1) { if (!moved) moved = []; moved.push([el, h0]) }
  }
  if (moved) {
    // the column as it is drawn now, with the changed blocks at the height they had a frame ago: the engine
    // settles from there as it does after a render (blocks in flight keep going, containers follow)
    const B = engine.snap(root)
    for (const [el, h0] of moved) B.h.set(el, h0)
    engine.settle(root, B)
    for (const [el] of moved) { const it = engine.itemOf(el); if (it && it.mode === 'size') now.set(el, it.tgt) }
  }
  return now
}

/**
 * Rule 2: the lane starts to fold out. Its direct children (header, detail, agents box; the pane's sheet
 * is border-box) keep the width they are painted with, so no status word, title or name line in it wraps
 * differently while it leaves. Returns the undo (their own inline widths back) for a lane that is wanted
 * again while folding; a lane that is removed needs none.
 *
 * Call it from a passive effect, not a layout effect: in a layout effect the new rows of the same commit
 * still stand at full height (the column has not settled), so the width read there can carry a scrollbar
 * that is never painted. A child with no painted width (a hidden pane, no layout) is left alone.
 */
export function holdWidth(lane: HTMLElement | null): (() => void) | undefined {
  if (!lane) return undefined
  const held: [HTMLElement, string][] = []
  for (const el of Array.from(lane.children) as HTMLElement[]) {
    const w = el.getBoundingClientRect().width
    if (!(w > 0)) continue
    held.push([el, el.style.width])
    el.style.width = `${String(w)}px`
  }
  if (held.length === 0) return undefined
  return () => { for (const [el, own] of held) el.style.width = own }
}
