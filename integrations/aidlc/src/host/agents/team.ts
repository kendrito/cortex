/**
 * Role tags and the team history (MASTER-PLAN A.3 "Live agent tree", A.4 `AgentTag`,
 * `plugin:aidlc/agent`). The root's `aidlc` projection folds the records this module appends into
 * `team.live` (tags by child id), `team.history` (segments, capped at 300 by the fold) and
 * `team.edges` (spawn and handoff edges); the pane joins them with the catalog and each child's
 * `agentActivity`.
 *
 *   spawn     the orchestrator delegates with `subagent` (or `subagent_fork`); the call's
 *             description names the role and the task ("python-developer: Task 42 ..."); when the
 *             parent's `subagent/catalog` record for a child carries that description as its
 *             label, the child is tagged at once (role, display name, glyph, station `task:N`,
 *             the role's gate): the delegation is taken inside that record's commit and the tag
 *             is appended a microtask later, once the commit has returned (an append to a
 *             session that is publishing throws). Children no root call started (the campaign engine's role agents,
 *             workflow members) are not tagged at spawn: A13 tags its own, the rest are staff
 *   open      an untagged child of the governing root that opens or writes task N (aidlc_task,
 *             aidlc_task_write) is tagged at `task:N` then: the role its catalog label names or
 *             hints (what the workflow called it), else the developer. Workflow members open their
 *             task this way, so the pane seats them on it instead of in the staff lane. Not while
 *             a campaign runs (its agents are A13's)
 *   retry     a tag at a station where the same role failed since its last success gets the next
 *             attempt number and `retryOf` the newest failed agent, so the pane keeps its seat
 *   handoff   `aidlc_handoff` by one agent: an agent already at that task gets a `handoff` record;
 *             otherwise the next agent tagged there carries `handoffFrom`
 *   move      a tagged agent that sets another task in progress moves its station there
 *   moved     a segment closed as `moved` (a station change, or an end that is not a failure) is
 *             neither a failure nor a success: attempt counts skip it
 *   end       the child's turn ends: done (completed) or failed (error, max-tokens, blocked,
 *             aborted, interrupted); a later turn of the same child (a continued conversation)
 *             tags it again with the same identity
 *   restart   when the root's agent is created (again), a live tag whose agent is gone is ended
 *             as failed: an in-flight child does not survive a restart (A.3 step 8)
 *   fork      a forked root (a seeded session that is not a child) inherits the original's tags
 *             with its records. Those agents work on in the original, where their turns end, so
 *             the fork ends each as `moved` on its first open: no failure, no attempt counted, no
 *             lane that starts forever. The same holds for any live tag whose agent is alive but
 *             not below this root
 *
 * A session counts as a child only when `origin === 'subagent'` and it names a parent (B19,
 * #7039): a fork is its own session. Campaign role tags (`campaign-*`) are A13's and never
 * touched here.
 */

import type { AgentSegment, AgentTag, AidlcLive, AidlcRecords } from '../../contract/index.js'
import { descendsFrom } from '../internal.js'
import type { AgentLike, SessionLike } from '../internal.js'
import { generalRole, readDelegation } from './roles.js'

/** The host face this module uses (a subset of `AidlcHost`). */
export interface TeamHost {
  append(session: SessionLike, type: 'plugin:aidlc/agent', data: AidlcRecords['plugin:aidlc/agent']): boolean
  liveOf(session: SessionLike): AidlcLive
  agentOf(sessionId: string): AgentLike | undefined
  isActive(session: SessionLike): boolean
  isChild(session: SessionLike): boolean
  governing(session: SessionLike): SessionLike | undefined
  /** Does the governing workspace know this task id (true when the task list is not read yet)? */
  knownTask(root: SessionLike, id: number): boolean
}

export const DELEGATION_TOOLS: ReadonlySet<string> = new Set(['subagent', 'subagent_fork'])
const PENDING_CAP = 50
const PENDING_TTL_MS = 30 * 60_000
const LABELS_CAP = 500

interface Pending { description: string; prompt: string; at: number }

/** A catalogued child matched to the delegation that started it, waiting for its tag. */
export interface CatalogMatch { childId: string; role: string; station: string | null }

const isCampaign = (role: string): boolean => role.startsWith('campaign-')

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null) return raw as Record<string, unknown>
  if (typeof raw !== 'string') return {}
  try { const value: unknown = JSON.parse(raw); return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {} } catch { return {} }
}

export class TeamTracker {
  /** Delegations of a root not matched to a child yet, oldest first. */
  private readonly pending = new Map<string, Pending[]>()
  /** Handoffs waiting for the next agent at a task, per root: task id -> agent id. */
  private readonly handoffs = new Map<string, Map<number, string>>()
  /** The last tag this module gave each agent (a continued child is tagged with it again). */
  private readonly tags = new Map<string, AgentTag>()
  /** Children matched to a delegation whose tag is not appended yet (deferred past the commit). */
  private readonly matched = new Set<string>()
  /** Catalog labels of children no delegation started (workflow members), oldest first. */
  private readonly labels = new Map<string, string>()
  /** The root each agent was tagged under by this module in this process (a fork tells its own lost workers from inherited ones). */
  private readonly owners = new Map<string, string>()

  constructor(private readonly host: TeamHost, private readonly now: () => number = Date.now) {}

  /** The last tag this module gave an agent (kept after its tag ended), or undefined. */
  lastTag(agentId: string): AgentTag | undefined {
    return this.tags.get(agentId)
  }

  /** The live tag of an agent in its governing run, or undefined. */
  liveTag(root: SessionLike, agentId: string): AgentTag | undefined {
    return this.host.liveOf(root).team.live.find(tag => tag.agentId === agentId)
  }

  /** A root's tool call: remember a delegation's description and prompt until its child shows up. */
  onRootToolCall(root: SessionLike, data: Record<string, unknown>): void {
    if (!DELEGATION_TOOLS.has(text(data.name)) || !this.host.isActive(root) || this.host.isChild(root)) return
    const args = parse(data.arguments)
    const description = text(args.description).trim()
    if (description === '') return
    const now = this.now()
    const list = (this.pending.get(root.id) ?? []).filter(item => now - item.at < PENDING_TTL_MS)
    list.push({ description, prompt: text(args.prompt), at: now })
    this.pending.set(root.id, list.slice(-PENDING_CAP))
  }

  /**
   * A `subagent/catalog` record on a root: tag the child its matching delegation started. Never
   * call this inside the root's own commit (an append to a session that is publishing throws);
   * the entry calls `matchCatalog` there and `tagMatched` a microtask later.
   */
  onCatalog(root: SessionLike, data: Record<string, unknown>): AgentTag | undefined {
    const match = this.matchCatalog(root, data)
    return match === undefined ? undefined : this.tagMatched(root, match)
  }

  /**
   * The synchronous half of `onCatalog`, safe inside the root's commit (appends nothing): find
   * and take the delegation that started the catalogued child and read its role and station.
   * A child already tagged, or already matched and waiting for its tag, takes no delegation.
   */
  matchCatalog(root: SessionLike, data: Record<string, unknown>): CatalogMatch | undefined {
    const childId = text(data.childId)
    const label = text(data.label).trim()
    if (childId === '' || label === '' || data.mode === 'external' || !this.host.isActive(root)) return undefined
    if (this.matched.has(childId) || this.liveTag(root, childId) !== undefined) return undefined
    const list = this.pending.get(root.id)
    const index = list?.findIndex(item => item.description === label) ?? -1
    if (list === undefined || index < 0) {
      // No delegation of the root started it: keep its label for the tag it gets when it opens a task.
      this.labels.delete(childId)
      this.labels.set(childId, label.slice(0, 300))
      if (this.labels.size > LABELS_CAP) {
        const oldest = this.labels.keys().next().value
        if (oldest !== undefined) this.labels.delete(oldest)
      }
      return undefined
    }
    const [match] = list.splice(index, 1)
    if (list.length === 0) this.pending.delete(root.id)
    const delegation = readDelegation(match!.description, match!.prompt, id => this.host.knownTask(root, id))
    this.matched.add(childId)
    return { childId, role: delegation.role, station: delegation.station }
  }

  /**
   * The deferred half of `onCatalog` (after the root's commit has returned): append the tag,
   * unless the root left AIDLC or the child was tagged meanwhile.
   */
  tagMatched(root: SessionLike, match: CatalogMatch): AgentTag | undefined {
    this.matched.delete(match.childId)
    if (!this.host.isActive(root) || this.liveTag(root, match.childId) !== undefined) return undefined
    return this.tag(root, match.childId, match.role, match.station)
  }

  /** Build and append a tag for a new agent at a station, with its attempt, retry and handoff. */
  tag(root: SessionLike, agentId: string, roleId: string, station: string | null): AgentTag | undefined {
    const role = generalRole(roleId)
    if (role === undefined) return undefined
    const live = this.host.liveOf(root)
    const retry = station === null ? { attempt: 1, retryOf: null } : retryOf(live.team.history, roleId, station, live.team.live)
    const taskId = station !== null && station.startsWith('task:') ? Number(station.slice(5)) : null
    const waiting = taskId !== null ? this.handoffs.get(root.id)?.get(taskId) : undefined
    const handoffFrom = waiting !== undefined && waiting !== agentId ? waiting : null
    if (handoffFrom !== null) this.handoffs.get(root.id)?.delete(taskId!)
    const tag: AgentTag = {
      agentId, role: role.id, display: role.display, glyph: role.glyph, station,
      gate: station === null ? null : role.gate, attempt: retry.attempt, retryOf: retry.retryOf, handoffFrom, unit: null,
    }
    if (!this.host.append(root, 'plugin:aidlc/agent', { op: 'tag', agentId, tag })) return undefined
    this.remember(tag, root.id)
    return tag
  }

  private remember(tag: AgentTag, rootId?: string): void {
    this.tags.delete(tag.agentId)
    this.tags.set(tag.agentId, tag)
    if (rootId !== undefined) this.owners.set(tag.agentId, rootId)
    if (this.tags.size > 2_000) {
      const oldest = this.tags.keys().next().value
      if (oldest !== undefined) { this.tags.delete(oldest); this.owners.delete(oldest) }
    }
  }

  /** A child's turn started: a child this module tagged before and whose tag ended is tagged again. */
  onChildTurnStart(child: SessionLike): void {
    if (!this.host.isChild(child)) return
    const root = this.host.governing(child)
    if (root === undefined || root.id === child.id || this.liveTag(root, child.id) !== undefined) return
    const known = this.tags.get(child.id) ?? fromHistory(this.host.liveOf(root).team.history, child.id)
    if (known === undefined || isCampaign(known.role) || generalRole(known.role) === undefined) return
    const tag: AgentTag = { ...known, handoffFrom: null }
    if (this.host.append(root, 'plugin:aidlc/agent', { op: 'tag', agentId: child.id, tag })) this.remember(tag, root.id)
  }

  /** A child's turn ended: its live tag ends with the turn's outcome. */
  onChildTurnEnd(child: SessionLike, reason: unknown): void {
    if (!this.host.isChild(child)) return
    const root = this.host.governing(child)
    if (root === undefined || root.id === child.id) return
    const tag = this.liveTag(root, child.id)
    if (tag === undefined || isCampaign(tag.role)) return
    const kind = typeof reason === 'object' && reason !== null ? (reason as { kind?: unknown }).kind : undefined
    if (kind === 'forked') return
    this.host.append(root, 'plugin:aidlc/agent', { op: 'end', agentId: child.id, outcome: kind === 'completed' ? 'done' : 'failed' })
  }

  /** An agent wrote the handoff of a task: the agent working there next is told where it came from. */
  onHandoff(root: SessionLike, fromId: string, taskId: number): void {
    if (fromId === root.id) return
    const station = `task:${String(taskId)}`
    const receivers = this.host.liveOf(root).team.live.filter(tag => tag.station === station && tag.agentId !== fromId && !isCampaign(tag.role))
    const receiver = receivers[receivers.length - 1]
    if (receiver !== undefined) {
      if (receiver.handoffFrom !== fromId) this.host.append(root, 'plugin:aidlc/agent', { op: 'handoff', agentId: receiver.agentId, from: fromId })
      return
    }
    let map = this.handoffs.get(root.id)
    if (map === undefined) { map = new Map(); this.handoffs.set(root.id, map) }
    map.set(taskId, fromId)
  }

  /**
   * An agent opened or wrote task `taskId` (aidlc_task, aidlc_task_write). An untagged child of
   * this governing root (a workflow member, or a child whose delegation did not match) is tagged
   * at `task:N`: the role it had before, else the role its catalog label names or hints, else the
   * developer. The root, tagged agents, campaign runs and agents of another root are left alone.
   */
  onTaskOpened(root: SessionLike, agentId: string, taskId: number): AgentTag | undefined {
    if (agentId === root.id || !Number.isSafeInteger(taskId) || taskId < 1) return undefined
    if (!this.host.isActive(root) || this.host.isChild(root)) return undefined
    if (this.matched.has(agentId) || this.liveTag(root, agentId) !== undefined) return undefined
    const live = this.host.liveOf(root)
    if (live.campaign !== null) return undefined
    const agent = this.host.agentOf(agentId)
    if (agent === undefined || !descendsFrom(this.host, agent.session, root.id)) return undefined
    const known = this.tags.get(agentId)
    if (known !== undefined && isCampaign(known.role)) return undefined
    const role = known !== undefined && generalRole(known.role) !== undefined
      ? known.role
      : readDelegation(this.labels.get(agentId) ?? '', '', () => false).role
    return this.tag(root, agentId, role, `task:${String(taskId)}`)
  }

  /** A tagged agent set a task in progress: its station moves there when it was elsewhere. */
  onTaskClaimed(root: SessionLike, agentId: string, taskId: number): void {
    const tag = this.liveTag(root, agentId)
    const station = `task:${String(taskId)}`
    if (tag === undefined || isCampaign(tag.role) || tag.station === station) return
    if (this.host.append(root, 'plugin:aidlc/agent', { op: 'move', agentId, to: station })) this.remember({ ...tag, station })
  }

  /**
   * The root's agent was created (restart, reload, or a fork's first open): end every live
   * non-campaign tag whose agent is gone or does not descend from this root.
   *   - `failed`: the agent is gone and it was this root's own worker (an in-flight child does not
   *     survive a restart; the next agent of that role there is a retry);
   *   - `moved`: the agent is alive but below another root, or this root is a fork (a seeded
   *     session that is not a child) and the tag came with the original's records. Those agents
   *     work on in the original, where their turns end; in the fork they are no failure and no
   *     attempt. A fork's worker this module tagged itself in this process and that is gone now
   *     is still `failed`.
   */
  reconcile(root: SessionLike): number {
    if (!this.host.isActive(root)) return 0
    const fork = root.header.isSeeded === true && !this.host.isChild(root)
    let ended = 0
    for (const tag of this.host.liveOf(root).team.live) {
      if (isCampaign(tag.role)) continue
      const agent = this.host.agentOf(tag.agentId)
      if (agent !== undefined && descendsFrom(this.host, agent.session, root.id)) continue
      const outcome = agent !== undefined || (fork && this.owners.get(tag.agentId) !== root.id) ? 'moved' : 'failed'
      if (this.host.append(root, 'plugin:aidlc/agent', { op: 'end', agentId: tag.agentId, outcome })) ended++
    }
    return ended
  }

  /** Forget a root's pending delegations (its turn ended: a delegation not matched by now never will be). */
  forgetRoot(rootId: string): void {
    this.pending.delete(rootId)
  }

  /** A root session is gone: forget its pending delegations and the handoffs that waited for a next agent there (R3-11). */
  forgetSession(rootId: string): void {
    this.pending.delete(rootId)
    this.handoffs.delete(rootId)
  }
}

/**
 * The attempt of a new agent of `role` at `station`: one more than the failures of that role
 * there since its last success, with `retryOf` the newest failed agent. A parallel agent of the
 * same role already live there is a sibling, not a retry. Segments closed `moved` (a station
 * change, or a tag ended without a failure) and open `running` ones count as neither.
 */
export function retryOf(history: readonly AgentSegment[], role: string, station: string, live: readonly AgentTag[]): { attempt: number; retryOf: string | null } {
  if (live.some(tag => tag.role === role && tag.station === station)) return { attempt: 1, retryOf: null }
  let failures = 0
  let last: string | null = null
  for (const segment of history) {
    if (segment.role !== role || segment.station !== station) continue
    if (segment.outcome === 'done') { failures = 0; last = null } else if (segment.outcome === 'failed') { failures++; last = segment.agentId }
  }
  return failures === 0 ? { attempt: 1, retryOf: null } : { attempt: failures + 1, retryOf: last }
}

/** An agent's identity from its newest history segment (after a restart this module's memory is empty). */
function fromHistory(history: readonly AgentSegment[], agentId: string): AgentTag | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const segment = history[i]!
    if (segment.agentId !== agentId) continue
    const role = generalRole(segment.role)
    if (role === undefined) return undefined
    // Only failures count (a `moved` or `done` segment is no failed attempt).
    const attempt = 1 + history.slice(0, i).filter(s => s.role === segment.role && s.station === segment.station && s.outcome === 'failed' && s.agentId !== agentId).length
    return {
      agentId, role: role.id, display: segment.display, glyph: role.glyph, station: segment.station,
      gate: segment.station === null ? null : role.gate, attempt, retryOf: segment.retryOf, handoffFrom: null, unit: null,
    }
  }
  return undefined
}
