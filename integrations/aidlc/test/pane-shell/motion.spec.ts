/**
 * Motion rule tests with a fake clock (MASTER-PLAN C.1 "fake-clock tests of the duration rule and of
 * enter-once"; FINAL-DESIGN 10 r2-r4): the distance rule, the column speed budget (0.5 px/ms, at most
 * 5 px between frames, retargeting continues from where a block is drawn), the shared clocks (no idle
 * frames, one 1 Hz timer), and the layout engine on a DOM: grow in once, fold out where it was, grow back,
 * emptied blocks keep their content until they have folded, reduced motion lands everything at once.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import {
  armWake, durFor, FrameClock, LM_DT, LM_V, MotionEngine, MS, reseatDuration, SecondClock, simulate, stepDt, stepMotion, type FrameHost, type MotionState, type TimerHost,
} from '../../src/pane/motion/index.js'
import { installDom } from './helpers.js'

describe('distance rule (durFor)', () => {
  it('is max(base, 2.6 ms per px), capped at 2.2 s', () => {
    assert.equal(durFor(0, 300), 300)
    assert.equal(durFor(100, 300), 300)          // 260 < 300
    assert.equal(durFor(200, 300), 520)          // 2.6 ms per px
    assert.equal(durFor(-200, 300), 520)         // both directions
    assert.equal(durFor(2000, 560), 2200)        // cap
    assert.equal(MS.maxGlide, 2200)
  })
  it('keeps every glide under about 10 px per 60 Hz frame (linear bound)', () => {
    for (const d of [20, 140, 236, 600, 846]) assert.ok(d / (durFor(d, 350) / (1000 / 60)) <= 6.5, String(d))
  })
  it('a worker re-seat lasts max(560 ms, 2.6 ms per px) and fades in 400 ms', () => {
    assert.equal(reseatDuration(100), '560ms, 400ms')
    assert.equal(reseatDuration(236), '614ms, 400ms')
  })
})

const block = (cur: number, tgt: number, root: unknown = 'col'): MotionState => ({ cur, tgt, v: 0, root })

describe('speed budget (r4)', () => {
  // Durations are motion time: one step covers at most 10 ms, so on a 100 Hz (or faster) display they are
  // wall time; at 60 Hz each 16.7 ms frame advances 10 ms (about 0.3 px/ms, the mockup's own note).
  it('a one-row change lands in about 300 ms', () => {
    const r = simulate([block(0, 40)], 10)
    assert.ok(r.ms >= 150 && r.ms <= 450, `${String(r.ms)} ms`)
    assert.ok(simulate([block(0, 40)]).ms <= 750, 'and under 0.75 s at 60 Hz')
  })
  it('a 300 px block takes about 0.7 s', () => {
    const r = simulate([block(0, 300)], 10)
    assert.ok(r.ms >= 600 && r.ms <= 1000, `${String(r.ms)} ms`)
  })
  it('never moves more than 5 px between two drawn frames, even after long frames', () => {
    for (const frame of [1000 / 60, 1000 / 30, 50, 200]) {
      const r = simulate([block(0, 600), block(400, 0)], frame)
      assert.ok(r.maxStep <= LM_V * LM_DT + 1e-9, `frame ${String(frame)}: ${String(r.maxStep)} px`)
    }
    assert.equal(stepDt(1000, 0), 16)
    assert.equal(stepDt(1250, 1000), LM_DT)
  })
  it('shares one budget per column: the summed speed stays at or under 0.5 px/ms', () => {
    const r = simulate([block(0, 300), block(0, 200), block(500, 100)])
    assert.ok(r.maxColumnSpeed <= LM_V + 1e-9, String(r.maxColumnSpeed))
  })
  it('columns do not share a budget', () => {
    const a = block(0, 300, 'left'), b = block(0, 300, 'right')
    for (let i = 0; i < 40; i++) stepMotion([a, b], 10)
    assert.ok(Math.abs(a.cur - b.cur) < 1e-9 && a.cur > 100, 'both moved at full speed')
  })
  it('new data retargets: a block continues from where it is drawn, with its speed', () => {
    const m = block(0, 300)
    for (let i = 0; i < 20; i++) stepMotion([m], 10)
    const cur = m.cur, v = m.v
    m.tgt = 120 // the target moved while it was in flight
    stepMotion([m], 10)
    assert.ok(Math.abs(m.cur - cur) <= 5 && m.cur > cur - 1e-9, 'no jump, no restart')
    assert.ok(v > 0.3, 'it was moving')
    const r = simulate([m])
    assert.ok(r.ms < 1000)
    assert.equal(m.cur, 120)
  })
  it('lands exactly on the target and never overshoots', () => {
    const m = block(0, 37.3)
    let maxSeen = 0
    for (let i = 0; i < 200; i++) { stepMotion([m], 10); maxSeen = Math.max(maxSeen, m.cur) }
    assert.equal(m.cur, 37.3)
    assert.ok(maxSeen <= 37.3 + 1e-9)
  })
})

class FakeFrames implements FrameHost {
  t = 0
  private seq = 0
  private cbs = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const id = ++this.seq; this.cbs.set(id, cb); return id }
  caf(id: number): void { this.cbs.delete(id) }
  get pending(): number { return this.cbs.size }
  tick(ms = 1000 / 60): void { this.t += ms; const all = [...this.cbs.values()]; this.cbs.clear(); for (const cb of all) cb(this.t) }
  run(maxFrames = 2000): number { let n = 0; while (this.cbs.size && n < maxFrames) { this.tick(); n++ } return n }
}

describe('shared clocks', () => {
  it('the frame clock runs only while something moves', () => {
    const f = new FakeFrames(); const c = new FrameClock(f)
    assert.equal(f.pending, 0)
    let n = 0
    c.run(() => ++n < 5)
    assert.equal(c.active, true)
    f.run()
    assert.equal(n, 5)
    assert.equal(f.pending, 0, 'no idle frames once the motion ended')
    const frames = c.frameCount
    f.tick(); f.tick()
    assert.equal(c.frameCount, frames)
  })
  it('the 1 Hz clock ticks once a second while on, never while off', () => {
    let t = 0; const q: { at: number; fn: () => void; id: number }[] = []; let id = 0
    const host: TimerHost = { now: () => t, setTimeout: (fn, ms) => { q.push({ at: t + ms, fn, id: ++id }); return id }, clearTimeout: h => { const i = q.findIndex(e => e.id === h); if (i >= 0) q.splice(i, 1) } }
    const advance = (ms: number): void => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const e = q[0]; if (!e || e.at > end) break; q.shift(); t = e.at; e.fn() } t = end }
    let ticks = 0
    const c = new SecondClock(host, () => { ticks++ })
    advance(5000); assert.equal(ticks, 0)
    t = 5200; c.set(true)
    advance(3000); assert.equal(ticks, 3)
    c.set(false); advance(5000); assert.equal(ticks, 3)
    assert.equal(q.length, 0, 'no timer left')
  })
})

describe("the wake timer (armWake, D.1: no frame callbacks while idle)", () => {
  function timers() {
    let t = 0; const q: { at: number; fn: () => void; id: number }[] = []; let id = 0; const set: number[] = []
    const host: TimerHost = { now: () => t, setTimeout: (fn, ms) => { set.push(ms); q.push({ at: t + ms, fn, id: ++id }); return id }, clearTimeout: h => { const i = q.findIndex(e => e.id === h); if (i >= 0) q.splice(i, 1) } }
    const advance = (ms: number): void => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const e = q[0]; if (!e || e.at > end) break; q.shift(); t = e.at; e.fn() } t = end }
    return { host, advance, q, set, now: () => t }
  }
  it("a frozen simulated clock with the due time ahead: one fire, no draw, then no timer at all", () => {
    const T = timers(); let draws = 0
    const stop = armWake(T.host, 5000, () => 4000, true, () => { draws++ })
    assert.deepEqual(T.set, [1000], 'one wait of max(20, min(1000, left))')
    T.advance(1000)
    assert.equal(draws, 0, 'no draw (no render, no frame booked) while the clock stands still')
    assert.equal(T.q.length, 0, 'the clock has not moved since the arm: the timer stops')
    T.advance(10_000)
    assert.equal(draws, 0)
    assert.equal(T.set.length, 1, 'nothing re-armed for the rest of the run')
    assert.equal(T.q.length, 0)
    stop()
    assert.equal(T.q.length, 0, 'the cancel after the stop is harmless')
  })
  it("a frozen simulated clock with a 5 ms lead: one 20 ms wait, then nothing", () => {
    const T = timers(); let draws = 0
    armWake(T.host, 4005, () => 4000, true, () => { draws++ })
    assert.deepEqual(T.set, [20], 'first wait at least 20 ms')
    T.advance(10_000)
    assert.equal(draws, 0)
    assert.deepEqual(T.set, [20], 'no recheck on a clock that stands still')
    assert.equal(T.q.length, 0)
  })
  it("the cancel before the fire clears the one timer", () => {
    const T = timers(); let draws = 0
    const stop = armWake(T.host, 5000, () => 4000, true, () => { draws++ })
    assert.equal(T.q.length, 1)
    stop()
    assert.equal(T.q.length, 0)
    T.advance(5000)
    assert.equal(draws, 0)
  })
  it("a moving simulated clock with 1500 ms left: waits 1000, then max(20, min(1000, left)), draws at the due time", () => {
    // the scripted clock runs at real pace from 3500 (due at 5000)
    const T = timers(); let draws = 0; let drawnAt = -1
    const clock = (): number => 3500 + T.now()
    armWake(T.host, 5000, clock, true, () => { draws++; drawnAt = clock() })
    assert.deepEqual(T.set, [1000])
    T.advance(1000)
    assert.equal(draws, 0, 'still 500 ms ahead: no draw')
    assert.deepEqual(T.set, [1000, 500], 'the clock moved: re-armed at the time left, not a flat second')
    T.advance(500)
    assert.equal(draws, 1)
    assert.equal(drawnAt, 5000, 'drawn at the due time')
    T.advance(5000)
    assert.equal(draws, 1, 'nothing re-armed after the draw')
    assert.equal(T.q.length, 0)
  })
  it("a simulated clock at another pace re-arms with min(1000, left) each time it has moved", () => {
    // half real pace from 4000 (due at 5000): 1000 left -> 1000, 500 left -> 500, 250 -> 250 ...
    const T = timers(); let draws = 0
    const clock = (): number => 4000 + T.now() / 2
    armWake(T.host, 5000, clock, true, () => { draws++ })
    T.advance(1999)
    assert.equal(draws, 0)
    assert.deepEqual(T.set.slice(0, 3), [1000, 500, 250])
    assert.ok(T.set.every(ms => ms >= 20 && ms <= 1000), 'every wait between 20 ms and a second')
    T.advance(2000)
    assert.equal(draws, 1)
    assert.equal(T.q.length, 0)
  })
  it("a simulated clock that stops partway: the next fire that finds it unmoved stops the timer", () => {
    const T = timers(); let draws = 0; let moving = true; let c = 3000
    const clock = (): number => (moving ? 3000 + T.now() : c)
    armWake(T.host, 5000, clock, true, () => { draws++ })
    T.advance(1000)
    assert.deepEqual(T.set, [1000, 1000], 'moved: re-armed')
    c = clock(); moving = false
    T.advance(10_000)
    assert.equal(draws, 0)
    assert.deepEqual(T.set, [1000, 1000], 'the fire after the stop found the clock unmoved: no re-arm')
    assert.equal(T.q.length, 0)
  })
  it("real time: due at the exact delay; a timeout that fires early re-arms silently", () => {
    const T = timers(); let draws = 0
    armWake(T.host, 300, () => T.now(), false, () => { draws++ })
    assert.equal(T.set[0], 300)
    T.advance(300)
    assert.equal(draws, 1)
    // the wall clock slews 50 ms behind the timer clock: the first fire finds the due time ahead
    const S = timers(); let n = 0; let slew = 0
    armWake(S.host, 300, () => S.now() - slew, false, () => { n++ })
    assert.equal(S.set[0], 300)
    slew = 50
    S.advance(300)
    assert.equal(n, 0, 'early fire: no draw')
    assert.equal(S.set[1], 50, 're-armed at max(20, left)')
    S.advance(50)
    assert.equal(n, 1)
    assert.equal(S.q.length, 0)
  })
})

describe('layout engine (DOM)', () => {
  let dom: ReturnType<typeof installDom>
  const nat = new WeakMap<Element, number>()
  before(() => {
    dom = installDom()
    const proto = dom.window.HTMLElement.prototype
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : (nat.get(this) ?? 0) } })
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return nat.get(this) ?? 0 } })
  })
  after(() => { dom.cleanup() })

  const measure = { box: (el: HTMLElement) => ({ H: nat.get(el) ?? 0, pt: 0, pb: 0, mt: 0, mb: 0 }) }
  function setup(reduced = false) {
    const frames = new FakeFrames()
    const engine = new MotionEngine({ frames, measure, reduced: () => reduced })
    const doc = dom.window.document
    const col = doc.createElement('div'); col.setAttribute('data-aidlc-id', 'r-scroll'); doc.body.appendChild(col)
    const row = (key: string, h: number): HTMLElement => { const el = doc.createElement('div'); el.setAttribute('data-flip', key); nat.set(el, h); return el }
    return { frames, engine, col, row }
  }

  it('the first paint never animates: nothing moves before arm()', () => {
    const { engine, col, row, frames } = setup()
    const a = row('a', 40)
    let done = false
    col.appendChild(a)
    engine.foldOut(a, () => { done = true })
    assert.equal(done, true)
    assert.equal(frames.pending, 0)
  })

  it('a new row grows in from zero, once; the clock stops when it lands', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const s0 = engine.snap(col)
    const a = row('a', 40); col.appendChild(a)
    engine.settle(col, s0)
    assert.equal(parseFloat(a.style.height), 0)
    assert.equal(a.style.opacity, '0')
    let prev = 0, maxStep = 0
    while (frames.pending) { frames.tick(); const h = parseFloat(a.style.height || '40'); maxStep = Math.max(maxStep, h - prev); prev = h }
    assert.ok(maxStep <= 5 + 1e-6, `step ${String(maxStep)}`)
    assert.equal(a.style.height, '', 'inline motion styles are restored when it lands')
    assert.equal(engine.size, 0)
    // enter once: a second update that does not change it starts nothing
    const s1 = engine.snap(col)
    engine.settle(col, s1)
    assert.equal(engine.size, 0)
    assert.equal(frames.pending, 0)
  })

  it('a height change animates from what was drawn and lands on the new height', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 40); col.appendChild(a)
    const s0 = engine.snap(col)
    nat.set(a, 140)
    engine.settle(col, s0)
    assert.equal(parseFloat(a.style.height), 40)
    const n = frames.run()
    assert.ok(n > 10, 'it took several frames')
    assert.equal(a.style.height, '')
    assert.equal(a.offsetHeight, 140)
  })

  it('a leaving row folds out where it is, then asks to be removed', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 40); col.appendChild(a)
    let removed = 0
    engine.foldOut(a, () => { removed++ })
    assert.ok(a.classList.contains('aidlc-folding'))
    assert.equal(removed, 0)
    frames.run()
    assert.equal(removed, 1)
    assert.equal(parseFloat(a.style.height), 0)
  })

  it('a folding row that is wanted again grows back from where it is', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 40); col.appendChild(a)
    let removed = 0
    engine.foldOut(a, () => { removed++ })
    for (let i = 0; i < 6; i++) frames.tick()
    const mid = parseFloat(a.style.height)
    assert.ok(mid > 0 && mid < 40)
    engine.revive(a)
    assert.ok(!a.classList.contains('aidlc-folding'))
    frames.tick()
    assert.ok(Math.abs(parseFloat(a.style.height) - mid) <= 5, 'no snap')
    frames.run()
    assert.equal(removed, 0)
  })

  it('an emptied block keeps its content until it has folded (no hole, no snap)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('det', 60); a.setAttribute('data-ah', ''); col.appendChild(a)
    const s0 = engine.snap(col)
    let cleared = 0
    engine.setEmptyPending(a, () => { cleared++ })
    engine.settle(col, s0)
    assert.equal(parseFloat(a.style.height), 60)
    assert.equal(cleared, 0)
    frames.run()
    assert.equal(cleared, 1)
    // held at 0 until the holder has cleared the content (its next render), never back at full height first
    assert.equal(parseFloat(a.style.height), 0, 'still drawn at 0 after the fold')
    engine.setEmptyPending(a, false)
    assert.equal(a.style.height, '', 'restored once the content is cleared')
  })

  it('flush() during the fold of an emptied block lands it at 0 and keeps it there until its content is cleared', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('det', 60); a.setAttribute('data-ah', ''); col.appendChild(a)
    const s0 = engine.snap(col)
    let cleared = 0
    engine.setEmptyPending(a, () => { cleared++ })
    engine.settle(col, s0)
    frames.tick(); frames.tick()
    const mid = parseFloat(a.style.height)
    assert.ok(mid > 0 && mid < 60, String(mid))
    // reduced motion switched on, or full screen toggled, mid-fold
    engine.flush()
    assert.equal(cleared, 1, 'the holder is asked to clear')
    assert.equal(engine.size, 0)
    assert.equal(frames.pending, 0)
    assert.equal(parseFloat(a.style.height), 0, 'drawn at 0, never back at full height before the clearing render')
    assert.equal(a.style.opacity, '0')
    engine.flush()
    assert.equal(parseFloat(a.style.height), 0, 'a second flush keeps it at 0 too')
    engine.setEmptyPending(a, false)
    assert.equal(a.style.height, '', 'restored once the content is cleared')
    assert.equal(a.style.opacity, '')
  })

  it('two blocks of one column share the budget: the column never moves faster than 0.5 px/ms', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 0), b = row('b', 0); col.append(a, b)
    const s0 = engine.snap(col)
    nat.set(a, 200); nat.set(b, 200)
    engine.settle(col, s0)
    let pa = 0, pb = 0, worst = 0
    while (frames.pending) {
      frames.tick(10)
      const ha = parseFloat(a.style.height || '200'), hb = parseFloat(b.style.height || '200')
      worst = Math.max(worst, ((ha - pa) + (hb - pb)) / 10)
      pa = ha; pb = hb
    }
    assert.ok(worst <= LM_V + 1e-6, String(worst))
  })

  it('reduced motion: nothing animates and a leaving row goes at once', () => {
    const { engine, col, row, frames } = setup(true); engine.arm()
    assert.equal(engine.live(), false)
    const a = row('a', 40); col.appendChild(a)
    let removed = 0
    engine.foldOut(a, () => { removed++ })
    assert.equal(removed, 1)
    assert.equal(frames.pending, 0)
    const chat = row('chat', 300); col.appendChild(chat)
    engine.basis(chat, 46)
    assert.match(chat.style.flex, /46px/u)
    assert.equal(frames.pending, 0)
  })

  it('flush lands every motion at once (hidden tab, unmount)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 40); col.appendChild(a)
    const s0 = engine.snap(col); nat.set(a, 120); engine.settle(col, s0)
    assert.equal(engine.size, 1)
    engine.flush()
    assert.equal(engine.size, 0)
    assert.equal(a.style.height, '')
    assert.equal(frames.pending, 0)
  })

  it('a row whose fold landed but that the same render wants again gets its styles back and grows in from 0 (A08c item 11)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const a = row('a', 40); col.appendChild(a)
    engine.foldOut(a, () => undefined)
    frames.run()
    assert.equal(parseFloat(a.style.height), 0)
    // the render that keeps it: the snapshot sees the folding row (skipped), React drops the class, the
    // presence helper revives it before the column settles
    const s0 = engine.snap(col)
    a.classList.remove('aidlc-folding')
    engine.reviveLanded(a)
    assert.equal(a.style.height, '')
    assert.equal(a.style.opacity, '')
    engine.settle(col, s0)
    assert.equal(parseFloat(a.style.height), 0, 'it grows in from 0')
    frames.run()
    assert.equal(a.style.height, '')
    assert.equal(a.offsetHeight, 40)
    // a second call is a no-op
    engine.reviveLanded(a)
    assert.equal(engine.size, 0)
  })

  /** A block whose height is its inline height while it moves, else the sum of its children (a column block). */
  function block(key: string, ...kids: HTMLElement[]): HTMLElement {
    const box = dom.window.document.createElement('div'); box.setAttribute('data-flip', key); box.append(...kids)
    const sum = (): number => Array.from(box.children).reduce((n, c) => n + ((c as HTMLElement).style.display === 'none' ? 0 : (c as HTMLElement).offsetHeight), 0)
    Object.defineProperty(box, 'offsetHeight', { configurable: true, get: () => (box.style.height ? parseFloat(box.style.height) : sum()) })
    return box
  }
  /** Runs the frames, recording the largest move between two drawn frames of each probe (a top or a height). */
  function track(frames: FakeFrames, probes: Record<string, () => number>): Record<string, number> {
    const last: Record<string, number> = {}, worst: Record<string, number> = {}
    for (const k of Object.keys(probes)) { last[k] = probes[k]!(); worst[k] = 0 }
    let n = 0
    while (frames.pending && n++ < 2000) {
      frames.tick()
      for (const k of Object.keys(probes)) { const v = probes[k]!(); worst[k] = Math.max(worst[k]!, Math.abs(v - last[k]!)); last[k] = v }
    }
    return worst
  }

  it('a leaving row inside a block that moves keeps folding where it is; the block follows it and lands without it (L8: no sibling jumps)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const doc = col.ownerDocument
    const r1 = row('r1', 30), r2 = row('r2', 20), r3 = row('r3', 25)
    const box = block('box', r1, r2, r3)
    col.appendChild(box)
    // the block starts to grow by content it does not track (one line of text)
    const s0 = engine.snap(col)
    const p = doc.createElement('p'); nat.set(p, 50); box.appendChild(p)
    engine.settle(col, s0)
    frames.tick(); frames.tick()
    assert.ok(engine.itemOf(box), 'the block is moving')
    // r2 leaves while the block moves, and an update settles the column again
    let gone = 0
    engine.foldOut(r2, () => { gone++ })
    const s1 = engine.snap(col)
    engine.settle(col, s1)
    assert.equal(gone, 0, 'the row folds, it does not go at once')
    assert.notEqual(r2.style.display, 'none', 'never taken out of layout at once')
    assert.equal(engine.itemOf(box)?.tgt, 125, 'measured with r2 still drawn at its height')
    const worst = track(frames, { r3top: () => r1.offsetHeight + r2.offsetHeight, after: () => box.offsetHeight })
    assert.ok(worst.r3top! <= 5 + 1e-6, `r3 moved ${String(worst.r3top)} px in one frame`)
    assert.ok(worst.after! <= 5 + 1e-6, `the block moved ${String(worst.after)} px in one frame`)
    assert.equal(gone, 1, 'asked to be removed once folded')
    assert.equal(box.style.height, '', 'the block landed')
    assert.equal(box.offsetHeight, 105, 'r1, r3 and the new line: the size it keeps once r2 is removed')
    r2.remove()
    assert.equal(box.offsetHeight, 105, 'removing the folded row changes nothing')
  })

  it('a row that appears inside a block that is already moving grows in on its own; the block follows it (no snap)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const doc = col.ownerDocument
    const r1 = row('r1', 30)
    const box = block('box', r1)
    col.appendChild(box)
    const s0 = engine.snap(col)
    const p = doc.createElement('p'); nat.set(p, 50); box.appendChild(p)
    engine.settle(col, s0)
    frames.tick(); frames.tick(); frames.tick()
    const drawn = box.offsetHeight
    assert.ok(drawn > 30 && drawn < 80, String(drawn))
    // a new row arrives at the top of the moving block
    const s1 = engine.snap(col)
    const n = row('n', 40); box.insertBefore(n, r1)
    engine.settle(col, s1)
    assert.equal(parseFloat(n.style.height), 0, 'it grows in from 0, inside the block')
    assert.equal(box.offsetHeight, drawn, 'the block is drawn where it was')
    assert.equal(engine.itemOf(box)?.tgt, 80, 'the block aims at its size with the new row not yet in it')
    const worst = track(frames, { r1top: () => n.offsetHeight, after: () => box.offsetHeight })
    assert.ok(worst.r1top! <= 5 + 1e-6, `r1 moved ${String(worst.r1top)} px in one frame`)
    assert.ok(worst.after! <= 5 + 1e-6, `the block moved ${String(worst.after)} px in one frame`)
    assert.equal(box.style.height, '')
    assert.equal(n.style.height, '')
    assert.equal(box.offsetHeight, 120)
  })

  it('a block that lands while a row inside it still grows lands on the height layout gives it (follow keeps its target true)', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const doc = col.ownerDocument
    const r1 = row('r1', 30)
    const box = block('box', r1)
    col.appendChild(box)
    // the block changes by 2 px only (it lands fast) while a tall row grows in inside it
    const s0 = engine.snap(col)
    const p = doc.createElement('p'); nat.set(p, 2); box.appendChild(p)
    engine.settle(col, s0)
    frames.tick()
    const s1 = engine.snap(col)
    const n = row('n', 200); box.appendChild(n)
    engine.settle(col, s1)
    let prev = box.offsetHeight, worst = 0, landedWhileGrowing = false
    while (frames.pending) {
      frames.tick()
      const h = box.offsetHeight
      worst = Math.max(worst, Math.abs(h - prev)); prev = h
      if (!engine.itemOf(box) && engine.itemOf(n)) landedWhileGrowing = true
    }
    assert.ok(landedWhileGrowing, 'the block landed before the row had grown in')
    assert.ok(worst <= 5 + 1e-6, `the block moved ${String(worst)} px in one frame`)
    assert.equal(box.offsetHeight, 232)
  })

  it('a block that grows in whole draws the rows inside it at once, inside its clip', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const s0 = engine.snap(col)
    const q = row('q', 30)
    const box = block('box2', q); nat.set(box, 30)
    col.appendChild(box)
    engine.settle(col, s0)
    assert.equal(parseFloat(box.style.height), 0, 'the block grows in from 0')
    assert.equal(engine.itemOf(q), undefined, 'its row has no motion of its own')
    assert.equal(q.style.height, '')
    frames.run()
    assert.equal(box.style.height, '')
    assert.equal(engine.size, 0)
  })

  it('tells its listener when motion starts and when the last motion lands, never per frame', () => {
    const { engine, col, row, frames } = setup(); engine.arm()
    const calls: boolean[] = []
    engine.setActiveListener(on => { calls.push(on) })
    const a = row('a', 40); col.appendChild(a)
    const s0 = engine.snap(col); nat.set(a, 140); engine.settle(col, s0)
    assert.deepEqual(calls, [true])
    const n = frames.run()
    assert.ok(n > 10)
    assert.deepEqual(calls, [true, false])
    const s1 = engine.snap(col); nat.set(a, 40); engine.settle(col, s1)
    engine.flush()
    assert.deepEqual(calls, [true, false, true, false], 'a flush ends the motion too')
    engine.setActiveListener(null)
  })

  // requests/A08d.md item 27: a column near its viewport height took a scrollbar for the measure only, so
  // its blocks were measured narrower (taller) than they are drawn and dropped to their real height on landing
  describe('the settle measures with the scrollbar state of the drawn column', () => {
    /** A scrolling column whose block is 49 px taller while the column is free to take a scrollbar for the measure. */
    function scrolling(viewport: number, content: number) {
      const s = setup(); s.engine.arm()
      s.col.style.overflowY = 'auto'
      Object.defineProperty(s.col, 'clientHeight', { configurable: true, get: () => viewport })
      nat.set(s.col, content)
      const seen: string[] = []
      const a = s.row('a', 40); s.col.appendChild(a)
      let natural = 40
      Object.defineProperty(a, 'offsetHeight', { configurable: true, get: () => {
        if (a.style.height) return parseFloat(a.style.height)
        seen.push(s.col.style.overflowY)
        return natural === 40 ? 40 : s.col.style.overflowY === 'auto' ? natural + 49 : natural
      } })
      return { ...s, a, seen, grow: (h: number) => { natural = h } }
    }

    it('no scrollbar drawn: none can appear during the measure, the block aims at its drawn-width height', () => {
      const { engine, col, a, seen, grow, frames } = scrolling(800, 700)
      const s0 = engine.snap(col)
      assert.equal(s0.bar, false)
      grow(100); seen.length = 0
      engine.settle(col, s0)
      assert.ok(seen.length > 0 && seen.every(v => v === 'hidden'), `measured under ${seen.join(',')}`)
      assert.equal(col.style.overflowY, 'auto', 'the inline value is back after the settle')
      let last = 40
      while (frames.pending) { frames.tick(); if (a.style.height) last = parseFloat(a.style.height) }
      assert.ok(last > 40 && last <= 100 + 1e-6, `the glide never passes the real height (${String(last)})`)
    })

    it('a scrollbar drawn: it stays for the measure', () => {
      const { engine, col, seen, grow } = scrolling(800, 900)
      const s0 = engine.snap(col)
      assert.equal(s0.bar, true)
      grow(100); seen.length = 0
      engine.settle(col, s0)
      assert.ok(seen.length > 0 && seen.every(v => v === 'scroll'), `measured under ${seen.join(',')}`)
      assert.equal(col.style.overflowY, 'auto')
      engine.flush()
    })

    it('a column that does not scroll is left alone', () => {
      const { engine, col, row } = setup(); engine.arm()
      const a = row('a', 40); col.appendChild(a)
      const s0 = engine.snap(col)
      assert.equal(s0.bar, null)
      nat.set(a, 100)
      engine.settle(col, s0)
      assert.equal(col.getAttribute('style'), null, 'no style was written on the column')
      engine.flush()
    })
  })
})
