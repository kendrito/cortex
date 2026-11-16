/**
 * One feed per Session, shared by everything the client draws for it (the tab body, the tab chip, the
 * header badge). A feed lives while something holds it. A feed that nobody holds yet (made or read by a
 * render that has not committed) is kept for a grace period, renewed by every further read, so a slow or
 * time-sliced render that yields across tasks before it commits still finds it; one that never commits is
 * dropped after that. A release followed at once by a new hold (a remount) keeps the same feed, so a
 * re-render never re-reads the body. After dispose nothing new is made or kept: reads get an inert feed
 * (disposed from birth) and holds do nothing.
 */

import { SessionFeed, type FeedPorts } from './feed.js'

export type FeedFactory = (sessionId: string) => FeedPorts

/** How long a feed nobody holds yet is kept (a render that reads it may commit later than the next task). */
export const UNHELD_GRACE_MS = 3000
/** How long a feed is kept after its last holder let go (a remount re-holds it in the same commit). */
export const RELEASE_GRACE_MS = 0

const noRelease = (): void => undefined

interface Entry { feed: SessionFeed; holds: number; sweep: unknown; token: object | null }

export class FeedRegistry {
  private readonly entries = new Map<string, Entry>()
  private disposed = false

  constructor(
    private readonly ports: FeedFactory,
    private readonly defer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
    private readonly cancel: (handle: unknown) => void = h => { clearTimeout(h as ReturnType<typeof setTimeout>) },
  ) {}

  /**
   * The Session's feed, created on first use (safe during render). While nobody holds it, every read
   * renews its grace period.
   */
  get(sessionId: string): SessionFeed {
    // after dispose (plugin dispose or hot reload, a seat rendering before its slot unmounts): a feed that
    // is disposed from birth and never stored, so nothing is read, armed or left behind
    if (this.disposed) return SessionFeed.inert(sessionId)
    const e = this.entry(sessionId)
    if (e.holds <= 0) this.scheduleSweep(sessionId, e, UNHELD_GRACE_MS)
    return e.feed
  }

  /** Hold the feed (from a layout effect); the returned release is idempotent. */
  hold(sessionId: string): () => void {
    if (this.disposed) return noRelease
    const e = this.entry(sessionId)
    const feed = e.feed
    e.holds++
    this.cancelSweep(e)
    let held = true
    return () => {
      if (!held) return
      held = false
      const cur = this.entries.get(sessionId)
      if (cur === undefined || cur.feed !== feed) return
      cur.holds--
      if (cur.holds <= 0) this.scheduleSweep(sessionId, cur, RELEASE_GRACE_MS)
    }
  }

  /** Every live feed (the reconnect signal reaches all of them). */
  forEach(fn: (feed: SessionFeed) => void): void {
    for (const e of this.entries.values()) fn(e.feed)
  }

  get size(): number { return this.entries.size }

  /** True once the registry was disposed (reads then get inert feeds and holds do nothing). */
  get isDisposed(): boolean { return this.disposed }

  dispose(): void {
    this.disposed = true
    for (const e of this.entries.values()) { this.cancelSweep(e); e.feed.dispose() }
    this.entries.clear()
  }

  private entry(sessionId: string): Entry {
    let e = this.entries.get(sessionId)
    if (e === undefined) {
      e = { feed: new SessionFeed(this.ports(sessionId)), holds: 0, sweep: null, token: null }
      this.entries.set(sessionId, e)
    }
    return e
  }

  private cancelSweep(e: Entry): void {
    if (e.sweep !== null) this.cancel(e.sweep)
    e.sweep = null
    e.token = null
  }

  /** (Re)arm the entry's sweep; a sweep that was replaced or cancelled does nothing even if it still runs. */
  private scheduleSweep(sessionId: string, e: Entry, ms: number): void {
    this.cancelSweep(e)
    if (this.disposed) return
    const token = {}
    e.token = token
    e.sweep = this.defer(() => {
      if (e.token !== token) return
      e.sweep = null
      e.token = null
      if (e.holds > 0 || this.entries.get(sessionId) !== e) return
      this.entries.delete(sessionId)
      e.feed.dispose()
    }, ms)
  }
}
