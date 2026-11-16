/**
 * Wall-clock and attempt bounds on the model part of one agent step, and the
 * per-attempt facts the loop records for every attempt that commits no message.
 * @module cortex-agent-loop/step-budget
 */

import { LlmError } from '@cortex/llm'
import type { LlmFailure, StreamChunk, TokenUsage } from '@cortex/llm'
import type { SessionEventMap } from '@cortex/session'
import type { AssistantStreamAttempt } from './assistant-stream.ts'

/** Turn failure code when one step's model part outlived `modelStepTimeoutMs`. */
export const MODEL_STEP_TIMEOUT_CODE = 'MODEL_STEP_TIMEOUT'

/** Marker a raced stream read resolves to once the step's wall-clock limit has passed. */
export const STEP_BUDGET_EXPIRED: unique symbol = Symbol('step budget expired')

type AttemptFacts = Omit<SessionEventMap['assistant/attempt'], 'turn' | 'step' | 'stream'>

/** Handler that absorbs the rejection of a stream read the loop stopped waiting for. */
const ignoreRejection = (): undefined => undefined

const OPTIONAL_USAGE_KEYS = ['totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const

/** Add one adapter usage report to a running step total; an optional counter appears once any report has it. */
function addUsage(total: TokenUsage | undefined, usage: TokenUsage): TokenUsage {
  const sum: TokenUsage = {
    inputTokens: (total?.inputTokens ?? 0) + usage.inputTokens,
    outputTokens: (total?.outputTokens ?? 0) + usage.outputTokens,
  }
  for (const key of OPTIONAL_USAGE_KEYS) {
    const left = total?.[key]
    const right = usage[key]
    if (left !== undefined || right !== undefined) sum[key] = (left ?? 0) + (right ?? 0)
  }
  return sum
}

/** One step's model-part budget: a wall-clock limit that also runs while tokens arrive, and an attempt limit. */
export class StepBudget {
  private readonly expiry = new AbortController()
  private readonly timer: ReturnType<typeof setTimeout> | undefined
  private readonly startedAt = Date.now()
  private usage: TokenUsage | undefined
  private chars = 0
  /** Model request attempts started in this step. */
  attempts = 0

  /**
   * @param step - durable step the budget bounds, named in its failures.
   * @param timeoutMs - wall-clock limit in milliseconds; `0` turns it off.
   * @param maxAttempts - most request attempts; `0` turns the limit off.
   */
  constructor(
    private readonly step: number,
    readonly timeoutMs: number,
    readonly maxAttempts: number,
  ) {
    if (timeoutMs > 0) {
      this.timer = setTimeout(() => { this.expiry.abort() }, timeoutMs)
    }
  }

  /**
   * Whether the wall-clock limit has passed. A method, not a getter: the timer fires across awaits,
   * so a check must never be narrowed by an earlier one.
   */
  hasExpired(): boolean {
    return this.expiry.signal.aborted
  }

  /** Whether the attempt just settled was the last one this step may start. */
  get attemptsExhausted(): boolean {
    return this.maxAttempts > 0 && this.attempts >= this.maxAttempts
  }

  /**
   * Wait for one stream read, or for the wall-clock limit when that passes first.
   * An abandoned read keeps running in the adapter; its later rejection is absorbed.
   * @param pending - the stream read in flight.
   * @returns the read's result, or {@link STEP_BUDGET_EXPIRED}.
   */
  race(pending: Promise<IteratorResult<StreamChunk>>): Promise<IteratorResult<StreamChunk> | typeof STEP_BUDGET_EXPIRED> {
    if (this.timer === undefined) return pending
    // An abandoned read keeps running in the adapter; its later rejection must not surface as unhandled.
    void pending.catch(ignoreRejection)
    const { signal } = this.expiry
    /* v8 ignore next -- reads start synchronously after a settled read or the pre-attempt check, never after expiry */
    if (signal.aborted) return Promise.resolve(STEP_BUDGET_EXPIRED)
    const { promise: expired, resolve } = Promise.withResolvers<typeof STEP_BUDGET_EXPIRED>()
    const onExpired = (): void => { resolve(STEP_BUDGET_EXPIRED) }
    signal.addEventListener('abort', onExpired, { once: true })
    return Promise.race([pending, expired]).finally(() => { signal.removeEventListener('abort', onExpired) })
  }

  /**
   * Fold one settled attempt into the step totals and return its durable facts.
   * @param live - the attempt being settled.
   * @param reason - why it committed no message.
   * @returns the optional `assistant/attempt` facts for this attempt.
   */
  settle(live: AssistantStreamAttempt, reason: Pick<LlmFailure, 'code' | 'message'>): AttemptFacts {
    if (live.usage !== undefined) this.usage = addUsage(this.usage, live.usage)
    this.chars += live.streamedChars
    return {
      attempt: this.attempts,
      reason: { code: reason.code, message: reason.message },
      elapsedMs: Math.max(0, Date.now() - this.startedAt),
      ...this.usage === undefined ? {} : { stepUsage: { ...this.usage } },
      streamedChars: this.chars,
    }
  }

  /** The failure the turn records when the wall-clock limit ends the step. */
  timeoutFailure(): LlmFailure {
    return {
      code: MODEL_STEP_TIMEOUT_CODE,
      message: `model step ${String(this.step)} passed its ${String(this.timeoutMs)} ms wall-clock limit`
        + ` (modelStepTimeoutMs) after ${String(this.attempts)} attempt(s); the step was stopped`,
    }
  }

  /** The error that ends the step at the wall-clock limit. */
  timeoutError(): LlmError {
    return LlmError.fromFailure(this.timeoutFailure())
  }

  /**
   * The error that ends the step when its last allowed attempt failed; it keeps the failure's code and facts.
   * @param failure - the last attempt's failure.
   */
  attemptsError(failure: LlmFailure): LlmError {
    return LlmError.fromFailure({
      ...failure,
      message: `model step ${String(this.step)} stopped after ${String(this.attempts)} attempts`
        + ` (maxStepAttempts); last failure: ${failure.message}`,
    })
  }

  /** Stop the wall-clock timer; the step's model part is over. */
  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
  }
}
