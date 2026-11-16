/**
 * Every extension point wave 8 plugs into (MASTER-PLAN E.2 A10, E.5; frozen after wave 7). The
 * loop (A11), agents (A12) and campaign (A13) entry modules receive one `Registries` object in
 * `apply(ctx, registries)` and add behaviour only by registering here, never by editing A10's
 * files. Each register call returns a disposer; registrations made inside a Cordis effect are
 * also released with it by the caller.
 *
 *   1. routes            registerRoute(method, path, handler)      A11 action routes, A13 campaign routes
 *   2. guard rules       registerGuardRule(rule)                    A11 action-path and credentials-file denials
 *   3. model tools       registerTool(tool)                         A12 aidlc_task*, aidlc_handoff; A13 campaign_*
 *   4. command verbs     registerVerb(verb)                         A11 resume, pause; A13 campaign on|off
 *   5. write scopes      registerWriteScope(provider)               A12 engine and general roles; A13 campaign roles
 *   6. refresh hooks     onTurnEnd, onAgentCreated, onBodyChanged
 *   7. projections       registerProjection(definition)             A12 agentActivity
 *   8. Now and approvals registerNowProvider(provider)              A11, A13
 *   9. context builders  registerStateReminder(part)                A11 builder, A13 stage line
 */

import type { AidlcBody, BodyBlock } from '../contract/index.js'
import type {
  AgentLike, AidlcHost, CommandVerb, EventLike, GuardCall, GuardVerdict, HostTool, NowProvider, ReminderPart, RouteHandler,
  SessionLike, WriteCall, WriteScopeProvider,
} from './internal.js'

export type GuardRule = (call: GuardCall) => GuardVerdict | Promise<GuardVerdict>
export type TurnEndHook = (session: SessionLike, agent: AgentLike | undefined, event: EventLike) => void
export type AgentCreatedHook = (agent: AgentLike, info: { source: unknown; governing: SessionLike | undefined }) => void | Promise<void>
export type BodyChangedHook = (session: SessionLike, change: { rev: number; blocks: readonly BodyBlock[]; body: AidlcBody }) => void

/** A projection definition as `ctx.sessionProjections.register` takes it (structural). */
export interface ProjectionDefinitionLike<S> {
  key: string
  stateSchema: { parse(value: unknown): S }
  init(header: unknown, inheritedEventCount: unknown): S
  apply(state: S, event: EventLike): S
  wire?: { viewSchema: { parse(value: unknown): unknown }; view(state: S): unknown; summary?: boolean }
  stateVersion: number
}
/** The awaited registration handle (B16, #5966). */
export interface ProjectionHandleLike<S> {
  stateOf(session: SessionLike): S
  readerFor(session: SessionLike): () => S
  dispose(): Promise<void>
}

export interface RouteEntry { method: 'GET' | 'POST'; path: string; handler: RouteHandler }

/** The face wave 8 packages see. */
export interface Registries {
  readonly host: AidlcHost
  registerRoute(method: 'GET' | 'POST', path: string, handler: RouteHandler): () => void
  registerGuardRule(rule: GuardRule): () => void
  registerTool(tool: HostTool): () => void
  registerVerb(verb: CommandVerb): () => void
  registerWriteScope(provider: WriteScopeProvider): () => void
  onTurnEnd(hook: TurnEndHook): () => void
  onAgentCreated(hook: AgentCreatedHook): () => void
  onBodyChanged(hook: BodyChangedHook): () => void
  registerProjection<S>(definition: ProjectionDefinitionLike<S>): Promise<ProjectionHandleLike<S>>
  registerNowProvider(provider: NowProvider): () => void
  registerStateReminder(part: ReminderPart): () => void
  /** Read side for the write-scope engine (A12): every provider, in registration order. */
  writeScopeProviders(): readonly WriteScopeProvider[]
  /** The first scope list a provider gives for a role, or undefined when none has a rule. */
  scopesFor(role: string, call: WriteCall): readonly string[] | undefined
}

/** What the core lends the registries to make a registration live. */
export interface RegistryAdapters {
  /** Mount one route on the server; returns its disposer. */
  mountRoute(entry: RouteEntry): () => void
  /** Forward to `ctx.sessionProjections.register` and await the handle. */
  registerProjection<S>(definition: ProjectionDefinitionLike<S>): Promise<ProjectionHandleLike<S>>
  /** A tool was added or removed: attach or detach it on the governed agents. */
  toolsChanged(): void
  /** A provider or reminder part changed: rebuild the bodies. */
  providersChanged(): void
  /** A command verb was added or removed: the `/aidlc` command's hint is built again. */
  verbsChanged?(): void
  /** The core's logger; it adds the `aidlc: ` prefix itself. */
  logger: { warn(message: string): void }
}

/**
 * What the guard rules or the write-scope providers decided: the first deny, and every rule or
 * provider that threw (each one is a fail-open the core counts and shows, A.3).
 */
export interface JudgeResult { verdict: GuardVerdict; failures: string[] }

const ROUTE_PATH = /^\/api\/aidlc\/[a-z0-9][a-z0-9/_-]{0,80}$/u
const VERB = /^[a-z][a-z-]{0,23}( [a-z][a-z-]{0,23})?$/u

/** One ordered list with disposers that remove exactly the entry they added. */
class List<T> {
  private items: T[] = []
  add(item: T): () => void {
    this.items = [...this.items, item]
    let done = false
    return () => {
      if (done) return
      done = true
      const index = this.items.indexOf(item)
      if (index >= 0) this.items = [...this.items.slice(0, index), ...this.items.slice(index + 1)]
    }
  }
  get all(): readonly T[] { return this.items }
}

/** The registries plus the read side the core uses to dispatch. */
export class HostRegistries implements Registries {
  readonly routes = new List<RouteEntry>()
  readonly guardRules = new List<GuardRule>()
  readonly tools = new List<HostTool>()
  readonly verbs = new List<CommandVerb>()
  readonly writeScopes = new List<WriteScopeProvider>()
  readonly turnEnd = new List<TurnEndHook>()
  readonly agentCreated = new List<AgentCreatedHook>()
  readonly bodyChanged = new List<BodyChangedHook>()
  readonly nowProviders = new List<NowProvider>()
  readonly reminders = new List<ReminderPart>()
  /** Paths the core mounts itself; a contribution may not take them over. */
  readonly reserved = new Set<string>()

  constructor(readonly host: AidlcHost, private readonly adapters: RegistryAdapters) {}

  registerRoute(method: 'GET' | 'POST', path: string, handler: RouteHandler): () => void {
    if (method !== 'GET' && method !== 'POST') throw new Error(`aidlc: route method must be GET or POST, got ${String(method)}`)
    if (!ROUTE_PATH.test(path)) throw new Error(`aidlc: route path must sit under /api/aidlc/: ${path}`)
    const key = `${method} ${path}`
    if (this.reserved.has(key) || this.routes.all.some(entry => `${entry.method} ${entry.path}` === key)) {
      throw new Error(`aidlc: route ${key} is already registered`)
    }
    const entry: RouteEntry = { method, path, handler }
    const remove = this.routes.add(entry)
    const unmount = this.adapters.mountRoute(entry)
    return () => { remove(); unmount() }
  }

  registerGuardRule(rule: GuardRule): () => void {
    return this.guardRules.add(rule)
  }

  registerTool(tool: HostTool): () => void {
    if (!/^[a-z][a-z0-9_]{1,63}$/u.test(tool.name)) throw new Error(`aidlc: not a tool name: ${tool.name}`)
    if (this.tools.all.some(entry => entry.name === tool.name)) throw new Error(`aidlc: tool ${tool.name} is already registered`)
    const remove = this.tools.add(tool)
    this.adapters.toolsChanged()
    return () => { remove(); this.adapters.toolsChanged() }
  }

  registerVerb(verb: CommandVerb): () => void {
    const word = verb.verb.trim().toLowerCase()
    if (!VERB.test(word)) throw new Error(`aidlc: not a command verb: ${verb.verb}`)
    if (this.reserved.has(`verb ${word}`) || this.verbs.all.some(entry => entry.verb === word)) throw new Error(`aidlc: /aidlc ${word} is already registered`)
    const remove = this.verbs.add({ ...verb, verb: word })
    this.adapters.verbsChanged?.()
    return () => { remove(); this.adapters.verbsChanged?.() }
  }

  registerWriteScope(provider: WriteScopeProvider): () => void {
    if (this.writeScopes.all.some(entry => entry.id === provider.id)) throw new Error(`aidlc: write scope ${provider.id} is already registered`)
    return this.writeScopes.add(provider)
  }

  onTurnEnd(hook: TurnEndHook): () => void { return this.turnEnd.add(hook) }
  onAgentCreated(hook: AgentCreatedHook): () => void { return this.agentCreated.add(hook) }
  onBodyChanged(hook: BodyChangedHook): () => void { return this.bodyChanged.add(hook) }

  registerProjection<S>(definition: ProjectionDefinitionLike<S>): Promise<ProjectionHandleLike<S>> {
    if (definition.key === 'aidlc' || definition.key === 'aidlcRun') return Promise.reject(new Error(`aidlc: the ${definition.key} projection belongs to the core`))
    return this.adapters.registerProjection(definition)
  }

  registerNowProvider(provider: NowProvider): () => void {
    const remove = this.nowProviders.add(provider)
    this.adapters.providersChanged()
    return () => { remove(); this.adapters.providersChanged() }
  }

  registerStateReminder(part: ReminderPart): () => void {
    if (this.reminders.all.some(entry => entry.id === part.id)) throw new Error(`aidlc: reminder part ${part.id} is already registered`)
    return this.reminders.add(part)
  }

  writeScopeProviders(): readonly WriteScopeProvider[] {
    return this.writeScopes.all
  }

  scopesFor(role: string, call: WriteCall): readonly string[] | undefined {
    for (const provider of this.writeScopes.all) {
      const scopes = provider.scopes?.(role, call)
      if (scopes !== undefined) return scopes
    }
    return undefined
  }

  // ---- dispatch helpers the core uses -------------------------------------------------------

  /** The verb a raw `/aidlc` input starts with (longest match), with the rest as its arguments. */
  verbFor(raw: string): { verb: CommandVerb; args: string } | undefined {
    const words = raw.trim().toLowerCase().split(/\s+/u).filter(Boolean)
    const two = words.slice(0, 2).join(' ')
    const one = words[0] ?? ''
    const original = raw.trim().split(/\s+/u)
    const hit = this.verbs.all.find(entry => entry.verb === two && words.length >= 2) ?? this.verbs.all.find(entry => entry.verb === one)
    if (hit === undefined) return undefined
    const used = hit.verb.split(' ').length
    return { verb: hit, args: original.slice(used).join(' ') }
  }

  /**
   * First deny of the guard rules, in registration order. A rule that throws is logged, skipped and
   * returned in `failures`: the call it could not judge goes ahead unchecked, which the core counts
   * as a fail-open.
   */
  async judge(call: GuardCall): Promise<JudgeResult> {
    const failures: string[] = []
    for (const rule of this.guardRules.all) {
      try {
        const verdict = await rule(call)
        if (verdict !== undefined) return { verdict, failures }
      } catch (error) {
        const message = `a guard rule failed: ${String(error)}`
        this.adapters.logger.warn(message)
        failures.push(message)
      }
    }
    return { verdict: undefined, failures }
  }

  /** First deny of the write-scope providers; a provider that throws is logged, skipped and returned in `failures`. */
  async judgeWrite(call: WriteCall): Promise<JudgeResult> {
    const failures: string[] = []
    for (const provider of this.writeScopes.all) {
      if (provider.check === undefined) continue
      try {
        const verdict = await provider.check(call)
        if (verdict !== undefined) return { verdict, failures }
      } catch (error) {
        const message = `write scope ${provider.id} failed: ${String(error)}`
        this.adapters.logger.warn(message)
        failures.push(message)
      }
    }
    return { verdict: undefined, failures }
  }

  /** Call each hook; one that throws never stops the others. */
  emit<A extends unknown[]>(hooks: readonly ((...args: A) => unknown)[], ...args: A): void {
    for (const hook of hooks) {
      try {
        const result = hook(...args)
        if (result instanceof Promise) result.catch((error: unknown) => this.adapters.logger.warn(`a hook failed: ${String(error)}`))
      } catch (error) {
        this.adapters.logger.warn(`a hook failed: ${String(error)}`)
      }
    }
  }

  /** The reminder parts' text in order. */
  reminderText(session: SessionLike): string {
    const parts = [...this.reminders.all].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
    const out: string[] = []
    for (const part of parts) {
      try {
        const text = part.text(session)
        if (text !== null && text.trim() !== '') out.push(text.trim())
      } catch (error) {
        this.adapters.logger.warn(`reminder part ${part.id} failed: ${String(error)}`)
      }
    }
    return out.join('\n')
  }
}
