/**
 * The full-screen right column when fitRight squeezes the chat (FINAL-DESIGN 3.2 step 3; mockup fitRight,
 * updateChat and lmFinish `__minPending`): the chat's height closes on the column budget with its body
 * still drawn, and it is marked `min` only when the motion lands, so its CSS min-height (200 px without
 * `min`) never snaps it back up (the A09 jump probe's 152 px and 141 px r-chat moves). When the room comes
 * back, `min` goes before the height grows from the 46 px bar. Under reduced motion it is applied at once.
 * The pane's chat state (`useRightChat`) stores the squeeze and forgets the person's override.
 *
 * jsdom has no layout, so heights are stubbed: the column is 700 px, the inspector content 300 px, the Now
 * card `now` px, and the chat box is max(flex basis, min-height) with the sheet's `.mchat` and
 * `.mchat.min` values when no inline style is set.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { act, useCallback, type ReactElement } from 'react'
import { FullShell, useRightChat, type RightChatUi } from '../../src/pane/components/shell/FullShell.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { derive, type PaneView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import type { FrameHost } from '../../src/pane/motion/clock.js'
import { MotionContext } from '../../src/pane/motion/react.js'
import { sourceAt, stepWith } from './helpers.js'

after(() => { env.cleanup() })

class FakeFrames implements FrameHost {
  t = 0
  private seq = 0
  private cbs = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const id = ++this.seq; this.cbs.set(id, cb); return id }
  caf(id: number): void { this.cbs.delete(id) }
  get pending(): number { return this.cbs.size }
  tick(ms = 1000 / 60): void { this.t += ms; const all = [...this.cbs.values()]; this.cbs.clear(); for (const cb of all) cb(this.t) }
}

const MIN = 'aidlc-min'
const sizes = { col: 700, insp: 300, now: 200 }

/** The chat box's drawn height: max(flex basis, min-height), CSS `.mchat` / `.mchat.min` without inline styles. */
function chatHeight(el: HTMLElement): number {
  const min = el.classList.contains(MIN)
  const v = /([\d.]+)px/u.exec(el.style.flex)?.[1]
  const basis = v !== undefined ? parseFloat(v) : min ? 46 : 256
  const minH = el.style.minHeight !== '' ? parseFloat(el.style.minHeight) : min ? 46 : 200
  return Math.max(basis, minH)
}
function basisOf(el: HTMLElement): number { const v = /([\d.]+)px/u.exec(el.style.flex)?.[1]; return v !== undefined ? parseFloat(v) : NaN }

const saved: [string, PropertyDescriptor | undefined][] = []
const ros: (() => void)[] = []
before(() => {
  const proto = env.window.HTMLElement.prototype
  const def = (k: string, get: (this: HTMLElement) => number): void => { saved.push([k, Object.getOwnPropertyDescriptor(proto, k)]); Object.defineProperty(proto, k, { configurable: true, get }) }
  def('offsetHeight', function (this: HTMLElement) {
    const id = this.getAttribute('data-aidlc-id')
    if (id === 'r-chat') return chatHeight(this)
    if (id === 'r-now') return Math.min(sizes.now, this.style.maxHeight ? parseFloat(this.style.maxHeight) : Infinity)
    if (this.classList.contains('aidlc-insp-c')) return sizes.insp
    return 0
  })
  def('scrollHeight', function (this: HTMLElement) { return this.getAttribute('data-aidlc-id') === 'r-now' ? sizes.now : this.offsetHeight })
  def('clientHeight', function (this: HTMLElement) { return this.getAttribute('data-aidlc-id') === 'r-right' ? sizes.col : 0 })
  // the column's ResizeObserver: the test fires it when it changes a size (the column re-fits)
  ;(globalThis as Record<string, unknown>).ResizeObserver = class { constructor(cb: () => void) { ros.push(cb) } observe(): void { /* test fires it */ } disconnect(): void { /* nothing held */ } }
})
after(() => {
  const proto = env.window.HTMLElement.prototype
  for (const [k, d] of saved) { if (d) Object.defineProperty(proto, k, d); else delete (proto as unknown as Record<string, unknown>)[k] }
  delete (globalThis as Record<string, unknown>).ResizeObserver
})

const noop = (): void => undefined
const CMDS = { actions: {}, setUi: noop, open: noop, act: noop, toast: noop, input: () => null, ui: () => null, now: () => 0 } as unknown as PaneCommands

function fullView(): PaneView {
  const at = stepWith('general', i => !!i.snapshot?.now)
  assert.ok(at !== null, 'a general step with a Now card')
  const s = sourceAt(`scn=general&at=${String(at)}&mode=full`)
  const view = derive(s.source.get(), { paneWidth: 1440 }, s.source.clock(), null).view
  s.dispose()
  assert.ok(view.now, 'the view has a Now card')
  return view
}

interface Probe { chat: RightChatUi | null; calls: [boolean, boolean][] }

function Host({ view, engine, probe, initial, shown = true }: { view: PaneView; engine: MotionEngine; probe: Probe; initial?: Partial<RightChatUi>; shown?: boolean }): ReactElement {
  const { chat, chatState, onSqueeze } = useRightChat(initial)
  probe.chat = chat
  const spy = useCallback((sq: boolean, cf: boolean) => { probe.calls.push([sq, cf]); onSqueeze(sq, cf) }, [onSqueeze, probe])
  return (
    <MotionContext.Provider value={engine}>
      <PaneCommandsContext.Provider value={CMDS}>
        {shown ? <FullShell view={view} chatState={chatState} onSqueeze={spy} drawer={false} paneWidth={1440} /> : null}
      </PaneCommandsContext.Provider>
    </MotionContext.Provider>
  )
}

/**
 * `armed`: motion is live before the frame mounts (a snapshot after the loading screen, the pane's width
 * correction, full screen entered again); `now`: the Now card's height at the mount.
 */
async function mount(opts: { reduced?: boolean | (() => boolean); initial?: Partial<RightChatUi>; armed?: boolean; now?: number } = {}) {
  const { createRoot } = await import('react-dom/client')
  sizes.now = opts.now ?? 200
  ros.length = 0
  const frames = new FakeFrames()
  const red = opts.reduced
  const engine = new MotionEngine({ frames, reduced: typeof red === 'function' ? red : () => red === true })
  const probe: Probe = { chat: null, calls: [] }
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  const view = fullView()
  if (opts.armed === true) engine.arm()
  await act(async () => { root.render(<Host view={view} engine={engine} probe={probe} initial={opts.initial} />) })
  engine.arm()   // the pane arms motion after its first settled paint
  const chat = host.querySelector<HTMLElement>('[data-aidlc-id="r-chat"]')
  assert.ok(chat, 'the chat slot')
  const refit = async (now: number): Promise<void> => { sizes.now = now; await act(async () => { for (const cb of ros) cb() }) }
  /** Unmounts the frame and mounts it again with the same pane state (full screen left and entered again). */
  const remount = async (): Promise<HTMLElement> => {
    await act(async () => { root.render(<Host view={view} engine={engine} probe={probe} initial={opts.initial} shown={false} />) })
    ros.length = 0
    await act(async () => { root.render(<Host view={view} engine={engine} probe={probe} initial={opts.initial} />) })
    const again = host.querySelector<HTMLElement>('[data-aidlc-id="r-chat"]')
    assert.ok(again, 'the chat slot again')
    return again
  }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove(); engine.dispose() }
  return { frames, engine, probe, chat, refit, remount, unmount }
}

describe('right column: the squeezed chat (3.2 step 3)', () => {
  it('closes with its body drawn, is marked min when the height lands, and never snaps back to 200 px', async () => {
    const m = await mount()
    try {
      assert.equal(basisOf(m.chat), 224, 'first paint: clamp(200, 32 % of 700, 300)')
      assert.ok(!m.chat.classList.contains(MIN))
      assert.deepEqual(m.probe.calls, [[false, false]], 'the first fit after a mount always reports')
      // the Now card grows to 560 px: room 700 - 574 = 126 < 200 + 96, so the chat falls to its bar
      await m.refit(560)
      assert.deepEqual(m.probe.calls, [[false, false], [true, false]], 'onSqueeze(true) once')
      assert.equal(m.probe.chat?.squeezed, true, 'the pane stores the squeeze')
      assert.equal(m.probe.chat?.chatMin, false, "never stored as the person's choice")
      assert.ok(!m.chat.classList.contains(MIN), 'no min while the height closes')
      assert.ok(m.engine.itemOf(m.chat), 'the basis moves')
      let prev = chatHeight(m.chat), frames = 0
      while (m.engine.itemOf(m.chat) && frames < 400) {
        m.frames.tick(); frames++
        const h = chatHeight(m.chat)
        assert.ok(h <= prev + 0.01, `the chat only closes (${String(prev)} -> ${String(h)})`)
        assert.ok(prev - h <= 5.01, 'at most 5 px per frame')
        if (m.engine.itemOf(m.chat)) assert.ok(!m.chat.classList.contains(MIN), 'no min before the motion lands')
        // a re-fit while it closes (the column observer fires again) keeps min waiting
        if (frames === 5) { await m.refit(560); assert.ok(!m.chat.classList.contains(MIN)); assert.equal(m.probe.calls.length, 2) }
        prev = h
      }
      assert.ok(frames > 5, 'it took several frames')
      assert.ok(m.chat.classList.contains(MIN), 'min once it lands')
      assert.equal(basisOf(m.chat), 46, 'flex 0 0 46px')
      assert.equal(m.chat.style.minHeight, '', 'base min-height restored')
      assert.equal(m.chat.style.overflow, '', 'base overflow restored')
      assert.equal(chatHeight(m.chat), 46, 'stays at its 46 px bar (no snap to the CSS 200 px)')
      // the next re-fit at the same size changes nothing
      await m.refit(560)
      assert.equal(m.probe.calls.length, 2, 'onSqueeze(true) called once')
      assert.ok(m.chat.classList.contains(MIN))
      // the Now card cap may still be moving on the same budget: let it land, the chat stays put
      for (let i = 0; m.frames.pending && i < 400; i++) m.frames.tick()
      assert.equal(m.frames.pending, 0, 'no frames once everything landed')
      assert.equal(chatHeight(m.chat), 46)
      assert.ok(m.chat.classList.contains(MIN))

      // the room comes back: min goes first, then the height grows from the 46 px bar
      await m.refit(200)
      assert.deepEqual(m.probe.calls[2], [false, false], 'onSqueeze(false)')
      assert.equal(m.probe.chat?.squeezed, false)
      assert.ok(!m.chat.classList.contains(MIN), 'min removed before the basis grows')
      assert.equal(chatHeight(m.chat), 46, 'still drawn at 46 px when min goes (no jump to 200)')
      const grow = m.engine.itemOf(m.chat)
      assert.ok(grow && grow.tgt === 224, 'the basis grows to 224 px on the column budget')
      prev = 46
      frames = 0
      while (m.engine.itemOf(m.chat) && frames < 400) {
        m.frames.tick(); frames++
        const h = chatHeight(m.chat)
        assert.ok(h >= prev - 0.01 && h - prev <= 5.01, `the chat only grows, at most 5 px per frame (${String(prev)} -> ${String(h)})`)
        prev = h
      }
      assert.equal(basisOf(m.chat), 224)
      assert.equal(m.chat.style.minHeight, '')
      assert.ok(!m.chat.classList.contains(MIN))
      assert.equal(m.probe.calls.length, 3)
    } finally { await m.unmount() }
  })

  it('the first fit after a mount snaps: a chat that must start squeezed is its bar on the first paint (requests/A21.md item 28)', async () => {
    // motion is already live when the frame mounts (a snapshot after the loading screen, the width correction)
    const m = await mount({ armed: true, now: 560 })
    try {
      const nowOf = (chat: HTMLElement): HTMLElement => {
        const n = chat.closest('[data-aidlc-id="r-right"]')?.querySelector<HTMLElement>('[data-aidlc-id="r-now"]')
        assert.ok(n, 'the Now card')
        return n
      }
      assert.deepEqual(m.probe.calls, [[true, false]], 'the first fit reports the squeeze')
      assert.ok(m.chat.classList.contains(MIN), 'min in the mount layout pass, before the first paint')
      assert.equal(basisOf(m.chat), 46, 'flex 0 0 46px at once')
      assert.equal(chatHeight(m.chat), 46, 'drawn as its 46 px bar, never open first')
      assert.equal(m.engine.itemOf(m.chat), undefined, 'no basis motion on the first fit')
      assert.equal(m.chat.style.minHeight, '', 'nothing borrowed: the CSS min-height of min applies')
      assert.equal(nowOf(m.chat).style.maxHeight, '544px', 'the Now card cap is set at once too')
      assert.equal(m.engine.size, 0, 'nothing moves')
      // later fits keep the motion: the room comes back, min goes and the height grows on the column budget
      await m.refit(200)
      assert.ok(!m.chat.classList.contains(MIN))
      assert.equal(m.engine.itemOf(m.chat)?.tgt, 224, 'the basis grows to 224 px')
      for (let i = 0; m.engine.size && i < 400; i++) m.frames.tick()
      assert.equal(basisOf(m.chat), 224)
      // squeezed again while the person watches: it closes with motion
      await m.refit(560)
      assert.ok(m.engine.itemOf(m.chat), 'a later squeeze closes on the column budget')
      assert.ok(!m.chat.classList.contains(MIN), 'min waits for the motion')
      for (let i = 0; m.engine.size && i < 400; i++) m.frames.tick()
      assert.ok(m.chat.classList.contains(MIN))
      // full screen left and entered again: the new frame snaps on its first fit as well
      const calls = m.probe.calls.length
      const again = await m.remount()
      assert.notEqual(again, m.chat, 'a new chat box')
      assert.deepEqual(m.probe.calls.slice(calls), [[true, false]], 'the remount reports the squeeze')
      assert.ok(again.classList.contains(MIN), 'min at once after the remount')
      assert.equal(basisOf(again), 46)
      assert.equal(m.engine.itemOf(again), undefined)
      assert.equal(nowOf(again).style.maxHeight, '544px')
      assert.equal(m.engine.size, 0, 'nothing moves after the remount')
    } finally { await m.unmount() }
  })

  it('the first fit after a mount with room sets the open height at once', async () => {
    const m = await mount({ armed: true })
    try {
      assert.deepEqual(m.probe.calls, [[false, false]])
      assert.ok(!m.chat.classList.contains(MIN))
      assert.equal(basisOf(m.chat), 224, 'clamp(200, 32 % of 700, 300) at once')
      assert.equal(m.engine.itemOf(m.chat), undefined, 'no basis motion from the CSS height')
      assert.equal(m.engine.size, 0)
    } finally { await m.unmount() }
  })

  it('under reduced motion the bar and min are applied at once', async () => {
    const m = await mount({ reduced: true })
    try {
      await m.refit(560)
      assert.ok(m.chat.classList.contains(MIN), 'min at once')
      assert.equal(basisOf(m.chat), 46)
      assert.equal(chatHeight(m.chat), 46)
      assert.equal(m.frames.pending, 0, 'no motion')
      assert.deepEqual(m.probe.calls, [[false, false], [true, false]])
      await m.refit(200)
      assert.ok(!m.chat.classList.contains(MIN))
      assert.equal(basisOf(m.chat), 224)
      assert.equal(m.frames.pending, 0)
    } finally { await m.unmount() }
  })

  it("the person's override is forgotten when the room comes back (clearForce)", async () => {
    const m = await mount({ initial: { chatForce: true } })
    try {
      assert.deepEqual(m.probe.calls, [[false, true]], 'first fit: room for the chat, the override is cleared')
      assert.equal(m.probe.chat?.chatForce, false)
      // with the override gone, a tall Now card squeezes the chat again
      await m.refit(560)
      assert.deepEqual(m.probe.calls[1], [true, false])
    } finally { await m.unmount() }
  })

  it('a squeeze stored by an earlier mount is cleared on the first fit with room', async () => {
    // squeezed in full screen, then docked or under 560 px (this frame unmounted), then back with room
    const m = await mount({ initial: { squeezed: true } })
    try {
      assert.deepEqual(m.probe.calls, [[false, false]], 'onSqueeze(false) on the first fit')
      assert.equal(m.probe.chat?.squeezed, false, 'the pane forgets the squeeze')
      assert.ok(!m.chat.classList.contains(MIN))
      assert.equal(basisOf(m.chat), 224)
    } finally { await m.unmount() }
  })

  it('motion turned off while the basis closes puts back the borrowed min-height and overflow', async () => {
    let reduced = false
    const m = await mount({ reduced: () => reduced })
    try {
      await m.refit(560)
      m.frames.tick(); m.frames.tick()
      assert.ok(m.engine.itemOf(m.chat), 'the basis is closing')
      assert.equal(m.chat.style.minHeight, '0px', 'borrowed while it moves')
      // reduced motion switches on and the column re-fits: the bar at once, the borrowed styles back
      reduced = true
      await m.refit(560)
      assert.equal(m.engine.itemOf(m.chat), undefined)
      assert.equal(basisOf(m.chat), 46)
      assert.equal(m.chat.style.minHeight, '', 'base min-height restored')
      assert.equal(m.chat.style.overflow, '', 'base overflow restored')
      assert.ok(m.chat.classList.contains(MIN))
      assert.equal(chatHeight(m.chat), 46)
      // motion back on, the room comes back: the next basis motion lands on the real base min-height
      reduced = false
      await m.refit(200)
      for (let i = 0; m.engine.itemOf(m.chat) && i < 400; i++) m.frames.tick()
      assert.equal(basisOf(m.chat), 224)
      assert.equal(m.chat.style.minHeight, '', 'the CSS min-height applies again')
      assert.equal(m.chat.style.overflow, '')
      assert.ok(!m.chat.classList.contains(MIN))
    } finally { await m.unmount() }
  })
})
