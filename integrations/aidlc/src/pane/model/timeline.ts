/**
 * The timeline view model (FINAL-DESIGN 7), ported from the mockup's timelineModel and the
 * geometry of renderTimeline. Lanes are interval partitioning with first fit over the durable
 * agent history in start order, so a reload draws the same lanes; a lane is reused only when its
 * last occupant ended more than 13 minutes before the new agent started; lane 0 is the
 * orchestrator; beyond 14 agent lanes, finished lanes older than the window fold into one lane.
 *
 * Two parts (D.1): timelineBase holds everything that changes only with the history, the edges or
 * an agent's state; timelineFrame places it at one time (once per 1 Hz tick). timelineModel is both.
 */

import { ROOT_AGENT } from '../../contract/index.js'
import type { AgentSegment, TeamEdge } from '../../contract/index.js'
import { TIMELINE } from './copy.js'
import { fmtClock, toMs } from './format.js'
import { parseStation, stationName } from './vocab.js'

export const LANE_REUSE_MS = 13 * 60000
export const MAX_AGENT_LANES = 14
export const WINDOW_MS = 30 * 60000
export const MIN_SPAN_MS = 6 * 60000
export const LANE_PX = 20

export type TimelineTone = 'run' | 'ok' | 'bad' | 'idle' | 'wait'

/** What the timeline needs to know about each agent (from the pane's agent list). */
export interface TimelineAgent { id: string; name: string; status: 'provisioning' | 'running' | 'done' | 'failed' | 'waiting' | 'paused'; attempt: number; startedAt: number; endedAt: number | null }

export interface TimelineInput {
  history: readonly AgentSegment[]
  edges: readonly TeamEdge[]
  agents: readonly TimelineAgent[]
  runStart: number | null
  runEnd: number | null         // set when the run finished
  orch: 'running' | 'done' | 'paused'
  now: number
}

export interface TimelineLane { index: number; agentId: string | null; name: string; tone: TimelineTone; folded: boolean }
export interface TimelineSegment {
  key: string; lane: number; agentId: string | null
  t0: number; t1: number | null
  left: number; width: number       // percent of the plot
  cls: 'cur' | 'done' | 'failed'
  label: string; fullLabel: string; attempt: number; failed: boolean
  title: string; aria: string
}
export interface TimelineLink { key: string; kind: 'spawn' | 'handoff'; from: number; to: number; at: number; d: string; x: number; y: number }
export interface TimelineTick { x: number; label: string }
export interface TimelineView {
  D0: number; D1: number; now: number; windowStart: number
  widthFactor: number               // plot width over the visible width (scrolls when > 1)
  lanes: TimelineLane[]; segments: TimelineSegment[]; links: TimelineLink[]
  folded: number                    // agents in the folded lane
  height: number                    // lanes x 20 px
  nowX: number; ticks: TimelineTick[]
  foot: string
  table: { agent: string; station: string; from: string; to: string; outcome: string }[]
}

const TONE: Record<TimelineAgent['status'], TimelineTone> = { running: 'run', provisioning: 'run', done: 'ok', failed: 'bad', paused: 'idle', waiting: 'wait' }

interface Seg { agentId: string; station: string | null; t0: number; t1: number | null; outcome: AgentSegment['outcome']; retryOf: string | null; name: string }

/** A station label printed inside a bar: the task number or the module id. */
function shortStation(station: string | null): string {
  const s = parseStation(station)
  if (!s) return ''
  return s.kind === 'task' ? String(s.id) : s.id
}

/** The inputs of the part of the timeline that does not move with the clock. */
export type TimelineBaseInput = Pick<TimelineInput, 'history' | 'edges' | 'agents' | 'now'>
/** The inputs of the per-tick part. */
export type TimelineFrameInput = Pick<TimelineInput, 'runStart' | 'runEnd' | 'orch' | 'now'>

interface BaseSeg {
  key: string; agentId: string; rawLane: number; t0: number; t1: number | null
  cls: TimelineSegment['cls']; label: string; fullLabel: string; attempt: number; failed: boolean; title: string; aria: string
  row: TimelineView['table'][number]
}
interface BaseLink { key: string; kind: TimelineLink['kind']; rawFrom: number; rawTo: number; at: number }

/**
 * The part of the timeline that changes only with the history, the edges or an agent's state (D.1):
 * segments in start order with their first-fit lanes, attempts, labels and words; raw lanes with
 * their occupant, name and tone; links by raw lane; the footer. Made once per change, not once per
 * tick. `now` is only the start time of a segment whose start cannot be read.
 */
export interface TimelineBase {
  readonly segs: readonly BaseSeg[]
  readonly firstT0: number | null
  readonly laneEnd: readonly (number | null)[]
  readonly laneSize: readonly number[]
  readonly laneAgent: readonly string[]
  readonly laneName: readonly string[]
  readonly laneTone: readonly TimelineTone[]
  readonly links: readonly BaseLink[]
  readonly foot: string
}

export function timelineBase(input: TimelineBaseInput): TimelineBase {
  const byId = new Map(input.agents.map(a => [a.id, a]))
  // Segments: the durable history, or one bar per agent when there is none yet.
  let segs: Seg[] = input.history.map(h => ({
    agentId: h.agentId, station: h.station, t0: toMs(h.from) ?? input.now, t1: toMs(h.to), outcome: h.outcome, retryOf: h.retryOf, name: h.display,
  }))
  const inHistory = new Set(segs.map(s => s.agentId))
  for (const a of input.agents) {
    if (inHistory.has(a.id)) continue
    segs.push({ agentId: a.id, station: null, t0: a.startedAt, t1: a.endedAt, outcome: a.status === 'failed' ? 'failed' : a.endedAt != null ? 'done' : 'running', retryOf: null, name: a.name })
  }
  segs = segs.sort((x, y) => x.t0 - y.t0 || (x.agentId < y.agentId ? -1 : x.agentId > y.agentId ? 1 : 0))
  // One entry per agent: start, end, status.
  const agentIds: string[] = []
  const first = new Map<string, number>(), last = new Map<string, number | null>(), names = new Map<string, string>()
  const tailOf = new Map<string, Seg>()
  for (const s of segs) {
    tailOf.set(s.agentId, s)
    if (!first.has(s.agentId)) { first.set(s.agentId, s.t0); agentIds.push(s.agentId) }
    const prevEnd = last.get(s.agentId)
    last.set(s.agentId, s.t1 == null || prevEnd === null ? null : Math.max(prevEnd ?? 0, s.t1))
    names.set(s.agentId, byId.get(s.agentId)?.name ?? s.name)
  }
  const statusOf = (id: string): TimelineAgent['status'] => {
    const a = byId.get(id)
    if (a) return a.status
    const tail = tailOf.get(id)
    return !tail ? 'done' : tail.outcome === 'running' ? 'running' : tail.outcome === 'failed' ? 'failed' : 'done'
  }
  const order = agentIds.slice().sort((a, b) => first.get(a)! - first.get(b)! || (a < b ? -1 : a > b ? 1 : 0))
  // First fit: lane k (1 and up) whose last occupant ended more than 13 minutes before this start.
  const laneEnd: (number | null)[] = [Infinity]
  const laneOf = new Map<string, number>()
  const occupant: string[] = ['']
  const laneSize: number[] = [0]
  for (const id of order) {
    const start = first.get(id)!
    let k = -1
    for (let i = 1; i < laneEnd.length; i++) { const e = laneEnd[i]; if (e != null && e < start - LANE_REUSE_MS) { k = i; break } }
    if (k < 0) { laneEnd.push(null); occupant.push(''); laneSize.push(0); k = laneEnd.length - 1 }
    const st = statusOf(id)
    const end = byId.get(id)?.endedAt ?? last.get(id)
    laneEnd[k] = end == null || st === 'running' ? Infinity : end
    laneOf.set(id, k); occupant[k] = id; laneSize[k] = laneSize[k]! + 1
  }
  const laneName: string[] = [TIMELINE.orchestrator]
  const laneTone: TimelineTone[] = ['run']
  for (let i = 1; i < laneEnd.length; i++) { const id = occupant[i]!; laneName.push(names.get(id) ?? id); laneTone.push(TONE[statusOf(id)]) }
  // Attempt number per segment: earlier failed segments of the same agent, or the retried agent's chain.
  const attemptOf = new Map<string, number>()
  const failedSoFar = new Map<string, number>()
  const out: BaseSeg[] = []
  for (const s of segs) {
    const own = failedSoFar.get(s.agentId) ?? 0
    const chain = s.retryOf && s.retryOf !== s.agentId ? (attemptOf.get(s.retryOf) ?? 1) : 0
    const attempt = Math.max(own + 1, chain + 1)
    attemptOf.set(s.agentId, attempt)
    if (s.outcome === 'failed') failedSoFar.set(s.agentId, own + 1)
    const cur = s.t1 == null && statusOf(s.agentId) === 'running'
    const label = shortStation(s.station)
    const name = names.get(s.agentId) ?? s.agentId
    const station = stationName(s.station)
    const failed = s.outcome === 'failed'
    const cls: TimelineSegment['cls'] = failed ? 'failed' : cur ? 'cur' : 'done'
    const from = fmtClock(s.t0), to = s.t1 != null ? fmtClock(s.t1) : TIMELINE.now
    out.push({
      key: `${s.agentId}:${String(s.t0)}`, agentId: s.agentId, rawLane: laneOf.get(s.agentId) ?? -1, t0: s.t0, t1: s.t1,
      cls, label, fullLabel: TIMELINE.labelWithAttempt(label, attempt), attempt, failed,
      title: TIMELINE.segTitle(name, station, attempt),
      aria: TIMELINE.segAria(attempt > 1 ? `${name}, attempt ${String(attempt)}` : name, station, from, to),
      row: {
        agent: name + (attempt > 1 ? `, attempt ${String(attempt)}` : ''),
        station: label || TIMELINE.table.noTask, from, to,
        outcome: cls === 'cur' ? TIMELINE.table.working : failed ? TIMELINE.table.failed : TIMELINE.table.finished,
      },
    })
  }
  const links: BaseLink[] = []
  for (const e of input.edges) {
    const rawFrom = e.from === ROOT_AGENT ? 0 : laneOf.get(e.from)
    const rawTo = laneOf.get(e.to)
    const at = toMs(e.at)
    if (rawFrom == null || rawTo == null || at == null) continue
    links.push({ key: `${e.kind}:${e.from}:${e.to}:${e.at}`, kind: e.kind === 'handoff' ? 'handoff' : 'spawn', rawFrom, rawTo, at })
  }
  let running = 0, done = 0, retried = 0, failedN = 0
  for (const a of input.agents) {
    if (a.status === 'running') running++
    if (a.status === 'done') done++
    if (a.attempt > 1) retried++
    if (a.status === 'failed') failedN++
  }
  return {
    segs: out, firstT0: segs[0]?.t0 ?? null, laneEnd, laneSize, laneAgent: occupant, laneName, laneTone, links,
    foot: TIMELINE.foot(running, done, retried, failedN),
  }
}

/** The per-tick part (D.1): the span, folding, positions, ticks. Numbers and object shells only. */
export function timelineFrame(base: TimelineBase, input: TimelineFrameInput): TimelineView {
  const D0 = input.runStart ?? (base.firstT0 ?? input.now)
  const D1 = Math.max(input.now, D0 + MIN_SPAN_MS)
  const windowStart = Math.max(D0, D1 - WINDOW_MS)
  // Fold beyond 14 agent lanes: finished lanes whose occupant ended before the visible span starts.
  const laneEnd = base.laneEnd
  const laneCount = laneEnd.length
  const laneMap: number[] = new Array<number>(laneCount).fill(-1)
  const fold = laneCount - 1 > MAX_AGENT_LANES
  let folded = 0
  let next = 0
  for (let i = 0; i < laneCount; i++) {
    const e = laneEnd[i]
    if (fold && i > 0 && e != null && e !== Infinity && e < windowStart) folded += base.laneSize[i]!
    else laneMap[i] = next++
  }
  const foldedIndex = folded ? next : -1
  const span = D1 - D0
  const X = (t: number) => (t - D0) / span * 100
  const tick = input.now
  const lanes: TimelineLane[] = [{ index: 0, agentId: null, name: TIMELINE.orchestrator, tone: input.orch === 'done' ? 'ok' : input.orch === 'paused' ? 'idle' : 'run', folded: false }]
  for (let i = 1; i < laneCount; i++) {
    const j = laneMap[i]!
    if (j < 0) continue
    lanes.push({ index: j, agentId: base.laneAgent[i]!, name: base.laneName[i]!, tone: base.laneTone[i]!, folded: false })
  }
  if (folded) lanes.push({ index: foldedIndex, agentId: null, name: TIMELINE.folded(folded), tone: 'idle', folded: true })
  const segments: TimelineSegment[] = [{
    key: 'orch', lane: 0, agentId: null, t0: D0, t1: input.runEnd, left: 0, width: Math.max(0.4, X(input.runEnd ?? tick)),
    cls: input.runEnd != null ? 'done' : 'cur', label: '', fullLabel: '', attempt: 1, failed: false, title: TIMELINE.orchestrator, aria: TIMELINE.wholeRun,
  }]
  const table: TimelineView['table'] = []
  for (const s of base.segs) {
    const lane = s.rawLane >= 0 ? laneMap[s.rawLane]! : -1
    if (lane < 0) continue
    const left = X(s.t0)
    segments.push({
      key: s.key, lane, agentId: s.agentId, t0: s.t0, t1: s.t1,
      left, width: Math.max(0.4, X(s.t1 ?? tick) - left),
      cls: s.cls, label: s.label, fullLabel: s.fullLabel, attempt: s.attempt, failed: s.failed, title: s.title, aria: s.aria,
    })
    table.push(s.row)
  }
  const yL = (i: number) => i * LANE_PX + 10
  const links: TimelineLink[] = []
  for (const l of base.links) {
    const from = laneMap[l.rawFrom]!, to = laneMap[l.rawTo]!
    if (from < 0 || to < 0) continue
    const x = X(l.at) * 10
    const y0 = yL(from), y1 = yL(to), dx = 10
    links.push({
      key: l.key, kind: l.kind, from, to, at: l.at,
      d: `M${(x - dx).toFixed(1)} ${String(y0)} C${x.toFixed(1)} ${String(y0)}, ${(x - dx).toFixed(1)} ${String(y1)}, ${x.toFixed(1)} ${String(y1)}`,
      x: X(l.at), y: y1,
    })
  }
  const mins = span / 60000
  const stepM = mins > 20 ? 5 : mins > 8 ? 2 : 1
  const ticks: TimelineTick[] = []
  for (let m = 0; m <= mins; m += stepM) { const t = D0 + m * 60000; const x = X(t); if (x > 96) break; ticks.push({ x, label: fmtClock(t) }) }
  return {
    D0, D1, now: tick, windowStart, widthFactor: Math.max(1, span / WINDOW_MS),
    lanes, segments, links, folded, height: lanes.length * LANE_PX,
    nowX: X(tick), ticks, foot: base.foot, table,
  }
}

/** The whole timeline at one time (base and frame together). */
export function timelineModel(input: TimelineInput): TimelineView {
  return timelineFrame(timelineBase(input), input)
}

/** The text printed inside a bar of `px` pixels: the full label, the short one, or nothing (mockup rule). */
export function segmentText(seg: Pick<TimelineSegment, 'label' | 'fullLabel'>, px: number): string {
  if (px >= seg.fullLabel.length * 6.4 + 10) return seg.fullLabel
  return px >= 20 ? seg.label : ''
}
