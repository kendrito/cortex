/**
 * Publishing one session's body (MASTER-PLAN A.3 Publishing, A.5 items 1 and 3a, D.2 "Body fetch",
 * "Session log"). The snapshot builder (A05) says what changed; this module keeps the ring of the
 * last 32 patches, answers `GET /api/aidlc/snapshot` from memory, and coalesces the "body changed"
 * ticks to at most one per second per session.
 *
 *   - `since = rev` in hand: an empty answer. `since` inside the ring: the chained patches from it.
 *     `since = -1`, older than the ring, newer than the body, or a reader from another host start
 *     (its `epoch` differs): the full body.
 *   - A tick names the newest revision and the union of the blocks that moved since the last tick.
 *     The first change after a quiet second ticks at once; changes inside the second wait for one
 *     timer (only while a tick is pending: no timer otherwise).
 */

import { PATCH_RING } from '../contract/index.js'
import type { AidlcBody, BodyBlock, SnapshotPatch, SnapshotResponse } from '../contract/index.js'

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms)
    ;(handle as { unref?: () => void }).unref?.()
    return handle
  },
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** The ring of patches and the body they lead to. */
export class PatchRing {
  private patches: SnapshotPatch[] = []
  private current: AidlcBody | null = null
  constructor(private readonly size: number = PATCH_RING) {}

  get body(): AidlcBody | null { return this.current }
  get rev(): number { return this.current?.rev ?? -1 }
  get length(): number { return this.patches.length }
  /** The oldest revision a reader can be patched from. */
  get oldestBase(): number | null { return this.patches[0]?.base ?? null }

  /** A first build or a rebuild after restart: no patch, the ring starts over. */
  reset(body: AidlcBody): void {
    this.current = body
    this.patches = []
  }

  /** One change: the patch from the previous body and the body it produced. */
  push(patch: SnapshotPatch, body: AidlcBody): void {
    const last = this.patches.at(-1)
    if (this.current !== null && patch.base !== this.current.rev) {
      // A patch that does not continue the chain resets it, so a reader never gets a broken chain.
      this.patches = []
    } else if (last !== undefined && last.rev !== patch.base) {
      this.patches = []
    }
    this.patches.push(patch)
    if (this.patches.length > this.size) this.patches.splice(0, this.patches.length - this.size)
    this.current = body
  }

  /** The answer for a reader at `since` (and, when it says so, from host start `epoch`). */
  response(epoch: string, since: number, readerEpoch?: string | null): SnapshotResponse & { kind: 'full' | 'patch' | 'empty' } {
    const body = this.current
    if (body === null) throw new Error('aidlc: no body yet')
    const full = (): SnapshotResponse & { kind: 'full' } => ({ kind: 'full', epoch, rev: body.rev, full: body, patches: [] })
    if (readerEpoch !== undefined && readerEpoch !== null && readerEpoch !== '' && readerEpoch !== epoch) return full()
    if (!Number.isSafeInteger(since) || since < 0 || since > body.rev) return full()
    if (since === body.rev) return { kind: 'empty', epoch, rev: body.rev, full: null, patches: [] }
    const start = this.patches.findIndex(patch => patch.base === since)
    if (start < 0) return full()
    return { kind: 'patch', epoch, rev: body.rev, full: null, patches: this.patches.slice(start) }
  }
}

/** At most one tick per `intervalMs`; the first change after a quiet interval ticks at once. */
export class TickLimiter {
  private last = Number.NEGATIVE_INFINITY
  private timer: unknown = null
  private pending: { rev: number; blocks: Set<BodyBlock> } | null = null
  coalesced = 0

  constructor(
    private readonly emit: (rev: number, blocks: BodyBlock[]) => void,
    private readonly clock: Clock = systemClock,
    private readonly intervalMs = 1_000,
  ) {}

  /** A change to announce. */
  note(rev: number, blocks: readonly BodyBlock[]): void {
    if (this.pending === null) this.pending = { rev, blocks: new Set(blocks) }
    else {
      this.coalesced += 1
      this.pending.rev = Math.max(this.pending.rev, rev)
      for (const block of blocks) this.pending.blocks.add(block)
    }
    const wait = this.last + this.intervalMs - this.clock.now()
    if (wait <= 0) this.flush()
    else if (this.timer === null) this.timer = this.clock.setTimeout(() => { this.timer = null; this.flush() }, wait)
  }

  /** Emit the pending tick now (also used on dispose, so a last change is never lost). */
  flush(): void {
    if (this.timer !== null) { this.clock.clearTimeout(this.timer); this.timer = null }
    const pending = this.pending
    if (pending === null) return
    this.pending = null
    this.last = this.clock.now()
    this.emit(pending.rev, [...pending.blocks])
  }

  get waiting(): boolean { return this.pending !== null }

  dispose(): void {
    if (this.timer !== null) { this.clock.clearTimeout(this.timer); this.timer = null }
    this.pending = null
  }
}

/**
 * Events per sliding minute (D.2 "Kit calls: steady state at most 6 spawns per minute"): the count
 * in the last `windowMs`, and the most any window held. Recording is amortized O(1); only the
 * events of the current window are kept.
 */
export class RateWindow {
  private times: number[] = []
  private head = 0
  /** The most events any one window held. */
  most = 0
  total = 0

  constructor(readonly windowMs = 60_000) {}

  note(now: number): void {
    this.prune(now)
    this.times.push(now)
    this.total += 1
    this.most = Math.max(this.most, this.times.length - this.head)
  }

  /** Events in the window that ends now. */
  count(now: number): number {
    this.prune(now)
    return this.times.length - this.head
  }

  private prune(now: number): void {
    while (this.head < this.times.length && this.times[this.head]! <= now - this.windowMs) this.head += 1
    if (this.head > 1_024 && this.head * 2 > this.times.length) { this.times = this.times.slice(this.head); this.head = 0 }
  }
}

/**
 * The last `size` values of one measure (fetch times, patch sizes) for the D.2 "Body fetch" counters
 * on `GET /api/aidlc/state` (L2: median patch under 4 KB, a fetch from memory under 5 ms). A fixed
 * ring: recording is O(1) with no allocation; the median sorts a copy only when the state is read.
 */
export class SampleWindow {
  private readonly values: Float64Array
  private next = 0
  private filled = 0
  /** Every value ever recorded, and their sum (not only the window). */
  count = 0
  total = 0

  constructor(readonly size = 256) {
    this.values = new Float64Array(Math.max(1, Math.floor(size)))
  }

  record(value: number): void {
    if (!Number.isFinite(value)) return
    this.values[this.next] = value
    this.next = (this.next + 1) % this.values.length
    if (this.filled < this.values.length) this.filled += 1
    this.count += 1
    this.total += value
  }

  /** The largest value in the window (0 when empty). */
  max(): number {
    let most = 0
    for (let i = 0; i < this.filled; i++) most = Math.max(most, this.values[i]!)
    return most
  }

  /** The median of the window (the mean of the two middle values for an even count; 0 when empty). */
  median(): number {
    if (this.filled === 0) return 0
    const sorted = Float64Array.from(this.values.subarray(0, this.filled)).sort()
    const mid = this.filled >> 1
    return this.filled % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  }
}
