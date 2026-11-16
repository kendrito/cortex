/**
 * Per-task gate derivation (MASTER-PLAN A.3). The kit has no per-task command, so each task's
 * eight gates are derived from:
 *
 * - `check` findings grouped by `location` (the task file, or one of its review records), and for
 *   the validation gate the findings that name one of the task's requirements;
 * - `resume.tasks[].blocking` (a human step makes the gate `waiting`);
 * - review records per reviewable gate (a sealed verdict other than APPROVE blocks the gate);
 * - `running`: the host has a check in flight for that gate, or a tagged agent is working it.
 *
 * A gate passes for a task only when the task has reached the phase the gate closes (a pending
 * task's audit gate is "not yet", never "passed"); a failure attributed to the task always shows.
 * A gate that failed only on other tasks' findings passes for this one; when it failed on
 * findings the host cannot attribute to any task, a task with nothing of its own is `unknown`,
 * never `pass`. Without a result a gate the task has reached is `unknown` (no result, for example
 * after a restart), a gate ahead of it is `pending`; with the kit unavailable every gate without a
 * result is `unknown`. Pure, except for the attempt memory the caller passes in and keeps.
 */

import { GATE_TABLE } from '../contract/index.js'
import type { Finding, GateKey, GateMode, GateStatus, Iso, Review, TaskGate, TaskStatus } from '../contract/index.js'
import type { GateCheck, KitFinding } from './kit.js'
import { kitMessage } from './neutral.js'
import { baseName, clip } from './text.js'

/** The gates the kit's review loop keeps records for. */
export const REVIEWABLE_GATES: readonly GateKey[] = ['design', 'implementation', 'validation', 'integration']

/** Task statuses at which a gate can be shown as passed for that task. */
export const GATE_REACHED: Readonly<Record<GateKey, readonly TaskStatus[]>> = {
  intake: ['pending', 'in_progress', 'review', 'complete'],
  design: ['pending', 'in_progress', 'review', 'complete'],
  planning: ['pending', 'in_progress', 'review', 'complete'],
  implementation: ['review', 'complete'],
  validation: ['review', 'complete'],
  integration: ['complete'],
  deployment: ['complete'],
  audit: ['complete'],
}

/** The fields of a task the derivation reads. */
export interface GateSubject { id: number; file: string; status: TaskStatus; requirements: readonly string[] }

const wordish = (ch: string | undefined): boolean => ch !== undefined && /[\w-]/u.test(ch)

/** Whether `text` names `id` as a whole token (no letter, digit, `_` or `-` on either side). */
export function mentions(text: string, id: string): boolean {
  if (id.length === 0) return false
  for (let i = text.indexOf(id); i !== -1; i = text.indexOf(id, i + 1)) {
    if (!wordish(text[i - 1]) && !wordish(text[i + id.length])) return true
  }
  return false
}

/** Whether a finding belongs to the task: its file, one of its review records, or (validation) one of its requirements. */
export function ownsFinding(task: GateSubject, finding: KitFinding, gate: GateKey): boolean {
  if (finding.location !== null) {
    const name = baseName(finding.location)
    if (name === baseName(task.file)) return true
    const prefix = `review-${String(task.id)}-`
    if (name.startsWith(prefix) && name.endsWith('.md') && /^[a-z]+$/u.test(name.slice(prefix.length, -3))) return true
  }
  if (gate === 'validation') return task.requirements.some(id => mentions(finding.message, id))
  return false
}

/** A finding as the contract carries it: human-only commands cut, message neutralised, path kept (dropped when too long). */
export function contractFinding(finding: KitFinding): Finding {
  const location = finding.location === null || finding.location.length > 1024 ? null : finding.location
  return { level: finding.level, message: clip(kitMessage(finding.message), 400), location }
}

/** What the attempt memory keeps per task and gate between builds. */
export interface GateMemoryEntry {
  status: GateStatus; attempt: number; previous: TaskGate['previous']
  /** The top finding's message ('' when none), to tell a new result from a repeated one. */
  message: string
  /** The `as_of` shown for this result: the time it was first seen. */
  asOf: Iso | null
  /** When this result was first seen (a failure's time in `previous`). */
  at: Iso
}
export type GateMemory = Map<string, GateMemoryEntry>
export const memoryKey = (task: number, gate: GateKey): string => `${String(task)}:${gate}`

export interface GateContext {
  modes: Readonly<Record<GateKey, GateMode>>
  checks: Readonly<Partial<Record<GateKey, GateCheck>>>
  /** False when the kit cannot run (Python missing, kit broken, circuit open). */
  kitOk: boolean
  /** Gates with a host check in flight: every task (`'all'`) or the listed task ids. */
  inFlight: Readonly<Partial<Record<GateKey, readonly number[] | 'all'>>>
  /**
   * Per gate: does its last check hold an error or warning that no task in the workspace owns?
   * A gate that failed only on other tasks' findings passes for this task; one that failed on
   * findings nobody owns is unknown. Missing means "cannot tell", which reads as unowned.
   */
  unowned?: Readonly<Partial<Record<GateKey, boolean>>>
  at: Iso
}

export interface TaskGateFacts {
  blocking: { gate: GateKey; message: string; human: boolean; at: Iso } | null
  reviews: readonly Review[]
  /** Live tagged agents working this task: the gate each works and its attempt number. */
  agents: readonly { gate: GateKey | null; attempt: number }[]
}

const PREVIOUS_CAP = 20

/** Derive one task's eight gates; updates `memory` for the task. */
export function deriveTaskGates(task: GateSubject, facts: TaskGateFacts, context: GateContext, memory: GateMemory): TaskGate[] {
  return GATE_TABLE.map(({ key, id }) => {
    const mode = context.modes[key]
    const base = deriveOne(task, key, mode, facts, context)
    const agentAttempt = facts.agents.filter(agent => agent.gate === key).reduce((max, agent) => Math.max(max, agent.attempt), 0)
    const remembered = memory.get(memoryKey(task.id, key))
    const { attempt, previous } = nextAttempt(remembered, base.status, agentAttempt)
    const message = base.top?.message ?? ''
    // A result that says the same as before keeps the time it was first seen ("Passed, 14:02"
    // stays 14:02 when a later check agrees), so a re-check does not rewrite every task.
    const same = remembered !== undefined && remembered.status === base.status && remembered.message === message
    const kept = same ? remembered : undefined
    const asOf = kept !== undefined && kept.asOf !== null && base.as_of !== null ? kept.asOf : base.as_of
    memory.set(memoryKey(task.id, key), { status: base.status, attempt, previous, message, asOf, at: kept?.at ?? asOf ?? context.at })
    return { key, id, state: mode, ...base, as_of: asOf, attempt, previous }
  })
}

type Derived = Pick<TaskGate, 'status' | 'top' | 'findingCount' | 'source' | 'as_of'>

function deriveOne(task: GateSubject, key: GateKey, mode: GateMode, facts: TaskGateFacts, context: GateContext): Derived {
  if (mode === 'off') return { status: 'skip', top: null, findingCount: 0, source: 'derived', as_of: null }
  const reached = GATE_REACHED[key].includes(task.status)
  const check = context.checks[key]
  let out: Derived

  if (check === undefined) {
    // No result (none yet, or the host restarted: results live in memory only). A task that has
    // reached the gate reads "no result", never "not started"; only a gate ahead of the task is
    // pending, and only while the kit can run.
    out = { status: context.kitOk && !reached ? 'pending' : 'unknown', top: null, findingCount: 0, source: 'derived', as_of: null }
  } else {
    const own = check.findings.filter(finding => finding.level !== 'info' && ownsFinding(task, finding, key))
    const errors = own.filter(finding => finding.level === 'error')
    const warnings = own.filter(finding => finding.level === 'warning')
    const top = errors[0] ?? warnings[0]
    let status: GateStatus
    if (check.status === 'SKIP') status = 'skip'
    else if (errors.length > 0) status = mode === 'hard' ? 'fail' : 'warn'
    else if (warnings.length > 0) status = 'warn'
    else if (!reached) status = 'pending'
    else if (check.status === 'PASS') status = 'pass'
    else if ((check.status === 'WARN' || check.status === 'FAIL') && context.unowned?.[key] === false) status = 'pass'
    else status = 'unknown'                  // WARN or FAIL on findings nobody owns, ERROR, DELEGATED
    out = { status, top: top === undefined ? null : contractFinding(top), findingCount: own.length, source: 'check', as_of: check.at }
  }

  // A sealed review that does not approve blocks its gate.
  if (REVIEWABLE_GATES.includes(key)) {
    const review = facts.reviews.find(entry => entry.gate === key)
    if (review !== undefined && review.state === 'blocked' && out.status !== 'fail') {
      out = {
        status: mode === 'hard' ? 'fail' : 'warn', source: 'review', as_of: review.sealed_at ?? out.as_of, findingCount: Math.max(1, out.findingCount),
        top: { level: 'error', message: clip(`The ${key} review was sealed with ${review.verdict ?? 'no'} verdict.`, 400), location: null },
      }
    }
  }

  // What blocks the task now (resume, the kit's per-task view).
  if (facts.blocking !== null && facts.blocking.gate === key) {
    const top: Finding = { level: 'error', message: clip(facts.blocking.message, 400), location: null }
    if (facts.blocking.human) out = { status: 'waiting', top, findingCount: Math.max(1, out.findingCount), source: 'resume', as_of: facts.blocking.at }
    else if (out.status !== 'fail') out = { status: mode === 'hard' ? 'fail' : 'warn', top, findingCount: Math.max(1, out.findingCount), source: 'resume', as_of: facts.blocking.at }
  }

  // Checking: an agent works the gate, or a host check is in flight for it.
  if (out.status !== 'waiting' && out.status !== 'skip') {
    const agentOn = facts.agents.some(agent => agent.gate === key)
    const flight = context.inFlight[key]
    const checking = flight !== undefined && (flight === 'all' || flight.includes(task.id))
    const relevant = reached || out.status === 'fail' || out.status === 'warn'
    if (agentOn || (checking && relevant)) out = { ...out, status: 'running' }
  }
  return out
}

/**
 * The attempt number and retry history. The first result or check is attempt 1; a gate that goes
 * from `fail` to `running` (a retry, or a re-check after a change) starts the next attempt and the
 * failure moves into `previous`. A tagged agent's own attempt number wins when it is higher.
 */
function nextAttempt(prev: GateMemoryEntry | undefined, status: GateStatus, agentAttempt: number): { attempt: number; previous: TaskGate['previous'] } {
  const idle = status === 'pending' || status === 'skip' || status === 'unknown'
  if (prev === undefined) return { attempt: Math.max(idle ? 0 : 1, agentAttempt), previous: [] }
  let attempt = prev.attempt
  let previous = prev.previous
  if (status === 'running' && prev.status === 'fail') {
    previous = [...prev.previous, { status: 'fail' as const, message: prev.message, at: prev.at, attempt: Math.max(1, prev.attempt) }].slice(-PREVIOUS_CAP)
    attempt = Math.max(1, prev.attempt) + 1
  } else if (!idle) {
    attempt = Math.max(1, attempt)
  }
  return { attempt: Math.max(attempt, agentAttempt), previous }
}

/** Drop memory entries of tasks that are no longer in the body. */
export function pruneMemory(memory: GateMemory, taskIds: ReadonlySet<number>): void {
  for (const key of memory.keys()) {
    const id = Number(key.slice(0, key.indexOf(':')))
    if (!taskIds.has(id)) memory.delete(key)
  }
}
