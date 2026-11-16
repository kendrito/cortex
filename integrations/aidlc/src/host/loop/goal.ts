/**
 * The run's goal, driven exactly as Q5 allows (MASTER-PLAN A.3 steps 2, 4, 5, 8, 9; H Q5):
 *
 *   create      once per run, with the one stable objective (never edited per round: an edit
 *               bumps the revision); `maxGoalRounds` sized to the plan (tasks x 12, at least 64,
 *               never above the `maxRounds` setting)
 *   adopt       a goal that already exists and is not complete is the run's own when its objective
 *               is the run objective (the campaign host uses the same one); any other goal is the
 *               person's own, and no second driver starts (`foreign`)
 *   block       host-only, allowed only from `active`: `aidlc-gate` for a human gate, `aidlc-kit`
 *               while the run waits for the kit (not found, Python missing or too old)
 *   resume      from `blocked`, `paused` and `active` + `disarmed`; `resume` refuses at the cap, so
 *               the cap is raised with `edit` first, within the limit (never past it silently)
 *   complete    at the run's finish
 *
 * Every mutation is compare-and-set on the newest view; a stale revision (`GOAL_STALE_REVISION`)
 * is read again and retried once.
 */

import type { AgentLike } from '../internal.js'
import type { GoalBlock, GoalViewLike, LoopGoals } from './ports.js'
import { errorCode, errorText } from './ports.js'

/** The run's objective (A.3 step 2): one short stable sentence, identical to the campaign host's. */
export const RUN_OBJECTIVE = 'Carry the AIDLC run forward: read the AIDLC context, do the next ready task, stop when the run is finished or a person is needed.'
/** The loop's human-gate block code. */
export const GATE_BLOCK = 'aidlc-gate'
/** The loop's block while the run waits for the kit (not found, Python missing or too old; L4-av1). */
export const KIT_BLOCK = 'aidlc-kit'
/** The round driver's own block at the cap (packages/goal/goal-round-driver). */
export const DRIVER_LIMIT_BLOCK = 'round-limit'
/** Round caps (A.3): tasks x 12, at least 64. */
export const ROUNDS_PER_TASK = 12
export const MIN_ROUNDS = 64
/** Rounds a raise at the cap adds when the plan does not ask for more. */
export const RAISE_STEP = 16
/** What "Raise the limit and resume" adds (a person's click only). */
export const PERSON_RAISE = 256

export type GoalFailure = { ok: false; code: 'no-service' | 'no-goal' | 'foreign' | 'limit' | 'state' | 'error'; message: string; view?: GoalViewLike }
export type GoalOutcome = { ok: true; view: GoalViewLike } | GoalFailure

/** The round cap for a plan of `tasks` tasks under the limit. */
export function roundCap(tasks: number, limit: number): number {
  return Math.max(1, Math.min(Math.max(tasks * ROUNDS_PER_TASK, MIN_ROUNDS), limit))
}

/** Is this the run's own goal (created by the loop or the campaign host)? */
export const isRunGoal = (view: GoalViewLike | undefined): boolean => view !== undefined && view.objective === RUN_OBJECTIVE

/** May `resume` be called on this view (Q5)? */
export function resumable(view: GoalViewLike): boolean {
  return view.phase === 'blocked' || view.phase === 'paused' || (view.phase === 'active' && view.activation === 'disarmed')
}

export class LoopGoal {
  /**
   * `hold` names a block the run's goal must keep while it lasts (the kit wait, L4-av1): a goal
   * this class creates, adopts or resumes is blocked with it at once (the round driver checkpoints
   * before every round, so no round starts in between), and a goal already blocked with it is not
   * resumed.
   */
  constructor(
    private readonly goals: LoopGoals | null,
    private readonly warn: (message: string) => void = () => undefined,
    private readonly hold: (agent: AgentLike) => GoalBlock | null = () => null,
  ) {}

  /** A goal outcome with the hold applied: an active goal is blocked with it while it lasts. */
  private held(agent: AgentLike, outcome: GoalOutcome & { adopted?: boolean }): GoalOutcome & { adopted?: boolean } {
    if (!outcome.ok || outcome.view.phase !== 'active') return outcome
    const reason = this.hold(agent)
    if (reason === null) return outcome
    const blocked = this.block(agent, reason)
    return blocked.ok ? { ...outcome, view: blocked.view } : outcome
  }

  /** Is the goal blocked with the hold that lasts now? */
  private heldNow(agent: AgentLike, view: GoalViewLike): boolean {
    if (view.phase !== 'blocked') return false
    const reason = this.hold(agent)
    return reason !== null && view.blockedReason?.code === reason.code
  }

  get available(): boolean { return this.goals !== null }

  view(agent: AgentLike): GoalViewLike | undefined {
    if (this.goals === null) return undefined
    try { return this.goals.get(agent) } catch { return undefined }
  }

  private none(): GoalFailure {
    return this.goals === null
      ? { ok: false, code: 'no-service', message: 'The goal service is not available in this profile.' }
      : { ok: false, code: 'no-goal', message: 'The session has no goal.' }
  }

  /** A compare-and-set mutation on the newest view, retried once on a stale revision. `act` returns null to leave the goal as it is. */
  mutate(agent: AgentLike, act: (goals: LoopGoals, view: GoalViewLike) => GoalViewLike | null): GoalOutcome {
    const goals = this.goals
    if (goals === null) return this.none()
    for (let attempt = 0; attempt < 2; attempt++) {
      const view = this.view(agent)
      if (view === undefined) return this.none()
      try {
        return { ok: true, view: act(goals, view) ?? view }
      } catch (error) {
        if (errorCode(error) === 'GOAL_STALE_REVISION' && attempt === 0) continue
        const message = errorText(error)
        this.warn(`goal: ${message}`)
        return { ok: false, code: 'error', message, view }
      }
    }
    return { ok: false, code: 'error', message: 'The goal kept changing.' }
  }

  /**
   * The run's goal: the session's current run goal when it is not complete (adopted), a new one
   * with the stable objective otherwise. A current goal with another objective is the person's
   * own: no second driver (`foreign`).
   */
  ensure(agent: AgentLike, cap: number): GoalOutcome & { adopted?: boolean } {
    const goals = this.goals
    if (goals === null) return this.none()
    const current = this.view(agent)
    if (current !== undefined && current.phase !== 'complete') {
      return isRunGoal(current)
        ? this.held(agent, { ok: true, view: current, adopted: true })
        : { ok: false, code: 'foreign', message: 'This session already has a goal of its own, so AIDLC does not start a second one.', view: current }
    }
    try {
      return this.held(agent, { ok: true, view: goals.create(agent, { objective: RUN_OBJECTIVE, maxGoalRounds: Math.max(1, cap) }), adopted: false })
    } catch (error) {
      if (errorCode(error) === 'GOAL_ALREADY_EXISTS') {
        const again = this.view(agent)
        if (again !== undefined && again.phase !== 'complete') {
          return isRunGoal(again) ? this.held(agent, { ok: true, view: again, adopted: true }) : { ok: false, code: 'foreign', message: 'This session already has a goal of its own, so AIDLC does not start a second one.', view: again }
        }
      }
      const message = errorText(error)
      this.warn(`goal: ${message}`)
      return { ok: false, code: 'error', message }
    }
  }

  /** Raise the cap to the plan's size (never lower it, never above the limit). */
  sizeTo(agent: AgentLike, tasks: number, limit: number): GoalOutcome {
    const wanted = roundCap(tasks, limit)
    return this.mutate(agent, (goals, view) => (view.phase === 'complete' || view.maxGoalRounds >= wanted ? null : goals.edit(agent, view, { maxGoalRounds: wanted })))
  }

  /** Human gate (A.3 step 4): block an active goal with `aidlc-gate`; anything else is left. */
  blockForGate(agent: AgentLike, message: string): GoalOutcome {
    return this.block(agent, { code: GATE_BLOCK, message: message.slice(0, 400) || 'Waiting for a person' })
  }

  block(agent: AgentLike, reason: GoalBlock): GoalOutcome {
    return this.mutate(agent, (goals, view) => (view.phase === 'active' ? goals.block(agent, view, reason) : null))
  }

  /**
   * Resume (A.3 step 5): allowed from `blocked`, `paused` and `active` + `disarmed`. At the cap the
   * cap is raised first, to `rounds` more but never past `limit`; at the limit nothing is resumed
   * (`limit`). An active, armed goal is already running: nothing to do.
   */
  resume(agent: AgentLike, limit: number, rounds = RAISE_STEP): GoalOutcome {
    const first = this.view(agent)
    if (first === undefined) return this.none()
    if (first.phase === 'complete') return { ok: false, code: 'state', message: 'The goal is complete.', view: first }
    if (!resumable(first)) return this.held(agent, { ok: true, view: first })
    // Blocked with the hold that lasts now (the kit wait): nothing to resume yet.
    if (this.heldNow(agent, first)) return { ok: true, view: first }
    if (first.roundsStarted >= first.maxGoalRounds) {
      if (first.roundsStarted >= limit) return { ok: false, code: 'limit', message: `Round limit reached (${limit.toLocaleString('en-US')} rounds)`, view: first }
      const raised = this.mutate(agent, (goals, view) => (view.roundsStarted < view.maxGoalRounds ? null
        : goals.edit(agent, view, { maxGoalRounds: Math.min(limit, view.roundsStarted + Math.max(1, rounds)) })))
      if (!raised.ok) return raised
    }
    return this.held(agent, this.mutate(agent, (goals, view) => (resumable(view) ? goals.resume(agent, view) : null)))
  }

  /** A person's or the host's pause: only an active goal pauses (a gate or an engine hold stays as it is). */
  pause(agent: AgentLike): GoalOutcome {
    return this.mutate(agent, (goals, view) => (view.phase === 'active' ? goals.pause(agent, view) : null))
  }

  /** Finish (A.3 step 9). */
  complete(agent: AgentLike): GoalOutcome {
    return this.mutate(agent, (goals, view) => (view.phase === 'complete' ? null : goals.complete(agent, view)))
  }
}
