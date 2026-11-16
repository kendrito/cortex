/**
 * The Cortex services the campaign host uses, typed structurally (no import from core, as the rest
 * of the host does): the goal service (Q5), the subagent runtime (`startActivation`,
 * `drainChildren`), the sandbox provider and its policy service (Q8), plus the small helpers the
 * campaign modules share (`clip` and `textOf` are the host's shared ones, internal.ts). The entry (`index.ts`) adapts `ctx` to these ports; the suites pass fakes.
 */

import type { AgentLike, SessionLike } from '../internal.js'

// ---- goals (packages/goal/goal) -----------------------------------------------------------------

export type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'
export interface GoalBlock { readonly code: string; readonly message: string }
export interface GoalRefLike { readonly id: string; readonly revision: number }
export interface GoalViewLike extends GoalRefLike {
  readonly objective: string
  readonly phase: GoalPhase
  readonly blockedReason?: GoalBlock
  readonly maxGoalRounds: number
  readonly roundsStarted: number
  readonly activation: 'armed' | 'disarmed'
}
/** The goal service as the host calls it: every mutation is compare-and-set on `{ id, revision }`. */
export interface GoalsPort {
  get(agent: AgentLike): GoalViewLike | undefined
  create(agent: AgentLike, request: { objective: string; maxGoalRounds?: number }): GoalViewLike
  edit(agent: AgentLike, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike
  pause(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  resume(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  block(agent: AgentLike, ref: GoalRefLike, reason: GoalBlock): GoalViewLike
}

// ---- subagents (packages/subagent/subagent) -----------------------------------------------------

export interface TextBlock { type: 'text'; text: string }
export interface ActivationResultLike {
  readonly output: readonly unknown[]
  readonly structured?: unknown
  readonly diagnostic?: string
  readonly stopReason: string
}
export interface ActivationLike {
  readonly childId: string
  readonly result: Promise<ActivationResultLike>
  dispose(): Promise<void>
}
/** `SubagentActivationSpec` with the request fields B.4 uses. */
export interface ActivationSpecLike {
  provider: string
  label: string
  delivery: 'caller'
  signal: AbortSignal
  request: {
    parent: AgentLike
    prompt: TextBlock[]
    persona?: string
    toolFilter?: { allow?: string[]; deny?: string[] }
    outputSchema?: Record<string, unknown>
    maxDepth?: number
    agentOptions?: Record<string, unknown>
  }
}
export interface SubagentsPort {
  startActivation(spec: ActivationSpecLike): Promise<ActivationLike>
  drainChildren(parent: AgentLike, childIds: readonly string[]): Promise<void>
}

// ---- sandbox (packages/sandbox) -----------------------------------------------------------------

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export interface PolicyLike {
  mode: SandboxMode
  workspaceRoot: string
  additionalWritableRoots?: readonly string[]
  sessionId?: string
  /** Absolute paths that stay read-only for this call (`SandboxExecutionPolicy.readOnlyPaths`, B06). */
  readOnlyPaths?: readonly string[]
}
export interface RunnerFailureRuleLike {
  allowedExitCodes?: readonly number[]
  fatalSignatures: readonly string[]
  informationalLines?: readonly string[]
}
export interface ConfinedLike {
  argv: string[]
  enforcement?: 'full' | 'partial'
  denialSignatures?: readonly string[]
  runnerFailureRules?: readonly RunnerFailureRuleLike[]
}
export interface SandboxPort { confine(argv: readonly string[], policy: PolicyLike, signal?: AbortSignal): Promise<ConfinedLike> }
export interface SandboxPolicyPort { resolve(request: { session: SessionLike }): PolicyLike }

// ---- shared helpers -------------------------------------------------------------------------------

/** `error.code` of a thrown service error, when it has one. */
export function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

/** Plural with the count first ("1 unit", "3 units"). */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/**
 * A message without its closing periods and blanks, for a sentence that adds its own period after
 * it (R2-9: `${message}.` printed ".." when the embedded message already ended in one).
 */
export const noEndPeriod = (text: string): string => text.replace(/[.\s]+$/u, '')

/**
 * The verb of what the engine does to the units, for the texts the orchestrator model reads: an
 * in-place refactor translates nothing, so its texts say "refactor" as its Now cards do (R3-3).
 */
export interface UnitWords { verb: string; verbs: string; past: string; port: string }
export function unitWords(refactor: boolean): UnitWords {
  return refactor
    ? { verb: 'refactor', verbs: 'refactors', past: 'refactored', port: 'refactor' }
    : { verb: 'translate', verbs: 'translates', past: 'translated', port: 'port' }
}
