/**
 * The fast-forward batch and the map's seats (A09-p7; it replaces the second fold of defects pass-8-r4
 * P8-r4-1). The mockup never seats during its fast-forward (it draws nothing there) and clears the seat
 * table at a start, so its boot render gives every agent a seat once, in start order. The pane folds the
 * skipped steps for the activity list only and starts the seat table empty after the fold, so the first
 * drawing with a measured map seats in start order, whenever the map's box arrives.
 *
 * The same scripted scenario is mounted in full screen:
 * - with `dev.replay`, the map box there at mount (the first measure of the map's layout effect);
 * - with `dev.replay`, the map box 0 at mount, the pane commits and a frame passes, then the box appears
 *   and only the ResizeObserver reports it (the gated path, drawn in the next frame);
 * - without `dev.replay` (no skipped step is folded: a plain first draw, seats by start order).
 * Every agent node stands at the same place in all three.
 *
 * jsdom has no layout and no ResizeObserver: the map element reports the 1920 map box while the test says
 * so, and a fake observer is fired by hand with (entries, observer) like a real one. React runs without its act environment and with a frame host
 * the test steps, so the update gate works as in the browser. Reduced motion (`rm=1`): nodes are placed
 * at once, so a node's inline transform is its seat.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { createDevActions, DEMO_LINGER } from '../../src/pane/dev/index.js'
import type { FrameHost } from '../../src/pane/motion/clock.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { sourceAt } from './helpers.js'

after(() => { env.cleanup() })

const QUERY = 'scn=general&at=31&speed=0.5&mode=full&rm=1'
const PANE_W = 1920
const BOX = { w: 1264, h: 980 }

class FakeFrames implements FrameHost {
  t = 0
  private id = 0
  private readonly q = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const i = ++this.id; this.q.set(i, cb); return i }
  caf(i: number): void { this.q.delete(i) }
  frame(ms = 16): void { this.t += ms; const cbs = [...this.q.values()]; this.q.clear(); for (const cb of cbs) cb(this.t) }
}

const macrotask = (): Promise<void> => new Promise(r => { setImmediate(r) })
async function settle(n = 6): Promise<void> { for (let i = 0; i < n; i++) await macrotask() }

/** Whether the map element has its box (jsdom has no layout); every other element keeps 0. */
let boxOn = false
/** Every ResizeObserver made while the fake is installed: its callback, itself and the elements it observes. */
interface FakeObserver { cb: ResizeObserverCallback; ro: object; targets: Element[] }
let observers: FakeObserver[] = []

/**
 * Fires every observer as a real ResizeObserver does: with one entry per observed element and the
 * observer itself (a callback may read `entries.length`, as the full-screen column width watcher does).
 */
function fireObservers(): void {
  for (const o of observers.slice()) {
    if (!observers.includes(o)) continue // disconnected by an earlier callback of this round
    const entries = o.targets.map(t => ({ target: t, contentRect: { width: t.clientWidth, height: t.clientHeight } }))
    o.cb(entries as unknown as ResizeObserverEntry[], o.ro as ResizeObserver)
  }
}

type G = Record<string, unknown>

/** Installs the map box, the fake observer, React act off and timers that never fire; returns the restore. */
function install(): () => void {
  const g = globalThis as G
  const proto = env.window.HTMLElement.prototype
  for (const [name, v] of [['clientWidth', BOX.w], ['clientHeight', BOX.h]] as const) {
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement): number { return boxOn && this.getAttribute('data-aidlc-id') === 'r-map' ? v : 0 },
    })
  }
  const saved = { act: g.IS_REACT_ACT_ENVIRONMENT, set: g.setTimeout, clear: g.clearTimeout, ro: Object.getOwnPropertyDescriptor(g, 'ResizeObserver') }
  observers = []
  g.IS_REACT_ACT_ENVIRONMENT = false
  g.setTimeout = () => 0
  g.clearTimeout = () => undefined
  g.ResizeObserver = class {
    private readonly rec: FakeObserver
    constructor(cb: ResizeObserverCallback) { this.rec = { cb, ro: this, targets: [] }; observers.push(this.rec) }
    observe(el: Element): void { if (!this.rec.targets.includes(el)) this.rec.targets.push(el) }
    unobserve(el: Element): void { this.rec.targets = this.rec.targets.filter(t => t !== el) }
    disconnect(): void { this.rec.targets = []; observers = observers.filter(o => o !== this.rec) }
  }
  return () => {
    Reflect.deleteProperty(proto, 'clientWidth'); Reflect.deleteProperty(proto, 'clientHeight')
    g.IS_REACT_ACT_ENVIRONMENT = saved.act; g.setTimeout = saved.set; g.clearTimeout = saved.clear
    if (saved.ro) Object.defineProperty(g, 'ResizeObserver', saved.ro); else delete g.ResizeObserver
    observers = []
  }
}

/** Every agent node of the map with its seat (the inline transform the map placed it with), by key. */
function seats(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[data-aidlc-id="r-nodes"] > [data-key^="a:"]'))
    .map(e => `${e.dataset.key ?? ''} ${e.getAttribute('aria-label')?.split(',')[0] ?? ''} @ ${e.style.transform}`)
    .sort()
}

/**
 * Mounts the scenario in full screen and returns the seats of its agent nodes. `late`: the map has no box
 * until the pane has committed and a frame has passed; then the ResizeObserver reports it.
 */
async function seatsOf(late: boolean, replay: boolean): Promise<string[]> {
  const restore = install()
  const s = sourceAt(QUERY, PANE_W)
  try {
    s.timers.advance(1300)
    assert.ok(s.source.replay().frames.length > 0, 'the at= boot fast-forwarded steps')
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const frames = new FakeFrames()
    const source = s.source
    const dev = {
      chat: { get: () => source.getChat(), subscribe: (fn: () => void) => source.subscribeChat(fn), send: (t: string) => source.sendChat(t) },
      clock: () => source.clock(), ui: { view: null, open: null, sel: null }, approveRoute: true, linger: DEMO_LINGER,
      ...(replay ? { replay: () => source.replay() } : {}),
    }
    const root = createRoot(host)
    try {
      boxOn = !late
      root.render(<Pane source={source} actions={createDevActions(source)} frames={frames} initialUi={{ paneWidth: PANE_W }} dev={dev} />)
      await settle()
      frames.frame(); await settle()
      assert.ok(host.querySelector('[data-aidlc-id="r-map"]'), 'full screen draws the map element')
      if (late) {
        assert.equal(seats(host).length, 0, 'no agent node before the map is measured')
        boxOn = true
        fireObservers()
        await settle()
        frames.frame(); await settle()
        frames.frame(); await settle()
      }
      return seats(host)
    } finally {
      root.unmount()
      host.remove()
    }
  } finally {
    boxOn = false
    s.dispose()
    restore()
  }
}

describe('the fast-forward batch and the map seats (A09-p7, P8-r4-1)', () => {
  it('a folded batch leaves no seat history: with the map box at mount the agents sit in start order, as a plain first draw', async () => {
    const plain = await seatsOf(false, false)
    assert.ok(plain.length >= 2, `the step draws agent nodes: ${String(plain.length)}`)
    const atMount = await seatsOf(false, true)
    assert.deepEqual(atMount, plain)
  })

  it('a map measured by the ResizeObserver after the first commit seats agents in the same start order', async () => {
    const plain = await seatsOf(false, false)
    const measuredLate = await seatsOf(true, true)
    assert.deepEqual(measuredLate, plain)
  })
})
