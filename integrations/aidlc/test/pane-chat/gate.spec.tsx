/**
 * The mini chat inside the pane's update gate (MASTER-PLAN D.1 "one render per frame", requests/A08a.md
 * items 17 and 20): with the React act environment off, the gate coalesces per frame on a frame host the
 * test steps, and commits are counted with a React Profiler around the chat.
 *
 * - Feed pushes in one frame: the first is drawn at once, the rest by one commit in the next frame, with
 *   the newest feed (the chat reads the gated snapshot, never the live host).
 * - A squeeze report and the run dot (set outside React events) wait for the next frame when the frame
 *   already has its commit, and are drawn together by one commit.
 * - The notice line's timer is drawn through the gate too.
 * - Scrolling (and "Jump to latest") never re-renders.
 * - "Answer in chat" with the gate closed: the chat opens in the next frame's render and the field takes
 *   focus once that commit has drawn it open.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import { Profiler, type ReactElement } from 'react'
import { REDIRECT_MS, resetChatMemory, type MiniChatItem } from '../../src/pane/chat/index.js'
import { CHAT } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { assertChatClasses, ChatPane, chatRenders, FakeFrames, feed, sourceAt, StaticHost, watchChat, type Probe } from './helpers.js'

after(() => { env.cleanup() })
beforeEach(() => { resetChatMemory() })

const macrotask = (): Promise<void> => new Promise(r => { setImmediate(r) })
async function settle(n = 6): Promise<void> { for (let i = 0; i < n; i++) await macrotask() }

const AI = (key: string, t: string): MiniChatItem => ({ kind: 'assistant', key, text: t, full: t, streaming: false, old: false })
const rows = (host: HTMLElement): string[] => Array.from(host.querySelectorAll('.aidlc-cm-orch')).map(e => (e.textContent ?? '').trim())

interface Gated {
  host: HTMLElement
  frames: FakeFrames
  probe: Probe
  chat: StaticHost
  commits: () => number
  /** Runs the timers started with this delay (the notice line's hide: REDIRECT_MS), in order. */
  fireTimers: (ms: number) => void
  q: <T extends Element = HTMLElement>(id: string) => T
}

/** Mounts the chat with the gate on (act environment off for the test's duration) and always unmounts. */
async function withGatedChat(mode: 'box' | 'sheet', body: (g: Gated) => Promise<void>, items: MiniChatItem[] = [AI('a:1', 'One')]): Promise<void> {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
  const was = g.IS_REACT_ACT_ENVIRONMENT
  g.IS_REACT_ACT_ENVIRONMENT = false
  // the chat's own timers fire only when the test says so (React schedules its work through setImmediate)
  const realSet = g.setTimeout, realClear = g.clearTimeout
  let seq = 0
  const timers = new Map<number, { fn: () => void; ms: number }>()
  g.setTimeout = ((fn: () => void, ms = 0) => { const id = ++seq; timers.set(id, { fn, ms }); return id }) as unknown as typeof setTimeout
  g.clearTimeout = ((id: number) => { timers.delete(id) }) as unknown as typeof clearTimeout
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const frames = new FakeFrames()
  const engine = new MotionEngine({ frames, reduced: () => true })
  const probe: Probe = { wiring: null, squeezes: [] }
  const chat = new StaticHost(feed(items))
  const at = sourceAt('scn=general&at=27&mode=full')
  const view = at.view()
  at.dispose()
  let n = 0
  const el = (): ReactElement => <Profiler id="chat" onRender={() => { n++ }}><ChatPane view={view} host={chat} sessionId="s1" engine={engine} mode={mode} probe={probe} /></Profiler>
  const stopWatch = watchChat(host)
  const root = createRoot(host)
  try {
    root.render(el())
    await settle()
    // the mount's frame ends: the gate reopens
    frames.tick(); await settle()
    await body({
      host, frames, probe, chat, commits: () => n,
      fireTimers: (ms: number) => { const due = [...timers].filter(([, t]) => t.ms === ms); for (const [id] of due) timers.delete(id); for (const [, t] of due) t.fn() },
      q: <T extends Element = HTMLElement>(id: string): T => { const x = host.querySelector<T>(`[data-aidlc-id="${id}"]`); if (!x) throw new Error(`no ${id}`); return x },
    })
  } finally {
    stopWatch()
    root.unmount()
    host.remove()
    engine.dispose()
    g.setTimeout = realSet
    g.clearTimeout = realClear
    g.IS_REACT_ACT_ENVIRONMENT = was
  }
}

describe('mini chat: one commit per animation frame (D.1)', () => {
  it('feed pushes in one frame: the first at once, the rest by one commit in the next frame, newest feed', async () => {
    await withGatedChat('box', async c => {
      const c0 = c.commits()
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two')])); await settle()
      assert.equal(c.commits() - c0, 1, 'the first push of the frame is drawn at once')
      assert.deepEqual(rows(c.host), ['One', 'Two'])
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two'), AI('a:3', 'Three')])); await macrotask()
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two'), AI('a:3', 'Three'), AI('a:4', 'Four')])); await settle()
      assert.equal(c.commits() - c0, 1, 'no second commit in the frame')
      assert.deepEqual(rows(c.host), ['One', 'Two'], 'still the first push until the next frame')
      c.frames.tick(); await settle()
      assert.equal(c.commits() - c0, 2, 'one commit in the next frame')
      assert.deepEqual(rows(c.host), ['One', 'Two', 'Three', 'Four'], 'the newest feed')
      c.frames.tick(); await settle()
      c.frames.tick(); await settle()
      assert.equal(c.commits() - c0, 2, 'idle: nothing more')
    })
  })

  it('a squeeze report and the run dot in a frame that has its commit: one commit in the next frame', async () => {
    await withGatedChat('box', async c => {
      const c0 = c.commits()
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two')])); await settle()
      assert.equal(c.commits() - c0, 1)
      // the right column's fit pass reports a squeeze (FullShell calls it from a layout effect)
      c.probe.wiring!.onSqueeze(true, false)
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two'), AI('a:3', 'Three')]))
      await settle()
      assert.equal(c.commits() - c0, 1, 'both wait: the frame already has its commit')
      assert.equal(c.q('mc-min').getAttribute('aria-label'), CHAT.collapse)
      c.frames.tick(); await settle()
      assert.equal(c.q('mc-min').getAttribute('aria-label'), CHAT.expand, 'squeezed: the bar')
      assert.deepEqual(rows(c.host), ['One', 'Two', 'Three'])
      // the run dot is set by an effect of that commit: it waits for the frame after
      c.frames.tick(); await settle()
      assert.ok(c.q('mc-unread').classList.contains('aidlc-on'), 'the run dot')
      const total = c.commits() - c0
      assert.ok(total <= 3, `one commit per frame (got ${String(total)} over three frames)`)
      assert.equal(c.probe.wiring!.chatState.chatMin, false, 'a squeeze is never stored as a collapse')
    })
  })

  it('the notice line comes and goes through the gate; scrolling never re-renders', async () => {
    await withGatedChat('box', async c => {
      const c0 = c.commits()
      // a dropped file: the redirect line (a React event; the line is drawn in the gate's render)
      const files = { files: [{ name: 'a.png' }], types: ['Files'], items: [{ kind: 'file' }] }
      const drop = new env.window.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(drop, 'dataTransfer', { value: files })
      c.q('mc-b').dispatchEvent(drop); await settle()
      assert.equal(drop.defaultPrevented, true)
      assert.equal(c.host.querySelector('[data-notice]')?.getAttribute('data-notice'), 'files')
      const afterDrop = c.commits()
      assert.ok(afterDrop - c0 <= 1, 'one commit for the line')
      // scrolling: the chip and fades are set on the elements, nothing renders
      const b = c.q('mc-b')
      Object.defineProperty(b, 'clientHeight', { configurable: true, get: () => 100 })
      Object.defineProperty(b, 'scrollHeight', { configurable: true, get: () => 500 })
      Object.defineProperty(b, 'scrollTop', { configurable: true, get: () => 0, set: () => undefined })
      b.dispatchEvent(new env.window.Event('scroll', { bubbles: true })); await settle()
      assert.ok(c.q('mc-jump').classList.contains('aidlc-on'), 'Jump to latest')
      assert.equal(c.commits(), afterDrop, 'scrolling drew nothing through React')
      // the line hides on its timer: drawn through the gate
      c.frames.tick(); await settle()
      c.fireTimers(REDIRECT_MS); await settle()
      assert.equal(c.host.querySelector('[data-notice]'), null, 'the hint is back')
      assert.equal(c.commits() - afterDrop, 1)
    })
  })

  it("R2-4: the log root stays busy in the frame that completes a reply; the next frame clears it and says the reply, in one commit", async () => {
    await withGatedChat('box', async c => {
      const b = c.q('mc-b'), say = c.q('mc-say')
      const streaming = (t: string): MiniChatItem => ({ kind: 'assistant', key: 'a:2', text: t, full: '', streaming: true, old: false })
      c.chat.set(feed([AI('a:1', 'One'), streaming('Wri')])); await settle()
      assert.equal(b.getAttribute('aria-busy'), 'true', 'busy in the render the stream starts')
      c.frames.tick(); await settle()
      c.frames.tick(); await settle()
      c.chat.set(feed([AI('a:1', 'One'), streaming('Writing it')])); await settle()
      assert.equal(b.getAttribute('aria-busy'), 'true')
      c.frames.tick(); await settle()
      c.frames.tick(); await settle()
      const c0 = c.commits()
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Writing it all')])); await settle()
      assert.deepEqual(rows(c.host), ['One', 'Writing it all'], 'the completing commit drew the last words')
      assert.equal(b.getAttribute('aria-busy'), 'true', 'and kept the log busy')
      assert.equal(say.textContent, '', 'nothing said yet')
      c.frames.tick(); await settle()
      assert.equal(b.hasAttribute('aria-busy'), false, 'cleared in the next frame')
      assert.equal(say.textContent, 'Writing it all', 'the whole reply is said')
      assert.equal(c.commits() - c0, 2, 'one commit for the completion, one for busy and the spoken line')
      // the spoken line goes on its timer, through the gate
      c.frames.tick(); await settle()
      c.fireTimers(REDIRECT_MS); await settle()
      assert.equal(say.textContent, '')
    })
  })

  it('"Answer in chat" with the frame already drawn: the sheet opens in the next frame, then the field has focus', async () => {
    await withGatedChat('sheet', async c => {
      const box = c.q('r-chat')
      assert.ok(box.classList.contains('aidlc-min'), 'the sheet starts as its bar')
      c.chat.set(feed([AI('a:1', 'One'), AI('a:2', 'Two')])); await settle()   // this frame's commit
      c.chat.requestFocus(); await settle()
      assert.ok(box.classList.contains('aidlc-min'), 'waits for the next frame')
      assert.notEqual(env.window.document.activeElement, c.q('mc-t'))
      c.frames.tick(); await settle()
      assert.ok(!box.classList.contains('aidlc-min'), 'open')
      assert.equal(env.window.document.activeElement, c.q('mc-t'), 'the field has focus once it is drawn open')
    })
  })
})

// last: every state the gated runs above drew (node:test runs a file's tests in order)
describe('every chat render (gated)', () => {
  it('only pane classes and no empty class attribute', () => {
    assert.ok(assertChatClasses(chatRenders) > 0)
  })
})
