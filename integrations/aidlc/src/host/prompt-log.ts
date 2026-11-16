/**
 * The prompt log (the kit's own log of each person message and each reply of the governing
 * session), written off the turn path, one call at a time per session. The repo decides whether
 * it is kept (`[prompt_log].enabled`, the settings layer's "Prompt log"): the kit's logger writes
 * whatever it is given, so Cortex does not call it when the switch is off.
 *
 * A refusal the runner gives before any process starts because of the workspace itself (a linked
 * `aidlc/prompt` folder: `kit-path-unsafe`, hand-off H4-3) would repeat on every turn. It is
 * reported once per workspace through `refused` (the runtime shows it as a problem line of the
 * body) and cleared by the next log call that works.
 */

import type { KitCall, KitOutcome } from '../kit/index.js'
import type { Reason } from '../contract/index.js'
import { CONFIG_PATH } from '../snapshot/index.js'
import { join } from 'node:path'
import { promptLogEnabled } from './config.js'
import { textOf } from './internal.js'
import type { Any, EventLike, SessionLike } from './internal.js'

export interface PromptLogPort {
  /** Is this session governed now (a root session running under AIDLC)? */
  governed(sessionId: string): boolean
  workspaceOf(session: SessionLike): string
  rootOf(session: SessionLike): string
  installed(root: string): boolean
  readText(path: string): Promise<string | null>
  kit(root: string, call: KitCall): Promise<KitOutcome>
  /** One host-initiated kit call is about to start (the D.2 "Kit calls" counter). */
  hostCall(): void
  warn(message: string): void
  /** The log cannot be written in this workspace until the person changes it (null: it works again). */
  refused(root: string, reason: Reason | null): void
}

/** Runner refusals that repeat until the person changes the workspace: shown once, not warned per turn. */
const STANDING_REFUSALS: ReadonlySet<string> = new Set(['kit-path-unsafe'])

export class PromptLog {
  private readonly logs = new Map<string, { queue: Promise<unknown>; reply: string | undefined }>()

  constructor(private readonly port: PromptLogPort) {}

  private entry(id: string): { queue: Promise<unknown>; reply: string | undefined } {
    let entry = this.logs.get(id)
    if (entry === undefined) { entry = { queue: Promise.resolve(), reply: undefined }; this.logs.set(id, entry) }
    return entry
  }

  /** A `user/message` or `assistant/message` of a session: a person's prompt is logged, a reply is held for the turn end. */
  message(session: SessionLike, event: EventLike): void {
    if (!this.port.governed(session.id)) return
    const data = (event.data ?? {}) as Any
    if (event.type === 'assistant/message') {
      const reply = textOf(data?.message?.content)
      if (reply.trim() !== '') this.entry(session.id).reply = reply
      return
    }
    if (data?.source?.kind !== 'user') return
    const prompt = textOf(data.content)
    if (prompt.trim() === '') return
    this.enqueue(session, 'prompt', { session_id: session.id, prompt, cwd: this.port.workspaceOf(session), hook_event_name: 'UserPromptSubmit' })
  }

  /** The governing session's turn ended: its last reply is logged. */
  turnEnd(session: SessionLike): void {
    const entry = this.entry(session.id)
    const reply = entry.reply
    entry.reply = undefined
    if (reply !== undefined) this.enqueue(session, 'response', { session_id: session.id, last_assistant_message: reply, hook_event_name: 'Stop' })
  }

  /** The session's agent is gone. */
  forget(sessionId: string): void { this.logs.delete(sessionId) }

  private enqueue(session: SessionLike, which: 'prompt' | 'response', payload: Record<string, unknown>): void {
    const root = this.port.rootOf(session)
    if (!this.port.installed(root)) return
    const entry = this.entry(session.id)
    entry.queue = entry.queue.then(async () => {
      if (!promptLogEnabled(await this.port.readText(join(root, CONFIG_PATH)))) return
      this.port.hostCall()
      const outcome = await this.port.kit(root, { kind: 'log', which, payload: JSON.stringify(payload) })
      if (outcome.ok) { this.port.refused(root, null); return }
      if (STANDING_REFUSALS.has(outcome.reason.code)) this.port.refused(root, outcome.reason)
      else this.port.warn(`log ${which} failed: ${outcome.reason.message}`)
    }).catch(() => undefined)
  }
}
