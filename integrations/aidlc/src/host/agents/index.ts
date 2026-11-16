/**
 * Entry of the agent tree and team: package A12, wave 8 (MASTER-PLAN A.3, E.2, E.5). The core
 * imports this file by fixed path and calls `apply(ctx, registries)` once inside the child that
 * injects `goals`, `subagents`, `sandbox` and `sandboxPolicy`. Everything is added by registering
 * through `registries`, plus three plain listeners on that child (`session/event` for the root's
 * delegations, catalog records and waits; `agent/inbox/inserted` for the steer release;
 * `agent/disposed`, which releases what is kept per agent), which are released with it.
 *
 *   projection       `agentActivity` (activity.ts), every session, `summary: false`
 *   write scopes     the engine plus the general role table (scope.ts, roles.ts)
 *   guard rule       a foreground `workflow` on the AIDLC root is turned away (steer.ts)
 *   model tools      `aidlc_task`, `aidlc_task_write`, `aidlc_handoff` (tools.ts); the task tool
 *                    commits through the host (git.ts), never through an agent shell
 *   agent created    the orchestrator's team section, a child's role section, stale tags ended
 *   agent disposed   its guidance section released, a root's token memo dropped
 *   turn end         a child's tag ends with its turn (team.ts)
 *   Now provider     the run's token total for the header (`health.activity.tokens`)
 */

import { subprocessSpawner } from '../../kit/index.js'
import type { RepositoryHold, SubprocessService } from '../../kit/index.js'
import { service } from '../internal.js'
import type { AgentLike, AidlcHost, Any, BodyContribution, EventLike, NowProviderInput, SessionLike, WriteCall } from '../internal.js'
import { loopApprovalView } from '../loop/campaign-link.js'
import type { ProjectionHandleLike, Registries } from '../registries.js'
import { activityProjection } from './activity.js'
import type { ActivityState } from './activity.js'
import { nodeAgentFs } from './fs.js'
import type { AgentFs } from './fs.js'
import { HostGit } from './git.js'
import type { TaskGit } from './git.js'
import { generalRole, roleSectionText, teamSectionText } from './roles.js'
import type { ScopePaths } from './roles.js'
import { writeScopeEngine } from './scope.js'
import { SteerRelease, workflowRule } from './steer.js'
import { TeamTracker } from './team.js'
import { AgentTools } from './tools.js'
import type { ToolDeps } from './tools.js'

export { activityProjection, describeTool, foldActivity } from './activity.js'
export { HostGit } from './git.js'
export type { TaskGit } from './git.js'
export { GENERAL_ROLES, generalScopes } from './roles.js'
export { writeScopeEngine } from './scope.js'

/** System-prompt orders: right after the core's `aidlc:guide` (520). */
export const TEAM_SECTION = { name: 'aidlc:team', order: 521 } as const
export const ROLE_SECTION = { name: 'aidlc:role', order: 522 } as const

export interface AgentsDeps {
  fs: AgentFs
  now(): number
  /** Host-side git for the task tools; null where the host has no subprocess service (suites pass a fake). */
  git: TaskGit | null
  /** The approvals of a run as the loop holds them; absent: the loop's link (`loopApprovalView`). Suites pass a fake. */
  approvalView?: ToolDeps['approvalView']
}

/**
 * The hold a host commit takes: the core's one rule (`host.guardRepository`, the rule the kit
 * runner uses: every live session of the workspace is covered, and a policy without a sandbox
 * guard answers `partial`), never a second copy of it here (H4-8). A host that cannot say (no
 * such method) counts as `partial`: no host git process is started and the model commits with
 * its own shell, as where the sandbox cannot hold the repository.
 */
export function hostHold(host: AidlcHost): (workspace: string, session: SessionLike, signal: AbortSignal) => Promise<RepositoryHold> {
  return async (workspace, _session, signal) => {
    if (typeof host.guardRepository !== 'function') return 'partial'
    const answer: string = await host.guardRepository(workspace, signal)
    return answer === 'full' || answer === 'not-needed' ? answer : 'partial'
  }
}

/** Host git over the subprocess service of this context with the core's repository hold, or null when the context has no subprocess service. */
export function hostGitOf(ctx: unknown, host: AidlcHost): TaskGit | null {
  const subprocess = service<SubprocessService>(ctx as Any, 'subprocess')
  if (subprocess === null || typeof subprocess.spawn !== 'function') return null
  // The extra writable folders come from the core (the same answer the kit runner gets); a core without them has none.
  return new HostGit({
    spawner: subprocessSpawner(subprocess), hold: hostHold(host),
    writableRoots: workspace => host.writableRoots?.(workspace) ?? [],
  })
}

/** Roots whose token memo is held (the oldest go first; with kept totals a memo also goes with its root's agent). */
const TOKEN_ROOTS_CAP = 200

/** The running package: what `apply` builds, exposed for the suites. */
export class AgentsRuntime {
  readonly team: TeamTracker
  readonly steer: SteerRelease
  readonly tools: AgentTools
  handle: ProjectionHandleLike<ActivityState> | null = null
  private readonly disposers: (() => unknown)[] = []
  /** The guidance section's disposer per agent (released when the agent is disposed, and in `dispose()`). */
  private readonly sections = new Map<AgentLike, () => unknown>()
  /**
   * Highest token total seen per agent, per root (agents that left keep counting). Seeded from
   * the totals the core kept over a restart, reported back on every change, and dropped when the
   * root's agent is disposed and the core keeps the totals (it is seeded again when the root comes
   * back). Where the core keeps none the memo stays, at most `TOKEN_ROOTS_CAP` roots.
   */
  private readonly tokens = new Map<string, Map<string, number>>()
  private disposed = false

  constructor(private readonly ctx: Any, private readonly registries: Registries, private readonly deps: AgentsDeps) {
    const host = registries.host
    this.team = new TeamTracker({
      append: (session, type, data) => host.append(session, type, data),
      liveOf: session => host.liveOf(session),
      agentOf: id => host.agentOf(id),
      isActive: session => host.isActive(session),
      isChild: session => host.isChild(session),
      governing: session => host.governing(session),
      knownTask: (root, id) => this.knownTask(root, id),
    }, deps.now)
    this.steer = new SteerRelease({
      isActive: session => host.isActive(session),
      isChild: session => host.isChild(session),
      agentOf: id => host.agentOf(id),
      counted: () => { host.counters.extra.steerReleases = (host.counters.extra.steerReleases ?? 0) + 1 },
      warn: message => host.logger.warn(message),
    })
    this.tools = new AgentTools(registries, {
      fs: deps.fs, now: deps.now, git: deps.git,
      onHandoff: (root, agentId, taskId) => this.team.onHandoff(root, agentId, taskId),
      onTaskClaimed: (root, agentId, taskId) => this.team.onTaskClaimed(root, agentId, taskId),
      onTaskOpened: (root, agentId, taskId) => { this.team.onTaskOpened(root, agentId, taskId) },
      // What the loop holds, not the raw body and review record (R3-04); null when no loop runs or the session has no open run.
      approvalView: deps.approvalView ?? (root => loopApprovalView(host, root)),
    })
  }

  get host(): AidlcHost { return this.registries.host }

  /** Register everything; the projection last (awaited), so the hooks are in place before any await. */
  async start(): Promise<void> {
    const r = this.registries
    this.disposers.push(r.registerWriteScope(writeScopeEngine(r, {
      fs: this.deps.fs,
      paths: call => this.scopePaths(call.governing),
      repoRoot: call => this.host.rootOf(call.governing),
      display: call => this.displayOf(call),
    })))
    this.disposers.push(r.registerGuardRule(workflowRule))
    for (const tool of this.tools.tools()) this.disposers.push(r.registerTool(tool))
    this.disposers.push(r.onAgentCreated((agent, info) => this.agentCreated(agent, info)))
    this.disposers.push(r.onTurnEnd((session, _agent, event) => this.turnEnd(session, event)))
    this.disposers.push(r.registerNowProvider(input => this.contribution(input)))
    if (typeof this.ctx?.on === 'function') {
      this.disposers.push(this.ctx.on('session/event', (session: SessionLike, event: EventLike) => this.onEvent(session, event)))
      this.disposers.push(this.ctx.on('agent/inbox/inserted', (payload: { agent?: AgentLike; message?: unknown } | undefined) => {
        if (payload?.agent !== undefined && !this.disposed) this.steer.onInboxInserted(payload.agent, payload.message)
      }))
      this.disposers.push(this.ctx.on('agent/disposed', (payload: { agent?: AgentLike } | undefined) => {
        try { if (payload?.agent !== undefined) this.agentDisposed(payload.agent) } catch (error) { this.host.logger.warn(`could not release an agent: ${String(error)}`) }
      }))
    }
    try {
      const handle = await r.registerProjection(activityProjection)
      if (this.disposed) void handle.dispose().catch(() => undefined)
      else this.handle = handle
    } catch (error) {
      this.host.logger.warn(`could not register the agentActivity projection: ${String(error)}`)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.steer.dispose()
    for (const dispose of this.disposers.splice(0).reverse()) {
      try { void Promise.resolve(dispose()).catch(() => undefined) } catch { /* already gone */ }
    }
    for (const release of this.sections.values()) {
      try { void Promise.resolve(release()).catch(() => undefined) } catch { /* already gone */ }
    }
    this.sections.clear()
    this.tokens.clear()
    const handle = this.handle
    this.handle = null
    if (handle !== null) void handle.dispose().catch(() => undefined)
  }

  // ---- events -----------------------------------------------------------------------------------

  /**
   * A committed event of any session. This runs while that session publishes the event, so
   * nothing here appends to `session` synchronously (the session would throw): the catalog tag
   * and the release at a wait's start are deferred a microtask. Appends to the root from a
   * child's event (turn start, turn end) are fine: the root is not publishing then.
   */
  onEvent(session: SessionLike, event: EventLike): void {
    if (this.disposed) return
    const data = typeof event.data === 'object' && event.data !== null ? event.data as Record<string, unknown> : {}
    switch (event.type) {
      case 'tool/call':
        this.team.onRootToolCall(session, data)
        this.steer.onToolCall(session, data)
        return
      case 'tool/result':
        this.steer.onToolResult(session, data)
        return
      case 'subagent/catalog': {
        // Inside the root's commit of the catalog record: an append to the root now would throw
        // (no re-entrant append while a session publishes). Take the delegation now, tag the child
        // a microtask later, once the commit has returned.
        const match = this.team.matchCatalog(session, data)
        if (match !== undefined) {
          queueMicrotask(() => {
            if (this.disposed) return
            try { this.team.tagMatched(session, match) } catch (error) { this.host.logger.warn(`could not tag an agent: ${String(error)}`) }
          })
        }
        return
      }
      case 'turn/start':
        this.team.onChildTurnStart(session)
        return
      case 'turn/end':
        this.steer.onTurnEnd(session)
        if (!this.host.isChild(session)) this.team.forgetRoot(session.id)
        return
      default:
    }
  }

  private turnEnd(session: SessionLike, event: EventLike): void {
    const data = typeof event.data === 'object' && event.data !== null ? event.data as { reason?: unknown } : {}
    this.team.onChildTurnEnd(session, data.reason)
  }

  // ---- agents -------------------------------------------------------------------------------------

  private agentCreated(agent: AgentLike, info: { source: unknown; governing: SessionLike | undefined }): void {
    const child = this.host.isChild(agent.session)
    this.installSection(agent, child
      ? { ...ROLE_SECTION, text: () => this.roleText(agent) }
      : { ...TEAM_SECTION, text: () => (this.host.isActive(agent.session) ? teamSectionText() : '') })
    if (!child && info.governing !== undefined && info.governing.id === agent.session.id) this.team.reconcile(agent.session)
  }

  /**
   * An agent is gone (`agent/disposed`): its guidance section is released and, for a root whose
   * totals the core keeps, its token memo is dropped (a root that comes back is seeded again from
   * the kept totals, so its total does not fall). Without kept totals the memo stays. A root also
   * loses what the team tracker kept under its id (pending delegations, waiting handoffs: R3-11).
   */
  agentDisposed(agent: AgentLike): void {
    if (this.disposed) return
    const release = this.sections.get(agent)
    if (release !== undefined) {
      this.sections.delete(agent)
      try { void Promise.resolve(release()).catch(() => undefined) } catch { /* already gone */ }
    }
    if (typeof this.host.keptTokens === 'function' && typeof this.host.keepTokens === 'function') this.tokens.delete(agent.session.id)
    let child = true
    try { child = this.host.isChild(agent.session) } catch { /* a session the host no longer knows: nothing kept under it is dropped */ }
    if (!child) this.team.forgetSession(agent.session.id)
  }

  /** The memo of a root, seeded once from the totals the core kept (a restart, or a root that came back). */
  private tokenMemo(rootId: string): Map<string, number> {
    let memo = this.tokens.get(rootId)
    if (memo !== undefined) return memo
    memo = new Map()
    try {
      const kept: Readonly<Record<string, unknown>> = this.host.keptTokens?.(rootId) ?? {}
      for (const [agentId, count] of Object.entries(kept)) {
        if (agentId !== '' && typeof count === 'number' && Number.isFinite(count) && count > 0) memo.set(agentId, Math.floor(count))
      }
    } catch (error) {
      this.host.logger.warn(`could not read the kept token totals: ${String(error)}`)
    }
    this.tokens.set(rootId, memo)
    // A host that keeps no totals never gets a memo back, so it cannot go with the agent: the oldest roots go.
    while (this.tokens.size > TOKEN_ROOTS_CAP) {
      const oldest = this.tokens.keys().next().value
      if (oldest === undefined || oldest === rootId) break
      this.tokens.delete(oldest)
    }
    return memo
  }

  /** A child's role section: from its live tag, else the tag it had (stable across its turns). */
  roleText(agent: AgentLike): string {
    const root = this.host.governing(agent.session)
    if (root === undefined || root.id === agent.session.id) return ''
    const tag = this.host.liveOf(root).team.live.find(entry => entry.agentId === agent.session.id) ?? this.team.lastTag(agent.session.id)
    return tag === undefined ? '' : roleSectionText(tag.role, tag.display, tag.station)
  }

  /**
   * Add the section once per agent and keep its disposer (as A10's `installGuide` does), so
   * `dispose()` removes it from every agent and a re-apply adds exactly one again; `agentDisposed`
   * releases it with its agent.
   */
  private installSection(agent: AgentLike, section: { name: string; order: number; text: () => string }): void {
    if (this.disposed || this.sections.has(agent)) return
    const full = { ...section, interpolate: false }
    try {
      if (typeof agent.ctx?.inject === 'function') {
        const fiber = agent.ctx.inject(['systemPrompt'], (scope: Any) => { scope.systemPrompt.section(full) }) as { dispose?: () => unknown } | undefined
        this.sections.set(agent, () => fiber?.dispose?.())
      } else if (agent.ctx?.systemPrompt?.section !== undefined) {
        const release = agent.ctx.systemPrompt.section(full) as unknown
        this.sections.set(agent, typeof release === 'function' ? release as () => unknown : () => undefined)
      }
    } catch (error) {
      this.host.logger.warn(`could not add the ${section.name} section: ${String(error)}`)
    }
  }

  // ---- helpers ------------------------------------------------------------------------------------

  private knownTask(root: SessionLike, id: number): boolean {
    const body = this.host.body(root)
    const files = this.host.files(root)
    const ids = body?.tasks?.map(task => task.id) ?? files?.tasks?.map(entry => entry.task.id) ?? null
    return ids === null || ids.includes(id)
  }

  scopePaths(root: SessionLike): ScopePaths {
    const files = this.host.files(root)
    const paths = files?.config?.paths
    return {
      aidlcRoot: files?.aidlcRoot ?? 'aidlc',
      requirements: paths?.requirements ?? null,
      design: paths === undefined ? [] : [paths.designHld, paths.designLld, paths.adrs].filter((dir): dir is string => typeof dir === 'string' && dir !== ''),
    }
  }

  private displayOf(call: WriteCall): string {
    const tag = this.host.liveOf(call.governing).team.live.find(entry => entry.agentId === call.agent.session.id)
    return tag?.display ?? generalRole(call.role)?.display ?? call.role ?? 'agent'
  }

  /** The run's token total: the root and every agent it governs, each at the highest count seen. */
  contribution(input: NowProviderInput): BodyContribution | null {
    const handle = this.handle
    const root = input.session
    if (handle === null || this.host.isChild(root) || !this.host.isActive(root)) return null
    const seen = this.tokenMemo(root.id)
    let changed = false
    const note = (session: SessionLike): void => {
      try {
        const count = handle.stateOf(session).tokens
        if (count > (seen.get(session.id) ?? 0)) { seen.set(session.id, count); changed = true }
      } catch { /* not a live session any more */ }
    }
    note(root)
    for (const agent of this.liveAgents(input.live)) {
      if (agent.session.id !== root.id && this.host.governing(agent.session)?.id === root.id) note(agent.session)
    }
    if (changed) {
      // Report the change, so the total does not fall after a restart (the core writes it with its other kept facts).
      try { this.host.keepTokens?.(root.id, Object.fromEntries(seen)) } catch (error) { this.host.logger.warn(`could not keep the token totals: ${String(error)}`) }
    }
    let total = 0
    for (const count of seen.values()) total += count
    return { activity: { tokens: total } }
  }

  private liveAgents(live: NowProviderInput['live']): AgentLike[] {
    try {
      const listed = this.ctx?.agents?.list?.() as AgentLike[] | undefined
      if (Array.isArray(listed)) return listed
    } catch { /* fall back to the run's tags */ }
    const ids = new Set([...live.team.live.map(tag => tag.agentId), ...live.team.history.map(segment => segment.agentId)])
    return [...ids].map(id => this.host.agentOf(id)).filter((agent): agent is AgentLike => agent !== undefined)
  }
}

/**
 * Apply the package: build the runtime, register through `registries`, and release everything
 * with the child context (a restart of the child applies the package again).
 */
export function apply(ctx: unknown, registries: Registries, deps: Partial<AgentsDeps> = {}): Promise<AgentsRuntime> {
  const runtime = new AgentsRuntime(ctx, registries, {
    fs: deps.fs ?? nodeAgentFs, now: deps.now ?? Date.now, git: deps.git === undefined ? hostGitOf(ctx, registries.host) : deps.git,
    ...deps.approvalView === undefined ? {} : { approvalView: deps.approvalView },
  })
  const scope = ctx as Any
  // A context that refuses the effect (an inactive one) lets the error out before anything is
  // registered: nothing would release the write scope, guard rule, tools and hooks (R3-12).
  if (typeof scope?.effect === 'function') scope.effect(() => () => runtime.dispose(), 'aidlc agents')
  return runtime.start().then(() => runtime)
}
