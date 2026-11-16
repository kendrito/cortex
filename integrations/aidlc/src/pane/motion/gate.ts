/**
 * The pane's update gate: one React commit per animation frame (MASTER-PLAN D.1 "update coalescing: one
 * render per frame"; A.5 item 4 "frames arriving in the same animation frame produce one notification").
 *
 * Every change the pane draws that is not a commit React makes on its own (source pushes, the 1 Hz clock,
 * the model's wake timer, motion landings that remove a folded row or clear an emptied block, interface
 * state set from timers, promises and effects) is a job handed to `request`. Jobs only change a small
 * external store and call its listener, so every job of one flush becomes one batched render.
 *
 * The rule: while no commit has happened since the current frame began the gate is open and the first
 * request flushes at the end of its task (a microtask), so a lone push is drawn at once. After a commit
 * (or a flush) the gate is closed until the next frame: requests wait and are flushed together in that
 * frame's callback of the pane's frame clock, after the frame's motion steps (so a fold that lands in a
 * frame and the source push of that frame are one render). Reopening costs one frame callback after a
 * commit; an idle pane books none.
 *
 * A frame runs from its frame time (the time `requestAnimationFrame` passes) to the next one, which is how
 * the A09 probe counts frames. The frame time is usually a little before its callbacks run (a task that
 * runs in between belongs to the new frame), but a browser may also pass a frame time a little AHEAD of
 * the clock at the callback: then the callback still runs inside the previous frame. So the gate stamps
 * every commit with the frame host's clock and, in each frame callback, takes the start of the frame the
 * callback runs in from the clock alone: the frame time if that has passed, else the frame time before it
 * (`frameStartAt`: whole measured frame periods back, or the clock's previous frame time when that is earlier,
 * since a frame that overran skipped frame times; the frame that runs began at or after the clock's previous
 * frame time, so that bound is never later than the real start). If the last commit is at or after that
 * start, the frame already has its commit and the gate stays closed one more frame. The rule never guesses
 * how long the flush's commit will take: a guess that the commit would land after a frame time still ahead
 * was wrong whenever a commit came faster than the recent ones (A09-p6: a 0.2 ms commit 2.4 ms before the
 * frame time, a second commit in that frame). There is no allowance for a frame time that is "only just"
 * ahead: any frame time after the clock takes the start from the clock. Clocks are rounded to 0.1 ms steps, so
 * one step ahead means the callback really ran up to 0.2 ms before its frame time, and a small commit (0.2 ms
 * for a handful of components) is stamped before that frame time, inside the frame that already has its
 * commit (a 0.1 ms allowance did exactly that: an open-gate commit at +0.7 ms and a second one at +6 ms of one
 * frame). It costs normal frames nothing: a frame time that has passed never reads ahead (frame times and the
 * clock share one monotonic rounding), and a callback that does run before its frame time waits a frame only
 * when the running frame has a commit.
 *
 * A clock that disagrees can never stall it: a row of declines is bounded, not by count. The
 * first decline of a row is stamped twice: the gate clock (`declineAt`) and the frame start it found
 * (`declineStart`). A later callback of that row that the rule would decline again opens the gate anyway only
 * with frame-time proof that a later frame has begun (its start is after `declineStart`) AND at least half a
 * frame period after `declineAt` on the gate clock (a real frame later) AND only when the clock and the frame
 * times do disagree (the commit is stamped 100 ms or more after the start); otherwise it declines again. While
 * they agree, a start at or before the commit stamp is the commit's own frame or an earlier one, never a later
 * one, so a start after the row's first is no proof: the first decline may come from a late callback with a
 * stale frame time, one frame before the commit's (A09-p7: commit at F+1, a late callback with frame time F-7
 * declined, and the next one, frame time F, ran in the very frame that holds the commit). Time
 * alone is not proof: a callback whose frame time runs ahead of the clock can come a whole period after the
 * decline and still run in the frame that has the commit (A09-p5: an open-flush commit just after frame time F
 * declined F's callback, and the next callback, frame time F+14 at clock F+9.5, still ran in frame F). Each
 * callback's start is later than the last one's (the clock's previous frame time is the last callback's frame
 * time, the whole-period estimate follows the clock), so the proof always comes; a backstop opens the gate
 * anyway once a row has lasted 100 ms on the gate clock (a frame host that repeats frame times). The stamps
 * are cleared whenever the gate opens or flushes, and when a decline books nothing (no job waits: the row
 * ends).
 *
 * A commit is stamped twice: when it is reported (`committed()`, first thing in the pane's after-commit
 * layout effect, which closes the gate at once) and at the end of its task (a microtask queued by that
 * report, so after the rest of the layout effects, React's commit hook and the sync passive effects). The
 * frame rule uses the later stamp: a commit whose task runs past a frame time belongs to that frame (the
 * frame's callbacks can only run after the task), even when it was reported before the frame time.
 *
 * Jobs are kept by identity (a Set): a source that pushes a thousand times while the gate waits, or while
 * the tab is hidden and frames are paused, still holds one job.
 *
 * A flush closes the gate only if its jobs commit. Many jobs end up drawing nothing (an unchanged source
 * snapshot, a re-render request a render already covered, a value set to what it was), so after running
 * them the gate checks in a microtask, queued after React's own sync-render microtask that the jobs' store
 * listeners scheduled, whether a commit came (`committed()`); if none did, it reopens as it was and flushes
 * at once whatever arrived meanwhile. A job that draws nothing never costs the next real change a frame.
 *
 * In a React test environment (`IS_REACT_ACT_ENVIRONMENT`, set by suites that drive React with `act`) the
 * default mode runs jobs at once, so those suites see every change inside their `act` as before.
 */

import type { FrameClock } from './clock.js'

/** `auto`: immediate inside a React act test environment, frame-coalesced otherwise. */
export type GateMode = 'auto' | 'frame' | 'immediate'

/** True when the code runs under a React `act` test environment. */
export function reactActEnvironment(): boolean {
  return (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT === true
}

/**
 * The start of the frame a frame callback runs in, as frames are counted from one frame time to the next:
 * its frame time `t` when that has passed at `now`, else (a frame time ahead of the clock) the frame time
 * before it, whole `period`s back until it is not after `now`.
 */
export function frameStartAt(t: number, now: number, period: number): number {
  if (!(t > now)) return t
  const p = period > 0 ? period : 1000 / 60
  return t - Math.ceil((t - now) / p) * p
}

/** What the gate did (`GateTrace`). */
export type GateTraceKind =
  | 'open-flush'       // a request on an open gate flushed at the end of its task
  | 'micro-reopen'     // a flush committed nothing: the gate went back to its state before it
  | 'micro-flush'      // after a micro reopen, what waited flushed at once (the gate was open)
  | 'frame-flush'      // a frame callback opened the gate and flushed what waited
  | 'frame-open'       // a frame callback opened the gate with nothing waiting
  | 'decline'          // a frame callback found the frame already committed: closed one more frame (also a
                       // later callback of the same row whose frame start is not after the row's first one, or
                       // that comes less than half a frame period after the row's first decline)
  | 'decline-override' // the same, but its frame start is after the row's first one AND at least half a frame
                       // period has passed since the row's first decline (or the row has lasted 100 ms): opened
                       // anyway (no stall)
  | 'flush-now'        // flushNow (a tab coming back)
  | 'committed'        // a commit was reported (committed())
  | 'commit-end'       // the task of the reported commit(s) ended: the stamp the frame rule uses

/** One trace event: `t` and `frameStart` only in a frame callback; `now` the gate's clock. */
export interface GateTraceEvent {
  e: GateTraceKind
  t: number | null
  frameStart: number | null
  now: number
  /** commits reported so far */
  commits: number
  /** jobs waiting when it happened */
  jobs: number
}

/** Receives every gate event while set (probes only: off by default, a null check when off). */
export type GateTrace = (e: GateTraceEvent) => void

/** The longest a row of declines lasts on the gate clock (ms): the no-stall backstop, never a frame fraction. */
const ROW_MAX = 100

const micro: (fn: () => void) => void = typeof queueMicrotask === 'function'
  ? queueMicrotask
  : fn => { void Promise.resolve().then(fn) }

export class FrameGate {
  private readonly jobs = new Set<() => void>()
  private open = true
  private booked = false
  private queued = false
  private disposed = false
  private flushCount = 0
  private commits = 0
  private lastCommit = -Infinity
  /** the last end-of-task stamp of a commit, and whether its microtask is queued */
  private lastEnd = -Infinity
  private endQueued = false
  /** the gate clock at the first decline of the current row of declines; null when none (see the rules above) */
  private declineAt: number | null = null
  /** the frame start the first decline of the current row found (with `declineAt`; -Infinity when none) */
  private declineStart = -Infinity
  private trace: GateTrace | null = null

  constructor(private readonly clock: FrameClock, private readonly mode: GateMode = 'auto') {}

  /** Jobs run at once (no coalescing): `immediate` mode, or `auto` inside a React act environment. */
  get immediate(): boolean { return this.mode === 'immediate' || (this.mode === 'auto' && reactActEnvironment()) }
  /** No commit since the current frame began: the next request flushes at the end of its task. */
  get isOpen(): boolean { return this.open }
  /** Jobs waiting for the next flush (tests, probes). */
  get waiting(): number { return this.jobs.size }
  /** Flushes so far (tests, probes). */
  get flushes(): number { return this.flushCount }

  /** Turns the trace on (a function) or off (null). Probes only (the A09 burst attribution). */
  setTrace(fn: GateTrace | null): void { this.trace = fn }

  /** Hands a job to the pane's next render (see the rules above). */
  request(job: () => void): void {
    if (this.disposed) return
    if (this.immediate) { job(); return }
    this.jobs.add(job)
    if (!this.open) { this.book(); return }
    if (this.queued) return
    this.queued = true
    micro(() => {
      this.queued = false
      if (this.disposed || this.jobs.size === 0) return
      if (this.open) {
        if (this.trace !== null) this.note('open-flush')
        this.flush()
      } else this.book()
    })
  }

  /**
   * The pane committed (any cause): nothing else is drawn in this frame. Called in the pane's after-commit
   * effect and by the frame-state hooks (react.tsx) after a commit their own store started, which can be a
   * subtree's alone (a cleared block, a folded row, the toast).
   */
  committed(): void {
    if (this.disposed || this.immediate) return
    this.commits++
    this.open = false
    this.lastCommit = this.clock.now()
    if (this.trace !== null) this.note('committed')
    if (!this.endQueued) {
      // the end of this commit's task: after the rest of the commit (layout effects, React's commit hook, sync
      // passive effects); a frame time it crossed is a frame this commit belongs to
      this.endQueued = true
      micro(() => {
        this.endQueued = false
        if (this.disposed) return
        const end = this.clock.now()
        this.lastEnd = end
        if (end > this.lastCommit) this.lastCommit = end
        if (this.trace !== null) this.note('commit-end')
      })
    }
    this.book()
  }

  /** Runs every waiting job now, whatever the frame (a tab coming back: its one render). */
  flushNow(): void {
    if (this.disposed || this.jobs.size === 0) return
    if (this.trace !== null) this.note('flush-now')
    this.flush()
  }

  dispose(): void { this.disposed = true; this.jobs.clear() }

  private book(): void {
    if (this.booked || this.disposed) return
    this.booked = true
    this.clock.once(t => {
      this.booked = false
      if (this.disposed) return
      // the frame this callback runs in already has a commit (one stamped at or after its start): wait one
      // more frame. The start is the frame time once the clock has reached it. A frame time ahead of the clock
      // at all, even by one clock step, means the callback runs in the frame before, and so would a commit that
      // lands before that frame time: the start is taken from the clock alone, with no allowance and no guess
      // of how long the commit takes (A09-p6: the guess said "after the frame time", a 0.2 ms commit landed
      // before it; a 0.1 ms allowance let a small commit do the same)
      const now = this.clock.now()
      let start = t
      if (t > now) {
        // whole periods back assume evenly spaced frames, but an overrunning frame (a long task at 144 Hz: one
        // painted frame of 14 or 20 ms, two or three periods) skips frame times, and its start is earlier than
        // that estimate (A09-p5, A09-p6: a second commit inside one overrun frame). The running frame began at
        // or after the clock's previous frame time, so the rule takes the earlier of the two: never later than
        // the real start (an extra decline from an old previous frame time is bounded below)
        start = frameStartAt(t, now, this.clock.period)
        const prev = this.clock.previousFrameTime
        if (prev > -Infinity && prev < start) start = prev
      }
      if (this.lastCommit >= start) {
        // no stall: a row of declines ends once a later frame has begun by the frame times (a start after the
        // row's first one) AND at least half a frame period (a real frame) has passed since its first decline
        // on the gate clock. A callback without both (a second callback of the same frame, or one whose frame
        // time runs ahead of the clock inside the frame that has the commit) declines again. Backstop: a row
        // never lasts more than ROW_MAX ms on the gate clock
        if (this.declineAt === null) { this.declineAt = now; this.declineStart = start }
        const since = now - this.declineAt
        // the frame-time proof counts only for a clock that disagrees with the frame times (the commit stamped
        // ROW_MAX or more after this start). While they agree, a start at or before the commit stamp is the
        // frame that holds the commit or one before it: a start later than the row's first proves nothing when
        // that first decline came from a late callback with a stale frame time (A09-p7), and the frame rule
        // itself opens the gate at the first start after the commit
        const disagree = this.lastCommit - start >= ROW_MAX
        const override = (disagree && start > this.declineStart && since >= this.clock.period / 2) || since >= ROW_MAX
        if (!override) {
          if (this.trace !== null) this.note('decline', t, start)
          if (this.jobs.size) this.book()
          else this.endRow() // nothing booked: the row ends here
          return
        }
        if (this.trace !== null) this.note('decline-override', t, start)
      }
      this.endRow()
      this.open = true
      if (this.jobs.size) {
        if (this.trace !== null) this.note('frame-flush', t, start)
        this.flush()
      } else if (this.trace !== null) this.note('frame-open', t, start)
    })
  }

  private flush(): void {
    const wasOpen = this.open, wasCommit = this.lastCommit, mark = this.commits
    this.endRow()
    // the render these jobs cause is this frame's one: later requests wait for the next frame
    this.open = false
    this.lastCommit = this.clock.now()
    const jobs = [...this.jobs]
    this.jobs.clear()
    const gen = ++this.flushCount
    for (const j of jobs) j()
    this.book()
    // queued after the jobs ran, so after the sync-render microtask their store listeners scheduled: no
    // commit since the flush means they drew nothing, and the frame is still free (gate as it was)
    micro(() => {
      if (this.disposed || this.commits !== mark || this.flushCount !== gen) return
      this.open = wasOpen
      // an end stamp taken while the flush was checked belongs to an earlier commit: keep it
      this.lastCommit = Math.max(wasCommit, this.lastEnd)
      if (this.trace !== null) this.note('micro-reopen')
      if (this.open && this.jobs.size) {
        if (this.trace !== null) this.note('micro-flush')
        this.flush()
      }
    })
  }

  /** Clears the stamps of a row of declines (the gate opened or flushed, or the row booked nothing). */
  private endRow(): void { this.declineAt = null; this.declineStart = -Infinity }

  private note(e: GateTraceKind, t: number | null = null, frameStart: number | null = null): void {
    this.trace?.({ e, t, frameStart, now: this.clock.now(), commits: this.commits, jobs: this.jobs.size })
  }
}
