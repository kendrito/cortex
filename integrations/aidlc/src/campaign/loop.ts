/**
 * The per-unit loop (B.2): capture, translate, compile and repair (6 rounds, one escalation, then
 * park), equivalence (a mismatch goes back to the translator with the failing input; 3 attempts,
 * then park), review (a fresh reviewer; 3 rejections, then park). `step` is the pure reducer: from
 * the unit's progress and the last outcome it returns the ledger transition and the next action.
 * `driveUnit` runs it against injected workers (role agents in the host, a simulated toolchain in
 * tests), appending every transition through `record`, until the unit is verified or parked.
 */

import type { UnitState } from '../contract/campaign.js'
import { SETUP_CODES } from './adapters/shared.js'
import type { CommandOutput, Diagnostic, PairAdapter } from './adapters/types.js'
import type { LedgerEvent } from './ledger.js'
import { canMove } from './ledger.js'
import type { NetworkDecision, NetworkPolicy } from './network.js'
import { PARK_FETCH_FAILED, afterOfflineFailure, firstBuild, missingPackage } from './network.js'

export interface Budget { repairRounds: number; escalations: number; equivalenceAttempts: number; reviewRejects: number }
export const DEFAULT_BUDGET: Budget = { repairRounds: 6, escalations: 1, equivalenceAttempts: 3, reviewRejects: 3 }

export interface Progress {
  state: UnitState
  attempt: number          // translation attempts
  round: number            // compile round within the attempt (1-based while compiling)
  escalated: number
  eqFailures: number
  rejects: number
}
export const startProgress = (state: UnitState = 'queued'): Progress => ({ state, attempt: 0, round: 0, escalated: 0, eqFailures: 0, rejects: 0 })

export type Outcome =
  | { kind: 'captured'; pairs: number }
  | { kind: 'translate-started' }
  | { kind: 'translated' }
  | { kind: 'build'; ok: boolean; diagnostics: Diagnostic[] }
  | { kind: 'equivalence'; ok: boolean; mismatch: { input: string; expected: string; got: string } | null }
  | { kind: 'review'; ok: boolean; findings: string[] }
  | { kind: 'integrated'; ok: boolean; message: string | null }
  | { kind: 'park'; reason: string }
  | { kind: 'stale' }

export type Action = 'capture' | 'translate' | 'repair' | 'escalate' | 'build' | 'equivalence' | 'review' | 'integrate' | 'done' | 'parked'

export interface Step { progress: Progress; transition: { from: UnitState; to: UnitState; note: string | null; round?: number } | null; next: Action }

const keep = (p: Progress, next: Action): Step => ({ progress: p, transition: null, next })
const move = (p: Progress, to: UnitState, note: string | null, next: Action, extra: Partial<Progress> = {}, round?: number): Step => {
  const progress = { ...p, ...extra, state: to }
  return { progress, transition: { from: p.state, to, note, ...(round !== undefined ? { round } : {}) }, next }
}

/** The first action for a unit in a state (after a restart, the state is its durable one). */
export function nextFor(state: UnitState): Action {
  switch (state) {
    case 'queued': case 'stale': return 'capture'
    case 'captured': case 'failed': case 'translating': return 'translate'
    case 'compiling': return 'build'
    case 'equivalence': return 'equivalence'
    case 'reviewing': return 'review'
    case 'verified': return 'integrate'
    case 'integrated': return 'done'
    case 'parked': return 'parked'
  }
}

/**
 * The `input` of an equivalence mismatch that comes from the static checks (the unsafe budget, the
 * justification comments, the mapping rules) and not from a golden case: its `got` is the finding,
 * and the failure and park notes read "Static checks failed: <finding>".
 */
export const STATIC_CHECKS_INPUT = 'the static checks'

/**
 * The `input` of an equivalence mismatch that comes from the carried test suite of a test-suite
 * pair (js to ts, an in-place refactor) and not from a golden case: its `got` says what the suite
 * showed, and the failure and park notes read "Carried tests failed: <got>".
 */
export const SUITE_INPUT = 'the carried test suite'

/**
 * Whether a ledger note is an equivalence failure of the reducer (a golden mismatch, a static
 * check failure or a failed carried suite): what a restart counts into the equivalence budget when
 * it replays the ledger.
 */
export function isEquivalenceFailure(note: string | null | undefined): boolean {
  const text = note ?? ''
  return text.startsWith('Not equivalent') || text.startsWith('Static checks failed') || text.startsWith('Carried tests failed')
}

/** The failure note of an equivalence mismatch, by where it came from (a golden case, the static checks, the carried suite). */
export function mismatchNote(m: { input: string; expected: string; got: string } | null): string {
  if (m === null) return 'Not equivalent'
  if (m.input === STATIC_CHECKS_INPUT) return `Static checks failed: ${m.got}`
  if (m.input === SUITE_INPUT) return `Carried tests failed: ${m.got}`
  return `Not equivalent: input ${m.input}, expected ${m.expected}, got ${m.got}`
}

/** The pure reducer. */
export function step(p: Progress, outcome: Outcome, budget: Budget = DEFAULT_BUDGET): Step {
  if (outcome.kind === 'park') return canMove(p.state, 'parked') ? move(p, 'parked', outcome.reason, 'parked') : keep(p, 'parked')
  if (outcome.kind === 'stale') return canMove(p.state, 'stale') ? move(p, 'stale', 'The source changed after this unit was planned', 'capture') : keep(p, nextFor(p.state))
  switch (p.state) {
    case 'stale':
      return move(p, 'queued', null, 'capture')
    case 'queued':
      if (outcome.kind === 'captured') return move(p, 'captured', `Behaviour captured: ${outcome.pairs} golden pairs`, 'translate')
      return keep(p, 'capture')
    case 'captured': case 'failed': case 'parked':
      if (outcome.kind === 'translate-started') return move(p, 'translating', p.state === 'failed' ? 'Retrying with the mismatch attached' : null, 'translate', { attempt: p.attempt + 1, round: 0 })
      return keep(p, 'translate')
    case 'translating':
      if (outcome.kind === 'translated') return move(p, 'compiling', null, 'build', { round: 1 }, 1)
      return keep(p, 'translate')
    case 'compiling': {
      if (outcome.kind !== 'build') return keep(p, 'build')
      if (outcome.ok) return move(p, 'equivalence', null, 'equivalence', { round: p.round })
      const top = outcome.diagnostics.find(d => d.level === 'error')?.message ?? 'the build failed'
      if (p.round < budget.repairRounds) return { progress: { ...p, round: p.round + 1 }, transition: { from: 'compiling', to: 'compiling', note: `Repair round ${p.round + 1} of ${budget.repairRounds}: ${top}`.slice(0, 400), round: p.round + 1 }, next: 'repair' }
      if (p.escalated < budget.escalations) return { progress: { ...p, round: 1, escalated: p.escalated + 1 }, transition: { from: 'compiling', to: 'compiling', note: 'Escalated: a fresh attempt after the repair rounds ran out', round: 1 }, next: 'escalate' }
      return move(p, 'parked', `Did not compile after ${budget.repairRounds} repair rounds${budget.escalations > 0 ? ' and an escalation' : ''}: ${top}`.slice(0, 400), 'parked')
    }
    case 'equivalence': {
      if (outcome.kind !== 'equivalence') return keep(p, 'equivalence')
      if (outcome.ok) return move(p, 'reviewing', null, 'review')
      const note = mismatchNote(outcome.mismatch)
      const failures = p.eqFailures + 1
      if (failures >= budget.equivalenceAttempts) return move(p, 'parked', `${note} (${failures} attempts)`.slice(0, 400), 'parked', { eqFailures: failures })
      return move(p, 'failed', note.slice(0, 400), 'translate', { eqFailures: failures })
    }
    case 'reviewing': {
      if (outcome.kind !== 'review') return keep(p, 'review')
      if (outcome.ok) return move(p, 'verified', null, 'integrate')
      const rejects = p.rejects + 1
      const note = `Review: ${outcome.findings[0] ?? 'changes requested'}`.slice(0, 400)
      if (rejects >= budget.reviewRejects) return move(p, 'parked', `${note} (${rejects} rejections)`.slice(0, 400), 'parked', { rejects })
      return move(p, 'translating', note, 'translate', { rejects, attempt: p.attempt + 1, round: 0 })
    }
    case 'verified':
      if (outcome.kind !== 'integrated') return keep(p, 'integrate')
      return outcome.ok ? move(p, 'integrated', null, 'done') : move(p, 'failed', (outcome.message ?? 'Integration failed').slice(0, 400), 'translate')
    case 'integrated':
      return keep(p, 'done')
  }
}

/** Workers a unit loop needs (role agents and host tools). */
export interface UnitWorkers {
  capture(unit: string): Promise<{ pairs: number }>
  translate(unit: string, context: { attempt: number; round: number; escalated: boolean; diagnostics: Diagnostic[]; mismatch: Outcome & { kind: 'equivalence' } | null; findings: string[] }): Promise<void>
  build(unit: string, mode: 'offline' | 'fetch'): Promise<CommandOutput>
  equivalence(unit: string): Promise<{ ok: boolean; mismatch: { input: string; expected: string; got: string } | null }>
  review(unit: string): Promise<{ ok: boolean; findings: string[] }>
  /** Called for every transition; the host appends it to the ledger. */
  record(event: LedgerEvent): Promise<void>
  /** A fetch ran (B.4 evidence). */
  fetched?(unit: string, output: CommandOutput): Promise<void>
  /**
   * The unit's target files relative to the target root (the `BuildContext.files` its build gets).
   * With them a whole-project build check judges the unit only on its own files (`judgeBuild`).
   */
  targetFiles?(unit: string): readonly string[] | undefined
  now(): string
  actor(role: 'test' | 'translate' | 'verify' | 'review'): string
}

/**
 * The verdict of one unit's build: the adapter's `buildVerdict` when it has one (a whole-project
 * check judged on the unit's own `files`), else exit code 0 with no error diagnostic. The host
 * uses the same function wherever it judges a unit's build.
 */
export function judgeBuild(adapter: PairAdapter, out: CommandOutput, files?: readonly string[]): { ok: boolean; diagnostics: Diagnostic[] } {
  if (adapter.buildVerdict !== undefined) return adapter.buildVerdict(out, files)
  const diagnostics = adapter.parseBuild(out)
  return { ok: out.code === 0 && out.timedOut !== true && !diagnostics.some(d => d.level === 'error'), diagnostics }
}

export const PARK_SETUP = 'Project setup'

/**
 * A failed build that points at the project setup and not at the translation: every error it
 * reported carries a setup code (`SETUP_CODES`, such as a unit file that is not in the compiled
 * program). Returns the park reason, or null when the build passed or the translator has an
 * ordinary error to repair. `driveUnit` gives the translator one repair round on such a build (the
 * file may simply not have been written where it belongs, a slip it can correct); when the next
 * build fails the same way the cause is the setup, which the translator cannot change (it may
 * write its unit's files only), so the unit parks with this reason instead of spending the other
 * repair rounds and an escalation. The reason starts with `PARK_SETUP`, so a reader of the ledger
 * can tell a setup fault from a translation that would not compile.
 */
export function setupProblem(verdict: { ok: boolean; diagnostics: readonly Diagnostic[] }): string | null {
  if (verdict.ok) return null
  const errors = verdict.diagnostics.filter(d => d.level === 'error')
  if (errors.length === 0 || !errors.every(d => d.code !== null && SETUP_CODES.has(d.code))) return null
  return `${PARK_SETUP}: ${errors[0]!.message}`.slice(0, 400)
}

/**
 * Run one unit from its current progress to verified or parked. Builds follow the network policy:
 * blocked before approval (the unit stays where it is), offline first, a fetch only when allowed
 * and needed, a park under `offline only`. Returns the final progress.
 */
export async function driveUnit(unit: string, start: Progress, adapter: PairAdapter, policy: NetworkPolicy, workers: UnitWorkers, budget: Budget = DEFAULT_BUDGET): Promise<{ progress: Progress; blocked: string | null }> {
  let p = start
  let diagnostics: Diagnostic[] = []
  let mismatch: (Outcome & { kind: 'equivalence' }) | null = null
  let findings: string[] = []
  let setupFailed = false          // the last build failed on the project setup alone (`setupProblem`)
  let action = nextFor(p.state)
  const apply = async (outcome: Outcome, role: 'test' | 'translate' | 'verify' | 'review'): Promise<void> => {
    const s = step(p, outcome, budget)
    if (s.transition !== null) {
      await workers.record({ ts: workers.now(), unit, from: s.transition.from, to: s.transition.to, actor: workers.actor(role), attempt: s.progress.attempt, note: s.transition.note, evidenceRef: null, ...(s.transition.round !== undefined ? { round: s.transition.round } : {}) })
    }
    p = s.progress
    action = s.next
  }
  for (let guard = 0; guard < 200; guard++) {
    switch (action) {
      case 'done': case 'parked': case 'integrate':
        return { progress: p, blocked: null }
      case 'capture': {
        if (p.state === 'stale') { await apply({ kind: 'captured', pairs: 0 }, 'test'); action = 'capture'; continue }
        const cap = await workers.capture(unit)
        await apply({ kind: 'captured', pairs: cap.pairs }, 'test')
        continue
      }
      case 'translate': case 'repair': case 'escalate': {
        if (p.state !== 'translating' && p.state !== 'compiling') await apply({ kind: 'translate-started' }, 'translate')
        await workers.translate(unit, { attempt: p.attempt, round: p.round, escalated: action === 'escalate' || p.escalated > 0, diagnostics, mismatch, findings })
        if (p.state === 'translating') await apply({ kind: 'translated' }, 'translate')
        action = 'build'
        continue
      }
      case 'build': {
        const first: NetworkDecision = firstBuild(policy)
        if ('blocked' in first) return { progress: p, blocked: first.blocked }
        if ('park' in first) { await apply({ kind: 'park', reason: first.park }, 'translate'); continue }
        let out = await workers.build(unit, first.run)
        let mode = first.run
        if (out.code !== 0 && first.run === 'offline') {
          const after = afterOfflineFailure(policy, `${out.stdout}\n${out.stderr}`)
          if (after !== null) {
            if ('park' in after) { await apply({ kind: 'park', reason: after.park }, 'translate'); continue }
            if ('blocked' in after) return { progress: p, blocked: after.blocked }
            out = await workers.build(unit, after.run)
            mode = after.run
            if (after.run === 'fetch') await workers.fetched?.(unit, out)
          }
        } else if (first.run === 'fetch') await workers.fetched?.(unit, out)
        // a package the registries could not supply is not the translator's to fix: no repair
        // rounds and no escalation are spent on it, the unit parks with the reason
        if (out.code !== 0 && mode === 'fetch' && policy.ecosystem !== null && missingPackage(policy.ecosystem, `${out.stdout}\n${out.stderr}`)) {
          await apply({ kind: 'park', reason: PARK_FETCH_FAILED }, 'translate')
          continue
        }
        const verdict = judgeBuild(adapter, out, workers.targetFiles?.(unit))
        // a build that fails on the project setup twice running is not the translator's to fix
        // either: one repair round (the file may not have been written at its path), then the park
        const setup = setupProblem(verdict)
        if (setup !== null && setupFailed) { await apply({ kind: 'park', reason: setup }, 'translate'); continue }
        setupFailed = setup !== null
        diagnostics = verdict.diagnostics
        const ok = verdict.ok
        await apply({ kind: 'build', ok, diagnostics }, 'translate')
        // a clean build ends the repair context: a later retry (after a mismatch or a review
        // rejection) must not see the old compile errors
        if (ok) diagnostics = []
        continue
      }
      case 'equivalence': {
        const r = await workers.equivalence(unit)
        const outcome: Outcome & { kind: 'equivalence' } = { kind: 'equivalence', ok: r.ok, mismatch: r.mismatch }
        mismatch = r.ok ? null : outcome
        await apply(outcome, 'verify')
        continue
      }
      case 'review': {
        const r = await workers.review(unit)
        findings = r.findings
        await apply({ kind: 'review', ok: r.ok, findings: r.findings }, 'review')
        continue
      }
    }
  }
  return { progress: p, blocked: 'the unit loop did not settle' }
}
