/**
 * The AIDLC snapshot the pane reads (MASTER-PLAN A.4). Derived data only: every kit-derived block
 * carries `as_of`, a block the host could not compute is `null` with a reason in
 * `health.unavailable`, and strings from workspace files are plain text, never HTML.
 * Frozen after wave 0; changes go through the orchestrator.
 */

import type { Campaign } from './campaign.js'

export type GateKey = 'intake' | 'design' | 'planning' | 'implementation' | 'validation' | 'integration' | 'deployment' | 'audit'
export type GateId = 'G-REQ' | 'G-DES' | 'G-PLN' | 'G-IMP' | 'G-VAL' | 'G-MRG' | 'G-DEP' | 'G-AUD'
export type GateMode = 'hard' | 'soft' | 'off'
export type GateStatus = 'pass' | 'warn' | 'fail' | 'pending' | 'running' | 'waiting' | 'skip' | 'unknown'
export type TaskStatus = 'pending' | 'in_progress' | 'review' | 'complete' | 'abandoned'
export type RunState = 'running' | 'waiting_human' | 'held' | 'paused' | 'finished' | 'cancelled' | 'failed'
export type Iso = string            // UTC ISO 8601
export type Reason = { code: string; message: string }   // why a block is null

/** The one table that maps kit gate keys to gate ids, in lifecycle order (A.3). */
export const GATE_TABLE: readonly { key: GateKey; id: GateId; abbr: string; label: string }[] = [
  { key: 'intake', id: 'G-REQ', abbr: 'REQ', label: 'Intake' },
  { key: 'design', id: 'G-DES', abbr: 'DES', label: 'Design' },
  { key: 'planning', id: 'G-PLN', abbr: 'PLN', label: 'Planning' },
  { key: 'implementation', id: 'G-IMP', abbr: 'IMP', label: 'Implementation' },
  { key: 'validation', id: 'G-VAL', abbr: 'VAL', label: 'Validation' },
  { key: 'integration', id: 'G-MRG', abbr: 'MRG', label: 'Integration' },
  { key: 'deployment', id: 'G-DEP', abbr: 'DEP', label: 'Deploy readiness' },
  { key: 'audit', id: 'G-AUD', abbr: 'AUD', label: 'Audit' },
]
export const GATE_KEYS: readonly GateKey[] = GATE_TABLE.map(gate => gate.key)
export const GATE_IDS: readonly GateId[] = GATE_TABLE.map(gate => gate.id)
export const GATE_STATUSES: readonly GateStatus[] = ['pass', 'warn', 'fail', 'pending', 'running', 'waiting', 'skip', 'unknown']
export const TASK_STATUSES: readonly TaskStatus[] = ['pending', 'in_progress', 'review', 'complete', 'abandoned']
export const RUN_STATES: readonly RunState[] = ['running', 'waiting_human', 'held', 'paused', 'finished', 'cancelled', 'failed']

/** Gate id for a kit key, or a kit key for a gate id (the `aidlc_check` tool accepts either). */
export function gateKeyOf(idOrKey: string): GateKey | undefined {
  return GATE_TABLE.find(gate => gate.key === idOrKey || gate.id === idOrKey)?.key
}
export function gateIdOf(key: GateKey): GateId {
  return (GATE_TABLE.find(gate => gate.key === key) ?? GATE_TABLE[0]!).id
}
const GATE_LABELS: ReadonlyMap<string, string> = new Map(GATE_TABLE.map(gate => [gate.key, gate.label]))
/** The one display label of a gate ("Deploy readiness"); a key the table does not know is returned as it is. */
export function gateLabel(key: string): string {
  return GATE_LABELS.get(key) ?? key
}

/** Size caps of the contract (A.4 "sizes are capped"). Validators enforce them. */
export const CAPS = {
  title: 200,          // task, plan, requirement, milestone and Now card titles
  finding: 400,        // finding messages, blocking messages, reasons, notes
  detail: 800,         // Now card detail sentence
  tasks: 400,          // tasks in one snapshot; the rest is counted in tasks_omitted
  live: 400,           // team.live tags; the fold drops the oldest beyond it
  registry: 200,       // team.registry roles; the fold stops adding at it
  history: 300,        // team.history segments
  edges: 300,          // team.edges
  activity: 120,       // agent activity sentence
  recent: 12,          // agent activity list
  path: 1024,          // workspace-relative paths
  id: 200,             // ids of agents, runs, approvals, units, modules
  name: 80,            // role ids, display names, labels, short words
} as const

export interface Finding { level: 'error' | 'warning' | 'info'; message: string; location: string | null }
export interface GateDef { key: GateKey; id: GateId; label: string; state: GateMode }
export interface TaskGate {
  key: GateKey; id: GateId; state: GateMode; status: GateStatus
  top: Finding | null; findingCount: number            // full list via /api/aidlc/task
  source: 'check' | 'resume' | 'review' | 'derived'; as_of: Iso | null
  attempt: number; previous: { status: GateStatus; message: string; at: Iso; attempt: number }[]
}
export interface Review { gate: GateKey; state: 'missing' | 'unsealed' | 'approve' | 'blocked' | 'stale'; verdict: string | null; sealed_at: Iso | null; mode: 'human' | 'headless' | null }
export interface Task {
  id: number; file: string; title: string
  type: string | null; scope: string | null; priority: string | null; milestone: string | null
  status: TaskStatus; since: string | null; commit: string | null
  requirements: string[]; design_refs: string[]; depends_on: number[]; deps_complete: boolean
  subtasks: { id: string; title: string; done: number; total: number }[]
  acceptance: { done: number; total: number }
  gates: TaskGate[]                                     // always 8, lifecycle order
  blocking: { gate: GateKey; message: string; human_step: boolean } | null
  reviews: Review[]
  handoff: { agent: string; role: string; commits: number; tests_run: number } | null
  tracker: { row: boolean; ticked: boolean }
  module: string | null                                  // campaign: module id this task stands for
}
export interface Requirement { id: string; title: string; file: string; tasks: number[]; covered: 'passed' | 'failed' | 'static' | 'not_run' | 'unknown' }
export interface Milestone { name: string; due: string | null; tasks: number[]; complete: number; members: number; overdue: boolean }
export interface Approval { id: string; nonce: string; kind: 'design' | 'checkpoint' | 'question' | 'setup'; task: number | null; gate: GateKey | null; run: string | null; node: string | null; question: string | null; options: string[]; command: string | null }
export type NowActionId = 'approve' | 'request-changes' | 'answer' | 'show-task' | 'resume' | 'continue' | 'raise-limit' | 'show-error' | 'retry-kit' | 'show-kit' | 'setup' | 'open-summary'
export const NOW_ACTION_IDS: readonly NowActionId[] = ['approve', 'request-changes', 'answer', 'show-task', 'resume', 'continue', 'raise-limit', 'show-error', 'retry-kit', 'show-kit', 'setup', 'open-summary']
export type NowKind = 'working' | 'approval' | 'question' | 'held' | 'paused' | 'problem' | 'done'
export const NOW_KINDS: readonly NowKind[] = ['working', 'approval', 'question', 'held', 'paused', 'problem', 'done']
export interface NowCard {
  key: string; kind: NowKind
  title: string; detail: string; ask: string | null; at: Iso
  refs: { label: string; path: string }[]
  actions: { id: NowActionId; label: string; primary: boolean; approval?: string }[]
  stats: { label: string; value: string }[]              // done kind only
}
export type AgentGlyph = 'plan' | 'code' | 'data' | 'test' | 'review' | 'security' | 'translate' | 'integrate'
export const AGENT_GLYPHS: readonly AgentGlyph[] = ['plan', 'code', 'data', 'test', 'review', 'security', 'translate', 'integrate']
export interface AgentTag {                              // team.live[]: tags only; status comes from the tree
  agentId: string; role: string; display: string         // spec id, display name
  glyph: AgentGlyph
  station: string | null                                 // "task:42" | "module:<id>" | null (staff)
  gate: GateKey | null; attempt: number; retryOf: string | null; handoffFrom: string | null
  unit: string | null
}
export interface AgentSegment { agentId: string; role: string; display: string; station: string | null; from: Iso; to: Iso | null; outcome: 'running' | 'done' | 'failed' | 'moved'; parent: string | null; retryOf: string | null }
export interface TeamEdge { from: string; to: string; kind: 'spawned' | 'handoff' | 'review'; at: Iso }
export interface Detect { kind: 'translation' | 'refactor' | 'general'; pair: { from: string; to: string } | null; lines: number; files: number; score: number; signals: string[]; reversible: boolean; at: Iso; stopped: boolean }

export interface Team { live: AgentTag[]; history: AgentSegment[]; edges: TeamEdge[]; registry: { id: string; name: string; role: string }[] }
export interface RunInfo { id: string; kind: 'general' | 'translation'; state: RunState; phase: GateKey | 'approval' | null; started_at: Iso; ended_at: Iso | null; retries: number }
export type UnavailableBlock = 'config' | 'plan' | 'requirements' | 'tasks' | 'campaign'
export const UNAVAILABLE_BLOCKS: readonly UnavailableBlock[] = ['config', 'plan', 'requirements', 'tasks', 'campaign']

export interface AidlcSnapshot {
  v: 1; rev: number; at: Iso
  session: { id: string; active: boolean; mode: 'auto' | 'manual'; campaign: 'translation' | 'refactor' | null }
  workspace: { root: string; name: string; installed: boolean }
  kit: { ok: boolean; version: string | null; source: 'setting' | 'env' | 'bundled' | 'none'; python: string | null; warning: Reason | null; as_of: Iso | null }  // `warning.code`: see KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES
  config: { profile: string; mode: string; design_approval: 'off' | 'status' | 'record'; gates: GateDef[] } | null
  run: RunInfo | null
  now: NowCard | null
  plan: { file: string; title: string; status: string; progress: { complete: number; members: number }; milestones: Milestone[]; next_milestone: { name: string; due: string | null } | null } | null
  requirements: Requirement[] | null
  tasks: Task[] | null                                   // plan order; ids are stable keys
  tasks_omitted: number                                  // tasks beyond the 400 cap, counted, not sent
  done_count: number
  approvals: Approval[]
  team: Team
  detect: Detect | null
  campaign: Campaign | null                              // contract/campaign.ts, FINAL-DESIGN 12.2
  health: {
    check: { result: 'passed' | 'failed' | 'stale' | 'running' | 'never'; as_of: Iso | null; head: string | null; failing_hard: GateKey[]; gates: Partial<Record<GateKey, 'PASS' | 'WARN' | 'FAIL' | 'SKIP'>> }
    uncommitted: number; tracker_drift: number[]
    guards: { failOpen: number; denied: number; lastDenial: string | null }
    stopHeld: string | null; errors: Reason[]
    unavailable: Partial<Record<UnavailableBlock, Reason>>
    activity: { events: number; agents: number; tokens: number }
  }
}

/**
 * Kit reason codes (`kit.warning.code`) that mean no usable kit: the locate reasons of
 * src/kit/locate.ts. Host and pane both write "The AIDLC kit was not found" for them.
 * `kit-inside-workspace` is here only: a kit folder inside the workspace is never used, so it
 * reads "not found", not "cannot run".
 */
export const KIT_NOT_FOUND_CODES: ReadonlySet<string> = new Set(['kit-missing', 'kit-not-found', 'kit-path-relative', 'kit-inside-workspace'])

/**
 * Kit reason codes that are the runner's own refusals of a workspace (src/kit/runner.ts): no kit
 * process starts there until the person changes something, so a retry by itself never fixes them
 * ("The AIDLC kit cannot run in this workspace"). The one set for the host (Now card, tool
 * answers, the run's wait) and the pane. Disjoint from `KIT_NOT_FOUND_CODES`.
 */
export const KIT_REFUSED_CODES: ReadonlySet<string> = new Set(['kit-git-unsafe', 'kit-path-unsafe', 'python-inside-workspace', 'kit-review-key', 'kit-args'])
