/**
 * The `aidlc` session projection (MASTER-PLAN A.3 Publishing, A.5 item 2, Q3; B16 #5966, #6485).
 * Registered once, awaited, and the handle retained: every host read goes through
 * `handle.stateOf(session)`, never the deprecated registry-level read. The fold is the contract's
 * reference `foldLive` (five ignorable plugin records plus the old `command/*` records), the stored
 * state goes through `normalizeLive` (version 1 to 2), and the view is the state itself, so the
 * `Object.is` gate publishes only on a real change. `summary: false`: the Session list does not
 * carry it; the map entry carries the `SessionProjectionSummaryExcluded` mark (projection-map.d.ts).
 */

import { foldLive, INITIAL_LIVE, LIVE_STATE_VERSION, normalizeLive, reachesFoldLive, RUN_STATES } from '../contract/index.js'
import type { AidlcLive, RunInfo, RunState } from '../contract/index.js'
import type { EventLike, SessionLike } from './internal.js'
import type { ProjectionDefinitionLike, ProjectionHandleLike } from './registries.js'

export const PROJECTION_KEY = 'aidlc'

/** The schema the registry calls on persisted state and on the wire view: always a valid version-2 state. */
export const liveSchema = { parse: (value: unknown): AidlcLive => normalizeLive(value) }

export const aidlcProjection: ProjectionDefinitionLike<AidlcLive> & { wire: { summary: false } & NonNullable<ProjectionDefinitionLike<AidlcLive>['wire']> } = {
  key: PROJECTION_KEY,
  stateSchema: liveSchema,
  init: () => INITIAL_LIVE,
  apply: (state: AidlcLive, event: EventLike) => foldLive(state, event),
  wire: { viewSchema: liveSchema, view: (state: AidlcLive) => state, summary: false },
  stateVersion: LIVE_STATE_VERSION,
}

// ---- `aidlcRun`: the run state on Session list rows (A.3 step 8, L3-aw1) ------------------------

export const RUN_SUMMARY_KEY = 'aidlcRun'

/**
 * The folded part of the `aidlc` state the row dot needs: whether AIDLC is on and the run (with the
 * fields `foldLive` reads to fold them). Kept small: a Session summary is listed for every row and
 * stored in the projection cache, from which an unopened (cold) row is served.
 */
export interface RunSummaryState {
  active: boolean
  mode: AidlcLive['mode']
  pending: AidlcLive['pending']
  campaign: AidlcLive['campaign']
  run: RunInfo | null
}

/** What a list row carries: the run state while AIDLC is on and a run exists, else null. */
export type RunSummaryView = { state: RunState } | null

export const INITIAL_RUN_SUMMARY: RunSummaryState = Object.freeze({ active: false, mode: INITIAL_LIVE.mode, pending: null, campaign: null, run: null }) as RunSummaryState

/** One frozen view per run state, so the registry's `Object.is` gate publishes only a new state. */
const RUN_VIEWS = Object.freeze(Object.fromEntries(RUN_STATES.map(state => [state, Object.freeze({ state })]))) as Readonly<Record<RunState, { state: RunState }>>

/** Record types that never change a field the summary keeps (the team and the body revision only). */
const SUMMARY_SKIPS: ReadonlySet<string> = new Set(['plugin:aidlc/agent', 'plugin:aidlc/tick'])

/**
 * The summary fold: the contract's `foldLive` over the fields kept; the same object when none
 * changed. It runs for every committed event of every session, so an event the fold never reads
 * (almost all of them) returns the state before anything is built.
 */
export function foldRunSummary(state: RunSummaryState, event: EventLike): RunSummaryState {
  if (!reachesFoldLive(event.type) || SUMMARY_SKIPS.has(event.type)) return state
  const base: AidlcLive = { ...INITIAL_LIVE, active: state.active, mode: state.mode, pending: state.pending, campaign: state.campaign, run: state.run }
  const next = foldLive(base, event)
  if (next.active === state.active && next.mode === state.mode && next.pending === state.pending && next.campaign === state.campaign && next.run === state.run) return state
  return { active: next.active, mode: next.mode, pending: next.pending, campaign: next.campaign, run: next.run }
}

export function runSummaryView(state: RunSummaryState): RunSummaryView {
  return state.active && state.run !== null ? RUN_VIEWS[state.run.state] ?? null : null
}

/** Any stored value as a valid summary state (each field as `normalizeLive` accepts it, the rest reset). */
export function normalizeRunSummary(value: unknown): RunSummaryState {
  if (value === null || typeof value !== 'object') return INITIAL_RUN_SUMMARY
  const v = value as Record<string, unknown>
  const live = normalizeLive({ ...INITIAL_LIVE, active: v.active, mode: v.mode, pending: v.pending, campaign: v.campaign, run: v.run })
  return { active: live.active, mode: live.mode, pending: live.pending, campaign: live.campaign, run: live.run }
}

const runViewSchema = {
  parse: (value: unknown): RunSummaryView => {
    if (value === null || typeof value !== 'object') return null
    const state = (value as { state?: unknown }).state
    return typeof state === 'string' && (RUN_STATES as readonly string[]).includes(state) ? RUN_VIEWS[state as RunState] : null
  },
}

/** Registered by the core beside `aidlc`, with the summary on (the Session list carries it). */
export const runSummaryProjection: ProjectionDefinitionLike<RunSummaryState> = {
  key: RUN_SUMMARY_KEY,
  stateSchema: { parse: normalizeRunSummary },
  init: () => INITIAL_RUN_SUMMARY,
  apply: (state: RunSummaryState, event: EventLike) => foldRunSummary(state, event),
  wire: { viewSchema: runViewSchema, view: runSummaryView, summary: true },
  stateVersion: 1,
}

/** The retained reader; before registration settles (or for a session it cannot fold) it reads the initial state. */
export class LiveReader {
  private handle: ProjectionHandleLike<AidlcLive> | null = null
  attach(handle: ProjectionHandleLike<AidlcLive>): void { this.handle = handle }
  get ready(): boolean { return this.handle !== null }
  of(session: SessionLike): AidlcLive {
    if (this.handle === null) return INITIAL_LIVE
    try { return this.handle.stateOf(session) } catch { return INITIAL_LIVE }
  }
}
