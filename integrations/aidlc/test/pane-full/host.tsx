/**
 * Shared helpers of the full-screen suites (not a suite itself). `FullHost` is the part of the Pane these
 * suites need, without the region wiring (which A08a owns): it reads a pushable source, keeps the
 * interface state and the model's memory between derives exactly as the Pane does, arms one motion engine
 * after the first commit (its frame clock never fires, so motion never lands on its own), provides the
 * pane commands (open with the shell's `openTarget`) and draws `FullLayout` with the interface state.
 * Import `../pane-shell/dom-env.js` before this file (jsdom before React).
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { act, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PaneActions, PaneInput, PaneSource } from '../../src/contract/index.js'
import { createDevActions, DevSource, parseParams } from '../../src/pane/dev/index.js'
import { DEFAULT_UI, derive, type ModelMemo, type PaneUi, type PaneView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionContext } from '../../src/pane/motion/react.js'
import { openTarget } from '../../src/pane/components/shell/actions.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { FullLayout } from '../../src/pane/components/full/FullLayout.js'
import { FakeTimers } from '../pane-shell/helpers.js'

export { env }

/** One step of a scripted scenario: its input and the scripted clock at that step. */
export interface Frame { input: PaneInput; now: number }

/** The input of a scenario at a step (mockup URL parameters), with its scripted clock. */
export function frameAt(query: string, viewport = 1600): Frame {
  const timers = new FakeTimers()
  const source = new DevSource({ params: parseParams(query, viewport), timers })
  const f = { input: source.get(), now: source.clock() }
  source.dispose()
  return f
}

/** A live scripted source (for its lazy fetches) at a step; dispose it after the test. */
export function liveAt(query: string, viewport = 1600): { source: DevSource; actions: PaneActions; frame: Frame } {
  const timers = new FakeTimers()
  const source = new DevSource({ params: parseParams(query, viewport), timers })
  return { source, actions: createDevActions(source), frame: { input: source.get(), now: source.clock() } }
}

/** A source the test pushes new inputs into. */
export function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
  let cur = first
  const fns = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
    push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
  }
}

const NO_FRAMES = { now: () => 0, raf: () => 1, caf: () => undefined }

export interface Recorded { opened: string[]; acts: string[]; toasts: string[] }

interface HostProps {
  source: PaneSource
  actions: PaneActions
  initialUi: Partial<PaneUi>
  clock: () => number
  rec: Recorded
  onView: (v: PaneView, ui: PaneUi) => void
}

function FullHost({ source, actions, initialUi, clock, rec, onView }: HostProps) {
  const input = useSyncExternalStore(fn => source.subscribe(fn), () => source.get())
  const [ui, setUiState] = useState<PaneUi>(() => ({ ...DEFAULT_UI, ...initialUi }))
  const memoRef = useRef<ModelMemo | null>(null)
  const uiRef = useRef(ui); uiRef.current = ui
  const inputRef = useRef(input); inputRef.current = input
  const reduced = useRef(input.host.reducedMotion); reduced.current = input.host.reducedMotion
  const engine = useMemo(() => new MotionEngine({ frames: NO_FRAMES, reduced: () => reduced.current }), [])
  const { view, memo } = derive(input, ui, clock(), memoRef.current)
  const viewRef = useRef(view); viewRef.current = view
  useLayoutEffect(() => { memoRef.current = memo; engine.arm(); onView(view, ui) })
  const setUi = useCallback((patch: Partial<PaneUi> | ((u: PaneUi) => Partial<PaneUi>)) => {
    setUiState(u => {
      const p = typeof patch === 'function' ? patch(u) : patch
      for (const k of Object.keys(p) as (keyof PaneUi)[]) if (!Object.is(u[k], p[k])) return { ...u, ...p }
      return u
    })
  }, [])
  const commands = useMemo<PaneCommands>(() => ({
    actions, setUi,
    open: (t: string) => { rec.opened.push(t); const r = openTarget(t, uiRef.current, viewRef.current.lanesLayout); if (r) setUi(r.patch) },
    act: (id: string) => { rec.acts.push(id) },
    toast: (m: string) => { rec.toasts.push(m) },
    input: () => inputRef.current, ui: () => uiRef.current, now: clock,
  }), [actions, setUi, clock, rec])
  const full = view.screen === 'pane' && view.mode === 'full' && !view.lanesLayout
  return (
    <MotionContext.Provider value={engine}>
      <PaneCommandsContext.Provider value={commands}>
        <div className="aidlc-root" data-layout={view.layout}>{full && <FullLayout view={view} ui={ui} />}</div>
      </PaneCommandsContext.Provider>
    </MotionContext.Provider>
  )
}

export interface Mounted {
  host: HTMLElement
  rec: Recorded
  view(): PaneView
  ui(): PaneUi
  push(f: Frame): Promise<void>
  q<T extends Element = HTMLElement>(sel: string): T
  qa<T extends Element = HTMLElement>(sel: string): T[]
  click(sel: string | Element): Promise<void>
  key(target: Element, key: string): Promise<void>
  settle(): Promise<void>
  unmount(): Promise<void>
}

/** Mounts the full-screen layout for a frame. `actions` default to the scripted source's (its lazy fetches). */
export async function mountFull(first: Frame, initialUi: Partial<PaneUi>, actions?: PaneActions): Promise<Mounted> {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const src = pushSource(first.input)
  let now = first.now
  let last: { view: PaneView; ui: PaneUi } | null = null
  const rec: Recorded = { opened: [], acts: [], toasts: [] }
  const live = actions ? null : liveAt('scn=general&at=1&mode=full')
  const root = createRoot(host)
  await act(async () => {
    root.render(<FullHost source={src.source} actions={actions ?? live!.actions} initialUi={initialUi} clock={() => now} rec={rec} onView={(v, u) => { last = { view: v, ui: u } }} />)
  })
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const qa = <T extends Element = HTMLElement>(sel: string): T[] => Array.from(host.querySelectorAll<T>(sel))
  return {
    host, rec,
    view: () => last!.view,
    ui: () => last!.ui,
    push: async f => { now = f.now; await act(async () => { src.push(f.input) }) },
    q, qa,
    click: async t => { const el = typeof t === 'string' ? q(t) : t; await act(async () => { el.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) },
    key: async (t, k) => { await act(async () => { t.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) },
    settle: async () => { await act(async () => { await new Promise(r => { setTimeout(r, 0) }) }) },
    unmount: async () => { await act(async () => { root.unmount() }); host.remove(); live?.source.dispose() },
  }
}

/** Mounts, runs the body and always unmounts. */
export async function withFull(first: Frame, initialUi: Partial<PaneUi>, body: (m: Mounted) => Promise<void>, actions?: PaneActions): Promise<void> {
  const m = await mountFull(first, initialUi, actions)
  try { await body(m) } finally { await m.unmount() }
}

/** The map box of each full-screen size of the review matrix (the map column of 3.2 at that pane size). */
export const BOXES: readonly { name: string; paneWidth: number; box: { w: number; h: number } }[] = [
  { name: '1920x1080', paneWidth: 1920, box: { w: 1264, h: 980 } },
  { name: '1440x900', paneWidth: 1440, box: { w: 784, h: 800 } },
  { name: '1100x800', paneWidth: 1100, box: { w: 780, h: 700 } },
  { name: '768x900', paneWidth: 768, box: { w: 768, h: 504 } },
]

/**
 * jsdom has no layout: an element's box is read from where the map placed it (its `translate`) and its
 * height style, which is what roving focus needs. Returns the restore function.
 */
export function stubRects(): () => void {
  const proto = env.window.HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect }
  const saved = proto.getBoundingClientRect
  proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/u.exec(this.style.transform)
    const x = m ? Number(m[1]) : 0, y = m ? Number(m[2]) : 0
    const h = parseFloat(this.style.height) || 32
    return { left: x, top: y, right: x + 40, bottom: y + h, width: 40, height: h, x, y, toJSON: () => ({}) } as DOMRect
  }
  return () => { proto.getBoundingClientRect = saved }
}
