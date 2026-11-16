/**
 * React bindings of the motion engine (mockup `snapLayout`/`settleLayout` around a render, `syncKeyed`
 * with `foldOut`/`revive`, `setIf` keeping an emptied block's content while it folds, `freshen`).
 *
 * - `MotionColumn` wraps one scrolling column (docked scroll, plan column, right column): it snapshots
 *   the tracked heights before React commits and settles them after (getSnapshotBeforeUpdate).
 * - `usePresence` keeps a keyed row that left rendered, marked leaving, until the engine has folded it
 *   out where it was; a row that comes back while folding grows back from where it is.
 * - `HeightBlock` is a `data-ah` block: when its content goes away it keeps the old content while its
 *   height goes to 0 (no hole, no snap).
 * - `useFresh` marks text that changed since the last render (the 220 ms rise of an activity line, the
 *   320 ms cross-fade of the Now card), never on the first render and never under reduced motion.
 * - `useFrameState` and `useFrameRender` are the pane's state hooks for changes that do not come from a
 *   React event of their own: they go through the engine's update gate (gate.ts), so everything that
 *   changes in one frame is one commit (MASTER-PLAN D.1). Timers, promises, effects and motion landings
 *   use them instead of `useState`.
 */

import { Component, createContext, createElement, useCallback, useContext, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { MotionEngine, type LayoutSnapshot } from './engine.js'
import type { FrameGate } from './gate.js'

export const MotionContext = createContext<MotionEngine | null>(null)

/** The pane's engine (one per pane). Components outside a pane get a disarmed engine that never animates. */
export function useMotion(): MotionEngine {
  const m = useContext(MotionContext)
  const fallback = useRef<MotionEngine | null>(null)
  if (m) return m
  if (!fallback.current) fallback.current = new MotionEngine({ reduced: () => true })
  return fallback.current
}

/** A state setter of `useFrameState`: the change is drawn in the pane's next render (one per frame). */
export type FrameSetter<T> = (next: T | ((prev: T) => T), now?: boolean) => void

interface FrameStore {
  n: number
  fn: (() => void) | null
  sub: (fn: () => void) => () => void
  get: () => number
  fire: () => void
}

function frameStore(): FrameStore {
  const s: FrameStore = {
    n: 0,
    fn: null,
    sub: fn => { s.fn = fn; return () => { if (s.fn === fn) s.fn = null } },
    get: () => s.n,
    fire: () => { s.n++; s.fn?.() },
  }
  return s
}

/**
 * Tells the gate about a commit this hook's own store started (`n` changed). Such a commit can be a
 * subtree's alone (the pane's after-commit effect does not run then), and the gate must count it, or it
 * would take the flush that caused it for one that drew nothing and reopen within the frame.
 */
function useCommitted(gate: FrameGate, n: number): void {
  useLayoutEffect(() => { gate.committed() }, [gate, n])
}

/**
 * State that changes through the pane's update gate. The setter takes a value or an updater (applied at
 * once to the newest pending value, so several calls before the flush compose as with `useState`); the
 * change is drawn in the pane's next render, together with everything else of that frame. `now` applies
 * it at once instead: only for a layout effect that must correct the first paint (a measured width) or a
 * host event that must be drawn as it is (the tab coming back).
 */
export function useFrameState<T>(gate: FrameGate, initial: T | (() => T)): [T, FrameSetter<T>] {
  const box = useRef<{ v: T; next: T; has: boolean; store: FrameStore; apply: () => void } | null>(null)
  const [, force] = useReducer((n: number) => n + 1, 0)
  if (box.current === null) {
    const v = typeof initial === 'function' ? (initial as () => T)() : (initial as T)
    const b = { v, next: v, has: false, store: frameStore(), apply: () => { /* set below */ } }
    b.apply = () => {
      if (!b.has) return
      b.has = false
      if (Object.is(b.next, b.v)) return
      b.v = b.next
      b.store.fire()
    }
    box.current = b
  }
  const b = box.current
  const n = useSyncExternalStore(b.store.sub, b.store.get, b.store.get)
  useCommitted(gate, n)
  const set = useCallback<FrameSetter<T>>((next, now = false) => {
    const base = b.has ? b.next : b.v
    const v = typeof next === 'function' ? (next as (p: T) => T)(base) : (next as T)
    // nothing pending and nothing changes: no job (a same-value set never books the pane's render). With a
    // value pending the call still goes through, so updaters keep composing on the newest pending value
    if (!b.has && Object.is(v, b.v)) return
    b.next = v
    b.has = true
    if (!now) { gate.request(b.apply); return }
    b.has = false
    if (Object.is(b.next, b.v)) return
    b.v = b.next
    // the store's listener schedules a sync render (inside a layout effect: before the paint); before the
    // store is subscribed (a mount's layout effect) a reducer update does the same
    if (b.store.fn) b.store.fire()
    else { b.store.n++; force() }
  }, [b, gate])
  return [b.v, set]
}

/**
 * A re-render of the calling component in the pane's next render (one per frame). The request is dropped
 * when the component renders for any other reason before the flush (that render already read what changed),
 * so a fold landing in the same frame as a source push costs nothing extra.
 */
export function useFrameRender(gate: FrameGate): () => void {
  const box = useRef<{ dirty: boolean; store: FrameStore; job: () => void } | null>(null)
  if (box.current === null) {
    const b = { dirty: false, store: frameStore(), job: () => { /* set below */ } }
    b.job = () => { if (!b.dirty) return; b.dirty = false; b.store.fire() }
    box.current = b
  }
  const b = box.current
  const n = useSyncExternalStore(b.store.sub, b.store.get, b.store.get)
  useCommitted(gate, n)
  // this render covers every request made before it (a request made during this commit's effects stays)
  b.dirty = false
  return useCallback(() => { b.dirty = true; gate.request(b.job) }, [b, gate])
}

type Attrs = Record<string, unknown>

export interface MotionColumnProps extends Attrs {
  engine: MotionEngine
  as?: string
  children?: ReactNode
  /** Called after every settled update (fit passes such as fitNames and fades run here). */
  onSettled?: (el: HTMLElement) => void
  /** Receives the column's element. */
  elRef?: { current: HTMLElement | null }
  /**
   * Runs before the column settles an update whose column width changed since the last one (requests/A08b.md
   * item 8): a width change can flip a name line between whole and its glyph form with no text change, and
   * the settle must measure the fitted form (mockup: fitNames, then settleLayout). The panes pass fitNames.
   */
  beforeSettle?: (el: HTMLElement) => void
}

/**
 * One column of layout motion. Every update of this component snapshots the tracked blocks before the
 * commit and animates the ones whose height changed after it. Its subtree updates through it (the pane
 * re-renders from the top on every view change), so no change escapes the snapshot.
 */
export class MotionColumn extends Component<MotionColumnProps> {
  private readonly ref: RefObject<HTMLElement> = { current: null }
  private width = -1

  override getSnapshotBeforeUpdate(): LayoutSnapshot | null {
    const el = this.ref.current
    const e = this.props.engine
    return el && e.live() ? e.snap(el) : null
  }

  override componentDidMount(): void {
    const el = this.ref.current
    if (this.props.elRef) this.props.elRef.current = el
    if (!el) return
    if (this.props.beforeSettle) this.width = el.clientWidth
    this.props.onSettled?.(el)
  }

  override componentWillUnmount(): void { if (this.props.elRef) this.props.elRef.current = null }

  override componentDidUpdate(_p: MotionColumnProps, _s: unknown, snap: LayoutSnapshot | null): void {
    const el = this.ref.current
    if (this.props.elRef) this.props.elRef.current = el
    if (!el) return
    if (snap && this.props.beforeSettle) {
      // one width read (the settle reads layout next anyway); fit only when the width moved
      const w = el.clientWidth
      if (w !== this.width) { this.width = w; this.props.beforeSettle(el) }
    }
    if (snap) this.props.engine.settle(el, snap)
    this.props.onSettled?.(el)
  }

  override render(): ReactNode {
    const { engine: _e, as, children, onSettled: _o, elRef: _r, beforeSettle: _b, ...rest } = this.props
    return createElement(as ?? 'div', { ...rest, ref: this.ref }, children)
  }
}

export interface PresenceEntry<T> { key: string; item: T; leaving: boolean }

/**
 * Keyed rows with fold-out (mockup syncKeyed + foldOut + revive). Returns the rows to render: the wanted
 * ones in order, plus each leaving row kept right after the row it followed. Render every entry with
 * `data-key={entry.key}` inside `container`; leaving rows get the `folding` class and leave once folded.
 * A row element without an `id` of its own gets a document-unique one when it is first drawn (`aidlc-row-N`),
 * so two elements that share a key (one folding out of a lane, one growing into another) are never taken
 * for one element moving between them.
 */
export function usePresence<T>(items: readonly T[], keyOf: (t: T) => string, container: RefObject<HTMLElement>, engine: MotionEngine): PresenceEntry<T>[] {
  const prev = useRef<PresenceEntry<T>[]>([])
  const gone = useRef(new Set<string>())
  // a row that has folded leaves in the pane's next render (never a second commit of its own)
  const repaint = useFrameRender(engine.gate)
  const live = engine.live()
  const want = items.map(item => ({ key: keyOf(item), item, leaving: false }))
  const wantKeys = new Set(want.map(w => w.key))
  // a folded key is needed only while the last rendered list still holds it
  for (const k of [...gone.current]) if (wantKeys.has(k) || !prev.current.some(o => o.key === k)) gone.current.delete(k)
  let out: PresenceEntry<T>[] = want
  if (live) {
    out = want.slice()
    const old = prev.current
    old.forEach((o, i) => {
      if (wantKeys.has(o.key) || gone.current.has(o.key)) return
      // keep a leaving row right after the old neighbour it followed
      let at = -1
      for (let j = i - 1; j >= 0; j--) { const q = out.findIndex(e => e.key === old[j]!.key); if (q >= 0) { at = q; break } }
      out.splice(at + 1, 0, { key: o.key, item: o.item, leaving: true })
    })
  }
  prev.current = out
  useLayoutEffect(() => {
    const box = container.current
    if (!box) return
    for (const e of out) {
      const el = box.querySelector<HTMLElement>(`:scope > [data-key="${cssEscape(e.key)}"]`)
      if (!el) continue
      // each row element has an identity of its own: the same key can be on two elements at once (an agent
      // folding out of one lane while it grows into another), and they are two rows, neither of which moves
      if (!el.id) el.id = rowId()
      if (e.leaving) {
        if (!engine.isFolding(el)) engine.foldOut(el, () => { gone.current.add(e.key); repaint() })
      } else if (engine.isFolding(el)) engine.revive(el)
      // a row whose fold landed in the frame of the push that wants it again: its own styles back before
      // the column settles, so it grows in from 0 instead of staying at 0 (requests/A08c.md item 11)
      else engine.reviveLanded(el)
    }
  })
  return out
}

let rowSeq = 0
/** A document-unique id for a presence row element (set once, when the row is first drawn). */
function rowId(): string { return `aidlc-row-${String(++rowSeq)}` }

function cssEscape(s: string): string {
  const g = globalThis as unknown as { CSS?: { escape(v: string): string } }
  return g.CSS ? g.CSS.escape(s) : s.replace(/["\\]/gu, '\\$&')
}

export interface HeightBlockProps extends Attrs {
  as?: string
  /** Null, false or undefined: the block is empty. */
  children?: ReactNode
}

/**
 * A `data-ah` block (its height changes are animated by its column). When it is emptied it keeps the
 * old content while it folds to 0, then clears (mockup `setIf` with `__emptyPending`).
 */
export function HeightBlock({ as, children, ...rest }: HeightBlockProps): ReactNode {
  const engine = useMotion()
  const ref = useRef<HTMLElement>(null)
  const held = useRef<ReactNode>(null)
  // the held content clears in the pane's next render (never a second commit of its own)
  const repaint = useFrameRender(engine.gate)
  const empty = children === null || children === undefined || children === false
  const holding = empty && held.current !== null && engine.live()
  if (!empty) held.current = children
  else if (!holding) held.current = null
  const shown = empty ? (holding ? held.current : null) : children
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (holding) {
      if (!el.offsetHeight) { held.current = null; repaint(); return }
      engine.setEmptyPending(el, () => { held.current = null; repaint() })
    } else engine.setEmptyPending(el, false)
  })
  return createElement(as ?? 'div', { ...rest, 'data-ah': rest['data-ah'] ?? '', ref }, shown)
}

/**
 * True for one render after `value` changed (not on the first render, not under reduced motion), so a
 * `fresh` class replays its entry animation exactly once per change (11.6 "enter animations are keyed to
 * first appearance"). Use it with a key that changes with the value so the animation restarts.
 */
export function useFresh(value: string, engine: MotionEngine): boolean {
  const last = useRef<string | null>(null)
  const fresh = last.current !== null && last.current !== value && engine.live()
  useLayoutEffect(() => { last.current = value })
  return fresh
}

/** An activity line that rises in when its text changes (mockup actSpan + freshen). */
export function Swap({ text, className }: { text: string; className?: string }): ReactNode {
  const engine = useMotion()
  const fresh = useFresh(text, engine)
  // keyed by the text: a change mounts a new span (the animation plays once); a re-render keeps it
  return createElement('span', { key: text, className: `aidlc-swap${fresh ? ' aidlc-fresh' : ''}${className ? ' ' + className : ''}`, 'data-k': text }, text)
}
