/** Shared agent-loop scheduler defaults.
 * @module cortex-agent-loop/constants
 */

/** Default maximum in-flight parallel-safe calls per agent step. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10

/**
 * Default wall-clock limit in milliseconds on the model part of one step
 * (every request attempt, its stream and the recovery waits between attempts).
 */
export const DEFAULT_MODEL_STEP_TIMEOUT_MS = 600_000

/** Default most model request attempts in one step (the first request and its retries). */
export const DEFAULT_MAX_STEP_ATTEMPTS = 8

/** Largest delay one timer can hold; a longer step limit is rejected by the Config schema. */
export const MAX_STEP_TIMER_DELAY_MS = 2_147_483_647
