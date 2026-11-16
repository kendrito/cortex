/**
 * Binds the loop to the wave 8 child context (MASTER-PLAN E.5): the ports over the Cortex services
 * (goals, the Session Controller's continuation and its `inspect` for the run record a restarted
 * session was paused with, the projection registry's snapshot for
 * `conversationContinuation` and `userQuestions`, the LLM service for the borderline call) and
 * the six plain listeners the registries do not cover (`session/event`, `goal/activation-changed`,
 * `agent/error`, `agent/turn-stopping`, `agent/status`, `agent/disposed`). Cortex runtime values (`createUserMessage`, the chunk
 * assembler) come in through `runtime`, so this module and the suites import nothing from the
 * Cortex tree; index.ts passes the real ones. The service lookup and the stored-log read are the
 * host's shared ones (`service`, `storedEvents` of ../internal.ts).
 */

import { randomUUID } from 'node:crypto'
import type { WorkspaceSummary } from '../../detect/index.js'
import { service, storedEvents } from '../internal.js'
import type { AgentLike, Any, EventLike, SessionLike } from '../internal.js'
import type { Registries } from '../registries.js'
import { LoopActions } from './actions.js'
import type { ActionDeps } from './actions.js'
import { loopGuardRule } from './guards.js'
import { LoopHost } from './loop.js'
import type { LoopDeps } from './loop.js'
import type { HostMessageKind, LoopGoals, LoopPorts, OpenQuestion } from './ports.js'
import { clip, lastRunRecord, questionOf } from './ports.js'

/** Cortex runtime values the ports need (the real ones from `@cortex/llm`; fakes in the suites). */
export interface LoopRuntimeValues {
  createUserMessage(message: { content: { type: 'text'; text: string }[]; source: Any }): unknown
  /** `new BlockAssembler()` of `@cortex/llm`: `push(chunk)`, `finish`, `blocks()`. */
  assembler(): { push(chunk: unknown): void; readonly finish: { kind: string; failure?: { message?: string } }; blocks(): readonly { type: string; text?: string }[] }
}

/** The projection registry's consistent cut for one key (not the deprecated `stateOf`). */
function projected(ctx: Any, session: SessionLike, key: string): unknown {
  const registry = service<Any>(ctx, 'sessionProjections')
  if (registry === null || typeof registry.snapshot !== 'function') return undefined
  try { return registry.snapshot(session, [key])?.values?.[key] } catch { return undefined }
}

/** `userQuestions.active[]` as the loop reads it (one entry per open call; several questions show the first). */
export function openQuestionsOf(view: unknown): OpenQuestion[] {
  const active = (view as { active?: unknown } | undefined)?.active
  if (!Array.isArray(active)) return []
  const out: OpenQuestion[] = []
  for (const entry of active) {
    const question = questionOf((entry as { callId?: unknown }).callId, (entry as { questions?: unknown }).questions)
    if (question !== null) out.push(question)
  }
  return out
}

/**
 * The goal service as the loop calls it, with every pause made outside any agent's initiator scope
 * (adversarial round 3 P3R3-1). The loop decides its pauses (no progress, a gate loop, a finish that
 * keeps failing, a person's Pause) inside the root's own event chain: a tool call commit of the
 * root runs the loop's check in the root's async context. The goal round driver cancels the live
 * turn only for a pause that is not the running agent's own (`ctx.agents.currentInitiator() !==
 * agent`), so without this boundary it took a host pause for the model's and let the turn go on
 * taking steps while the card said Paused. `withoutInitiator` is the agent service's explicit
 * clearing boundary; a context without it calls the service as it is.
 */
export function hostGoals(ctx: Any, goals: LoopGoals | null): LoopGoals | null {
  if (goals === null) return null
  const asHost = <T>(work: () => T): T => {
    const agents = service<Any>(ctx, 'agents')
    return agents !== null && typeof agents.withoutInitiator === 'function' ? agents.withoutInitiator(work) as T : work()
  }
  // Only `pause` is wrapped; every other method is the service's own, looked up when it is called
  // (never at construction), so a goals service that lacks a method the caller never uses (the
  // campaign host's suites have no `complete`) does not throw here; calling a missing one fails
  // as the raw service would.
  const bound = <K extends keyof LoopGoals>(key: K): LoopGoals[K] =>
    ((...args: unknown[]) => (goals[key] as (...args: unknown[]) => unknown).apply(goals, args)) as LoopGoals[K]
  return {
    get: bound('get'),
    create: bound('create'),
    edit: bound('edit'),
    pause: (agent, ref) => asHost(() => goals.pause(agent, ref)),
    resume: bound('resume'),
    block: bound('block'),
    complete: bound('complete'),
  }
}

/** Is this queued message a state reminder of the loop (the `snapshot` context with the `aidlc:resume` section)? */
function isQueuedReminder(message: unknown): boolean {
  const source = (message as { source?: { kind?: unknown; form?: unknown; sections?: unknown } } | null)?.source
  if (source?.kind !== 'aidlc' || source.form !== 'snapshot' || !Array.isArray(source.sections)) return false
  return source.sections.some(section => (section as { name?: unknown } | null)?.name === 'aidlc:resume')
}

/**
 * The newest state reminder takes the place of the ones still queued for the next step (L5-aw1:
 * four and then five `<aidlc_state>` messages reached the model at once, the oldest one long out of
 * date). The last queued one is replaced in place (one splice, so the state is never missing from
 * the queue); older ones are removed. False when none is queued or the inbox cannot do it: the
 * caller injects as before. Only the snapshots of the loop are touched, never a message of the
 * person, a notice or the context of another plugin. Both pending lists count (L2-aw1): a reminder
 * left over from a turn that was blocked or ended in an error waits in the queue for the next turn,
 * and three of them reached the model at once; the newest one takes the place of them all.
 */
export function supersedeQueuedReminder(agent: AgentLike, message: unknown): boolean {
  const inbox = (agent as Any).inbox as { nextStep?: readonly { id?: unknown }[]; nextTurn?: readonly { id?: unknown }[]; remove?(id: unknown): boolean; replace?(id: unknown, message: unknown): boolean } | undefined
  if (inbox === undefined || !Array.isArray(inbox.nextStep) || typeof inbox.replace !== 'function') return false
  const pending = [...Array.isArray(inbox.nextTurn) ? inbox.nextTurn : [], ...inbox.nextStep]
  const queued = pending.filter(isQueuedReminder).map(entry => entry.id).filter(id => id !== undefined && id !== null)
  const last = queued.pop()
  if (last === undefined) return false
  if (typeof inbox.remove === 'function') for (const id of queued) inbox.remove(id)
  return inbox.replace(last, message) === true
}

/**
 * A host-authored message as Cortex takes it (#6450: a reminder and a notice keep a non-`user`
 * source kind; only the words of the person are a user message). The one builder of these shapes:
 * the ports of the loop use it, and so does the campaign host for its orchestrator messages.
 */
export function hostMessage(createUserMessage: LoopRuntimeValues['createUserMessage'], kind: HostMessageKind): unknown {
  switch (kind.kind) {
    case 'reminder':
      // One collapsed "AIDLC state" row: a `snapshot` context whose later copy supersedes this one.
      return createUserMessage({
        content: [{ type: 'text', text: `<aidlc_state>\n${kind.text}\n</aidlc_state>` }],
        source: { kind: 'aidlc', form: 'snapshot', sections: [{ name: 'aidlc:resume', text: kind.text }] },
      })
    case 'notice':
      return createUserMessage({ content: [{ type: 'text', text: kind.text }], source: { kind: 'aidlc', form: 'notice', summary: clip(kind.summary, 120) } })
    default:
      return createUserMessage({ content: [{ type: 'text', text: kind.text }], source: { kind: 'user' } })
  }
}

/** The ports over a wave 8 child context. */
export function contextPorts(ctx: Any, runtime: LoopRuntimeValues): LoopPorts {
  const goals = hostGoals(ctx, service<LoopGoals>(ctx, 'goals'))
  const message = (kind: HostMessageKind): unknown => hostMessage(built => runtime.createUserMessage(built), kind)
  return {
    goals,
    continuation(session) {
      const value = projected(ctx, session, 'conversationContinuation')
      return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
    },
    async continueSession(session) {
      const controller = service<Any>(ctx, 'sessionController')
      if (controller === null || typeof controller.prompt !== 'function') throw new Error('The session controller is not available.')
      await controller.prompt({ requestId: randomUUID(), sessionId: session.id, mode: 'queue', content: [] }, AbortSignal.timeout(30_000))
    },
    questions(session) {
      return openQuestionsOf(projected(ctx, session, 'userQuestions'))
    },
    async lastRun(session) {
      // Read once per restarted agent: the Session Controller's inspection of the stored log.
      const events = await storedEvents(ctx, session.id)
      return events === null ? null : lastRunRecord(events)
    },
    events: session => storedEvents(ctx, session.id),
    message,
    supersedeReminder: supersedeQueuedReminder,
    ask: async (agent, request, signal) => {
      const llm = service<Any>(ctx, 'llm')
      const route = (agent as Any).model?.current?.() as { provider?: string; model?: string } | undefined
      if (llm === null || typeof llm.stream !== 'function' || route?.provider === undefined || route.model === undefined) return null
      const assembler = runtime.assembler()
      const options = {
        provider: route.provider, model: route.model, system: request.system, maxTokens: request.maxOutputTokens, sessionId: agent.session.id,
        messages: [runtime.createUserMessage({ content: [{ type: 'text', text: request.user }], source: { kind: 'aidlc', form: 'notice', summary: 'Does this request need a plan?' } })],
        ...signal === undefined ? {} : { signal },
      }
      for await (const chunk of llm.stream(options)) {
        if (signal?.aborted === true) return null
        assembler.push(chunk)
      }
      if (assembler.finish.kind !== 'stop') return null
      return assembler.blocks().filter(block => block.type === 'text').map(block => block.text ?? '').join('')
    },
  }
}

export interface StartOptions {
  ports?: LoopPorts
  runtime?: LoopRuntimeValues
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  summarize?: ((root: string) => Promise<WorkspaceSummary>) | null
  actions?: ActionDeps
  runId?: () => string
}

/**
 * Builds the loop, registers it, and subscribes its listeners on `ctx` (released with it). Returns
 * the loop and its disposer. The core starts the entry only in the child context that has all four
 * wave 8 services, so the goal service is there in Cortex; ports with no goal service (a suite, a
 * caller that passes its own) still get the routes, the guard rule, the setup card and the
 * auto-start, and a run then pauses with the reason.
 */
export function startLoop(ctx: Any, registries: Registries, options: StartOptions): { loop: LoopHost; actions: LoopActions; dispose: () => void } {
  const ports = options.ports ?? contextPorts(ctx, options.runtime ?? (() => { throw new Error('aidlc loop: runtime values are required') })())
  const deps: LoopDeps = {
    host: registries.host, ports,
    now: options.now ?? Date.now,
    setTimer: options.setTimer ?? ((fn, ms) => { const timer = setTimeout(fn, ms); (timer as { unref?: () => void }).unref?.(); return timer }),
    clearTimer: options.clearTimer ?? (handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) }),
    summarize: options.summarize === undefined ? null : options.summarize,
    ...options.runId === undefined ? {} : { runId: options.runId },
  }
  const loop = new LoopHost(deps)
  const actions = new LoopActions(loop, options.actions ?? {})
  const release = loop.register(registries, actions, loopGuardRule)
  const listeners: (() => unknown)[] = []
  const on = (name: string, listener: (...args: Any[]) => unknown): void => {
    if (typeof ctx?.on !== 'function') return
    const off = ctx.on(name, listener)
    if (typeof off === 'function') listeners.push(off)
  }
  const warn = (error: unknown): void => registries.host.logger.warn(`loop: ${error instanceof Error ? error.message : String(error)}`)
  on('session/event', (session: SessionLike, event: EventLike) => { try { loop.onEvent(session, event) } catch (error) { warn(error) } })
  on('goal/activation-changed', (payload: { sessionId?: string; goal?: { activation?: string } }) => {
    try { if (typeof payload?.sessionId === 'string') loop.onActivation(payload.sessionId, payload.goal?.activation ?? 'disarmed') } catch (error) { warn(error) }
  })
  on('agent/error', (payload: { agent?: AgentLike; error?: unknown }) => { try { if (payload?.agent !== undefined) loop.onAgentError(payload.agent, payload.error) } catch (error) { warn(error) } })
  on('agent/turn-stopping', async (payload: { agent?: AgentLike; turn?: number; signal?: AbortSignal }) => {
    try { if (payload?.agent !== undefined) await loop.onTurnStopping(payload.agent, payload.turn ?? 0, payload.signal) } catch (error) { warn(error) }
  })
  // A root that became idle: a finish that waited for its turn runs now (L1-av1).
  on('agent/status', (payload: { agent?: AgentLike; status?: string }) => { try { if (payload?.agent !== undefined && payload.status === 'idle') loop.onIdle(payload.agent) } catch (error) { warn(error) } })
  // The per-session memory goes with the agent (P3-10); a reopened session gets it back from its records and goal.
  on('agent/disposed', (payload: { agent?: AgentLike }) => { try { if (payload?.agent !== undefined) loop.onAgentDisposed(payload.agent) } catch (error) { warn(error) } })
  return { loop, actions, dispose: () => { for (const off of listeners.splice(0)) { try { off() } catch { /* gone */ } } release() } }
}
