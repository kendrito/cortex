/**
 * The right column's yield order with the mini chat mounted (FINAL-DESIGN 3.2 step 3, 5.10; mockup fitRight
 * `busy` and `chatForce`): when the Now card is tall the chat falls to its 46 px bar, but never while the
 * field has focus or a draft, and a chat the person reopened (or that "Answer in chat" opened) stays open
 * until the room is back. A fall to the bar is never stored as the person's collapse. A session switch to a
 * session that holds a draft keeps the chat open, and so does leaving full screen or crossing 560 px with a
 * held draft and coming back (the field unmounts, the draft and `busy` stay). Reopened (by the person or when room is back), the list
 * lands on the newest message once the shell has shown the box again.
 *
 * jsdom has no layout: the column is 700 px, the inspector content 300 px, the Now card `now` px, and the
 * chat box is max(flex basis, min-height) with the `.mchat` / `.mchat.min` values when no inline style is set.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { act } from 'react'
import { resetChatMemory, setDraftOf, type MiniChatItem } from '../../src/pane/chat/index.js'
import { assertChatClasses, ChatPane, chatRenders, click, feed, mount, sourceAt, StaticHost, typeInto } from './helpers.js'

after(() => { env.cleanup() })
beforeEach(() => { resetChatMemory() })

const MIN = 'aidlc-min'
const sizes = { col: 700, insp: 300, now: 560 }

function chatHeight(el: HTMLElement): number {
  const min = el.classList.contains(MIN)
  const v = /([\d.]+)px/u.exec(el.style.flex)?.[1]
  const basis = v !== undefined ? parseFloat(v) : min ? 46 : 256
  const minH = el.style.minHeight !== '' ? parseFloat(el.style.minHeight) : min ? 46 : 200
  return Math.max(basis, minH)
}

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
  ;(globalThis as Record<string, unknown>).ResizeObserver = class { constructor(cb: () => void) { ros.push(cb) } observe(): void { /* the test fires it */ } disconnect(): void { /* nothing held */ } }
})
after(() => {
  const proto = env.window.HTMLElement.prototype
  for (const [k, d] of saved) { if (d) Object.defineProperty(proto, k, d); else delete (proto as unknown as Record<string, unknown>)[k] }
  delete (globalThis as Record<string, unknown>).ResizeObserver
})

async function full(now: number) {
  sizes.now = now
  ros.length = 0
  const at = sourceAt('scn=general&at=27&mode=full')
  const view = at.view()
  at.dispose()
  const host = new StaticHost(feed([{ kind: 'assistant', key: 'a:1', text: 'Working', full: 'Working', streaming: false, old: false }]))
  const m = await mount(({ engine, probe }) => <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode="full" probe={probe} />)
  const refit = async (n: number): Promise<void> => { sizes.now = n; await act(async () => { for (const cb of ros) cb() }) }
  const cur: { sid: string; mode: Mode } = { sid: 's1', mode: 'full' }
  const draw = async (): Promise<void> => { await m.render(<ChatPane view={view} host={host} sessionId={cur.sid} engine={m.engine} mode={cur.mode} probe={m.probe} />) }
  const switchTo = async (sid: string): Promise<void> => { cur.sid = sid; await draw() }
  /** Leaves full screen (`none`: the docked pane has no chat), crosses 560 px (`sheet`) or comes back (`full`). */
  const modeTo = async (mode: Mode): Promise<void> => { cur.mode = mode; await draw() }
  return { m, host, refit, switchTo, modeTo, chat: () => m.q('r-chat'), field: () => m.q<HTMLTextAreaElement>('mc-t') }
}
type Mode = 'full' | 'sheet' | 'none'

/**
 * Watches the right column's chat box (FullShell's, not the sheet's, whose bar is its own state) for a
 * `min` class at any moment, also one a later layout pass of the same commit took away again.
 */
function watchMin(root: HTMLElement): { hadMin: () => boolean; stop: () => void } {
  const seen: string[] = []
  const note = (r: MutationRecord): void => {
    const el = r.target as Element
    if (r.type === 'attributes' && el.getAttribute('data-aidlc-id') === 'r-chat' && !el.classList.contains('aidlc-sheet')) seen.push(r.oldValue ?? '')
  }
  const mo = new env.window.MutationObserver(recs => { for (const r of recs) note(r) })
  mo.observe(root, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true })
  const hadMin = (): boolean => {
    for (const r of mo.takeRecords()) note(r)
    if (seen.some(v => v.split(/\s+/u).includes(MIN))) return true
    const box = root.querySelector('[data-aidlc-id="r-chat"]')
    return box !== null && !box.classList.contains('aidlc-sheet') && box.classList.contains(MIN)
  }
  return { hadMin, stop: () => { mo.disconnect() } }
}

/**
 * The list box's geometry: nothing to scroll while the shell hides it (`min`: display:none), 100 px a row
 * when shown, 150 px tall; with `field`, the list gives up what the field grows past its one line (28 px).
 */
function listGeometry(b: HTMLElement, box: HTMLElement, field?: HTMLTextAreaElement): { top: number } {
  const st = { top: 0 }
  const shown = (): boolean => !box.classList.contains(MIN)
  const grown = (): number => { const h = field ? parseFloat(field.style.height) : NaN; return Number.isFinite(h) ? h - 28 : 0 }
  const sh = (): number => (shown() ? 100 * b.children.length : 0)
  const ch = (): number => (shown() ? 150 - grown() : 0)
  Object.defineProperty(b, 'clientHeight', { configurable: true, get: ch })
  Object.defineProperty(b, 'scrollHeight', { configurable: true, get: sh })
  Object.defineProperty(b, 'scrollTop', { configurable: true, get: () => st.top, set: (v: number) => { st.top = Math.max(0, Math.min(v, sh() - ch())) } })
  return st
}
const msg = (i: number): MiniChatItem => ({ kind: 'assistant', key: `a:${String(i)}`, text: `Line ${String(i)}`, full: `Line ${String(i)}`, streaming: false, old: false })

describe("the chat in the right column's yield order", () => {
  it("a tall Now card drops an idle chat to its bar; not stored as the person's collapse", async () => {
    const f = await full(560)
    try {
      assert.ok(f.chat().classList.contains(MIN))
      assert.equal(chatHeight(f.chat()), 46)
      assert.equal(f.m.probe.wiring?.chatState.chatMin, false)
      assert.equal(f.m.q('mc-min').getAttribute('aria-label'), 'Expand the chat', 'the chevron reads the squeeze')
      await f.refit(200)
      assert.ok(!f.chat().classList.contains(MIN), 'the room came back: it reopens by itself')
      assert.equal(chatHeight(f.chat()), 224)
    } finally { await f.m.unmount() }
  })

  it('never while the field holds a draft', async () => {
    setDraftOf('s1', 'half a thought')
    const f = await full(560)
    try {
      assert.equal(f.m.probe.wiring?.chatState.busy, true)
      assert.ok(!f.chat().classList.contains(MIN))
      assert.equal(chatHeight(f.chat()), 200, 'it keeps 200 px; the Now card scrolls inside itself instead')
      await typeInto(f.field(), '')
      await act(async () => { f.field().blur() })
      assert.equal(f.m.probe.wiring?.chatState.busy, false)
      assert.ok(f.chat().classList.contains(MIN), 'empty and blurred: it yields')
    } finally { await f.m.unmount() }
  })

  it('never while the field has focus', async () => {
    const f = await full(200)
    try {
      assert.ok(!f.chat().classList.contains(MIN))
      await act(async () => { f.field().focus() })
      assert.equal(f.m.probe.wiring?.chatState.busy, true)
      await f.refit(560)
      assert.ok(!f.chat().classList.contains(MIN), 'focused: stays open')
      await act(async () => { f.field().blur() })
      assert.ok(f.chat().classList.contains(MIN))
    } finally { await f.m.unmount() }
  })

  it('"Answer in chat" reopens a squeezed chat, focuses the field and keeps it open until the room is back', async () => {
    const f = await full(560)
    try {
      assert.ok(f.chat().classList.contains(MIN))
      await act(async () => { f.host.requestFocus(); await new Promise(r => { setTimeout(r, 5) }) })
      assert.equal(f.m.probe.wiring?.chatState.chatForce, true)
      assert.ok(!f.chat().classList.contains(MIN))
      assert.equal(env.window.document.activeElement, f.field())
      await act(async () => { f.field().blur() })
      assert.ok(!f.chat().classList.contains(MIN), 'forced open: blurring does not drop it')
      await f.refit(200)
      assert.equal(f.m.probe.wiring?.chatState.chatForce, false, 'the room came back: the override is forgotten')
    } finally { await f.m.unmount() }
  })

  it("a switch to a session that holds a draft keeps the chat open from the switch's first layout", async () => {
    setDraftOf('s2', 'held in s2')
    const f = await full(560)
    try {
      assert.ok(f.chat().classList.contains(MIN), 's1 is idle: it yields to the tall Now card')
      const before = f.m.probe.squeezes.length
      await f.switchTo('s2')
      assert.ok(f.m.probe.squeezes.slice(before).every(([sq]) => !sq), 'never squeezed after the switch, not even for one layout')
      assert.equal(f.field().value, 'held in s2')
      assert.equal(f.m.probe.wiring?.chatState.busy, true, "busy from the new session's draft")
      assert.ok(!f.chat().classList.contains(MIN), 'a held draft never yields (FINAL-DESIGN 3.2)')
      await f.switchTo('s1')
      assert.equal(f.m.probe.wiring?.chatState.busy, false)
      assert.ok(f.chat().classList.contains(MIN), 'back to the idle session: it yields again')
    } finally { await f.m.unmount() }
  })

  it("leaving full screen with a held draft and coming back: the chat never yields, not even for one layout", async () => {
    const f = await full(560)
    try {
      assert.ok(f.chat().classList.contains(MIN), 'idle: it yields to the tall Now card')
      await typeInto(f.field(), 'half a thought')
      assert.ok(!f.chat().classList.contains(MIN), 'a draft: open')
      const w = watchMin(f.m.host)
      const before = f.m.probe.squeezes.length
      await f.modeTo('none')
      assert.equal(f.m.host.querySelector('[data-aidlc-id="mc-t"]'), null, 'no chat outside full screen')
      assert.equal(f.m.probe.wiring?.chatState.busy, true, 'the held draft keeps busy while no field is mounted')
      await f.modeTo('full')
      assert.ok(f.m.probe.squeezes.slice(before).every(([sq]) => !sq), 'never squeezed on the way back, not even for one layout')
      assert.equal(f.field().value, 'half a thought', 'the draft is back')
      assert.equal(f.m.probe.wiring?.chatState.busy, true)
      assert.ok(!w.hadMin(), 'the box never showed its bar (FINAL-DESIGN 3.2: a held draft never yields)')
      assert.equal(chatHeight(f.chat()), 200, 'it keeps 200 px')
      w.stop()
    } finally { await f.m.unmount() }
  })

  it("crossing 560 px with a held draft (right column to sheet and back): busy throughout, never squeezed", async () => {
    const f = await full(560)
    try {
      await typeInto(f.field(), 'half a thought')
      assert.ok(!f.chat().classList.contains(MIN), 'a draft: open')
      const w = watchMin(f.m.host)
      const before = f.m.probe.squeezes.length
      await f.modeTo('sheet')
      assert.ok(f.chat().classList.contains('aidlc-sheet'), 'the narrow sheet')
      assert.equal(f.field().value, 'half a thought', 'the sheet field holds the draft')
      assert.equal(f.m.probe.wiring?.chatState.busy, true, 'busy across the crossing')
      await f.modeTo('full')
      assert.ok(f.m.probe.squeezes.slice(before).every(([sq]) => !sq), 'never squeezed after the sheet, not even for one layout')
      assert.equal(f.field().value, 'half a thought')
      assert.equal(f.m.probe.wiring?.chatState.busy, true)
      assert.ok(!w.hadMin(), 'the right column box never showed its bar')
      assert.equal(chatHeight(f.chat()), 200)
      w.stop()
      await typeInto(f.field(), '')
      assert.equal(f.m.probe.wiring?.chatState.busy, false, 'the draft cleared: it may yield again')
      assert.ok(f.chat().classList.contains(MIN))
    } finally { await f.m.unmount() }
  })

  it("leaving full screen with focus and no draft lets it yield on return", async () => {
    const f = await full(200)
    try {
      await act(async () => { f.field().focus() })
      assert.equal(f.m.probe.wiring?.chatState.busy, true)
      await f.modeTo('none')
      assert.equal(f.m.probe.wiring?.chatState.busy, false, 'focus left with the field and nothing is held')
      sizes.now = 560
      await f.modeTo('full')
      assert.ok(f.chat().classList.contains(MIN), 'idle on return: it yields to the tall Now card')
    } finally { await f.m.unmount() }
  })
})

describe('the list after the box is shown again', () => {
  it("reopened from its bar by the person: the newest message once the box is shown (min removed after the chat's own effects)", async () => {
    const f = await full(200)
    try {
      const b = f.m.q('mc-b')
      const st = listGeometry(b, f.chat())
      assert.ok(!f.chat().classList.contains(MIN))
      await click(f.m.q('mc-min'))
      assert.ok(f.chat().classList.contains(MIN), 'collapsed by the person')
      const items: MiniChatItem[] = [msg(1)]
      for (let i = 2; i <= 6; i++) { items.push(msg(i)); await act(async () => { f.host.set(feed([...items])) }) }
      assert.equal(st.top, 0, 'hidden: there is nothing to scroll')
      await click(f.m.q('mc-min'))
      assert.ok(!f.chat().classList.contains(MIN), 'open again')
      await act(async () => { for (const cb of ros) cb() })   // the browser reports the box shown again
      assert.equal(st.top, 600 - 150, 'at the newest message')
      assert.ok(b.classList.contains('aidlc-fade-t') && !b.classList.contains('aidlc-fade-b'), 'fades follow')
      assert.ok(!f.m.q('mc-jump').classList.contains('aidlc-on'), 'no "Jump to latest"')
    } finally { await f.m.unmount() }
  })

  it('a squeeze lifts: the newest message once the box is shown; a person reading older lines is left there', async () => {
    const f = await full(560)
    try {
      const b = f.m.q('mc-b')
      const st = listGeometry(b, f.chat())
      assert.ok(f.chat().classList.contains(MIN), 'squeezed')
      const items: MiniChatItem[] = [msg(1)]
      for (let i = 2; i <= 5; i++) { items.push(msg(i)); await act(async () => { f.host.set(feed([...items])) }) }
      await f.refit(200)
      await act(async () => { for (const cb of ros) cb() })
      assert.ok(!f.chat().classList.contains(MIN))
      assert.equal(st.top, 500 - 150)
      // the person scrolls up; a resize then keeps the place
      st.top = 0
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      await act(async () => { for (const cb of ros) cb() })
      assert.equal(st.top, 0, 'not pinned: the list stays where the person is reading')
    } finally { await f.m.unmount() }
  })
})

/**
 * The field's own geometry, for the tests below: 19 px a line plus 8 px padding while its box is shown (the
 * mockup's 13px/19px font and 4 px padding), and no box at all under `display:none` (`min` on its box):
 * scrollHeight 0, no client rects.
 */
function fieldGeometry(): () => void {
  const proto = env.window.HTMLTextAreaElement.prototype
  const shown = (t: HTMLTextAreaElement): boolean => { const box = t.closest('[data-aidlc-id="r-chat"]'); return box !== null && !box.classList.contains(MIN) }
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: function (this: HTMLTextAreaElement) { return shown(this) ? 19 * this.value.split('\n').length + 8 : 0 } })
  Object.defineProperty(proto, 'getClientRects', { configurable: true, writable: true, value: function (this: HTMLTextAreaElement) { return shown(this) ? [{ width: 300, height: 28 }] : [] } })
  return () => {
    delete (proto as unknown as Record<string, unknown>).scrollHeight
    delete (proto as unknown as Record<string, unknown>).getClientRects
  }
}

async function sheet() {
  ros.length = 0
  const at = sourceAt('scn=general&at=27&mode=full')
  const view = at.view()
  at.dispose()
  const host = new StaticHost(feed([msg(1)]))
  const m = await mount(({ engine, probe }) => <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode="sheet" probe={probe} />)
  return { m, chat: () => m.q('r-chat'), field: () => m.q<HTMLTextAreaElement>('mc-t') }
}

/** Every inline height the field had from now on (each old value, then the current one). */
function watchHeights(t: HTMLTextAreaElement): () => string[] {
  const seen: string[] = []
  const height = (css: string | null): string => /height:\s*([^;]+)/u.exec(css ?? '')?.[1]?.trim() ?? ''
  const mo = new env.window.MutationObserver(recs => { for (const r of recs) seen.push(height(r.oldValue)) })
  mo.observe(t, { attributes: true, attributeFilter: ['style'], attributeOldValue: true })
  return () => { for (const r of mo.takeRecords()) seen.push(height(r.oldValue)); mo.disconnect(); return [...seen, t.style.height] }
}

describe("the field's height when its box is shown, and the list while the field grows", () => {
  let restore: () => void = () => undefined
  before(() => { restore = fieldGeometry() })
  after(() => { restore() })

  it("the sheet opened from its bar: an empty field is one line, 28 px, as in the mockup", async () => {
    const s = await sheet()
    try {
      assert.ok(s.chat().classList.contains(MIN), 'the sheet starts as its bar')
      assert.equal(s.field().style.height, '28px', 'measured under display:none on mount: one line')
      // a height taken before the box was shown (A21-p4-r3: the harness sheet drew the field 34 px tall)
      s.field().style.height = '34px'
      await click(s.m.q('mc-min'))
      assert.ok(!s.chat().classList.contains(MIN), 'open')
      assert.equal(s.field().style.height, '28px', 'measured again once shown: 28 px, the mockup chat-sheet-open field')
    } finally { await s.m.unmount() }
  })

  it("the sheet opened from its bar with a held three-line draft: the field takes its three lines once shown", async () => {
    setDraftOf('s1', 'Use ISO dates\nand UTC\neverywhere')
    const s = await sheet()
    try {
      assert.equal(s.field().value, 'Use ISO dates\nand UTC\neverywhere')
      assert.equal(s.field().style.height, '28px', 'nothing to read under display:none')
      await click(s.m.q('mc-min'))
      assert.equal(s.field().style.height, '65px', 'three lines once the sheet is open')
      await click(s.m.q('mc-min'))
      assert.ok(s.chat().classList.contains(MIN), 'back to its bar')
      assert.equal(s.field().style.height, '65px', 'collapsing does not measure a hidden field')
      await click(s.m.q('mc-min'))
      assert.equal(s.field().style.height, '65px')
    } finally { await s.m.unmount() }
  })

  it("the right column reopened by the person with a held three-line draft: never shrunk to one line", async () => {
    setDraftOf('s1', 'a\nb\nc')
    const f = await full(200)
    try {
      assert.ok(!f.chat().classList.contains(MIN))
      assert.equal(f.field().style.height, '65px', 'measured on mount, shown')
      await click(f.m.q('mc-min'))
      assert.ok(f.chat().classList.contains(MIN), 'collapsed by the person')
      const heights = watchHeights(f.field())
      await click(f.m.q('mc-min'))
      assert.ok(!f.chat().classList.contains(MIN), 'open again')
      const seen = heights()
      assert.ok(!seen.includes('28px'), `never one line on the way back (saw ${seen.join(', ')})`)
      assert.equal(f.field().style.height, '65px')
    } finally { await f.m.unmount() }
  })

  // The field mounted while its box is the bar (display:none): its mount measure gives one line (28 px). The
  // right column's box drops `min` in FullShell's layout pass, after the chat's own layout effects, and for a
  // gate-driven commit React's passive effects run after paint. The field's MutationObserver on the box's
  // class measures in a microtask: after the whole commit, before paint. Here `min` is removed straight from
  // the box, as FullShell's layout pass does, with no React render at all, and one microtask is flushed.
  async function shownBeforePaint(box: HTMLElement, t: HTMLTextAreaElement): Promise<void> {
    box.classList.remove(MIN)
    await Promise.resolve()
    assert.equal(t.style.height, '65px', 'measured in the microtask after the box was shown, with no React effect')
    box.classList.add(MIN)
    await Promise.resolve()
    assert.equal(t.style.height, '65px', 'back to its bar: a hidden field is never measured')
  }

  it("a session switch into a collapsed chat with a held three-line draft: three lines the moment the box is shown", async () => {
    const f = await full(200)
    try {
      await f.switchTo('s2')
      await click(f.m.q('mc-min'))
      assert.ok(f.chat().classList.contains(MIN), 's2 collapsed by the person')
      await f.switchTo('s1')
      await click(f.m.q('mc-min'))
      assert.ok(f.chat().classList.contains(MIN), 's1 collapsed by the person')
      setDraftOf('s2', 'a\nb\nc')
      await f.switchTo('s2')
      assert.ok(f.chat().classList.contains(MIN), 's2 remembers the collapse')
      assert.equal(f.field().value, 'a\nb\nc')
      assert.equal(f.field().style.height, '28px', 'mounted under display:none: one line')
      await shownBeforePaint(f.chat(), f.field())
    } finally { await f.m.unmount() }
  })

  it("full screen entered with the person collapse remembered and a held three-line draft: three lines the moment the box is shown", async () => {
    const first = await full(200)
    try {
      await click(first.m.q('mc-min'))
      assert.ok(first.chat().classList.contains(MIN), 'collapsed by the person')
    } finally { await first.m.unmount() }
    setDraftOf('s1', 'a\nb\nc')
    const f = await full(200)
    try {
      assert.ok(f.chat().classList.contains(MIN), 'mounted as its bar (the remembered collapse)')
      assert.equal(f.field().value, 'a\nb\nc')
      assert.equal(f.field().style.height, '28px', 'mounted under display:none: one line')
      await shownBeforePaint(f.chat(), f.field())
    } finally { await f.m.unmount() }
  })

  // FINAL-DESIGN 5.10 "stays scrolled to the newest message unless the person scrolled up". The mockup's
  // autoGrow leaves scrollTop as it was (chat-grow: mockup 84, build 159): a recorded deviation
  // (requests/A21.md item 27, notes/A21.md p4-r4).
  it("the field grows from one line to five: a pinned list stays at the newest message", async () => {
    const f = await full(200)
    try {
      const b = f.m.q('mc-b')
      const st = listGeometry(b, f.chat(), f.field())
      const items: MiniChatItem[] = [msg(1)]
      for (let i = 2; i <= 4; i++) { items.push(msg(i)); await act(async () => { f.host.set(feed([...items])) }) }
      assert.equal(f.field().style.height, '28px')
      assert.equal(st.top, 400 - 150, 'pinned at the newest message')
      await typeInto(f.field(), 'one\ntwo\nthree\nfour\nfive')
      assert.equal(f.field().style.height, '103px', 'five lines')
      assert.equal(b.clientHeight, 75, 'the list gave the field its 75 px')
      await act(async () => { for (const cb of ros) cb() })   // the browser reports the list box resized
      assert.equal(st.top, b.scrollHeight - b.clientHeight, 'still at the newest message')
      assert.equal(st.top, 325)
      assert.ok(!f.m.q('mc-jump').classList.contains('aidlc-on'), 'no "Jump to latest"')
    } finally { await f.m.unmount() }
  })

  it("the field grows from one line to five while the person reads older lines: the list is left there", async () => {
    const f = await full(200)
    try {
      const b = f.m.q('mc-b')
      const st = listGeometry(b, f.chat(), f.field())
      const items: MiniChatItem[] = [msg(1)]
      for (let i = 2; i <= 4; i++) { items.push(msg(i)); await act(async () => { f.host.set(feed([...items])) }) }
      st.top = 0
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      assert.ok(f.m.q('mc-jump').classList.contains('aidlc-on'), '"Jump to latest" while reading older lines')
      await typeInto(f.field(), 'one\ntwo\nthree\nfour\nfive')
      assert.equal(f.field().style.height, '103px')
      await act(async () => { for (const cb of ros) cb() })
      assert.equal(st.top, 0, 'scrollTop unchanged')
      assert.ok(f.m.q('mc-jump').classList.contains('aidlc-on'), 'the chip stays on')
    } finally { await f.m.unmount() }
  })
})

// last: every state the yield runs above drew (node:test runs a file's tests in order)
describe('every chat render (yield)', () => {
  it('only pane classes and no empty class attribute', () => {
    assert.ok(assertChatClasses(chatRenders) > 0)
  })
})
