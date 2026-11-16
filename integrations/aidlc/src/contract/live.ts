/**
 * Reference fold of the `aidlc` projection (MASTER-PLAN A.5 item 2): pure, no import from core.
 * An event counts only when it is ignorable and one of the five record types; a payload that
 * fails validation is skipped and counted. The old `command/run` and `command/done` records of
 * `/aidlc on|off` still fold, so sessions made before this build keep their on/off state.
 * Untouched parts keep their object identity, and an event that changes nothing returns the
 * same state object, so the projection's `Object.is` gates see no change.
 *
 * Invariant: foldLive never produces a state that validateLive rejects. Records validate leniently
 * (a newer build may add fields), so the fold copies only the contract fields of a detection and a
 * tag; it caps every list the validator caps (live tags, history, edges, registry); it keeps only
 * legacy command ids that fit the pending check; and it clamps event times to the ISO range.
 * test/contract/live.test.ts checks this after every step of 5,000 random valid records.
 */

import { hasOwn, isPlainObject, run as runChecked } from './check.js'
import { ROOT_AGENT } from './records.js'
import type { AidlcLive, AidlcRecords } from './records.js'
import { CAPS } from './snapshot.js'
import type { AgentSegment, AgentTag, Detect, Iso, RunInfo, Team, TeamEdge } from './snapshot.js'
import { LIVE_FIELDS, isRecordType, validateLive, validateRecord } from './validate.js'

export const LIVE_STATE_VERSION = 2

const EMPTY_TEAM: Team = Object.freeze({ live: [], history: [], edges: [], registry: [] }) as Team

export const INITIAL_LIVE: AidlcLive = Object.freeze({
  v: 2, active: false, mode: 'manual', started: false, campaign: null, run: null, detect: null,
  team: EMPTY_TEAM, rev: 0, pending: null, skipped: 0,
}) as AidlcLive

/** The part of a committed Session event the fold reads. */
export interface LiveEvent { type: string; data?: unknown; time?: number; ignorable?: boolean }

const TERMINAL: ReadonlySet<string> = new Set(['finished', 'cancelled', 'failed'])
const RESUMABLE: ReadonlySet<string> = new Set(['paused', 'held', 'failed'])

/** 9999-12-31T23:59:59.999Z, the last time with a four-digit ISO year. */
const MAX_TIME = 253_402_300_799_999

/** The event time as ISO; a missing, negative, non-finite or far-future time folds at the epoch. */
const isoOf = (time: unknown): Iso =>
  new Date(typeof time === 'number' && time >= 0 && time <= MAX_TIME ? time : 0).toISOString()

/** A legacy command id the pending check accepts (a string or finite number, at most CAPS.id long). */
function commandKey(value: unknown): string | undefined {
  const key = typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
  return key !== undefined && key.length <= CAPS.id ? key : undefined
}

/** `on` / `off` from a legacy command's raw input, or undefined for any other sub-command. */
function switchOf(args: unknown): boolean | undefined {
  const word = (typeof args === 'string' ? args : '').trim().toLowerCase()
  return word === 'on' ? true : word === 'off' ? false : undefined
}

function asObject(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? data as Record<string, unknown> : {}
}

function legacy(state: AidlcLive, event: LiveEvent): AidlcLive {
  const data = asObject(event.data)
  if (event.type === 'turn/start') return state.started ? state : { ...state, started: true }
  if (event.type === 'command/run') {
    if (data.name !== 'aidlc') return state
    const wanted = switchOf(data.args)
    const commandId = commandKey(data.commandId)
    if (wanted === undefined || commandId === undefined) return state
    return { ...state, pending: { commandId, wanted } }
  }
  // command/done
  if (state.pending === null || commandKey(data.commandId) !== state.pending.commandId) return state
  if (data.kind !== 'success') return { ...state, pending: null }
  // Only an inactive session becomes manual: this build also records `/aidlc on` on a session that
  // is already on ("already on", a success), and that must not overwrite an auto start.
  const on = state.pending.wanted
  return { ...state, active: on, mode: on && !state.active ? 'manual' : state.mode, pending: null }
}

function activate(state: AidlcLive, data: AidlcRecords['plugin:aidlc/activate']): AidlcLive {
  const mode = data.on ? (data.by === 'auto' ? 'auto' : 'manual') : state.mode
  return state.active === data.on && state.mode === mode ? state : { ...state, active: data.on, mode }
}

function runOf(state: AidlcLive, data: AidlcRecords['plugin:aidlc/run'], at: Iso): AidlcLive {
  const prev = state.run !== null && state.run.id === data.id ? state.run : null
  const retries = (prev?.retries ?? 0) + (prev !== null && RESUMABLE.has(prev.state) && data.state === 'running' ? 1 : 0)
  const run: RunInfo = {
    id: data.id, kind: data.kind, state: data.state, phase: data.phase,
    started_at: prev?.started_at ?? at,
    ended_at: TERMINAL.has(data.state) ? (prev?.ended_at ?? at) : null,
    retries,
  }
  let campaign = state.campaign
  if (data.kind === 'translation') campaign = data.state === 'cancelled' ? (campaign === 'translation' ? null : campaign) : 'translation'
  if (prev !== null && prev.state === run.state && prev.phase === run.phase && prev.kind === run.kind
    && prev.ended_at === run.ended_at && prev.retries === run.retries && campaign === state.campaign) return state
  return { ...state, run, campaign }
}

/** A fresh detection with only the contract fields (a newer build's extra fields are dropped). */
function detectOf(data: Detect): Detect {
  return {
    kind: data.kind, pair: data.pair === null ? null : { from: data.pair.from, to: data.pair.to }, lines: data.lines, files: data.files,
    score: data.score, signals: data.signals.slice(), reversible: data.reversible, at: data.at, stopped: data.stopped,
  }
}

/** A fresh tag with only the contract fields. */
function tagOf(tag: AgentTag): AgentTag {
  return {
    agentId: tag.agentId, role: tag.role, display: tag.display, glyph: tag.glyph, station: tag.station, gate: tag.gate,
    attempt: tag.attempt, retryOf: tag.retryOf, handoffFrom: tag.handoffFrom, unit: tag.unit,
  }
}

function detect(state: AidlcLive, data: AidlcRecords['plugin:aidlc/detect']): AidlcLive {
  const campaign = data.kind === 'general' ? state.campaign : data.stopped ? null : data.kind
  return { ...state, detect: detectOf(data), campaign }
}

function capped<T>(items: T[], cap: number): T[] {
  return items.length > cap ? items.slice(items.length - cap) : items
}

/** Index of the agent's open (running) segment, newest first. */
function openSegment(history: readonly AgentSegment[], agentId: string): number {
  for (let i = history.length - 1; i >= 0; i--) if (history[i]!.agentId === agentId && history[i]!.to === null) return i
  return -1
}

function closeSegment(history: AgentSegment[], agentId: string, outcome: AgentSegment['outcome'], at: Iso): AgentSegment[] {
  const i = openSegment(history, agentId)
  if (i < 0) return history
  const next = history.slice()
  next[i] = { ...history[i]!, to: at, outcome }
  return next
}

function openNew(history: AgentSegment[], tag: AgentTag, at: Iso, parent: string | null): AgentSegment[] {
  return capped([...history, {
    agentId: tag.agentId, role: tag.role, display: tag.display, station: tag.station, from: at, to: null,
    outcome: 'running', parent, retryOf: tag.retryOf,
  }], CAPS.history)
}

function team(state: AidlcLive, data: AidlcRecords['plugin:aidlc/agent'], at: Iso): AidlcLive {
  const current = state.team
  let { live, history, edges, registry } = current
  const index = live.findIndex(tag => tag.agentId === data.agentId)
  switch (data.op) {
    case 'tag': {
      const tag = tagOf(data.tag!)
      if (index >= 0) {
        live = live.map((item, i) => (i === index ? tag : item))
      } else if (live.length < CAPS.live) {
        live = [...live, tag]
      } else {
        // At the cap the oldest live tag is dropped and its open segment closed.
        const dropped = live[0]!
        live = [...live.slice(1), tag]
        history = closeSegment(history, dropped.agentId, 'done', at)
      }
      if (openSegment(history, tag.agentId) >= 0) history = closeSegment(history, tag.agentId, 'moved', at)
      history = openNew(history, tag, at, data.from ?? null)
      const edge: TeamEdge = tag.handoffFrom !== null
        ? { from: tag.handoffFrom, to: tag.agentId, kind: 'handoff', at }
        : { from: data.from ?? ROOT_AGENT, to: tag.agentId, kind: 'spawned', at }
      edges = capped([...edges, edge], CAPS.edges)
      if (registry.length < CAPS.registry && !registry.some(entry => entry.id === tag.role)) {
        registry = [...registry, { id: tag.role, name: tag.display, role: tag.role }]
      }
      break
    }
    case 'end':
      if (index >= 0) live = live.filter((_, i) => i !== index)
      history = closeSegment(history, data.agentId, data.outcome!, at)
      break
    case 'move': {
      const to = data.to ?? null
      if (index < 0 || live[index]!.station === to) return state
      const moved = { ...live[index]!, station: to }
      live = live.map((item, i) => (i === index ? moved : item))
      history = openNew(closeSegment(history, data.agentId, 'moved', at), moved, at, null)
      break
    }
    default: {
      const from = data.from!
      edges = capped([...edges, { from, to: data.agentId, kind: 'handoff', at }], CAPS.edges)
      if (index >= 0 && live[index]!.handoffFrom !== from) {
        const handed = { ...live[index]!, handoffFrom: from }
        live = live.map((item, i) => (i === index ? handed : item))
      }
    }
  }
  if (live === current.live && history === current.history && edges === current.edges && registry === current.registry) return state
  return { ...state, team: { live, history, edges, registry } }
}

/** Event types the fold reads besides the five records (the first turn and the old `/aidlc on|off` command). */
export const LIVE_LEGACY_TYPES: readonly string[] = ['turn/start', 'command/run', 'command/done']

/**
 * True when an event of this type can change the live state, so a reader may skip every other event
 * without calling foldLive. A record type still folds only from an ignorable event with a valid payload.
 */
export function reachesFoldLive(type: string): boolean {
  return LIVE_LEGACY_TYPES.includes(type) || isRecordType(type)
}

/**
 * Fold one committed Session event into the live state.
 * @param state - state covering every earlier event.
 * @param event - the next committed event.
 * @returns the next state; the same object when the event changes nothing.
 */
export function foldLive(state: AidlcLive, event: LiveEvent): AidlcLive {
  const { type } = event
  if (!reachesFoldLive(type)) return state
  if (LIVE_LEGACY_TYPES.includes(type)) return legacy(state, event)
  if (event.ignorable !== true || !isRecordType(type)) return state
  const checked = validateRecord(type, event.data)
  if (!checked.ok) return { ...state, skipped: state.skipped + 1 }
  const at = isoOf(event.time)
  switch (checked.type) {
    case 'plugin:aidlc/activate': return activate(state, checked.data as AidlcRecords['plugin:aidlc/activate'])
    case 'plugin:aidlc/run': return runOf(state, checked.data as AidlcRecords['plugin:aidlc/run'], at)
    case 'plugin:aidlc/agent': return team(state, checked.data as AidlcRecords['plugin:aidlc/agent'], at)
    case 'plugin:aidlc/detect': return detect(state, checked.data as AidlcRecords['plugin:aidlc/detect'])
    default: {
      const { rev } = checked.data as AidlcRecords['plugin:aidlc/tick']
      return rev > state.rev ? { ...state, rev } : state
    }
  }
}

/** Fold a whole log from the initial state. */
export function foldLiveAll(events: Iterable<LiveEvent>, from: AidlcLive = INITIAL_LIVE): AidlcLive {
  let state = from
  for (const event of events) state = foldLive(state, event)
  return state
}

/** A version-2 state that fails validation keeps every top-level field that passes its own check. */
function salvage(old: Record<string, unknown>): AidlcLive {
  const next: Record<string, unknown> = { ...INITIAL_LIVE }
  for (const [key, check] of Object.entries(LIVE_FIELDS)) {
    if (key !== 'v' && hasOwn(old, key) && runChecked(check, old[key]).ok) next[key] = old[key]
  }
  return next as unknown as AidlcLive
}

/**
 * Accept any stored state, normalizing what an older build wrote: the version-1 state
 * `{ v: 1, active, started, running }` becomes version 2 with its in-flight command kept, and a
 * version-2 state with a bad field keeps its good fields (only the bad ones reset).
 * @param value - persisted projection state.
 * @returns a valid version-2 state.
 */
export function normalizeLive(value: unknown): AidlcLive {
  if (validateLive(value).ok) return value as AidlcLive
  if (!isPlainObject(value)) return INITIAL_LIVE
  if (value.v === 2) return salvage(value)
  if (value.v !== 1) return INITIAL_LIVE
  const running = asObject(value.running)
  const commandId = commandKey(running.commandId)
  const pending = commandId === undefined ? null : { commandId, wanted: running.wanted === true }
  return { ...INITIAL_LIVE, active: value.active === true, started: value.started === true, pending }
}
