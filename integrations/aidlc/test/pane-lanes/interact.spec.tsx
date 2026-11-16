/**
 * The lanes inside a real pane in a DOM (jsdom + react-dom/client + act), wired the way requests/A08b.md
 * item 1 asks the shell to wire them (this suite sets the regions itself): the accordion (one lane open in
 * the whole pane, the closed detail keeps its content and is inert), Up and Down between lane headers,
 * agent rows and "+n more agents" open their layers and Back returns focus to the row, requirement pills
 * open the requirement, the file opens in the host, "Show all n" toggles, "2 more findings" loads the rest
 * of a gate's findings (and a failure says so, and a late answer for an older top is dropped), an
 * activity-only update changes only that agent's row in the DOM and re-renders only that row and its own
 * lane path (render counts from a test-only DevTools hook), a lane that finishes leaves the flight and
 * joins "Complete", and focus on a lane or row that leaves moves to its stand-in instead of the body.
 */

// first: the render-counting hook must be in place before react-dom loads
import { closest, hookInjected, recordRenders, type Fiber } from './render-hook.js'
import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { act } from 'react'
import type { PaneInput, PaneSource, TaskDetail as TaskDetailPayload } from '../../src/contract/index.js'
import { DevSource, parseParams } from '../../src/pane/dev/index.js'
import { DEFAULT_UI, derive, type AgentRowView, type GateRowView, type PaneUi, type PaneView, type TaskLaneView } from '../../src/pane/model/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { REGIONS } from '../../src/pane/components/shell/regions.js'
import { PaneCommandsContext } from '../../src/pane/components/shell/context.js'
import { GateList, LaneTree, Lists } from '../../src/pane/components/lanes/index.js'
import { rescueFocus, standIns } from '../../src/pane/components/lanes/focus.js'
import { holdWidth, OPEN_HOLD_MS, watchReflow } from '../../src/pane/components/lanes/reflow.js'
import { MotionEngine } from '../../src/pane/motion/index.js'
import { findChainedStep, findStep, recordingActions, StillTimers, stubCommands, viewAt } from './helpers.js'

// the wiring requests/A08b.md item 1 asks for, made here for the test
REGIONS.Lanes = LaneTree
REGIONS.Lists = Lists

after(() => { env.cleanup() })

interface Scripted { input: PaneInput; clock: number }
function scripted(query: string): Scripted {
  const source = new DevSource({ params: parseParams(query, 1600), timers: new StillTimers() })
  const out = { input: source.get(), clock: source.clock() }
  source.dispose()
  return out
}

/** A source the test pushes new inputs into. */
function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
  let cur = first
  const fns = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
    push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
  }
}

async function mount(first: PaneInput, opts: { clock: () => number; ui?: Partial<PaneUi>; task?: TaskDetailPayload }) {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const src = pushSource(first)
  const rec = recordingActions(opts.task)
  const root = createRoot(host)
  const dev = { chat: { get: () => null, subscribe: () => () => undefined, send: () => null }, clock: opts.clock, ui: { view: null, open: opts.ui?.open ?? null, sel: null }, approveRoute: true }
  await act(async () => { root.render(<Pane source={src.source} actions={rec.actions} dev={dev} initialUi={{ paneWidth: 420, ...opts.ui }} />) })
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const click = async (el: Element): Promise<void> => { await act(async () => { el.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) }
  const key = async (el: Element, k: string): Promise<void> => { await act(async () => { el.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
  const push = async (next: PaneInput): Promise<void> => { await act(async () => { src.push(next) }) }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() }
  return { host, q, click, key, push, unmount, calls: rec.calls }
}
type Mounted = Awaited<ReturnType<typeof mount>>

/** A copy of `input` in which only the activity text of one agent differs. */
function withActivity(input: PaneInput, agentId: string, text: string): PaneInput {
  const next = structuredClone(input)
  const find = (n: PaneInput['tree']): NonNullable<PaneInput['tree']> | null => { if (!n) return null; if (n.id === agentId) return n; for (const c of n.children) { const f = find(c); if (f) return f } return null }
  const node = find(next.tree)
  assert.ok(node && node.activity, 'the agent is in the tree with an activity')
  node.activity = { ...node.activity, text }
  return next
}

async function withPane(first: Scripted, body: (p: Mounted) => Promise<void>, ui?: Partial<PaneUi>, clock?: () => number): Promise<void> {
  const p = await mount(first.input, { clock: clock ?? (() => first.clock), ui })
  try { await body(p) } finally { await p.unmount() }
}

const tasksIn = (v: PaneView): TaskLaneView[] => v.lanes.filter((l): l is TaskLaneView => l.kind === 'task')
const twoLanes = findStep('general', v => tasksIn(v).length >= 2 && v.upNext.rows.length > 0)

describe('accordion and keyboard', () => {
  it('opens one lane at a time; closing keeps the detail for the fold and makes it inert', async () => {
    assert.ok(twoLanes, 'a step with two lanes in flight and an Up next list')
    const s = scripted(`scn=general&at=${String(twoLanes)}`)
    await withPane(s, async p => {
      const heads = Array.from(p.host.querySelectorAll<HTMLButtonElement>('[data-aidlc-id="lanebox"] button.aidlc-lane-h'))
      assert.ok(heads.length >= 2)
      const [a, b] = [heads[0]!, heads[1]!]
      const ldOf = (h: HTMLElement): HTMLElement => p.q(`[id="${h.getAttribute('aria-controls')!}"]`)
      await p.click(a)
      assert.equal(a.getAttribute('aria-expanded'), 'true')
      assert.ok(ldOf(a).classList.contains('aidlc-open'))
      assert.ok(ldOf(a).querySelector('ul.aidlc-gl'), 'the detail is drawn')
      assert.equal(ldOf(a).hasAttribute('inert'), false)
      await p.click(b)
      assert.equal(a.getAttribute('aria-expanded'), 'false')
      assert.equal(b.getAttribute('aria-expanded'), 'true')
      assert.ok(!ldOf(a).classList.contains('aidlc-open'))
      assert.ok(ldOf(a).querySelector('ul.aidlc-gl'), 'the closed detail keeps its content while it folds')
      assert.ok(ldOf(a).hasAttribute('inert'), 'nothing in a closed detail takes focus')
      await p.click(b)
      assert.equal(b.getAttribute('aria-expanded'), 'false')
      // an Up next line expands the same way and closes the lane in flight
      const line = p.q<HTMLButtonElement>('[data-aidlc-id="rs-nextl"] button.aidlc-lane-h')
      await p.click(a)
      await p.click(line)
      assert.equal(line.getAttribute('aria-expanded'), 'true')
      assert.equal(a.getAttribute('aria-expanded'), 'false')
    })
  })

  it('Up and Down move between every lane header of the pane, in order', async () => {
    assert.ok(twoLanes, 'a step with two lanes in flight and an Up next list')
    const s = scripted(`scn=general&at=${String(twoLanes)}`)
    await withPane(s, async p => {
      const all = Array.from(p.host.querySelectorAll<HTMLButtonElement>('button.aidlc-lane-h'))
      assert.ok(all.length >= 3)
      all[0]!.focus()
      for (let i = 1; i < all.length; i++) {
        await p.key(env.window.document.activeElement!, 'ArrowDown')
        assert.equal(env.window.document.activeElement, all[i], `ArrowDown to header ${String(i)}`)
      }
      await p.key(env.window.document.activeElement!, 'ArrowDown')
      assert.equal(env.window.document.activeElement, all[all.length - 1], 'stays on the last header')
      await p.key(env.window.document.activeElement!, 'ArrowUp')
      assert.equal(env.window.document.activeElement, all[all.length - 2])
    })
  })
})

describe('rows and links', () => {
  it('an agent row opens the Agent layer; Back returns focus to that row', async () => {
    const step = findStep('general', v => tasksIn(v).some(l => l.agents.length > 0))
    assert.ok(step, 'a step with an agent on a task lane')
    const s = scripted(`scn=general&at=${String(step)}`)
    await withPane(s, async p => {
      const row = p.q<HTMLButtonElement>('[data-aidlc-id="lanebox"] .aidlc-arow')
      const target = row.getAttribute('data-open')!
      await p.click(row)
      const layer = p.q('[data-aidlc-id="r-layer"]')
      assert.equal(layer.hidden, false)
      assert.equal(layer.querySelector('.aidlc-lt')!.textContent, 'Agent')
      // the layer moves focus to Back on the frame after it opens (shell/Layer.tsx): wait for that frame, as a
      // person does, so a late frame cannot take focus back after the layer has closed (the test was racy)
      const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
      if (raf) await act(async () => { await new Promise<void>(done => { raf(() => { done() }) }) })
      const back = p.q('[data-aidlc-id="r-layer"] [data-act="back"]')
      assert.equal(env.window.document.activeElement, back, 'focus moves to Back when the layer opens')
      await p.click(back)
      assert.equal(layer.hidden, true)
      assert.equal(env.window.document.activeElement!.getAttribute('data-open'), target)
    })
  })

  it('"+n more agents" opens the Activity layer', async () => {
    const step = findStep('general', v => v.lanes.some(l => l.more > 0), '&crowd=20')
    assert.ok(step, 'a step with more than four agents on a lane')
    const s = scripted(`scn=general&at=${String(step)}&crowd=20`)
    await withPane(s, async p => {
      await p.click(p.q('.aidlc-more-row'))
      assert.equal(p.q('[data-aidlc-id="r-layer"] .aidlc-lt').textContent, 'Activity')
    })
  })

  it('a requirement pill opens the requirement; the file opens in the host', async () => {
    // every task of the general run traces requirements (task 41: REQ-001 and REQ-002)
    const reqsOf = (input: PaneInput, id: number): readonly string[] => input.snapshot?.tasks?.find(t => t.id === id)?.requirements ?? []
    const step = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(step, 'a step with a task lane')
    const s = scripted(`scn=general&at=${String(step)}`)
    const view = derive(s.input, { ...DEFAULT_UI, paneWidth: 420 }, s.clock, null).view
    const lane = tasksIn(view).find(l => reqsOf(s.input, l.id).length > 0)
    assert.ok(lane, 'a task lane whose task has requirements')
    await withPane(s, async p => {
      await p.click(p.q(`button[data-lane="${lane.key}"]`))
      const ld = p.q(`[data-key="${lane.key}"] .aidlc-ldi`)
      const pill = ld.querySelector('button.aidlc-pill.aidlc-req')
      assert.ok(pill, 'the requirement pill is drawn')
      assert.equal(pill.getAttribute('data-open'), `req:${reqsOf(s.input, lane.id)[0]!}`)
      await p.click(pill)
      assert.equal(p.q('[data-aidlc-id="r-layer"] .aidlc-lt').textContent, 'Requirement')
      await p.click(p.q('[data-aidlc-id="r-layer"] [data-act="back"]'))
      const file = p.q(`[data-key="${lane.key}"] .aidlc-ldi button[data-act="openfile"]`)
      await p.click(file)
      const call = p.calls.find(c => c.name === 'openFile')
      assert.ok(call, 'openFile was called')
      assert.equal(call.args[0], file.textContent)
    })
  })

  it('"Show all n" shows every complete task and "Show fewer" folds them back', async () => {
    // tasks 41 to 44 are complete well before the end of the fourteen-task run
    const step = findStep('general', v => v.complete.head?.toggle != null, '&tasks=14')
    assert.ok(step, 'a step with more than three complete tasks')
    const s = scripted(`scn=general&at=${String(step)}&tasks=14`)
    await withPane(s, async p => {
      const rows = (): number => p.host.querySelectorAll('[data-aidlc-id="rs-donel"] > .aidlc-lane').length
      assert.equal(rows(), 3)
      await p.click(p.q('button[data-act="allcomplete"]'))
      assert.ok(rows() > 3)
      assert.equal(p.q('button[data-act="allcomplete"]').textContent, 'Show fewer')
      await p.click(p.q('button[data-act="allcomplete"]'))
      assert.equal(rows(), 3)
    })
  })
})

describe('more findings', () => {
  const gate: GateRowView = {
    key: 'implementation', id: 'G-IMP', name: 'Implementation', mode: 'hard', status: 'fail', word: 'Failed, 14:20',
    finding: { text: 'alembic upgrade failed, duplicate column export/schema_v2.py', tone: 'bad' }, moreFindings: '2 more findings', history: [],
    aria: 'G-IMP Implementation, hard gate: Failed, 14:20. alembic upgrade failed',
  }
  const payload: TaskDetailPayload = {
    v: 1, id: 41, task: null, acceptance: [], overview: null, as_of: null,
    findings: [
      { gate: 'implementation', level: 'error', message: 'alembic upgrade failed, duplicate column', location: 'export/schema_v2.py' },
      { gate: 'implementation', level: 'error', message: 'Migration 0007 has no downgrade', location: null },
      { gate: 'validation', level: 'error', message: 'not this gate', location: null },
      { gate: 'implementation', level: 'warning', message: 'Unused import', location: 'export/util.py' },
    ],
  }

  async function mountList(task?: TaskDetailPayload) {
    const { createRoot } = await import('react-dom/client')
    const host = env.window.document.createElement('div'); env.window.document.body.appendChild(host)
    const rec = recordingActions(task)
    const stub = stubCommands(rec.actions)
    const root = createRoot(host)
    await act(async () => { root.render(<PaneCommandsContext.Provider value={stub.commands}><GateList taskId={41} label="Gates for task 41" gates={[gate]} staleTimes={false} /></PaneCommandsContext.Provider>) })
    return { host, rec, stub, unmount: async () => { await act(async () => { root.unmount() }); host.remove() } }
  }

  it("loads the rest of the gate's findings once, under the top one", async () => {
    const m = await mountList(payload)
    try {
      const b = m.host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]')!
      assert.equal(b.textContent, '2 more findings')
      assert.equal(b.getAttribute('aria-label'), 'Show 2 more findings for Implementation')
      await act(async () => { b.click(); await new Promise(r => setTimeout(r, 0)) })
      assert.deepEqual(m.rec.calls.filter(c => c.name === 'fetchTask').map(c => c.args[0]), [41])
      const gfs = Array.from(m.host.querySelectorAll('.aidlc-gf')).map(x => x.textContent)
      assert.deepEqual(gfs, ['alembic upgrade failed, duplicate column export/schema_v2.py', 'Migration 0007 has no downgrade', 'Unused import export/util.py'])
      assert.equal(m.host.querySelector('button[data-act="morefindings"]'), null)
    } finally { await m.unmount() }
  })

  it('says so when they cannot be loaded and offers the button again, with focus still on it', async () => {
    const m = await mountList()
    try {
      const first = m.host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]')!
      first.focus()
      assert.equal(env.window.document.activeElement, first)
      await act(async () => { first.click(); await new Promise(r => setTimeout(r, 0)) })
      assert.deepEqual(m.stub.log.filter(l => l.name === 'toast').map(l => l.args[0]), ['The findings could not be loaded. Try again.'])
      const b = m.host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]')!
      assert.equal(b, first, 'the same button')
      assert.equal(b.getAttribute('aria-disabled'), null)
      assert.equal(b.disabled, false)
      assert.equal(b.textContent, '2 more findings')
      assert.equal(env.window.document.activeElement, b, 'focus stays on the link')
      assert.equal(m.host.querySelectorAll('.aidlc-gf').length, 1)
    } finally { await m.unmount() }
  })

  it('drops a late answer for an older top finding: it never overwrites or ends a newer load', async () => {
    const { createRoot } = await import('react-dom/client')
    const host = env.window.document.createElement('div'); env.window.document.body.appendChild(host)
    const rec = recordingActions()
    const pending: { resolve: (t: TaskDetailPayload) => void; reject: (e: unknown) => void }[] = []
    const actions = { ...rec.actions, fetchTask: (_id: number) => new Promise<TaskDetailPayload>((resolve, reject) => { pending.push({ resolve, reject }) }) }
    const stub = stubCommands(actions)
    const root = createRoot(host)
    const draw = async (top: string): Promise<void> => {
      const g: GateRowView = { ...gate, finding: { ...gate.finding!, text: top } }
      await act(async () => { root.render(<PaneCommandsContext.Provider value={stub.commands}><GateList taskId={41} label="Gates for task 41" gates={[g]} staleTimes={false} /></PaneCommandsContext.Provider>) })
    }
    const settle = async (fn: () => void): Promise<void> => { await act(async () => { fn(); await new Promise(r => setTimeout(r, 0)) }) }
    const button = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]')
    const shown = (): (string | null)[] => Array.from(host.querySelectorAll('.aidlc-gf')).map(x => x.textContent)
    const answer = (...messages: string[]): TaskDetailPayload => ({ ...payload, findings: messages.map(message => ({ gate: 'implementation' as const, level: 'error' as const, message, location: null })) })
    const toasts = (): unknown[] => stub.log.filter(l => l.name === 'toast').map(l => l.args[0])
    try {
      await draw('Top A')
      await settle(() => { button()!.click() }) // request 1, under top A
      await draw('Top B') // a newer check: the top changed
      assert.equal(button()!.getAttribute('aria-disabled'), null, 'the new top offers its own link')
      assert.equal(button()!.textContent, '2 more findings')
      await settle(() => { button()!.click() }) // request 2, under top B
      assert.equal(button()!.textContent, 'Loading the findings')
      await settle(() => { pending[0]!.resolve(answer('Top A', 'Old extra')) })
      assert.deepEqual(shown(), ['Top B'], 'the late answer for top A draws nothing')
      assert.equal(button()!.textContent, 'Loading the findings', 'and does not overwrite the load under top B')
      assert.equal(button()!.getAttribute('aria-disabled'), 'true')
      await draw('Top C')
      await settle(() => { button()!.click() }) // request 3, under top C
      await settle(() => { pending[1]!.reject(new Error('late')) })
      assert.deepEqual(toasts(), [], 'a late failure is not toasted')
      assert.equal(button()!.textContent, 'Loading the findings', 'and does not end the load under top C')
      // the answer for C comes from a check whose top is not C: every fetched finding is shown, none lost
      await settle(() => { pending[2]!.resolve(answer('Top D', 'Extra 1', 'Extra 2')) })
      assert.deepEqual(shown(), ['Top C', 'Top D', 'Extra 1', 'Extra 2'])
      assert.equal(button(), null)
      assert.equal(pending.length, 3)
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  it('a new check with the same top finding drops the loaded extras and offers the link again', async () => {
    const { createRoot } = await import('react-dom/client')
    const host = env.window.document.createElement('div'); env.window.document.body.appendChild(host)
    const rec = recordingActions()
    const pending: { resolve: (t: TaskDetailPayload) => void; reject: (e: unknown) => void }[] = []
    const actions = { ...rec.actions, fetchTask: (_id: number) => new Promise<TaskDetailPayload>((resolve, reject) => { pending.push({ resolve, reject }) }) }
    const stub = stubCommands(actions)
    const root = createRoot(host)
    const draw = async (over: Partial<GateRowView>): Promise<void> => {
      const g: GateRowView = { ...gate, finding: { ...gate.finding!, text: 'Top A' }, ...over }
      await act(async () => { root.render(<PaneCommandsContext.Provider value={stub.commands}><GateList taskId={41} label="Gates for task 41" gates={[g]} staleTimes={false} /></PaneCommandsContext.Provider>) })
    }
    const settle = async (fn: () => void): Promise<void> => { await act(async () => { fn(); await new Promise(r => setTimeout(r, 0)) }) }
    const button = (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]')
    const shown = (): (string | null)[] => Array.from(host.querySelectorAll('.aidlc-gf')).map(x => x.textContent)
    const answer = (...messages: string[]): TaskDetailPayload => ({ ...payload, findings: messages.map(message => ({ gate: 'implementation' as const, level: 'error' as const, message, location: null })) })
    try {
      await draw({ word: 'Failed, 14:20' })
      await settle(() => { button()!.click() })
      await settle(() => { pending[0]!.resolve(answer('Top A', 'Old extra 1', 'Old extra 2')) })
      assert.deepEqual(shown(), ['Top A', 'Old extra 1', 'Old extra 2'])
      assert.equal(button(), null)
      // a re-check keeps top A but is a new check (new time): the old extras are not its findings
      await draw({ word: 'Failed, 14:35' })
      assert.deepEqual(shown(), ['Top A'], 'the old extras are gone')
      assert.equal(button()!.textContent, '2 more findings', 'the link is back')
      assert.equal(button()!.getAttribute('aria-disabled'), null)
      await settle(() => { button()!.click() })
      assert.equal(pending.length, 2, 'a fresh click fetches again')
      await settle(() => { pending[1]!.resolve(answer('Top A', 'New extra')) })
      assert.deepEqual(shown(), ['Top A', 'New extra'])
      // the same time but a different count is a new check too
      await draw({ word: 'Failed, 14:35', moreFindings: '3 more findings' })
      assert.deepEqual(shown(), ['Top A'])
      assert.equal(button()!.textContent, '3 more findings')
      assert.equal(button()!.getAttribute('aria-disabled'), null)
      // a late answer for the older check draws nothing under the new one
      await settle(() => { button()!.click() })
      await draw({ word: 'Failed, 14:50', moreFindings: '3 more findings' })
      await settle(() => { pending[2]!.resolve(answer('Top A', 'Stale extra')) })
      assert.deepEqual(shown(), ['Top A'])
      assert.equal(button()!.getAttribute('aria-disabled'), null)
      assert.equal(pending.length, 3)
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  /** A GateList whose loads stay pending until the test settles them, redrawn from a base row under top A. */
  async function mountPending() {
    const { createRoot } = await import('react-dom/client')
    const host = env.window.document.createElement('div'); env.window.document.body.appendChild(host)
    const rec = recordingActions()
    const pending: { resolve: (t: TaskDetailPayload) => void; reject: (e: unknown) => void }[] = []
    const actions = { ...rec.actions, fetchTask: (_id: number) => new Promise<TaskDetailPayload>((resolve, reject) => { pending.push({ resolve, reject }) }) }
    const stub = stubCommands(actions)
    const root = createRoot(host)
    const base: GateRowView = { ...gate, finding: { ...gate.finding!, text: 'Top A' }, word: 'Failed, 14:20', history: [] }
    return {
      pending,
      base,
      draw: async (over: Partial<GateRowView>): Promise<void> => {
        const g: GateRowView = { ...base, ...over }
        await act(async () => { root.render(<PaneCommandsContext.Provider value={stub.commands}><GateList taskId={41} label="Gates for task 41" gates={[g]} staleTimes={false} /></PaneCommandsContext.Provider>) })
      },
      settle: async (fn: () => void): Promise<void> => { await act(async () => { fn(); await new Promise(r => setTimeout(r, 0)) }) },
      button: (): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>('button[data-act="morefindings"]'),
      shown: (): (string | null)[] => Array.from(host.querySelectorAll('.aidlc-gf')).map(x => x.textContent),
      answer: (...messages: string[]): TaskDetailPayload => ({ ...payload, findings: messages.map(message => ({ gate: 'implementation' as const, level: 'error' as const, message, location: null })) }),
      toasts: (): unknown[] => stub.log.filter(l => l.name === 'toast').map(l => l.args[0]),
      host,
      unmount: async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() },
    }
  }

  it('keeps focus on the loading link and moves it to the first new finding when the load ends', async () => {
    const t = await mountPending()
    try {
      await t.draw({})
      const doc = env.window.document
      const b = t.button()!
      b.focus()
      assert.equal(doc.activeElement, b)
      await t.settle(() => { b.click() })
      assert.equal(t.button(), b, 'the same button while it loads')
      assert.equal(b.textContent, 'Loading the findings')
      assert.equal(b.getAttribute('aria-disabled'), 'true')
      assert.equal(b.disabled, false, 'never disabled, so it keeps focus')
      assert.equal(doc.activeElement, b, 'focus stays on the loading link')
      await t.settle(() => { b.click() })
      assert.equal(t.pending.length, 1, 'a click while it loads is ignored')
      await t.settle(() => { t.pending[0]!.resolve(t.answer('Top A', 'Extra 1', 'Extra 2')) })
      assert.equal(t.button(), null)
      assert.deepEqual(t.shown(), ['Top A', 'Extra 1', 'Extra 2'])
      const gfs = Array.from(t.host.querySelectorAll<HTMLElement>('.aidlc-gf'))
      assert.notEqual(doc.activeElement, doc.body, 'focus did not fall to the body')
      assert.equal(doc.activeElement, gfs[1], 'focus is on the first new finding')
      assert.equal(gfs[1]!.getAttribute('tabindex'), '-1')
      assert.equal(gfs[0]!.getAttribute('tabindex'), null)
      assert.equal(gfs[2]!.getAttribute('tabindex'), null)
    } finally { await t.unmount() }
  })

  it('does not move focus when the link no longer had it as the load ended', async () => {
    const t = await mountPending()
    const doc = env.window.document
    const other = doc.createElement('button'); doc.body.appendChild(other)
    try {
      await t.draw({})
      const b = t.button()!
      b.focus()
      await t.settle(() => { b.click() })
      other.focus() // the person moved on while it loaded
      await t.settle(() => { t.pending[0]!.resolve(t.answer('Top A', 'Extra 1')) })
      assert.deepEqual(t.shown(), ['Top A', 'Extra 1'])
      assert.equal(doc.activeElement, other)
    } finally { other.remove(); await t.unmount() }
  })

  it('a retry in the same minute is a new check: the attempt history drops the loaded extras', async () => {
    const t = await mountPending()
    try {
      await t.draw({})
      await t.settle(() => { t.button()!.click() })
      await t.settle(() => { t.pending[0]!.resolve(t.answer('Top A', 'Attempt 1 extra 1', 'Attempt 1 extra 2')) })
      assert.deepEqual(t.shown(), ['Top A', 'Attempt 1 extra 1', 'Attempt 1 extra 2'])
      // attempt 2 fails in the same minute with the same top and count; only the history tells it apart
      await t.draw({ history: ['Attempt 1 failed at 14:20: alembic upgrade failed, duplicate column'] })
      assert.deepEqual(t.shown(), ['Top A'], "attempt 1's extras are not attempt 2's")
      assert.equal(t.button()!.textContent, '2 more findings', 'the link is back')
      assert.equal(t.button()!.getAttribute('aria-disabled'), null)
      await t.settle(() => { t.button()!.click() })
      assert.equal(t.pending.length, 2, "a fresh click fetches attempt 2's findings")
      await t.settle(() => { t.pending[1]!.resolve(t.answer('Top A', 'Attempt 2 extra')) })
      assert.deepEqual(t.shown(), ['Top A', 'Attempt 2 extra'])
    } finally { await t.unmount() }
  })

  it('extras dropped by a newer check never come back when the row returns to the old check', async () => {
    const t = await mountPending()
    try {
      await t.draw({})
      await t.settle(() => { t.button()!.click() })
      await t.settle(() => { t.pending[0]!.resolve(t.answer('Top A', 'Old extra')) })
      assert.deepEqual(t.shown(), ['Top A', 'Old extra'])
      // the agent retries: no finding while the gate runs again
      await t.draw({ status: 'running', word: 'Retrying, attempt 2', finding: null, moreFindings: null })
      assert.deepEqual(t.shown(), [])
      assert.equal(t.button(), null)
      // a snapshot that reads like the old check again (same top, word, count and history)
      await t.draw({})
      assert.deepEqual(t.shown(), ['Top A'], 'the old extras stay gone')
      assert.equal(t.button()!.textContent, '2 more findings')
      assert.equal(t.button()!.getAttribute('aria-disabled'), null)
      assert.equal(t.pending.length, 1)
    } finally { await t.unmount() }
  })

  it('a failed load for a check that is no longer drawn is not toasted', async () => {
    const t = await mountPending()
    try {
      await t.draw({})
      await t.settle(() => { t.button()!.click() }) // the only request, under the 14:20 check
      assert.equal(t.button()!.getAttribute('aria-disabled'), 'true')
      await t.draw({ word: 'Failed, 14:35' }) // a new check the user never asked about
      await t.settle(() => { t.pending[0]!.reject(new Error('late')) })
      assert.deepEqual(t.toasts(), [], 'no toast for the older check')
      assert.deepEqual(t.shown(), ['Top A'])
      assert.equal(t.button()!.textContent, '2 more findings')
      assert.equal(t.button()!.getAttribute('aria-disabled'), null)
    } finally { await t.unmount() }
  })
})

describe('live updates', () => {
  it("an activity-only update changes only that agent's row inside the lanes and lists", async () => {
    const step = findStep('general', v => tasksIn(v).some(l => l.agents.some(a => a.status === 'running')))
    assert.ok(step, 'a step with a running agent on a task lane')
    const s = scripted(`scn=general&at=${String(step)}`)
    const view = derive(s.input, { ...DEFAULT_UI, paneWidth: 420 }, s.clock, null).view
    const agent = tasksIn(view).flatMap(l => l.agents).find(a => a.status === 'running')!
    // stay inside one second, so no elapsed time changes; step past the 250 ms activity throttle
    let now = Math.floor(s.clock / 1000) * 1000 + 100
    await withPane(s, async p => {
      const next = withActivity(s.input, agent.id, 'Writing a brand new test for the exporter')
      // the lane tree and the lists (the facts block and the Now card are the shell's and may count activity)
      const zones = ['r-lanes', 'rs-next', 'rs-nextl', 'rs-done', 'rs-donel'].map(z => p.q(`[data-aidlc-id="${z}"]`))
      const records: MutationRecord[] = []
      const mo = new env.window.MutationObserver(rs => { records.push(...rs) })
      for (const z of zones) mo.observe(z, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true, characterDataOldValue: true })
      now += 400
      await p.push(next)
      records.push(...mo.takeRecords())
      mo.disconnect()
      const real = records.filter(r => !(r.type === 'attributes' && (r.target as Element).getAttribute(r.attributeName!) === r.oldValue))
      assert.ok(real.length > 0, 'the row changed')
      const row = p.q(`.aidlc-arow[data-key="${agent.key}"]`)
      for (const r of real) assert.ok(row.contains(r.target), `a change outside the agent's row: ${r.type} on ${(r.target as Element).className ?? r.target.nodeName}`)
      assert.equal(row.querySelector('.aidlc-act .aidlc-swap')!.textContent, 'Writing a brand new test for the exporter')
    }, undefined, () => now)
  })

  it("an activity-only update re-renders only that agent's row and its own lane path (render counts, D.1)", async () => {
    const step = findStep('general', v => tasksIn(v).filter(l => l.agents.length > 0).length >= 2 && tasksIn(v).some(l => l.agents.some(a => a.status === 'running')))
    assert.ok(step, 'a step with two task lanes with agents, one of them running')
    const s = scripted(`scn=general&at=${String(step)}`)
    const view = derive(s.input, { ...DEFAULT_UI, paneWidth: 420 }, s.clock, null).view
    const lane = tasksIn(view).find(l => l.agents.some(a => a.status === 'running'))!
    const agent = lane.agents.find(a => a.status === 'running')!
    // stay inside one second, so no elapsed time changes; step past the 250 ms activity throttle
    let now = Math.floor(s.clock / 1000) * 1000 + 100
    await withPane(s, async p => {
      assert.ok(hookInjected(), 'react-dom took the counting hook (it was installed before react-dom loaded)')
      const next = withActivity(s.input, agent.id, 'Writing a brand new test for the exporter')
      now += 400
      const rec = recordRenders()
      await p.push(next)
      const rendered = rec.stop()
      // only the lane tree and the lists are judged here (the shell's own blocks may count activity)
      const ours = rendered.filter(r => closest(r.fiber, 'LaneTree') !== null || closest(r.fiber, 'Lists') !== null)
      const laneKeyOf = (f: Fiber): string | undefined => (f.memoizedProps as { lane?: { key?: string } }).lane?.key
      const rowKeyOf = (f: Fiber): string | undefined => (f.memoizedProps as { row?: { key?: string } }).row?.key
      const list = ours.map(r => r.name).join(', ')
      assert.ok(ours.some(r => r.name === 'AgentRow' && rowKeyOf(r.fiber) === agent.key), `the changed row rendered (rendered: ${list})`)
      const NEVER = ['TaskHeader', 'ModuleHeader', 'GateRing', 'GateRingSvg', 'GateRail', 'ModRing', 'ModRingSvg', 'TaskDetail', 'GateList', 'OrchRow', 'UpNext', 'Complete', 'LaneList', 'MoreRow']
      const PATH = new Set(['Lane', 'ExpandableLane', 'AgentRows'])
      for (const r of ours) {
        const row = closest(r.fiber, 'AgentRow')
        const own = closest(r.fiber, 'Lane')
        const where = `${r.name} (lane ${own ? String(laneKeyOf(own)) : '-'}, row ${row ? String(rowKeyOf(row)) : '-'})`
        for (const n of NEVER) assert.equal(closest(r.fiber, n), null, `${where} rendered inside ${n} (rendered: ${list})`)
        if (row) { assert.equal(rowKeyOf(row), agent.key, `${where}: another agent row rendered`); continue }
        if (own) {
          assert.equal(laneKeyOf(own), lane.key, `${where}: another lane rendered`)
          assert.ok(PATH.has(r.name), `${where} rendered inside the agent's lane, off the row's ancestor path`)
        }
      }
    }, undefined, () => now)
  })

  it('a lane that finishes leaves the flight and joins Complete', async () => {
    const from = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(from)
    const a = scripted(`scn=general&at=${String(from)}`)
    const key = tasksIn(derive(a.input, { ...DEFAULT_UI, paneWidth: 420 }, a.clock, null).view)[0]!.key
    // the first lane in flight is task 41, which completes in wave 1 and leads the Complete list
    const to = findStep('general', v => v.complete.rows.some(l => l.key === key) && !v.lanes.some(l => l.key === key))
    assert.ok(to, `a later step where ${key} is complete and out of the flight`)
    const b = scripted(`scn=general&at=${String(to)}`)
    let now = a.clock
    await withPane(a, async p => {
      assert.ok(p.host.querySelector(`[data-aidlc-id="lanebox"] > [data-key="${key}"]`))
      now = b.clock
      await p.push(b.input)
      assert.equal(p.host.querySelector(`[data-aidlc-id="lanebox"] > [data-key="${key}"]:not(.aidlc-folding)`), null)
      const done = p.q(`[data-aidlc-id="rs-donel"] > [data-key="${key}"]`)
      assert.equal(done.getAttribute('data-flip'), `done:${key}`)
    }, undefined, () => now)
  })
})

/*
 * Focus survives a lane or an agent row that leaves (FINAL-DESIGN 11 item 9, 13; defect P6-2 case 3). With
 * motion on (the default here: jsdom has no layout, so a fold lands at once, one commit after the lane is
 * marked leaving) and with motion off (reduced: the lane is removed in the same commit), focus on a leaving
 * header or row moves to its stand-in and never falls to the body.
 */
describe('focus survives lanes and rows that leave', () => {
  const reduced = (input: PaneInput): PaneInput => ({ ...input, host: { ...input.host, reducedMotion: true } })
  const modes = [['motion on', (i: PaneInput): PaneInput => i], ['reduced motion', reduced]] as const
  const active = (): Element | null => env.window.document.activeElement
  const header = (p: Mounted, box: string, key: string): HTMLButtonElement | null =>
    p.host.querySelector<HTMLButtonElement>(`[data-aidlc-id="${box}"] > [data-key="${key}"]:not(.aidlc-folding) > button.aidlc-lane-h`)

  /**
   * Mounts at `from`, focuses what `focus` picks, then pushes the script's steps one by one until `arrived`,
   * and runs `check` at that push.
   */
  async function walk(mode: (i: PaneInput) => PaneInput, from: number, focus: (p: Mounted) => HTMLElement, arrived: (p: Mounted) => boolean, check: (p: Mounted, was: HTMLElement) => void): Promise<void> {
    const a = scripted(`scn=general&at=${String(from)}`)
    let now = a.clock
    await withPane({ input: mode(a.input), clock: a.clock }, async p => {
      const was = focus(p)
      was.focus()
      assert.equal(active(), was, 'the control has focus before the update')
      let ok = false
      for (let step = from + 1; step <= 80 && !ok; step++) {
        const b = scripted(`scn=general&at=${String(step)}`)
        now = b.clock
        await p.push(mode(b.input))
        ok = arrived(p)
      }
      assert.ok(ok, 'the update arrives')
      check(p, was)
    }, undefined, () => now)
  }

  for (const [name, mode] of modes) {
    it(`a focused "Up next" line whose task starts: focus moves to its new header in the flight (${name})`, async () => {
      const to = findStep('general', v => tasksIn(v).length > 0)
      assert.ok(to)
      const key = tasksIn(viewAt(`scn=general&at=${String(to)}`).view)[0]!.key
      const from = findStep('general', v => v.upNext.rows.some(l => l.key === key) && !v.lanes.some(l => l.key === key))
      assert.ok(from && from < to)
      await walk(mode, from, p => header(p, 'rs-nextl', key)!, p => header(p, 'lanebox', key) !== null, (p, was) => {
        const now = header(p, 'lanebox', key)!
        assert.notEqual(now, was)
        assert.equal(active(), now, `focus is on the new header of ${key}, not ${active()?.nodeName ?? 'nothing'}`)
      })
    })

    it(`a focused lane header whose task finishes: focus moves to its line in "Complete" (${name})`, async () => {
      const from = findStep('general', v => tasksIn(v).length > 0)
      assert.ok(from)
      const key = tasksIn(viewAt(`scn=general&at=${String(from)}`).view)[0]!.key
      await walk(mode, from, p => header(p, 'lanebox', key)!, p => header(p, 'rs-donel', key) !== null, (p, was) => {
        assert.notEqual(active(), env.window.document.body)
        assert.equal(active(), header(p, 'rs-donel', key), `focus follows ${key} into "Complete"`)
        assert.ok(!was.isConnected || was.closest('.aidlc-folding'), 'the old header has left or is folding')
      })
    })

    it(`a focused agent row that folds out: focus moves to the next row, else the one before, else the lane header (${name})`, async () => {
      // a lane with a finished row (it lingers 20 s) and a row still working: past the linger the first leaves
      const busy = (l: TaskLaneView): boolean => l.agents.some(a => a.status === 'done') && l.agents.some(a => a.status !== 'done' && a.status !== 'failed')
      const step = findStep('general', v => tasksIn(v).some(busy))
      assert.ok(step, 'a step with a finished and a working agent on one lane')
      const s = scripted(`scn=general&at=${String(step)}`)
      const view = derive(s.input, { ...DEFAULT_UI, paneWidth: 420 }, s.clock, null).view
      const lane = tasksIn(view).find(busy)!
      const gone = lane.agents.find(a => a.status === 'done')!
      let now = s.clock
      await withPane({ input: mode(s.input), clock: s.clock }, async p => {
        const box = p.q(`[data-aidlc-id="lanebox"] > [data-key="${lane.key}"] > .aidlc-agents`)
        const keys = Array.from(box.children).map(c => c.getAttribute('data-key')!)
        const row = p.q<HTMLButtonElement>(`.aidlc-arow[data-key="${gone.key}"]`)
        row.focus()
        assert.equal(active(), row)
        now = s.clock + 25_000
        await p.push(mode(structuredClone(s.input)))
        assert.equal(p.host.querySelector(`.aidlc-arow[data-key="${gone.key}"]:not(.aidlc-folding)`), null, 'the finished row has left')
        const left = new Set(Array.from(box.querySelectorAll(':scope > :not(.aidlc-folding)')).map(c => c.getAttribute('data-key')!))
        const i = keys.indexOf(gone.key)
        const want = keys.slice(i + 1).find(k => left.has(k)) ?? keys.slice(0, i).reverse().find(k => left.has(k)) ?? null
        const expected = want ? box.querySelector(`:scope > [data-key="${want}"]`) : header(p, 'lanebox', lane.key)
        assert.ok(expected, 'a stand-in exists')
        assert.equal(active(), expected, `focus is on ${want ?? 'the lane header'}, not ${active()?.nodeName ?? 'nothing'}`)
      }, undefined, () => now)
    })
  }

  it('a lane that leaves while focus is elsewhere leaves focus where it is', async () => {
    const from = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(from)
    const key = tasksIn(viewAt(`scn=general&at=${String(from)}`).view)[0]!.key
    await walk(i => i, from, p => p.q('[data-aidlc-id="lane-orch"]'), p => header(p, 'rs-donel', key) !== null, (_p, was) => {
      assert.equal(active(), was, 'focus stays on the orchestrator row')
    })
  })

  describe('stand-ins on a hand-made tree', () => {
    interface Tree { root: HTMLElement; h: (k: string) => HTMLElement; r: (k: string) => HTMLElement; orch: HTMLElement; lane: (k: string) => HTMLElement }
    /** A pane root: the orchestrator row, lanes a, b (three rows) and c in flight, and the "Up next" line d. */
    function tree(): Tree {
      const doc = env.window.document
      const root = doc.createElement('div')
      root.className = 'aidlc-root'
      const lane = (k: string, rows: string[] = []): string => `<div class="aidlc-lane" data-key="${k}"><button class="aidlc-lane-h" data-lane="${k}">${k}</button><div class="aidlc-ld"></div>${rows.length > 0 ? `<div class="aidlc-agents">${rows.map(x => `<button class="aidlc-arow" data-key="${x}">${x}</button>`).join('')}</div>` : ''}</div>`
      root.innerHTML = `<button class="aidlc-orchrow">o</button><div data-aidlc-id="lanebox">${lane('a')}${lane('b', ['r1', 'r2', 'r3'])}${lane('c')}</div><div data-aidlc-id="rs-nextl">${lane('d')}</div>`
      doc.body.appendChild(root)
      return {
        root,
        h: k => root.querySelector<HTMLElement>(`button[data-lane="${k}"]`)!,
        r: k => root.querySelector<HTMLElement>(`.aidlc-arow[data-key="${k}"]`)!,
        orch: root.querySelector<HTMLElement>('.aidlc-orchrow')!,
        lane: k => root.querySelector<HTMLElement>(`.aidlc-lane[data-key="${k}"]`)!,
      }
    }

    it('a lane: its new header first, then the next header, the one before, the orchestrator row', () => {
      const t = tree()
      try {
        // the same lane in another section (a second element with the same data-lane) wins
        const moved = t.lane('d').cloneNode(true) as HTMLElement
        moved.setAttribute('data-key', 'b')
        moved.querySelector('button')!.setAttribute('data-lane', 'b')
        t.root.appendChild(moved)
        assert.equal(standIns(t.lane('b'), 'lane')(), moved.querySelector('button'))
        moved.remove()
        assert.equal(standIns(t.lane('b'), 'lane')(), t.h('c'), 'the next header')
        t.lane('c').classList.add('aidlc-folding')
        t.lane('d').setAttribute('inert', '')
        assert.equal(standIns(t.lane('b'), 'lane')(), t.h('a'), 'folding and inert headers are skipped: the one before')
        t.lane('a').remove()
        assert.equal(standIns(t.lane('b'), 'lane')(), t.orch, 'no header left: the orchestrator row')
      } finally { t.root.remove() }
    })

    it('a row: the next row, the one before, then its lane header', () => {
      const t = tree()
      try {
        assert.equal(standIns(t.r('r2'), 'row')(), t.r('r3'))
        t.r('r3').classList.add('aidlc-folding')
        assert.equal(standIns(t.r('r2'), 'row')(), t.r('r1'))
        t.r('r1').remove()
        assert.equal(standIns(t.r('r2'), 'row')(), t.h('b'))
      } finally { t.root.remove() }
    })

    it('moves focus now, or after the commit when the element is removed; never when focus is elsewhere', async () => {
      const t = tree()
      try {
        t.h('b').focus()
        rescueFocus(t.lane('b'), 'lane', false)
        assert.equal(active(), t.h('c'), 'moved at once')
        t.r('r1').focus()
        const lb = t.lane('b')
        rescueFocus(lb, 'lane', true)
        lb.remove()
        await Promise.resolve()
        assert.equal(active(), t.h('c'), 'and comes back on the next header after the commit')
        t.orch.focus()
        rescueFocus(t.lane('c'), 'lane', false)
        assert.equal(active(), t.orch, 'focus was not in the lane: nothing moves')
      } finally { t.root.remove() }
    })
  })
})

/*
 * A lane that changes section with motion on (A09-p2 Probe 1): the old element folds out where it was and
 * a new element grows in where the lane now belongs (mockup syncKeyed + foldOut, one key per section). The
 * two headers are separate elements with their own ids, as the mockup's `lh-f-t-41` and `lh-done-t-41`.
 * jsdom has no layout, so a lane is given a height of its own here; the engine then runs on real frames.
 */
describe('section changes with motion on', () => {
  const LANE_H = 40
  // jsdom has no layout: a lane's header, detail and agents box are painted this wide (a fractional width,
  // as a column with a scrollbar has); `painted` changes when the test lets the scrollbar go
  const PAINTED = 388.5
  const HELD = `${String(PAINTED)}px`
  let painted = PAINTED
  let saved: PropertyDescriptor | undefined
  before(() => {
    const proto = env.window.HTMLElement.prototype
    saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('aidlc-lane') ? LANE_H : 0 } })
    const base = env.window.Element.prototype.getBoundingClientRect
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value(this: HTMLElement) {
        if (!this.parentElement?.classList.contains('aidlc-lane')) return base.call(this)
        return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: painted, width: painted, height: 0, toJSON: () => ({}) }
      },
    })
  })
  after(() => {
    const proto = env.window.HTMLElement.prototype
    if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    delete (proto as unknown as Record<string, unknown>).getBoundingClientRect
  })

  /** The inline widths of a lane's direct children (header, detail, agents box). */
  const widths = (lane: Element): string[] => Array.from(lane.children).map(el => (el as HTMLElement).style.width)

  /** Lets the engine's frames run (in short acts, so a fold's last render lands) until `done` or `ms`. */
  async function settleUntil(done: () => boolean, ms = 6000): Promise<boolean> {
    const end = Date.now() + ms
    while (Date.now() < end) {
      await act(async () => { await new Promise(r => { setTimeout(r, 50) }) })
      if (done()) return true
    }
    return done()
  }

  /**
   * Mounts the pane at `from`, then pushes the script's steps one by one (the pane derives with its memo, as
   * a live pane does, so a finished agent may keep its lane a little longer) until the lane `key` shows in
   * one of `toBoxes`; then checks that push: fold out in place, grow in there, separate headers, the old
   * lane keeping its painted width while it folds (reflow.ts rule 2), and both motions landing.
   */
  async function sectionChange(scn: string, from: number, key: string, fromBox: string, toBoxes: readonly string[], toSection: string): Promise<void> {
    const a = scripted(`scn=${scn}&at=${String(from)}`)
    let now = a.clock
    const sel = (box: string): string => `[data-aidlc-id="${box}"] > [data-key="${key}"]`
    const arrived = (p: Mounted): HTMLElement | null => {
      for (const box of toBoxes) { const el = p.host.querySelector<HTMLElement>(`${sel(box)}:not(.aidlc-folding)`); if (el) return el }
      return null
    }
    await withPane(a, async p => {
      const was = p.q(sel(fromBox))
      // the first commit is drawn as it is (nothing animates); motion is live from the next change on
      assert.equal(was.style.height, '')
      let came: HTMLElement | null = null
      let last = a.input
      painted = PAINTED
      for (let step = from + 1; step <= 80 && !came; step++) {
        const b = scripted(`scn=${scn}&at=${String(step)}`)
        now = b.clock
        last = b.input
        await p.push(b.input)
        came = arrived(p)
        if (!came) {
          assert.equal(p.host.querySelector(sel(fromBox)), was, `step ${String(step)}: ${key} stays where it was until it moves`)
          assert.deepEqual(widths(was).filter(w => w !== ''), [], 'a lane that is not leaving holds no width')
        }
      }
      assert.ok(came, `${key} reaches ${toBoxes.join(' or ')}`)
      // the old element is still where it was, folding out
      const gone = p.q(sel(fromBox))
      assert.equal(gone, was, 'the same element folds out in place (no new element, no move)')
      assert.ok(gone.classList.contains('aidlc-folding'), 'the old lane folds out')
      assert.equal(gone.style.overflow, 'hidden', 'the engine drives the fold')
      const gh = gone.querySelector<HTMLElement>('button.aidlc-lane-h')!
      assert.equal(gh.tabIndex, -1, 'a folding header takes no focus')
      // the folding lane keeps the width it was painted with: its header, detail and agents box cannot
      // re-wrap while it leaves, whatever the column width does (the scrollbar coming or going)
      const kids = widths(gone)
      assert.ok(kids.length >= 2, `the lane has a header and a detail (${String(kids.length)} children)`)
      assert.deepEqual(kids, kids.map(() => HELD), 'header, detail and agents box hold the painted width')
      assert.deepEqual(widths(came).filter(w => w !== ''), [], 'the new lane holds no width')
      // the new element grows in from nothing where the lane now belongs
      assert.notEqual(came, gone)
      // one key per section (mockup laneEl: data-flip = section + ':' + key)
      assert.match(came.getAttribute('data-flip') ?? '', new RegExp(`^(?:${toSection}):${key}$`, 'u'))
      assert.ok(parseFloat(came.style.height) < LANE_H, `the new lane grows in (height ${came.style.height})`)
      assert.ok(Number(came.style.opacity) < 1, `the new lane fades in (opacity ${came.style.opacity})`)
      // two headers for one lane: same data-lane, separate ids (the mockup's lh-<section>-<key>)
      const ch = came.querySelector<HTMLElement>('button.aidlc-lane-h')!
      assert.equal(ch.getAttribute('data-lane'), gh.getAttribute('data-lane'))
      assert.ok(gh.id && ch.id && gh.id !== ch.id, `separate header ids (${gh.id}, ${ch.id})`)
      assert.notEqual(gh.getAttribute('data-aidlc-id'), ch.getAttribute('data-aidlc-id'))
      try {
        // the scrollbar goes (the column is 15 px wider) and the pane renders again: the hold is not re-read
        painted = PAINTED + 15
        await p.push(structuredClone(last))
        assert.equal(p.host.querySelector(sel(fromBox)), gone, 'the lane is still folding')
        assert.deepEqual(widths(gone), kids, 'the held width does not follow the column')
        assert.deepEqual(widths(came).filter(w => w !== ''), [])
      } finally { painted = PAINTED }
      // both motions land: the old lane leaves, the new one is at rest with no motion styles left
      const to = came
      const landed = await settleUntil(() => !p.host.querySelector(sel(fromBox)) && to.style.height === '' && to.style.opacity === '')
      assert.ok(landed, `the fold and the grow-in land (old ${p.host.querySelector(sel(fromBox)) ? 'still there' : 'gone'}, new height "${to.style.height}")`)
      assert.equal(arrived(p), to, 'the new lane stays the same element')
      assert.equal(to.style.overflow, '')
    }, undefined, () => now)
  }

  it('a task that starts folds out of "Up next" where it was and grows into the flight', async () => {
    const to = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(to, 'a step with a task in flight')
    const key = tasksIn(viewAt(`scn=general&at=${String(to)}`).view)[0]!.key
    const from = findStep('general', v => v.upNext.rows.some(l => l.key === key) && !v.lanes.some(l => l.key === key))
    assert.ok(from && from < to, `an earlier step with ${key} in "Up next" (${String(from)} < ${String(to)})`)
    await sectionChange('general', from, key, 'rs-nextl', ['lanebox'], 'lane')
  })

  it('a task that finishes folds out of the flight where it was and grows into "Complete"', async () => {
    const from = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(from, 'a step with a task in flight')
    // task 41: the first lane in flight, the first to complete (it leads the Complete list)
    const key = tasksIn(viewAt(`scn=general&at=${String(from)}`).view)[0]!.key
    await sectionChange('general', from, key, 'lanebox', ['rs-donel'], 'done')
  })

  it('a module that loses its agents folds out of the flight where it was and grows into its list', async () => {
    // a step whose next step moves a module from the flight onto a list line (A09-p2: m:geom)
    let found: { from: number; key: string } | null = null
    let v1 = viewAt('scn=translation&at=1').view
    for (let step = 1; step < 80 && !found; step++) {
      const v2 = viewAt(`scn=translation&at=${String(step + 1)}`).view
      for (const l of v1.lanes) {
        if (l.kind !== 'module' || v2.lanes.some(o => o.key === l.key)) continue
        if (v2.upNext.rows.some(o => o.key === l.key) || v2.complete.rows.some(o => o.key === l.key)) { found = { from: step, key: l.key }; break }
      }
      v1 = v2
    }
    assert.ok(found, 'a step where a module leaves the flight for a list line')
    await sectionChange('translation', found.from, found.key, 'lanebox', ['rs-nextl', 'rs-donel'], '(up|done)')
  })

  it('a folding line that is wanted again wraps normally again: no held width is left', async () => {
    // "Show fewer" folds the extra complete lines; "Show all" while they fold wants them again (revive)
    const step = findStep('general', v => v.complete.head?.toggle != null, '&tasks=14')
    assert.ok(step, 'a step with more than three complete tasks')
    const s = scripted(`scn=general&at=${String(step)}&tasks=14`)
    painted = PAINTED
    await withPane(s, async p => {
      const lines = (): HTMLElement[] => Array.from(p.host.querySelectorAll<HTMLElement>('[data-aidlc-id="rs-donel"] > .aidlc-lane'))
      const toggle = (): HTMLElement => p.q('button[data-act="allcomplete"]')
      await p.click(toggle())
      const all = lines()
      assert.ok(all.length > 3, 'every complete line is shown')
      const grown = await settleUntil(() => all.every(l => l.style.height === ''))
      assert.ok(grown, 'the extra lines have grown in')
      await p.click(toggle())
      const folding = lines().filter(l => l.classList.contains('aidlc-folding'))
      assert.equal(folding.length, all.length - 3, 'the extra lines fold out')
      for (const l of folding) assert.deepEqual(widths(l), widths(l).map(() => HELD), 'a folding line holds its painted width')
      for (const l of lines()) if (!folding.includes(l)) assert.deepEqual(widths(l).filter(w => w !== ''), [], 'a line that stays holds none')
      await p.click(toggle())
      for (const l of folding) {
        assert.ok(l.isConnected && !l.classList.contains('aidlc-folding'), 'the same line is back')
        assert.deepEqual(widths(l).filter(w => w !== ''), [], 'its own widths are back')
      }
    })
  })

  it('reduced motion holds no width: a lane that leaves is removed in the same commit', async () => {
    const still = (input: PaneInput): PaneInput => ({ ...input, host: { ...input.host, reducedMotion: true } })
    const from = findStep('general', v => tasksIn(v).length > 0)
    assert.ok(from, 'a step with a task in flight')
    const key = tasksIn(viewAt(`scn=general&at=${String(from)}`).view)[0]!.key
    const a = scripted(`scn=general&at=${String(from)}`)
    let now = a.clock
    painted = PAINTED
    await withPane({ input: still(a.input), clock: a.clock }, async p => {
      let left = false
      for (let step = from + 1; step <= 80 && !left; step++) {
        const b = scripted(`scn=general&at=${String(step)}`)
        now = b.clock
        await p.push(still(b.input))
        assert.equal(p.host.querySelectorAll('.aidlc-folding').length, 0, `step ${String(step)}: nothing folds`)
        for (const lane of Array.from(p.host.querySelectorAll('.aidlc-lane'))) assert.deepEqual(widths(lane).filter(w => w !== ''), [], `step ${String(step)}: no width is written`)
        left = !p.host.querySelector(`[data-aidlc-id="lanebox"] > [data-key="${key}"]`)
      }
      assert.ok(left, `${key} leaves the flight`)
    }, undefined, () => now)
  })
})

describe('a name line that changes is fitted before the column settles (task 43 retry, motion on)', () => {
  // jsdom has no layout: an agent row is ROW px, plus one LINE when its name line wraps. A name line wraps
  // when its text (role, "attempt N", and "from X" unless the line is short) is longer than `limit`
  // characters; ".from" sits on the second line then (fitNames reads its offsetTop). An inline height (the
  // engine's) is what is drawn.
  const ROW = 40
  const LINE = 17
  // the engine moves a block at most LM_V * LM_DT = 5 px per frame: more than this between two drawn
  // frames is a snap
  const STEP = 5.5
  let limit = Infinity
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const textLen = (nm: Element, short: boolean): number => {
    let n = 0
    for (const c of Array.from(nm.children)) {
      if (c.classList.contains('aidlc-hg') || (short && c.classList.contains('aidlc-from'))) continue
      n += (c.textContent ?? '').length
    }
    return n
  }
  const wraps = (nm: Element | null): boolean => nm !== null && textLen(nm, nm.classList.contains('aidlc-short')) > limit
  const natural = (el: HTMLElement): number => el.classList.contains('aidlc-arow') ? ROW + (wraps(el.querySelector('.aidlc-nm')) ? LINE : 0) : 0
  before(() => {
    const proto = env.window.HTMLElement.prototype
    for (const k of ['offsetHeight', 'offsetTop']) saved.set(k, Object.getOwnPropertyDescriptor(proto, k))
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : natural(this) } })
    Object.defineProperty(proto, 'offsetTop', { configurable: true, get(this: HTMLElement) { return this.classList.contains('aidlc-from') && wraps(this.parentElement) ? LINE : 0 } })
  })
  after(() => {
    const proto = env.window.HTMLElement.prototype
    for (const [k, d] of saved) { if (d) Object.defineProperty(proto, k, d); else delete (proto as unknown as Record<string, unknown>)[k] }
    limit = Infinity
  })

  type Drawn = Map<string, { h: number; top: number }>
  /** The lane's agent rows as drawn now: each row's height and its top inside `.agents`; `(below)` is where the next block starts. */
  function drawn(lane: HTMLElement): Drawn {
    const out: Drawn = new Map()
    let top = 0
    for (const r of Array.from(lane.querySelector('.aidlc-agents')!.children) as HTMLElement[]) {
      const h = r.offsetHeight
      out.set(r.getAttribute('data-key') ?? '?', { h, top })
      top += h
    }
    out.set('(below)', { h: 0, top })
    return out
  }

  interface Trace { frames: Drawn[]; key: string; row: HTMLElement; nm: HTMLElement }

  /**
   * Mounts the pane one step before an agent starts attempt 2 with a handoff tag (the script's task 43
   * retry: d2 again, from the failure classifier), sets `limit` from that row's name line, pushes the step
   * and records the lane's rows before it, at the push's commit and after every animation frame until
   * every row is at rest.
   */
  async function traceRetry(limitFor: (r: AgentRowView) => number): Promise<Trace> {
    const at = findChainedStep('general', v => tasksIn(v).some(l => l.agents.some(a => a.attempt === 2 && a.from !== null)))
    assert.ok(at, 'a step where an agent starts attempt 2 with a handoff tag (the task 43 retry)')
    const lane = tasksIn(at.view).find(l => l.agents.some(a => a.attempt === 2 && a.from !== null))!
    const view = lane.agents.find(a => a.attempt === 2 && a.from !== null)!
    limit = limitFor(view)
    const a = scripted(`scn=general&at=${String(at.step - 1)}`)
    const b = scripted(`scn=general&at=${String(at.step)}`)
    let now = a.clock
    const frames: Drawn[] = []
    let laneEl: HTMLElement | null = null
    let tracing = false
    const g = globalThis as unknown as { requestAnimationFrame: (cb: (t: number) => void) => number }
    const raf = g.requestAnimationFrame
    g.requestAnimationFrame = cb => raf(t => { cb(t); if (tracing && laneEl) frames.push(drawn(laneEl)) })
    const res: { out: Trace | null } = { out: null }
    try {
      await withPane(a, async p => {
        const sel = `[data-aidlc-id="lanebox"] > [data-key="${lane.key}"]`
        const el = p.q(sel)
        laneEl = el
        frames.push(drawn(el))
        now = b.clock
        await p.push(b.input)
        assert.equal(p.q(sel), el, 'the lane stays the same element')
        // the push's first drawn frame, then every frame after it
        frames.push(drawn(el))
        tracing = true
        const end = Date.now() + 4000
        const rest = (): boolean => Array.from(el.querySelectorAll<HTMLElement>('.aidlc-agents > *')).every(r => r.style.height === '')
        do { await act(async () => { await new Promise(r => { setTimeout(r, 50) }) }) } while (!rest() && Date.now() < end)
        tracing = false
        assert.ok(rest(), 'every row of the lane comes to rest')
        frames.push(drawn(el))
        const row = p.q(`${sel} .aidlc-agents > [data-key="${view.key}"]`)
        res.out = { frames, key: view.key, row, nm: row.querySelector<HTMLElement>('.aidlc-nm')! }
      }, undefined, () => now)
    } finally { g.requestAnimationFrame = raf; tracing = false }
    assert.ok(res.out)
    return res.out
  }

  /** Between every two drawn frames, no row and nothing below the rows moves or resizes by more than one engine step. */
  function noSnap(t: Trace): void {
    for (let i = 1; i < t.frames.length; i++) {
      const p = t.frames[i - 1]!, c = t.frames[i]!
      for (const [k, v] of c) {
        const o = p.get(k)
        if (!o) continue
        assert.ok(Math.abs(v.top - o.top) <= STEP, `frame ${String(i)}: ${k} moves ${(v.top - o.top).toFixed(1)} px in one frame`)
        assert.ok(Math.abs(v.h - o.h) <= STEP, `frame ${String(i)}: ${k} resizes ${(v.h - o.h).toFixed(1)} px in one frame`)
      }
    }
  }

  const fullLen = (r: AgentRowView): number => r.name.length + `attempt ${String(r.attempt)}`.length + (r.from ?? '').length

  it('"from X" that does not fit becomes the glyph before the settle: the row never grows to two lines and nothing under it jumps', async () => {
    // the whole line wraps; without "from X" it fits
    const t = await traceRetry(r => fullLen(r) - 1)
    assert.ok(t.nm.classList.contains('aidlc-short'), 'the name line shows the handoff glyph')
    assert.ok(t.nm.querySelector('.aidlc-from'), 'the "from" part is in the line (hidden by the short form)')
    assert.ok(t.frames.length >= 3)
    for (const [i, f] of t.frames.entries()) {
      const r = f.get(t.key)
      if (r) assert.ok(r.h <= ROW + 0.5, `frame ${String(i)}: the row is drawn ${r.h.toFixed(1)} px high (one line is ${String(ROW)})`)
    }
    noSnap(t)
    assert.equal(t.frames.at(-1)!.get(t.key)!.h, ROW)
  })

  it('a name line that wraps even with the glyph grows through the engine, and the rows under it glide', async () => {
    // even the short form (role, "attempt 2" and the glyph) wraps; attempt 1 alone fits
    const t = await traceRetry(r => r.name.length + `attempt ${String(r.attempt)}`.length - 1)
    assert.ok(t.nm.classList.contains('aidlc-short'))
    const hs = t.frames.map(f => f.get(t.key)?.h ?? 0)
    const before0 = hs[0]!
    assert.ok(before0 <= ROW + 0.5, `drawn at one line before the step (${String(before0)})`)
    // the push's commit is drawn at the old height (the engine holds it), never at the new one
    assert.ok(hs[1]! <= before0 + STEP, `the push draws ${String(hs[1])} px, not the new height at once`)
    for (let i = 1; i < hs.length; i++) assert.ok(hs[i]! >= hs[i - 1]! - 0.01, `frame ${String(i)}: the row only grows (${String(hs[i - 1])} to ${String(hs[i])})`)
    assert.ok(hs.some(h => h > before0 + 0.5 && h < ROW + LINE - 0.5), 'the row is drawn at heights in between (a glide)')
    assert.equal(hs.at(-1), ROW + LINE)
    assert.equal(t.row.style.height, '', 'no motion styles left')
    noSnap(t)
    // what follows the rows (the next lane, "Up next") moves with the row, by layout (nothing is translated)
    const top0 = t.frames[0]!.get('(below)')!.top, top1 = t.frames.at(-1)!.get('(below)')!.top
    assert.ok(top1 > top0, `what follows the rows ends lower (${String(top0)} to ${String(top1)})`)
  })
})

describe('a lane header that gains or loses a line with no render glides, and its rows follow (reflow, parity round 6)', () => {
  // jsdom has no layout: a block is as high as this table says, or as its inline height (the engine's) says
  const heights = new WeakMap<Element, number>()
  // the engine moves a block at most LM_V * LM_DT = 5 px per frame
  const STEP = 5.5
  const HEAD = 47
  const WRAPPED = 63
  const ROW = 40
  let saved: PropertyDescriptor | undefined
  before(() => {
    const proto = env.window.HTMLElement.prototype
    saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : (heights.get(this) ?? 0) } })
  })
  after(() => {
    const proto = env.window.HTMLElement.prototype
    if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
  })

  /** A frame host the test steps by hand; `ms` 0 is a clock that stands still. */
  function frames() {
    let t = 1000
    let q: ((t: number) => void)[] = []
    let id = 0
    return {
      host: { now: () => t, raf: (cb: (t: number) => void) => { q.push(cb); return ++id }, caf: () => { q = [] } },
      step(ms = 7): void { t += ms; const run = q; q = []; for (const cb of run) cb(t) },
      pending: (): number => q.length,
    }
  }

  /** A docked column with one block above a lane (header and two agent rows). */
  function column(reduced = false) {
    const doc = env.window.document
    const mk = (tag: string, cls: string, h: number, parent: Element): HTMLElement => {
      const el = doc.createElement(tag)
      if (cls) el.className = cls
      heights.set(el, h)
      parent.appendChild(el)
      return el
    }
    const root = mk('div', '', 0, doc.body)
    root.setAttribute('data-aidlc-id', 'r-scroll')
    const above = mk('div', '', 100, root)
    above.setAttribute('data-ah', '')
    const lane = mk('div', 'aidlc-lane', HEAD + 2 * ROW + 6, root)
    lane.setAttribute('data-flip', 'lane:t:41')
    const head = mk('button', 'aidlc-lane-h', HEAD, lane)
    const agents = mk('div', 'aidlc-agents', 2 * ROW, lane)
    const rows = [mk('button', 'aidlc-arow', ROW, agents), mk('button', 'aidlc-arow', ROW, agents)]
    const f = frames()
    const engine = new MotionEngine({ frames: f.host, reduced: () => reduced })
    engine.arm()
    /** The block above the lane starts to glide taller (a render changed it): layout motion is in flight. */
    const grow = (): void => { const B = engine.snap(root); heights.set(above, 300); engine.settle(root, B) }
    /** The scrollbar takes its width: the status word wraps, the header (and so the lane) is one line taller. */
    const wrap = (): void => { heights.set(head, WRAPPED); heights.set(lane, WRAPPED + 2 * ROW + 6) }
    /** The scrollbar goes: the status word is back beside the rail, the header (and so the lane) is one line shorter. */
    const unwrap = (): void => { heights.set(head, HEAD); heights.set(lane, HEAD + 2 * ROW + 6) }
    const done = (): void => { engine.dispose(); root.remove() }
    return { root, above, lane, head, rows, f, engine, grow, wrap, unwrap, done }
  }
  type Column = ReturnType<typeof column>

  /**
   * Steps frames until none is booked; the header only grows (`dir` 1) or only shrinks (`dir` -1), by at
   * most one engine step a frame.
   */
  function toRest(c: Column, ms = 7, dir: 1 | -1 = 1): number {
    let prev = c.head.offsetHeight
    let n = 0
    while (c.f.pending() > 0 && n < 600) {
      c.f.step(ms); n++
      const h = c.head.offsetHeight
      const d = (h - prev) * dir
      assert.ok(d >= -0.01 && d <= STEP, `frame ${String(n)}: the header is drawn ${prev.toFixed(1)} then ${h.toFixed(1)} px`)
      prev = h
    }
    return n
  }

  it('while layout motion is in flight, a header that wraps is drawn at its old height in that frame and glides', () => {
    const c = column()
    try {
      c.grow()
      assert.equal(c.engine.size, 1)
      watchReflow(c.engine, c.lane)
      c.f.step()
      assert.equal(c.head.style.height, '', 'the first frame only reads')
      c.wrap()
      c.f.step()
      const drawn = parseFloat(c.head.style.height)
      assert.ok(drawn >= HEAD && drawn <= HEAD + STEP, `the frame of the wrap draws the header ${String(drawn)} px high, not ${String(WRAPPED)}`)
      assert.equal(c.head.style.overflow, 'hidden')
      assert.equal(c.engine.itemOf(c.head)?.tgt, WRAPPED, 'it glides to its new height')
      // the rows and the lane are not moved by hand: layout carries them under the gliding header
      for (const r of c.rows) assert.equal(r.style.height, '')
      assert.equal(c.lane.style.height, '')
      const n = toRest(c)
      assert.ok(n >= 3, 'the glide takes several frames')
      assert.equal(c.head.style.height, '', 'no motion styles left')
      assert.equal(c.head.style.overflow, '')
      assert.equal(c.head.offsetHeight, WRAPPED)
      assert.equal(c.engine.size, 0)
      assert.equal(c.f.pending(), 0, 'no frame is booked once everything has landed')
    } finally { c.done() }
  })

  it('a header at rest that loses a line with no render (the scrollbar goes) is drawn at its old height in that frame and glides down', () => {
    const c = column()
    try {
      // at rest with its status word wrapped under the rail (the column has its scrollbar)
      c.wrap()
      c.grow()
      assert.equal(c.engine.size, 1)
      watchReflow(c.engine, c.lane)
      c.f.step()
      assert.equal(c.head.style.height, '', 'the first frame only reads')
      assert.equal(c.engine.itemOf(c.head), undefined)
      c.unwrap()
      c.f.step()
      const drawn = parseFloat(c.head.style.height)
      assert.ok(drawn >= WRAPPED - STEP && drawn <= WRAPPED, `the frame of the change draws the header ${String(drawn)} px high, not ${String(HEAD)}`)
      assert.equal(c.head.style.overflow, 'hidden')
      assert.equal(c.engine.itemOf(c.head)?.tgt, HEAD, 'it glides to its new height')
      // the rows and the lane are not moved by hand: layout carries them under the gliding header
      for (const r of c.rows) assert.equal(r.style.height, '')
      assert.equal(c.lane.style.height, '')
      const n = toRest(c, 7, -1)
      assert.ok(n >= 3, 'the glide takes several frames')
      assert.equal(c.head.style.height, '', 'no motion styles left')
      assert.equal(c.head.style.overflow, '')
      assert.equal(c.head.offsetHeight, HEAD)
      for (const r of c.rows) assert.equal(r.style.height, '')
      assert.equal(c.lane.style.height, '')
      assert.equal(c.engine.size, 0)
      assert.equal(c.f.pending(), 0, 'no frame is booked once everything has landed')
    } finally { c.done() }
  })

  it('an agent row that changes height with no render glides the same way; a header the engine already moves is left to it', () => {
    const c = column()
    try {
      // a render made the header taller: the engine glides it (the column settle), the watch leaves it alone
      const B = c.engine.snap(c.root)
      c.wrap()
      c.engine.settle(c.root, B)
      const item = c.engine.itemOf(c.head)
      assert.ok(item, 'the engine glides the header')
      watchReflow(c.engine, c.lane)
      c.f.step()
      assert.equal(c.engine.itemOf(c.head), item, 'the same motion keeps going')
      const row = c.rows[0]!
      heights.set(row, ROW + 17)
      c.f.step()
      const drawn = parseFloat(row.style.height)
      assert.ok(drawn >= ROW && drawn <= ROW + STEP, `the row is drawn ${String(drawn)} px high in the frame it changed`)
      toRest(c)
      assert.equal(row.style.height, '')
      assert.equal(row.offsetHeight, ROW + 17)
      assert.equal(c.head.style.height, '')
      assert.equal(c.head.offsetHeight, WRAPPED)
      assert.equal(c.f.pending(), 0)
    } finally { c.done() }
  })

  it('books no frame while nothing moves or under reduced motion', () => {
    const idle = column()
    try {
      watchReflow(idle.engine, idle.lane)
      assert.equal(idle.f.pending(), 0, 'an idle pane gets no frame')
      watchReflow(idle.engine, null, OPEN_HOLD_MS)
      assert.equal(idle.f.pending(), 0)
    } finally { idle.done() }
    const still = column(true)
    try {
      watchReflow(still.engine, still.lane, OPEN_HOLD_MS)
      assert.equal(still.f.pending(), 0, 'reduced motion: no watch')
    } finally { still.done() }
  })

  it('a folding lane holds the painted width of its header, detail and agents box, and gives their own widths back', () => {
    const c = column()
    try {
      const agents = c.rows[0]!.parentElement!
      const rect = (w: number) => (): DOMRect => ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: w, width: w, height: 0, toJSON: () => ({}) })
      // nothing painted (a hidden pane): nothing is written and there is nothing to undo
      assert.equal(holdWidth(c.lane), undefined)
      assert.equal(holdWidth(null), undefined)
      assert.equal(c.head.style.width, '')
      c.head.getBoundingClientRect = rect(388.5)
      agents.getBoundingClientRect = rect(362.5)
      agents.style.width = '90%'
      const undo = holdWidth(c.lane)
      assert.ok(undo, 'the hold returns its undo')
      assert.equal(c.head.style.width, '388.5px')
      assert.equal(agents.style.width, '362.5px')
      // the rows inside are not written: they follow their box
      for (const r of c.rows) assert.equal(r.style.width, '')
      // the column gets wider: the hold is a fixed px width, so the header cannot re-wrap
      c.head.getBoundingClientRect = rect(403.5)
      assert.equal(c.head.style.width, '388.5px')
      undo()
      assert.equal(c.head.style.width, '', 'the header wraps normally again')
      assert.equal(agents.style.width, '90%', 'an inline width of its own comes back')
    } finally { c.done() }
  })

  it('a lane that opens or closes holds the watch for the detail transition, and the hold always ends', () => {
    const c = column()
    try {
      watchReflow(c.engine, c.lane, OPEN_HOLD_MS)
      assert.equal(c.f.pending(), 1, 'the hold books a frame with nothing in flight')
      c.f.step()
      c.wrap()
      c.f.step()
      assert.equal(c.engine.itemOf(c.head)?.tgt, WRAPPED)
      toRest(c)
      assert.equal(c.head.offsetHeight, WRAPPED)
      assert.equal(c.head.style.height, '')
      assert.equal(c.f.pending(), 0, 'the hold ended')
    } finally { c.done() }
    // a clock that stands still (a test host, a frozen tab clock): the frame cap ends the hold
    const frozen = column()
    try {
      watchReflow(frozen.engine, frozen.lane, OPEN_HOLD_MS)
      let n = 0
      while (frozen.f.pending() > 0 && n < 400) { frozen.f.step(0); n++ }
      assert.equal(frozen.f.pending(), 0, 'the hold ends by its frame cap')
      assert.ok(n <= 130, `the hold ran ${String(n)} frames`)
    } finally { frozen.done() }
  })
})
