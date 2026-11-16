/**
 * Opening sessions with a running run at host start (MASTER-PLAN A.3 step 8, E.2 A10). A goal
 * needs the live agent, so a run continues only once its session is open. The host opens them
 * itself through the Session Controller (`ctx.sessionController`, read optionally, no inject):
 *   - `list()` gives the visible Session rows ordered by activity;
 *   - `inspect(id)` gives a row's header and events without activating its agent; the events are
 *     folded with the contract's `foldLive` to find a run in `running`, `held` or `waiting_human`;
 *   - `resolveAgent(id)` resolves or resumes one ordinary Session ("for another Host API domain").
 * At most the 50 newest rows are inspected, subagent rows are skipped (a child follows its
 * parent), and at most three sessions are opened, newest first. When the service is absent the
 * documented fallback holds: the run continues the moment the person opens the session, and its
 * row shows the paused dot until then (L3 proves whichever holds).
 *
 * `StoredSessions` is the second reader of the controller: a read route that names a stored
 * session with AIDLC on (the person has it open after a restart) opens it the same way.
 *
 * No call here waits for ever: every controller call is raced against a time limit or the
 * caller's signal, because a controller that never answers must not hang the pane's reads or
 * leave the opening at start pending (hand-off H1-05).
 */

import { foldLiveAll } from '../contract/index.js'
import type { AidlcLive } from '../contract/index.js'
import type { AgentLike } from './internal.js'
import type { Clock } from './publish.js'

export const OPEN_AT_START_MAX = 3
/** Rows inspected at most (newest first): each inspection reads a stored log. */
export const OPEN_AT_START_SCAN = 50

export interface StoredSession { id: string; updatedAt: number; live: AidlcLive | null }

/** One Session row as `list()` gives it. */
export interface SessionRowLike { sessionId: string; updatedAt: number; origin?: string; parentSessionId?: string; agentAvailable?: boolean }

/** The Session Controller methods the opener uses (structural; `packages/api/session-controller`). */
export interface SessionControllerLike {
  list(request: Record<string, never>, signal?: AbortSignal): Promise<{ items: readonly SessionRowLike[] }>
  inspect(sessionId: string, signal?: AbortSignal): Promise<{ meta?: { origin?: string; parentSession?: string } | undefined; events: readonly unknown[] }>
  resolveAgent(sessionId: string): Promise<{ agent: unknown } | { error: { message?: string } }>
}

export function controllerOf(value: unknown): SessionControllerLike | null {
  if (value === null || typeof value !== 'object') return null
  const c = value as Partial<SessionControllerLike>
  return typeof c.list === 'function' && typeof c.inspect === 'function' && typeof c.resolveAgent === 'function' ? c as SessionControllerLike : null
}

/**
 * A run that should continue: `running`, `held` (the stop guard kept a turn open; the loop restarts
 * it like a running run, P3-7) or `waiting_human`, in an active session.
 */
export function wantsOpen(live: AidlcLive | null): boolean {
  if (live === null || !live.active || live.run === null) return false
  const state = live.run.state
  return state === 'running' || state === 'held' || state === 'waiting_human'
}

/** Sessions to open: a run in `running`, `held` or `waiting_human`, newest first, at most three. */
export function pickSessionsToOpen(stored: readonly StoredSession[], max = OPEN_AT_START_MAX): string[] {
  return stored
    .filter(entry => wantsOpen(entry.live))
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
    .slice(0, max)
    .map(entry => entry.id)
}

export type OpenOutcome = { kind: 'unavailable' } | { kind: 'opened'; ids: string[]; failed: string[]; inspected: number }

export interface OpenOptions {
  /** True for a session that already has a live agent (nothing to open). */
  alreadyLive(id: string): boolean
  /** The `autoResume` setting: false opens nothing (the paused dot stays). */
  autoResume: boolean
  scan?: number
  max?: number
  signal?: AbortSignal
}

/** `promise`, or a rejection the moment `signal` aborts (the promise itself may never settle). */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => { reject(new Error('The session controller did not answer in time.')) }
    if (signal.aborted) { stop(); return }
    signal.addEventListener('abort', stop, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', stop); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', stop); reject(error instanceof Error ? error : new Error(String(error))) },
    )
  })
}

/** Run `call` with a signal that aborts after `ms` on `clock`; rejects then even when the call never settles. */
export async function within<T>(clock: Clock, ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController()
  const timer = clock.setTimeout(() => { stop.abort() }, ms)
  try {
    return await untilAborted(call(stop.signal), stop.signal)
  } finally {
    clock.clearTimeout(timer)
  }
}

/**
 * Inspect the newest rows one by one until three sessions with a running run are found (or the scan
 * bound is reached), then open them, newest first. One failure never stops the others.
 */
export async function openRunningSessions(controller: SessionControllerLike | null, options: OpenOptions): Promise<OpenOutcome> {
  if (controller === null) return { kind: 'unavailable' }
  if (!options.autoResume) return { kind: 'opened', ids: [], failed: [], inspected: 0 }
  const max = options.max ?? OPEN_AT_START_MAX
  const scan = options.scan ?? OPEN_AT_START_SCAN
  let rows: readonly SessionRowLike[]
  try {
    rows = (await untilAborted(controller.list({}, options.signal), options.signal)).items ?? []
  } catch {
    return { kind: 'opened', ids: [], failed: [], inspected: 0 }
  }
  const newest = rows
    .filter(row => typeof row.sessionId === 'string' && row.origin !== 'subagent' && row.agentAvailable !== true && !options.alreadyLive(row.sessionId))
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.sessionId < b.sessionId ? -1 : 1))
    .slice(0, scan)
  const stored: StoredSession[] = []
  let inspected = 0
  for (const row of newest) {
    if (stored.length >= max || options.signal?.aborted === true) break
    inspected += 1
    try {
      const inspection = await untilAborted(controller.inspect(row.sessionId, options.signal), options.signal)
      if (inspection.meta?.origin === 'subagent') continue
      const live = foldLiveAll(inspection.events as Parameters<typeof foldLiveAll>[0])
      if (wantsOpen(live)) stored.push({ id: row.sessionId, updatedAt: row.updatedAt, live })
    } catch {
      // A row that cannot be read is not opened.
    }
  }
  const ids: string[] = []
  const failed: string[] = []
  for (const id of pickSessionsToOpen(stored, max)) {
    if (options.alreadyLive(id)) continue
    if (options.signal?.aborted === true) { failed.push(id); continue }
    try {
      const result = await untilAborted(controller.resolveAgent(id), options.signal)
      if ('agent' in result) ids.push(id)
      else failed.push(id)
    } catch {
      failed.push(id)
    }
  }
  return { kind: 'opened', ids, failed, inspected }
}

// ---- a stored session a read route names ----------------------------------------------------------

/** How long a stored session that does not use AIDLC is not inspected again by a read route. */
export const STORED_MISS_TTL_MS = 30_000
/** The longest a read route waits for the controller to inspect a stored session, and to open it. */
export const STORED_INSPECT_MS = 10_000
export const STORED_RESOLVE_MS = 30_000

export interface StoredSessionsPort {
  disposed(): boolean
  /** Is the plugin enabled (a switched-off plugin opens nothing)? */
  enabled(): boolean
  controller(): SessionControllerLike | null
  agentOf(id: string): AgentLike | undefined
  readonly clock: Clock
  readonly logger: { warn(message: string): void; info?(message: string): void }
}

/**
 * A stored session a read route names, opened when AIDLC is on in it (its log folds to active)
 * and the plugin is enabled, through the Session Controller's `resolveAgent`: the live agent, or
 * undefined (no controller, a subagent session, AIDLC not on, or it could not be opened in time).
 * A session found not using AIDLC, or one the controller did not answer for, is not looked up
 * again for 30 s (the pane polls every 5 s); one lookup per session at a time.
 */
export class StoredSessions {
  private readonly miss = new Map<string, number>()
  private readonly lookups = new Map<string, Promise<AgentLike | undefined>>()

  constructor(private readonly port: StoredSessionsPort) {}

  resolve(id: string): Promise<AgentLike | undefined> {
    if (this.port.disposed() || !this.port.enabled()) return Promise.resolve(undefined)
    const controller = this.port.controller()
    if (controller === null) return Promise.resolve(undefined)
    const miss = this.miss.get(id)
    if (miss !== undefined && miss > this.port.clock.now()) return Promise.resolve(undefined)
    let lookup = this.lookups.get(id)
    if (lookup === undefined) {
      lookup = this.open(controller, id).finally(() => { this.lookups.delete(id) })
      this.lookups.set(id, lookup)
    }
    return lookup
  }

  private async open(controller: SessionControllerLike, id: string): Promise<AgentLike | undefined> {
    const { clock, logger } = this.port
    try {
      const inspection = await within(clock, STORED_INSPECT_MS, signal => controller.inspect(id, signal))
      const origin = inspection.meta?.origin
      const live = origin === 'subagent' ? null : foldLiveAll(inspection.events as Parameters<typeof foldLiveAll>[0])
      if (live === null || !live.active) { this.noteMiss(id); return undefined }
      const result = await within(clock, STORED_RESOLVE_MS, () => controller.resolveAgent(id))
      if (!('agent' in result)) {
        logger.warn(`could not open session ${id} for the AIDLC pane: ${result.error?.message ?? 'unknown error'}`)
        this.noteMiss(id)
        return undefined
      }
      logger.info?.(`opened session ${id} for the AIDLC pane (AIDLC on, no live agent)`)
      return this.port.agentOf(id) ?? result.agent as AgentLike
    } catch (error) {
      logger.warn(`could not read session ${id} for the AIDLC pane: ${String(error)}`)
      this.noteMiss(id)
      return undefined
    }
  }

  private noteMiss(id: string): void {
    const now = this.port.clock.now()
    if (this.miss.size > 1_000) for (const [key, until] of this.miss) if (until <= now) this.miss.delete(key)
    this.miss.set(id, now + STORED_MISS_TTL_MS)
  }
}
