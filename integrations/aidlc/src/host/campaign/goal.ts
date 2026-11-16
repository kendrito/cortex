/**
 * The campaign and the goal driver (MASTER-PLAN B.4a). A campaign holds the run's single goal and
 * keeps it blocked while the engine owns the work, so no root round (and no root token) is spent:
 *
 * | Stage                              | Root goal                                   | Root rounds            |
 * |------------------------------------|---------------------------------------------|------------------------|
 * | detection, announcement            | created (or adopted), `active`              | one (acknowledge)      |
 * | inventory                          | `blocked` `aidlc-engine` "...indexing"      | none                   |
 * | design drafted, design approval    | `blocked` `aidlc-gate` (this host)          | none                   |
 * | design changes asked, plan         | `active`                                    | as needed              |
 * | per-unit loop                      | `blocked` `aidlc-engine` "N units in flight"| decision rounds only   |
 * | integration, close                 | `active`, then `complete` (A11)             | as needed              |
 * | toolchain missing                  | `blocked` `aidlc-toolchain`                 | none                   |
 *
 * Decision rounds: while the engine owns the loop it resumes the goal for exactly one round when
 * the orchestrator's judgement is needed, and blocks it again the moment that round's prompt is
 * admitted (the round's own turn finishes; the round driver then finds the goal blocked and queues
 * nothing). Triggers queue: one round per trigger, never two at once. `resume` is called only from
 * these engine transitions, the person's resume, and never from a model tool. Self-healing (A11,
 * A.3 step 6) leaves a goal blocked with an engine-owned code alone (`engineOwned`).
 *
 * Every mutation is compare-and-set on the newest view; a stale revision is retried once.
 */

import type { AgentLike } from '../internal.js'
import type { GoalBlock, GoalsPort, GoalViewLike } from './ports.js'
import { errorCode } from './ports.js'
import { RUN_OBJECTIVE } from '../loop/goal.js'

export const ENGINE_BLOCK = 'aidlc-engine'
export const TOOLCHAIN_BLOCK = 'aidlc-toolchain'
/** The human-gate code (shared with the loop, A11); the campaign lifts only its own design gate. */
export const GATE_BLOCK = 'aidlc-gate'
/**
 * The message of the campaign's own design gate (L5): the goal is blocked with it from the design
 * draft until the person approves the campaign design, so no root round runs before the approval.
 * Only a gate with exactly this message is the campaign's to lift (`releaseDesignGate`).
 */
export const DESIGN_GATE_MESSAGE = 'The campaign design waits for your approval'
/** Codes that mean "the engine or a missing toolchain holds this goal": self-healing has nothing to re-arm. */
export const ENGINE_OWNED_BLOCKS: ReadonlySet<string> = new Set([ENGINE_BLOCK, TOOLCHAIN_BLOCK])

/**
 * The run's objective (A.3 step 2): one short stable sentence, never edited per round. One
 * definition, the loop's (R2-15: the loop recognises its own goal by this text, `isRunGoal`), so the
 * campaign's goal and the loop's can never differ by a word.
 */
export { RUN_OBJECTIVE }

/** Rounds a new campaign goal starts with (A.3: at least 64), and the step a cap is raised by. */
export const MIN_ROUNDS = 64
export const RAISE_STEP = 16

export const ENGINE_MESSAGES = {
  indexing: 'The campaign engine is indexing',
  inFlight: (n: number): string => `${n.toLocaleString('en-US')} ${n === 1 ? 'unit' : 'units'} in flight`,
} as const

/**
 * Is the goal blocked with an engine-owned code (the engine or a missing toolchain holds it)? The
 * loop's self-healing must not re-arm such a goal (B.4a: nothing to re-arm while the engine holds it).
 */
export function engineOwned(view: GoalViewLike | undefined): boolean {
  return view !== undefined && view.phase === 'blocked' && view.blockedReason !== undefined && ENGINE_OWNED_BLOCKS.has(view.blockedReason.code)
}

/** True when the goal is held by the engine (not by a person, a human gate or a missing toolchain). */
export function engineHolds(view: GoalViewLike | undefined): boolean {
  return view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === ENGINE_BLOCK
}

/** Round cap for a plan (A.3): tasks x 12, at least 64, never above the `maxRounds` setting. */
export function roundCap(tasks: number, maxRounds: number): number {
  return Math.max(1, Math.min(Math.max(tasks * 12, MIN_ROUNDS), maxRounds))
}

export type GoalOutcome =
  | { ok: true; view: GoalViewLike }
  | { ok: false; code: 'no-goal' | 'limit' | 'paused' | 'gate' | 'error'; message: string }

export interface DecisionState { reason: string; before: number; admitted: boolean }

/** The goal moves of one campaign's root session. */
export class CampaignGoal {
  /** Decision triggers waiting for their round, oldest first. */
  private readonly queue: string[] = []
  /** The decision round in flight (resumed, waiting for its prompt or its turn to end). */
  private round: DecisionState | null = null
  /** Rounds started for decisions (counted, for the reminder and the tests). */
  decisions = 0

  constructor(private readonly goals: GoalsPort, private readonly maxRounds: () => number, private readonly warn: (message: string) => void = () => undefined) {}

  view(agent: AgentLike): GoalViewLike | undefined {
    try { return this.goals.get(agent) } catch { return undefined }
  }

  /** A compare-and-set mutation on the newest view, retried once on a stale revision. */
  private mutate(agent: AgentLike, act: (view: GoalViewLike) => GoalViewLike | null): GoalOutcome {
    for (let attempt = 0; attempt < 2; attempt++) {
      const view = this.view(agent)
      if (view === undefined) return { ok: false, code: 'no-goal', message: 'The session has no goal.' }
      try {
        const next = act(view)
        return { ok: true, view: next ?? view }
      } catch (error) {
        if (errorCode(error) === 'GOAL_STALE_REVISION' && attempt === 0) continue
        const message = error instanceof Error ? error.message : String(error)
        this.warn(`campaign goal: ${message}`)
        return { ok: false, code: 'error', message }
      }
    }
    return { ok: false, code: 'error', message: 'The goal kept changing.' }
  }

  /**
   * The run's goal: the session's current one when it is not complete (adopted; a second driver
   * is never started), otherwise a new one with the stable objective.
   */
  ensure(agent: AgentLike, tasks = 0, carry = false): GoalOutcome & { adopted?: boolean } {
    const current = this.view(agent)
    if (current !== undefined && current.phase !== 'complete') return { ok: true, view: current, adopted: true }
    // P3R4-2: a run the engine opens again after a refused done (`carry`) gets only the rounds its
    // completed goal had left, so closing and reopening never starts the round budget again.
    const cap = roundCap(tasks, this.maxRounds())
    const left = carry && current !== undefined ? Math.max(0, current.maxGoalRounds - current.roundsStarted) : cap
    if (left <= 0) return { ok: false, code: 'limit', message: `Round limit reached (${this.maxRounds().toLocaleString('en-US')} rounds)` }
    try {
      const view = this.goals.create(agent, { objective: RUN_OBJECTIVE, maxGoalRounds: Math.min(cap, left) })
      return { ok: true, view, adopted: false }
    } catch (error) {
      if (errorCode(error) === 'GOAL_ALREADY_EXISTS') {
        const again = this.view(agent)
        if (again !== undefined) return { ok: true, view: again, adopted: true }
      }
      const message = error instanceof Error ? error.message : String(error)
      this.warn(`campaign goal: ${message}`)
      return { ok: false, code: 'error', message }
    }
  }

  /** Hold the goal for the engine: an active goal is blocked with `aidlc-engine`; anything else is left. */
  holdForEngine(agent: AgentLike, message: string): GoalOutcome {
    return this.hold(agent, { code: ENGINE_BLOCK, message })
  }

  /**
   * The campaign design waits for the person (L5): the goal is blocked with the human-gate code and
   * the campaign's own message. An engine or toolchain hold is lifted first (the block needs an
   * active goal); a person's pause, another gate or a complete goal is left as it is.
   */
  holdForDesign(agent: AgentLike): GoalOutcome {
    this.queue.length = 0
    this.round = null
    const view = this.view(agent)
    if (engineOwned(view)) {
      const resumed = this.resumeHeld(agent)
      if (!resumed.ok) return resumed
    }
    return this.hold(agent, { code: GATE_BLOCK, message: DESIGN_GATE_MESSAGE })
  }

  /** Is the goal blocked with the campaign's own design gate? */
  designGated(agent: AgentLike): boolean {
    const view = this.view(agent)
    return view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK && view.blockedReason.message === DESIGN_GATE_MESSAGE
  }

  /**
   * The person approved the campaign design, or asked for changes: the campaign's own design gate
   * is lifted (the goal is active again for the plan or the revision). Any other block, the loop's
   * human gates included, is never lifted here.
   */
  releaseDesignGate(agent: AgentLike): GoalOutcome {
    const view = this.view(agent)
    if (view === undefined) return { ok: false, code: 'no-goal', message: 'The session has no goal.' }
    if (!this.designGated(agent)) return { ok: true, view }
    const raised = this.raiseIfNeeded(agent)
    if (!raised.ok) return raised
    return this.mutate(agent, current => (current.phase === 'blocked' ? this.goals.resume(agent, { id: current.id, revision: current.revision }) : null))
  }

  /** The target toolchain is missing (or a build needs to run outside confinement): `aidlc-toolchain`. */
  holdForToolchain(agent: AgentLike, message: string): GoalOutcome {
    this.queue.length = 0
    this.round = null
    return this.hold(agent, { code: TOOLCHAIN_BLOCK, message })
  }

  private hold(agent: AgentLike, reason: GoalBlock): GoalOutcome {
    return this.mutate(agent, view => {
      if (view.phase !== 'active') return null                 // paused by a person, gated, held or complete: left as it is
      return this.goals.block(agent, { id: view.id, revision: view.revision }, reason)
    })
  }

  /**
   * The model's turn again (design, plan, integration): a goal the engine or the toolchain holds is
   * resumed; a person's pause or a human gate is never lifted here.
   */
  release(agent: AgentLike): GoalOutcome {
    this.queue.length = 0
    this.round = null
    return this.resumeHeld(agent)
  }

  private resumeHeld(agent: AgentLike): GoalOutcome {
    const first = this.view(agent)
    if (first === undefined) return { ok: false, code: 'no-goal', message: 'The session has no goal.' }
    if (first.phase === 'paused') return { ok: false, code: 'paused', message: 'The run is paused.' }
    if (first.phase === 'blocked' && !ENGINE_OWNED_BLOCKS.has(first.blockedReason?.code ?? '')) return { ok: false, code: 'gate', message: first.blockedReason?.message ?? 'The goal is blocked.' }
    if (first.phase !== 'blocked') return { ok: true, view: first }
    const raised = this.raiseIfNeeded(agent)
    if (!raised.ok) return raised
    return this.mutate(agent, view => (view.phase === 'blocked' ? this.goals.resume(agent, { id: view.id, revision: view.revision }) : null))
  }

  /** `resume` refuses at the cap: raise it within the `maxRounds` setting first, never past it. */
  private raiseIfNeeded(agent: AgentLike): GoalOutcome {
    const view = this.view(agent)
    if (view === undefined) return { ok: false, code: 'no-goal', message: 'The session has no goal.' }
    if (view.roundsStarted < view.maxGoalRounds) return { ok: true, view }
    const limit = this.maxRounds()
    if (view.roundsStarted >= limit) return { ok: false, code: 'limit', message: `Round limit reached (${limit.toLocaleString('en-US')} rounds)` }
    return this.mutate(agent, current => this.goals.edit(agent, { id: current.id, revision: current.revision }, { maxGoalRounds: Math.min(limit, current.roundsStarted + RAISE_STEP) }))
  }

  /** Ask the orchestrator for one decision round (B.4a); triggers queue, one round each. */
  requestDecision(agent: AgentLike, reason: string): void {
    this.queue.push(reason)
    if (this.round === null) this.next(agent)
  }

  /**
   * A round is due but not admitted yet, and the goal is armed for it. The round driver awaits
   * `waitForChildren(root)` before every round, and that counts the engine's own role agents
   * (`delivery: 'caller'` activations of the root), so the engine claims no new unit until the
   * round's prompt is admitted; in-flight units finish, then the round starts (B.4a).
   */
  awaitingAdmission(agent: AgentLike): boolean {
    if (this.round === null || this.round.admitted) return false
    const view = this.view(agent)
    return view !== undefined && view.phase === 'active' && view.activation === 'armed'
  }

  /** Decision rounds waiting or in flight. */
  get pendingDecisions(): number { return this.queue.length + (this.round === null ? 0 : 1) }
  get currentDecision(): string | null { return this.round?.reason ?? this.queue[0] ?? null }

  private next(agent: AgentLike): void {
    const reason = this.queue.shift()
    if (reason === undefined) return
    const view = this.view(agent)
    if (view === undefined || !engineHolds(view)) {
      // Not held by the engine (paused, gated, model stage): the decision waits for the next hold.
      this.queue.unshift(reason)
      return
    }
    const resumed = this.resumeHeld(agent)
    if (!resumed.ok) { this.queue.unshift(reason); return }
    this.round = { reason, before: resumed.view.roundsStarted, admitted: false }
    this.decisions++
  }

  /**
   * The goal is active while the stage is engine-owned (the announcement round of B.4a, or a
   * restart that hit a decision round and is resumed by the loop): the next admitted round is the
   * only one; the goal is held again once it is admitted.
   */
  holdAfterNextRound(agent: AgentLike, reason: string): void {
    if (this.round !== null) return
    this.round = { reason, before: this.view(agent)?.roundsStarted ?? 0, admitted: false }
  }

  /**
   * A goal round's prompt was admitted on the root (`user/message` with a goal source). During a
   * decision round the goal is blocked again at once, so this round is the only one.
   */
  roundAdmitted(agent: AgentLike, message: string): void {
    const round = this.round
    if (round === null || round.admitted) return
    round.admitted = true
    this.holdForEngine(agent, message)
  }

  /** The root's turn ended: a finished decision round makes room for the next trigger. */
  turnEnded(agent: AgentLike): void {
    if (this.round === null || !this.round.admitted) return
    this.round = null
    this.next(agent)
  }

  /** The engine holds the goal again (after a pause, a gate or a restart): queued decisions may start. */
  kick(agent: AgentLike): void {
    if (this.round === null) this.next(agent)
  }

  /** A person paused the run (B.4a): the goal moves to `paused` through the user-pause path. */
  pause(agent: AgentLike): GoalOutcome {
    this.round = null
    return this.mutate(agent, view => {
      if (view.phase === 'paused' || view.phase === 'complete') return null
      if (view.phase === 'blocked') {
        // `pause` is allowed only from `active`: lift the engine's hold (or the campaign's own
        // design gate) first, then pause. A human gate of the loop is left as it is.
        if (!ENGINE_OWNED_BLOCKS.has(view.blockedReason?.code ?? '') && !this.designGated(agent)) return null
        const raised = this.raiseIfNeeded(agent)
        if (!raised.ok) return null
        const fresh = this.view(agent) ?? view
        const resumed = this.goals.resume(agent, { id: fresh.id, revision: fresh.revision })
        return this.goals.pause(agent, { id: resumed.id, revision: resumed.revision })
      }
      return this.goals.pause(agent, { id: view.id, revision: view.revision })
    })
  }

  /** A person resumed: the goal is resumed, then held again when the stage is engine-owned. */
  resumeByPerson(agent: AgentLike, engineStage: boolean, message: string): GoalOutcome {
    const view = this.view(agent)
    if (view === undefined) return { ok: false, code: 'no-goal', message: 'The session has no goal.' }
    if (view.phase === 'paused' || (view.phase === 'active' && view.activation === 'disarmed') || engineOwned(view)) {
      const raised = this.raiseIfNeeded(agent)
      if (!raised.ok) return raised
      const resumed = this.mutate(agent, current => this.goals.resume(agent, { id: current.id, revision: current.revision }))
      if (!resumed.ok) return resumed
    }
    return engineStage ? this.holdForEngine(agent, message) : { ok: true, view: this.view(agent) ?? view }
  }

  /** Forget queued decisions (stop, finish). */
  reset(): void {
    this.queue.length = 0
    this.round = null
  }
}
