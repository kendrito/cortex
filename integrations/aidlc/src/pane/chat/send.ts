/**
 * Sending from the mini chat down the session's own input path (MASTER-PLAN A.7): the same `inputActions`
 * the main composer uses, so a message queues or steers while the agent works as the main composer's
 * Enter would.
 *
 * The input face has no send-with-content entry today (`setDraft` + `submit` over ONE shared per-session
 * draft; upstream reverted its "stable composer prefill API"). So, as A.7 prescribes, the sender swaps the
 * main draft out and back in the same tick:
 *
 *   setDraft(text); submit()   the input machine sends a plain draft at once (detached default send) and
 *                              commits (clears) it synchronously; then
 *   setDraft(saved)            the main composer's draft is back, unchanged.
 *
 * Only plain text is sent. A "/command" is never sent from the mini chat (requests/A21.md, DEVIATIONS):
 * its adjudication is asynchronous and needs the text in the shared draft, a command handled by a popup
 * keeps its token there until the popup (on the main composer, covered by full screen) consumes it, and a
 * claimed command runs on the next Enter. The chat keeps the text and points to the main chat.
 *
 * Guards (the text stays in the mini chat, which says why): the main composer is mid-command or holds a
 * claim (`busy`), holds reference chips (`busy`: `setDraft` would bring them back as plain text), or holds
 * attachments (`files`: they would leave with this message). Every check reads the state pushed together
 * with the actions it guards, and the swap is synchronous, so a session switch never writes one session's
 * draft into another and never leaves the new session waiting.
 *
 * Delivery mode: when the input face has `submitEnter()` (submit as the composer's Enter, the person's
 * busy-Enter setting applied) or `submitAs(mode)` (requests/A21.md item 10), it is used; the mode for
 * `submitAs` is `resolveSubmitMode` of `ui-conversation` for the Enter gesture. Without either, `submit()`
 * queues (the facade's fixed 'queue'), a recorded deviation until the entry lands. A send-with-content
 * entry (`send(text)` or `sendText(text)`) is used when a later build has one, and nothing is swapped.
 * The sender never calls anything else: no file picker, no mirror binding, no attachment call.
 */

import type { MiniChatSendResult } from './types.js'

/** `InputSubmitMode` / `BusyEnterBehavior` of `ui-conversation`. */
export type SubmitMode = 'queue' | 'steer'

/** The part of the host's `InputActions` the sender uses (structural; types only, no import). */
export interface InputActionsLike {
  setDraft(text: string): void
  /** Submits in mode 'queue' (facade `submit: () => this.submit('queue')`). */
  submit(): void
  /** Requested (requests/A21.md item 10): submit as the main composer's Enter would. */
  submitEnter?: () => void
  /** Requested alternative (requests/A21.md item 10): submit with a delivery mode. */
  submitAs?: (mode: SubmitMode) => void
  /** A send-with-content entry, if this build has one. */
  send?: (text: string) => void
  sendText?: (text: string) => void
}

/** A message waiting for its own turn (`InputState.queue` items are Inbox `next-turn` rows). */
export interface QueuedMessageLike {
  readonly id?: string
  readonly content?: readonly { readonly type: string; readonly text?: string }[]
  /** `{ kind: 'user', rpcId }` for a person's prompt: the `requestId` of its local echo. */
  readonly source?: unknown
}

/** The part of the host's `InputState` the sender and the feed read. */
export interface InputStateLike {
  /** Clipboard projection of the editor (reference chips expanded): not a faithful copy when chips exist. */
  readonly draft: string
  readonly attachmentIds: readonly unknown[]
  readonly phase: string
  /** The editor's reference chips; a draft holding any is never swapped (it would come back as plain text). */
  readonly occurrences?: readonly unknown[]
  readonly queue?: readonly QueuedMessageLike[]
}

/** A message the mini chat never sends: a slash command (the input machine adjudicates a trimmed leading '/'). */
export function isCommand(text: string): boolean {
  return text.trim().startsWith('/')
}

/**
 * `resolveSubmitMode(preferred, running, 'enter', steeringAvailable)` of `ui-conversation`
 * (`input/submission-policy.ts`): Enter queues outside a steer-capable busy state, else uses the preference.
 */
export function enterMode(preferred: SubmitMode, running: boolean, steeringAvailable: boolean): SubmitMode {
  if (!running || !steeringAvailable) return 'queue'
  return preferred
}

export class InputSender {
  private actions: InputActionsLike | null = null
  private state: InputStateLike | null = null
  /** The agent's turn is open: a message sent now queues or steers. */
  running = false
  /** The session can be steered (InputBar: not a subagent, or a continuable one). */
  steeringAvailable = true
  /** The person's busy-Enter setting, when the composition hands it over (requests/A21.md item 10). */
  busyEnter: SubmitMode | null = null

  /** The latest input state and the actions it belongs to (pushed together by the bridge on every change). */
  setInput(state: InputStateLike | null, actions: InputActionsLike | null): void {
    this.state = state
    this.actions = actions
  }

  /** The delivery mode the main composer's Enter would use now. */
  mode(): SubmitMode { return enterMode(this.busyEnter ?? 'queue', this.running, this.steeringAvailable) }

  send(text: string): MiniChatSendResult {
    const t = text.trim()
    if (t === '') return { ok: false, reason: 'empty' }
    if (isCommand(t)) return { ok: false, reason: 'command' }
    const a = this.actions; const s = this.state
    if (!a) return { ok: false, reason: 'unavailable' }
    const mode = this.mode()
    const queued = this.running && mode === 'queue'
    const direct = typeof a.send === 'function' ? a.send : typeof a.sendText === 'function' ? a.sendText : null
    if (direct) { direct.call(a, t); return { ok: true, queued } }
    if (!s) return { ok: false, reason: 'unavailable' }
    // mid-command or claimed (Enter would run the claim with this text): the main draft is not touched
    if (s.phase !== 'plain') return { ok: false, reason: 'busy' }
    if (s.attachmentIds.length > 0) return { ok: false, reason: 'files' }
    if ((s.occurrences?.length ?? 0) > 0) return { ok: false, reason: 'busy' }
    const saved = s.draft
    a.setDraft(t)
    if (typeof a.submitEnter === 'function') a.submitEnter()
    else if (typeof a.submitAs === 'function') a.submitAs(mode)
    else a.submit()
    // the detached send committed (cleared) the draft synchronously: put the person's main draft back
    if (saved !== '') a.setDraft(saved)
    return { ok: true, queued }
  }
}
