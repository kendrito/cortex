/**
 * The shared clocks (MASTER-PLAN D.1 "per-frame loops: none", "clock: one 1 Hz timer, only while
 * something works and the tab is visible"). The frame clock runs `requestAnimationFrame` only while a
 * motion is in flight (a layout glide or a handoff pulse) and stops by itself; the second clock is one
 * timer that runs only while asked to. Both take an injectable host so tests use a fake clock.
 */

export interface FrameHost {
  now(): number
  raf(cb: (t: number) => void): number
  caf(id: number): void
}

export interface TimerHost {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export function browserFrameHost(): FrameHost {
  const g = globalThis as unknown as { requestAnimationFrame?: (cb: (t: number) => void) => number; cancelAnimationFrame?: (id: number) => void; performance?: { now(): number } }
  const now = (): number => (g.performance ? g.performance.now() : Date.now())
  return {
    now,
    raf: cb => (g.requestAnimationFrame ? g.requestAnimationFrame(cb) : (setTimeout(() => { cb(now()) }, 16) as unknown as number)),
    caf: id => { if (g.cancelAnimationFrame) g.cancelAnimationFrame(id); else clearTimeout(id as unknown as ReturnType<typeof setTimeout>) },
  }
}

export const browserTimerHost: TimerHost = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: h => { clearTimeout(h as ReturnType<typeof setTimeout>) },
}

/** Frame period assumed before a clock has measured one (ms). */
const DEFAULT_FRAME_MS = 1000 / 60
/** Gaps between frame times below this are not frame periods (ms; a 240 Hz display gives 4.2). */
const MIN_FRAME_MS = 3

/**
 * One frame loop shared by every motion of a pane: callbacks subscribe while they move and return false
 * when they are done; the loop stops when nothing is subscribed (no idle frames). `once` books a single
 * callback for the next frame, run after that frame's motion steps (the pane's update gate uses it, so
 * motion landings and the frame's one render share one frame callback).
 */
export class FrameClock {
  private readonly subs = new Set<(t: number) => boolean>()
  private onces: ((t: number) => void)[] = []
  private id = 0
  private frames = 0
  private lastT = -Infinity
  private prevT = -Infinity
  private minPeriod = 0
  constructor(private readonly host: FrameHost) {}

  /** Runs `step(t)` every frame until it returns false. Returns a cancel function. */
  run(step: (t: number) => boolean): () => void {
    this.subs.add(step)
    this.kick()
    return () => { this.subs.delete(step); if (this.subs.size === 0 && this.onces.length === 0) this.stop() }
  }

  /** Runs `fn(t)` once in the next frame (`t` its frame time), after that frame's motion steps. */
  once(fn: (t: number) => void): void {
    this.onces.push(fn)
    this.kick()
  }

  /** Frames drawn since the clock was made (the idle probe: it does not move while nothing moves). */
  get frameCount(): number { return this.frames }
  get active(): boolean { return this.id !== 0 }
  now(): number { return this.host.now() }
  /**
   * The frame period (ms): the smallest gap seen between the frame times of two of this clock's frames
   * (frames it skipped give larger gaps and never count), 1000/60 until two frames have run.
   */
  get period(): number { return this.minPeriod > 0 ? this.minPeriod : DEFAULT_FRAME_MS }
  /**
   * In a frame callback: the frame time of this clock's frame before the running one (-Infinity before its
   * second frame). Frames are counted by the frame times passed, and none came between that frame and the
   * running callback that this clock saw, so a callback that still runs before its own frame time runs in a
   * frame that began at or after this one (the update gate's frame rule; MASTER-PLAN D.1).
   */
  get previousFrameTime(): number { return this.prevT }

  private kick(): void {
    if (this.id !== 0 || (this.subs.size === 0 && this.onces.length === 0)) return
    this.id = this.host.raf(t => { this.tick(t) })
  }
  private tick(t: number): void {
    this.id = 0; this.frames++
    const d = t - this.lastT
    if (d >= MIN_FRAME_MS && d < Infinity && (this.minPeriod === 0 || d < this.minPeriod)) this.minPeriod = d
    this.prevT = this.lastT
    this.lastT = t
    for (const s of [...this.subs]) if (!s(t)) this.subs.delete(s)
    const o = this.onces
    if (o.length) { this.onces = []; for (const f of o) f(t) }
    this.kick()
  }
  stop(): void { if (this.id !== 0) { this.host.caf(this.id); this.id = 0 } }
  dispose(): void { this.subs.clear(); this.onces = []; this.stop() }
}

/**
 * The 1 Hz clock: `set(on)` starts or stops one repeating timer (each tick re-arms the next one, aligned
 * to the second). It never runs while `on` is false.
 */
export class SecondClock {
  private handle: unknown = null
  constructor(private readonly host: TimerHost, private readonly onTick: () => void) {}
  set(on: boolean): void {
    if (on && this.handle === null) this.arm()
    else if (!on && this.handle !== null) { this.host.clearTimeout(this.handle); this.handle = null }
  }
  get running(): boolean { return this.handle !== null }
  private arm(): void {
    const ms = 1000 - (this.host.now() % 1000)
    this.handle = this.host.setTimeout(() => { this.handle = null; this.arm(); this.onTick() }, ms < 20 ? ms + 1000 : ms)
  }
  dispose(): void { this.set(false) }
}

/**
 * The model's next due time (`view.wakeAt`: activity throttle, folds, re-seats, announcements) as one
 * timeout (MASTER-PLAN D.1 "per-frame loops: none while idle", "clock: one 1 Hz timer, only while something
 * works"). `onDue` (the pane's gated repaint) runs only when `clock()` has reached `wakeAt`. A fire that finds
 * it still ahead never calls `onDue` (no render, so no frame booked):
 * - real time: a timeout that fired a little early (Date.now behind the timer clock, a wall-clock slew) is
 *   re-armed at max(20, left);
 * - a simulated clock (the harness's scripted clock, another pace than real time): each wait is
 *   max(20, min(1000, left)), and `clock()` is read at every arm. A fire that finds the clock has NOT moved
 *   since that arm (frozen: a finished, paused or held run, a kit) stops: no timer stays pending, so a frozen
 *   run has no timer at all. The caller re-arms when the clock can have moved again (the pane: on the next
 *   source push). A clock that moved is re-armed at max(20, min(1000, left)), so a moving clock is never
 *   up to a second late.
 * Returns the cancel.
 */
export function armWake(host: TimerHost, wakeAt: number, clock: () => number, simulated: boolean, onDue: () => void): () => void {
  let handle: unknown = null
  let clockAtArm = 0
  const arm = (): void => {
    clockAtArm = clock()
    const left = wakeAt - clockAtArm
    const ms = simulated ? Math.max(20, Math.min(1000, left)) : Math.min(0x7fffffff, Math.max(20, left))
    handle = host.setTimeout(fire, ms)
  }
  const fire = (): void => {
    handle = null
    const now = clock()
    if (wakeAt - now > 0) {
      // a simulated clock that has not moved since the arm is frozen: stop until the caller re-arms
      if (simulated && now === clockAtArm) return
      arm()
      return
    }
    onDue()
  }
  arm()
  return () => { if (handle !== null) { host.clearTimeout(handle); handle = null } }
}
