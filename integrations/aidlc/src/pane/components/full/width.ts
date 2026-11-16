/**
 * A column's width can change outside a React commit: its scroller's vertical scrollbar comes or goes the
 * moment the content crosses the column's height (rows growing in move the content past it in the middle
 * of a motion), the window or the app around the pane is resized, a breakpoint moves the column. Text then
 * wraps again in that same layout, so a row at rest gains or loses a line at once, and a row that is
 * moving keeps the size it measured at the old width and snaps to its new natural size when it lands.
 * Both move every row below by a line in one frame, and no commit runs, so the column's settle never sees
 * it (L8 v1, full-screen general at speed 4 in the app: L:health and every requirement row 18 to 22 px in
 * one frame at a 277 px plan column).
 *
 * The fix settles the column again whenever its width changes, from what was painted: one
 * ResizeObserver on the box whose content decides the column's width (its scroller; a call in which its
 * content width did not change returns at once, with no layout read), and on a width change, still
 * before the paint, the column is pinned to its old width for one read (`engine.snap`: rows at rest at
 * the heights that were painted, moving rows at their current size), unpinned, and settled from that
 * snapshot at the new width. A row that wrapped again glides to its new height on the column's budget;
 * a moving row is retargeted to its new natural size, so it lands where it is. Motion off (reduced, or
 * before the first settled paint) or a hidden column (width 0): the width is only recorded.
 *
 * The second half (A09 parity round 6, full-screen general at speed 2, 1440 harness with scrollbars drawn:
 * REQ-002 to REQ-006 and L:health 15 to 18 px in one frame). A settle measures natural sizes with every
 * motion style cleared, and rows that have just been added are in the tree at their full height until the
 * settle draws them at 0. For that one layout the content can be taller than the column, so the scrollbar
 * is there, the content is narrower by the bar and a requirement title is measured with one more line: the
 * row was given a glide to a height it does not have at the painted width, and dropped back a line in one
 * frame when that glide landed. So a column is held at the width that was painted (`WidthHold.pin`, from
 * just before the snapshot of a commit until its settle is done) and at its new width during the settle of
 * a width change: every size is read at the width the rows are painted at.
 *
 * The third half (parity round 6, second run: the same six rows, 18 to 21 px down in the first frame after
 * a commit and 18 px back up in the next). A scrollbar is sticky: the browser starts each layout from the
 * scrollbar state the last layout left, and takes an auto scrollbar away only when the content fits at the
 * narrower width. The settle's measuring layout (new rows whole) switches the bar on; with the pin simply
 * removed, the next layout starts with the bar, a title at rest wraps to one more line at the narrower
 * width, and when the column is within a line of its height the content then really overflows and the bar
 * stays: a painted jump that the observer repairs a frame later. So every pin ends with one layout read
 * WHILE STILL PINNED (rows as drawn, at the painted width: the bar is resolved from what will be painted),
 * then the pin goes, the width is read once, and if it is not the painted width (the bar is really needed
 * with the rows as drawn) the column is settled for that width at once, in the same task, instead of a
 * frame later by the observer. While pinned the scroller's horizontal overflow is cut (inline
 * `overflow-x:hidden`), so a column pinned wider than a scroller that has its bar for one layout never
 * brings a horizontal bar into that layout. `rewrapSettle` works the same way: after its pinned snapshot
 * it reads the width again and settles nothing when the column is back at the painted width (the change
 * was only a sticky bar), and it returns the width the column really has after its settle.
 *
 * And rows growing past the column's height with no commit (the real crossing) are caught in the frame
 * that does it, not after it: while the engine has motion in flight one `engine.clock.once` callback per
 * frame (it runs after that frame's motion steps, in the same frame callback) reads the column's width and
 * settles at once on a change. A reader of layout in a later callback of the same frame, and the paint,
 * see the row at its painted height on its way to the new one. Nothing is booked while nothing moves
 * (MASTER-PLAN D.1); the observer stays for width changes with nothing moving (window, breakpoint, drawer)
 * and finds the width unchanged after a repair made in the frame.
 *
 * Cost. A commit with motion live: two style writes on the column and two on its scroller, and two layouts
 * more than the snapshot and the settle already force (the pinned read after the settle, the width read
 * after the pin; both are small, only what the settle just drew is dirty). A frame with motion in flight:
 * one width read after the motion steps (the layout the paint of that frame needs anyway, made earlier).
 * Idle: nothing.
 */

import { Component, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { MotionEngine } from '../../motion/engine.js'

type RO = typeof ResizeObserver

const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.5

/**
 * Pins `col` at `w` px and cuts the horizontal overflow of its scroller `box` meanwhile. Returns the
 * release: `release(true)` first reads layout while still pinned (see the file comment: a sticky scrollbar
 * is resolved from the rows as they are drawn, at the pinned width), then gives both styles back.
 */
function pinAt(col: HTMLElement, w: number, box: HTMLElement | null | undefined): (read: boolean) => void {
  const own = col.style.width
  const ox = box ? box.style.overflowX : ''
  col.style.width = `${String(w)}px`
  if (box) box.style.overflowX = 'hidden'
  return read => {
    if (read) void col.offsetHeight
    col.style.width = own
    if (box) box.style.overflowX = ox
  }
}

/**
 * One width check of `col` (exposed for tests). `was` is the width recorded last time (-1: none yet);
 * returns the width to record: the width the column really has when the check is done. `before` runs
 * after the new width applies and before the settle (the right column passes fitNames, as its own settle
 * does when its width moved). `box` is the column's scroller (its horizontal overflow is cut while pinned).
 */
export function rewrapSettle(col: HTMLElement, engine: MotionEngine, was: number, before?: (el: HTMLElement) => void, box?: HTMLElement | null): number {
  // in an observer callback this read comes after layout and costs none; in a frame check it is that frame's layout
  const now = col.getBoundingClientRect().width
  if (same(now, was)) return was
  if (was <= 0 || now <= 0 || !col.isConnected || !engine.live()) return now
  // what was painted: rows at rest at their heights at the old width, moving rows at their current size
  let free = pinAt(col, was, box)
  const painted = engine.snap(col)
  free(true)
  // the pinned layout resolved a sticky scrollbar: back at the painted width means nothing painted changes
  let at = col.getBoundingClientRect().width
  if (same(at, was)) return was
  if (at <= 0) return at
  // at most twice: the settle draws rows at their painted heights, which can take the scrollbar away again
  // (content that fits at the wide width only); the second pass then settles for the width that holds
  for (let pass = 0; ; pass++) {
    before?.(col)
    // natural sizes are read at the new width, whatever the scrollbar does while motion styles are cleared
    free = pinAt(col, at, box)
    engine.settle(col, painted)
    free(true)
    const end = col.getBoundingClientRect().width
    if (same(end, at) || end <= 0 || pass === 1) return end
    at = end
  }
}

/** Holds a column at the width that was painted while a commit is snapshotted and settled (see the file comment). */
export interface WidthHold {
  /** Pins the column to the width painted last (no layout read). No-op with motion off or before a width is known. */
  pin(): void
  /**
   * The column's `onSettled`: ends the pin (a layout read while pinned, the column's own width back, one
   * width read, and a settle at once if the width is not the painted one), then starts the frame check
   * while motion is in flight.
   */
  unpin(): void
}

interface HoldState {
  /** the column width painted last (-1: none yet) */
  w: number
  /** the release of the pin in force, if any */
  free: ((read: boolean) => void) | null
  box: HTMLElement | null
  engine: MotionEngine
  before: ((el: HTMLElement) => void) | undefined
  hold: WidthHold
  /** observing (mounted, with a ResizeObserver) */
  on: boolean
  /** a frame check is booked */
  booked: boolean
  watch: () => void
}

/**
 * Settles `col` again when its width changes outside a commit (see the file comment). `scroller` is a
 * selector of the box to observe, matched from `col` up (`closest`); without a match the column's parent.
 * Returns the column's width hold: draw `WidthPin` with it as the first child of the column's
 * `MotionColumn` and pass `hold.unpin` as that column's `onSettled`. A column that is settled by someone
 * else (the inspector) uses the hook alone: width changes and the frame check, no pin.
 */
export function useWidthSettle(col: RefObject<HTMLElement | null>, engine: MotionEngine, scroller: string, before?: (el: HTMLElement) => void): WidthHold {
  const st = useRef<HoldState | null>(null)
  if (!st.current) {
    const idle = (): void => undefined
    const n: HoldState = { w: -1, free: null, box: null, engine, before, hold: { pin: idle, unpin: idle }, on: false, booked: false, watch: idle }
    const check = (): void => {
      n.booked = false
      const el = col.current
      if (!n.on || !el) return
      // after this frame's motion steps: a width that moved (rows grew past the column, or shrank back) is settled now
      n.w = rewrapSettle(el, n.engine, n.w, n.before, n.box)
      n.watch()
    }
    // one callback per frame, only while something moves (no callback while idle)
    n.watch = (): void => {
      if (n.booked || !n.on || n.engine.size === 0) return
      n.booked = true
      n.engine.clock.once(check)
    }
    n.hold = {
      pin: () => {
        if (n.free) { n.free(false); n.free = null }
        const el = col.current
        if (!el || n.w <= 0 || !n.engine.live()) return
        n.free = pinAt(el, n.w, n.box)
      },
      unpin: () => {
        const free = n.free
        if (free) {
          n.free = null
          free(true)
          const el = col.current
          // the scrollbar is now what the rows as drawn need: a width other than the painted one is settled at once
          if (n.on && el) n.w = rewrapSettle(el, n.engine, n.w, n.before, n.box)
        }
        n.watch()
      },
    }
    st.current = n
  }
  const s = st.current
  s.engine = engine
  s.before = before
  const hold = s.hold
  useLayoutEffect(() => {
    const el = col.current
    const R = (globalThis as unknown as { ResizeObserver?: RO }).ResizeObserver
    if (!el || !R) return
    const box = el.closest<HTMLElement>(scroller) ?? el.parentElement
    if (!box) return
    s.box = box
    s.on = true
    // the width painted at mount (one read in this layout effect); the observer's first call then finds it unchanged
    s.w = el.getBoundingClientRect().width
    // the scroller's own content width, from the observer's entry (no layout read): a change of its height
    // alone (the right column yielding room) returns here, so nothing is read while the column moves
    let sw = -1
    const ro = new R(entries => {
      const e = entries[entries.length - 1]
      if (e) { const x = e.contentRect.width; if (same(x, sw)) return; sw = x }
      s.w = rewrapSettle(el, s.engine, s.w, s.before, box)
      s.watch()
    })
    ro.observe(box)
    return () => {
      ro.disconnect()
      if (s.free) { s.free(false); s.free = null }
      s.on = false; s.box = null; s.w = -1
    }
  }, [col, scroller, s])
  // a commit of the host that left motion in flight starts the frame check, whoever settles the column
  // (the inspector's rows are settled by the right column, after this effect: hence the microtask)
  useLayoutEffect(() => { if (s.on && !s.booked) queueMicrotask(s.watch) })
  return hold
}

/**
 * Pins its column at the painted width just before the column's snapshot of a commit: a child's
 * getSnapshotBeforeUpdate runs before its parent's, so as the first child of a `MotionColumn` it runs
 * before that column reads anything. Draws nothing. The column's `onSettled` ends the pin (`hold.unpin`).
 */
export class WidthPin extends Component<{ hold: WidthHold }> {
  override getSnapshotBeforeUpdate(): null { this.props.hold.pin(); return null }
  override componentDidUpdate(): void { /* React requires it next to getSnapshotBeforeUpdate */ }
  override render(): ReactNode { return null }
}
