/**
 * Steering while the root waits on its agents (MASTER-PLAN A.3 step 12, BACKPORT section 6
 * #6052). Upstream releases a `job_output wait: true` when a person's message is waiting for the
 * next step (B04); nothing releases the other ways an orchestrator waits on its agents, and a
 * message the person sent while the agent worked sits in the next-turn queue until every child
 * has finished. For an AIDLC root this module closes both gaps without stopping any child:
 *
 * 1. Release. While the root's turn is inside an agent wait (a `job_output` call with
 *    `wait: true`, a foreground `workflow` call, or a `wait_agent` call), a person's message that
 *    arrives in the next-turn queue (or is already there when the wait starts: moved a microtask
 *    after the wait's `tool/call` commit, since moving appends to the same session) is moved to the
 *    next step, exactly as the queue's own "Steer" action does (remove, then `steer`). The
 *    `job_output` wait then ends at once (B04 releases on a person's next-step message), and the
 *    message is admitted at the next step boundary. Nothing is cancelled or interrupted: the job
 *    and its agents keep running, and their results arrive with the completion notice. Only
 *    `user` messages move; completion notices and injected context keep their place.
 *
 * 2. No unreleasable wait. A foreground `workflow` call blocks inside the tool until every one of
 *    its agents is done and cannot be released without cancelling them, so on the AIDLC root (and
 *    only when the tool offers `run_in_background`) a guard rule turns it away with the
 *    instruction to start it in the background, where the wait is a releasable `job_output`.
 *
 * The goal round driver's own wait for children happens while the root is idle, and a person's
 * message to an idle agent starts a turn at once, so it needs no release.
 */

import type { AgentLike, Any, GuardCall, GuardVerdict, SessionLike } from '../internal.js'
import { parseArgs } from './activity.js'

export const WORKFLOW_DENY = "In an AIDLC session, start workflows with run_in_background: true, then end your turn or wait with job_output. A person's message can then reach you while the agents keep working."

/** Is this tool call a wait on the root's agents? */
export function isAgentWait(name: string, args: Readonly<Record<string, unknown>>): boolean {
  if (name === 'job_output') return args.wait === true
  if (name === 'workflow') return args.run_in_background !== true
  return name === 'wait_agent'
}

/** Does the agent's `workflow` tool offer `run_in_background`? (False when it cannot be told.) */
export function offersBackground(agent: AgentLike): boolean {
  try {
    const definition = agent.ctx?.tools?.get?.('workflow') as { parameters?: Record<string, unknown> } | undefined
    return definition?.parameters !== undefined && Object.hasOwn(definition.parameters, 'run_in_background')
  } catch {
    return false
  }
}

/** The guard rule of item 2: a foreground workflow on the AIDLC root is turned away. */
export function workflowRule(call: GuardCall): GuardVerdict {
  if (call.name !== 'workflow' || call.governing.id !== call.agent.session.id) return undefined
  if (parseArgs(call.arguments).run_in_background === true || !offersBackground(call.agent)) return undefined
  return { deny: WORKFLOW_DENY }
}

export interface SteerHost {
  isActive(session: SessionLike): boolean
  isChild(session: SessionLike): boolean
  agentOf(sessionId: string): AgentLike | undefined
  /** Count one release (served as `extra.steerReleases` on the state route for L9). */
  counted(): void
  warn(message: string): void
}

interface Message { id?: unknown; source?: { kind?: unknown } }

/** The agent inbox faces the release uses (agent-loop `ReactLoopInbox`). */
interface Inbox {
  readonly nextTurn: readonly Message[]
  readonly nextStep?: readonly Message[]
  remove(id: unknown): boolean
  splice?(target: 'next-turn' | 'next-step', start: number, deleteCount: number, inserted: Message[]): unknown
}

export class SteerRelease {
  /** In-flight agent waits per root: call id -> tool name. */
  private readonly waits = new Map<string, Map<string, string>>()
  /** Agents whose queue is being released now (guards the re-entry of a put-back). */
  private readonly releasing = new Set<AgentLike>()
  private disposed = false

  constructor(private readonly host: SteerHost) {}

  /** Stop: no deferred release runs and no wait is tracked any more. */
  dispose(): void {
    this.disposed = true
    this.waits.clear()
  }

  /** Is the root's turn inside an agent wait now? */
  waiting(rootId: string): boolean { return (this.waits.get(rootId)?.size ?? 0) > 0 }

  /** A `tool/call` on a session: an agent wait of an AIDLC root starts. */
  onToolCall(session: SessionLike, data: Record<string, unknown>): void {
    const name = typeof data.name === 'string' ? data.name : ''
    if (name !== 'job_output' && name !== 'workflow' && name !== 'wait_agent') return
    if (!this.host.isActive(session) || this.host.isChild(session) || !isAgentWait(name, parseArgs(data.arguments))) return
    const callId = typeof data.callId === 'string' ? data.callId : `call-${String(Date.now())}`
    let map = this.waits.get(session.id)
    if (map === undefined) { map = new Map(); this.waits.set(session.id, map) }
    map.set(callId, name)
    // This runs inside the root's `tool/call` commit, and moving a message appends to that same
    // session (`inbox.remove`, `steer`), which throws while it publishes: release a microtask
    // later, once the commit has returned, if the wait is still on.
    queueMicrotask(() => {
      if (this.disposed || !this.waiting(session.id)) return
      const agent = this.host.agentOf(session.id)
      if (agent !== undefined) this.release(agent)
    })
  }

  /** A `tool/result` on a session: that wait is over. */
  onToolResult(session: SessionLike, data: Record<string, unknown>): void {
    const map = this.waits.get(session.id)
    if (map === undefined) return
    const message = data.message as { toolCallId?: unknown } | undefined
    if (typeof message?.toolCallId === 'string') map.delete(message.toolCallId)
    if (map.size === 0) this.waits.delete(session.id)
  }

  /** The root's turn ended: no wait outlives it. */
  onTurnEnd(session: SessionLike): void { this.waits.delete(session.id) }

  /** A message entered an agent's inbox. */
  onInboxInserted(agent: AgentLike, message: unknown): void {
    if (this.disposed || !this.waiting(agent.session.id)) return
    if ((message as Message | null)?.source?.kind !== 'user') return
    this.release(agent)
  }

  /**
   * Move every person's message from the root's next-turn queue to the next step (the queue's
   * own steer: remove, then `steer`). Returns how many moved.
   */
  release(agent: AgentLike): number {
    if (this.disposed) return 0
    const inbox = (agent as Any).inbox as Inbox | undefined
    if (inbox?.nextTurn === undefined || typeof inbox.remove !== 'function') return 0
    // The queue's own Steer action needs a running turn (session controller queue action).
    if ((agent as Any).status !== 'running') return 0
    // A put-back below inserts into the inbox again, which emits `agent/inbox/inserted`: no re-entry.
    if (this.releasing.has(agent)) return 0
    this.releasing.add(agent)
    let moved = 0
    try {
      for (const message of [...inbox.nextTurn]) {
        if (message?.source?.kind !== 'user') continue
        const index = inbox.nextTurn.findIndex(entry => entry?.id === message.id)
        let removed = false
        try {
          if (index < 0 || !inbox.remove(message.id)) continue
          removed = true
          agent.steer(message)
          moved++
          this.host.counted()
        } catch (error) {
          // `remove` marked it canceled; put it back where it was so the person's message is not lost.
          if (removed) this.putBack(inbox, index, message)
          this.host.warn(`could not move a queued message to the next step: ${String(error)}`)
        }
      }
    } finally {
      this.releasing.delete(agent)
    }
    return moved
  }

  private putBack(inbox: Inbox, index: number, message: Message): void {
    try {
      if (inbox.nextTurn.some(entry => entry?.id === message.id)) return
      if ((inbox.nextStep ?? []).some(entry => entry?.id === message.id)) return
      inbox.splice?.('next-turn', index, 0, [message])
    } catch (error) {
      this.host.warn(`could not put a queued message back: ${String(error)}`)
    }
  }
}
