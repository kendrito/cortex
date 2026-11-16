/**
 * The client wiring in a DOM (jsdom): the tab body mounts the pane on the real source (projection plus
 * fetched body) and follows the dock strip's full-screen flag; the campaign block shows the per-pair label
 * of F.5 item 2 ("C++ to Rust full loop not live-verified") when the pair is not live-verified; the tab chip, the header badge
 * and the session row dot; the Plugins card with the new settings and the kit line; the dev scenario
 * switch; and `apply` registering exactly the seats of MASTER-PLAN A.7, with no composer chip.
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, useSyncExternalStore, type ReactElement } from 'react'
import type { AidlcBody as AidlcBodyData, AidlcLive, NowCard, PaneInput } from '../../src/contract/index.js'
import { IN_FLIGHT_MS } from '../../src/pane/components/shell/actions.js'
import { CHIP, NOW, NOW_CARDS, SHELL } from '../../src/pane/model/index.js'
import { chipState, type DevSource } from '../../src/pane/dev/index.js'
import { AidlcBody, AUTO_FULLSCREEN_PX, LEAVE_FULLSCREEN_EVENT, wantsDevScenario } from '../../src/client/Body.js'
import { AidlcCard, readKit, SETTING_DEFAULTS } from '../../src/client/Card.js'
import { AUTO_START, DEFAULT_SETTINGS, MODES, PROFILES } from '../../src/host/settings.js'
import { CARD, CLIENT, RENDER_FAILED } from '../../src/client/strings.js'
import { BodySource } from '../../src/client/source.js'
import { PaneBoundary } from '../../src/client/Boundary.js'
import { AidlcBadge, AidlcRowDot, AidlcTitle, runStateOf, type RowListState } from '../../src/client/chrome.js'
import type { ClientCtx, ListState, SettingsScope } from '../../src/client/ctx.js'
import { createDevPane } from '../../src/client/dev-entry.js'
import type { ClientFace, DevModule, DevPane, SessionSeatProps, TabInfo } from '../../src/client/face.js'
import { apply, inject, TAB_ID, TAB_KIND } from '../../src/client/index.js'
import { FeedRegistry, UNHELD_GRACE_MS } from '../../src/client/registry.js'
import { ScriptedPanes } from '../../src/client/scripted.js'
import { useFeedState, useHeldFeed, usePushLive } from '../../src/client/hooks.js'
import { chipFor } from '../../src/client/chip.js'
import type { SessionFeed } from '../../src/client/feed.js'
import { Box, EMPTY_LIST, FakeFetch, FakeFrames, FakeTimers, fullResponse, json, settle, snapshotAt, split } from './helpers.js'

after(() => { env.cleanup() })

const general = split(snapshotAt('scn=general&at=24'))

function harness(opts: { body?: typeof general; settings?: Record<string, unknown>; defer?: (fn: () => void, ms: number) => unknown; cancel?: (handle: unknown) => void } = {}) {
  const data = opts.body ?? general
  const fetch = new FakeFetch()
  fetch.handler = r => (r.url.startsWith('/api/aidlc/kit') ? json({ ok: true, version: 'aidlc 0.2.0', source: 'bundled', root: '/c/kit', python: '3.12.4' }) : r.method === 'POST' ? json({ ok: true, rev: 1 }) : json(fullResponse(data.body)))
  const frames = new FakeFrames()
  const timers = new FakeTimers()
  const list = new Box<ListState>(EMPTY_LIST)
  const registry = new FeedRegistry(id => ({ sessionId: id, fetch: fetch.fetch, list, timers, frame: frames.frame }), opts.defer, opts.cancel)
  const calls: string[] = []
  // what the host answers to a leave-full-screen request (false: a floated tab or no target, nothing toggled)
  const leave = { ok: true }
  const settings = new Box<{ status: string; value?: Record<string, unknown>; writable?: boolean; revision?: number }>({ status: 'ready', value: opts.settings ?? {}, writable: true, revision: 1 })
  const mutations: unknown[] = []
  const scope: SettingsScope = { getSnapshot: () => settings.getSnapshot(), subscribe: fn => settings.subscribe(fn), mutate: async (ops) => { mutations.push(ops); return true } }
  const client: ClientFace = {
    registry, fetch: fetch.fetch, execute: async (_s, line) => { calls.push(line); return null },
    openPane: () => { calls.push('openPane') }, openSession: id => { calls.push(`session ${id}`) }, openResource: a => { calls.push(`open ${a}`) },
    leaveFullscreen: () => { calls.push('leave'); return leave.ok }, cwd: () => undefined, settings: () => scope, loadDev: null,
    scripted: new ScriptedPanes(),
  }
  const projections = new Box<Record<string, unknown>>({ aidlc: data.live })
  const tab = new Box<TabInfo>({ sidebar: { fullscreen: false }, tab: { visible: true } })
  const props: SessionSeatProps = {
    sessionId: 's1', client,
    useProjection: (key: string) => useSyncExternalStore(fn => projections.subscribe(fn), () => projections.getSnapshot()[key]),
    useSession: (select) => select({ running: true }),
    useSessions: (select) => select({ byId: { s1: { displayTitle: 'Billing export' } } }),
    useTabInfo: () => useSyncExternalStore(fn => tab.subscribe(fn), () => tab.getSnapshot()),
  }
  return { fetch, frames, timers, list, registry, client, calls, leave, projections, tab, props, mutations, settings }
}

async function mount(el: ReactElement) {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(el) })
  return {
    host,
    render: async (next: ReactElement) => { await act(async () => { root.render(next) }) },
    unmount: async () => { await act(async () => { root.unmount() }); host.remove() },
  }
}

/** Let the fetch answer and run the frame, inside act. */
async function pump(h: ReturnType<typeof harness>): Promise<void> {
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); h.frames.flush() })
}

/** Type into a controlled input the way React sees a person typing. */
function typeInto(el: HTMLInputElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(env.window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, text)
  el.dispatchEvent(new env.window.Event('input', { bubbles: true }))
}

/** Collect console errors and warnings (React reports render loops and late updates there). */
function captureConsole(): { lines: string[]; restore(): void } {
  const lines: string[] = []
  const error = console.error
  const warn = console.warn
  console.error = (...a: unknown[]) => { lines.push(`error: ${a.map(String).join(' ')}`) }
  console.warn = (...a: unknown[]) => { lines.push(`warn: ${a.map(String).join(' ')}`) }
  return { lines, restore: () => { console.error = error; console.warn = warn } }
}

describe('the tab body', () => {
  it('mounts the pane on the real source and follows the full-screen flag', async () => {
    const h = harness()
    const m = await mount(<AidlcBody {...h.props} />)
    await pump(h)
    const root = m.host.querySelector('.aidlc-root')
    assert.ok(root, 'the pane is mounted')
    assert.equal(root.getAttribute('data-screen'), 'pane')
    assert.equal(h.fetch.sinces()[0], -1)
    const docked = root.getAttribute('data-layout')
    await act(async () => { h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } }) })
    await pump(h)
    assert.notEqual(m.host.querySelector('.aidlc-root')!.getAttribute('data-layout'), docked, 'full screen from the dock strip')
    assert.equal(m.host.querySelector('[data-conversation-region]'), null, 'no conversation factory is mounted')
    await m.unmount()
    h.registry.dispose()
  })

  it("the pane's leave-full-screen request leaves through the strip toggle and focuses it, only in chosen full screen (P6-5)", async () => {
    const h = harness()
    h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } })
    const leaves = (): number => h.calls.filter(c => c === 'leave').length
    const m = await mount(
      <div data-sidebar-right-panel="fullscreen">
        <button type="button" data-sidebar-right-mode="push">strip</button>
        <AidlcBody {...h.props} />
      </div>,
    )
    // the pane sends the event on its root without bubbling: the body hears it in the capture phase
    const send = async (): Promise<void> => {
      const root = m.host.querySelector('.aidlc-root')
      assert.ok(root, 'the pane is mounted')
      await act(async () => { root.dispatchEvent(new env.window.CustomEvent(LEAVE_FULLSCREEN_EVENT)) })
    }
    await pump(h)
    const toggle = m.host.querySelector<HTMLButtonElement>('[data-sidebar-right-mode]')
    assert.ok(toggle)
    await send()
    assert.equal(leaves(), 1, 'full screen is left through the client door')
    assert.equal(env.window.document.activeElement, toggle, 'the focus goes to the strip toggle, as in the mockup')
    // docked: nothing to leave (the host toggle would enter full screen instead)
    await act(async () => { h.tab.set({ sidebar: { fullscreen: false }, tab: { visible: true } }) })
    await pump(h)
    await send()
    assert.equal(leaves(), 1, 'never while docked')
    // a narrow window: the host shows full screen by itself and its toggle would close the panel
    await act(async () => { h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } }) })
    await pump(h)
    const w = env.window as unknown as { innerWidth: number }
    const saved = Object.getOwnPropertyDescriptor(w, 'innerWidth')
    Object.defineProperty(w, 'innerWidth', { value: AUTO_FULLSCREEN_PX - 1, configurable: true, writable: true })
    try { await send() } finally {
      if (saved) Object.defineProperty(w, 'innerWidth', saved); else delete (w as { innerWidth?: number }).innerWidth
    }
    assert.equal(leaves(), 1, 'never under the automatic full-screen width')
    await send()
    assert.equal(leaves(), 2, 'chosen full screen again: it leaves')
    await m.unmount()
    h.registry.dispose()
  })

  it('a projection tick fetches the patch and the pane follows', async () => {
    const h = harness()
    const m = await mount(<AidlcBody {...h.props} />)
    await pump(h)
    const n = h.fetch.requests.length
    const next: AidlcLive = { ...general.live, rev: general.live.rev + 1 }
    h.fetch.handler = () => json({ epoch: 'e1', rev: next.rev, full: null, patches: [{ v: 1, rev: next.rev, base: general.body.rev, at: general.body.at, set: { done_count: general.body.done_count } }] })
    await act(async () => { h.projections.set({ aidlc: next }) })
    await pump(h)
    assert.equal(h.fetch.requests.length, n + 1)
    assert.equal(h.fetch.sinces().at(-1), general.body.rev)
    await m.unmount()
    h.registry.dispose()
  })

  it('shows the per-pair label "C++ to Rust full loop not live-verified" for a pair that is not live-verified (F.5 item 2)', async () => {
    const t = split(snapshotAt('scn=translation&at=30'))
    const camp = t.body.campaign
    assert.ok(camp, 'the scenario has a campaign block')
    const body = { ...t.body, campaign: { ...camp, live_verified: false } }
    const h = harness({ body: { body, live: t.live } })
    try {
      const m = await mount(<AidlcBody {...h.props} />)
      try {
        await pump(h)
        // written out on purpose, not computed from src/campaign/live-label.ts: the words the pane, docs and release note share
        assert.ok((m.host.textContent ?? '').includes('C++ to Rust full loop not live-verified'), 'the per-pair label is shown')
      } finally {
        await m.unmount()
      }
    } finally {
      h.registry.dispose()
    }
  })
})

describe("Escape leaves full screen end to end: the pane's Escape order, then the host strip (P6-5)", () => {
  /**
   * The real body inside a fake host panel with its strip toggle, docked first and then put in full screen.
   * `wide`: the root reports a 1440 px width (jsdom lays nothing out), so the pane, which measures itself when
   * the mode flips, draws the wide full-screen layout, where a click selects (narrow full screen uses lanes).
   */
  async function fullBody(opts: { wide?: boolean; leaveOk?: boolean } = {}) {
    const h = harness()
    h.leave.ok = opts.leaveOk ?? true
    const m = await mount(
      <div data-sidebar-right-panel="fullscreen">
        <button type="button" data-sidebar-right-mode="push">strip</button>
        <AidlcBody {...h.props} />
      </div>,
    )
    await pump(h)
    const root = m.host.querySelector<HTMLElement>('.aidlc-root')
    assert.ok(root, 'the pane is mounted')
    if (opts.wide === true) Object.defineProperty(root, 'clientWidth', { value: 1440, configurable: true })
    await act(async () => { h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } }) })
    await pump(h)
    assert.equal(m.host.querySelector('.aidlc-root'), root, 'the same pane root in full screen')
    const toggle = m.host.querySelector<HTMLButtonElement>('[data-sidebar-right-mode]')
    assert.ok(toggle)
    const leaves = (): number => h.calls.filter(c => c === 'leave').length
    const escape = async (on: Element): Promise<void> => {
      await act(async () => { on.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
      await pump(h)
    }
    /** A control placed in the pane root (removed again before the unmount). */
    const place = <K extends 'input' | 'button'>(tag: K): HTMLElementTagNameMap[K] => {
      const el = env.window.document.createElement(tag)
      if (el instanceof env.window.HTMLInputElement) el.type = 'text'
      root.appendChild(el)
      el.focus()
      return el
    }
    const done = async (): Promise<void> => { await m.unmount(); h.registry.dispose() }
    return { h, m, root, toggle, leaves, escape, place, done }
  }

  it("with nothing open and focus outside a text field, one Escape leaves once and focuses the strip toggle", async () => {
    const b = await fullBody()
    try {
      assert.notEqual(env.window.document.activeElement, b.toggle)
      await b.escape(b.root)
      assert.equal(b.leaves(), 1, 'exactly one leave')
      assert.equal(env.window.document.activeElement, b.toggle, 'the focus goes to the strip toggle, as in the mockup')
    } finally { await b.done() }
  })

  it("Escape in a text field inside the pane never leaves full screen", async () => {
    const b = await fullBody()
    try {
      const field = b.place('input')
      assert.equal(env.window.document.activeElement, field)
      await b.escape(field)
      assert.equal(b.leaves(), 0, 'no leave from a text field')
      assert.equal(env.window.document.activeElement, field, 'the focus stays in the field')
      field.remove()
    } finally { await b.done() }
  })

  it("with a selection set, the first Escape clears it and the second leaves", async () => {
    const b = await fullBody({ wide: true })
    try {
      assert.equal(b.root.getAttribute('data-layout'), 'wide', 'the wide layout, where a click selects')
      const opener = b.root.querySelector<HTMLElement>('[data-aidlc-id="r-main"] [data-open], [data-aidlc-id="r-main"] button.aidlc-mn[data-sel]')
      assert.ok(opener, 'something on the plan or the map to select')
      await act(async () => { opener.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) })
      await pump(b.h)
      await b.escape(b.root)
      assert.equal(b.leaves(), 0, 'the first Escape clears the selection and leaves nothing')
      await b.escape(b.root)
      assert.equal(b.leaves(), 1, 'the second Escape leaves full screen')
      assert.equal(env.window.document.activeElement, b.toggle)
    } finally { await b.done() }
  })

  it("when the host toggles nothing (a floated tab, no target), the focus does not move", async () => {
    const b = await fullBody({ leaveOk: false })
    try {
      const own = b.place('button')
      assert.equal(env.window.document.activeElement, own)
      await b.escape(own)
      assert.equal(b.leaves(), 1, 'the body asked the host once')
      assert.equal(env.window.document.activeElement, own, 'the focus stays where the person is working')
      own.remove()
    } finally { await b.done() }
  })
})

describe('Continue and Raise the limit from the Now card (A.3 steps 2 and 11, B24 #7358)', () => {
  const paused = split(snapshotAt('scn=paused'))
  const pausedNow = paused.body.now
  /** The paused card as the host writes it when the conversation itself is continuable (A11 `errorCard`). */
  const continuable: NowCard | null = pausedNow === null ? null : {
    ...pausedNow,
    actions: [
      { id: 'continue', label: 'Continue', primary: true },
      { id: 'resume', label: 'Resume', primary: false },
      { id: 'show-error', label: 'Show the error', primary: false },
    ],
  }
  const resumes = (h: ReturnType<typeof harness>) => h.fetch.requests.filter(r => r.method === 'POST' && r.url.endsWith('/run/resume'))
  const button = (host: HTMLElement, act: string): HTMLButtonElement => {
    const b = host.querySelector<HTMLButtonElement>(`.aidlc-root [data-act="${act}"]`)
    assert.ok(b, `the Now card shows [data-act="${act}"]`)
    return b
  }

  it("Continue posts the conversationContinuation seq of the Session; a double click posts once", async () => {
    assert.ok(continuable, 'the paused scenario has a Now card')
    const h = harness({ body: { body: { ...paused.body, now: continuable }, live: paused.live } })
    h.projections.set({ aidlc: paused.live, conversationContinuation: 812 })
    const m = await mount(<AidlcBody {...h.props} />)
    await pump(h)
    const btn = button(m.host, 'continue')
    h.fetch.hold()
    await act(async () => { btn.click(); btn.click() })
    h.fetch.release()
    await pump(h)
    assert.deepEqual(resumes(h).map(r => r.body), [{ session: 's1', continue: true, raiseLimit: false, continuation: 812 }])
    // the main chat continued that turn meanwhile: the projection moves on and the feed follows it live
    const feed = h.registry.get('s1')
    assert.equal(feed.continuation, 812)
    await act(async () => { h.projections.set({ aidlc: paused.live, conversationContinuation: null }) })
    assert.equal(feed.continuation, null)
    await act(async () => { h.projections.set({ aidlc: paused.live, conversationContinuation: 905 }) })
    assert.equal(feed.continuation, 905)
    await m.unmount()
    h.registry.dispose()
  })

  it('a real double click (no held fetch) posts once: the second click lands after the answer, before the snapshot at its rev', async () => {
    assert.ok(continuable, 'the paused scenario has a Now card')
    const R = paused.body.rev + 1
    let body: AidlcBodyData = { ...paused.body, now: continuable }
    let answer = R
    const h = harness({ body: { body, live: paused.live } })
    const base = h.fetch.handler
    // the local host answers at once (no hold): the answer settles before the second click comes
    h.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: answer }) : r.url.includes('/snapshot?') ? json(fullResponse(body)) : base(r))
    h.projections.set({ aidlc: paused.live, conversationContinuation: 812 })
    const m = await mount(<AidlcBody {...h.props} />)
    await pump(h)
    const feed = h.registry.get('s1')
    const click = async (): Promise<void> => { await act(async () => { button(m.host, 'continue').click() }); await pump(h) }
    await click()
    assert.equal(resumes(h).length, 1, 'the first click posts')
    assert.equal(feed.get().snapshot?.rev, paused.body.rev, 'no snapshot at the answered rev yet')
    await click()
    assert.deepEqual(resumes(h).map(r => r.body), [{ session: 's1', continue: true, raiseLimit: false, continuation: 812 }], 'the second click of the double click posts nothing')
    // the snapshot at rev R arrives (the host tick and its read): a new click posts again
    body = { ...body, rev: R }
    await act(async () => { h.projections.set({ aidlc: { ...paused.live, rev: R }, conversationContinuation: 812 }) })
    await pump(h)
    assert.equal(feed.get().snapshot?.rev, R)
    await click()
    assert.equal(resumes(h).length, 2, 'after the snapshot at rev R a click posts again')
    // that one is answered at a rev no snapshot reaches: the window ends IN_FLIGHT_MS after the answer
    answer = R + 1
    await click()
    assert.equal(resumes(h).length, 3)
    await click()
    assert.equal(resumes(h).length, 3, 'inside the window')
    await act(async () => { h.timers.advance(IN_FLIGHT_MS) })
    // the pane holds its own in-flight rule on the wall clock (A.5 item 5): move that clock past the limit as
    // well and let the pane draw once, so the click reaches the action layer whose window is under test
    const wall = Date.now
    Date.now = () => wall() + IN_FLIGHT_MS
    try {
      await act(async () => { h.tab.set({ sidebar: { fullscreen: false }, tab: { visible: false } }) })
      await act(async () => { h.tab.set({ sidebar: { fullscreen: false }, tab: { visible: true } }) })
      await pump(h)
      await click()
    } finally { Date.now = wall }
    assert.equal(resumes(h).length, 4, 'IN_FLIGHT_MS passed: a click posts again')
    await m.unmount()
    h.registry.dispose()
  })

  it('Raise the limit and resume posts raiseLimit and no seq', async () => {
    assert.ok(pausedNow, 'the paused scenario has a Now card')
    const limit = NOW_CARDS.roundLimit({ key: 'paused:limit:64', at: pausedNow.at, rounds: 64 })
    const h = harness({ body: { body: { ...paused.body, now: limit }, live: paused.live } })
    h.projections.set({ aidlc: paused.live, conversationContinuation: 812 })
    const m = await mount(<AidlcBody {...h.props} />)
    await pump(h)
    assert.match(m.host.textContent ?? '', /Round limit reached \(64 rounds\)/u)
    const btn = button(m.host, 'raiselimit')
    h.fetch.hold()
    await act(async () => { btn.click(); btn.click() })
    h.fetch.release()
    await pump(h)
    assert.deepEqual(resumes(h).map(r => r.body), [{ session: 's1', continue: false, raiseLimit: true, continuation: null }])
    await m.unmount()
    h.registry.dispose()
  })
})

describe('chip, badge and row dot', () => {
  it('the tab chip reads AIDLC with the live suffix', async () => {
    const h = harness()
    const m = await mount(<AidlcTitle {...h.props} />)
    await pump(h)
    const chip = m.host.querySelector('[data-aidlc-chip]')!
    assert.match(chip.textContent ?? '', /^AIDLC/u)
    assert.match(chip.getAttribute('aria-label') ?? '', /^AIDLC, /u)
    assert.ok(chip.querySelector('.aidlc-tdot.aidlc-on'))
    // declares its natural width to the dock kit (chip-width.spec.ts; requests/A20.md item 27)
    assert.equal(chip.hasAttribute('data-dockkit-tab-fit'), true)
    await m.unmount()
    h.registry.dispose()
  })

  it('the badge shows only once AIDLC is engaged, and opens the pane', async () => {
    const h = harness()
    h.projections.set({ aidlc: { ...general.live, active: false, run: null, detect: null } })
    const m = await mount(<AidlcBadge {...h.props} />)
    assert.equal(m.host.querySelector('[data-testid="aidlc-badge"]'), null)
    await act(async () => { h.projections.set({ aidlc: general.live }) })
    await pump(h)
    const badge = m.host.querySelector<HTMLButtonElement>('[data-testid="aidlc-badge"]')!
    assert.ok(badge)
    await act(async () => { badge.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(h.calls, ['openPane'])
    await m.unmount()
    h.registry.dispose()
  })

  it('the session row dot shows the run state of a listed Session', async () => {
    const h = harness()
    const rows = { projectionsBySession: { s1: { values: { aidlc: { run: { state: 'waiting_human' } } } }, s2: { values: { aidlc: { run: { state: 'finished' } } } } } }
    const m1 = await mount(<AidlcRowDot sessionId="s1" client={h.client} useSessions={select => select(rows)} />)
    const dot = m1.host.querySelector('[data-aidlc-run]')!
    assert.equal(dot.getAttribute('aria-label'), 'AIDLC run needs you')
    assert.ok(dot.querySelector('.aidlc-tdot.aidlc-wait'))
    const m2 = await mount(<AidlcRowDot sessionId="s2" client={h.client} useSessions={select => select(rows)} />)
    assert.equal(m2.host.querySelector('[data-aidlc-run]'), null, 'a finished run draws no dot')
    const unopened = { ...rows, byId: { s3: { projectionValues: { aidlcRun: { state: 'paused' } } } } }
    const m3 = await mount(<AidlcRowDot sessionId="s3" client={h.client} useSessions={select => select(unopened)} />)
    assert.equal(m3.host.querySelector('[data-aidlc-run]')?.getAttribute('aria-label'), 'AIDLC run paused', 'an unopened Session from its summary value')
    await m1.unmount(); await m2.unmount(); await m3.unmount()
    h.registry.dispose()
  })

  it('a cold row shows the paused dot for a stored running or held run, a live row keeps its state', () => {
    const list = (row: Record<string, unknown>): RowListState => ({ projectionsBySession: {}, byId: { s1: row } })
    const run = (state: string): Record<string, unknown> => ({ projectionValues: { aidlcRun: { state } } })
    for (const state of ['running', 'held']) {
      assert.equal(runStateOf(list({ ...run(state), running: false, agentAvailable: false }), 's1'), 'paused', `cold ${state}`)
      assert.equal(runStateOf(list(run(state)), 's1'), 'paused', `${state} with no agent fields`)
      assert.equal(runStateOf(list({ ...run(state), running: false, agentAvailable: true }), 's1'), state, `available ${state}`)
      assert.equal(runStateOf(list({ ...run(state), running: true, agentAvailable: true }), 's1'), state, `working ${state}`)
    }
    for (const state of ['waiting_human', 'paused', 'failed', 'finished']) {
      assert.equal(runStateOf(list({ ...run(state), running: false, agentAvailable: false }), 's1'), state, `cold ${state} is kept`)
    }
    assert.equal(runStateOf(list({ running: false, agentAvailable: false }), 's1'), null, 'no run, no dot')
    const opened: RowListState = { projectionsBySession: { s1: { values: { aidlc: { run: { state: 'running' } } } } }, byId: { s1: { ...run('held'), running: false, agentAvailable: false } } }
    assert.equal(runStateOf(opened, 's1'), 'running', 'an opened Session reads the value the client holds')
  })
})

describe('a seat whose feed is swept before it commits', () => {
  // A non-discrete render (keepMounted tab bodies at page load, the auto-open, a transition or a
  // time-sliced render) can let a task queued during render run before the commit. The sweep of a feed
  // nobody holds yet is such a task: here it runs from a sibling rendered after the seats, i.e. after
  // the seats read feed A in render and before their commit takes the hold.
  it('the seats end on a live, undisposed feed that gets setLive and publishes a snapshot', async () => {
    const queued: { fn: () => void; ms: number }[] = []
    const h = harness({ defer: (fn, ms) => { const d = { fn, ms }; queued.push(d); return d }, cancel: () => undefined })
    const seen: SessionFeed[] = []
    function Probe(): ReactElement {
      const feed = useHeldFeed(h.registry, 's1')
      usePushLive(feed, h.props.useProjection)
      const state = useFeedState(feed)
      seen.push(feed)
      return <span data-probe="">{state.snapshot === null ? 'loading' : 'ready'}</span>
    }
    let swept = false
    function SweepBeforeCommit(): null {
      if (!swept) {
        swept = true
        assert.ok(queued.length > 0, 'the render queued a sweep')
        assert.ok(queued.every(q => q.ms === UNHELD_GRACE_MS), 'a feed nobody holds yet gets the long grace')
        for (const q of queued.splice(0)) q.fn()
      }
      return null
    }
    const m = await mount(<><Probe /><AidlcTitle {...h.props} /><SweepBeforeCommit /></>)
    const a = seen[0]!
    assert.equal(a.isDisposed, true, 'the swept feed A is disposed')
    const live = h.registry.get('s1')
    assert.notEqual(live, a, 'the hold landed on a new feed B')
    assert.equal(seen[seen.length - 1], live, 'the seat re-rendered onto feed B')
    await pump(h)
    for (const q of queued.splice(0)) q.fn() // a sweep cancelled by a re-hold does nothing even when it still runs
    assert.equal(h.registry.get('s1'), live, "B is still the Session's feed")
    assert.equal(live.isDisposed, false)
    assert.ok(live.get().snapshot, 'B got setLive and its body, and published a snapshot')
    assert.equal(m.host.querySelector('[data-probe]')?.textContent, 'ready')
    const chip = m.host.querySelector('[data-aidlc-chip]')!
    assert.equal(chip.getAttribute('aria-label'), chipFor(live.get().snapshot, false).aria, 'the real chip follows B')
    assert.ok(chip.querySelector('.aidlc-tdot.aidlc-on'))
    await m.unmount()
    h.registry.dispose()
  })
})

describe('the Plugins card', () => {
  it('shows the new settings, never devScenarios, the kit source line, and checks numbers', async () => {
    const h = harness({ settings: { enabled: true, devScenarios: true, campaignWorkers: 4 } })
    const scope = h.client.settings()!
    const m = await mount(<AidlcCard view="page" scope={scope} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    const text = m.host.textContent ?? ''
    for (const label of ['Enable AIDLC', 'Start', 'Resume runs after a restart', 'Detect translation and refactor campaigns', 'Campaign workers', 'Round limit', 'Kit folder', 'Python']) assert.ok(text.includes(label), label)
    // A.8b: profile and mode are the "Default for new repos"; a repo with its own file keeps it
    const group = m.host.querySelector('[data-testid="aidlc-new-repos"]')!
    assert.ok(group, 'the setup defaults are grouped')
    assert.equal(group.querySelector('legend')?.textContent, 'Default for new repos')
    assert.match(group.textContent ?? '', /aidlc\/aidlc\.config\.toml always uses its own settings/u)
    const profile = m.host.querySelector<HTMLSelectElement>('[data-testid="aidlc-profile"]')!
    const mode = m.host.querySelector<HTMLSelectElement>('[data-testid="aidlc-mode"]')!
    assert.ok(group.contains(profile) && group.contains(mode), 'profile and mode sit in the group')
    assert.equal(profile.value, 'minimal', 'Light is the default for new repos')
    assert.equal(mode.value, 'assisted')
    assert.deepEqual(Array.from(profile.options).map(o => o.textContent), ['Light (minimal)', 'Balanced (standard)', 'Strict (full)'])
    assert.deepEqual(Array.from(mode.options).map(o => o.value), ['governance', 'assisted'], 'orchestrated is not offered')
    assert.ok(!/devScenarios|scripted/iu.test(text), 'the hidden setting is not shown')
    assert.equal(m.host.querySelector('[data-testid="aidlc-kit"]')!.textContent, 'Bundled kit 0.2.0')
    assert.equal(m.host.querySelector<HTMLSelectElement>('[data-testid="aidlc-autoStart"]')!.value, 'auto', 'defaults shown')
    // an invalid worker count blocks Save
    const workers = m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-campaignWorkers"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(env.window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(workers, '12')
      workers.dispatchEvent(new env.window.Event('input', { bubbles: true }))
    })
    assert.ok(m.host.querySelector('[role="alert"]'), 'the range is explained')
    const save = Array.from(m.host.querySelectorAll('button')).find(b => b.textContent === 'Save')!
    assert.equal(save.disabled, true)
    // a switch saves at once
    const resume = m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-autoResume"]')!
    await act(async () => { resume.click(); await settle() })
    assert.deepEqual(h.mutations[0], [{ op: 'set', path: ['autoResume'], value: false }])
    await m.unmount()
    h.registry.dispose()
  })

  // The host's real kit answers (A10 runtime.kitCheck): `version` is the kit's `--version` output and
  // `reason` is a contract Reason object.
  const kitLineFor = async (answer: unknown): Promise<string> => {
    const h = harness({ settings: { enabled: true } })
    const base = h.fetch.handler
    h.fetch.handler = r => (r.url.startsWith('/api/aidlc/kit') ? json(answer) : base(r))
    const m = await mount(<AidlcCard view="page" scope={h.client.settings()!} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    const line = m.host.querySelector('[data-testid="aidlc-kit"]')!.textContent ?? ''
    await m.unmount()
    h.registry.dispose()
    return line
  }

  it("reads the real host kit answer: a version from the kit's --version output", async () => {
    assert.equal(await kitLineFor({ ok: true, source: 'bundled', version: 'aidlc 0.2.0', root: '/c/kit', python: '3.12.4' }), 'Bundled kit 0.2.0')
  })

  it('reads the real host kit answer: a failure with a Reason object', async () => {
    const message = 'Python 3.11 or newer was not found. Install it, or set the Python setting to its path.'
    assert.equal(await kitLineFor({ ok: false, source: 'bundled', reason: { code: 'python-missing', message } }), `Kit not usable: ${message}`)
  })

  it('a switch saved at once keeps a field edit that is not saved yet', async () => {
    const h = harness({ settings: { enabled: true } })
    const m = await mount(<AidlcCard view="page" scope={h.client.settings()!} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    const rounds = (): HTMLInputElement => m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-maxRounds"]')!
    await act(async () => { typeInto(rounds(), '1000') })
    const resume = m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-autoResume"]')!
    await act(async () => { resume.click(); await settle() })
    assert.deepEqual(h.mutations, [[{ op: 'set', path: ['autoResume'], value: false }]], 'the switch saved only itself')
    assert.equal(rounds().value, '1000', 'the typed value is still in the field')
    const save = (): HTMLButtonElement => Array.from(m.host.querySelectorAll('button')).find(b => b.textContent === 'Save')!
    assert.equal(save().disabled, false, 'Save stays enabled for the unsaved edit')
    await act(async () => { save().click(); await settle() })
    assert.deepEqual(h.mutations[1], [{ op: 'set', path: ['maxRounds'], value: 1000 }], 'Save writes the kept edit')
    await m.unmount()
    h.registry.dispose()
  })

  it('a field typed again while its save is in flight keeps the newer text', async () => {
    const h = harness({ settings: { enabled: true } })
    const mutations: unknown[] = []
    let finish: (ok: boolean) => void = () => undefined
    const scope: SettingsScope = {
      getSnapshot: () => h.settings.getSnapshot(), subscribe: fn => h.settings.subscribe(fn),
      mutate: ops => { mutations.push(ops); return new Promise<boolean>(resolve => { finish = resolve }) },
    }
    const m = await mount(<AidlcCard view="page" scope={scope} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    const rounds = (): HTMLInputElement => m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-maxRounds"]')!
    const save = (): HTMLButtonElement => Array.from(m.host.querySelectorAll('button')).find(b => b.textContent === 'Save' || b.textContent === 'Saving…')!
    await act(async () => { typeInto(rounds(), '1000') })
    await act(async () => { save().click(); await settle() })
    assert.deepEqual(mutations, [[{ op: 'set', path: ['maxRounds'], value: 1000 }]])
    // typed while the save is still waiting on the host
    await act(async () => { typeInto(rounds(), '2000') })
    await act(async () => {
      // the host stores the saved value, then answers
      h.settings.set({ status: 'ready', value: { enabled: true, maxRounds: 1000 }, writable: true, revision: 2 })
      finish(true)
      await settle()
    })
    assert.equal(rounds().value, '2000', 'the newer edit is not thrown away')
    assert.equal(save().textContent, 'Save')
    assert.equal(save().disabled, false, 'Save is enabled for the newer edit')
    await act(async () => { save().click(); await settle() })
    assert.deepEqual(mutations[1], [{ op: 'set', path: ['maxRounds'], value: 2000 }], 'Save writes the newer edit')
    await act(async () => { h.settings.set({ status: 'ready', value: { enabled: true, maxRounds: 2000 }, writable: true, revision: 3 }); finish(true); await settle() })
    assert.equal(rounds().value, '2000')
    assert.equal(save().disabled, true, 'nothing left to save')
    await m.unmount()
    h.registry.dispose()
  })

  it('a stored select value that is no longer offered shows the default the host uses', async () => {
    const h = harness({ settings: { enabled: true, mode: 'orchestrated', autoStart: 'sometimes' } })
    const m = await mount(<AidlcCard view="page" scope={h.client.settings()!} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    const mode = m.host.querySelector<HTMLSelectElement>('[data-testid="aidlc-mode"]')!
    assert.equal(mode.value, 'assisted', 'orchestrated shows as the default the host normalizes it to')
    assert.equal(m.host.querySelector<HTMLSelectElement>('[data-testid="aidlc-autoStart"]')!.value, 'auto')
    const save = Array.from(m.host.querySelectorAll('button')).find(b => b.textContent === 'Save')!
    assert.equal(save.disabled, true, 'the normalized value is not an edit')
    assert.deepEqual(h.mutations, [], 'no mutation on mount')
    await m.unmount()
    h.registry.dispose()
  })

  it('a slow kit read never overwrites the line of a newer one', async () => {
    const h = harness({ settings: { enabled: true } })
    const base = h.fetch.handler
    const answers: ((r: Response) => void)[] = []
    h.fetch.handler = r => (r.url.startsWith('/api/aidlc/kit') ? new Promise<Response>(resolve => { answers.push(resolve) }) : base(r))
    const m = await mount(<AidlcCard view="page" scope={h.client.settings()!} fetch={h.fetch.fetch} />)
    await act(async () => { await settle() })
    assert.equal(answers.length, 1, 'the page-open read is waiting')
    const resume = m.host.querySelector<HTMLInputElement>('[data-testid="aidlc-autoResume"]')!
    await act(async () => { resume.click(); await settle() })
    assert.equal(answers.length, 2, 'the save started a second read')
    const line = (): string | null => m.host.querySelector('[data-testid="aidlc-kit"]')!.textContent
    await act(async () => { answers[1]!(json({ ok: true, source: 'setting', version: 'aidlc 0.3.0', root: '/new/kit' })); await settle() })
    assert.equal(line(), 'Kit 0.3.0 from the Kit folder setting: /new/kit')
    await act(async () => { answers[0]!(json({ ok: true, source: 'bundled', version: 'aidlc 0.2.0', root: '/c/kit' })); await settle() })
    assert.equal(line(), 'Kit 0.3.0 from the Kit folder setting: /new/kit', 'the older answer, arriving last, is dropped')
    // a read still waiting at unmount writes nothing afterwards
    await act(async () => { resume.click(); await settle() })
    assert.equal(answers.length, 3)
    const errors = captureConsole()
    try {
      await m.unmount()
      answers[2]!(json({ ok: true, source: 'bundled', version: 'aidlc 9.9.9' }))
      await settle()
    } finally { errors.restore() }
    assert.deepEqual(errors.lines, [], 'nothing is set after unmount')
    h.registry.dispose()
  })

  it('the card defaults are the host defaults of A.8 (profile and mode as A.8b changed them)', () => {
    assert.equal(SETTING_DEFAULTS.profile, 'minimal')
    assert.equal(SETTING_DEFAULTS.mode, 'assisted')
    for (const k of Object.keys(SETTING_DEFAULTS) as (keyof typeof SETTING_DEFAULTS)[]) {
      assert.equal(SETTING_DEFAULTS[k], DEFAULT_SETTINGS[k], k)
    }
  })

  it('the card offers exactly the choices the host accepts, so an unoffered value means the host default', () => {
    const values = (opts: readonly (readonly [string, string])[]): string[] => opts.map(([v]) => v)
    assert.deepEqual(values(CARD.autoStartOptions), [...AUTO_START], 'autoStart')
    assert.deepEqual(values(CARD.profileOptions), [...PROFILES], 'profile')
    assert.deepEqual(values(CARD.modeOptions), [...MODES], 'mode')
  })
})

describe('a registry disposed while its seats are still mounted', () => {
  it('re-renders stay bounded, start no request and log no React error', async () => {
    const h = harness()
    let renders = 0
    function Probe(): ReactElement {
      const feed = useHeldFeed(h.registry, 's1')
      useFeedState(feed)
      h.props.useProjection('aidlc')
      h.props.useTabInfo!()
      renders++
      return <i data-probe="" />
    }
    const m = await mount(<><AidlcBody {...h.props} /><AidlcTitle {...h.props} /><AidlcBadge {...h.props} /><Probe /></>)
    await pump(h)
    assert.ok(m.host.querySelector('.aidlc-root'), 'the body is mounted')
    assert.ok(m.host.querySelector('[data-testid="aidlc-badge"]'), 'the badge is engaged')
    const requests = h.fetch.requests.length
    const errors = captureConsole()
    try {
      await act(async () => { h.registry.dispose() })
      renders = 0
      for (let i = 1; i <= 2; i++) {
        await act(async () => { h.projections.set({ aidlc: { ...general.live, rev: general.live.rev + i } }) })
        await act(async () => { h.tab.set({ sidebar: { fullscreen: false }, tab: { visible: i % 2 === 0 } }) })
        await pump(h)
      }
      assert.ok(renders > 0, 'the seats re-rendered after the dispose')
      assert.ok(renders < 10, `the render count stays bounded (${String(renders)})`)
      assert.equal(h.fetch.requests.length, requests, 'no new request')
      assert.equal(h.registry.size, 0, 'the disposed registry keeps no feed')
      await m.unmount()
    } finally { errors.restore() }
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })
})

describe('readKit', () => {
  it('strips the kit name from the version and reads both reason shapes', () => {
    assert.equal(readKit({ ok: true, source: 'bundled', version: 'aidlc 0.2.0' }).version, '0.2.0')
    assert.equal(readKit({ ok: true, source: 'bundled', version: 'AIDLC  0.2.0\n' }).version, '0.2.0')
    assert.equal(readKit({ ok: true, source: 'bundled', version: '0.2.0' }).version, '0.2.0', 'a bare version is kept')
    assert.equal(readKit({ ok: true, version: 'aidlc' }).version, 'aidlc', 'no version after the name keeps the text')
    assert.equal(readKit({ ok: false, reason: { code: 'python-missing', message: 'No Python' } }).reason, 'No Python')
    assert.equal(readKit({ ok: false, reason: { code: 'kit-missing' } }).reason, 'kit-missing', 'a Reason without a message falls back to its code')
    assert.equal(readKit({ ok: false, reason: 'plain text' }).reason, 'plain text')
    assert.equal(readKit({ ok: false, error: 'older host' }).reason, 'older host')
    assert.equal(readKit({ ok: false }).reason, null)
    assert.equal(readKit(null).ok, false)
  })
})

describe('dev scenarios (C.4)', () => {
  it('only with the hidden setting, the URL parameter and a chunk loader', () => {
    const h = harness({ settings: { devScenarios: true } })
    assert.equal(wantsDevScenario(h.client, '?aidlcScenario=general'), false, 'no loader in this build')
    const withLoader: ClientFace = { ...h.client, loadDev: async () => ({ createDevPane }) }
    assert.equal(wantsDevScenario(withLoader, '?aidlcScenario=general'), true)
    assert.equal(wantsDevScenario(withLoader, '?x=1'), false)
    const off = harness({ settings: { devScenarios: false } })
    assert.equal(wantsDevScenario({ ...off.client, loadDev: withLoader.loadDev }, '?aidlcScenario=general'), false)
    h.registry.dispose(); off.registry.dispose()
  })

  it("the dev chunk plays the scenario with the tab's host flags", () => {
    const dev = createDevPane('?aidlcScenario=translation&step=8', { fullscreen: true, visible: true, reducedMotion: false }, env.window as unknown as Window)
    assert.equal(dev.source.get().host.fullscreen, true)
    dev.setHost({ fullscreen: false })
    assert.equal(dev.source.get().host.fullscreen, false)
    assert.equal(typeof dev.dev.clock(), 'number')
    // folds and lists activity as the harness does (requests/A04.md items 11 and 15)
    assert.deepEqual(dev.dev.linger, { doneMs: Infinity, failedMs: Infinity })
    const replay = dev.dev.replay?.()
    assert.ok(replay !== undefined && typeof replay.id === 'number' && Array.isArray(replay.frames))
    assert.equal(dev.dev.replay?.(), replay, 'the batch the source holds, not a copy per call')
    assert.equal(dev.dev.ui.layer, null, 'a plain scenario opens no layer')
    dev.dispose()
  })

  it("the settings scenario and layer=settings open the per-repo settings layer, as the harness does", () => {
    const host = { fullscreen: false, visible: true, reducedMotion: false }
    const win = env.window as unknown as Window
    for (const search of ['?aidlcScenario=settings', '?scn=settings', '?aidlcScenario=general&layer=settings']) {
      const dev = createDevPane(search, host, win)
      assert.equal(dev.dev.ui.layer, 'settings', search)
      dev.dispose()
    }
    const plain = createDevPane('?aidlcScenario=general', host, win)
    assert.equal(plain.dev.ui.layer, null)
    plain.dispose()
  })

  it("the app's scripted pane names its own landmark (the tab body is not one)", async () => {
    const h = harness({ settings: { devScenarios: true } })
    const g = globalThis as Record<string, unknown>
    const saved = Object.getOwnPropertyDescriptor(g, 'location')
    Object.defineProperty(g, 'location', { value: { search: '?aidlcScenario=general' }, configurable: true, writable: true })
    const errors = captureConsole()
    let m: Awaited<ReturnType<typeof mount>> | null = null
    try {
      const props: SessionSeatProps = { ...h.props, client: { ...h.client, loadDev: async () => ({ createDevPane }) } }
      m = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      const body = m.host.querySelector('[data-aidlc-dev]')
      assert.ok(body, 'the dev body is mounted')
      const root = body.querySelector('.aidlc-root')
      assert.ok(root, 'the scripted pane is mounted')
      assert.equal(root.getAttribute('role'), 'complementary')
      assert.equal(root.getAttribute('aria-label'), SHELL.paneLabel)
      assert.equal(SHELL.paneLabel, 'AIDLC')
      assert.equal(h.fetch.sinces().length, 0, 'the scripted pane reads nothing from the host')
    } finally {
      if (m !== null) await m.unmount()
      errors.restore()
      if (saved) Object.defineProperty(g, 'location', saved); else delete g.location
      h.registry.dispose()
    }
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })
})

describe("the scripted pane leaves full screen on the pane's request (P6-5)", () => {
  it("the dev body hears the request and leaves through the client door, reading nothing", async () => {
    const h = harness({ settings: { devScenarios: true } })
    h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } })
    const g = globalThis as Record<string, unknown>
    const saved = Object.getOwnPropertyDescriptor(g, 'location')
    Object.defineProperty(g, 'location', { value: { search: '?aidlcScenario=general' }, configurable: true, writable: true })
    const errors = captureConsole()
    let m: Awaited<ReturnType<typeof mount>> | null = null
    try {
      const props: SessionSeatProps = { ...h.props, client: { ...h.client, loadDev: async () => ({ createDevPane }) } }
      m = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      const root = m.host.querySelector('[data-aidlc-dev] .aidlc-root')
      assert.ok(root, 'the scripted pane is mounted')
      await act(async () => { root.dispatchEvent(new env.window.CustomEvent(LEAVE_FULLSCREEN_EVENT)) })
      assert.equal(h.calls.filter(c => c === 'leave').length, 1)
      assert.equal(h.fetch.requests.length, 0, 'nothing is read from the host')
    } finally {
      if (m !== null) await m.unmount()
      errors.restore()
      if (saved) Object.defineProperty(g, 'location', saved); else delete g.location
      h.registry.dispose()
    }
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })
})

describe("a scripted scenario reads nothing from the host (C.4, requests/A23.md items 1f and 26)", () => {
  /** Run `body` with the page URL at `search`, then put the real location back. */
  async function atSearch(search: string, body: () => Promise<void>): Promise<void> {
    const g = globalThis as Record<string, unknown>
    const saved = Object.getOwnPropertyDescriptor(g, 'location')
    Object.defineProperty(g, 'location', { value: { search }, configurable: true, writable: true })
    try { await body() } finally {
      if (saved) Object.defineProperty(g, 'location', saved); else delete g.location
    }
  }

  const chipOf = (host: HTMLElement): { text: string; aria: string | null } => {
    const chip = host.querySelector('[data-aidlc-chip]')
    assert.ok(chip, 'the tab chip is drawn')
    return { text: chip.querySelector('.aidlc-live')?.textContent ?? '', aria: chip.getAttribute('aria-label') }
  }

  it("the tab chip and the header badge read the body's scripted source: no feed, no request", async () => {
    const h = harness({ settings: { devScenarios: true } })
    const client: ClientFace = { ...h.client, loadDev: async () => ({ createDevPane }) }
    const props: SessionSeatProps = { ...h.props, client }
    const errors = captureConsole()
    await atSearch('?aidlcScenario=finished', async () => {
      // the chip and badge mount before the dev chunk has answered: the "Starting" chip, still no feed
      const title = await mount(<AidlcTitle {...props} />)
      const badge = await mount(<AidlcBadge {...props} />)
      assert.equal(chipOf(title.host).text, chipFor(null, false).text)
      const body = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      const entry = client.scripted.get('s1')
      assert.ok(entry !== undefined && entry !== 'failed', 'the body published its scripted pane')
      assert.equal(entry.loadFailed(), false)
      const expected = chipFor(entry.source.get().snapshot, entry.loadFailed())
      assert.notEqual(expected.text, chipFor(null, false).text, 'the scenario has its own chip')
      assert.deepEqual(chipOf(title.host), { text: expected.text, aria: expected.aria }, 'the chip says what the scripted pane says')
      const button = badge.host.querySelector<HTMLButtonElement>('[data-testid="aidlc-badge"]')
      assert.ok(button, 'the badge shows (the Session is engaged)')
      assert.equal(button.getAttribute('aria-label'), CLIENT.badgeAria(expected.text))
      assert.equal(h.fetch.requests.length, 0, 'no /api/aidlc request at all')
      assert.equal(h.registry.size, 0, 'no real feed was made')
      // the body unmounts: its source is withdrawn, the chip goes back to "Starting", still nothing is read
      await body.unmount()
      assert.equal(client.scripted.get('s1'), undefined)
      assert.equal(chipOf(title.host).text, chipFor(null, false).text)
      await title.unmount(); await badge.unmount()
      assert.equal(h.fetch.requests.length, 0)
      assert.equal(h.registry.size, 0)
    }).finally(() => { errors.restore(); h.registry.dispose() })
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })

  it('a dev chunk that cannot load: the body, the chip and the badge fall back to the real feed', async () => {
    const h = harness({ settings: { devScenarios: true } })
    const client: ClientFace = { ...h.client, loadDev: async () => { throw new Error('no chunk') } }
    const props: SessionSeatProps = { ...h.props, client }
    const errors = captureConsole()
    await atSearch('?aidlcScenario=general', async () => {
      const title = await mount(<AidlcTitle {...props} />)
      const body = await mount(<AidlcBody {...props} />)
      await pump(h)
      assert.equal(client.scripted.get('s1'), 'failed')
      assert.ok(body.host.querySelector('.aidlc-root'), 'the real pane')
      assert.equal(h.fetch.sinces()[0], -1, 'the real feed reads the body')
      assert.equal(h.registry.size, 1, 'one feed shared by the body and the chip')
      assert.deepEqual(chipOf(title.host).text, chipFor(h.registry.get('s1').get().snapshot, false).text)
      await body.unmount()
      assert.equal(client.scripted.get('s1'), undefined, 'the failed mark is withdrawn with the body')
      await title.unmount()
    }).finally(() => { errors.restore(); h.registry.dispose() })
    assert.deepEqual(errors.lines.filter(l => !l.includes('the scripted scenario could not be loaded')), [], 'only the expected warning')
  })

  it('without the hidden setting the URL parameter changes nothing: the chip reads the real feed', async () => {
    const h = harness({ settings: { devScenarios: false } })
    const client: ClientFace = { ...h.client, loadDev: async () => ({ createDevPane }) }
    await atSearch('?aidlcScenario=general', async () => {
      const title = await mount(<AidlcTitle {...h.props} client={client} />)
      await pump(h)
      assert.equal(h.fetch.sinces()[0], -1)
      assert.equal(client.scripted.size, 0)
      await title.unmount()
    }).finally(() => { h.registry.dispose() })
  })

  /** A dev chunk on a fake clock that hands every pane it makes to the test. */
  function devModule(clock: FakeTimers, made: DevPane[]): DevModule {
    return {
      createDevPane: (search, host, win) => {
        const pane = createDevPane(search, host, win, clock)
        made.push(pane)
        return pane
      },
    }
  }

  const dotOf = (el: Element | null): string[] => (el?.querySelector('.aidlc-tdot')?.className ?? '').split(' ')

  it("loading: the chip and the badge read Starting, Kit problem once the 4 s mark fires, then Starting again after Retry", async () => {
    const h = harness({ settings: { devScenarios: true } })
    const clock = new FakeTimers()
    const made: DevPane[] = []
    const mod = devModule(clock, made)
    const client: ClientFace = { ...h.client, loadDev: async () => mod }
    const props: SessionSeatProps = { ...h.props, client }
    const errors = captureConsole()
    await atSearch('?aidlcScenario=loading', async () => {
      const title = await mount(<AidlcTitle {...props} />)
      const badge = await mount(<AidlcBadge {...props} />)
      const body = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      const pane = made[0]
      assert.ok(pane !== undefined && made.length === 1, 'the dev chunk made one scripted pane')
      assert.equal(client.scripted.get('s1'), pane, 'the body published it')
      const player = (pane.source as DevSource).player
      const button = (): Element => {
        const b = badge.host.querySelector('[data-testid="aidlc-badge"]')
        assert.ok(b, 'the badge shows (the Session is engaged)')
        return b
      }
      const check = (tone: string, text: string, why: string): void => {
        assert.deepEqual(chipOf(title.host), { text, aria: `AIDLC, ${text}` }, why)
        assert.ok(dotOf(title.host.querySelector('[data-aidlc-chip]')).includes(`aidlc-${tone}`), `${why}: chip dot ${tone}`)
        assert.equal(button().getAttribute('aria-label'), CLIENT.badgeAria(text), `${why}: badge`)
        assert.ok(dotOf(button()).includes(`aidlc-${tone}`), `${why}: badge dot ${tone}`)
        assert.deepEqual(chipState(player), [tone, text], `${why}: the mockup chipState says the same`)
      }
      check('run', CHIP.starting, 'the first load is pending')
      await act(async () => { clock.advance(3999) })
      check('run', CHIP.starting, 'just before the 4 s mark')
      await act(async () => { clock.advance(1) })
      assert.equal(pane.loadFailed(), true)
      check('bad', CHIP.kitProblem, 'the 4 s mark fired: the first load failed')
      // Retry (the Now card's button calls retryKit): the load starts again with the same input
      const retry: { done: Promise<unknown> | null } = { done: null }
      await act(async () => { retry.done = pane.actions.retryKit() })
      assert.equal(pane.loadFailed(), false)
      check('run', CHIP.starting, 'after Retry')
      // still loading 1.2 s later: the run starts, and the chip and the badge follow it
      await act(async () => { clock.advance(1200); await settle() })
      await act(async () => { await retry.done })
      const snap = pane.source.get().snapshot
      assert.ok(snap !== null, 'the run started')
      const run = chipFor(snap, pane.loadFailed())
      assert.notEqual(run.text, CHIP.starting)
      assert.deepEqual(chipOf(title.host), { text: run.text, aria: run.aria }, 'the chip follows the started run')
      assert.equal(button().getAttribute('aria-label'), CLIENT.badgeAria(run.text))
      await body.unmount(); await title.unmount(); await badge.unmount()
      assert.equal(h.fetch.requests.length, 0, 'no /api/aidlc request at all')
      assert.equal(h.registry.size, 0, 'no real feed was made')
    }).finally(() => { errors.restore(); h.registry.dispose() })
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })

  it("the chip and the badge follow the scripted steps live, not one static snapshot", async () => {
    const h = harness({ settings: { devScenarios: true } })
    const clock = new FakeTimers()
    const made: DevPane[] = []
    const mod = devModule(clock, made)
    const client: ClientFace = { ...h.client, loadDev: async () => mod }
    const props: SessionSeatProps = { ...h.props, client }
    const errors = captureConsole()
    await atSearch('?aidlcScenario=general', async () => {
      const title = await mount(<AidlcTitle {...props} />)
      const badge = await mount(<AidlcBadge {...props} />)
      const body = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      const pane = made[0]
      assert.ok(pane !== undefined, 'the dev chunk made the scripted pane')
      const seen: string[] = []
      for (let i = 0; i < 160 && seen.length < 3; i++) {
        await act(async () => { clock.advance(500); await settle(1) })
        const want = chipFor(pane.source.get().snapshot, pane.loadFailed())
        assert.deepEqual(chipOf(title.host), { text: want.text, aria: want.aria }, `the chip after ${String((i + 1) * 500)} ms`)
        const b = badge.host.querySelector('[data-testid="aidlc-badge"]')
        assert.ok(b, 'the badge shows')
        assert.equal(b.getAttribute('aria-label'), CLIENT.badgeAria(want.text))
        assert.ok(dotOf(b).includes(`aidlc-${String(want.dot)}`), 'the badge mirrors the chip dot')
        if (seen[seen.length - 1] !== want.text) seen.push(want.text)
      }
      assert.ok(seen.length >= 2, `the chip changed with the scripted steps (${seen.join(' > ')})`)
      await body.unmount(); await title.unmount(); await badge.unmount()
      assert.equal(h.fetch.requests.length, 0, 'no /api/aidlc request at all')
      assert.equal(h.registry.size, 0)
    }).finally(() => { errors.restore(); h.registry.dispose() })
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })

  it("a new Session starts from no pane: the old disposed pane is never drawn while the new chunk loads", async () => {
    const h = harness({ settings: { devScenarios: true } })
    const clock = new FakeTimers()
    const made: DevPane[] = []
    const mod = devModule(clock, made)
    const loads: (() => void)[] = []
    const client: ClientFace = { ...h.client, loadDev: () => new Promise<DevModule>(resolve => { loads.push(() => { resolve(mod) }) }) }
    const props: SessionSeatProps = { ...h.props, client }
    const errors = captureConsole()
    await atSearch('?aidlcScenario=general', async () => {
      const m = await mount(<AidlcBody {...props} />)
      assert.equal(loads.length, 1)
      await act(async () => { loads[0]!(); await settle() })
      const first = made[0]
      assert.ok(first !== undefined)
      let disposed = 0
      const dispose = first.dispose
      first.dispose = () => { disposed++; dispose() }
      assert.ok(m.host.querySelector('[data-aidlc-session="s1"] .aidlc-root'), 'the scripted pane of s1')
      assert.equal(client.scripted.get('s1'), first)
      // the tab moves to another Session: no pane until its own chunk promise resolves
      await m.render(<AidlcBody {...props} sessionId="s2" />)
      assert.equal(disposed, 1, 'the old pane is disposed')
      assert.ok(m.host.querySelector('[data-aidlc-session="s2"]'), 'the body of s2')
      assert.equal(m.host.querySelector('.aidlc-root'), null, 'the disposed pane of s1 is not drawn')
      assert.equal(client.scripted.get('s1'), undefined, 'the old pane is withdrawn')
      assert.equal(client.scripted.get('s2'), undefined, 'the chip of s2 reads Starting meanwhile')
      assert.equal(loads.length, 2)
      await act(async () => { loads[1]!(); await settle() })
      const second = made[1]
      assert.ok(second !== undefined && second !== first)
      assert.ok(m.host.querySelector('[data-aidlc-session="s2"] .aidlc-root'), 'the scripted pane of s2')
      assert.equal(client.scripted.get('s2'), second)
      await m.unmount()
      assert.equal(client.scripted.size, 0)
      assert.equal(h.fetch.requests.length, 0)
    }).finally(() => { errors.restore(); h.registry.dispose() })
    assert.deepEqual(errors.lines, [], 'no React error or warning')
  })

  it('the store: a withdraw removes only its own entry, once, and tells the readers', () => {
    const store = new ScriptedPanes()
    let calls = 0
    const off = store.subscribe(() => { calls++ })
    const a = createDevPane('?aidlcScenario=general', { fullscreen: false, visible: true, reducedMotion: false }, env.window as unknown as Window)
    const withdrawA = store.put('s1', a)
    const withdrawB = store.put('s1', 'failed')
    assert.equal(store.get('s1'), 'failed')
    withdrawA()
    assert.equal(store.get('s1'), 'failed', 'an older entry never removes a newer one')
    withdrawB(); withdrawB()
    assert.equal(store.get('s1'), undefined)
    assert.equal(calls, 3, 'two puts and one removal')
    off()
    store.put('s2', 'failed')
    assert.equal(calls, 3, 'an unsubscribed reader is not told')
    a.dispose()
  })
})

describe('a render error never leaves a blank tab (defects H1-11)', () => {
  const FAILED = '[data-aidlc-render-failed]'
  const drawn = (lines: string[]): string[] => lines.filter(l => l.includes('AIDLC: the pane could not be drawn'))

  /**
   * An input the pane cannot draw: reading its snapshot throws, as deriving a body of a shape the model does
   * not know would. The pane takes the input in its frame job and reads it while rendering, so the error is a
   * render error. One object per message, so the store snapshot stays stable.
   */
  function poisoned(input: PaneInput, message: string): PaneInput {
    return Object.defineProperty({ ...input }, 'snapshot', { get: () => { throw new Error(message) }, enumerable: true }) as PaneInput
  }

  /** Make the real source hand out an input that cannot be drawn while `on` is true. */
  function breakSource(): { on: boolean; restore(): void } {
    const proto = BodySource.prototype
    const get = proto.get
    const state = { on: false, restore: () => { proto.get = get } }
    const bad = new WeakMap<BodySource, PaneInput>()
    proto.get = function (this: BodySource) {
      const input = get.call(this)
      if (!state.on) return input
      let b = bad.get(this)
      if (b === undefined) { b = poisoned(input, 'bad body'); bad.set(this, b) }
      return b
    }
    return state
  }

  it('the real body: a source whose get() throws shows the load-failed card, logs once, and Retry mounts the pane and reads the whole body again', async () => {
    const h = harness()
    const broken = breakSource()
    const errors = captureConsole()
    let m: Awaited<ReturnType<typeof mount>> | null = null
    try {
      m = await mount(<AidlcBody {...h.props} />)
      await pump(h)
      assert.equal(m.host.querySelector('.aidlc-root')!.getAttribute('data-screen'), 'pane')
      assert.equal(m.host.querySelector(FAILED), null)

      broken.on = true
      await act(async () => { h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } }) })
      const body = m.host.querySelector('.cortex-aidlc__body')
      assert.ok(body, 'the tab body is still there')
      const failed = body.querySelector(FAILED)
      assert.ok(failed, 'the load-failed state, not an empty tab')
      assert.equal(body.querySelectorAll('.aidlc-root').length, 1, 'only the failed state is drawn')
      assert.equal(failed.getAttribute('role'), 'complementary')
      assert.equal(failed.getAttribute('aria-label'), SHELL.paneLabel)
      const card = failed.querySelector('[data-aidlc-id="r-now"]')
      assert.ok(card, 'the Now card')
      assert.equal(card.getAttribute('data-kind'), 'problem')
      assert.equal(card.querySelector('.aidlc-nc-title')!.textContent, NOW.loadFailedTitle)
      assert.equal(card.querySelector('.aidlc-nc-detail')!.textContent, RENDER_FAILED.detail)
      assert.ok(card.querySelector('.aidlc-nc-needs')!.textContent!.includes(RENDER_FAILED.ask))
      assert.ok(!card.textContent!.includes('bad body'), 'the raw error is never shown')
      const retry = card.querySelector<HTMLButtonElement>('button[data-act="retryload"]')
      assert.ok(retry, 'Retry')
      assert.equal(retry.textContent, NOW.retry)
      assert.equal(card.querySelectorAll('button').length, 1, 'one control')
      assert.equal(drawn(errors.lines).length, 1, 'logged once')
      assert.ok(drawn(errors.lines)[0]!.includes('bad body'), 'the console has the raw error')

      // Retry while it still fails: the card stays, and the failure is logged once more (a new failure)
      const readsBefore = h.fetch.sinces().length
      await act(async () => { m!.host.querySelector<HTMLButtonElement>(`${FAILED} button[data-act="retryload"]`)!.click() })
      await pump(h)
      assert.ok(m.host.querySelector(FAILED), 'still the load-failed state')
      assert.equal(drawn(errors.lines).length, 2)
      assert.equal(h.fetch.sinces().slice(readsBefore).filter(x => x === -1).length, 1, 'Retry read the whole body again')

      // Retry once the body can be drawn: the pane is mounted again
      broken.on = false
      const reads = h.fetch.sinces().length
      await act(async () => { m!.host.querySelector<HTMLButtonElement>(`${FAILED} button[data-act="retryload"]`)!.click() })
      await pump(h)
      assert.equal(m.host.querySelector(FAILED), null, 'the failed state is gone')
      const root = m.host.querySelector('.aidlc-root')
      assert.ok(root, 'the pane is mounted again')
      assert.equal(root.getAttribute('data-screen'), 'pane')
      assert.equal(h.fetch.sinces().slice(reads).filter(x => x === -1).length, 1, 'one whole read per Retry')
      assert.equal(drawn(errors.lines).length, 2, 'nothing more is logged')
    } finally {
      broken.restore()
      if (m !== null) await m.unmount()
      errors.restore()
      h.registry.dispose()
    }
  })

  it('the boundary alone: children that throw show the card; Retry calls onRetry once and mounts the children from nothing', async () => {
    const errors = captureConsole()
    const logs: string[] = []
    let retries = 0
    let fail = true
    let mounts = 0
    function Child(): ReactElement {
      if (fail) throw new Error('boom')
      mounts++
      return <p data-ok="">drawn</p>
    }
    const m = await mount(<PaneBoundary onRetry={() => { retries++ }} log={msg => { logs.push(msg) }}><Child /></PaneBoundary>)
    try {
      assert.ok(m.host.querySelector(FAILED))
      assert.equal(m.host.querySelector('[data-ok]'), null)
      assert.equal(logs.length, 1)
      assert.ok(logs[0]!.startsWith('AIDLC: the pane could not be drawn: boom'))
      assert.equal(env.window.document.activeElement, m.host.querySelector(`${FAILED} button`), 'the focus is on Retry when nothing else holds it')
      fail = false
      await act(async () => { m.host.querySelector<HTMLButtonElement>(`${FAILED} button`)!.click() })
      assert.equal(retries, 1)
      assert.equal(m.host.querySelector(FAILED), null)
      assert.ok(m.host.querySelector('[data-ok]'))
      assert.ok(mounts >= 1)
      assert.equal(logs.length, 1)
    } finally {
      await m.unmount()
      errors.restore()
    }
  })

  it('the scripted body is inside the same boundary and reads nothing on Retry', async () => {
    const h = harness({ settings: { devScenarios: true } })
    const g = globalThis as Record<string, unknown>
    const saved = Object.getOwnPropertyDescriptor(g, 'location')
    Object.defineProperty(g, 'location', { value: { search: '?aidlcScenario=general' }, configurable: true, writable: true })
    const errors = captureConsole()
    let m: Awaited<ReturnType<typeof mount>> | null = null
    let fail = false
    try {
      const made: DevPane[] = []
      const props: SessionSeatProps = {
        ...h.props,
        client: {
          ...h.client,
          loadDev: async () => ({
            createDevPane: (...a: Parameters<DevModule['createDevPane']>) => {
              const pane = createDevPane(...a)
              const get = pane.source.get.bind(pane.source)
              let bad: PaneInput | null = null
              pane.source.get = () => {
                const input = get()
                if (!fail) return input
                bad ??= poisoned(input, 'bad scripted body')
                return bad
              }
              made.push(pane)
              return pane
            },
          }),
        },
      }
      m = await mount(<AidlcBody {...props} />)
      await act(async () => { await settle() })
      assert.ok(m.host.querySelector('[data-aidlc-dev] .aidlc-root[data-screen="pane"]'), 'the scripted pane is mounted')
      fail = true
      await act(async () => { h.tab.set({ sidebar: { fullscreen: true }, tab: { visible: true } }) })
      assert.ok(m.host.querySelector(`[data-aidlc-dev] ${FAILED}`), 'the load-failed state in the dev body')
      fail = false
      await act(async () => { m!.host.querySelector<HTMLButtonElement>(`${FAILED} button`)!.click() })
      await act(async () => { await settle() })
      assert.equal(m.host.querySelector(FAILED), null)
      assert.ok(m.host.querySelector('[data-aidlc-dev] .aidlc-root'), 'the scripted pane is mounted again')
      assert.equal(h.fetch.sinces().length, 0, 'nothing is read from the host')
      assert.equal(made.length, 1)
    } finally {
      if (m !== null) await m.unmount()
      errors.restore()
      if (saved) Object.defineProperty(g, 'location', saved); else delete g.location
      h.registry.dispose()
    }
  })
})

describe('apply', () => {
  function fakeCtx(withOptional: boolean) {
    const tabs: Record<string, unknown>[] = []
    const slots: { name: string; key?: unknown; id?: unknown }[] = []
    const effects: string[] = []
    const ctx: ClientCtx = {
      slots: { inject: (_name, register) => register(), register: (entry) => { slots.push(entry as { name: string }); return () => undefined } },
      remote: { commands: { execute: async () => ({ ok: true, value: { result: { kind: 'success' } } }) } },
      configForms: { get: () => undefined },
      sidebarRight: withOptional ? { openTab: () => undefined, mounted: new Box<string | undefined>(undefined), openTabs: new Box<readonly { sessionId: string; kind: string }[]>([]) } : { openTab: () => undefined },
      sidebarRightTabs: { register: (d) => { tabs.push(d as unknown as Record<string, unknown>); return () => undefined } },
      sessions: { list: new Box<ListState>(EMPTY_LIST) },
      effect: (body, label) => { effects.push(label ?? ''); const d = body(); void d; return undefined },
      ...(withOptional ? { inject: () => undefined } : {}),
    }
    return { ctx, tabs, slots, effects }
  }

  it('needs exactly the services of A.7', () => {
    assert.deepEqual([...inject].sort(), ['configForms', 'remote', 'remote.commands', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'slots'])
  })

  it('registers the page type, its body and chip, the badge, the row dot and the card; no composer chip', () => {
    const { ctx, tabs, slots, effects } = fakeCtx(true)
    apply(ctx)
    assert.equal(tabs.length, 1)
    const t = tabs[0]!
    assert.equal(t.id, TAB_ID); assert.equal(t.kind, TAB_KIND); assert.equal(t.keepMounted, true); assert.equal(t.priority, 'builtin')
    assert.equal(t.patterns, undefined, 'a page type, opened by kind')
    assert.equal((t.guide as unknown[]).length, 1)
    assert.deepEqual(slots.map(s => s.name), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'conversation.session.header.actions', 'sidebar.session.row.trailing', 'plugins.item'])
    assert.equal(slots[0]!.key, TAB_ID); assert.equal(slots[1]!.key, TAB_ID)
    assert.ok(!slots.some(s => s.name === 'conversation.input.left'))
    assert.ok(effects.some(e => /open the pane once/u.test(e)))
  })

  it('does not throw without the optional services', () => {
    const { ctx } = fakeCtx(false)
    assert.doesNotThrow(() => { apply(ctx) })
  })
})
