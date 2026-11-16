/**
 * Screen-reader announcement merging (FINAL-DESIGN 13), ported from the mockup's announce():
 * one polite region; events within 1.2 s merge into one sentence; at most one announcement every
 * 5 s; the same text is never spoken twice in a row; routine progress is never announced. A new
 * Now card title replaces an older queued Now card title (the 400 ms key debounce of 13).
 *
 * Pure state machine: push messages, then flush when `dueAt` has passed. No timers here; the
 * caller schedules one wake-up at `dueAt`.
 */

export interface Announcer {
  readonly queue: readonly string[]
  readonly nowTitle: string | null    // the queued Now card title, kept last-wins
  readonly dueAt: number | null       // when the queue is spoken
  readonly lastAt: number             // when the last announcement was spoken
  readonly lastText: string
}

export const MERGE_MS = 1200
export const MIN_GAP_MS = 5000

export const EMPTY_ANNOUNCER: Announcer = { queue: [], nowTitle: null, dueAt: null, lastAt: -1e12, lastText: '' }

/** Queue messages (and optionally a Now card title) at time `now`. */
export function announce(state: Announcer, messages: readonly string[], now: number, nowTitle: string | null = null): Announcer {
  if (!messages.length && nowTitle == null) return state
  const queue = state.queue.slice()
  for (const m of messages) if (m && !queue.includes(m)) queue.push(m)
  const title = nowTitle ?? state.nowTitle
  if (!queue.length && title == null) return state
  const dueAt = state.dueAt ?? Math.max(now + MERGE_MS, state.lastAt + MIN_GAP_MS)
  return { ...state, queue, nowTitle: title, dueAt }
}

/** Speak what is due at `now`: returns the text to place in the live region (or null) and the next state. */
export function flush(state: Announcer, now: number): { state: Announcer; text: string | null } {
  if (state.dueAt == null || now < state.dueAt) return { state, text: null }
  const parts = state.queue.slice()
  if (state.nowTitle && !parts.includes(state.nowTitle)) parts.push(state.nowTitle)
  const text = parts.join('. ')
  const cleared: Announcer = { ...state, queue: [], nowTitle: null, dueAt: null }
  if (!text || text === state.lastText) return { state: cleared, text: null }
  return { state: { ...cleared, lastAt: now, lastText: text }, text }
}
