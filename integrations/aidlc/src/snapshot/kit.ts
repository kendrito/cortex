/**
 * Tier 2 inputs: the kit's own JSON (`status --format json`, `resume --json`,
 * `check --format json [--gate <key>]`), read tolerantly. Output captured on Windows may start
 * with a byte order mark; a field of the wrong type is dropped, never trusted. Shapes follow
 * `maps/aidlc-kit.md` section 2 and the kit's `commands/status.py`, `resume.py`, `check.py`.
 * Pure.
 */

import { GATE_KEYS, gateKeyOf } from '../contract/index.js'
import type { GateKey, GateMode, Iso } from '../contract/index.js'

export interface KitFinding { level: 'error' | 'warning' | 'info'; message: string; location: string | null }
export type KitGateStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIP' | 'ERROR' | 'DELEGATED'

export interface KitMilestone { name: string; due: string | null; tasks: number[]; complete: number; members: number; overdue: boolean | null }
export interface KitStatus {
  profile: string | null
  gates: Partial<Record<GateKey, GateMode>>
  activeTasks: { id: number; file: string; status: string; awaitingDesignApproval: boolean }[]
  activePlans: { file: string; members: number; complete: number; milestones: KitMilestone[] | null }[]
  doneTaskCount: number | null
  trackerMissingRows: number[]
}
export interface KitResumeTask {
  id: number; file: string; status: string; title: string
  blocking: { gate: GateKey | null; message: string; location: string | null; designApproval: boolean } | null
  lastReview: { gate: string; verdict: string; sealedAt: string } | null
}
export interface KitRunNode { node: string; kind: 'approval' | 'question'; command: string | null; question: string | null; options: string[] }
export interface KitRun { id: string; workflow: string; state: string; waiting: string | null; nodes: KitRunNode[] }
export interface KitResume {
  profile: string | null
  nextMilestone: { plan: string | null; name: string; due: string | null; complete: number; members: number } | null
  tasks: KitResumeTask[]
  runs: KitRun[]
  /** Uncommitted lifecycle files, or null when git could not say. */
  uncommitted: { status: string; path: string }[] | null
  next: { agent: string[]; human: string[] }
}
export interface KitGateResult {
  gate: GateKey; state: GateMode; status: KitGateStatus; findings: KitFinding[]
  /** The verifier's exception text when the status is ERROR (the kit's `message`); null otherwise. */
  error: string | null
}
export interface KitCheck { profile: string | null; result: 'passed' | 'failed' | null; gates: KitGateResult[] }

/** One gate's latest check result as the host keeps it (A.3 scheduler: per gate, with its time). */
export interface GateCheck {
  status: KitGateStatus
  state: GateMode
  findings: KitFinding[]
  at: Iso
  head: string | null
  /** The verifier's exception text when the status is ERROR; null or absent otherwise. */
  error?: string | null
}

/** A kit result together with the time the host received it. */
export interface Timed<T> { value: T; at: Iso }

/** Parse kit stdout as JSON; a byte order mark is removed; null when it is not JSON. */
export function parseKitJson(text: string): unknown {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  try {
    return JSON.parse(body) as unknown
  } catch {
    return null
  }
}

type Rec = Record<string, unknown>
const rec = (value: unknown): Rec | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Rec : null)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const int = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null)
const ids = (value: unknown): number[] => list(value).map(int).filter((n): n is number => n !== null && n > 0)
const mode = (value: unknown): GateMode | null => (value === 'hard' || value === 'soft' || value === 'off' ? value : null)
const STATUSES: readonly KitGateStatus[] = ['PASS', 'WARN', 'FAIL', 'SKIP', 'ERROR', 'DELEGATED']

function finding(value: unknown): KitFinding | null {
  const r = rec(value)
  if (r === null) return null
  const level = r.level === 'error' || r.level === 'warning' || r.level === 'info' ? r.level : null
  const message = str(r.message)
  if (level === null || message === null) return null
  return { level, message, location: str(r.location) }
}

function milestone(value: unknown): KitMilestone | null {
  const r = rec(value)
  const name = str(r?.name)
  if (r === null || name === null) return null
  return {
    name, due: str(r.due), tasks: ids(r.tasks), complete: int(r.complete) ?? 0, members: int(r.members) ?? 0,
    overdue: typeof r.overdue === 'boolean' ? r.overdue : null,
  }
}

/** `status --format json`. Gate states are keyed by gate id there (`G-REQ`); here by key. */
export function readStatus(json: unknown): KitStatus | null {
  const r = rec(json)
  if (r === null) return null
  const gates: Partial<Record<GateKey, GateMode>> = {}
  const rawGates = rec(r.gates)
  if (rawGates !== null) {
    for (const [idOrKey, value] of Object.entries(rawGates)) {
      const key = gateKeyOf(idOrKey)
      const state = mode(value)
      if (key !== undefined && state !== null) gates[key] = state
    }
  }
  const activeTasks = list(r.active_tasks).flatMap(value => {
    const t = rec(value)
    const id = int(t?.id)
    if (t === null || id === null || id < 1) return []
    return [{ id, file: str(t.file) ?? '', status: str(t.status) ?? '', awaitingDesignApproval: t.awaiting_design_approval === true }]
  })
  const activePlans = list(r.active_plans).flatMap(value => {
    const p = rec(value)
    const file = str(p?.file)
    if (p === null || file === null) return []
    const milestones = p.milestones === null ? null : list(p.milestones).map(milestone).filter((m): m is KitMilestone => m !== null)
    return [{ file, members: int(p.members) ?? 0, complete: int(p.complete) ?? 0, milestones }]
  })
  return {
    profile: str(r.profile), gates, activeTasks, activePlans,
    doneTaskCount: int(r.done_task_count), trackerMissingRows: ids(r.tracker_missing_rows),
  }
}

/** `resume --json`. */
export function readResume(json: unknown): KitResume | null {
  const r = rec(json)
  if (r === null) return null
  const tasks = list(r.tasks).flatMap((value): KitResumeTask[] => {
    const t = rec(value)
    const id = int(t?.id)
    if (t === null || id === null || id < 1) return []
    const b = rec(t.blocking)
    const lr = rec(t.last_review)
    return [{
      id, file: str(t.file) ?? '', status: str(t.status) ?? '', title: str(t.title) ?? '',
      blocking: b === null ? null : {
        gate: gateKeyOf(str(b.gate) ?? '') ?? null, message: str(b.message) ?? '', location: str(b.location),
        designApproval: b.design_approval === true,
      },
      lastReview: lr === null ? null : { gate: str(lr.gate) ?? '', verdict: str(lr.verdict) ?? '', sealedAt: str(lr.sealed_at) ?? '' },
    }]
  })
  const runs = list(r.runs).flatMap((value): KitRun[] => {
    const run = rec(value)
    const id = str(run?.id)
    if (run === null || id === null || id.length === 0) return []
    const nodes = list(run.nodes).flatMap((entry): KitRunNode[] => {
      const n = rec(entry)
      const node = str(n?.node)
      if (n === null || node === null || node.length === 0) return []
      return [{
        node, kind: n.kind === 'question' ? 'question' : 'approval', command: str(n.command), question: str(n.question),
        options: list(n.options).map(str).filter((o): o is string => o !== null),
      }]
    })
    return [{ id, workflow: str(run.workflow) ?? '', state: str(run.state) ?? '', waiting: str(run.waiting), nodes }]
  })
  const nm = rec(r.next_milestone)
  const next = rec(r.next)
  return {
    profile: str(r.profile),
    nextMilestone: nm === null || str(nm.name) === null ? null : {
      plan: str(nm.plan), name: str(nm.name)!, due: str(nm.due), complete: int(nm.complete) ?? 0, members: int(nm.members) ?? 0,
    },
    tasks, runs,
    uncommitted: r.uncommitted === null || !Array.isArray(r.uncommitted) ? null : r.uncommitted.flatMap(value => {
      const u = rec(value)
      const path = str(u?.path)
      return u === null || path === null ? [] : [{ status: str(u.status) ?? '?', path }]
    }),
    next: {
      agent: list(next?.agent).map(str).filter((s): s is string => s !== null),
      human: list(next?.human).map(str).filter((s): s is string => s !== null),
    },
  }
}

/** `check --format json` (whole workspace or one `--gate`). */
export function readCheck(json: unknown): KitCheck | null {
  const r = rec(json)
  if (r === null) return null
  const gates = list(r.gates).flatMap((value): KitGateResult[] => {
    const g = rec(value)
    const key = gateKeyOf(str(g?.gate) ?? '')
    if (g === null || key === undefined) return []
    const status = STATUSES.find(s => s === g.status) ?? 'ERROR'
    // A verifier that raised comes back as ERROR with a `message` and no findings (commands/check.py).
    const error = status === 'ERROR' ? (str(g.message) ?? 'the verifier did not finish') : null
    return [{ gate: key, state: mode(g.state) ?? 'hard', status, findings: list(g.findings).map(finding).filter((f): f is KitFinding => f !== null), error }]
  })
  return { profile: str(r.profile), result: r.result === 'passed' || r.result === 'failed' ? r.result : null, gates }
}

/** Split one check result into the per-gate entries the host keeps, stamped with its time and HEAD. */
export function gateChecks(check: KitCheck, at: Iso, head: string | null = null): Partial<Record<GateKey, GateCheck>> {
  const out: Partial<Record<GateKey, GateCheck>> = {}
  for (const gate of check.gates) {
    if (GATE_KEYS.includes(gate.gate)) out[gate.gate] = { status: gate.status, state: gate.state, findings: gate.findings, at, head, error: gate.error }
  }
  return out
}
