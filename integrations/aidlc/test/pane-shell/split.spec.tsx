/**
 * Resizable full-screen panels (owner request 2026-11-15, DEVIATIONS row 133): the splitter arithmetic
 * (`split.ts`: clamps, the chat's snap to its bar, keys, stored sizes), the right column's plan with a chat
 * height the person set (`planRightColumn` `chatUser`), and the frame (`FullShell`): which splitters each
 * layout draws, their ARIA, the keys, a pointer drag, the chat's collapse through the splitter, the column
 * widths re-clamped on a pane resize, and the stored sizes (bad stored values ignored).
 *
 * jsdom has no layout: the right column is 800 px tall, the Now card 150 px, the inspector content 300 px,
 * and the chat box is max(flex basis, min-height) as in the squeeze suite (`usr` lowers the minimum).
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { act, type ReactElement } from 'react'
import { FullShell, useRightChat, type RightChatUi } from '../../src/pane/components/shell/FullShell.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import {
  chatBounds, defaultPlan, defaultRight, fitColumns, keyTarget, NO_SIZES, parseSizes, planBounds, readSizes, resetSizesMemory,
  rightBounds, SIZES_KEY, snapChat, SPLIT, splitLayout, splittersFor, writeSizes,
} from '../../src/pane/components/shell/split.js'
import { derive, type PaneView } from '../../src/pane/model/index.js'
import type { FrameHost } from '../../src/pane/motion/clock.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { planRightColumn } from '../../src/pane/motion/fit.js'
import { MotionContext } from '../../src/pane/motion/react.js'
import { sourceAt, stepWith } from './helpers.js'

after(() => { env.cleanup() })

/* ------------------------------------------------------------------ a fake localStorage */

class FakeStorage {
  map = new Map<string, string>()
  throwGet = false
  throwSet = false
  getItem(k: string): string | null { if (this.throwGet) throw new Error('blocked'); return this.map.get(k) ?? null }
  setItem(k: string, v: string): void { if (this.throwSet) throw new Error('blocked'); this.map.set(k, v) }
  removeItem(k: string): void { this.map.delete(k) }
}
const store = new FakeStorage()
const savedLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
before(() => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => store }) })
after(() => { if (savedLs) Object.defineProperty(globalThis, 'localStorage', savedLs); else delete (globalThis as Record<string, unknown>).localStorage })
beforeEach(() => { store.map.clear(); store.throwGet = false; store.throwSet = false; resetSizesMemory() })

/* ------------------------------------------------------------------ pure arithmetic */

describe('split: layouts and column clamps', () => {
  it('draws three splitters wide, two in the drawer layout (no plan one) and none stacked', () => {
    assert.equal(splitLayout(1180), 'wide')
    assert.equal(splitLayout(1179), 'drawer')
    assert.equal(splitLayout(860), 'drawer')
    assert.equal(splitLayout(859), 'stacked')
    assert.deepEqual(splittersFor('wide'), { plan: true, right: true, chat: true })
    assert.deepEqual(splittersFor('drawer'), { plan: false, right: true, chat: true })
    assert.deepEqual(splittersFor('stacked'), { plan: false, right: false, chat: false })
  })
  it('defaults follow the sheet clamps', () => {
    assert.equal(defaultPlan(1000), 256); assert.equal(defaultPlan(1200), 264); assert.equal(defaultPlan(1920), 288)
    assert.equal(defaultRight(1180, 'wide'), 330); assert.equal(defaultRight(1920, 'wide'), 368); assert.equal(defaultRight(1000, 'drawer'), 320)
  })
  it('plan column: 220 px to 45 %, and the map keeps 420 px', () => {
    assert.deepEqual(planBounds(1440, 368), { min: 220, max: 648 })
    assert.deepEqual(planBounds(1180, 330), { min: 220, max: 430 }, '1180 - 330 - 420 is under 45 %')
    assert.equal(planBounds(900, 400).max, 220, 'never under the minimum')
  })
  it('right column: 300 px to 50 %, and the map keeps 420 px', () => {
    assert.deepEqual(rightBounds(1440, 288), { min: 300, max: 720 })
    assert.deepEqual(rightBounds(1180, 400), { min: 300, max: 360 })
    assert.deepEqual(rightBounds(1000, 0), { min: 300, max: 500 }, 'drawer layout: no plan column')
  })
  it('fitColumns holds each size in range and keeps the map at 420 px at every width', () => {
    assert.deepEqual(fitColumns(1440, 'wide', { plan: null, right: null }), { plan: 288, right: 368 })
    assert.deepEqual(fitColumns(1440, 'wide', { plan: 100, right: 5000 }), { plan: 220, right: 720 }, 'under the minimum and over 50 %: each held in its range')
    for (const w of [1180, 1200, 1300, 1440, 1920, 2560]) {
      for (const p of [null, 220, 400, 900]) {
        for (const r of [null, 300, 500, 900]) {
          const c = fitColumns(w, 'wide', { plan: p, right: r })
          assert.ok(c.plan >= 220 && c.plan <= Math.ceil(w * 0.45), `plan ${String(c.plan)} at ${String(w)}`)
          assert.ok(c.right >= 300 && c.right <= Math.ceil(w * 0.5), `right ${String(c.right)} at ${String(w)}`)
          assert.ok(w - c.plan - c.right >= 420, `map ${String(w - c.plan - c.right)} at ${String(w)} (${String(p)}, ${String(r)})`)
        }
      }
    }
    for (const w of [860, 1000, 1179]) for (const r of [null, 300, 600, 2000]) { const c = fitColumns(w, 'drawer', { plan: 800, right: r }); assert.equal(c.plan, 0); assert.ok(w - c.right >= 420 && c.right >= 300) }
    assert.deepEqual(fitColumns(700, 'stacked', { plan: 400, right: 400 }), { plan: 0, right: 0 })
  })
  it('re-clamps on a narrower pane and gives the person size back on a wider one', () => {
    assert.deepEqual(fitColumns(1440, 'wide', { plan: 600, right: null }), { plan: 600, right: 368 })
    assert.deepEqual(fitColumns(1200, 'wide', { plan: 600, right: null }), { plan: 480, right: 300 }, 'the default column gives way first')
    assert.deepEqual(fitColumns(1200, 'wide', { plan: 600, right: 400 }), { plan: 480, right: 300 }, 'both sized: the right column first')
    assert.deepEqual(fitColumns(1200, 'wide', { plan: null, right: 600 }), { plan: 220, right: 560 }, 'the default plan column gives way before the sized right one')
    assert.deepEqual(fitColumns(1440, 'wide', { plan: 600, right: null }), { plan: 600, right: 368 })
  })
})

describe('split: chat snap and keys', () => {
  it('a chat height under 120 px snaps to the 46 px bar; at most what leaves the inspector 120 px', () => {
    assert.deepEqual(chatBounds(636), { min: 46, max: 516 })
    assert.equal(chatBounds(100).max, 120, 'never under the snap height')
    assert.equal(snapChat(119, 516), 46)
    assert.equal(snapChat(-30, 516), 46)
    assert.equal(snapChat(120, 516), 120)
    assert.equal(snapChat(300.4, 516), 300)
    assert.equal(snapChat(900, 516), 516)
  })
  it('arrows move 16 px, Shift 64 px, Home and End go to the ends, Enter resets, other keys are not used', () => {
    const b = { min: 220, max: 648 }
    assert.equal(keyTarget('ArrowRight', false, 288, b, 'ArrowRight'), 304)
    assert.equal(keyTarget('ArrowLeft', false, 288, b, 'ArrowRight'), 272)
    assert.equal(keyTarget('ArrowRight', true, 288, b, 'ArrowRight'), 352)
    assert.equal(keyTarget('ArrowLeft', true, 250, b, 'ArrowRight'), 220, 'held at the minimum')
    assert.equal(keyTarget('Home', false, 288, b, 'ArrowRight'), 220)
    assert.equal(keyTarget('End', false, 288, b, 'ArrowRight'), 648)
    assert.equal(keyTarget('Enter', false, 288, b, 'ArrowRight'), 'reset')
    assert.equal(keyTarget('ArrowUp', false, 288, b, 'ArrowRight'), null)
    assert.equal(keyTarget('a', false, 288, b, 'ArrowRight'), null)
    // the right column grows with Left (its splitter moves left)
    assert.equal(keyTarget('ArrowLeft', false, 368, { min: 300, max: 720 }, 'ArrowLeft'), 384)
    assert.equal(keyTarget('ArrowRight', false, 368, { min: 300, max: 720 }, 'ArrowLeft'), 352)
    // the chat grows with Up and skips the band under 120 px
    const c = { min: 46, max: 516 }
    assert.equal(keyTarget('ArrowUp', false, 256, c, 'ArrowUp', true), 272)
    assert.equal(keyTarget('ArrowDown', false, 128, c, 'ArrowUp', true), 46, 'one step down from 128 is the bar')
    assert.equal(keyTarget('ArrowUp', false, 46, c, 'ArrowUp', true), 120, 'one step up from the bar is 120')
    assert.equal(keyTarget('ArrowDown', false, 46, c, 'ArrowUp', true), 46)
    assert.equal(keyTarget('Home', false, 300, c, 'ArrowUp', true), 46)
    assert.equal(keyTarget('End', true, 300, c, 'ArrowUp', true), 516)
    assert.equal(keyTarget('ArrowLeft', false, 300, c, 'ArrowUp', true), null)
  })
})

describe('split: stored sizes', () => {
  it('ignores anything that is not a sane size', () => {
    assert.deepEqual(parseSizes(null), NO_SIZES)
    assert.deepEqual(parseSizes(''), NO_SIZES)
    assert.deepEqual(parseSizes('not json'), NO_SIZES)
    assert.deepEqual(parseSizes('[300,400]'), NO_SIZES)
    assert.deepEqual(parseSizes('42'), NO_SIZES)
    assert.deepEqual(parseSizes('null'), NO_SIZES)
    assert.deepEqual(parseSizes('{"plan":"300","right":-5,"chat":1e9}'), NO_SIZES)
    assert.deepEqual(parseSizes('{"plan":100,"right":299,"chat":60}'), NO_SIZES, 'under each minimum')
    assert.deepEqual(parseSizes('{"plan":300.6,"right":400,"chat":180,"extra":1}'), { plan: 301, right: 400, chat: 180 })
    assert.deepEqual(parseSizes('{"plan":300}'), { plan: 300, right: null, chat: null })
  })
  it('reads and writes one key, memory first; blocked storage never throws', () => {
    store.map.set(SIZES_KEY, '{"plan":310,"right":"x"}')
    assert.deepEqual(readSizes(), { plan: 310, right: null, chat: null })
    store.map.set(SIZES_KEY, '{"plan":999}')
    assert.equal(readSizes().plan, 310, 'memory first')
    writeSizes({ plan: 320, right: 400, chat: null })
    assert.deepEqual(JSON.parse(store.map.get(SIZES_KEY) ?? ''), { plan: 320, right: 400, chat: null })
    writeSizes(NO_SIZES)
    assert.equal(store.map.has(SIZES_KEY), false, 'all defaults: the key goes')
    store.throwSet = true
    assert.doesNotThrow(() => { writeSizes({ plan: 330, right: null, chat: null }) })
    assert.equal(readSizes().plan, 330, 'kept in memory')
    resetSizesMemory(); store.throwGet = true
    assert.deepEqual(readSizes(), NO_SIZES)
  })
})

describe('split: the right column with a chat height the person set (fitRight)', () => {
  const base = { colH: 800, detH: 0, nowNat: 164, inspC: 330, chatMin: false, chatForce: false, busy: false }
  it('draws the height while the inspector keeps 120 px', () => {
    assert.equal(planRightColumn(base).chatH, 256, 'no size: the design (32 % of 800)')
    const p = planRightColumn({ ...base, chatUser: 400 })
    assert.equal(p.chatH, 400); assert.equal(p.squeezed, false); assert.equal(p.room, 636)
    assert.equal(planRightColumn({ ...base, chatUser: 150 }).chatH, 150, 'under 200 px is kept')
    assert.equal(planRightColumn({ ...base, chatUser: 600 }).chatH, 516, 'held where the inspector keeps 120 px')
  })
  it('gives way when the room shrinks, squeezes when there is none, and gets its height back', () => {
    assert.equal(planRightColumn({ ...base, nowNat: 400, chatUser: 400 }).chatH, 280, 'room 400: the inspector keeps 120')
    assert.equal(planRightColumn({ ...base, nowNat: 500, chatUser: 400 }).chatH, 200, 'room 300: down to 200, the inspector to its floor')
    const sq = planRightColumn({ ...base, nowNat: 640, chatUser: 400 })
    assert.equal(sq.chatH, 46); assert.equal(sq.squeezed, true)
    assert.equal(planRightColumn({ ...base, nowNat: 640, chatUser: 400, busy: true }).chatH, 200, 'never while busy')
    assert.equal(planRightColumn({ ...base, nowNat: 640, chatUser: 150, chatForce: true }).chatH, 150)
    assert.equal(planRightColumn({ ...base, chatUser: 400 }).chatH, 400, 'room back: the height comes back')
    assert.equal(planRightColumn({ ...base, chatUser: 400, chatMin: true }).chatH, 46, 'the person collapse wins')
    assert.equal(planRightColumn({ ...base, chatUser: 400, chatForce: true }).clearForce, true)
  })
})

/* ------------------------------------------------------------------ the frame */

class FakeFrames implements FrameHost {
  t = 0
  private seq = 0
  private cbs = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const id = ++this.seq; this.cbs.set(id, cb); return id }
  caf(id: number): void { this.cbs.delete(id) }
  tick(ms = 1000 / 60): void { this.t += ms; const all = [...this.cbs.values()]; this.cbs.clear(); for (const cb of all) cb(this.t) }
}

const MIN = 'aidlc-min'
function chatHeight(el: HTMLElement): number {
  const min = el.classList.contains(MIN)
  const v = /([\d.]+)px/u.exec(el.style.flex)?.[1]
  const basis = v !== undefined ? parseFloat(v) : min ? 46 : 256
  const cssMin = min || el.classList.contains('aidlc-usr') ? 46 : 200
  const minH = el.style.minHeight !== '' ? parseFloat(el.style.minHeight) : cssMin
  return Math.max(basis, minH)
}
const basisOf = (el: HTMLElement): number => { const v = /([\d.]+)px/u.exec(el.style.flex)?.[1]; return v !== undefined ? parseFloat(v) : NaN }

const savedProps: [string, PropertyDescriptor | undefined][] = []
/** The right column's height (the squeeze test lowers it); the column's ResizeObserver, fired by the test. */
const col = { h: 800 }
const ros: (() => void)[] = []
before(() => {
  const proto = env.window.HTMLElement.prototype
  const def = (k: string, get: (this: HTMLElement) => number): void => { savedProps.push([k, Object.getOwnPropertyDescriptor(proto, k)]); Object.defineProperty(proto, k, { configurable: true, get }) }
  def('offsetHeight', function (this: HTMLElement) {
    const id = this.getAttribute('data-aidlc-id')
    if (id === 'r-chat') return chatHeight(this)
    if (id === 'r-now') return 150
    if (this.classList.contains('aidlc-insp-c')) return 300
    return 0
  })
  def('scrollHeight', function (this: HTMLElement) { return this.getAttribute('data-aidlc-id') === 'r-now' ? 150 : this.offsetHeight })
  def('clientHeight', function (this: HTMLElement) { return this.getAttribute('data-aidlc-id') === 'r-right' ? col.h : 0 })
  ;(globalThis as Record<string, unknown>).ResizeObserver = class { constructor(cb: () => void) { ros.push(cb) } observe(): void { /* test fires it */ } disconnect(): void { /* nothing held */ } }
})
beforeEach(() => { col.h = 800; ros.length = 0 })
after(() => {
  const proto = env.window.HTMLElement.prototype
  for (const [k, d] of savedProps) { if (d) Object.defineProperty(proto, k, d); else delete (proto as unknown as Record<string, unknown>)[k] }
  delete (globalThis as Record<string, unknown>).ResizeObserver
})

const noop = (): void => undefined
const CMDS = { actions: {}, setUi: noop, open: noop, act: noop, toast: noop, input: () => null, ui: () => null, now: () => 0 } as unknown as PaneCommands

let viewCache: PaneView | null = null
function fullView(): PaneView {
  if (viewCache) return viewCache
  const at = stepWith('general', i => !!i.snapshot?.now)
  assert.ok(at !== null, 'a general step with a Now card')
  const s = sourceAt(`scn=general&at=${String(at)}&mode=full`)
  viewCache = derive(s.source.get(), { paneWidth: 1440 }, s.source.clock(), null).view
  s.dispose()
  return viewCache
}

function Host({ view, engine, width, probe }: { view: PaneView; engine: MotionEngine; width: number; probe: { chat: RightChatUi | null } }): ReactElement {
  const { chat, chatState, onSqueeze, onChatMin } = useRightChat({}, engine.gate)
  probe.chat = chat
  return (
    <MotionContext.Provider value={engine}>
      <PaneCommandsContext.Provider value={CMDS}>
        <FullShell view={view} chatState={chatState} onSqueeze={onSqueeze} onChatMin={onChatMin} drawer={false} paneWidth={width} />
      </PaneCommandsContext.Provider>
    </MotionContext.Provider>
  )
}

async function mount(width: number) {
  const { createRoot } = await import('react-dom/client')
  const frames = new FakeFrames()
  // reduced: sizes apply at once (no glide), as the splitters require under reduced motion
  const engine = new MotionEngine({ frames, reduced: () => true })
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  const view = fullView()
  const probe: { chat: RightChatUi | null } = { chat: null }
  await act(async () => { root.render(<Host view={view} engine={engine} width={width} probe={probe} />) })
  const q = <T extends Element = HTMLElement>(sel: string): T | null => host.querySelector<T>(sel)
  const seps = (): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>('[role="separator"]'))
  const sep = (label: string): HTMLElement => { const el = seps().find(s => s.getAttribute('aria-label') === label); assert.ok(el, label); return el }
  /** Lets the pane's update gate draw what the splitters asked for (one render per frame). */
  const flush = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 4; i++) frames.tick() }) }
  const key = async (el: HTMLElement, k: string, shiftKey = false): Promise<void> => {
    await act(async () => { el.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })) })
    await flush()
  }
  const pointer = async (el: HTMLElement, type: string, at: { x?: number; y?: number }): Promise<void> => {
    await act(async () => { el.dispatchEvent(new env.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: at.x ?? 0, clientY: at.y ?? 0 })) })
    await flush()
  }
  const rerender = async (w: number): Promise<void> => { await act(async () => { root.render(<Host view={view} engine={engine} width={w} probe={probe} />) }); await flush() }
  const main = (): HTMLElement => { const m = q('[data-aidlc-id="r-main"]'); assert.ok(m); return m }
  const chat = (): HTMLElement => { const c = q('[data-aidlc-id="r-chat"]'); assert.ok(c); return c }
  /** The right column changes height: its observer fires and the column re-fits. */
  const refit = async (h: number): Promise<void> => { col.h = h; await act(async () => { for (const cb of ros) cb() }); await flush() }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove(); engine.dispose() }
  return { host, q, seps, sep, key, pointer, flush, rerender, refit, main, chat, probe, unmount }
}

const lw = (el: HTMLElement): string => el.style.getPropertyValue('--aidlc-lw')
const rw = (el: HTMLElement): string => el.style.getPropertyValue('--aidlc-rw')

describe('FullShell splitters', () => {
  it('render only in the layouts that use them, with their ARIA', async () => {
    const m = await mount(1440)
    try {
      assert.deepEqual(m.seps().map(s => s.getAttribute('aria-label')), ['Resize plan column', 'Resize details column', 'Resize chat'], 'document (Tab) order follows the screen')
      for (const s of m.seps()) {
        assert.equal(s.getAttribute('tabindex'), '0')
        const id = s.getAttribute('aria-controls')
        assert.ok(id && m.host.ownerDocument.getElementById(id), `aria-controls names a panel (${String(id)})`)
        for (const a of ['aria-valuenow', 'aria-valuemin', 'aria-valuemax']) assert.ok(s.getAttribute(a) !== null, `${String(s.getAttribute('aria-label'))} ${a}`)
      }
      const plan = m.sep('Resize plan column'), side = m.sep('Resize details column'), chat = m.sep('Resize chat')
      assert.equal(plan.getAttribute('aria-orientation'), 'vertical')
      assert.equal(side.getAttribute('aria-orientation'), 'vertical')
      assert.equal(chat.getAttribute('aria-orientation'), 'horizontal')
      assert.equal(m.host.ownerDocument.getElementById(plan.getAttribute('aria-controls') ?? '')?.getAttribute('data-aidlc-id'), 'r-left')
      assert.equal(m.host.ownerDocument.getElementById(side.getAttribute('aria-controls') ?? '')?.getAttribute('data-aidlc-id'), 'r-right')
      assert.equal(m.host.ownerDocument.getElementById(chat.getAttribute('aria-controls') ?? '')?.getAttribute('data-aidlc-id'), 'r-chat')
      assert.deepEqual([plan.getAttribute('aria-valuenow'), plan.getAttribute('aria-valuemin'), plan.getAttribute('aria-valuemax')], ['288', '220', '648'])
      assert.deepEqual([side.getAttribute('aria-valuenow'), side.getAttribute('aria-valuemin'), side.getAttribute('aria-valuemax')], ['368', '300', '720'])
      assert.deepEqual([chat.getAttribute('aria-valuenow'), chat.getAttribute('aria-valuemin'), chat.getAttribute('aria-valuemax')], ['256', '46', '516'], 'from the fit pass')
      assert.equal(m.main().getAttribute('style'), null, 'no size set: the sheet defaults')
      await m.rerender(1000)
      assert.deepEqual(m.seps().map(s => s.getAttribute('aria-label')), ['Resize details column', 'Resize chat'], 'drawer layout: no plan splitter')
      assert.equal(m.sep('Resize details column').getAttribute('aria-valuemax'), '500')
      await m.rerender(700)
      assert.equal(m.seps().length, 0, 'stacked: no splitter')
    } finally { await m.unmount() }
  })

  it('keys size the columns, Enter resets, and the sizes are stored', async () => {
    const m = await mount(1440)
    try {
      const plan = m.sep('Resize plan column')
      await m.key(plan, 'ArrowRight')
      assert.equal(lw(m.main()), '304px')
      assert.equal(rw(m.main()), '368px', 'the other column is drawn at its default')
      assert.equal(m.sep('Resize plan column').getAttribute('aria-valuenow'), '304')
      await m.key(plan, 'ArrowRight', true)
      assert.equal(lw(m.main()), '368px')
      await m.key(plan, 'End')
      assert.equal(lw(m.main()), '648px')
      await m.key(plan, 'Home')
      assert.equal(lw(m.main()), '220px')
      assert.deepEqual(JSON.parse(store.map.get(SIZES_KEY) ?? ''), { plan: 220, right: null, chat: null })
      const side = m.sep('Resize details column')
      await m.key(side, 'ArrowLeft')
      assert.equal(rw(m.main()), '384px', 'Left widens the right column')
      await m.key(side, 'ArrowRight', true)
      assert.equal(rw(m.main()), '320px')
      await m.key(side, 'Tab')
      assert.equal(rw(m.main()), '320px', 'Tab is not used')
      await m.key(plan, 'Enter')
      await m.key(side, 'Enter')
      assert.equal(m.main().getAttribute('style') ?? '', '', 'both reset: the sheet defaults again')
      assert.equal(store.map.has(SIZES_KEY), false)
      // double-click resets one
      await m.key(side, 'ArrowLeft')
      await act(async () => { side.dispatchEvent(new env.window.MouseEvent('dblclick', { bubbles: true })) })
      await m.flush()
      assert.equal(rw(m.main()), '')
    } finally { await m.unmount() }
  })

  it('a pointer drag moves a column within its range and stores it on release', async () => {
    const m = await mount(1440)
    try {
      const plan = m.sep('Resize plan column')
      await m.pointer(plan, 'pointerdown', { x: 288 })
      assert.equal(m.main().getAttribute('style'), null, 'nothing moves on the press')
      assert.ok(plan.classList.contains('aidlc-drag'), 'the accent line while dragging')
      const fs = m.q('.aidlc-fs')
      assert.equal(fs?.style.userSelect, 'none', 'no text selection while dragging')
      await m.pointer(plan, 'pointermove', { x: 348 })
      assert.equal(lw(m.main()), '348px')
      assert.equal(store.map.has(SIZES_KEY), false, 'stored on release, not on every move')
      await m.pointer(plan, 'pointermove', { x: 2000 })
      assert.equal(lw(m.main()), '648px', 'held at 45 % and the map minimum')
      await m.pointer(plan, 'pointermove', { x: -500 })
      assert.equal(lw(m.main()), '220px')
      await m.pointer(plan, 'pointermove', { x: 400 })
      await m.pointer(plan, 'pointerup', { x: 400 })
      assert.ok(!plan.classList.contains('aidlc-drag'))
      assert.equal(fs?.style.userSelect, '')
      assert.equal(JSON.parse(store.map.get(SIZES_KEY) ?? '').plan, 400)
      // the right column: dragging left widens it
      const side = m.sep('Resize details column')
      await m.pointer(side, 'pointerdown', { x: 1072 })
      await m.pointer(side, 'pointermove', { x: 1000 })
      await m.pointer(side, 'pointerup', { x: 1000 })
      assert.equal(rw(m.main()), '440px')
    } finally { await m.unmount() }
  })

  it('re-clamps on a pane resize and gives the size back when the pane is wide again', async () => {
    store.map.set(SIZES_KEY, JSON.stringify({ plan: 600, right: null, chat: null }))
    const m = await mount(1440)
    try {
      assert.equal(lw(m.main()), '600px', 'the stored size on mount')
      await m.rerender(1200)
      assert.equal(lw(m.main()), '480px')
      assert.equal(rw(m.main()), '300px')
      await m.rerender(1000)
      assert.equal(lw(m.main()), '', 'drawer layout: the plan size is not drawn')
      assert.equal(rw(m.main()), '320px')
      await m.rerender(700)
      assert.equal(m.main().getAttribute('style') ?? '', '', 'stacked: the sizes of today')
      await m.rerender(1440)
      assert.equal(lw(m.main()), '600px')
    } finally { await m.unmount() }
  })

  it('ignores a bad stored value', async () => {
    store.map.set(SIZES_KEY, '{"plan":"wide","right":-4,"chat":"tall"}')
    const m = await mount(1440)
    try {
      assert.equal(m.main().getAttribute('style'), null)
      assert.equal(m.sep('Resize plan column').getAttribute('aria-valuenow'), '288')
      assert.ok(!m.chat().classList.contains('aidlc-usr'))
    } finally { await m.unmount() }
  })

  it('the chat splitter sizes the chat through fitRight, snaps to the bar as the person collapse, and resets', async () => {
    const m = await mount(1440)
    try {
      const sp = m.sep('Resize chat')
      assert.equal(basisOf(m.chat()), 256)
      await m.key(sp, 'ArrowUp')
      assert.equal(basisOf(m.chat()), 272)
      assert.equal(sp.getAttribute('aria-valuenow'), '272')
      assert.ok(m.chat().classList.contains('aidlc-usr'))
      await m.key(sp, 'End')
      assert.equal(basisOf(m.chat()), 516, 'the inspector keeps 120 px')
      assert.equal(JSON.parse(store.map.get(SIZES_KEY) ?? '').chat, 516)
      // a drag: up makes it taller; below 120 px it snaps to the bar (the person collapse)
      await m.pointer(sp, 'pointerdown', { y: 300 })
      await m.pointer(sp, 'pointermove', { y: 400 })
      assert.equal(basisOf(m.chat()), 416)
      assert.equal(chatHeight(m.chat()), 416)
      await m.pointer(sp, 'pointermove', { y: 750 })
      assert.equal(m.probe.chat?.chatMin, true, 'collapsed as the person')
      assert.ok(m.chat().classList.contains(MIN))
      assert.equal(sp.getAttribute('aria-valuenow'), '46')
      await m.pointer(sp, 'pointerup', { y: 750 })
      assert.equal(JSON.parse(store.map.get(SIZES_KEY) ?? '').chat, 516, 'the height from before the drag is kept for reopening')
      // one step up from the bar opens it at 120 px
      await m.key(sp, 'ArrowUp')
      assert.equal(m.probe.chat?.chatMin, false)
      assert.ok(!m.chat().classList.contains(MIN))
      assert.equal(basisOf(m.chat()), 120)
      assert.equal(chatHeight(m.chat()), 120, 'drawn under the CSS 200 px minimum')
      await m.key(sp, 'Home')
      assert.equal(m.probe.chat?.chatMin, true)
      await m.key(sp, 'Enter')
      assert.equal(m.probe.chat?.chatMin, false, 'reset opens it')
      assert.equal(basisOf(m.chat()), 256, 'at the design size')
      assert.ok(!m.chat().classList.contains('aidlc-usr'))
      assert.equal(store.map.has(SIZES_KEY), false)
    } finally { await m.unmount() }
  })
  it('asking for the bar while fitRight only squeezes the chat never saves it as the person collapse', async () => {
    store.map.set(SIZES_KEY, JSON.stringify({ plan: null, right: null, chat: 300 }))
    const m = await mount(1440)
    try {
      assert.equal(basisOf(m.chat()), 300, 'the stored chat height')
      await m.refit(300)
      assert.equal(m.probe.chat?.squeezed, true, 'no room: squeezed')
      assert.equal(m.probe.chat?.chatMin, false)
      assert.ok(m.chat().classList.contains(MIN), 'drawn as its bar')
      const sp = m.sep('Resize chat')
      // a press with a jitter, then moves that stay in the band under 120 px (down, then up)
      await m.pointer(sp, 'pointerdown', { y: 500 })
      await m.pointer(sp, 'pointermove', { y: 501 })
      await m.pointer(sp, 'pointermove', { y: 540 })
      await m.pointer(sp, 'pointermove', { y: 460 })
      await m.pointer(sp, 'pointerup', { y: 460 })
      assert.equal(m.probe.chat?.chatMin, false, 'a drag inside the band is not the person collapse')
      assert.equal(m.probe.chat?.squeezed, true)
      await m.key(sp, 'ArrowDown')
      await m.key(sp, 'Home')
      assert.equal(m.probe.chat?.chatMin, false, 'ArrowDown and Home on a squeezed bar change nothing')
      assert.equal(m.probe.chat?.squeezed, true)
      assert.equal(JSON.parse(store.map.get(SIZES_KEY) ?? '').chat, 300, 'the person height is kept')
      // the room comes back: the chat opens at its height
      await m.refit(800)
      assert.equal(m.probe.chat?.squeezed, false)
      assert.equal(m.probe.chat?.chatMin, false)
      assert.ok(!m.chat().classList.contains(MIN))
      assert.equal(basisOf(m.chat()), 300, 'back at the height the person set')
    } finally { await m.unmount() }
  })
})
