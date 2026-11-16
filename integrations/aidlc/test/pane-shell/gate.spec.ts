/**
 * The pane's update gate (src/pane/motion/gate.ts, MASTER-PLAN D.1 "update coalescing: one render per
 * frame"): an open gate flushes a lone request at the end of its task; after a flush or a commit the gate
 * is closed until the next frame, where everything that waited is flushed in one go, after the frame's
 * motion steps; one job is kept once however often it is asked for; nothing is booked while idle; in a
 * React act environment the default mode runs jobs at once. A flush whose jobs commit nothing (an
 * unchanged snapshot, a covered re-render request, a same-value set) leaves the gate as it was.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FrameClock, type FrameHost } from '../../src/pane/motion/clock.js'
import { FrameGate, frameStartAt, reactActEnvironment, type GateTraceEvent } from '../../src/pane/motion/gate.js'

class FakeFrames implements FrameHost {
  t = 0
  /** How far the clock runs ahead of the last frame time (a task that runs after the next frame began). */
  lag = 0
  /** How far the frame time passed to the callbacks runs ahead of the clock at the callback (a browser whose frame time is ahead). */
  ahead = 0
  private id = 0
  private readonly q = new Map<number, (t: number) => void>()
  now(): number { return this.t + this.lag }
  raf(cb: (t: number) => void): number { const i = ++this.id; this.q.set(i, cb); return i }
  caf(i: number): void { this.q.delete(i) }
  get booked(): number { return this.q.size }
  frame(ms = 16): void { this.t += ms; const cbs = [...this.q.values()]; this.q.clear(); for (const cb of cbs) cb(this.t + this.ahead) }
}

const microtasks = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }

/**
 * A job that draws something: like a store listener, it schedules React's sync render in a microtask,
 * whose commit runs the pane's after-commit effect (gate.committed()).
 */
const drawing = (gate: FrameGate, fn: () => void = () => undefined) => (): void => { fn(); queueMicrotask(() => { gate.committed() }) }

function setup(): { frames: FakeFrames; clock: FrameClock; gate: FrameGate } {
  const frames = new FakeFrames()
  const clock = new FrameClock(frames)
  return { frames, clock, gate: new FrameGate(clock, 'frame') }
}

describe('pane update gate (one render per frame)', () => {
  it('open: a lone request flushes at the end of its task, without waiting for a frame', async () => {
    const { frames, gate } = setup()
    let ran = 0
    gate.request(drawing(gate, () => { ran++ }))
    assert.equal(ran, 0, 'not inside the caller')
    await microtasks()
    assert.equal(ran, 1)
    assert.equal(gate.flushes, 1)
    assert.equal(gate.isOpen, false, "the flush is this frame's render")
    assert.equal(frames.booked, 1, 'one frame booked to reopen')
  })

  it('closed: requests wait for the next frame and are flushed together in it', async () => {
    const { frames, gate } = setup()
    const order: string[] = []
    gate.request(drawing(gate, () => { order.push('a') }))
    await microtasks()
    gate.request(() => { order.push('b') })
    await microtasks()
    gate.request(() => { order.push('c') })
    await microtasks()
    assert.deepEqual(order, ['a'], 'b and c wait (same frame as a)')
    frames.frame()
    assert.deepEqual(order, ['a', 'b', 'c'], 'one flush in the next frame')
    assert.equal(gate.flushes, 2)
  })

  it('a commit closes the gate for the rest of its frame', async () => {
    const { frames, gate } = setup()
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    await microtasks()
    assert.equal(ran, 0)
    frames.frame()
    assert.equal(ran, 1)
  })

  it('a job asked for a thousand times while the gate waits is kept once and runs once', async () => {
    const { frames, gate } = setup()
    gate.committed()
    let ran = 0
    const job = (): void => { ran++ }
    for (let i = 0; i < 1000; i++) gate.request(job)
    assert.equal(gate.waiting, 1)
    frames.frame()
    assert.equal(ran, 1)
    assert.equal(gate.waiting, 0)
  })

  it('reopens after a frame without a commit: the next request is drawn at once again', async () => {
    const { frames, gate } = setup()
    gate.committed()
    frames.frame()
    assert.equal(gate.isOpen, true)
    let ran = 0
    gate.request(() => { ran++ })
    await microtasks()
    assert.equal(ran, 1)
  })

  it('a request made by a motion step is flushed in the same frame callback, after the steps', () => {
    const { frames, clock, gate } = setup()
    gate.committed()
    const order: string[] = []
    gate.request(() => { order.push('push') })
    let steps = 0
    clock.run(() => { steps++; order.push('step'); gate.request(() => { order.push('landed') }); return false })
    assert.equal(frames.booked, 1, 'one frame callback for the motion and the gate')
    frames.frame()
    assert.equal(steps, 1)
    assert.deepEqual(order, ['step', 'push', 'landed'], 'one flush after the step holds the push and the landing')
    assert.equal(gate.flushes, 1)
  })

  it('books no frame while idle: after the reopen frame the clock stops', async () => {
    const { frames, clock, gate } = setup()
    gate.request(() => undefined)
    await microtasks()
    frames.frame()
    assert.equal(frames.booked, 0)
    assert.equal(clock.active, false)
    const n = clock.frameCount
    frames.frame(); frames.frame()
    assert.equal(clock.frameCount, n, 'no idle frames')
  })

  it('a commit made after the next frame began (before its callback) belongs to that frame: the jobs wait one more frame', async () => {
    const { frames, gate } = setup()
    frames.frame() // t = 16
    // a task at 33 commits: the frame that began at 32 has not run its callback yet
    frames.lag = 17
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    frames.lag = 0
    frames.frame() // t = 32: the commit at 33 belongs to this frame
    assert.equal(ran, 0, 'no second commit in the frame that began at 32')
    frames.frame() // t = 48
    assert.equal(ran, 1)
  })

  it('the start of the frame a callback runs in: its frame time once passed, else the frame time before it', () => {
    assert.equal(frameStartAt(32, 40, 16), 32, 'frame time behind the clock')
    assert.equal(frameStartAt(32, 32, 16), 32, 'frame time equal to the clock')
    assert.equal(frameStartAt(42, 32, 16), 26, 'frame time 10 ahead: the frame before began at 26')
    assert.equal(frameStartAt(60, 32, 16), 28, 'more than a period ahead: whole periods back')
    assert.ok(Math.abs(frameStartAt(26, 16, 0) - (26 - 1000 / 60)) < 1e-9, 'no measured period: 1000/60')
  })

  it('a frame time ahead of the clock: a commit made in the frame the callback still runs in keeps the jobs waiting one frame', async () => {
    const { frames, clock, gate } = setup()
    frames.ahead = 10
    gate.committed() // at 0
    frames.frame() // clock 16, frame time 26: the frame that runs began before 16, the commit at 0 is older
    assert.equal(gate.isOpen, true)
    // a task at 28, inside the frame that began at 26, commits through the open gate
    frames.lag = 12
    let first = 0
    gate.request(drawing(gate, () => { first++ }))
    await microtasks()
    assert.equal(first, 1)
    let ran = 0
    gate.request(() => { ran++ })
    frames.lag = 0
    frames.frame() // clock 32, frame time 42: this callback still runs in the frame that began at 26
    assert.equal(clock.period, 16, 'the frame period measured from two frame times')
    assert.equal(ran, 0, 'no second commit in the frame that began at 26 (the frame time alone would allow it)')
    frames.frame() // clock 48, frame time 58: runs in the frame that began at 42
    assert.equal(ran, 1)
  })

  it('a frame time ahead of the clock costs nothing when the frame had no commit: one flush per frame callback', async () => {
    const { frames, gate } = setup()
    frames.ahead = 10
    gate.committed() // at 0
    let ran = 0
    gate.request(drawing(gate, () => { ran++ }))
    frames.frame() // clock 16, frame time 26
    await microtasks()
    assert.equal(ran, 1)
    gate.request(drawing(gate, () => { ran++ }))
    await microtasks()
    assert.equal(ran, 1, 'waits: this frame has its commit')
    frames.frame() // clock 32, frame time 42: the commit at 16 is before the frame that began at 26
    await microtasks()
    assert.equal(ran, 2)
  })

  it("a frame time ahead of the clock by one clock step or less still means the frame before: no second commit in the frame that has an open-gate commit (A09-p6 frame 89)", async () => {
    for (const ahead of [0.1, 0.05]) {
      const { frames, clock, gate } = setup()
      const log: GateTraceEvent[] = []
      gate.setTrace(e => { log.push(e) })
      gate.committed() // at 0
      await microtasks()
      frames.frame(7) // frame time 7: opens
      gate.request(drawing(gate)) // flushed and committed at 7
      await microtasks()
      frames.frame(7) // frame time 14: opens
      assert.equal(clock.period, 7)
      assert.equal(gate.isOpen, true)
      // the frame that began at 14: an open-gate flush whose commit end is stamped 14.7
      frames.lag = 0.7
      let first = 0
      gate.request(drawing(gate, () => { first++ }))
      await microtasks()
      frames.lag = 0
      assert.equal(first, 1)
      let later = 0
      gate.request(drawing(gate, () => { later++ }))
      // the next callback runs just before its frame time 21 (the clock is `ahead` short of it): it still runs
      // in the frame that began at 14, and a small commit made now is stamped before 21, a second one in it
      frames.ahead = ahead
      frames.frame(21 - ahead - frames.t)
      await microtasks()
      assert.equal(later, 0, `ahead ${ahead}: no second commit in the frame that began at 14`)
      const declined = log.filter(e => e.t !== null).pop()!
      assert.equal(declined.e, 'decline', `ahead ${ahead}`)
      assert.ok(Math.abs(declined.frameStart! - 14) < 1e-6, `ahead ${ahead}: the start comes from the clock (14), got ${declined.frameStart}`)
      frames.ahead = 0
      frames.frame(28 - frames.t) // frame time 28, reached by the clock: a frame without a commit
      await microtasks()
      assert.equal(later, 1, `ahead ${ahead}: flushed in the callback of frame time 28`)
      assert.equal(log.filter(e => e.t !== null).pop()!.e, 'frame-flush')
      assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'flushed by the frame rule, not by the no-stall override')
    }
  })

  it("a frame time 0.05 ms ahead of the clock costs nothing when the running frame has no commit: one flush per frame callback, the start taken from the clock", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    frames.ahead = 0.05
    // two frames of the clock alone, so it has a period and a previous frame time
    clock.once(() => undefined)
    frames.frame() // clock 16, frame time 16.05
    clock.once(() => undefined)
    frames.frame() // clock 32, frame time 32.05
    let ran = 0
    gate.request(drawing(gate, () => { ran++ })) // the open gate: committed at 32, before the frame time 32.05
    await microtasks()
    assert.equal(ran, 1)
    for (let i = 2; i <= 4; i++) {
      gate.request(drawing(gate, () => { ran++ }))
      await microtasks()
      assert.equal(ran, i - 1, 'waits for the frame callback')
      // each callback runs 0.05 before its frame time, in the frame that began at the frame time before; the
      // last commit was made 0.05 before that one, so it is older and the frame is free
      frames.frame()
      await microtasks()
      assert.equal(ran, i, 'one flush per frame callback, none declined')
    }
    const inFrames = log.filter(e => e.t !== null)
    assert.deepEqual(inFrames.map(e => e.e), ['frame-flush', 'frame-flush', 'frame-flush'])
    for (const e of inFrames) {
      assert.ok(e.t! > e.now, 'the frame time was ahead of the clock at the callback')
      assert.ok(Math.abs(e.frameStart! - (e.t! - 16)) < 1e-6, `the start is the frame time before (no allowance), got ${e.frameStart} for ${e.t}`)
    }
  })

  it("a frame time ahead of the clock: a commit that would land faster than the recent ones is never flushed into the frame that has its commit (A09-p6 frame 354)", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    let ran = 0
    // every commit so far landed 3 ms after its flush began
    const slow = (): void => { ran++; queueMicrotask(() => { frames.lag += 3; gate.committed(); frames.lag -= 3 }) }
    gate.committed() // at 0
    await microtasks()
    frames.frame(7) // frame time 7: opens
    gate.request(slow) // flushed at 7, its commit is stamped 10
    await microtasks()
    frames.frame(7) // frame time 14: opens
    assert.equal(clock.period, 7)
    assert.equal(gate.isOpen, true)
    // the frame that began at 14: an open-gate flush at 14.2 whose commit is stamped 17.2
    frames.lag = 0.2
    gate.request(slow)
    await microtasks()
    frames.lag = 0
    assert.equal(ran, 2)
    let later = 0
    gate.request(() => { later++ })
    // the next callback runs at clock 18.5 with frame time 21 (2.5 ahead): it runs in the frame that began at 14.
    // Recent commits took 3 ms, so a guess says this flush would land at 21.5, in the frame of 21; a commit
    // that takes 0.2 ms lands at 18.7, a second commit in the frame of 14. The rule must not guess
    frames.ahead = 2.5
    frames.frame(4.5)
    assert.equal(later, 0, 'no second commit in the frame that began at 14')
    const declined = log.filter(e => e.t !== null).pop()!
    assert.equal(declined.e, 'decline')
    assert.equal(declined.frameStart, 14, 'the start comes from the clock alone')
    frames.ahead = 0
    frames.frame(9.5) // clock 28, frame time 28: a frame without a commit
    assert.equal(later, 1)
    assert.equal(log.filter(e => e.t !== null).map(e => e.e).pop(), 'frame-flush')
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'flushed by the frame rule, not by the no-stall override')
  })

  it("an overrunning frame whose next frame time is as far ahead as recent commits take: still no second commit in it (A09-p6 frame 2854)", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    let ran = 0
    const slow = (): void => { ran++; queueMicrotask(() => { frames.lag += 3; gate.committed(); frames.lag -= 3 }) }
    gate.committed() // at 0
    await microtasks()
    frames.frame(7) // frame time 7: opens
    gate.request(slow) // flushed at 7, stamped 10
    await microtasks()
    frames.frame(7) // frame time 14: opens
    assert.equal(clock.period, 7)
    // the frame that began at 14: an open-gate flush at 15, its commit stamped 18
    frames.lag = 1
    gate.request(slow)
    await microtasks()
    frames.lag = 0
    assert.equal(ran, 2)
    let later = 0
    gate.request(() => { later++ })
    // the frame overruns to 28 (two periods): its callbacks run at clock 25 with frame time 28 (3 ahead). A guess
    // of 3 ms puts the landing at 28, "in the next frame"; one period back from 28 is 21, after the commit of
    // 18. The frame began at the clock's previous frame time, 14, and has its commit
    frames.ahead = 3
    frames.frame(11)
    assert.equal(later, 0, 'no second commit in the frame that began at 14')
    const declined = log.filter(e => e.t !== null).pop()!
    assert.equal(declined.e, 'decline')
    assert.equal(declined.frameStart, 14)
    frames.ahead = 0
    frames.frame(10) // clock 35, frame time 35
    assert.equal(later, 1)
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'flushed by the frame rule, not by the no-stall override')
  })

  it("an overrunning frame: a callback whose frame time is ahead of the clock never flushes a second commit into the frame that began at the clock's previous frame time", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    // two frames 7 ms apart (144 Hz): the measured period is 7
    gate.committed() // at 0
    frames.frame(7) // frame time 7: opens
    gate.committed() // at 7
    frames.frame(7) // frame time 14: opens
    assert.equal(clock.period, 7)
    assert.equal(gate.isOpen, true)
    // the frame that began at 14: an open-gate flush whose commit lands 1 ms later (end stamp 15)
    let ran = 0
    gate.request(() => { ran++; queueMicrotask(() => { frames.lag = 1; gate.committed() }) })
    await microtasks()
    frames.lag = 0
    assert.equal(ran, 1)
    let later = 0
    gate.request(() => { later++ })
    // the frame overruns: the next frame callbacks run at clock 27 with frame time 34 (7 ahead), so the frame
    // that began at 14 lasts until 34. Whole periods back would put its start at 27, after the commit at 15
    frames.ahead = 7
    frames.frame(13)
    assert.equal(later, 0, "no second commit in the frame that began at 14 (the clock's previous frame time)")
    assert.equal(log.filter(e => e.t !== null).map(e => e.e).pop(), 'decline')
    frames.frame(7) // clock 34, frame time 41: runs in the frame that began at 34, which has no commit
    assert.equal(later, 1)
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'flushed by the frame rule, not by the no-stall override')
  })

  it("an open-flush commit just after frame time F: a later callback whose frame time runs ahead of the clock inside frame F declines, with no override, however long after the first decline", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    // two frames 7 ms apart (144 Hz): the measured period is 7
    gate.committed() // at 0
    await microtasks()
    frames.frame(7) // frame time 7: opens
    gate.committed() // at 7
    await microtasks()
    frames.frame(7) // frame time 14: opens
    assert.equal(clock.period, 7)
    assert.equal(gate.isOpen, true)
    // frame time F = 21 has passed but its callbacks have not run: a push task at clock 21.7 flushes through the
    // open gate; its commit is reported at 21.7 and its task ends at 21.8 (the end stamp, after F)
    frames.lag = 7.7
    let ran = 0
    gate.request(() => { ran++; queueMicrotask(() => { gate.committed(); frames.lag = 7.8 }) })
    await microtasks()
    assert.equal(ran, 1)
    assert.ok(Math.abs(log.filter(e => e.e === 'commit-end').pop()!.now - 21.8) < 1e-9, 'the end stamp is after F')
    let later = 0
    gate.request(() => { later++ })
    // the batch-F callback runs at clock 22 with frame time 21: frame F has its commit, declined
    frames.lag = 1
    frames.frame(7)
    assert.equal(later, 0, "no second commit in frame F")
    assert.equal(log.filter(e => e.t !== null).map(e => e.e).pop(), 'decline')
    // the next callback: frame time F + 14 = 35 at clock 30.5, ahead of the clock, still inside frame F. It
    // comes 8.5 ms (more than half a period) after the first decline, but its frame start (the clock's previous
    // frame time, 21) is not after the row's first one: no proof that a later frame began
    frames.ahead = 7
    frames.lag = 2.5
    frames.frame(7)
    assert.equal(later, 0, "no second commit in frame F from a callback whose frame time is ahead of the clock")
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'no override without a later frame start')
    assert.deepEqual(log.filter(e => e.t !== null).slice(-2).map(e => e.e), ['decline', 'decline'])
    // the callback after that, at clock 35 (frame time 42): a later frame has begun, flushed by the frame rule
    frames.lag = 0
    frames.frame(7)
    assert.equal(later, 1)
    assert.equal(log.filter(e => e.t !== null).map(e => e.e).pop(), 'frame-flush')
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'flushed by the frame rule, not by the no-stall override')
  })

  it("a late callback with a stale frame time declines, and the next callback, whose frame time is the start of the frame that holds the commit, declines again: no override (A09-p7 frame 134)", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    // two frames 7 ms apart (144 Hz): the measured period is 7
    gate.committed() // at 0
    await microtasks()
    frames.frame(7) // frame time 7: opens
    gate.committed() // at 7
    await microtasks()
    frames.frame(7) // frame time 14: opens
    assert.equal(clock.period, 7)
    assert.equal(gate.isOpen, true)
    // F = 28. The callbacks of frame times 21 and 28 have not run: a push task at clock 28.9 flushes through
    // the open gate; its commit task ends at 29 (F + 1), inside the frame that began at F
    frames.lag = 14.9
    let ran = 0
    gate.request(() => { ran++; queueMicrotask(() => { gate.committed(); frames.lag = 15 }) })
    await microtasks()
    assert.equal(ran, 1)
    assert.ok(Math.abs(log.filter(e => e.e === 'commit-end').pop()!.now - 29) < 1e-9, 'the end stamp is F + 1')
    let later = 0
    gate.request(() => { later++ })
    // a late callback with the stale frame time F - 7 = 21, at clock 30.3: declined, the row starts at 21
    frames.lag = 9.3
    frames.frame(7)
    assert.equal(later, 0)
    const first = log.filter(e => e.t !== null).pop()!
    assert.equal(first.e, 'decline')
    assert.equal(first.frameStart, 21)
    // the next callback, frame time F = 28 at clock 36.6: a start after the row's first one and 6.3 ms (more
    // than half a period) later, but the commit at 29 is in this very frame: declined again
    frames.lag = 8.6
    frames.frame(7)
    assert.equal(later, 0, "no second commit in the frame that holds the commit")
    assert.deepEqual(log.filter(e => e.t !== null).slice(-2).map(e => e.e), ['decline', 'decline'])
    // the callback after it, frame time F + 7 = 35: the commit is in the frame before, opened by the frame rule
    frames.lag = 1
    frames.frame(7)
    assert.equal(later, 1)
    assert.equal(log.filter(e => e.t !== null).pop()!.e, 'frame-flush')
    assert.equal(log.filter(e => e.e === 'decline-override').length, 0, 'never opened by the override')
  })

  it("a frame host that repeats one frame time never stalls the gate: a row of declines ends after 100 ms on the gate clock", async () => {
    const { frames, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    frames.lag = 1_000_000 // every commit is stamped after every frame start
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    // every callback gets the same frame time 16 while the clock moves 10 ms per callback
    frames.ahead = 0
    frames.frame(16)
    const first = log.find(e => e.e === 'decline')!.now
    let n = 0
    for (; n < 20 && ran === 0; n++) { frames.ahead -= 10; frames.frame(10) }
    assert.equal(ran, 1)
    const over = log.find(e => e.e === 'decline-override')!
    assert.equal(over.t, 16, 'the repeated frame time')
    assert.ok(over.now - first >= 100 && over.now - first < 110, 'opened by the 100 ms backstop')
  })

  it("the clock's previous frame time is the frame time of its frame before the running one", () => {
    const frames = new FakeFrames()
    const clock = new FrameClock(frames)
    const seen: number[] = []
    assert.equal(clock.previousFrameTime, -Infinity)
    clock.once(() => { seen.push(clock.previousFrameTime) })
    frames.frame(10)
    clock.once(() => { seen.push(clock.previousFrameTime) })
    frames.frame(10)
    assert.deepEqual(seen, [-Infinity, 10])
  })

  it('the trace records each gate event with its frame time, clock and commit count, and nothing once it is off', async () => {
    const { frames, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    gate.request(drawing(gate))
    await microtasks()
    gate.request(() => undefined) // waits: the frame has its commit
    frames.lag = 20
    gate.committed() // a commit at 20
    await microtasks() // its task ends at 20
    frames.lag = 0
    frames.frame() // clock 16, frame time 16: the commit at 20 is in this frame
    frames.frame() // clock 32: flushes the job, which draws nothing
    await microtasks()
    assert.deepEqual(log.map(e => e.e), ['open-flush', 'committed', 'commit-end', 'committed', 'commit-end', 'decline', 'frame-flush', 'micro-reopen'])
    const decline = log[5]!
    assert.deepEqual({ t: decline.t, frameStart: decline.frameStart, now: decline.now, commits: decline.commits, jobs: decline.jobs }, { t: 16, frameStart: 16, now: 16, commits: 2, jobs: 1 })
    assert.equal(log[0]!.t, null, 'outside a frame callback: no frame time')
    assert.equal(log[4]!.now, 20, 'the end of the commit task, on the gate clock')
    assert.equal(log[6]!.t, 32)
    gate.setTrace(null)
    gate.request(drawing(gate))
    await microtasks()
    frames.frame()
    assert.equal(log.length, 8, 'off: no events')
  })

  it("a commit reported before a frame time whose task ends after it belongs to that frame: the jobs flush one frame later", async () => {
    const { frames, gate } = setup()
    frames.lag = 10
    gate.committed() // reported at 10, first thing in the after-commit effect
    let ran = 0
    gate.request(() => { ran++ })
    // the rest of the commit (fit and fade passes, the commit hook, passive effects) runs past the frame time 16
    frames.lag = 18
    await microtasks() // the end of the commit task, at 18
    frames.lag = 3
    frames.frame() // frame time 16, clock 19: its callbacks ran after the commit task, which ended in this frame
    assert.equal(ran, 0, 'no second commit in the frame that began at 16')
    frames.lag = 0
    frames.frame() // frame time 32
    assert.equal(ran, 1, 'flushed one frame later')
  })

  it("a commit whose task ends before the frame time costs no frame", async () => {
    const { frames, gate } = setup()
    frames.lag = 10
    gate.committed() // reported at 10
    let ran = 0
    gate.request(() => { ran++ })
    frames.lag = 14
    await microtasks() // its task ends at 14, before the frame time 16
    frames.lag = 0
    frames.frame() // frame time 16
    assert.equal(ran, 1, 'flushed in the next frame callback')
  })

  it("several commits in one task queue one end stamp, and a decline after it still never stalls the gate", async () => {
    const { frames, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    frames.lag = 10
    gate.committed()
    gate.committed() // a subtree commit in the same task
    let ran = 0
    gate.request(() => { ran++ })
    frames.lag = 1_000_000 // a clock that disagrees with the frame times
    await microtasks()
    assert.equal(log.filter(e => e.e === 'commit-end').length, 1, 'one end stamp per task')
    frames.frame()
    frames.frame()
    assert.equal(ran, 1, 'one declined frame at most')
  })

  it("a second gate callback 1.5 ms after a decline, in a frame that still has its commit, declines again: the jobs flush at the next real frame", async () => {
    const { frames, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    frames.lag = 10
    gate.committed() // reported at 10
    let ran = 0
    gate.request(() => { ran++ })
    frames.lag = 18
    await microtasks() // the commit task ends at 18: inside the frame that begins at 16
    frames.lag = 3
    frames.frame() // frame time 16, clock 19: the frame has its commit, declined
    assert.equal(ran, 0)
    frames.frame(1.5) // frame time 17.5, clock 20.5: 1.5 ms later, the end stamp 18 is still at or after the frame start
    assert.equal(ran, 0, "no flush 1.5 ms after the decline: that commit would be the frame's second")
    frames.lag = 0
    frames.frame() // frame time 33.5: the next real frame, the commit at 18 is in the frame before
    assert.equal(ran, 1, 'flushed at the next real frame callback')
    assert.deepEqual(log.filter(e => e.t !== null).map(e => e.e), ['decline', 'decline', 'frame-flush'], 'no override')
  })

  it("a clock where every callback declines: the jobs flush no later than the callback at least half a period after the first decline", async () => {
    const { frames, clock, gate } = setup()
    const log: GateTraceEvent[] = []
    gate.setTrace(e => { log.push(e) })
    frames.lag = 1_000_000 // every commit is stamped after every frame start
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    frames.frame(2) // the first decline
    assert.equal(ran, 0)
    const first = log.find(e => e.e === 'decline')!.now
    let n = 0
    for (; n < 20; n++) {
      frames.frame(2) // callbacks 2 ms apart: gaps too short to be frame periods
      if (clock.now() - first >= clock.period / 2) break
      assert.equal(ran, 0, 'declined again: less than half a period after the first decline')
    }
    assert.ok(n < 20)
    assert.equal(ran, 1, 'flushed by the callback at least half a period after the first decline')
    assert.equal(log.filter(e => e.e === 'decline-override').length, 1)
  })

  it('a clock that disagrees with the frame times never stalls the gate (one declined frame at most)', async () => {
    const { frames, gate } = setup()
    frames.lag = 1_000_000
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    frames.frame()
    frames.frame()
    assert.equal(ran, 1)
  })

  it('a flush whose jobs commit nothing leaves the gate open: the next request of the frame is flushed at the end of its task', async () => {
    const { frames, gate } = setup()
    gate.request(() => undefined) // an unchanged snapshot: the listener renders nothing
    await microtasks()
    assert.equal(gate.flushes, 1)
    assert.equal(gate.isOpen, true, 'no commit came: the frame is still free')
    let ran = 0
    gate.request(drawing(gate, () => { ran++ }))
    await microtasks()
    assert.equal(ran, 1, 'drawn at the end of its task, not a frame later')
    assert.equal(gate.flushes, 2)
    assert.equal(gate.isOpen, false, 'that flush committed: the frame is taken')
    assert.ok(frames.booked <= 1)
  })

  it('a request that came while a no-commit flush was checked is flushed when the gate reopens', async () => {
    const { frames, gate } = setup()
    let ran = 0
    const late = drawing(gate, () => { ran++ })
    gate.request(() => { gate.request(late) }) // the job draws nothing, but asks for another
    await microtasks()
    assert.equal(ran, 1, 'flushed in the same frame, without a frame callback')
    assert.equal(gate.flushes, 2)
    assert.equal(gate.isOpen, false)
    frames.frame()
    assert.equal(gate.isOpen, true)
  })

  it('a no-commit flushNow leaves a closed gate closed (the frame already has its commit)', async () => {
    const { frames, gate } = setup()
    gate.committed()
    gate.request(() => undefined)
    gate.flushNow()
    await microtasks()
    assert.equal(gate.isOpen, false)
    let ran = 0
    gate.request(() => { ran++ })
    await microtasks()
    assert.equal(ran, 0, 'waits for the next frame')
    frames.frame()
    assert.equal(ran, 1)
  })

  it('flushNow draws what waits at once (a tab coming back)', () => {
    const { gate } = setup()
    gate.committed()
    let ran = 0
    gate.request(() => { ran++ })
    gate.flushNow()
    assert.equal(ran, 1)
  })

  it('immediate mode and the act environment run jobs at once; dispose drops jobs and books nothing', async () => {
    const frames = new FakeFrames()
    const clock = new FrameClock(frames)
    let ran = 0
    new FrameGate(clock, 'immediate').request(() => { ran++ })
    assert.equal(ran, 1)
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }
    const was = g.IS_REACT_ACT_ENVIRONMENT
    try {
      g.IS_REACT_ACT_ENVIRONMENT = true
      assert.equal(reactActEnvironment(), true)
      const auto = new FrameGate(clock)
      auto.request(() => { ran++ })
      assert.equal(ran, 2, 'auto under act: at once')
      auto.committed()
      assert.equal(frames.booked, 0, 'auto under act books no frame')
      g.IS_REACT_ACT_ENVIRONMENT = false
      assert.equal(auto.immediate, false)
    } finally { g.IS_REACT_ACT_ENVIRONMENT = was }
    const { frames: f2, gate } = setup()
    gate.committed()
    gate.request(() => { ran++ })
    gate.dispose()
    f2.frame()
    await microtasks()
    assert.equal(ran, 2, 'a disposed gate runs nothing')
    gate.request(() => { ran++ })
    await microtasks()
    assert.equal(ran, 2)
  })

  it("the frame clock runs a once callback after the frame's steps and only once", () => {
    const frames = new FakeFrames()
    const clock = new FrameClock(frames)
    const order: string[] = []
    clock.once(() => { order.push('once') })
    clock.run(() => { order.push('step'); return order.length < 4 })
    frames.frame()
    frames.frame()
    assert.deepEqual(order, ['step', 'once', 'step'])
    assert.equal(frames.booked, 1, 'the step still runs')
    frames.frame()
    assert.equal(frames.booked, 0)
  })
})
