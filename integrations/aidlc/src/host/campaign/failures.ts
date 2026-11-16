/**
 * Why a unit's step failed, and what the engine does about it (P3-6). Only a failure of the work
 * itself counts toward parking a unit; waiting for a free agent slot, a provider outage or a
 * transport hiccup never does:
 *
 * | Kind        | Examples                                                        | Engine                                   |
 * |-------------|-----------------------------------------------------------------|------------------------------------------|
 * | `capacity`  | `ACTIVATION_LIMIT_REACHED`, `subagent/delivery-unavailable`      | wait for a slot, retry, never counted    |
 * | `provider`  | the model call failed (stop reason `error` with no answer, 429, 5xx, timeouts) | backoff 30 s, 2 min, 10 min, not counted; three across units within 5 minutes pause the campaign |
 * | `transient` | the sandbox runner failed, a child was interrupted by someone else | backoff, not counted                     |
 * | `content`   | no structured result, a schema mismatch, no golden cases         | counted (parks at the limit), 30 s before the next claim |
 * | `stop`      | the target project does not build for a reason outside every unit (a missing manifest, a configuration error), role agents cannot be started without a shell, the approved checks changed | the campaign stops with a problem card and Check again; no attempt, no repair round |
 */

import type { ActivationResultLike } from './ports.js'
import { errorCode } from './ports.js'

export type FailureKind = 'capacity' | 'provider' | 'transient' | 'content' | 'stop'

/** A failure of the work itself (counted toward parking the unit). */
export class ContentFailure extends Error {}
/** The model provider or its transport failed (not counted; backoff; the campaign circuit). */
export class ProviderFailure extends Error {}
/** Something outside the work failed once (not counted; backoff). */
export class TransientFailure extends Error {}
/** No agent slot was free (not counted; the unit waits for one). */
export class CapacityFailure extends Error {}
/**
 * Nothing a translator can fix (R3-8, R3-9): the campaign stops with a problem card that quotes the
 * message and offers Check again; the unit returns to its durable state and no attempt is counted.
 */
export class CampaignStop extends Error {
  constructor(readonly code: 'setup' | 'agents', message: string) { super(message) }
}

/**
 * The lead of the stop message when a step failed for a reason that is no unit's work and no project
 * setup (H3-5: a file the computer keeps busy, a fault of Cortex itself); the card has its own title.
 */
export const HOST_FAULT_LEAD = 'Cortex could not finish a step for'

/** The lead of the stop when the sandbox refused the child processes of the test runner (N1); the Now card titles it by this lead. */
export const SUITE_SANDBOX_LEAD = 'The carried tests could not run in the sandbox'
/**
 * N1: what the carried tests need when the sandbox refused the child processes of the test runner
 * (on Windows a confined process cannot start a child with piped output, and a runner that starts
 * one process per test file does exactly that). The card of the campaign stop and the `problem` of
 * `campaign_run` "test". Not a unit's fault: nothing is translated, checked or parked for it.
 */
export const SUITE_SANDBOX_TEXT = `${SUITE_SANDBOX_LEAD}: the test runner starts child processes, which the sandbox refuses (spawn EPERM). No test ran, so no unit is translated, checked or parked for it. Make the test command run in one process (Node test runner: node --experimental-test-isolation=none --test; Jest: --runInBand; Vitest: --pool=threads) or give this session full access, then check again.`

/** Subagent admission codes that mean "no slot right now". */
export const CAPACITY_CODES: ReadonlySet<string> = new Set(['ACTIVATION_LIMIT_REACHED', 'subagent/delivery-unavailable', 'DRAINING', 'ACTIVATION_CLOSING'])

/** Diagnostic text of a failed model call (status codes, rate limits, network errors). */
export const PROVIDER_TEXT = /\b(?:429|50[0-9]|52[0-9]|rate[ -]?limit|overloaded|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|network|provider|upstream|gateway|unavailable|quota)\b/iu

/** Backoff after a provider or transient failure of one unit: the first, second and later ones. */
export const PROVIDER_BACKOFF_MS = [30_000, 120_000, 600_000] as const
/** The least time before a unit whose work failed is claimed again. */
export const CONTENT_RETRY_MS = 30_000
/** How long a unit waits after no agent slot was free. */
export const CAPACITY_RETRY_MS = 5_000
/** Provider failures across units within the window that pause the campaign. */
export const CIRCUIT = { failures: 3, windowMs: 5 * 60_000 } as const
/** The subagent pool shared by the root and every child (`maxActiveSubagents`, default 8). */
export const SUBAGENT_POOL = 8

/** The kind of a thrown error. */
export function failureKind(error: unknown): FailureKind {
  if (error instanceof CampaignStop) return 'stop'
  if (error instanceof CapacityFailure) return 'capacity'
  if (error instanceof ProviderFailure) return 'provider'
  if (error instanceof TransientFailure) return 'transient'
  if (error instanceof ContentFailure) return 'content'
  const code = errorCode(error)
  if (code !== null && CAPACITY_CODES.has(code)) return 'capacity'
  return 'content'
}

/**
 * The kind of a finished activation that did not complete: an error with no answer at all, or
 * with a provider-looking diagnostic, is the provider's; `aborted` (not by this engine) is
 * transient; `max-tokens`, `refusal` and an error after an answer (the schema was not met) are
 * the work's.
 */
export function resultFailure(result: ActivationResultLike, answerText: string): FailureKind {
  if (result.stopReason === 'aborted') return 'transient'
  if (result.stopReason === 'error') {
    if (PROVIDER_TEXT.test(result.diagnostic ?? '')) return 'provider'
    return answerText.trim() === '' ? 'provider' : 'content'
  }
  return 'content'
}

/** The backoff of a unit's n-th provider or transient failure in a row (n from 1). */
export const backoffFor = (n: number): number => PROVIDER_BACKOFF_MS[Math.min(PROVIDER_BACKOFF_MS.length, Math.max(1, n)) - 1]!
