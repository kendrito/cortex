/**
 * The live agent tree (MASTER-PLAN A.3 "Live agent tree", A.4 `AgentNode`, FINAL-DESIGN 12.3), joined in
 * the client from data the browser already has: the parent's `subagentCatalog` gives the edges, each
 * child's own `agentActivity` gives its status and activity sentence, `tokenUsage`, `modelSelection` and
 * `subagentTiming` give the rest, and the root's `aidlc` projection gives the role tags. Nothing here
 * fetches: a child whose projections the client does not hold yet is reported in `missing`, and the
 * feed reads it once (the `prepareCatalog` pattern of #7932).
 *
 * Rules:
 * - A catalog row is a child unless it is `external` (another product's session) or its list row names a
 *   different parent. Fork-inherited rows never reach the catalog (#7039 on the host).
 * - A tag with no catalog row yet (the host tags a role agent the moment it starts it) is drawn under the
 *   root as `provisioning`, so it appears on the map at once.
 * - Activity text is throttled to one change per 250 ms per agent, latest wins (A.5 item 4, FINAL-DESIGN
 *   11 item 5); `dueAt` says when a held change is due.
 * - A node whose fields did not change keeps its object identity, and so does every unchanged children
 *   list, so an activity-only frame re-renders only that agent's row (D.1).
 * - At most 400 nodes and four levels below the root (the contract's caps; role agents cannot spawn).
 */

import { ACTIVITY_STATUSES, CAPS } from '../contract/index.js'
import type { AgentActivity, AgentNode, AgentTag, AidlcLive } from '../contract/index.js'
import type { ListState } from './ctx.js'

export const ACTIVITY_THROTTLE_MS = 250
export const MAX_TREE_DEPTH = 4
export const MAX_TREE_NODES = CAPS.live

type Current = NonNullable<AgentActivity['current']>
type Status = AgentNode['status']

export interface TreeMeta { running: boolean; modelLabel: string | null }

export interface TreeResult {
  tree: AgentNode | null
  /** When a throttled activity change is due (ms), or null. */
  dueAt: number | null
  /** Child sessions the client holds no projections for: read them once. */
  missing: string[]
}

interface CatalogRow { id: string; createdAt: number | null; mode: string; label: string | null }

const STATUS_SET: ReadonlySet<string> = new Set(ACTIVITY_STATUSES)

/** The activity value if it has the contract's shape (cheap guard; the host projection is trusted). */
export function readActivity(value: unknown): AgentActivity | null {
  if (typeof value !== 'object' || value === null) return null
  const a = value as Partial<AgentActivity>
  if (typeof a.status !== 'string' || !STATUS_SET.has(a.status)) return null
  const c = a.current
  if (c !== null && c !== undefined && (typeof c !== 'object' || typeof c.text !== 'string')) return null
  return a as AgentActivity
}

function readCatalog(value: unknown): CatalogRow[] {
  if (!Array.isArray(value)) return []
  const out: CatalogRow[] = []
  for (const e of value as unknown[]) {
    if (typeof e !== 'object' || e === null) continue
    const r = e as Record<string, unknown>
    if (typeof r.id !== 'string' || r.id === '') continue
    out.push({
      id: r.id, createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : null,
      mode: typeof r.mode === 'string' ? r.mode : 'unknown', label: typeof r.label === 'string' && r.label !== '' ? r.label : null,
    })
  }
  return out
}

function tokensOf(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0
  const u = value as Record<string, unknown>
  let n = 0
  for (const k of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    const x = u[k]
    if (typeof x === 'number' && Number.isFinite(x) && x > 0) n += x
  }
  return n
}

/** The model label as the composer shows it: the next selection, else the last one used. */
export function modelOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const m = value as { next?: { model?: unknown } | null; lastUsed?: { model?: unknown } | null }
  const pick = (s: { model?: unknown } | null | undefined): string | null => (s && typeof s.model === 'string' && s.model !== '' ? s.model : null)
  return pick(m.next) ?? pick(m.lastUsed)
}

function lastTurnCompleted(value: unknown): boolean | null {
  if (typeof value !== 'object' || value === null) return null
  const t = (value as { lastTurnCompleted?: unknown }).lastTurnCompleted
  return typeof t === 'boolean' ? t : null
}

const isoMs = (iso: string | null | undefined): number | null => {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

function cutCurrent(c: Current): Current {
  return c.text.length > CAPS.activity ? { ...c, text: c.text.slice(0, CAPS.activity - 1) + '…' } : c
}

const sameCurrent = (a: Current | null, b: Current | null): boolean =>
  a === b || (a !== null && b !== null && a.text === b.text && (a.tool ?? null) === (b.tool ?? null))

function sameNode(a: AgentNode, b: AgentNode): boolean {
  return a.id === b.id && a.parentId === b.parentId && a.depth === b.depth && a.label === b.label && a.status === b.status
    && a.activity === b.activity && a.recent === b.recent && a.steps === b.steps && a.toolCalls === b.toolCalls
    && a.tokens === b.tokens && a.model === b.model && a.startedAt === b.startedAt && a.endedAt === b.endedAt
    && a.lastError === b.lastError && a.tag === b.tag && a.children === b.children
}

const NO_CHILDREN: AgentNode[] = []
const NO_RECENT: AgentActivity['recent'] = []

function mapStatus(s: AgentActivity['status'], busyChildren: boolean): Status {
  switch (s) {
    case 'running': return 'running'
    case 'completed': return 'completed'
    case 'failed': return 'failed'
    case 'interrupted': return 'interrupted'
    default: return busyChildren ? 'waiting' : 'idle'
  }
}

const busy = (n: AgentNode): boolean => n.status === 'running' || n.status === 'provisioning' || n.status === 'waiting'

/**
 * Builds the tree for one root Session and remembers what it drew, so identity survives across builds and
 * the activity throttle holds per agent.
 */
export class TreeBuilder {
  private prev = new Map<string, AgentNode>()
  private prevChildren = new Map<string, AgentNode[]>()
  private shown = new Map<string, { cur: Current | null; at: number }>()
  private firstSeen = new Map<string, number>()

  constructor(private readonly rootId: string) {}

  build(list: ListState | null, live: AidlcLive | null, meta: TreeMeta, now: number): TreeResult {
    const byId = list?.byId ?? {}
    const rows = list?.projectionsBySession ?? {}
    const tags = new Map<string, AgentTag>()
    for (const t of live?.team.live ?? []) tags.set(t.agentId, t)
    const missing: string[] = []
    const seen = new Set<string>([this.rootId])
    let dueAt: number | null = null
    let count = 1
    const drawn = new Set<string>([this.rootId])

    const throttled = (id: string, raw: Current | null): Current | null => {
      const cur = raw === null ? null : cutCurrent(raw)
      const s = this.shown.get(id)
      if (s === undefined || sameCurrent(s.cur, cur)) {
        if (s === undefined) this.shown.set(id, { cur, at: now })
        return s === undefined ? cur : s.cur
      }
      if (now - s.at >= ACTIVITY_THROTTLE_MS) { this.shown.set(id, { cur, at: now }); return cur }
      const due = s.at + ACTIVITY_THROTTLE_MS
      dueAt = dueAt === null ? due : Math.min(dueAt, due)
      return s.cur
    }
    const first = (id: string, fallback: number | null): number => {
      let t = this.firstSeen.get(id)
      if (t === undefined) { t = fallback ?? now; this.firstSeen.set(id, t) }
      return t
    }
    const keep = (node: AgentNode): AgentNode => {
      const old = this.prev.get(node.id)
      const out = old !== undefined && sameNode(old, node) ? old : node
      next.set(node.id, out)
      return out
    }
    const keepChildren = (id: string, kids: AgentNode[]): AgentNode[] => {
      if (kids.length === 0) { nextChildren.set(id, NO_CHILDREN); return NO_CHILDREN }
      const old = this.prevChildren.get(id)
      const out = old !== undefined && old.length === kids.length && old.every((n, i) => n === kids[i]) ? old : kids
      nextChildren.set(id, out)
      return out
    }
    const next = new Map<string, AgentNode>()
    const nextChildren = new Map<string, AgentNode[]>()

    const childrenOf = (parentId: string, depth: number): AgentNode[] => {
      if (depth > MAX_TREE_DEPTH) return []
      const values = rows[parentId]?.values
      const out: AgentNode[] = []
      for (const entry of readCatalog(values?.subagentCatalog)) {
        if (entry.mode === 'external' || seen.has(entry.id) || count >= MAX_TREE_NODES) continue
        const summary = byId[entry.id]
        if (summary?.parentId !== undefined && summary.parentId !== parentId) continue
        seen.add(entry.id)
        count++
        out.push(childNode(entry, parentId, depth))
      }
      return out
    }

    const childNode = (entry: CatalogRow, parentId: string, depth: number): AgentNode => {
      const row = rows[entry.id]
      if (row === undefined || (row.state === 'idle' && Object.keys(row.values).length === 0)) missing.push(entry.id)
      const v = row?.values ?? {}
      const act = readActivity(v.agentActivity)
      const kids = childrenOf(entry.id, depth + 1)
      const summary = byId[entry.id]
      let status: Status
      if (act !== null) status = mapStatus(act.status, kids.some(busy))
      else if (summary?.running === true) status = 'running'
      else {
        const done = lastTurnCompleted(v.subagentTiming)
        status = done === true ? 'completed' : done === false ? 'failed' : summary !== undefined ? 'idle' : 'provisioning'
      }
      const tag = tags.get(entry.id) ?? null
      drawn.add(entry.id)
      const startedAt = act?.startedAt ?? first(entry.id, entry.createdAt)
      const ended = act?.endedAt ?? (status === 'completed' || status === 'failed' ? first(`end:${entry.id}`, null) : null)
      return keep({
        id: entry.id, parentId, depth, label: tag?.display ?? entry.label ?? summary?.displayTitle ?? entry.id, status,
        activity: throttled(entry.id, act?.current ?? null), recent: act?.recent ?? NO_RECENT,
        steps: act?.steps ?? 0, toolCalls: act?.toolCalls ?? 0, tokens: tokensOf(v.tokenUsage), model: modelOf(v.modelSelection),
        startedAt, endedAt: ended, lastError: act?.lastError ?? null, tag, children: keepChildren(entry.id, kids),
      })
    }

    const kids = childrenOf(this.rootId, 1)
    // tags the catalog does not show yet: the agent was just started; draw it at once
    for (const tag of live?.team.live ?? []) {
      if (drawn.has(tag.agentId) || seen.has(tag.agentId) || count >= MAX_TREE_NODES) continue
      seen.add(tag.agentId)
      count++
      const history = live?.team.history ?? []
      let seg: (typeof history)[number] | undefined
      for (let i = history.length - 1; i >= 0; i--) if (history[i]!.agentId === tag.agentId && history[i]!.to === null) { seg = history[i]; break }
      kids.push(keep({
        id: tag.agentId, parentId: this.rootId, depth: 1, label: tag.display, status: 'provisioning',
        activity: throttled(tag.agentId, null), recent: NO_RECENT, steps: 0, toolCalls: 0, tokens: 0, model: null,
        startedAt: first(tag.agentId, isoMs(seg?.from)), endedAt: null, lastError: null, tag, children: keepChildren(tag.agentId, []),
      }))
    }

    const rootValues = rows[this.rootId]?.values ?? {}
    const act = readActivity(rootValues.agentActivity)
    const anyBusy = kids.some(busy)
    let status: Status
    if (act !== null) status = mapStatus(act.status, anyBusy)
    else status = meta.running ? 'running' : anyBusy ? 'waiting' : 'idle'
    const run = live?.run ?? null
    const root = keep({
      id: this.rootId, parentId: null, depth: 0, label: 'Orchestrator', status,
      activity: throttled(this.rootId, act?.current ?? null), recent: act?.recent ?? NO_RECENT,
      steps: act?.steps ?? 0, toolCalls: act?.toolCalls ?? 0, tokens: tokensOf(rootValues.tokenUsage),
      model: meta.modelLabel ?? modelOf(rootValues.modelSelection),
      startedAt: act?.startedAt ?? first(this.rootId, isoMs(run?.started_at)),
      endedAt: act?.endedAt ?? (run !== null && run.state === 'finished' ? isoMs(run.ended_at) : null),
      lastError: act?.lastError ?? null, tag: null, children: keepChildren(this.rootId, kids),
    })

    this.prev = next
    this.prevChildren = nextChildren
    for (const id of [...this.shown.keys()]) if (!next.has(id)) this.shown.delete(id)
    for (const id of [...this.firstSeen.keys()]) if (!next.has(id.startsWith('end:') ? id.slice(4) : id)) this.firstSeen.delete(id)
    return { tree: root, dueAt, missing }
  }
}
