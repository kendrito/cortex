/**
 * The campaign ledger (B.5): `units.jsonl` is an append-only list of transitions
 * `{ts, unit, from, to, actor, attempt, note, evidenceRef}`, folded into the current state of
 * every unit. The fold is pure and deterministic, skips malformed lines and transitions that do
 * not start from the unit's current state (counted), and keeps each unit's last durable state so
 * a restart can return in-flight units there. Unit states are the contract's (`queued` to
 * `stale`); B.2's `verified-eq` is `reviewing` here.
 */

import type { UnitState } from '../contract/campaign.js'
import { UNIT_STATES } from '../contract/campaign.js'

export interface LedgerEvent {
  ts: string                         // UTC ISO 8601
  unit: string
  from: UnitState
  to: UnitState
  actor: string                      // agent id, `engine` or `person`
  attempt: number
  note: string | null
  evidenceRef: string | null         // `evidence/<file>.json`
  round?: number                     // compile repair round (compiling)
}

/** States a unit can rest in; the others need a live worker. */
export const DURABLE: ReadonlySet<UnitState> = new Set<UnitState>(['queued', 'captured', 'verified', 'integrated', 'parked', 'failed', 'stale'])
export const TRANSIENT: ReadonlySet<UnitState> = new Set<UnitState>(['translating', 'compiling', 'equivalence', 'reviewing'])

/** Allowed transitions (B.2 per-unit loop, plus park, stale, retry and recovery). */
export const TRANSITIONS: Readonly<Record<UnitState, readonly UnitState[]>> = {
  queued: ['captured', 'parked', 'stale', 'failed'],
  captured: ['translating', 'queued', 'parked', 'stale'],
  translating: ['compiling', 'failed', 'parked', 'stale', 'captured', 'queued'],
  compiling: ['compiling', 'equivalence', 'translating', 'failed', 'parked', 'stale', 'captured', 'queued'], // compiling -> compiling: a repair round
  equivalence: ['reviewing', 'failed', 'parked', 'stale', 'captured', 'queued'],
  reviewing: ['verified', 'translating', 'failed', 'parked', 'stale', 'captured', 'queued'],
  verified: ['integrated', 'failed', 'stale'],
  integrated: ['stale', 'failed'],
  parked: ['queued', 'captured', 'translating', 'stale'],
  failed: ['translating', 'captured', 'queued', 'parked', 'stale'],
  stale: ['queued'],
}

export function canMove(from: UnitState, to: UnitState): boolean {
  return TRANSITIONS[from].includes(to)
}

export interface UnitRecord {
  state: UnitState
  durable: UnitState                 // last durable state (where a restart returns an orphaned unit)
  actor: string | null               // the worker while in flight
  attempt: number
  round: number | null
  since: string
  note: string | null                // last note (mismatch, park reason)
  evidenceRef: string | null
  verifiedAt: string | null
  history: number                    // transitions applied
}

export interface Fold {
  units: Map<string, UnitRecord>
  applied: number
  skipped: number                    // malformed lines
  conflicts: number                  // transitions whose `from` was not the unit's state, or not allowed
  last: string | null                // newest timestamp
  verifications: string[]            // timestamps of every move to verified, in order (ETA)
}

const STATE_SET = new Set<string>(UNIT_STATES)

/** Validate one parsed line. */
export function readEvent(raw: unknown): LedgerEvent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const e = raw as Record<string, unknown>
  if (typeof e.ts !== 'string' || Number.isNaN(Date.parse(e.ts))) return null
  if (typeof e.unit !== 'string' || e.unit.length === 0 || e.unit.length > 400) return null
  if (typeof e.from !== 'string' || !STATE_SET.has(e.from) || typeof e.to !== 'string' || !STATE_SET.has(e.to)) return null
  if (typeof e.actor !== 'string' || e.actor.length > 200) return null
  if (typeof e.attempt !== 'number' || !Number.isInteger(e.attempt) || e.attempt < 0) return null
  const note = e.note === undefined || e.note === null ? null : typeof e.note === 'string' ? e.note.slice(0, 400) : null
  const evidenceRef = typeof e.evidenceRef === 'string' ? e.evidenceRef : null
  const round = typeof e.round === 'number' && Number.isInteger(e.round) ? e.round : undefined
  return { ts: e.ts, unit: e.unit, from: e.from as UnitState, to: e.to as UnitState, actor: e.actor, attempt: e.attempt, note, evidenceRef, ...(round !== undefined ? { round } : {}) }
}

/** Start state for every planned unit. */
export function initialFold(unitIds: readonly string[], at: string): Fold {
  const units = new Map<string, UnitRecord>()
  for (const id of unitIds) units.set(id, { state: 'queued', durable: 'queued', actor: null, attempt: 0, round: null, since: at, note: null, evidenceRef: null, verifiedAt: null, history: 0 })
  return { units, applied: 0, skipped: 0, conflicts: 0, last: null, verifications: [] }
}

/** Apply one event in place (the fold owns its maps). Returns whether it applied. */
export function applyEvent(fold: Fold, event: LedgerEvent): boolean {
  const unit = fold.units.get(event.unit)
  if (unit === undefined || unit.state !== event.from || !canMove(event.from, event.to)) { fold.conflicts++; return false }
  unit.state = event.to
  if (DURABLE.has(event.to)) unit.durable = event.to
  unit.actor = TRANSIENT.has(event.to) ? event.actor : null
  unit.attempt = event.attempt
  unit.round = event.to === 'compiling' ? (event.round ?? 1) : null
  unit.since = event.ts
  unit.note = event.note
  if (event.evidenceRef !== null) unit.evidenceRef = event.evidenceRef
  if (event.to === 'verified') { unit.verifiedAt = event.ts; fold.verifications.push(event.ts) }
  if (event.to === 'stale' || event.to === 'queued') unit.verifiedAt = null
  unit.history++
  fold.applied++
  if (fold.last === null || event.ts > fold.last) fold.last = event.ts
  return true
}

/** Fold the text of `units.jsonl` over the planned units. A torn last line is skipped. */
export function foldLedger(unitIds: readonly string[], jsonl: string, at: string): Fold {
  const fold = initialFold(unitIds, at)
  for (const line of jsonl.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    let parsed: unknown
    try { parsed = JSON.parse(trimmed) } catch { fold.skipped++; continue }
    const event = readEvent(parsed)
    if (event === null) { fold.skipped++; continue }
    applyEvent(fold, event)
  }
  return fold
}

/**
 * After a restart: every unit in a transient state without a live worker goes back to its last
 * durable state. Returns the events to append (the caller appends, then applies).
 */
export function recover(fold: Fold, liveWorkers: ReadonlySet<string>, at: string): LedgerEvent[] {
  const out: LedgerEvent[] = []
  for (const [id, unit] of fold.units) {
    if (!TRANSIENT.has(unit.state)) continue
    if (unit.actor !== null && liveWorkers.has(unit.actor)) continue
    const back = canMove(unit.state, unit.durable) ? unit.durable : 'queued'
    out.push({ ts: at, unit: id, from: unit.state, to: back, actor: 'engine', attempt: unit.attempt, note: 'Returned after a restart: no worker was running it', evidenceRef: null })
  }
  return out
}

/**
 * Source drift: a unit whose source hash changed since it was planned (or last captured) is
 * marked stale, unless it never left the queue (then only the recorded hash moves).
 */
export function staleEvents(fold: Fold, planned: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>, at: string): LedgerEvent[] {
  const out: LedgerEvent[] = []
  for (const [id, hash] of current) {
    const before = planned.get(id)
    const unit = fold.units.get(id)
    if (before === undefined || unit === undefined || before === hash) continue
    if (unit.state === 'queued' || unit.state === 'stale') continue
    out.push({ ts: at, unit: id, from: unit.state, to: 'stale', actor: 'engine', attempt: unit.attempt, note: 'The source changed after this unit was planned', evidenceRef: null })
  }
  return out
}

/**
 * The target files a check may build from the translation (S1-1 `emit`): a file is ready when
 * every BODY unit that writes it is verified or integrated; the files of the unit under check are
 * always included. Skeleton units never make a file ready (their stubs are scaffolds), and the
 * leftover files of a parked, failed or unfinished unit are not ready, so one unfinished unit
 * never fails the check of another. `targetOf` gives a unit's target files, workspace-relative
 * (the host's `targetsOf`). Sorted.
 */
export function readyTargets<U extends { id: string; kind: 'skeleton' | 'body' }>(
  plan: { units: readonly U[] }, fold: Pick<Fold, 'units'> | null, targetOf: (unit: U) => readonly string[], underCheck: string | null,
): string[] {
  const written = new Set<string>()
  const blocked = new Set<string>()
  const ready = new Set<string>()
  for (const unit of plan.units) {
    if (unit.kind !== 'body') continue
    const state = fold?.units.get(unit.id)?.state ?? 'queued'
    const done = state === 'verified' || state === 'integrated'
    for (const file of targetOf(unit)) {
      written.add(file)
      if (!done) blocked.add(file)
      if (unit.id === underCheck) ready.add(file)
    }
  }
  for (const file of written) if (!blocked.has(file)) ready.add(file)
  return [...ready].sort()
}
