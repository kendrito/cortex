/**
 * The full-screen components and the pane's update gate (MASTER-PLAN D.1 "1 render per frame"; requests
 * A04 item 20 and A08a item 21). React runs here without its act environment and with a frame host the
 * test steps, so the gate works as in the browser; commits are counted with a React Profiler.
 *
 * - The map: an update that brings an entering agent node, a new edge, a leaving node and a newly failed
 *   agent is one commit (no state set inside a layout effect). The timers that end the edge draw and the
 *   leave make no commit until the next frame callback, and then one commit draws them both. The arrival
 *   label is shown by the glide's own DOM timer (enterNode removes the class on the element, as the
 *   mockup's place() does: a DOM write, not a commit). React diffs className against what it rendered
 *   last, not against the DOM, so the class staying off after that frame proves nothing; the proof that
 *   the arriving state was cleared in the frame commit is a later change of that node's class (running to
 *   done): React rewrites className from the arriving state, and without the gated clear it would write
 *   the class back and hide the label again.
 * - The pane entering full screen from a frame callback (the gate closed): the map's first measure and the
 *   remembered view are drawn on the toggle's own commits, before another frame.
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { Profiler, type ReactElement } from 'react'
import type { PaneInput, PaneSource } from '../../src/contract/index.js'
import { derive, type MapEdgeView, type MapNodeView, type MapView } from '../../src/pane/model/index.js'
import type { FrameHost } from '../../src/pane/motion/clock.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionContext, useFrameState, type FrameSetter } from '../../src/pane/motion/react.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { AgentMap } from '../../src/pane/components/full/Map.js'
import { EDGE_DRAW_MS } from '../../src/pane/components/full/Edges.js'
import { viewKey } from '../../src/pane/components/full/focus.js'
import { FakeTimers, sourceAt, spyActions } from '../pane-shell/helpers.js'
import { BOXES, frameAt } from './host.js'

after(() => { env.cleanup() })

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

type G = { IS_REACT_ACT_ENVIRONMENT?: unknown; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }

/** Runs `body` with React act off and the global timers replaced by `timers` (never firing by default). */
async function gated(body: () => Promise<void>, timers?: FakeTimers): Promise<void> {
  const g = globalThis as unknown as G
  const was = g.IS_REACT_ACT_ENVIRONMENT
  const realSet = g.setTimeout, realClear = g.clearTimeout
  g.IS_REACT_ACT_ENVIRONMENT = false
  g.setTimeout = (timers ? (fn: () => void, ms: number) => timers.setTimeout(fn, ms) : () => 0) as unknown as typeof setTimeout
  g.clearTimeout = (timers ? (h: unknown) => { timers.clearTimeout(h) } : () => undefined) as unknown as typeof clearTimeout
  try { await body() } finally {
    g.setTimeout = realSet
    g.clearTimeout = realClear
    g.IS_REACT_ACT_ENVIRONMENT = was
  }
}

type AgentView = Extract<MapNodeView, { kind: 'agent' }>

/** A full-screen general step whose map has at least two agents, derived at the 1440 map box. */
function mapWithAgents(): { map: MapView; agents: AgentView[] } {
  const box = BOXES[1]!.box
  for (let at = 12; at <= 42; at++) {
    const f = frameAt(`scn=general&at=${String(at)}&mode=full`)
    const map = derive(f.input, { paneWidth: 1440, mapBox: box }, f.now).view.map
    if (!map) continue
    const agents = map.nodes.filter((n): n is AgentView => n.kind === 'agent' && n.status !== 'failed')
    if (agents.length >= 2) return { map: { ...map, pulses: [] }, agents }
  }
  throw new Error('no general step with two agents on the map')
}

function commandsFor(input: PaneInput): PaneCommands {
  return {
    actions: spyActions().actions,
    setUi: () => undefined,
    open: () => undefined,
    act: () => undefined,
    toast: () => undefined,
    input: () => input,
    ui: () => { throw new Error('not read here') },
    now: () => 0,
  }
}

describe('the map through the update gate (D.1, one commit per frame)', () => {
  it('an entering node, a new edge, a leaving node and a failure: one commit; the edge and leave timers wait for the next frame, the arrival label is a DOM write', async () => {
    const { map: first, agents } = mapWithAgents()
    const [a0, a1] = agents as [AgentView, AgentView]
    const born: AgentView = { ...a0, key: `${a0.key}-new`, agentId: `${a0.agentId}-new`, x: a0.x + 40, status: 'running', enterFrom: 'orch' }
    const edge: MapEdgeView = { key: 'test-edge', d: 'M 0 0 L 10 10', cls: 'live' }
    const nodes = first.nodes.filter(n => n.key !== a1.key).map(n => (n.key === a0.key ? { ...a0, status: 'failed' as const } : n))
    const second: MapView = { ...first, nodes: [...nodes, born], edges: [...first.edges, edge] }

    const timers = new FakeTimers()
    await gated(async () => {
      const { createRoot } = await import('react-dom/client')
      const doc = env.window.document
      const host = doc.createElement('div'); doc.body.appendChild(host)
      const frames = new FakeFrames()
      const engine = new MotionEngine({ frames, reduced: () => false, gate: 'frame' })
      const commands = commandsFor(frameAt('scn=general&at=12&mode=full').input)
      let commits = 0
      let setMap: FrameSetter<MapView> = () => undefined
      function Probe(): ReactElement {
        const [map, set] = useFrameState<MapView>(engine.gate, first)
        setMap = set
        return <div className="aidlc-root"><AgentMap map={map} hidden={false} /></div>
      }
      const root = createRoot(host)
      const q = (sel: string): HTMLElement | null => host.querySelector<HTMLElement>(sel)
      const node = (key: string): HTMLElement | null => q(`[data-aidlc-id="r-nodes"] > [data-key="${key}"]`)
      try {
        root.render(
          <Profiler id="map" onRender={() => { commits++ }}>
            <MotionContext.Provider value={engine}>
              <PaneCommandsContext.Provider value={commands}><Probe /></PaneCommandsContext.Provider>
            </MotionContext.Provider>
          </Profiler>,
        )
        await settle()
        frames.frame(); await settle()
        engine.arm()
        frames.frame(); await settle()
        assert.equal(engine.gate.isOpen, true, 'idle: the gate is open before the update')
        assert.ok(node(a1.key), 'the node that will leave is drawn')

        const c0 = commits
        setMap(second); await settle()
        assert.equal(commits - c0, 1, 'the update is one commit')
        assert.equal(engine.gate.isOpen, false, 'the update was the frame commit')
        assert.ok(node(born.key)?.classList.contains('aidlc-arr'), 'the entering node hides its label while it travels')
        assert.equal(host.querySelectorAll('[data-aidlc-id="r-elines"] .aidlc-new').length, 1, 'the new edge draws itself')
        assert.ok(node(a1.key)?.classList.contains('aidlc-leave'), 'the leaving node fades where it is')
        assert.ok(node(a0.key)?.querySelector('.aidlc-anode.aidlc-ripple'), 'the newly failed agent ripples')

        timers.advance(Math.max(450, EDGE_DRAW_MS, 360) + 50)
        await settle()
        assert.equal(commits - c0, 1, 'the timers make no commit before the next frame callback')
        assert.equal(node(born.key)?.classList.contains('aidlc-arr'), false, "enterNode's own timer showed the label on the element (a DOM write, not a commit)")
        assert.equal(host.querySelectorAll('[data-aidlc-id="r-elines"] .aidlc-new').length, 1, 'edge draw end not drawn yet')
        assert.ok(node(a1.key), 'the leaving node is still drawn')

        frames.frame(); await settle()
        assert.equal(commits - c0, 2, 'the next frame draws the edge end, the leave and the arriving state in one commit (the class change below proves the arriving state)')
        assert.equal(node(born.key)?.classList.contains('aidlc-arr'), false, 'the label stays shown after the frame commit (not a proof by itself: the class change below is)')
        assert.equal(host.querySelectorAll('[data-aidlc-id="r-elines"] .aidlc-new').length, 0, 'the edge has drawn')
        assert.equal(node(a1.key), null, 'the leaving node is gone')
        assert.ok(node(a0.key)?.querySelector('.aidlc-anode.aidlc-ripple'), 'the failed agent keeps its ripple while it stays failed')

        // The proof that the frame commit cleared the arriving state: change only the born node class.
        const third: MapView = { ...second, nodes: second.nodes.map(n => (n.key === born.key ? { ...born, status: 'done' as const } : n)) }
        setMap(third); await settle()
        frames.frame(); await settle()
        assert.ok(node(born.key)?.classList.contains('aidlc-s-done'), 'React rewrote the node className (running to done)')
        assert.equal(node(born.key)?.classList.contains('aidlc-arr'), false, 'the arriving state was cleared in the frame commit: the class change does not hide the label again')
      } finally {
        root.unmount()
        host.remove()
        engine.dispose()
      }
    }, timers)
  })
})

/* ------------------------------------------------------------ the pane entering full screen (A08a item 21) */

function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
  let cur = first
  const fns = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
    push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
  }
}

/** A docked step of the general run (reduced motion, so the frames the test steps are the gate's alone). */
function docked(at: number): PaneInput {
  const s = sourceAt(`scn=general&at=${String(at)}`)
  const i = s.source.get()
  s.dispose()
  return { ...i, host: { ...i.host, reducedMotion: true, fullscreen: false } }
}

/** jsdom has no layout: the map element reports the 1440 map box, every other element keeps its own (0). */
function stubMapBox(): () => void {
  const proto = env.window.HTMLElement.prototype
  const base = env.window.Element.prototype
  const box = BOXES[1]!.box
  for (const [name, v] of [['clientWidth', box.w], ['clientHeight', box.h]] as const) {
    const d = Object.getOwnPropertyDescriptor(base, name)
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement): number { return this.getAttribute('data-aidlc-id') === 'r-map' ? v : d?.get ? (d.get.call(this) as number) : 0 },
    })
  }
  return () => { Reflect.deleteProperty(proto, 'clientWidth'); Reflect.deleteProperty(proto, 'clientHeight') }
}

/** A session storage the full-screen view switch can read (jsdom on about:blank has none). */
function stubStorage(entries: Record<string, string>): () => void {
  const g = globalThis as Record<string, unknown>
  const saved = Object.getOwnPropertyDescriptor(g, 'sessionStorage')
  const m = new Map(Object.entries(entries))
  const store = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => { m.clear() },
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size },
  }
  Object.defineProperty(g, 'sessionStorage', { value: store, configurable: true, writable: true })
  return () => { if (saved) Object.defineProperty(g, 'sessionStorage', saved); else delete g.sessionStorage }
}

/**
 * Mounts a docked pane (gate on), makes one commit so the gate is closed, pushes the same run in full
 * screen (it waits for the frame) and steps one frame: the toggle flushes in that frame callback.
 * `check` runs on what the toggle drew, before any other frame.
 */
async function enterFullFromFrame(check: (host: HTMLElement) => void): Promise<void> {
  const restoreBox = stubMapBox()
  try {
    await gated(async () => {
      const { createRoot } = await import('react-dom/client')
      const doc = env.window.document
      const host = doc.createElement('div'); doc.body.appendChild(host)
      const frames = new FakeFrames()
      const a = docked(23), b = docked(24)
      const full: PaneInput = { ...b, host: { ...b.host, fullscreen: true } }
      const live = pushSource(a)
      let commits = 0
      const root = createRoot(host)
      try {
        root.render(<Profiler id="pane" onRender={() => { commits++ }}><Pane source={live.source} actions={spyActions().actions} frames={frames} initialUi={{ paneWidth: 1440 }} /></Profiler>)
        await settle()
        frames.frame(); await settle()
        const c0 = commits
        live.push(b); await settle()
        assert.ok(commits - c0 >= 1, 'a push is the frame commit (the gate is closed now)')
        live.push(full); await settle()
        assert.equal(host.querySelector('[data-aidlc-id="r-map"]'), null, 'full screen waits for the frame callback')
        frames.frame(); await settle()
        assert.ok(host.querySelector('[data-aidlc-id="r-map"]'), 'the frame callback drew full screen')
        check(host)
      } finally {
        root.unmount()
        host.remove()
      }
    })
  } finally { restoreBox() }
}

describe('first-paint corrections on entering full screen (setUi now)', () => {
  it('the map has its nodes on the toggle commits, before another frame', async () => {
    await enterFullFromFrame(host => {
      const nodes = host.querySelectorAll('[data-aidlc-id="r-nodes"] > .aidlc-mn')
      assert.ok(nodes.length > 0, 'the map is drawn on the first full-screen paint')
    })
  })

  it('a remembered timeline view is the first full-screen paint', async () => {
    const restore = stubStorage({ [viewKey(docked(24).session.id)]: 'timeline' })
    try {
      await enterFullFromFrame(host => {
        const tl = host.querySelector<HTMLElement>('[data-aidlc-id="r-tl"]')
        const map = host.querySelector<HTMLElement>('[data-aidlc-id="r-map"]')
        assert.ok(tl && map)
        assert.equal(tl.hidden, false, 'the timeline is shown')
        assert.equal(map.hidden, true, 'the map is hidden')
        assert.equal(host.querySelector('[data-act="view-tl"]')?.getAttribute('aria-pressed'), 'true')
      })
    } finally { restore() }
  })
})
