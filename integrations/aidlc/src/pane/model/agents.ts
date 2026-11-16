/**
 * The agents the pane draws: the live agent tree (A.4 AgentNode) joined with the snapshot's tags,
 * mapped to the pane's agent states (4.4), with the mockup's folding rules (tickModel), the 250 ms
 * activity throttle per agent (shownAct), the "from ..." handoff tag for two snapshot revisions
 * (whoHTML) and the orchestrator line that never names a finished agent (orchAct, 11.11).
 */

import { ROOT_AGENT } from '../../contract/index.js'
import type { AgentNode, AgentSegment, AgentTag, AidlcSnapshot, PaneInput } from '../../contract/index.js'
import { AGENT_WORD, LANES, ORCH_ACTIVITY, type AgentState } from './copy.js'
import { cap, fmtDur, toMs } from './format.js'
import type { AgentRowView, OrchView, Tone } from './types.js'
import { parseStation, roleGlyph, roleName } from './vocab.js'
import type { AgentGlyph } from '../../contract/index.js'

/**
 * Finished agents linger for 20 s (6.3 rule 4); failed ones until their retry speaks, at most 60 s.
 * These are the product's windows; a source on another time base passes its own through
 * `PaneUi.lingerMs` / `failedLingerMs` (a non-finite value: the source folds, see collectAgents).
 */
const LINGER_MS = 20000
const FAILED_LINGER_MS = 60000
export const ACTIVITY_THROTTLE_MS = 250
/** The "from ..." tag shows for two snapshot revisions after a handoff (4.4). */
export const HANDOFF_REVS = 2

export interface AgentInfo {
  id: string; parentId: string | null; depth: number
  role: string; name: string; glyph: AgentGlyph
  station: string | null; stationKey: string | null
  status: AgentState; attempt: number
  retryOf: string | null; handoffFrom: string | null
  startedAt: number; endedAt: number | null
  tokens: number; model: string | null
  recent: { text: string; at: number }[]
  lastError: string | null
  rawActivity: string; activity: string
  visible: boolean; lingering: boolean
  interrupted: boolean                      // the tree says interrupted (its state reads Paused)
  from: string | null                       // "from Test author" while the handoff tag shows
  tag: AgentTag | null
}

/** Map an AgentNode status to the pane's agent state. */
export function agentState(n: Pick<AgentNode, 'status' | 'endedAt'>, paused: boolean): AgentState {
  let s: AgentState
  switch (n.status) {
    case 'provisioning': s = 'provisioning'; break
    case 'running': s = 'running'; break
    case 'waiting': s = 'waiting'; break
    case 'completed': s = 'done'; break
    case 'failed': s = 'failed'; break
    case 'interrupted': s = 'paused'; break
    case 'idle': s = n.endedAt != null ? 'done' : 'waiting'; break
    default: s = 'done'
  }
  if (paused && (s === 'running' || s === 'provisioning' || s === 'waiting')) s = 'paused'
  return s
}

/** "s:42" or "s:poly": the layout key of a station id. */
function stationKeyOf(station: string | null): string | null {
  const s = parseStation(station)
  if (!s) return null
  return 's:' + String(s.id)
}

/** Every descendant of the root, depth first in tree order. */
function descendants(root: AgentNode | null): AgentNode[] {
  if (!root) return []
  const out: AgentNode[] = []
  const walk = (n: AgentNode) => { for (const c of n.children) { out.push(c); walk(c) } }
  walk(root)
  return out
}

/** Each agent's history segments, oldest first (one pass over the history). */
export function segmentsByAgent(history: readonly AgentSegment[]): Map<string, AgentSegment[]> {
  const out = new Map<string, AgentSegment[]>()
  for (const h of history) {
    let list = out.get(h.agentId)
    if (!list) { list = []; out.set(h.agentId, list) }
    list.push(h)
  }
  return out
}

/** The spawner a segment list names (its first segment's parent), or null for the orchestrator. */
function parentOf(own: readonly AgentSegment[]): string | null {
  const p = own[0]?.parent ?? null
  return p == null || p === ROOT_AGENT ? null : p
}

/**
 * Without a live tree (a source that only has the snapshot), agents come from the tags and the
 * history: every live tag, plus every agent that is only in the history because it ended (the
 * contract fold drops the tag on 'end'). An ended agent's status comes from its last segment's
 * outcome and its end from that segment's `to`; the folding rules then decide whether it still
 * lingers or is folded into its task's "n done".
 */
function nodesFromSnapshot(snapshot: AidlcSnapshot | null, segs: ReadonlyMap<string, AgentSegment[]>, left: Set<string>): AgentNode[] {
  if (!snapshot) return []
  const out: AgentNode[] = []
  const seen = new Set<string>()
  for (const tag of snapshot.team.live) {
    if (seen.has(tag.agentId)) continue
    seen.add(tag.agentId)
    out.push(historyNode(tag.agentId, tag, tag.display, segs.get(tag.agentId) ?? [], snapshot, false))
  }
  historyOnly(snapshot, segs, seen, left, out)
  return out
}

/**
 * A node made from an agent's history segments (status from the last segment's outcome, end from
 * its `to`). `gone`: the source no longer holds the agent (no tag, or not in the tree), so an open
 * segment counts as ended where it started.
 */
function historyNode(id: string, tag: AgentTag | null, label: string, own: readonly AgentSegment[], snapshot: AidlcSnapshot, gone: boolean): AgentNode {
  const open = own.some(h => h.to == null)
  const tail = own[own.length - 1]
  const startedAt = toMs(own[0]?.from) ?? toMs(snapshot.at) ?? 0
  const endedAt = open && !gone ? null : toMs(tail?.to) ?? toMs(tail?.from) ?? null
  const status: AgentNode['status'] = (open && !gone) || !tail ? 'running' : tail.outcome === 'failed' ? 'failed' : 'completed'
  const parentId = parentOf(own)
  return {
    id, parentId, depth: parentId ? 2 : 1, label, status, activity: null, recent: [], steps: 0, toolCalls: 0, tokens: 0,
    model: null, startedAt, endedAt, lastError: null, tag, children: [],
  }
}

/** Every agent that is only in the history (its tag is gone): added as ended and marked in `left`. */
function historyOnly(snapshot: AidlcSnapshot, segs: ReadonlyMap<string, AgentSegment[]>, seen: Set<string>, left: Set<string>, out: AgentNode[]): void {
  for (const [id, own] of segs) {
    if (seen.has(id) || id === ROOT_AGENT) continue
    seen.add(id)
    left.add(id)
    out.push(historyNode(id, null, own[own.length - 1]!.display, own, snapshot, true))
  }
}

/** Events less than this apart belong to one step (a host stamps the events of one step a few ms apart). */
const STEP_GAP_MS = 1000

/**
 * How many steps lie after a handoff, judged from the snapshot's own times (the first paint has no
 * revision count): the event times, grouped into steps (a step starts where an event comes at least
 * STEP_GAP_MS after the step's first event), from the edge's step to the snapshot's. The mockup
 * shows the handoff for the step it happened and the next.
 */
export function stepsSince(snapshot: AidlcSnapshot, at: number, sorted: readonly number[]): number {
  const end = toMs(snapshot.at) ?? at
  let idx = -1, start = -Infinity, edgeIdx = -1, endIdx = -1
  for (const t of sorted) {
    if (t - start >= STEP_GAP_MS) { idx++; start = t }
    if (t <= at) edgeIdx = idx
    if (t <= end) endIdx = idx
  }
  return Math.max(0, endIdx - edgeIdx)
}

/**
 * Distinct event times of a snapshot and the live tree in ascending order, for stepsSince (made
 * once, only when a first paint needs it). The tree's activity times count too: a step that only
 * changes what agents are doing leaves no time in the snapshot, but it is a step (mockup r.step).
 */
export function eventTimes(snapshot: AidlcSnapshot, tree: AgentNode | null): number[] {
  const set = new Set<number>()
  const add = (v: string | null | undefined) => { const t = toMs(v); if (t != null) set.add(t) }
  const addMs = (t: number | null | undefined) => { if (typeof t === 'number' && Number.isFinite(t)) set.add(t) }
  add(snapshot.at)
  add(snapshot.now?.at)
  for (const h of snapshot.team.history) { add(h.from); add(h.to) }
  for (const e of snapshot.team.edges) add(e.at)
  for (const t of snapshot.tasks ?? []) for (const g of t.gates) { add(g.as_of); for (const p of g.previous) add(p.at) }
  if (tree) {
    const walk = (n: AgentNode) => {
      addMs(n.activity?.since)
      for (const r of n.recent) addMs(r.at)
      for (const ch of n.children) walk(ch)
    }
    walk(tree)
  }
  return [...set].sort((a, b) => a - b)
}

export interface AgentContext {
  input: PaneInput
  now: number
  tick: number                                        // the 1 Hz clock
  paused: boolean
  taskComplete: (id: number) => boolean
  forcedFold: ReadonlySet<string>
  shown: ReadonlyMap<string, { text: string; at: number }>
  stationSeen: ReadonlyMap<string, { station: string | null; since: number }>
  handoffSeen: ReadonlyMap<string, { from: string; rev: number }>
  firstRun: boolean
  /** segmentsByAgent of the snapshot's history, when the caller keeps it between derives (D.1). */
  segs?: ReadonlyMap<string, AgentSegment[]>
  /** Linger windows (PaneUi.lingerMs / failedLingerMs); default 20 s and 60 s. Non-finite: the source folds. */
  lingerMs?: number
  failedLingerMs?: number
  /** Wall time for the activity throttle (the mockup's real-time clock); default `now`. */
  wall?: number
  /** A replayed fast-forward step (mockup `instant`): every activity text shows at once. */
  instant?: boolean
  /**
   * When the pane last saw the run go on after a pause (or first saw it not paused), on the `now`
   * clock; null or absent: never. An interrupted agent that ended before it was stopped by an
   * earlier pause or restart (see `earlierPause`).
   */
  resumedAt?: number | null
}

export interface AgentResult {
  agents: AgentInfo[]                                  // every agent, spawn order
  root: AgentNode | null
  shown: Map<string, { text: string; at: number }>
  stationSeen: Map<string, { station: string | null; since: number }>
  handoffSeen: Map<string, { from: string; rev: number }>
  wakeAt: number | null                                // on the pane clock (folds)
  wallWakeAt: number | null                            // on the wall clock (the activity throttle)
}

/** Spawn order; agents started at the same time keep the source's order (tree children, tags), as the mockup's list does. */
const bySpawn = (a: AgentInfo, b: AgentInfo) => a.startedAt - b.startedAt

export function collectAgents(ctx: AgentContext): AgentResult {
  const { input, now } = ctx
  const snap = input.snapshot
  const tags = new Map((snap?.team.live ?? []).map(t => [t.agentId, t]))
  const registry = snap?.team.registry ?? []
  const segs = ctx.segs ?? segmentsByAgent(snap?.team.history ?? [])
  // The tree is authoritative: an agent it no longer holds has gone without a count (a host keeps
  // the ended agents it counts, completed or failed with their end). Without a tree, agents only in
  // the history are ended agents (`left`): they linger by their history end, then fold and count.
  const left = new Set<string>()
  const lingerMs = ctx.lingerMs ?? LINGER_MS
  const nodes = input.tree ? descendants(input.tree) : nodesFromSnapshot(snap, segs, left)
  // A source that folds (non-finite window) drops a folded agent from its tree and keeps its newest
  // history segment: that agent has folded and counts (invisible, in its task's "n done").
  if (input.tree && snap && !Number.isFinite(lingerMs)) historyOnly(snap, segs, new Set([input.tree.id, ...nodes.map(n => n.id)]), left, nodes)
  const failedMs = ctx.failedLingerMs ?? FAILED_LINGER_MS
  let times: number[] | null = null
  const rev = snap?.rev ?? 0
  const shown = new Map<string, { text: string; at: number }>()
  const stationSeen = new Map<string, { station: string | null; since: number }>()
  const handoffSeen = new Map<string, { from: string; rev: number }>()
  let wakeAt: number | null = null
  const wake = (t: number) => { if (t > now && (wakeAt == null || t < wakeAt)) wakeAt = t }
  const wall = ctx.wall ?? now
  let wallWakeAt: number | null = null
  const wallWake = (t: number) => { if (t > wall && (wallWakeAt == null || t < wallWakeAt)) wallWakeAt = t }

  // The newest start of any agent of the run (tree, tags and history), the orchestrator's included,
  // made once and only when a paused run has an interrupted agent (`earlierPause`).
  let newestStart: number | null = null
  const startedAfter = (end: number): boolean => {
    if (newestStart == null) {
      let t = input.tree?.startedAt ?? -Infinity
      for (const n of nodes) if (n.startedAt > t) t = n.startedAt
      for (const h of snap?.team.history ?? []) { const f = toMs(h.from); if (f != null && f > t) t = f }
      newestStart = t
    }
    return newestStart > end
  }
  /**
   * An interrupted agent stopped by an EARLIER pause or restart: it ended before the pane last saw
   * the run go on (`resumedAt`), or another agent of the run started after it ended (the run went on
   * after it). Such an agent folds and counts as it did while the run was going (L3-aw1: the
   * restart-1 Developer read Paused again at restart 2); only agents in flight at the current pause
   * read Paused (mockup: pausing turns only running agents into paused).
   */
  const earlierPause = (a: AgentInfo): boolean => {
    if (!a.interrupted || a.endedAt == null) return false
    if (!ctx.paused) return true
    if (ctx.resumedAt != null && a.endedAt < ctx.resumedAt) return true
    return startedAfter(a.endedAt)
  }

  const infos: AgentInfo[] = nodes.map(n => {
    const tag = n.tag ?? tags.get(n.id) ?? null
    // An ended agent has no tag any more: its role, name, station and retry link come from its
    // newest history segment, so it lingers in its own lane and is counted in its task's "n done".
    const own = tag ? undefined : segs.get(n.id)
    const seg = own ? own[own.length - 1]! : null
    const role = tag?.role ?? seg?.role ?? n.label
    const name = roleName(role, tag?.display ?? seg?.display ?? null, registry)
    const status = agentState(n, ctx.paused)
    const station = tag ? tag.station : seg?.station ?? null
    // Attempt: the tag's, else one more than the failures before the newest segment (a failed
    // newest segment is that attempt itself, the same count the activity list uses).
    const attempt = tag ? Math.max(1, tag.attempt) : own ? 1 + own.slice(0, -1).filter(h => h.outcome === 'failed').length : 1
    const recent = n.recent.slice().sort((x, y) => y.at - x.at)
    const lastRecent = recent[0]?.text ?? ''
    const raw = n.activity?.text ?? lastRecent
    return {
      id: n.id, parentId: n.parentId, depth: n.depth, role, name, glyph: roleGlyph(role, tag?.glyph ?? null),
      station, stationKey: stationKeyOf(station), status, attempt,
      retryOf: tag?.retryOf ?? seg?.retryOf ?? null, handoffFrom: tag?.handoffFrom ?? null,
      startedAt: n.startedAt, endedAt: n.endedAt, tokens: n.tokens, model: n.model, recent,
      lastError: n.lastError, rawActivity: raw, activity: raw, visible: true, lingering: false, interrupted: n.status === 'interrupted', from: null, tag,
    }
  })
  const byId = new Map(infos.map(a => [a.id, a]))
  // Failed agents whose retry has spoken (one pass instead of a scan per failed agent).
  const retried = new Set<string>()
  for (const b of infos) if (b.retryOf != null && b.retryOf !== b.id && b.rawActivity !== '') retried.add(b.retryOf)

  for (const a of infos) {
    // Station arrival time (for the 2 s re-seat debounce).
    const seen = ctx.stationSeen.get(a.id)
    stationSeen.set(a.id, seen && seen.station === a.station ? seen : { station: a.station, since: ctx.firstRun ? 0 : now })
    // Folding (6.3 rule 4): done agents linger 20 s or until their task completes; failed ones until a retry speaks, at most 60 s.
    const st = parseStation(a.station)
    const onComplete = st?.kind === 'task' && ctx.taskComplete(st.id)
    // Non-finite windows never fold by time: an agent the source holds lingers until the source
    // drops it; without a tree, one only in the history has folded (and counts).
    if (ctx.forcedFold.has(a.id) || onComplete) a.visible = false
    else if (a.status === 'done' || earlierPause(a)) {
      // An interrupted agent of a run that is no longer paused, or one an earlier pause or restart
      // stopped, folds like a finished one.
      const end = a.endedAt ?? now
      const finite = Number.isFinite(lingerMs)
      a.visible = finite ? now - end <= lingerMs : !left.has(a.id)
      a.lingering = a.visible
      if (a.visible && finite) wake(end + lingerMs + 1)
    } else if (a.status === 'failed') {
      const end = a.endedAt ?? now
      const finite = Number.isFinite(failedMs)
      a.visible = !retried.has(a.id) && (finite ? now - end <= failedMs : !left.has(a.id))
      a.lingering = a.visible
      if (a.visible && finite) wake(end + failedMs + 1)
    }
    // Activity text (mockup shownAct): a status word (Paused; Starting before the first sentence)
    // shows at once and leaves the throttle as it was; a sentence changes at most once per 250 ms of
    // wall time. A first sight (or a replayed step, mockup `instant`) shows the sentence without
    // starting the 250 ms, so the next change shows at once too (mockup shownAt stays 0). A wall
    // clock that went back is another clock: the change shows at once.
    const prev = ctx.shown.get(a.id)
    if (a.status === 'paused' || (a.status === 'provisioning' && !a.rawActivity)) {
      a.activity = a.status === 'paused' ? AGENT_WORD.paused : AGENT_WORD.provisioning
      if (prev) shown.set(a.id, prev)
    } else {
      const target = a.status === 'failed' ? (a.lastError || a.rawActivity) : a.rawActivity
      const since = prev ? wall - prev.at : 0
      if (prev && prev.text === target) { shown.set(a.id, prev); a.activity = target }
      else if (!prev || ctx.firstRun || ctx.instant) { shown.set(a.id, { text: target, at: -Infinity }); a.activity = target }
      else if (since >= ACTIVITY_THROTTLE_MS || since < 0) { shown.set(a.id, { text: target, at: wall }); a.activity = target }
      else { shown.set(a.id, prev); a.activity = prev.text; wallWake(prev.at + ACTIVITY_THROTTLE_MS) }
    }
    // "from Test author" for two snapshot revisions after a handoff.
    if (a.handoffFrom) {
      const h = ctx.handoffSeen.get(a.id)
      // A handoff seen first on the first paint is aged by its edge time (steps since, counted over
      // the snapshot's and the tree's event times, at most HANDOFF_REVS; no edge: old, mockup
      // `r.step - handoffFrom.step < 2`); later ones by the revision they arrived in.
      let entry = h && h.from === a.handoffFrom ? h : null
      if (!entry) {
        let age = 0
        if (ctx.firstRun) {
          let at: number | null = null
          for (const e of snap?.team.edges ?? []) {
            if (e.kind !== 'handoff' || e.to !== a.id || e.from !== a.handoffFrom) continue
            const t = toMs(e.at)
            if (t != null && (at == null || t > at)) at = t
          }
          age = at == null || !snap ? HANDOFF_REVS : Math.min(HANDOFF_REVS, stepsSince(snap, at, times ??= eventTimes(snap, input.tree)))
        }
        entry = { from: a.handoffFrom, rev: rev - age }
      }
      handoffSeen.set(a.id, entry)
      if (rev - entry.rev < HANDOFF_REVS) {
        const fromAgent = byId.get(a.handoffFrom)
        const fromSegs = segs.get(a.handoffFrom)
        const who = fromAgent?.name ?? fromSegs?.[fromSegs.length - 1]?.display ?? null
        if (who) a.from = `from ${who}`
      }
    }
  }
  infos.sort(bySpawn)
  return { agents: infos, root: input.tree, shown, stationSeen, handoffSeen, wakeAt, wallWakeAt }
}

/**
 * The row an agent gets in a lane, a list or the inspector. `now` is the derive's own clock, not the
 * 1 Hz tick: the elapsed time is rounded from the exact difference, as the mockup's
 * fmtDur(liveClock() - startedAt), so a frozen clock with a sub-second part reads what the mockup reads.
 */
export function agentRow(a: AgentInfo, now: number): AgentRowView {
  const elapsed = fmtDur((a.endedAt ?? now) - a.startedAt)
  return {
    key: a.id, id: a.id, status: a.status, glyph: a.glyph, name: a.name, attempt: a.attempt > 1 ? a.attempt : null,
    from: a.from, fromLabel: a.from ? cap(a.from) : null, activity: a.activity, failed: a.status === 'failed', elapsed,
    linger: a.lingering || a.status === 'done' || a.status === 'failed',
    aria: LANES.agentAria(nameOfAgent(a), AGENT_WORD[a.status], a.activity),
  }
}

/** "Database developer, attempt 2" (mockup nameOfAgent). */
export function nameOfAgent(a: Pick<AgentInfo, 'name' | 'attempt'>): string {
  return `${a.name}${a.attempt > 1 ? `, ${LANES.attempt(a.attempt)}` : ''}`
}

/** The tone of an agent's status dot in pills and the timeline. */
export function agentTone(status: AgentState): Tone {
  return status === 'running' || status === 'provisioning' ? 'run' : status === 'done' ? 'ok' : status === 'failed' ? 'bad' : status === 'waiting' ? 'wait' : 'idle'
}

/**
 * The orchestrator's state and line (4.4, 9.6, 9.7; mockup orchAct, 11.11 self-agreement).
 * `kitDown`: the kit is down (`kitDownReason`); while the run is open, not paused and not finished
 * the line reads "Waiting for the AIDLC kit" with the state the run had (mockup 9.3 `kit` scenario:
 * the loop stops the orchestrator, so its own idle root must not read Idle).
 */
export function orchView(input: PaneInput, agents: readonly AgentInfo[], opts: { waiting: boolean; paused: boolean; finished: boolean; nowTitle: string | null; kitDown?: boolean }): OrchView {
  const root = input.tree
  const working = agents.filter(a => a.visible && a.status === 'running')
  const kitWait = opts.kitDown === true && !opts.paused && !opts.finished
  let status: OrchView['status']
  if (opts.paused) status = 'paused'
  else if (opts.finished) status = 'done'
  else if (opts.waiting || root?.status === 'waiting') status = 'waiting'
  // A committed interrupted turn end wins over a session row that still says running (A20 31,
  // FINAL-DESIGN 4.4: interrupted reads Paused); the next turn start sets the root running again.
  else if (root?.status === 'interrupted' && !kitWait) status = 'paused'
  else if (kitWait || !root || root.status === 'running' || root.status === 'provisioning' || input.session.running) status = 'running'
  else status = 'done'
  let activity = root?.activity?.text ?? ''
  if (status === 'paused') activity = ORCH_ACTIVITY.paused
  else if (kitWait) activity = ORCH_ACTIVITY.kitWait
  else if (/^\d+ agents? working$/u.test(activity)) activity = working.length ? ORCH_ACTIVITY.agentsWorking(working.length) : ORCH_ACTIVITY.reviewing
  else {
    // Never wait on an agent that has already finished.
    const m = /^Waiting on the (.+)$/u.exec(activity)
    if (m) {
      const who = m[1]!.toLowerCase()
      if (!agents.some(a => a.visible && a.status === 'running' && a.name.toLowerCase() === who)) activity = ORCH_ACTIVITY.reviewing
    }
  }
  if (!activity) {
    if (status === 'waiting' && opts.nowTitle) activity = opts.nowTitle
    else if (status === 'done') activity = ORCH_ACTIVITY.idle
    else activity = working.length ? ORCH_ACTIVITY.agentsWorking(working.length) : ORCH_ACTIVITY.working
  }
  const statusWord = status === 'done' ? ORCH_ACTIVITY.idleWord : status
  return { status, activity, statusWord, aria: LANES.orchAria(statusWord, activity) }
}
