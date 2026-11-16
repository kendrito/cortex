/**
 * Layout motion engine (MASTER-PLAN C.1 row "animHeight, growIn, foldOut, settleLayout, snapLayout,
 * syncKeyed, markNew, restoreFolds"; mockup lines 1488-1660, the r4 engine). Size changes are real
 * layout: a block animates its own height, clipped, and layout moves everything after it. Nothing in a
 * column is translated, so two siblings are never drawn over each other and no block leaves a hole.
 * Each block keeps one velocity that new data retargets (rules.ts), and each column has one speed budget.
 * A block moving inside another moving block keeps its own motion and carries the outer one with it
 * (`follow`), so nothing inside a moving block ever snaps (the mockup let an inner row land at once).
 *
 * React owns the DOM, so the mockup's in-place morph is React's keyed reconciliation, and a row that
 * leaves is kept rendered by the presence helper (react.tsx) until `foldOut` calls back. The engine only
 * writes inline motion styles (height, padding, margin, opacity, overflow, flex, max-height) on the
 * elements it tracks and restores them when a motion lands.
 *
 * Usage per column: `const s = engine.snap(root)` before React commits (getSnapshotBeforeUpdate), then
 * `engine.settle(root, s)` after it (componentDidUpdate). `engine.arm()` after the first settled paint:
 * the first paint never animates.
 */

import { PREFIX, clsSel, idSel } from '../styles/cls.js'
import { FrameClock, browserFrameHost, type FrameHost } from './clock.js'
import { FrameGate, type GateMode } from './gate.js'
import { LM_DT, stepMotion, type MotionState } from './rules.js'

/** Elements the engine tracks inside a column (mockup TRACK). */
const TRACK = ['[data-flip]', '[data-ah]', clsSel('arow'), clsSel('more-row'), clsSel('lane-h'), clsSel('ldi')].join(',')
/** Columns: each has its own speed budget (mockup lmRoot). */
export const ROOTS = ['r-left', 'r-right', 'r-scroll', 'r-layer'].map(idSel).join(',')
/** Regions whose rows the column settle leaves alone (map nodes, timeline, the docked layer). */
export const EXCLUDE = [idSel('r-nodes'), clsSel('tlv'), idSel('r-layer')].join(',')
export const FOLDING = 'aidlc-folding'
/** A lane's detail (`.ld`): while it is not open its grid row is 0, so nothing inside it moves the lane. */
const DETAIL = PREFIX + 'ld'
const OPEN = PREFIX + 'open'

const PROPS = ['height', 'minHeight', 'overflow', 'opacity', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom'] as const
type Prop = typeof PROPS[number]
type Mode = 'size' | 'enter' | 'leave' | 'basis' | 'cap'

export interface MotionItem extends MotionState {
  el: HTMLElement
  key: object
  mode: Mode
  base: Record<Prop, string>
  H: number; O: number; pt: number; pb: number; mt: number; mb: number
  empty: boolean
  from0: boolean
  done: (() => void) | null
}

export interface LayoutSnapshot {
  h: Map<Element, number>
  flip: Map<string, { el: Element; h: number }>
  skip: Element[]
  /**
   * Whether the column showed a vertical scrollbar when the snapshot was taken; null when the column is no
   * scroll container (or the snapshot was built by hand). The settle measures with that state pinned.
   */
  bar?: boolean | null
}

/** Whether a scrolling column shows its vertical scrollbar now; null when it does not scroll on that axis. */
function barOf(root: Element): boolean | null {
  const oy = root.ownerDocument.defaultView?.getComputedStyle(root).overflowY
  if (oy === 'scroll') return true
  return oy === 'auto' ? root.scrollHeight > root.clientHeight : null
}

export interface BoxMeasure {
  /** Border-box height, paddings and margins of an element whose motion styles are cleared. */
  box(el: HTMLElement): { H: number; pt: number; pb: number; mt: number; mb: number }
}

const domMeasure: BoxMeasure = {
  box(el) {
    const cs = el.ownerDocument.defaultView!.getComputedStyle(el)
    const n = (v: string): number => parseFloat(v) || 0
    return { H: el.offsetHeight, pt: n(cs.paddingTop), pb: n(cs.paddingBottom), mt: n(cs.marginTop), mb: n(cs.marginBottom) }
  },
}

export interface EngineOptions {
  frames?: FrameHost
  measure?: BoxMeasure
  /** Reduced motion, read at every decision (the OS setting or the host flag). */
  reduced?: () => boolean
  /** The update gate's mode (default `auto`: frame-coalesced, immediate under a React act test environment). */
  gate?: GateMode
}

const BODY_ROOT = { body: true }

export class MotionEngine {
  readonly clock: FrameClock
  /** The pane's update gate (gate.ts): one render per frame, on this engine's frame clock. */
  readonly gate: FrameGate
  private readonly measure: BoxMeasure
  private readonly reducedFn: () => boolean
  private readonly items = new Map<object, MotionItem>()
  private readonly emptyPending = new Map<Element, () => void>()
  /** Emptied blocks that have folded to 0 and stay drawn at 0 until their content is cleared (setEmptyPending(el, false)). */
  private readonly landedEmpty = new Map<Element, MotionItem>()
  /**
   * Rows whose fold has landed, kept (drawn at 0) until React removes them: if the same
   * render wants such a row again, `reviveLanded` gives it its own styles back (requests/A08c.md item 11).
   * Weak: a row React removed is forgotten with it.
   */
  private readonly landedLeave = new WeakMap<Element, { it: MotionItem; display: string | null }>()
  private stopLoop: (() => void) | null = null
  private last: number | null = null
  private armedFlag = false
  /** Told when layout motion starts and when the last one lands (setActiveListener). */
  private activeFn: ((on: boolean) => void) | null = null

  constructor(opts: EngineOptions = {}) {
    this.clock = new FrameClock(opts.frames ?? browserFrameHost())
    this.gate = new FrameGate(this.clock, opts.gate)
    this.measure = opts.measure ?? domMeasure
    this.reducedFn = opts.reduced ?? (() => false)
  }

  /** False until the first settled paint: nothing animates before it (mockup lmArmed). */
  get armed(): boolean { return this.armedFlag }
  arm(): void { this.armedFlag = true }
  disarm(): void { this.armedFlag = false }
  reduced(): boolean { return this.reducedFn() }
  /** Motion is allowed now: armed and not reduced. */
  live(): boolean { return this.armedFlag && !this.reducedFn() }
  /** Blocks in flight (tests, probes). */
  get size(): number { return this.items.size }
  /**
   * `fn(true)` when layout motion starts, `fn(false)` when the last motion has landed (or was flushed).
   * Called only on those two edges, never per frame. The pane marks its root with it, so a probe can wait
   * for a settled picture.
   */
  setActiveListener(fn: ((on: boolean) => void) | null): void { this.activeFn = fn }
  itemOf(el: object): MotionItem | undefined { return this.items.get(el) }

  /* ------------------------------------------------------------ items */

  private rootOf(el: HTMLElement): unknown { return el.closest(ROOTS) ?? BODY_ROOT }
  private baseOf(el: HTMLElement): Record<Prop, string> {
    const o = {} as Record<Prop, string>
    for (const p of PROPS) o[p] = el.style[p]
    return o
  }
  private restore(it: MotionItem): void { const s = it.el.style; for (const p of PROPS) s[p] = it.base[p] }
  private create(el: HTMLElement, mode: Mode, key: object = el): MotionItem {
    // a block held at 0 after its fold gets its own styles back first, so the new motion keeps the right base
    this.restoreLanded(el)
    this.reviveLanded(el)
    const it: MotionItem = { el, key, mode, cur: 0, tgt: 0, v: 0, root: this.rootOf(el), base: this.baseOf(el), H: 0, O: 0, pt: 0, pb: 0, mt: 0, mb: 0, empty: false, from0: false, done: null }
    this.items.set(key, it)
    return it
  }
  private boxOf(it: MotionItem): void {
    const b = this.measure.box(it.el)
    it.H = b.H; it.pt = b.pt; it.pb = b.pb; it.mt = b.mt; it.mb = b.mb; it.O = it.H + it.mt + it.mb
  }

  /** Writes an item's current size as inline styles (mockup lmApply). */
  private apply(it: MotionItem): void {
    const s = it.el.style
    const px = (v: number): string => `${Math.max(0, v).toFixed(2)}px`
    if (it.mode === 'basis') { s.flex = `0 0 ${px(it.cur)}`; s.minHeight = '0px'; s.overflow = 'hidden'; return }
    if (it.mode === 'cap') { s.maxHeight = px(it.cur); return }
    s.overflow = 'hidden'; s.minHeight = '0px'
    if (it.mode === 'size') {
      s.height = px(it.cur)
      if (it.empty) s.opacity = String(Math.max(0, Math.min(1, it.H ? it.cur / it.H : 0)))
      else if (it.from0) s.opacity = String(Math.max(0, Math.min(1, it.tgt ? it.cur / it.tgt : 1)))
      else s.opacity = it.base.opacity
      return
    }
    // enter and leave: the outer size (box plus margins) grows or shrinks; padding, margins and opacity scale with it
    const f = it.O > 0 ? Math.max(0, Math.min(1, it.cur / it.O)) : 0
    s.height = px(f * it.H); s.paddingTop = px(f * it.pt); s.paddingBottom = px(f * it.pb); s.marginTop = px(f * it.mt); s.marginBottom = px(f * it.mb); s.opacity = String(f)
  }

  /** A motion lands (mockup lmFinish). */
  private finish(it: MotionItem): void {
    this.items.delete(it.key)
    const done = it.done; it.done = null
    if (it.mode === 'cap') { it.el.style.maxHeight = `${it.tgt.toFixed(0)}px`; return }
    if (it.mode === 'leave') { this.landedLeave.set(it.el, { it, display: null }); done?.(); return }
    if (it.mode === 'basis') { it.el.style.flex = `0 0 ${it.tgt.toFixed(0)}px`; it.el.style.minHeight = it.base.minHeight; it.el.style.overflow = it.base.overflow; done?.(); return }
    if (it.empty) {
      const d = this.emptyPending.get(it.el); this.emptyPending.delete(it.el)
      // the block stays drawn at 0 until its holder has cleared the content (its next render, through the
      // pane's update gate): restoring the styles first would show the old content at full height for a frame
      if (d) { this.landedEmpty.set(it.el, it); d(); done?.(); return }
    }
    this.restore(it)
    done?.()
  }

  private restoreLanded(el: Element): void {
    const it = this.landedEmpty.get(el)
    if (!it) return
    this.landedEmpty.delete(el)
    if (!this.items.has(it.key)) this.restore(it)
  }

  /** Starts the frame loop if it is not running (the first step measures from now). */
  private kick(): void {
    if (this.stopLoop !== null) return
    this.last = this.clock.now()
    this.stopLoop = this.clock.run(t => this.frame(t))
    this.activeFn?.(true)
  }

  /** One drawn frame (mockup lmFrame). Returns true while something still moves. Exposed for tests. */
  frame(t: number): boolean {
    // the first step measures from the kick, so it never covers more than one frame (mockup lmKick)
    const dt = this.last === null ? 16 : Math.max(1, Math.min(LM_DT, t - this.last)); this.last = t
    const step: MotionItem[] = []
    for (const it of [...this.items.values()]) {
      if (!it.el.isConnected) { this.items.delete(it.key); continue }
      // a capped block moving entirely above its cap is invisible: it lands at once and spends none of the budget
      if (it.mode === 'size' && it.el.style.maxHeight) {
        const c = parseFloat(it.el.style.maxHeight)
        if (it.cur >= c - 0.5 && it.tgt >= c - 0.5) { it.cur = it.tgt; this.apply(it); this.finish(it); continue }
      }
      step.push(it)
    }
    const before = step.map(it => it.cur)
    // blocks at rest land; a block that reached its target this frame lands on the next one (at rest by then)
    const { landed } = stepMotion(step, dt)
    // a block that moves inside another moving block carries it along (follow), before anything is drawn
    this.follow(step, before)
    for (const it of step) { this.apply(it); if (landed.includes(it)) this.finish(it) }
    const more = this.items.size > 0
    if (!more) { this.stopLoop = null; this.last = null; this.activeFn?.(false) }
    return more
  }

  /* ------------------------------------------------------------ nested blocks */

  /**
   * The nearest block around `it` (inside its column) that has a motion of its own, so an explicit height:
   * what `it` moving changes the size of. Null when nothing around it moves (layout carries the change),
   * or when a closed lane detail lies between (its 0 grid row hides the change from the lane).
   */
  private parentOf(it: MotionItem): MotionItem | null {
    const stop = it.root === BODY_ROOT ? null : it.root as Element
    for (let p = it.el.parentElement; p && p !== stop; p = p.parentElement) {
      const o = this.items.get(p)
      if (o) return o
      if (p.classList.contains(DETAIL) && !p.classList.contains(OPEN)) return null
    }
    return null
  }

  /**
   * True for a block whose height follows what moves inside it: a size motion that is not an emptied
   * block, or a block growing in. A folding row, an emptied block (target 0), the chat's basis and a cap
   * keep their own height: what moves inside them is clipped by it and goes no further.
   */
  private static follows(p: MotionItem): boolean {
    return (p.mode === 'size' && !p.empty) || p.mode === 'enter'
  }

  /** A block whose size moves by `d` (in its own units, which are its outer size) inside `p`. */
  private static carry(p: MotionItem, d: number): void {
    p.cur += d; p.tgt += d
    if (p.mode === 'enter') { p.O += d; p.H += d }
  }

  /**
   * Nested motion (requests: L8 live scenario, the docked translation at speed 8). A row that grows, changes
   * size or folds inside a block that is moving keeps its own motion, and the block around it follows it
   * rigidly: its drawn height and its target move by exactly what the row moved this frame, so the block's
   * own motion (target minus drawn height) is unchanged and its target is always the height layout would
   * give it now. Nothing inside or after the block moves by more than the column's budget allows, a row
   * that folds out is never taken out of layout at once (which pulled every row after it up by its height
   * in one frame), and the block can land at any time: the height it lands on is the one layout gives it.
   * Deepest blocks first, so a block passes on what it was carried by together with its own move.
   */
  private follow(step: readonly MotionItem[], before: readonly number[]): void {
    const moved = new Map<MotionItem, number>()
    step.forEach((it, i) => { const d = it.cur - before[i]!; if (d !== 0 && it.mode !== 'basis' && it.mode !== 'cap') moved.set(it, d) })
    if (moved.size === 0) return
    // one walk up the tree per block and frame (a few dozen blocks at most, no layout read)
    const par = new Map<MotionItem, MotionItem | null>()
    const parent = (it: MotionItem): MotionItem | null => { let p = par.get(it); if (p === undefined) { p = this.parentOf(it); par.set(it, p) } return p }
    const depth = new Map<MotionItem, number>()
    const depthOf = (it: MotionItem): number => {
      let d = depth.get(it)
      if (d === undefined) { const p = parent(it); d = p ? depthOf(p) + 1 : 0; depth.set(it, d) }
      return d
    }
    const order = step.filter(it => it.mode !== 'basis' && it.mode !== 'cap').sort((a, b) => depthOf(b) - depthOf(a))
    for (const it of order) {
      const d = moved.get(it)
      if (!d) continue
      const p = parent(it)
      if (!p || !MotionEngine.follows(p)) continue
      MotionEngine.carry(p, d)
      moved.set(p, (moved.get(p) ?? 0) + d)
    }
  }

  /* ------------------------------------------------------------ public motions */

  /**
   * A row or block leaves: it folds out where it is, its space closing as it fades (r3 rules 3 and 4;
   * mockup foldOut). `done` runs when it has folded (or at once when motion is off): remove it then.
   */
  foldOut(el: HTMLElement, done: () => void): void {
    if (!this.live() || !el.isConnected) { const it = this.items.get(el); if (it) this.items.delete(el); done(); return }
    let it = this.items.get(el)
    if (!it) {
      const h = el.offsetHeight
      if (!h) { done(); return }
      it = this.create(el, 'leave'); this.boxOf(it); it.cur = it.O
    } else if (it.mode === 'size' || it.mode === 'basis') {
      const cur = it.cur; this.restore(it); this.boxOf(it); it.H = cur; it.O = cur + it.mt + it.mb; it.cur = it.O; it.v = 0
    }
    it.mode = 'leave'; it.tgt = 0; it.empty = false; it.done = done
    el.classList.add(FOLDING)
    this.apply(it); this.kick()
  }

  /** A folding row that is wanted again grows back from where it is (no snap; mockup revive). */
  revive(el: HTMLElement): void {
    el.classList.remove(FOLDING)
    const it = this.items.get(el)
    if (it && it.mode === 'leave') { it.mode = 'enter'; it.tgt = it.O; it.done = null; this.kick() }
  }

  /**
   * A row whose fold has landed (its leave styles still on: height 0, no padding or margin, opacity 0)
   * but that the same render wants again (the presence helper: a fold
   * that lands and a push that wants the key in one frame are one render). Its own styles come back, so the
   * column's settle sees it as a new row and grows it from 0 (requests/A08c.md item 11). No-op otherwise.
   */
  reviveLanded(el: Element): void {
    const held = this.landedLeave.get(el)
    if (!held) return
    this.landedLeave.delete(el)
    if (this.items.has(held.it.key)) return
    this.restore(held.it)
    if (held.display !== null) held.it.el.style.display = held.display
    held.it.el.classList.remove(FOLDING)
  }

  /** True while `el` folds out. */
  isFolding(el: Element): boolean { return this.items.get(el)?.mode === 'leave' }

  /**
   * A data-ah block was emptied: it keeps its content while its height goes to 0 (r3 rule 3, mockup
   * `setIf` with `__emptyPending`). `done` clears the held content when it lands. `false` cancels.
   */
  setEmptyPending(el: Element, done: (() => void) | false): void {
    // the holder no longer holds old content: a block that folded to 0 gets its own styles back
    this.restoreLanded(el)
    if (done === false) this.emptyPending.delete(el)
    else this.emptyPending.set(el, done)
  }
  isEmptyPending(el: Element): boolean { return this.emptyPending.has(el) }

  /**
   * The chat's height moves on the column's budget (mockup lmBasis). `snap`: set it at once, as the
   * mockup's first-paint fitRight does (the first fit after the column mounts; requests/A21.md item 28).
   */
  basis(el: HTMLElement, h: number, done?: () => void, snap = false): void {
    // motion off (reduced or disarmed) while a basis motion is in flight: put back the min-height and
    // overflow it borrowed (as drop does), so the next basis motion reads the real base and CSS min-height applies
    if (snap || !this.live() || !el.isConnected) { this.drop(el); el.style.flex = `0 0 ${String(Math.round(h))}px`; done?.(); return }
    let it = this.items.get(el)
    const cur0 = el.offsetHeight
    if (!it) {
      if (Math.abs(cur0 - h) < 1) { el.style.flex = `0 0 ${String(Math.round(h))}px`; done?.(); return }
      it = this.create(el, 'basis'); it.cur = cur0
    }
    it.tgt = h; if (done) it.done = done
    this.apply(it); this.kick()
  }

  /**
   * Stops a block's motion where it is without landing it (its callback does not run) and puts back the
   * inline styles the basis motion borrowed (mockup `LM.delete` before the stacked layout resets the chat).
   */
  drop(key: object): void {
    const it = this.items.get(key)
    if (!it) return
    this.items.delete(key)
    if (it.mode === 'basis') { it.el.style.minHeight = it.base.minHeight; it.el.style.overflow = it.base.overflow }
  }

  /**
   * A max-height cap on `el` that moves on the column's budget (the Now card in a tight right column,
   * FINAL-DESIGN 3.2 step 4). `cap` null lifts it from the height being drawn, so lifting never jumps.
   * `snap`: set (or lift) it at once, nothing moves (the first fit after the column mounts).
   */
  cap(el: HTMLElement, cap: number | null, key: object, snap = false): void {
    const ci = this.items.get(key)
    if (cap === null) {
      if (ci) this.items.delete(key)
      if (!el.style.maxHeight) return
      const c = Math.min(parseFloat(el.style.maxHeight), el.offsetHeight)
      const it = this.items.get(el)
      // snapped: lifted at once
      if (!snap && it && it.mode === 'size' && it.cur > c) { it.cur = c; it.v = 0 }
      else if (!snap && !it && el.offsetHeight > c - 1 && el.scrollHeight > c + 1 && this.live()) {
        const n = this.create(el, 'size'); n.cur = c; el.style.maxHeight = ''; this.boxOf(n); n.tgt = n.H; this.apply(n); this.kick()
      }
      el.style.maxHeight = ''
      return
    }
    const h = el.offsetHeight
    const nat = el.style.maxHeight ? el.scrollHeight : h
    const c0 = ci ? ci.cur : Math.min(parseFloat(el.style.maxHeight) || Infinity, h)
    if (snap || Math.abs(Math.min(nat, cap) - Math.min(nat, c0)) < 1 || !this.live()) { if (ci) this.items.delete(key); el.style.maxHeight = `${String(cap)}px`; return }
    const it = ci ?? this.create(el, 'cap', key)
    if (!ci) it.cur = Math.min(c0, nat)
    it.tgt = cap; this.apply(it); this.kick()
  }

  /* ------------------------------------------------------------ column snapshot and settle */

  /** The displayed height of every tracked block before an update (mockup snapLayout). */
  snap(root: Element): LayoutSnapshot {
    const h = new Map<Element, number>()
    const flip = new Map<string, { el: Element; h: number }>()
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(TRACK))) {
      if (el.classList.contains(FOLDING)) continue
      const it = this.items.get(el)
      const v = it && it.mode !== 'leave' ? it.cur : el.offsetHeight
      h.set(el, v)
      const k = el.getAttribute('data-flip')
      if (k !== null) flip.set(k, { el, h: v })
    }
    return { h, flip, skip: [], bar: barOf(root) }
  }

  /** After the update: every block whose height changed animates from what was drawn (mockup settleLayout). */
  settle(root: Element, B: LayoutSnapshot): void {
    // a block held at 0 whose holder went away holds nothing any more
    for (const el of [...this.landedEmpty.keys()]) if (!el.isConnected) this.landedEmpty.delete(el)
    const els = Array.from(root.querySelectorAll<HTMLElement>(TRACK)).filter(el => !el.closest('.' + FOLDING) && el.dataset.ah !== 'flex' && !el.closest(EXCLUDE))
    const skipped = (el: Element): boolean => B.skip.some(s => s.contains(el))
    // The natural heights are read with every motion style cleared: blocks that grow in are whole for that
    // one layout, so a column near its viewport height would overflow, take a scrollbar for the measure
    // only, wrap its text about one scrollbar narrower and hand out targets taller than what is drawn (the
    // block then drops to its real height in one frame when it lands). The scrollbar state of the drawn
    // column is pinned while the settle measures; both values keep the column a scroll container and its
    // scroll position, and the inline value is put back before anything is applied.
    const scroller = B.bar == null ? null : root as HTMLElement
    const overflowY = scroller ? scroller.style.overflowY : ''
    if (scroller) scroller.style.overflowY = B.bar ? 'scroll' : 'hidden'
    // 1. clear motion styles on blocks that are moving, so every natural size can be read in one layout
    const act = new Set<HTMLElement>()
    for (const el of els) { const it = this.items.get(el); if (it && (it.mode === 'size' || it.mode === 'enter')) { this.restore(it); act.add(el) } }
    // a capped block is measured uncapped; its cap is a separate motion
    const capped = els.filter(el => el.style.maxHeight).map(el => [el, el.style.maxHeight] as const)
    for (const [el] of capped) el.style.maxHeight = ''
    const nat = new Map<HTMLElement, number>()
    for (const el of els) nat.set(el, el.offsetHeight)
    for (const [el, v] of capped) el.style.maxHeight = v
    // 2. classify: moving (continues), new, replaced, emptied, resized at rest
    const kind = new Map<HTMLElement, 'act' | 'new' | 'rep' | 'empty' | 'size'>()
    const repH = new Map<HTMLElement, number>()
    for (const el of els) {
      if (skipped(el)) { const it = this.items.get(el); if (it) { this.items.delete(el); this.restore(it) } continue }
      if (act.has(el)) { kind.set(el, 'act'); continue }
      if (!B.h.has(el)) {
        const k = el.getAttribute('data-flip')
        const was = k !== null ? B.flip.get(k) : undefined
        if (was && was.el !== el) { kind.set(el, 'rep'); repH.set(el, was.h) } else kind.set(el, 'new')
        continue
      }
      if (this.emptyPending.has(el)) { kind.set(el, 'empty'); continue }
      if (Math.abs(nat.get(el)! - B.h.get(el)!) >= 1) kind.set(el, 'size')
    }
    const changed = [...kind.keys()]
    // blocks this settle creates whole (grown in, or a new element in a replaced block's place): what is
    // inside them is new too and is drawn at once inside their clip. Inside any other moving block a row
    // keeps a motion of its own, and the block follows it (follow): a row that appears, changes or folds
    // inside a block that is already moving never moves the rows after it by its height in one frame
    const fresh = new Set<Element>()
    const insideFresh = (el: Element): boolean => { for (let p = el.parentElement; p && p !== root; p = p.parentElement) if (fresh.has(p)) return true; return false }
    // the outer size each block had while the column was measured (motion styles cleared): a block around
    // it was measured with it at that size, but it is drawn at its own height from now on
    const measured = new Map<MotionItem, number>()
    for (const el of changed) {
      const k = kind.get(el)!
      if (insideFresh(el)) { const it = this.items.get(el); if (it) { this.items.delete(el); this.restore(it) } continue }
      const hasInner = changed.some(o => o !== el && el.contains(o))
      if ((k === 'size' || k === 'rep') && hasInner) continue // a container: its rows move and it follows them
      if (k === 'act') {
        const it = this.items.get(el)!
        if (it.mode === 'enter') { this.boxOf(it); it.tgt = it.O; measured.set(it, it.O) } else { const e = this.emptyPending.has(el); it.tgt = e ? 0 : nat.get(el)!; it.empty = e; measured.set(it, nat.get(el)!) }
        continue
      }
      if (k === 'new') {
        if (el.dataset.ah !== undefined && !nat.get(el)) continue
        const it = this.create(el, 'enter'); this.boxOf(it); it.cur = 0; it.tgt = it.O
        if (!it.O) { this.items.delete(el); continue }
        measured.set(it, it.O); fresh.add(el); continue
      }
      if (k === 'rep' || k === 'size') {
        const h0 = k === 'rep' ? repH.get(el)! : B.h.get(el)!
        const it = this.create(el, 'size'); it.cur = h0; it.tgt = nat.get(el)!; it.from0 = h0 < 1
        measured.set(it, nat.get(el)!)
        if (k === 'rep') fresh.add(el)
        continue
      }
      // emptied
      const it = this.create(el, 'size'); it.cur = B.h.get(el)!; it.H = it.cur || 1; it.tgt = 0; it.empty = true
      measured.set(it, nat.get(el)!)
    }
    // the last measurement is done: the column scrolls as it is styled again
    if (scroller) scroller.style.overflowY = overflowY
    // a block that follows what moves inside it aims at the height layout gives it with every block inside
    // drawn where it is now (follow keeps it so from here): a row growing in from 0 is not in it yet, a
    // folding row is in it at its folded height (it was measured so, and follow takes it out as it folds)
    for (const it of this.items.values()) {
      const m = measured.get(it)
      if (m === undefined || !it.el.isConnected || !root.contains(it.el)) continue
      const c = it.cur - m
      if (c === 0 || it.mode === 'basis' || it.mode === 'cap') continue
      const p = this.parentOf(it)
      // only the target moves: the block is still drawn where it was (no jump)
      if (p && MotionEngine.follows(p)) { p.tgt += c; if (p.mode === 'enter') { p.O += c; p.H += c } }
    }
    // an emptied block that was not seen as moving (no height, or motion off) clears at once
    for (const [el, d] of [...this.emptyPending]) {
      if (!root.contains(el)) continue
      const it = this.items.get(el)
      if (!it || !it.empty) { this.emptyPending.delete(el); d() }
    }
    for (const it of this.items.values()) if (it.el.isConnected && root.contains(it.el)) this.apply(it)
    if (this.items.size) this.kick()
  }

  /**
   * Lands every motion at once (hidden tab, reduced motion switched on, full screen toggled, unmount). An
   * emptied block that lands here stays drawn at 0 like any other landing: its holder's clearing render
   * gives its styles back (setEmptyPending(el, false)); restoring them here would show the old content at
   * full height for a frame before that render.
   */
  flush(): void {
    for (const it of [...this.items.values()]) { it.cur = it.tgt; it.v = 0; this.apply(it); this.finish(it) }
    for (const [el, d] of [...this.emptyPending]) { this.emptyPending.delete(el); d() }
    if (this.stopLoop) { this.stopLoop(); this.stopLoop = null; this.last = null; this.activeFn?.(false) }
  }

  /** Unmount: the elements go with the pane, so blocks held at 0 are only forgotten. */
  dispose(): void { this.flush(); this.landedEmpty.clear(); this.gate.dispose(); this.clock.dispose() }
}
