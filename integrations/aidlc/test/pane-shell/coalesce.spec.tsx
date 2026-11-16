/**
 * One React commit per animation frame in a mounted pane (MASTER-PLAN D.1 "update coalescing", A09-p2
 * fix list item 4): the pane runs with its update gate on (no React act environment) and a frame host
 * the test steps. Commits are counted with a React Profiler around the pane.
 *
 * - Source pushes in one frame: the first is drawn at once, the rest wait and are drawn together by one
 *   commit in the next frame, with the newest input.
 * - A person's click and a push in the same frame: the click's change is the frame's commit, the push is
 *   drawn in the next frame.
 * - Nothing is booked while idle afterwards (no frame callbacks without a change).
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { Profiler, useCallback, useLayoutEffect, type ReactElement } from 'react'
import type { PaneInput, PaneSource } from '../../src/contract/index.js'
import { derive } from '../../src/pane/model/index.js'
import { initialPaneUi } from '../../src/pane/components/shell/actions.js'
import { FrameClock, type FrameHost } from '../../src/pane/motion/clock.js'
import { FrameGate, type GateTraceEvent } from '../../src/pane/motion/gate.js'
import { useFrameState } from '../../src/pane/motion/react.js'
import { Pane, type PaneProps } from '../../src/pane/components/shell/Pane.js'
import { sourceAt, spyActions, stepWith } from './helpers.js'

after(() => { env.cleanup() })

class FakeFrames implements FrameHost {
  t = 0
  private id = 0
  private readonly q = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const i = ++this.id; this.q.set(i, cb); return i }
  caf(i: number): void { this.q.delete(i) }
  get booked(): number { return this.q.size }
  frame(ms = 16): void { this.t += ms; const cbs = [...this.q.values()]; this.q.clear(); for (const cb of cbs) cb(this.t) }
}

const macrotask = (): Promise<void> => new Promise(r => { setImmediate(r) })
async function settle(n = 6): Promise<void> { for (let i = 0; i < n; i++) await macrotask() }

/** Reduced motion, so the frames the test steps are the gate's alone (no layout glides). */
function inputAt(query: string): PaneInput {
  const s = sourceAt(query)
  const i = s.source.get()
  s.dispose()
  return { ...i, host: { ...i.host, reducedMotion: true } }
}

function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
  let cur = first
  const fns = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
    push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
  }
}

const approvalAt = stepWith('general', i => i.snapshot?.now?.kind === 'approval')

/** Timers the pane sees in place of the global ones (default: none ever fire). */
interface PaneTimers { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void }

/**
 * Mounts a pane with the gate on (act environment off for the test's duration) and always unmounts.
 * `timers` replaces the global setTimeout/clearTimeout for the mount (default: timers that never fire).
 */
async function withGatedPane(first: PaneInput, body: (p: { host: HTMLElement; frames: FakeFrames; commits: () => number; push: (i: PaneInput) => void; duringNextCommit: (fn: () => void) => void }) => Promise<void>, dev?: PaneProps['dev'], timers?: PaneTimers): Promise<void> {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
  const was = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = false
  // the pane's own timers (1 Hz clock, wake time, loading, in flight) never fire here, so every commit the
  // test counts comes from what the test does (React schedules its work through setImmediate)
  const realSet = g.setTimeout, realClear = g.clearTimeout
  g.setTimeout = (timers ? (fn: () => void, ms: number) => timers.set(fn, ms) : () => 0) as unknown as typeof setTimeout
  g.clearTimeout = (timers ? (h: unknown) => { timers.clear(h) } : () => undefined) as unknown as typeof clearTimeout
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const frames = new FakeFrames()
  const live = pushSource(first)
  let n = 0
  // runs once inside the next commit (Profiler onRender: after the render, before React's post-commit store check)
  let during: (() => void) | null = null
  const onRender = (): void => { n++; const f = during; during = null; f?.() }
  const root = createRoot(host)
  try {
    root.render(<Profiler id="pane" onRender={onRender}><Pane source={live.source} actions={spyActions().actions} frames={frames} initialUi={{ paneWidth: 420 }} dev={dev} /></Profiler>)
    await settle()
    // the mount's frame ends: the gate reopens
    frames.frame(); await settle()
    await body({ host, frames, commits: () => n, push: live.push, duringNextCommit: fn => { during = fn } })
  } finally {
    root.unmount()
    host.remove()
    g.setTimeout = realSet
    g.clearTimeout = realClear
    g.IS_REACT_ACT_ENVIRONMENT = was
  }
}

describe('pane: one commit per animation frame (D.1 update coalescing)', () => {
  it('pushes within one frame: the first is drawn at once, the rest by one commit in the next frame', async () => {
    assert.ok(approvalAt !== null)
    const a = inputAt('scn=paused'), b = inputAt('scn=question'), c = inputAt(`scn=general&at=${String(approvalAt)}`)
    await withGatedPane(a, async p => {
      const c0 = p.commits()
      p.push(b); await settle()
      assert.equal(p.commits() - c0, 1, 'the first push of the frame is drawn at once')
      assert.ok(p.host.querySelector('[data-act="answer"]'), 'b drawn')
      // more pushes, each in its own task, in the same frame
      p.push(c); await macrotask()
      p.push(b); await macrotask()
      p.push(c); await settle()
      assert.equal(p.commits() - c0, 1, 'no second commit in the frame')
      assert.ok(p.host.querySelector('[data-act="answer"]'), 'still b until the next frame')
      p.frames.frame(); await settle()
      assert.equal(p.commits() - c0, 2, 'one commit in the next frame')
      assert.equal(p.host.querySelector('[data-act="answer"]'), null)
      assert.ok(p.host.querySelector('[data-act="approve"]'), 'the newest input (c) drawn')
      // idle afterwards: the reopen frame, then nothing booked and no commit
      p.frames.frame(); await settle()
      assert.equal(p.frames.booked, 0, 'no frame callback while idle')
      p.frames.frame(); await settle()
      assert.equal(p.commits() - c0, 2)
    })
  })

  it("a click and a push in the same frame: the click is the frame's commit, the push is drawn in the next frame", async () => {
    assert.ok(approvalAt !== null)
    const a = inputAt(`scn=general&at=${String(approvalAt)}`), b = inputAt('scn=question')
    await withGatedPane(a, async p => {
      const c0 = p.commits()
      const layer = p.host.querySelector<HTMLElement>('[data-aidlc-id="r-layer"]')
      assert.ok(layer)
      assert.equal(layer.hidden, true)
      p.host.querySelector<HTMLElement>('[data-aidlc-id="r-fbar"] [data-open="log"]')!.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }))
      await settle()
      assert.equal(p.commits() - c0, 1, 'the click is drawn at once')
      assert.equal(p.host.querySelector<HTMLElement>('[data-aidlc-id="r-layer"]')!.hidden, false, 'the Activity layer is open')
      p.push(b); await settle()
      assert.equal(p.commits() - c0, 1, 'the push waits for the next frame')
      p.frames.frame(); await settle()
      assert.equal(p.commits() - c0, 2)
      assert.ok(p.host.querySelector('[data-act="answer"]'), 'the push drawn in the next frame')
    })
  })
  it("a push that lands while a gated render commits is drawn in the next frame, not by a second commit (gated snapshot)", async () => {
    assert.ok(approvalAt !== null)
    const a = inputAt('scn=paused'), b = inputAt('scn=question'), c = inputAt(`scn=general&at=${String(approvalAt)}`)
    await withGatedPane(a, async p => {
      const c0 = p.commits()
      // the source moves between the render that draws b and React's check of the store after that commit
      p.duringNextCommit(() => { p.push(c) })
      p.push(b); await settle()
      assert.equal(p.commits() - c0, 1, 'one commit in the frame: the pane reads the gated snapshot, not the live source')
      assert.ok(p.host.querySelector('[data-act="answer"]'), 'b drawn')
      assert.equal(p.host.querySelector('[data-act="approve"]'), null, 'c waits for the next frame')
      p.frames.frame(); await settle()
      assert.equal(p.commits() - c0, 2, 'one commit in the next frame')
      assert.ok(p.host.querySelector('[data-act="approve"]'), 'c drawn')
    })
  })

  it("the gate trace (burst probe): on in the harness only when the page asks for it", async () => {
    assert.ok(approvalAt !== null)
    const a = inputAt('scn=paused'), b = inputAt('scn=question'), c = inputAt(`scn=general&at=${String(approvalAt)}`)
    const dev: PaneProps['dev'] = { chat: { get: () => null, subscribe: () => () => undefined, send: () => null }, clock: () => Date.now(), ui: { view: null, open: null, sel: null }, approveRoute: true }
    const g = globalThis as { __aidlcGateTrace?: unknown }
    const sink: GateTraceEvent[] = []
    g.__aidlcGateTrace = sink
    try {
      await withGatedPane(a, async p => {
        const from = sink.length
        p.push(b); await settle()
        p.push(c); await settle()
        p.frames.frame(); await settle()
        const kinds = sink.slice(from).map(e => e.e)
        assert.deepEqual(kinds.slice(0, 2), ['open-flush', 'committed'], 'the push: a flush on the open gate, then its commit')
        assert.ok(kinds.includes('frame-flush'), 'the waiting push: flushed by the next frame callback')
        const ff = sink.slice(from).find(e => e.e === 'frame-flush')!
        assert.equal(ff.t, p.frames.t, 'a frame event carries its frame time')
      }, dev)
      const n = sink.length
      assert.ok(n > 0)
      await withGatedPane(a, async p => { p.push(b); await settle() })
      assert.equal(sink.length, n, 'without the harness (no dev): no trace')
    } finally { delete g.__aidlcGateTrace }
  })
})

/**
 * `setUi(patch, true)` / a frame setter's `now` (PaneCommands.setUi, round 12): a child's layout effect that
 * corrects the first paint of what it mounts (the full-screen map's first measure, a restored view) is drawn
 * by a sync re-render before the paint, even when the frame already had its commit (the gate is closed);
 * without `now` the same set waits for the next frame, so one frame would be painted without it.
 */
describe("frame state: `now` from a mount's layout effect corrects the first paint", () => {
  function Measure({ onMeasure }: { onMeasure: (w: number) => void }): null {
    useLayoutEffect(() => { onMeasure(42) }, [onMeasure])
    return null
  }

  async function mountChild(now: boolean, body: (p: { host: HTMLElement; frames: FakeFrames; gate: FrameGate; commits: () => number; show: () => void }) => Promise<void>): Promise<void> {
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }
    const was = g.IS_REACT_ACT_ENVIRONMENT
    g.IS_REACT_ACT_ENVIRONMENT = false
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const frames = new FakeFrames()
    const gate = new FrameGate(new FrameClock(frames), 'frame')
    let n = 0
    let show: () => void = () => undefined
    function Probe(): ReactElement {
      const [on, setOn] = useFrameState(gate, false)
      const [box, setBox] = useFrameState<number | null>(gate, null)
      show = () => { setOn(true) }
      // stable for the life of the probe (the setter is), as the map's measure is
      const onMeasure = useCallback((w: number) => { setBox(w, now) }, [setBox])
      return <div>{on ? <Measure onMeasure={onMeasure} /> : null}<span data-box="">{box === null ? 'none' : String(box)}</span></div>
    }
    const root = createRoot(host)
    try {
      root.render(<Profiler id="probe" onRender={() => { n++ }}><Probe /></Profiler>)
      await settle()
      frames.frame(); await settle()
      frames.frame(); await settle()
      assert.equal(gate.isOpen, true, 'idle: the gate is open before the toggle')
      await body({ host, frames, gate, commits: () => n, show: () => { show() } })
    } finally {
      root.unmount()
      host.remove()
      gate.dispose()
      g.IS_REACT_ACT_ENVIRONMENT = was
    }
  }

  it("now: the measured value is in the toggle's own frame, before any frame callback", async () => {
    await mountChild(true, async p => {
      const c0 = p.commits()
      p.show(); await settle()
      assert.equal(p.gate.isOpen, false, "the toggle was the frame's flush")
      assert.equal(p.host.querySelector('[data-box]')!.textContent, '42', 'drawn before the next frame')
      assert.equal(p.commits() - c0, 2, 'the toggle and its sync layout re-render (before the paint)')
      p.frames.frame(); await settle()
      assert.equal(p.commits() - c0, 2, 'nothing left for the next frame')
    })
  })

  it('without now: the same set waits for the next frame (one frame painted without it)', async () => {
    await mountChild(false, async p => {
      const c0 = p.commits()
      p.show(); await settle()
      assert.equal(p.host.querySelector('[data-box]')!.textContent, 'none', 'the first paint has no measure')
      assert.equal(p.commits() - c0, 1)
      p.frames.frame(); await settle()
      assert.equal(p.host.querySelector('[data-box]')!.textContent, '42', 'drawn in the next frame')
      assert.equal(p.commits() - c0, 2)
    })
  })
})

/**
 * The wake timer in a mounted harness pane on a frozen scripted clock (A09-p4, D.1 "clock: one 1 Hz timer,
 * only while something works"; "no 1 Hz timer may run in a finished run"): the model's due time is ahead
 * and the clock never moves, so the one fire draws nothing and arms nothing; a new source push (the only
 * way the harness clock moves again: step, resume, approve) arms it again.
 */
describe("pane: the wake timer on a frozen harness clock", () => {
  // a distinctive first wait (ms) so the wake timer is told apart from the pane's other timeouts
  const LEAD = 777
  const WALL = 5_000_500

  /** A step of the general run and a frozen pane clock at which the model's due time is LEAD ms ahead. */
  function frozenAhead(dev: PaneProps['dev']): { input: PaneInput; clock: number } | null {
    const ui = initialPaneUi(dev, { paneWidth: 420 })
    for (let at = 1; at <= 80; at++) {
      const s = sourceAt(`scn=general&at=${String(at)}`)
      const i = s.source.get()
      const c0 = s.source.clock()
      s.dispose()
      const input: PaneInput = { ...i, host: { ...i.host, reducedMotion: true } }
      const w = derive(input, ui, c0, null, { wall: WALL }).view.wakeAt
      if (w == null || w - LEAD < 0) continue
      const c = w - LEAD
      if (derive(input, ui, c, null, { wall: WALL }).view.wakeAt === w) return { input, clock: c }
    }
    return null
  }

  it("after its one fire no wake timer is pending; a new source push arms it again", async () => {
    const realNow = Date.now
    Date.now = () => WALL
    try {
      let frozen = 0
      const dev: PaneProps['dev'] = { chat: { get: () => null, subscribe: () => () => undefined, send: () => null }, clock: () => frozen, ui: { view: null, open: null, sel: null }, approveRoute: true }
      const found = frozenAhead(dev)
      assert.ok(found !== null, "a general step whose due time can sit ahead of a frozen clock")
      frozen = found.clock
      // every timeout the pane arms, by delay; none fires by itself
      let seq = 0
      const pending = new Map<number, { fn: () => void; ms: number }>()
      const armed: number[] = []
      const timers: PaneTimers = {
        set: (fn, ms) => { const id = ++seq; pending.set(id, { fn, ms }); armed.push(ms); return id },
        clear: h => { pending.delete(h as number) },
      }
      const wakes = (): [number, { fn: () => void; ms: number }][] => [...pending].filter(([, e]) => e.ms === LEAD)
      await withGatedPane(found.input, async p => {
        assert.equal(armed.filter(ms => ms === LEAD).length, 1, "the mount arms the wake timer once, at the time left")
        const w = wakes()
        assert.equal(w.length, 1)
        const [id, e] = w[0]!
        pending.delete(id)
        const armedBefore = armed.length, c0 = p.commits(), booked = p.frames.booked
        e.fn()
        assert.equal(armed.length, armedBefore, "the fire on a clock that has not moved arms nothing")
        await settle()
        assert.equal(p.frames.booked, booked, "books no frame")
        assert.equal(p.commits() - c0, 0, "and draws nothing")
        assert.equal(wakes().length, 0, "no wake timer pending after the fire")
        // the harness clock can only move with a push: the push re-arms it (the clock is still frozen here)
        p.push({ ...found.input })
        await settle()
        assert.ok(p.commits() - c0 >= 1, "the push is drawn")
        assert.equal(wakes().length, 1, "a new source push arms the wake timer again")
        assert.ok(armed.filter(ms => ms === LEAD).length >= 2, "armed again after the push")
      }, dev, timers)
    } finally { Date.now = realNow }
  })
})
