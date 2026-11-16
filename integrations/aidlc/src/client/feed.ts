/**
 * One Session's live AIDLC data in the browser: the real half of `PaneSource` (MASTER-PLAN A.3, A.5).
 *
 * Inputs
 * - the `aidlc` projection of the Session (pushed by the tab body and title from `useProjection`; after
 *   B16 it rides the control stream as one `{ sessionId, seq, changes[] }` frame per committed event);
 * - the Session list (`ctx.sessions.list`): descendants' `agentActivity`, `subagentCatalog`, `tokenUsage`,
 *   `modelSelection` and `subagentTiming`, joined into the agent tree (`tree.ts`);
 * - the file-derived body, fetched from `GET /api/aidlc/snapshot?session&since` whenever the projection's
 *   `rev` changes (A.5 item 3a; any change, not only an increase: a revision that went back or came again
 *   within one host start is read again, defects S2-6).
 *
 * Body fetch rules (A.5 item 3a)
 * - the first projection value reads only when its `rev` is newer than the body in hand (that body was just
 *   read whole and is the host's newest); after it, every change of the projection's `rev` reads;
 * - single flight: a `rev` change arriving while a fetch runs schedules exactly one more, which is skipped
 *   when the answer already covers a newer `rev` (`rev` only went up during the flight and the body in hand
 *   is at or past it); a `rev` that went back or repeated during the flight always reads once more;
 * - the read names the rev and the host epoch in hand (`since`, `epoch`);
 * - patches apply only when the epoch matches and the first patch's base is the rev in hand, else the
 *   full body is used, else one immediate re-read with `since=-1` (`applyResponse` of the contract);
 * - first paint, every reconnect and every "Retry" read with `since=-1`;
 * - a read the host has not answered after `READ_LIMIT_MS` is aborted and counts as a failed read (reason
 *   "Cortex did not answer in time"), so a host that never answers cannot block every later read;
 * - a failed fetch keeps the old body, marks it stale (the facts line then reads "out of date") and
 *   retries on the next tick or after 5 s, whichever is first, three times; a later tick still reads;
 * - the body lives in memory only: never in the session log, never in browser storage.
 *
 * Lost connection (L3-av1: a pane must not go on claiming fresh work when its live feed stopped)
 * - the connection's recovery state reaches the feed through `setConnection`. The controller
 *   (`@cortex/client-connection`) reports `connected` while the stream is up; a stopped host or a dropped
 *   stream goes to `connecting` and stays there through every retry; `disconnected` is reported only while
 *   the browser says the network is offline, and turns into `connecting` when the network is back. So both
 *   `connecting` and `disconnected` mean "no live feed";
 * - when the feed has been without a working connection for `OFFLINE_GRACE_MS` (counted from the first lost
 *   state, never restarted by a later one) the body in hand gets the same stale mark as after a failed read
 *   (the facts line reads "out of date" and the health list says why), with no read of its own (it would
 *   only fail);
 * - a blip shorter than that shows nothing (a reconnect that succeeds inside the grace period, the first
 *   connect at start); only `connected` (or no connection service at all) clears the mark, and the new
 *   connection generation reads the whole body again (`reconnect`).
 *
 * A session the host has not opened (L4-aw1)
 * - after a restart the host opens a restored session again only on its next message, and until then the
 *   snapshot route answers 404 `no-session`. That is not a failed read: the feed shows a Now card that says
 *   so (`NO_SESSION`, kind paused, no action; never the load-failed text about locked files or a starting
 *   kit, and no Retry that cannot help), over the body in hand marked out of date, or over an empty body;
 * - it keeps reading quietly, 5 s, 10 s, 20 s, then every 30 s (each read the host refuses is one console
 *   line in the browser), and at once when the projection changes or the session starts a turn (both mean
 *   the host has it now; the wait goes back to 5 s); the first 200 brings the normal pane back.
 *
 * Plugin switched off (S2-10, requests/A10 item 30): a body whose Now card is `plugin-off` is no longer
 * governed, so the session is composed as not active (the off screen and no chip), whatever the projection says.
 *
 * Output rules (A.5 item 4, D.1)
 * - every change inside one animation frame gives one notification (the frame port);
 * - activity text changes at most once per 250 ms per agent (`TreeBuilder`);
 * - untouched parts keep their identity: the snapshot only changes when the projection or the body did,
 *   the tree keeps every unchanged node.
 */

import { applyResponse, INITIAL_LIVE, normalizeLive } from '../contract/index.js'
import type { AgentNode, AidlcBody, AidlcLive, AidlcSnapshot, BodyState, NowCard, PaneInput, Reason } from '../contract/index.js'
import type { ListState, Observable } from './ctx.js'
import { LOAD_LIMIT_MS } from '../pane/model/copy.js'
import { NO_SESSION, WIRE } from './strings.js'
import { TreeBuilder } from './tree.js'
import { NO_SESSION_CODE, PLUGIN_OFF_KEY } from '../contract/routes.js'
import { apiUrl, getJson, messageOf, NETWORK_CODE, ROUTES, WireError, type FetchLike } from './wire.js'

/**
 * The host's refusal code for a session it has not opened (404) and the Now card key of a body the
 * switched-off plugin no longer governs: the contract's values (`src/contract/routes.ts`), which the host
 * uses too. Passed on for the client suites.
 */
export { NO_SESSION_CODE, PLUGIN_OFF_KEY }

/** ms between automatic retries of a failed body fetch. */
export const RETRY_MS = 5000
/** Automatic retries after a failure (a new tick also retries). */
export const MAX_RETRIES = 3
/** ms a body read may stay unanswered before the feed aborts it and treats it as a failed read. */
export const READ_LIMIT_MS = 30_000
/** ms without a first snapshot before the chip reads "Kit problem": the pane's own limit for its load-failed card (`LOAD_LIMIT_MS`, FINAL-DESIGN 9.5), under the name the client suites use. */
export const LOAD_FAIL_MS = LOAD_LIMIT_MS
/** ms without a working connection (`connecting` or `disconnected`) before the body in hand is marked out of date (a short blip shows nothing). */
export const OFFLINE_GRACE_MS = 3000
/** The reason shown with the stale mark while the connection is lost. */
export const OFFLINE_REASON = WIRE.offlineReason
/** The Now card key the feed shows while the host has not opened the session. */
export const NO_SESSION_KEY = 'no-session'
/** Waits between the quiet re-reads while the host has not opened the session; the last one repeats. */
export const NO_SESSION_POLL_MS: readonly number[] = [5000, 10000, 20000, 30000]
/** Child Sessions read once with the projections remote, at most, per feed. */
export const MAX_PROJECTION_READS = 400

export interface Timers {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const browserTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

/** Runs `fn` before the next paint; several calls before it runs are the caller's to coalesce. Returns a cancel. */
export type FrameFn = (fn: () => void) => () => void

export const browserFrame: FrameFn = (fn) => {
  const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
  const caf = (globalThis as { cancelAnimationFrame?: (h: number) => void }).cancelAnimationFrame
  if (typeof raf === 'function') { const h = raf(fn); return () => { caf?.(h) } }
  const h = setTimeout(fn, 16)
  return () => { clearTimeout(h) }
}

export interface FeedPorts {
  sessionId: string
  fetch: FetchLike
  /** The Session list; null in compositions without one (the tree is then the root alone). */
  list: Observable<ListState> | null
  /** Read a Session's projections once (`ctx.sessions.refreshProjections`). */
  refreshProjections?: (sessionId: string) => Promise<void>
  /** The connection's recovery state right now (`ctx.connection.state`), read once when the feed starts. */
  connectionState?: () => unknown
  timers?: Timers
  frame?: FrameFn
}

export interface FeedMeta { title: string; running: boolean; modelLabel: string | null }

/** What the feed publishes: the pane input without the host flags (each tab body adds its own). */
export interface FeedState {
  snapshot: AidlcSnapshot | null
  tree: AgentNode | null
  session: PaneInput['session']
  /** No snapshot 4 s after the feed started (or after the last Retry). */
  loadFailed: boolean
}

/** Counters for tests and the rig (no timers, nothing per frame). */
export interface FeedStats { fetches: number; full: number; failures: number; notifications: number; projectionReads: number }

const OFF_REASON: Reason = { code: 'off', message: 'AIDLC is off for this session.' }
const NO_SESSION_REASON: Reason = { code: NO_SESSION_KEY, message: NO_SESSION.unavailable }

/** The body shown for a Session whose AIDLC is off when the host had no body for it (the off screen reads nothing else). */
function offBody(at: string, error: string | null): AidlcBody {
  return emptyBody(at, OFF_REASON, error === null ? [] : [{ code: 'body-unavailable', message: error }])
}

/** A body with nothing in it: every block unavailable for `why`. */
function emptyBody(at: string, why: Reason, errors: Reason[]): AidlcBody {
  return {
    v: 1, rev: 0, at,
    workspace: { root: '', name: '', installed: true },
    kit: { ok: true, version: null, source: 'none', python: null, warning: null, as_of: null },
    config: null, now: null, plan: null, requirements: null, tasks: null, tasks_omitted: 0, done_count: 0, approvals: [], campaign: null,
    health: {
      check: { result: 'never', as_of: null, head: null, failing_hard: [], gates: {} },
      uncommitted: 0, tracker_drift: [], guards: { failOpen: 0, denied: 0, lastDenial: null }, stopHeld: null,
      errors,
      unavailable: { plan: why, requirements: why, tasks: why },
      activity: { events: 0, agents: 0, tokens: 0 },
    },
  }
}

/**
 * The body in hand, marked out of date after a failed refresh or a lost connection (FINAL-DESIGN 9.4 look,
 * honest "as of"). The mark does not depend on a gate check having run: a body with no checked time
 * (Intake, or any run right after a restart) is marked too, and the pane then says "out of date" with no time.
 */
function staleBody(body: AidlcBody, error: string): AidlcBody {
  const check = body.health.check
  const reason: Reason = { code: 'body-stale', message: WIRE.staleBody(error) }
  return {
    ...body,
    health: {
      ...body.health,
      check: check.result !== 'stale' ? { ...check, result: 'stale' } : check,
      errors: [...body.health.errors, reason],
    },
  }
}

/** The Now card while the host has not opened the session (no action: nothing in the pane can open it). */
function noSessionCard(at: string): NowCard {
  return { key: NO_SESSION_KEY, kind: 'paused', title: NO_SESSION.title, detail: NO_SESSION.detail, ask: NO_SESSION.ask, at, refs: [], actions: [], stats: [] }
}

/**
 * The body shown while the host has not opened the session: the body in hand marked out of date (its plan
 * and tasks stay readable), or an empty body, with the no-session Now card in place of the last one.
 */
function noSessionBody(body: AidlcBody | null, at: string): AidlcBody {
  const base = body === null ? emptyBody(at, NO_SESSION_REASON, []) : staleBody(body, NO_SESSION.reason)
  return { ...base, now: noSessionCard(at) }
}

/** The display projection of a session the host has not opened when no projection arrived either. */
const NO_SESSION_LIVE: AidlcLive = Object.freeze({ ...INITIAL_LIVE, active: true }) as AidlcLive

/** A read the host refused because it has not opened the session. */
function isNoSession(e: unknown): boolean {
  return e instanceof WireError && e.status === 404 && e.code === NO_SESSION_CODE
}

/**
 * Hands `push` the connection's recovery state now and on every change: `connected` (the stream is up),
 * `connecting` (the first connect, and every retry after a stopped host or a dropped stream),
 * `disconnected` (the browser reports the network offline), undefined before the first outcome. The
 * returned stop pushes undefined once: with the service gone, nothing says the connection is lost any more.
 */
export function watchConnectionState(state: Observable<unknown>, push: (now: unknown) => void): () => void {
  push(state.getSnapshot())
  const stop = state.subscribe(() => { push(state.getSnapshot()) })
  return () => { stop(); push(undefined) }
}

/** The fetch of an inert feed: never called (the feed is disposed before it could read). */
const inertFetch: FetchLike = () => Promise.reject(new Error('feed disposed'))

export class SessionFeed {
  readonly sessionId: string
  readonly stats: FeedStats = { fetches: 0, full: 0, failures: 0, notifications: 0, projectionReads: 0 }
  /** The newest `conversationContinuation` value the body pushed (the failed turn the main chat's Continue addresses). */
  continuation: number | null = null

  private readonly ports: FeedPorts
  private readonly timers: Timers
  private readonly frame: FrameFn
  private readonly tree: TreeBuilder
  private readonly listeners = new Set<() => void>()
  private readonly onDispose = new Set<() => void>()
  private liveRaw: unknown = undefined
  private live: AidlcLive | null = null
  /** The last projection `rev` seen (kept while the projection is absent, so its return is compared to it). */
  private lastLiveRev: number | null = null
  /** The projection `rev` went back or repeated since the current fetch started (its answer may predate that). */
  private revBack = false
  private meta: FeedMeta = { title: '', running: false, modelLabel: null }
  private body: BodyState | null = null
  private inflight: AbortController | null = null
  /** Ends the read in flight when the host has not answered it in `READ_LIMIT_MS`. */
  private readTimer: unknown = null
  private again = false
  private full = true
  private failures = 0
  private retriesLeft = 0
  private retryTimer: unknown = null
  private error: string | null = null
  private stale = false
  /** No working connection (`connecting` or `disconnected`) for longer than the grace period: the live feed stopped. */
  private offline = false
  private offlineTimer: unknown = null
  private loadFailTimer: unknown = null
  private loadFailed = false
  /** The host answered the last read with `no-session` (it has not opened the session). */
  private noSession = false
  private noSessionSince = 0
  /** Quiet re-reads made in this no-session spell (the wait grows with it). */
  private noSessionPolls = 0
  private pollTimer: unknown = null
  private throttle: { at: number; handle: unknown } | null = null
  private readonly requested = new Set<string>()
  private readonly readQueue: string[] = []
  private reading = false
  private frameCancel: (() => void) | null = null
  private dirtySnap = true
  private dirtyTree = true
  private dirtySession = true
  private memoSnap: { live: AidlcLive; body: AidlcBody; out: AidlcSnapshot } | null = null
  private memoStale: { body: AidlcBody; error: string; out: AidlcBody } | null = null
  private memoOff: { live: AidlcLive; out: AidlcBody } | null = null
  private memoNoSession: { body: AidlcBody | null; since: number; out: AidlcBody } | null = null
  private state: FeedState
  private readonly unsubscribeList: () => void
  private disposed = false

  /**
   * A feed that is disposed from birth: no read, no timer, no list subscription (what a registry that was
   * already disposed hands a late render, which is about to unmount).
   */
  static inert(sessionId: string): SessionFeed {
    return new SessionFeed({ sessionId, fetch: inertFetch, list: null }, false)
  }

  constructor(ports: FeedPorts, start = true) {
    this.ports = ports
    this.sessionId = ports.sessionId
    this.timers = ports.timers ?? browserTimers
    this.frame = ports.frame ?? browserFrame
    this.tree = new TreeBuilder(ports.sessionId)
    this.state = { snapshot: null, tree: null, session: { id: ports.sessionId, title: '', running: false, modelLabel: null }, loadFailed: false }
    if (!start) {
      this.disposed = true
      this.unsubscribeList = () => undefined
      return
    }
    this.unsubscribeList = ports.list?.subscribe(() => { if (this.treeWanted()) this.mark('tree') }) ?? (() => undefined)
    this.armLoadFail()
    this.startFetch()
    if (ports.connectionState !== undefined) {
      let state: unknown
      try { state = ports.connectionState() } catch { state = undefined }
      this.setConnection(state)
    }
  }

  /* ---------------------------------------------------------------- PaneSource-like face */

  get(): FeedState { return this.state }

  /** True once the feed was dropped (no more reads, timers or notifications). */
  get isDisposed(): boolean { return this.disposed }

  subscribe(onChange: () => void): () => void {
    this.listeners.add(onChange)
    return () => { this.listeners.delete(onChange) }
  }

  /** The feed's clock (the actions' in-flight window runs on the same timers as the feed). */
  get clock(): Timers { return this.timers }

  /**
   * Run `fn` once when the feed is disposed (`dispose` drops the change listeners without a call, so a
   * watcher that must end with the feed registers here). Already disposed: `fn` runs at once. Returns the
   * unregister.
   */
  whenDisposed(fn: () => void): () => void {
    if (this.disposed) { fn(); return () => undefined }
    this.onDispose.add(fn)
    return () => { this.onDispose.delete(fn) }
  }

  /* ---------------------------------------------------------------- inputs */

  /** The `aidlc` projection value (undefined until the host carried it). */
  setLive(raw: unknown): void {
    if (this.disposed || Object.is(raw, this.liveRaw)) return
    this.liveRaw = raw
    const next = raw === undefined ? null : normalizeLive(raw)
    if (next === this.live) return
    this.live = next
    this.mark('snap'); this.mark('tree')
    if (next === null) return
    // the host publishes for a session only once it has opened it: read now, whatever the rev
    const wake = this.noSession
    if (wake) this.noSessionPolls = 0
    const last = this.lastLiveRev
    if (last === next.rev) { if (wake) this.requestFetch(); return }
    this.lastLiveRev = next.rev
    if (last === null) {
      if (wake || next.rev > (this.body?.rev ?? -1)) this.requestFetch()
      return
    }
    // any change reads (S2-6): a lower rev, or a repeat after one, can name a different body in one epoch
    if (next.rev < last) this.revBack = true
    this.requestFetch()
  }

  setMeta(meta: FeedMeta): void {
    if (this.disposed) return
    const m = this.meta
    if (m.title === meta.title && m.running === meta.running && m.modelLabel === meta.modelLabel) return
    const runningChanged = m.running !== meta.running || m.modelLabel !== meta.modelLabel
    this.meta = { ...meta }
    this.mark('session')
    if (runningChanged) this.mark('tree')
    // a turn started: the host opens the session for it, so the wait for the body ends now
    if (this.noSession && meta.running && !m.running) { this.noSessionPolls = 0; this.requestFetch() }
  }

  /** The Session's `conversationContinuation` view (B24: a non-negative `turn/end` seq, or null). */
  setContinuation(seq: unknown): void {
    this.continuation = typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : null
  }

  /**
   * The connection's recovery state. `connecting` and `disconnected` both mean the live feed is not there:
   * a stopped host or a dropped stream reads `connecting` through every retry, and `disconnected` is only
   * the browser being offline. The first of them starts the grace period, after which the body is marked
   * out of date; a later one neither restarts the wait nor clears the mark. `connected` is a working
   * connection and clears both; so does undefined (no connection service, or before its first outcome),
   * since nothing then says the connection is lost.
   */
  setConnection(state: unknown): void {
    if (this.disposed) return
    if (state === 'connecting' || state === 'disconnected') {
      if (this.offline || this.offlineTimer !== null) return
      this.offlineTimer = this.timers.setTimeout(() => {
        this.offlineTimer = null
        if (this.disposed) return
        this.offline = true
        this.mark('snap')
      }, OFFLINE_GRACE_MS)
      return
    }
    if (this.offlineTimer !== null) { this.timers.clearTimeout(this.offlineTimer); this.offlineTimer = null }
    if (this.offline) { this.offline = false; this.mark('snap') }
  }

  /** "Retry" on the load-failed card or the kit card: read the whole body again, now. */
  retry(): void {
    if (this.disposed) return
    this.full = true
    this.failures = 0
    this.retriesLeft = 0
    this.clearRetry()
    if (this.loadFailed) { this.loadFailed = false; this.mark('session') }
    this.armLoadFail()
    this.requestFetch()
  }

  /** A new connection generation: whatever was missed, the next read is a full one. */
  reconnect(): void {
    if (this.disposed) return
    this.full = true
    this.requestFetch()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.inflight?.abort()
    this.inflight = null
    this.clearRead()
    this.clearRetry()
    if (this.loadFailTimer !== null) this.timers.clearTimeout(this.loadFailTimer)
    if (this.offlineTimer !== null) { this.timers.clearTimeout(this.offlineTimer); this.offlineTimer = null }
    this.clearPoll()
    if (this.throttle) this.timers.clearTimeout(this.throttle.handle)
    this.frameCancel?.()
    this.frameCancel = null
    this.unsubscribeList()
    this.listeners.clear()
    const ends = Array.from(this.onDispose)
    this.onDispose.clear()
    for (const fn of ends) fn()
  }

  /* ---------------------------------------------------------------- body fetch */

  private requestFetch(): void {
    if (this.disposed) return
    if (this.inflight !== null) { this.again = true; return }
    if (this.failures > 0) {
      // a tick is one of the retries (whichever comes first); after the three, ticks still read
      this.clearRetry()
      if (this.retriesLeft > 0) this.retriesLeft--
    }
    this.startFetch()
  }

  private startFetch(): void {
    if (this.disposed) return
    this.clearPoll()
    const since = this.full || this.body === null ? -1 : this.body.rev
    const ac = new AbortController()
    this.inflight = ac
    this.clearRead()
    this.readTimer = this.timers.setTimeout(() => {
      this.readTimer = null
      if (this.disposed || this.inflight !== ac) return
      // the host never answered: end this read so the next one can start, and say why the body is out of date
      ac.abort()
      this.onFailure(WIRE.readTimedOut, since)
    }, READ_LIMIT_MS)
    this.again = false
    this.full = false
    this.revBack = false
    this.stats.fetches++
    if (since === -1) this.stats.full++
    // the epoch lets the host answer a restart with the full body at once (A10's route reads it)
    const epoch = since === -1 ? undefined : this.body?.epoch
    getJson(this.ports.fetch, apiUrl(ROUTES.snapshot, { session: this.sessionId, since, epoch }), ac.signal).then(
      json => { if (this.inflight === ac) this.onResponse(json, since) },
      (e: unknown) => {
        if (this.inflight !== ac) return
        if (isNoSession(e)) this.onNoSession()
        // a read that never reached Cortex: the reason beside the out-of-date mark (the feed retries by itself)
        else this.onFailure(e instanceof WireError && e.code === NETWORK_CODE ? WIRE.unreachableReason : messageOf(e), since)
      },
    )
  }

  private onResponse(json: unknown, since: number): void {
    this.inflight = null
    this.clearRead()
    const out = applyResponse(this.body, json)
    if (out.kind === 'resync') {
      if (since !== -1) { this.full = true; this.startFetch(); return }
      this.onFailure(out.reason, since)
      return
    }
    if (out.kind !== 'unchanged') { this.body = out.state; this.mark('snap') }
    this.failures = 0
    this.retriesLeft = 0
    this.clearRetry()
    if (this.stale || this.error !== null) { this.stale = false; this.error = null; this.mark('snap') }
    if (this.noSession) { this.noSession = false; this.noSessionPolls = 0; this.mark('snap') }
    if (this.again) {
      this.again = false
      if (this.full || this.revBack || (this.live?.rev ?? -1) > this.body!.rev) this.startFetch()
    }
  }

  private onFailure(message: string, since: number): void {
    this.inflight = null
    this.clearRead()
    if (since === -1) this.full = true
    this.failures++
    this.stats.failures++
    this.error = message
    if (this.failures === 1) this.retriesLeft = MAX_RETRIES
    this.stale = this.body !== null
    this.mark('snap')
    if (this.again) {
      this.again = false
      if (this.retriesLeft > 0) this.retriesLeft--
      this.startFetch()
      return
    }
    if (this.retriesLeft > 0) {
      this.clearRetry()
      this.retryTimer = this.timers.setTimeout(() => {
        this.retryTimer = null
        if (this.disposed || this.inflight !== null) return
        this.retriesLeft--
        this.startFetch()
      }, RETRY_MS)
    }
  }

  private clearRead(): void {
    if (this.readTimer !== null) { this.timers.clearTimeout(this.readTimer); this.readTimer = null }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) { this.timers.clearTimeout(this.retryTimer); this.retryTimer = null }
  }

  /**
   * The host has not opened the session (404 `no-session`). Not a failure: no stale reason of its own, no
   * timed retries, no load-failed state. The pane shows the no-session card; a quiet re-read waits 5 s, 10 s,
   * 20 s, then 30 s each time, and the next read is a whole one (the host that opens it has a new epoch).
   */
  private onNoSession(): void {
    this.inflight = null
    this.clearRead()
    this.full = true
    this.failures = 0
    this.retriesLeft = 0
    this.clearRetry()
    this.error = null
    this.stale = false
    if (!this.noSession) { this.noSession = true; this.noSessionSince = this.timers.now(); this.noSessionPolls = 0 }
    this.mark('snap')
    if (this.again) { this.again = false; this.startFetch(); return }
    const wait = NO_SESSION_POLL_MS[Math.min(this.noSessionPolls, NO_SESSION_POLL_MS.length - 1)]!
    this.noSessionPolls++
    this.pollTimer = this.timers.setTimeout(() => {
      this.pollTimer = null
      if (this.disposed || this.inflight !== null) return
      this.startFetch()
    }, wait)
  }

  private clearPoll(): void {
    if (this.pollTimer !== null) { this.timers.clearTimeout(this.pollTimer); this.pollTimer = null }
  }

  private armLoadFail(): void {
    if (this.loadFailTimer !== null) this.timers.clearTimeout(this.loadFailTimer)
    this.loadFailTimer = this.timers.setTimeout(() => {
      this.loadFailTimer = null
      if (this.disposed || this.state.snapshot !== null || this.computeSnapshot() !== null) return
      this.loadFailed = true
      this.mark('session')
    }, LOAD_FAIL_MS)
  }

  /* ---------------------------------------------------------------- composition */

  private treeWanted(): boolean {
    const l = this.live
    return l !== null && (l.active || l.run !== null)
  }

  private computeSnapshot(): AidlcSnapshot | null {
    const live = this.live ?? (this.noSession ? NO_SESSION_LIVE : null)
    if (live === null) return null
    const hostBody: AidlcBody | null = this.body?.body ?? null
    let body: AidlcBody | null = hostBody
    // out of date: the last read failed, or the connection is lost (the failed read's own reason wins)
    const staleWhy = this.stale && this.error !== null ? this.error : this.offline ? OFFLINE_REASON : null
    if (this.noSession) {
      const n = this.memoNoSession
      if (n === null || n.body !== hostBody || n.since !== this.noSessionSince) {
        this.memoNoSession = { body: hostBody, since: this.noSessionSince, out: noSessionBody(hostBody, new Date(this.noSessionSince).toISOString()) }
      }
      body = this.memoNoSession!.out
    } else if (body === null) {
      if (live.active || this.failures === 0) return null
      if (this.memoOff?.live !== live) this.memoOff = { live, out: offBody(new Date(this.timers.now()).toISOString(), this.error) }
      body = this.memoOff!.out
    } else if (staleWhy !== null) {
      const m = this.memoStale
      if (m === null || m.body !== body || m.error !== staleWhy) this.memoStale = { body, error: staleWhy, out: staleBody(body, staleWhy) }
      body = this.memoStale!.out
    }
    const m = this.memoSnap
    if (m !== null && m.live === live && m.body === body) return m.out
    const out: AidlcSnapshot = {
      ...body,
      // a body the switched-off plugin no longer governs is not shown as on (S2-10)
      session: { id: this.sessionId, active: live.active && hostBody?.now?.key !== PLUGIN_OFF_KEY, mode: live.mode, campaign: live.campaign },
      run: live.run, detect: live.detect, team: live.team,
    }
    this.memoSnap = { live, body, out }
    return out
  }

  private mark(part: 'snap' | 'tree' | 'session'): void {
    if (part === 'snap') this.dirtySnap = true
    else if (part === 'tree') this.dirtyTree = true
    else this.dirtySession = true
    if (this.frameCancel === null && !this.disposed) this.frameCancel = this.frame(() => { this.frameCancel = null; this.flush() })
  }

  /** Publish what changed since the last frame (one notification at most). */
  flush(): void {
    if (this.disposed) return
    const prev = this.state
    let { snapshot, tree, session, loadFailed } = prev
    if (this.dirtySnap) { this.dirtySnap = false; snapshot = this.computeSnapshot() }
    if (this.dirtyTree) {
      this.dirtyTree = false
      if (this.treeWanted()) {
        const res = this.tree.build(this.ports.list?.getSnapshot() ?? null, this.live, { running: this.meta.running, modelLabel: this.meta.modelLabel }, this.timers.now())
        tree = res.tree
        this.armThrottle(res.dueAt)
        for (const id of res.missing) this.readProjections(id)
      } else tree = null
    }
    if (this.dirtySession) {
      this.dirtySession = false
      const m = this.meta
      if (session.title !== m.title || session.running !== m.running || session.modelLabel !== m.modelLabel) session = { id: this.sessionId, title: m.title, running: m.running, modelLabel: m.modelLabel }
    }
    loadFailed = snapshot === null && this.loadFailed
    if (snapshot !== null && this.loadFailed) this.loadFailed = false
    if (snapshot === prev.snapshot && tree === prev.tree && session === prev.session && loadFailed === prev.loadFailed) return
    this.state = { snapshot, tree, session, loadFailed }
    this.stats.notifications++
    for (const fn of Array.from(this.listeners)) fn()
  }

  private armThrottle(dueAt: number | null): void {
    if (dueAt === null) return
    if (this.throttle !== null && this.throttle.at <= dueAt) return
    if (this.throttle !== null) this.timers.clearTimeout(this.throttle.handle)
    const handle = this.timers.setTimeout(() => { this.throttle = null; this.mark('tree') }, Math.max(0, dueAt - this.timers.now()))
    this.throttle = { at: dueAt, handle }
  }

  /** The `prepareCatalog` pattern (#7932): a child Session the client holds nothing for is read once. */
  private readProjections(id: string): void {
    const read = this.ports.refreshProjections
    if (read === undefined || this.requested.has(id) || this.requested.size >= MAX_PROJECTION_READS) return
    this.requested.add(id)
    this.readQueue.push(id)
    if (this.reading) return
    this.reading = true
    const next = (): void => {
      const one = this.readQueue.shift()
      if (one === undefined || this.disposed) { this.reading = false; return }
      this.stats.projectionReads++
      read(one).then(next, next)
    }
    next()
  }
}
