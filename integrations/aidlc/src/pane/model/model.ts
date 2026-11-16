/**
 * derive(): the pane's pure view model (FINAL-DESIGN 12.4, MASTER-PLAN C.1).
 *
 *   derive(input, ui, now, memo) -> { view, memo }
 *
 * `input` is the contract's PaneInput (snapshot plus live agent tree), `ui` the pane's own state
 * (selection, open lane, layer, map box), `now` the pane clock in ms (the run's time: elapsed
 * texts, folds, re-seats), `memo` what the previous call returned (seats for life, stable bench
 * slots, activity throttle, announcement queue, handoff pulses), `opts` the wall time for the
 * activity throttle and the announcements (the mockup's real-time clock; in the product the same value as
 * `now`) and whether the derive replays a fast-forwarded step. Nothing here reads the DOM, starts a
 * timer or touches the network; `view.wakeAt` says when a derive is due again on the pane clock
 * without new data (a fold, a re-seat; the throttle and the announcements too when the wall time is
 * the pane clock), `view.wallWakeAt` the same on the wall time when that is another clock.
 *
 * The functions follow the approved mockup's derived views (statusWord, phaseState, nowCard,
 * chipState, metaLine, counts, restLists, factsHTML, fbarHTML, leftHTML, inspectorDefault,
 * detailHTML, stationsDisplay, layout, assignSeats, renderMap, timelineModel).
 */

import { KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES, PLUGIN_OFF_KEY, ROOT_AGENT } from '../../contract/index.js'
import type { AgentSegment, AidlcSnapshot, Campaign, GateKey, GateStatus, PaneInput, Reason, Requirement, Task } from '../../contract/index.js'
import { EMPTY_ANNOUNCER, MERGE_MS, MIN_GAP_MS, announce as queueAnnouncement, flush as flushAnnouncements } from './announce.js'
import { HANDOFF_REVS, agentRow, agentTone, collectAgents, eventTimes, nameOfAgent, orchView, segmentsByAgent, stepsSince, type AgentInfo } from './agents.js'
import {
  bench as benchFor, campaignView, inFlightCount, inPlacePair, moduleAt, moduleDetail, moduleDone, moduleStateRows, moduleUnitRows, modStats, parkedStep, parkedView, planned, stepStates, stepsRan,
  totalUnits, trackAria, unitRow, unitStateAt, verifiedUnits, type ModuleStateRows, type UnitContext,
} from './campaign.js'
import {
  AGENT_WORD, ANNOUNCE, CHIP, COVERAGE_WORD, DETAIL, DETECT, EMPTY, FACTS, HEADER, KIT_DOWN, LANES, MAP, PIP_WORD, PLAN, STATE_SCREEN,
  CAMPAIGN, CHAT, LOAD_LIMIT_MS, PIP_NOT_APPROVED, PIP_NO_RESULT, STOPPED_NOW_KEY, TRACK, gateWord, profileLabel, unitStateText, type KitDownReason, type PipState,
} from './copy.js'
import { baseName, cap, etaText, fmtClock, fmtDue, fmtK, nf, plural, toMs } from './format.js'
import { curve, handoffArc, staffEdge } from './geometry.js'
import { dockedWidthFlags, fullLayoutKind, layout, seatY, staffY, type StationEntry } from './layout.js'
import { EMPTY_LOG_KEEP, deriveLog, filterLog, campaignRun, runComplete } from './log.js'
import { loadingNow, nowView } from './nowcard.js'
import { EMPTY_SEATS, assignSeats, nextReseatAt, type SeatAgent } from './seats.js'
import { sameData, share } from './share.js'
import { checkWord, gateStatuses, inFlightTask, newestResult, passedCount, profileCounts, taskDetail, taskStatusWord, type TaskWord } from './tasks.js'
import { timelineBase, timelineFrame } from './timeline.js'
import { DEFAULT_UI } from './types.js'
import type {
  ChipView, FactRow, FactsBarView, FactsView, HeaderStat, HeaderView, InspectorView, LaneView, ListHead, LogEntry, MapEdgeView, MapNodeView, MapTableView, MapView,
  CampaignView, DeriveOptions, MilestoneGroupView, ModelMemo, ModuleLaneView, PaneUi, PaneView, ParkedView, PartCache, PendingPulse, PlanColumnView, PlanRowView,
  RequirementRowView, SelectionView, StaffLaneView, StateScreenView, TaskLaneView, Tone, TrackPip, TrackView,
} from './types.js'
import { GATES, PHASES_ALL, gateModes, parseStation, phasesFor, stationName, type PhaseDef } from './vocab.js'

const EMPTY_MEMO: ModelMemo = {
  started: false, shown: new Map(), stationSeen: new Map(), handoffSeen: new Map(), forcedFold: new Set(), pausedWords: new Map(),
  seats: EMPTY_SEATS, bench: [], seenEdges: new Set(), pulses: [], announcer: EMPTY_ANNOUNCER, seenAgents: new Map(), seenComplete: new Set(),
  seenNowKey: null, seenFinished: false, resumedAt: null, sawPaused: false, logKeep: EMPTY_LOG_KEEP, wall: null, view: null, parts: new Map(),
}

/**
 * A handoff pulse that has been drawn stays in `map.pulses` this long on the wall clock (the
 * renderer draws a key once while it stays listed), so a derive whose view is not the one that
 * paints (an abandoned render, a second derive in the same frame) cannot lose it.
 */
export const PULSE_KEEP_MS = 1000

/**
 * Handoff pulses (mockup renderMap `r.step - h.step <= 1 && !instant`): the handoffs of the newest
 * step and the step before that have not been drawn yet. A handoff is a candidate once, when its
 * edge is first seen: on the first paint (or the first replayed step) aged by its edge time over the
 * snapshot's steps, as the "from" tag (the mockup pulses the newest handoffs on its first render
 * after a fast-forward); later it is new (age 0). A candidate waits, also while the map is not drawn,
 * until the revision after next; once drawn on a frame that paints, it stays listed for
 * PULSE_KEEP_MS of wall time and then goes. Edges seen once never pulse again.
 */
function handoffPulses(snap: AidlcSnapshot, memo: ModelMemo, rev: number, wall: number, tree: PaneInput['tree']): { pending: readonly PendingPulse[]; seenEdges: ReadonlySet<string> } {
  let pending: PendingPulse[] | null = null
  const kept = (p: PendingPulse) => rev - p.rev <= 1 && (p.wall == null || (wall >= p.wall && wall - p.wall < PULSE_KEEP_MS))
  if (memo.pulses.length && !memo.pulses.every(kept)) pending = memo.pulses.filter(kept)
  let fresh: Set<string> | null = null
  let times: number[] | null = null
  for (const e of snap.team.edges) {
    if (e.kind !== 'handoff') continue
    const k = `${e.from}>${e.to}@${e.at}`
    if (memo.seenEdges.has(k) || fresh?.has(k)) continue
    fresh ??= new Set(memo.seenEdges)
    fresh.add(k)
    let age = 0
    if (!memo.started) {
      const t = toMs(e.at)
      age = t == null ? HANDOFF_REVS : stepsSince(snap, t, times ??= eventTimes(snap, tree))
    }
    if (age > 1) continue
    pending ??= memo.pulses.slice()
    pending.push({ key: k, from: e.from, to: e.to, rev: rev - age, wall: null })
  }
  return { pending: pending ?? memo.pulses, seenEdges: fresh ?? memo.seenEdges }
}

const MAX_LANE_AGENTS = 4
const COMPLETE_SHOWN = 3
/** The reason code a source gives for a plan or task list that is simply not written yet (not a failure). */
const NOT_PLANNED = 'not-planned'

const PROJ: Record<string, GateStatus> = { PASS: 'pass', WARN: 'warn', FAIL: 'fail', SKIP: 'skip' }

/*
 * The part cache (D.1). A part is made from inputs compared with Object.is; when every input is
 * the same as last derive, last derive's part is returned as it is (after `share`, the very object
 * the previous view holds), so share stops at once and React.memo skips it. Only parts used in a
 * derive survive into the next memo, so the cache never outgrows the view.
 */
interface Parts { prev: PartCache; next: Map<string, { deps: readonly unknown[]; value: unknown }> }

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

function part<T>(P: Parts, key: string, deps: readonly unknown[], make: (prev: T | undefined) => T): T {
  const cur = P.next.get(key)
  if (cur && sameDeps(cur.deps, deps)) return cur.value as T
  const hit = P.prev.get(key)
  // `make` may reuse pieces of the part's last value (made from other inputs) that are still right.
  const value = hit && sameDeps(hit.deps, deps) ? hit.value as T : make((cur ?? hit)?.value as T | undefined)
  P.next.set(key, { deps, value })
  return value
}

const INTERNED = ['in:history', 'in:edges', 'in:campaign'] as const

/**
 * Content interning (D.1, the cold path: a new snapshot object every update). A part of the
 * snapshot whose content equals last derive's is replaced by last derive's object, so every part
 * keyed on it (segments, timeline base, campaign block, parked list, module stations) stays warm
 * although the snapshot object is new. Only equal data is swapped, so the view never changes.
 * The entry records the raw part it was made from: the same raw object again reuses the interned
 * value without comparing (as every part keyed on that object does, edits inside it in place are
 * not looked for).
 */
function intern<T>(P: Parts, key: string, raw: T): T {
  const hit = P.prev.get(key)
  const value = hit && (Object.is(hit.deps[0], raw) || Object.is(hit.value, raw) || sameData(hit.value, raw)) ? hit.value as T : raw
  P.next.set(key, { deps: [raw], value })
  return value
}

/** Appends the own enumerable fields of `o` to `d`: their count, then key and value pairs. */
function recordOwn(d: unknown[], o: object): void {
  const at = d.length
  d.push(0)
  let n = 0
  for (const k in o) if (Object.hasOwn(o, k)) { d.push(k, (o as Record<string, unknown>)[k]); n++ }
  d[at] = n
}

/** Whether `o` has exactly the fields recorded in `d` from index `i`, each Object.is-identical; the next index, or -1. */
function matchOwn(d: readonly unknown[], i: number, o: object): number {
  const n = d[i] as number
  let j = i + 1
  let c = 0
  for (const k in o) {
    if (!Object.hasOwn(o, k)) continue
    if (c >= n || d[j] !== k || !Object.is(d[j + 1], (o as Record<string, unknown>)[k])) return -1
    j += 2; c++
  }
  return c === n ? j : -1
}

/**
 * The snapshot derive works on: the source's own object, or a shallow copy whose history, edges and
 * campaign are last derive's equal objects. The fast path returns last derive's object only when
 * the source snapshot is the same object AND every own field of it and of its `team` is still the
 * value recorded when that object was made, so a source that changes a field in place (rev, at,
 * now, run, tasks, team.live...) gets a fresh copy. The check is O(number of fields), so a warm
 * frame stays O(1) in the size of the run.
 */
function internSnapshot(P: Parts, raw: AidlcSnapshot | null): AidlcSnapshot | null {
  if (!raw) return raw
  const hit = P.prev.get('in:snap')
  if (hit && hit.deps[0] === raw) {
    const j = matchOwn(hit.deps, 1, raw)
    if (j >= 0 && matchOwn(hit.deps, j, raw.team) === hit.deps.length) {
      P.next.set('in:snap', hit)
      for (const k of INTERNED) { const e = P.prev.get(k); if (e) P.next.set(k, e) }
      return hit.value as AidlcSnapshot
    }
  }
  const history = intern(P, 'in:history', raw.team.history)
  const edges = intern(P, 'in:edges', raw.team.edges)
  const campaign = raw.campaign ? intern(P, 'in:campaign', raw.campaign) : raw.campaign
  const out = history === raw.team.history && edges === raw.team.edges && campaign === raw.campaign
    ? raw
    : { ...raw, team: { ...raw.team, history, edges }, campaign }
  const deps: unknown[] = [raw]
  recordOwn(deps, raw)
  recordOwn(deps, raw.team)
  P.next.set('in:snap', { deps, value: out })
  return out
}

/** After `share`: the cache keeps the shared part, the object the view now holds. */
function keep(P: Parts, key: string, value: unknown): void {
  const e = P.next.get(key)
  if (e) e.value = value
}

/** Everything that follows from the snapshot alone, made once per snapshot. */
interface SnapBundle {
  phases: readonly PhaseDef[]
  cur: number
  completeIds: ReadonlySet<number>
  taskById: ReadonlyMap<number, Task>
  statuses: ReadonlyMap<number, GateStatus[]>      // gate statuses per task, one array shared by ring and rail
  totals: { done: number; total: number }
  asOfMs: number | null
}

function snapBundle(snap: AidlcSnapshot | null): SnapBundle {
  // While loading, the track shows every general phase with the Approval diamond, dimmed (mockup phaseTrack).
  const phases = snap ? phasesFor(snap) : PHASES_ALL
  const tasks = snap?.tasks ?? []
  const completeIds = new Set<number>()
  const taskById = new Map<number, Task>()
  const statuses = new Map<number, GateStatus[]>()
  for (const t of tasks) {
    if (t.status === 'complete') completeIds.add(t.id)
    taskById.set(t.id, t)
    statuses.set(t.id, gateStatuses(t))
  }
  let totals = { done: 0, total: 0 }
  // Above the 400 cap the tasks not sent are counted, not listed. `done_count` is the workspace's done
  // count (archived tasks included), so it only fills the omitted part: done never exceeds the total.
  if (snap?.tasks) totals = { done: omittedDone(completeIds.size, snap.done_count, snap.tasks_omitted), total: snap.tasks.length + snap.tasks_omitted }
  return { phases, cur: currentPhase(snap, phases), completeIds, taskById, statuses, totals, asOfMs: snap ? newestResult(snap) : null }
}

/** Done tasks: the complete tasks sent, plus at most the omitted tasks from the workspace's done count. */
function omittedDone(sentComplete: number, doneCount: number, omitted: number): number {
  if (omitted <= 0) return sentComplete
  return sentComplete + Math.min(omitted, Math.max(0, doneCount - sentComplete))
}

/** The fields of the agents that the activity list and the timeline read (never the activity text). */
function agentsKey(agents: readonly AgentInfo[]): string {
  let k = ''
  for (const a of agents) k += `${a.id}\u0001${a.name}\u0001${a.status}\u0001${String(a.attempt)}\u0001${String(a.startedAt)}\u0001${String(a.endedAt)}\u0001${a.station ?? ''}\u0001${a.lastError ?? ''}\u0002`
  return k
}

const NO_HISTORY: readonly AgentSegment[] = []
const NO_STATIONS: readonly StationEntry[] = []

/** The current phase (5.3 rule): the host's `run.phase`, else derived from the tasks and the last check. */
export function currentPhase(snapshot: AidlcSnapshot | null, phases: readonly PhaseDef[]): number {
  if (!snapshot) return 0
  const want = snapshot.run?.phase ?? null
  if (want) {
    const i = phases.findIndex(p => p.key === want)
    if (i >= 0) return i
    if (want === 'approval') return Math.max(0, phases.findIndex(p => p.key === 'design'))
  }
  const approvalAt = phases.findIndex(p => p.human)
  const tasks = (snapshot.tasks ?? []).filter(t => t.status !== 'complete' && t.status !== 'abandoned' && !t.blocking?.human_step)
  if (approvalAt >= 0 && snapshot.approvals.some(a => a.kind === 'design') && !tasks.some(inFlightTask)) return approvalAt
  const done = (s: GateStatus | undefined) => s === 'pass' || s === 'warn' || s === 'skip'
  if (tasks.length) {
    for (const info of GATES) {
      if (tasks.some(t => !done(t.gates.find(g => g.key === info.key)?.status))) return Math.max(0, phases.findIndex(p => p.gate === info.key))
    }
    return phases.length - 1
  }
  // No task written (none in the plan, none done, or no task files): the run is never past Planning, so the
  // track never draws passed gates for a plan that does not exist (5.3, rule 11; live L7-aw1: a fresh
  // workspace passes every project gate vacuously). A tasks block the host could not read is unknown,
  // not empty: the project check decides as before.
  const noTasks = (snapshot.tasks ?? []).length === 0 && snapshot.tasks_omitted === 0 && snapshot.done_count === 0 && !snapshot.health.unavailable.tasks
  const cap = noTasks ? phases.findIndex(p => p.key === 'planning') : -1
  const gates = snapshot.health.check.gates
  for (const info of GATES) {
    const s = gates[info.key]
    const at = Math.max(0, phases.findIndex(p => p.gate === info.key))
    if (cap >= 0 && at >= cap) return cap
    if (!done(s ? PROJ[s] : undefined)) return at
  }
  return cap >= 0 ? cap : phases.length - 1
}

/**
 * Why the kit is down, the same reason the host Now card names (runtime composeProblem order):
 * no usable kit first (kit.source none or a locate reason), then the Python probe by exact code
 * (python-missing = not found, python-too-old = too old; src/kit/python.ts), then the runner's own
 * refusals (`KIT_REFUSED_CODES`: the host card "The AIDLC kit cannot run in this workspace"; a Python
 * that WAS found inside the workspace is one of them, never "Python not found"), else the kit
 * stopped answering: timeout, spawn, output, and every other code. Null when the kit is ok. One
 * reason drives the Facts rows, the facts bar and Health (L4 v1).
 */
export function kitDownReason(kit: AidlcSnapshot['kit']): KitDownReason | null {
  if (kit.ok) return null
  const code = kit.warning?.code ?? ''
  if (kit.source === 'none' || KIT_NOT_FOUND_CODES.has(code)) return 'notFound'
  if (code === 'python-too-old') return 'pythonOld'
  if (code === 'python-missing') return 'python'
  if (KIT_REFUSED_CODES.has(code)) return 'refused'
  return 'stopped'
}

interface Ctx {
  input: PaneInput; snap: AidlcSnapshot | null; ui: PaneUi; now: number; tick: number
  full: boolean; lanesLayout: boolean
  kitDown: boolean; stale: boolean; paused: boolean; finished: boolean
  /**
   * The run is complete (`runComplete`): finished and, with a live campaign, the campaign is done.
   * `finished` alone is the run state (the run is closed: frozen clock and picture); only `complete`
   * may word Done or complete (the chip, the announcement, the end line of the activity list).
   */
  complete: boolean
  /** Why the kit is down; null when it is ok (kitDown false). */
  kitReason: KitDownReason | null
  campaignOn: boolean; stopped: boolean
  phases: readonly PhaseDef[]; cur: number
  agents: AgentInfo[]; visible: AgentInfo[]; working: AgentInfo[]
  idx: AgentIndex
  words: ReadonlyMap<number, TaskWord>
  tasks: Task[]
  approvalOpen: boolean
  asOfMs: number | null
  log: LogEntry[]
  parts: Parts
  sb: SnapBundle
  uctx: UnitContext | null
}

/** A task's gate statuses in lifecycle order, made once per snapshot. */
function gs(c: Ctx, t: Task): GateStatus[] {
  return c.sb.statuses.get(t.id) ?? gateStatuses(t)
}

function trackView(c: Ctx, loading: boolean): TrackView {
  const snap = c.snap
  const modes = gateModes(snap)
  const proj = (key: GateKey | null): GateStatus | null => {
    if (!key) return null
    if (modes[key] === 'off') return 'skip'
    const s = snap?.health.check.gates[key]
    return s ? PROJ[s] ?? null : null
  }
  // The current pip pulses only for a check of the project gates (mockup phaseState: the current
  // phase's own project gate is running). A task gate in flight also sets the check to running (the
  // footer dot needs that), and a paused or held run checks nothing: both stay "in progress".
  const held = snap?.run?.state === 'held' || snap?.now?.kind === 'held'
  const checking = snap?.health.check.result === 'running' && !c.paused && !held
    && !c.tasks.some(t => gs(c, t).includes('running'))
  const st = (i: number): PipState => {
    const p = c.phases[i]!
    const g = proj(p.gate)
    // The current phase of a live run always carries the current mark, its gate off included (a
    // Light preset run at Intake still shows where it is; FINAL-DESIGN 5.3).
    if (i === c.cur && !c.finished) {
      if (p.human) return c.approvalOpen ? 'waiting' : 'cur'
      // An off gate is never checked (the kit SKIPs it; mockup phaseState returns off before any
      // running test), so an off current phase stays cur ("gate off, in progress") during a check.
      if (checking && g !== 'skip') return 'checking'
      if (g === 'fail') return 'fail'
      return 'cur'
    }
    if (g === 'skip') return 'off'
    // Behind the current phase, and every phase of a finished run: the gate's own result. A gate
    // with no result (never checked, an ERROR or DELEGATED check, results lost after a restart) is
    // never drawn passed: it keeps the pending look with the 4.2 unknown mark and reads "no result"
    // (`noResult` below), as Facts ("never") and the done card ("not yet checked") say. The approval
    // diamond has no gate: behind the current phase, or in a finished run, it is approved only when
    // no open task still needs a design approval (`designApprovalMissing`); else it stays pending
    // and reads "not approved yet" (live L2-aw1: drawn passed with no design review record at all).
    if (c.finished || i < c.cur) return g === 'pass' || g === 'warn' || g === 'fail' ? g : p.gate ? 'pending' : approvalMissing() ? 'pending' : 'pass'
    return 'pending'
  }
  let missing: boolean | null = null
  const approvalMissing = (): boolean => (missing ??= designApprovalMissing(snap))
  const states = c.phases.map((_, i) => (loading ? 'pending' as PipState : st(i)))
  const pips: TrackPip[] = c.phases.map((p, i) => {
    const s = states[i]!
    const isNow = !loading && i === c.cur && !c.finished
    const prev = i > 0 ? states[i - 1]! : null
    // An off phase reads as passed only behind the current phase or in a finished run: an off pip
    // after the current phase, and the pip after it, keep the pending (grey) line (FINAL-DESIGN 5.3
    // "a phase after it is pending"; deviation from the mockup, which greens every off pip, A09 p5).
    const offOk = (j: number): boolean => c.finished || j < c.cur
    const prevOk = prev != null && (prev === 'pass' || prev === 'warn' || (prev === 'off' && offOk(i - 1))) && s !== 'pending'
    const connector = prevOk || (i > 0 && (s === 'pass' || s === 'warn' || s === 'fail' || (s === 'off' && offOk(i))))
    // A gate phase behind the current one (or in a finished run) without a result (see `st`): the 4.2 unknown mark
    // (`unknown`: dashed ink-3 outline, no fill), pending connector, the word "no result".
    const behind = !loading && (c.finished || i < c.cur) && s === 'pending'
    const noResult = behind && !p.human
    const word = noResult ? PIP_NO_RESULT : behind ? PIP_NOT_APPROVED : PIP_WORD[s]
    const mode = p.gate ? modes[p.gate] : null
    // The current phase of a Light run can have its gate off: it reads "gate off, in progress".
    const kind = TRACK.kind(mode, s === 'off')
    return {
      key: p.key, name: p.name, full: p.full, gateId: p.gateId, human: p.human, state: s, isNow, connector, unknown: noResult,
      aria: p.human ? TRACK.humanAria(word) : TRACK.aria(p.gateId!, p.full, kind, word),
      title: TRACK.title(p.full, p.gateId, word),
      label: p.gateId ?? TRACK.humanLabel,
    }
  })
  return { pips, dim: loading, wide: c.full && c.ui.paneWidth >= 1180, current: c.cur }
}

/** Task scopes the kit's design precondition judges (aidlc verifiers/design_approval.py `precondition_applies`). */
const DESIGN_JUDGED_SCOPES: ReadonlySet<string> = new Set(['Standard', 'Architectural'])

/**
 * Whether an open task still needs a design approval, so the Approval diamond behind the current
 * phase cannot be drawn passed (FINAL-DESIGN 5.3: it means a person approved). Only with the
 * diamond in the track (`design_approval` status or record). A task needs one when an open design
 * approval names it, or when the kit judges its scope and no sealed human approving design review
 * is recorded (a headless review, or one with no reviewer mode, does not count):
 * always in record mode and for an Architectural task; in status mode a Standard task passes on
 * approved design documents, which the kit checks when the task starts, so a started Standard task
 * without an open approval has passed that check, and one not started yet has not.
 */
export function designApprovalMissing(snap: AidlcSnapshot | null): boolean {
  const mode = snap?.config?.design_approval
  if (!snap || (mode !== 'status' && mode !== 'record')) return false
  const open = (t: Task) => t.status !== 'complete' && t.status !== 'abandoned'
  const tasks = snap.tasks ?? []
  const byId = new Map(tasks.map(t => [t.id, t]))
  for (const a of snap.approvals) {
    if (a.kind !== 'design') continue
    const t = a.task == null ? undefined : byId.get(a.task)
    if (!t || open(t)) return true
  }
  for (const t of tasks) {
    if (!open(t)) continue
    const scope = t.scope?.trim() ?? ''
    if (!DESIGN_JUDGED_SCOPES.has(scope)) continue
    // Only a sealed person's APPROVE counts (kit `_human_design_record`: a machine review is not a human approval).
    if (t.reviews.some(r => r.gate === 'design' && r.state === 'approve' && r.mode === 'human')) continue
    if (mode === 'record' || scope === 'Architectural' || t.status === 'pending') return true
  }
  return false
}

function taskTotals(c: Ctx): { done: number; total: number } {
  return c.sb.totals
}

/**
 * Tokens of the whole run (mockup statsHTML and factsHTML sum every agent the run ever had). The
 * live tree holds only the agents still running or lingering, so the run total in the snapshot
 * (`health.activity.tokens`, which keeps agents that have left) is the floor.
 */
function tokensOf(c: Ctx): number {
  const run = c.snap?.health.activity.tokens ?? 0
  if (!c.input.tree) return run
  let n = c.input.tree.tokens
  for (const a of c.agents) n += a.tokens
  return Math.max(n, run)
}

/** Agents of the whole run: the tree's agents, never fewer than the snapshot's run count. */
function agentCount(c: Ctx): number {
  const run = c.snap?.health.activity.agents ?? 0
  return c.input.tree ? Math.max(c.agents.length, run) : run
}

/** ", as of 14:02" for the header meta, or nothing when there is no time (requests/A23.md 28: never a blank "as of"). */
function asOfSuffix(t: string | number | null | undefined): string {
  const clock = fmtClock(t)
  return clock ? ', ' + HEADER.asOf(clock) : ''
}

/** The map legend's "Gate results as of 14:02" while the kit is down; null without a time. */
function mapAsOf(kitDown: boolean, t: number | null): string | null {
  if (!kitDown) return null
  const clock = fmtClock(t)
  return clock ? MAP.asOf(clock) : null
}

function headerView(c: Ctx): HeaderView {
  const snap = c.snap
  const title = snap?.plan?.title || c.input.session.title
  const campaign = c.campaignOn ? snap!.campaign! : null
  // A translation run keeps its pair in the meta after the campaign stops; only the ETA goes (mockup metaLine).
  const pair = snap?.campaign?.pair ?? (snap?.run?.kind === 'translation' && snap.detect?.kind === 'translation' ? snap.detect.pair : null)
  let meta: string
  if (!snap) meta = HEADER.loadingMeta
  else if (pair) {
    const eta = campaign && campaign.stage === 'running' ? etaText(campaign.eta_minutes) : ''
    meta = HEADER.metaCampaign(snap.workspace.name, pair, inPlacePair(pair), eta, c.kitDown ? asOfSuffix(c.asOfMs) : '')
  } else {
    const { done, total } = taskTotals(c)
    const profile = snap.config?.profile
    // One "as of" only: the kit-down time wins over the stale check time (never "..., as of 14:13, as of 14:14").
    const asOf = c.kitDown ? asOfSuffix(c.asOfMs) : c.stale ? asOfSuffix(snap.health.check.as_of) : ''
    meta = HEADER.meta(snap.workspace.name, profile ? profileLabel(profile) : null, done, total, asOf)
  }
  const n = c.working.length
  const tok = tokensOf(c)
  let first: HeaderStat
  if (campaign && planned(campaign)) first = { value: nf(verifiedUnits(campaign)), total: `/${nf(totalUnits(campaign))}`, label: HEADER.unitsVerified, aria: null }
  else {
    const { done, total } = taskTotals(c)
    first = total ? { value: nf(done), total: `/${nf(total)}`, label: HEADER.tasksComplete, aria: null } : { value: '–', total: null, label: HEADER.tasks, aria: HEADER.noTasks }
  }
  const kind = fullLayoutKind(c.ui.paneWidth)
  return {
    title, meta,
    stats: {
      first,
      agents: { value: nf(n), total: null, label: HEADER.agentsWorking(n), aria: null },
      tokens: tok ? { value: fmtK(tok), total: null, label: HEADER.tokens, aria: null } : { value: '–', total: null, label: HEADER.tokens, aria: HEADER.noTokens },
    },
    column: HEADER.column(c.campaignOn),
    columnToggle: c.full && kind === 'drawer' ? HEADER.columnToggle(c.ui.drawer, c.campaignOn) : null,
  }
}

function chipView(c: Ctx, screen: PaneView['screen'], loadFailed: boolean): ChipView {
  const mk = (dot: Tone | null, text: string): ChipView => ({ dot, text, aria: 'AIDLC' + (text ? ', ' + text : '') })
  const snap = c.snap
  if (screen === 'off' || screen === 'notSetUp') return mk(null, '')
  if (!snap) return loadFailed ? mk('bad', CHIP.kitProblem) : mk('run', CHIP.starting)
  if (c.kitDown) return mk('bad', CHIP.kitProblem)
  if (c.paused) return mk('idle', CHIP.paused)
  if (c.complete) return mk('ok', CHIP.done)
  const k = snap.now?.kind
  if (k === 'approval' || k === 'held' || k === 'question' || snap.run?.state === 'waiting_human' || snap.run?.state === 'held') return mk('wait', CHIP.needsYou)
  const camp = c.campaignOn ? snap.campaign! : null
  if (camp && camp.stage === 'running' && planned(camp)) return mk('run', `${nf(verifiedUnits(camp))}/${nf(totalUnits(camp))}`)
  const { done, total } = taskTotals(c)
  const impl = c.phases.findIndex(p => p.key === 'implementation')
  if (total && c.cur >= impl) return mk('run', `${nf(done)}/${nf(total)}`)
  return mk('run', (c.phases[c.cur] ?? c.phases[0]!).name)
}

/**
 * Per-station lookups built once per derive (and again after a forced fold), so lanes, plan rows
 * and stations never scan every agent per task (D.1 at 200 tasks).
 */
interface AgentIndex {
  on: Map<string | null, AgentInfo[]>        // visible agents by station id, spawn order
  retry: Map<number, number>                 // highest live retry attempt per task
  foldedDone: Map<number, number>            // folded finished agents per task
  foldedAll: Map<number, number>             // every folded agent per task
}

function indexAgents(agents: readonly AgentInfo[], paused: boolean): AgentIndex {
  const idx: AgentIndex = { on: new Map(), retry: new Map(), foldedDone: new Map(), foldedAll: new Map() }
  for (const a of agents) {
    const s = parseStation(a.station)
    const task = s?.kind === 'task' ? s.id : null
    if (a.visible) {
      let list = idx.on.get(a.station)
      if (!list) { list = []; idx.on.set(a.station, list) }
      list.push(a)
      // A retry counts while it works, and while the run is paused (its agent reads Paused): a
      // pane that first sees a paused run still words the task "Retrying, attempt 2" (9.6, mockup).
      const retrying = a.status === 'running' || (paused && a.status === 'paused')
      if (task != null && retrying && a.attempt > 1) idx.retry.set(task, Math.max(idx.retry.get(task) ?? 0, a.attempt))
    } else if (task != null) {
      idx.foldedAll.set(task, (idx.foldedAll.get(task) ?? 0) + 1)
      if (a.status === 'done') idx.foldedDone.set(task, (idx.foldedDone.get(task) ?? 0) + 1)
    }
  }
  return idx
}

function retryOn(c: Ctx, taskId: number): number | null {
  return c.idx.retry.get(taskId) ?? null
}

function agentsOn(c: Ctx, station: string | null): AgentInfo[] {
  return c.idx.on.get(station) ?? []
}

function foldedOn(c: Ctx, taskId: number, complete: boolean): number {
  return (complete ? c.idx.foldedAll : c.idx.foldedDone).get(taskId) ?? 0
}

function rowsFor(c: Ctx, list: AgentInfo[]): Pick<TaskLaneView, 'agents' | 'more' | 'moreText' | 'moreAria'> {
  const vis = list.slice(0, MAX_LANE_AGENTS)
  const more = list.length - vis.length
  return { agents: vis.map(a => agentRow(a, c.now)), more, moreText: more > 0 ? LANES.moreAgents(more) : null, moreAria: more > 0 ? LANES.moreAgentsLabel(more) : null }
}

function detailCtx(c: Ctx, full: boolean) {
  return {
    full, words: c.words, kitDown: c.kitDown, stale: c.stale, kitAsOf: c.asOfMs,
    checkAt: toMs(c.snap?.health.check.as_of), snapshotAt: toMs(c.snap?.at),
  }
}

function taskLane(c: Ctx, t: Task, section: TaskLaneView['section']): TaskLaneView {
  const key = 't:' + String(t.id)
  const w = c.words.get(t.id)!
  const folded = foldedOn(c, t.id, t.status === 'complete')
  // A closed lane of Up next or Complete is the same object while its task, word and count are.
  if (section !== 'flight' && c.ui.open !== key) return part(c.parts, 'lane:' + key, [t, w, folded, section], () => makeTaskLane(c, t, section, w, folded))
  return makeTaskLane(c, t, section, w, folded)
}

function makeTaskLane(c: Ctx, t: Task, section: TaskLaneView['section'], w: TaskWord, folded: number): TaskLaneView {
  const key = 't:' + String(t.id)
  const compact = section !== 'flight'
  let right: string | null = null
  let rightCode = false
  if (compact) {
    if (t.status === 'complete' && t.commit) { right = t.commit.slice(0, 7); rightCode = true }
    else if (t.depends_on.length && w.word === 'Up next') right = LANES.after(t.depends_on)
  }
  const expanded = c.ui.open === key
  const prof = profileCounts(t)
  const rows = compact ? { agents: [], more: 0, moreText: null, moreAria: null } : rowsFor(c, agentsOn(c, 'task:' + String(t.id)))
  return {
    key, kind: 'task', section, id: t.id, title: t.title, ring: gs(c, t), rail: gs(c, t), word: w.word, tone: w.tone,
    folded, foldedText: folded ? LANES.done(folded) : '', right, rightCode,
    aria: LANES.laneAria(t.id, t.title, w.word, passedCount(t), prof.on, prof.off), expanded,
    detail: expanded ? taskDetail(t, detailCtx(c, false)) : null, ...rows,
  }
}

function unitCtx(c: Ctx): UnitContext {
  if (!c.uctx) {
    const byId = new Map(c.agents.map(a => [a.id, a]))
    // The repair round limit is drawn only when the block carries it.
    const rounds = c.snap?.campaign?.repair_rounds ?? null
    const camp = c.snap?.campaign
    c.uctx = { target: camp?.pair.to ?? null, agentName: id => (id ? byId.get(id)?.name ?? null : null), repairRounds: rounds, refactor: camp != null && inPlacePair(camp.pair) }
  }
  return c.uctx
}

function campaignPart(c: Ctx, camp: Campaign): CampaignView {
  // The pair line names what it counts only when the detection shows another line count for the
  // same campaign (N9, live L5-av1): the strip shows it at inventory and design, the chat's detection
  // card keeps it after. With the same count (the mockup's data) it is the mockup line.
  const d = c.snap?.detect
  const qualify = !!d && d.kind !== 'general' && d.files > 0 && d.lines !== camp.loc.total
  return part(c.parts, 'campaign', [camp, qualify], () => campaignView(camp, { qualify }))
}

function parkedPart(c: Ctx, camp: Campaign): ParkedView | null {
  return part(c.parts, 'parked', [camp], () => parkedView(camp))
}

function moduleLane(c: Ctx, id: string, section: ModuleLaneView['section']): ModuleLaneView | null {
  const camp = c.snap!.campaign!
  const m = camp.modules.find(x => x.id === id)
  if (!m) return null
  const key = 'm:' + id
  const stats = modStats(m)
  const pct = stats.total ? Math.round(stats.verified / stats.total * 100) : 0
  const expanded = c.ui.open === key
  const rows = section === 'flight' ? rowsFor(c, agentsOn(c, 'module:' + id)) : { agents: [], more: 0, moreText: null, moreAria: null }
  return {
    key, kind: 'module', section, id, name: m.name || id, stats, pct,
    line: LANES.moduleLine(stats.verified, stats.total, stats.failed, stats.parked), tone: stats.failed ? 'bad' : 'run',
    aria: LANES.moduleAria(id, stats.verified, stats.total), expanded, detail: expanded ? moduleDetail(camp, m, unitCtx(c)) : null, ...rows,
  }
}

function lanes(c: Ctx): { lanes: LaneView[]; empty: string | null; upNext: PaneView['upNext']; complete: PaneView['complete'] } {
  const out: LaneView[] = []
  const staff = c.visible.filter(a => a.station == null)
  const camp = c.campaignOn ? c.snap!.campaign! : null
  if (staff.length) {
    const s: StaffLaneView = { key: 'staff', kind: 'staff', section: 'flight', label: LANES.staff(camp?.stage === 'inventory'), sub: LANES.noTask, ...rowsFor(c, staff) }
    out.push(s)
  }
  let next: LaneView[] = []
  let done: LaneView[] = []
  let doneCount = 0
  if (camp) {
    const live = new Set(c.visible.map(a => parseStation(a.station)).filter(s => s?.kind === 'module').map(s => String(s!.id)))
    const ordered = camp.modules.slice().sort((a, b) => a.order - b.order)
    for (const m of ordered) if (live.has(m.id)) { const l = moduleLane(c, m.id, 'flight'); if (l) out.push(l) }
    if (planned(camp)) {
      const rest = ordered.filter(m => !live.has(m.id))
      next = rest.filter(m => !moduleDone(m)).map(m => moduleLane(c, m.id, 'next')).filter((l): l is ModuleLaneView => l != null)
      done = rest.filter(m => moduleDone(m)).map(m => moduleLane(c, m.id, 'done')).filter((l): l is ModuleLaneView => l != null)
    }
    doneCount = done.length
  } else {
    const nextTasks: Task[] = []
    const doneTasks: Task[] = []
    for (const t of c.tasks) {
      if (inFlightTask(t)) out.push(taskLane(c, t, 'flight'))
      else if (t.status === 'pending') nextTasks.push(t)
      if (t.status === 'complete' || t.status === 'abandoned') doneTasks.push(t)
    }
    next = nextTasks.map(t => taskLane(c, t, 'next'))
    // Only the Complete rows on show are made; the head counts them all.
    doneCount = doneTasks.length
    done = (c.ui.completeAll ? doneTasks : doneTasks.slice(0, COMPLETE_SHOWN)).map(t => taskLane(c, t, 'done'))
  }
  // The empty-lanes sentence belongs to a general run (mockup renderLanes: r.kind === 'general');
  // a stopped campaign shows nothing under the orchestrator until its plan has tasks.
  const empty = !c.tasks.length && !camp && !c.finished && c.snap?.run?.kind !== 'translation' ? EMPTY.lanes : null
  let nextHead: ListHead | null = null
  if (next.length) {
    const first = next[0]!
    const ms = first.kind === 'task' ? c.sb.taskById.get(first.id)?.milestone ?? null : null
    const mdef = ms ? c.snap?.plan?.milestones.find(m => m.name === ms) : undefined
    nextHead = { title: LANES.upNext, count: nf(next.length), right: ms ? LANES.due(ms, fmtDue(mdef?.due ?? null)) : null, toggle: null }
  }
  const doneShown = c.ui.completeAll ? done : done.slice(0, COMPLETE_SHOWN)
  const doneHead: ListHead | null = doneCount ? {
    title: LANES.complete, count: nf(doneCount), right: null,
    toggle: doneCount > COMPLETE_SHOWN ? (c.ui.completeAll ? LANES.showFewer : LANES.showAll(doneCount)) : null,
  } : null
  return { lanes: out, empty, upNext: { head: nextHead, rows: next }, complete: { head: doneHead, rows: doneShown } }
}

function lastCheckText(c: Ctx): string {
  const snap = c.snap!
  const chk = snap.health.check
  if (c.kitReason) return KIT_DOWN.lastCheck(c.kitReason, fmtClock(c.asOfMs))
  if (chk.result === 'stale') return FACTS.outOfDate(fmtClock(chk.as_of))
  if (chk.as_of) return FACTS.checked(fmtClock(chk.as_of), checkWord(snap))
  return FACTS.never
}

function activityWords(c: Ctx): string {
  const snap = c.snap!
  const events = snap.health.activity.events
  const agents = agentCount(c)
  const tok = tokensOf(c)
  const parts = [events ? plural(events, 'event') : '', agents ? plural(agents, 'agent') : '', tok ? fmtK(tok) + ' tokens' : ''].filter(Boolean)
  return parts.length ? parts.join(', ') : FACTS.nothingYet
}

function stopCampaignShown(c: Ctx): boolean {
  const camp = c.snap?.campaign
  return c.campaignOn && !!camp && camp.stage === 'running' && !detectShown(c)
}

function detectShown(c: Ctx): boolean {
  const d = c.snap?.detect
  if (!d || d.kind === 'general' || d.stopped || c.finished) return false
  const stage = c.snap?.campaign?.stage
  return stage == null || stage === 'inventory' || stage === 'design'
}

/**
 * Whether a requirement has a test result (passed or failed). Not run, unknown (results could not be
 * read) and static (a tagged test with no result file) are no result: the facts then read "not tested
 * yet", never "0 passing".
 */
function hasTestResult(q: Requirement): boolean {
  return q.covered === 'passed' || q.covered === 'failed'
}

function factsView(c: Ctx): FactsView {
  const snap = c.snap!
  const reqs = snap.requirements ?? []
  const camp = c.campaignOn ? snap.campaign! : null
  const rows: FactRow[] = []
  if (camp && planned(camp)) rows.push({ key: 'units', label: FACTS.units, value: FACTS.unitsVerified(verifiedUnits(camp), totalUnits(camp)), link: null, tone: null })
  else if (reqs.length) {
    const tested = reqs.some(hasTestResult)
    rows.push({ key: 'reqs', label: FACTS.requirements(reqs.length), value: tested ? FACTS.coveredByPassing(reqs.filter(q => q.covered === 'passed').length) : FACTS.notTestedYet, link: 'reqs', tone: null })
  } else rows.push({ key: 'reqs', label: FACTS.requirementsLabel, value: snap.requirements == null && snap.health.unavailable.requirements ? EMPTY.notAvailable(snap.health.unavailable.requirements.message) : EMPTY.requirements, link: null, tone: null })
  rows.push({ key: 'check', label: FACTS.lastGateCheck, value: lastCheckText(c), link: null, tone: null })
  rows.push({ key: 'kit', label: FACTS.kit, value: c.kitReason ? KIT_DOWN.kit(c.kitReason) : FACTS.kitLine(snap.kit.version, snap.config?.mode ?? null), link: null, tone: null })
  rows.push({ key: 'activity', label: FACTS.activity, value: activityWords(c), link: 'log', tone: null })
  const denied = snap.health.guards.denied
  if (denied) rows.push({ key: 'guards', label: FACTS.guards, value: FACTS.blocked(denied), link: 'log', tone: null })
  return { rows, stopCampaign: stopCampaignShown(c) ? FACTS.stopCampaign : null }
}

function factsBar(c: Ctx): FactsBarView {
  const snap = c.snap!
  const reqs = snap.requirements ?? []
  const camp = c.campaignOn ? snap.campaign! : null
  let first: FactsBarView['first']
  if (camp && planned(camp)) first = { text: FACTS.unitsVerifiedBar(verifiedUnits(camp), totalUnits(camp)), link: null, strong: null, tone: null }
  else if (reqs.length) {
    const p = reqs.filter(q => q.covered === 'passed').length
    const f = reqs.filter(q => q.covered === 'failed').length
    const tested = reqs.some(hasTestResult)
    first = { text: FACTS.requirements(reqs.length) + ', ', link: 'reqs', strong: tested ? (f ? FACTS.failing(f) : FACTS.passing(p)) : FACTS.notTestedYet, tone: f ? 'bad' : p ? 'ok' : 'idle' }
  } else first = { text: EMPTY.requirementsShort, link: null, strong: null, tone: 'idle' }
  const chk = snap.health.check
  let check: FactsBarView['check']
  // No time (the kit never answered, a stale check without a time): no lead with a blank clock (requests/A23.md 28);
  // kit down with no time names why, in the words the Facts rows and Health use (L4 v1).
  if (c.kitReason) {
    const clock = fmtClock(c.asOfMs)
    check = clock ? { dot: 'bad', lead: FACTS.barGateResults, text: FACTS.barAsOf(clock) } : { dot: 'bad', lead: '', text: KIT_DOWN.barNoCheck(c.kitReason) }
  } else if (chk.result === 'stale') {
    const clock = fmtClock(chk.as_of)
    check = clock ? { dot: 'wait', lead: FACTS.barChecked, text: FACTS.barOutOfDate(clock) } : { dot: 'wait', lead: '', text: FACTS.barOutOfDateLead }
  }
  else if (!chk.as_of) check = { dot: 'idle', lead: '', text: FACTS.notCheckedYet }
  else {
    const w = checkWord(snap)
    check = { dot: chk.result === 'running' ? 'run' : chk.result === 'failed' ? 'bad' : /warning/u.test(w) ? 'wait' : 'ok', lead: FACTS.barChecked, text: fmtClock(chk.as_of) }
  }
  return { first, check, activity: FACTS.activity }
}

function planRow(c: Ctx, t: Task): PlanRowView {
  const w = c.words.get(t.id)!
  return { key: 'p:' + String(t.id), id: t.id, title: t.title, rail: gs(c, t), word: w.word, tone: w.tone, selected: c.ui.sel === 'task:' + String(t.id), aria: PLAN.taskRowAria(t.id, t.title, w.word) }
}

function healthView(c: Ctx): PlanColumnView['health'] {
  const snap = c.snap!
  const chk = snap.health.check
  const last = c.kitReason ? KIT_DOWN.health(c.kitReason, fmtClock(c.asOfMs)) : chk.result === 'stale' ? FACTS.outOfDate(fmtClock(chk.as_of)) : chk.as_of ? FACTS.checked(fmtClock(chk.as_of), checkWord(snap)) : FACTS.never
  return {
    lastCheck: PLAN.lastCheck(last),
    kit: c.kitReason ? KIT_DOWN.healthKit(c.kitReason, snap.kit.version, snap.config?.mode ?? null) : PLAN.kitMode(snap.kit.version, snap.config?.mode ?? null), guards: PLAN.guards(snap.health.guards.denied),
    activity: PLAN.activity(snap.health.activity.events), stopCampaign: stopCampaignShown(c) ? FACTS.stopCampaign : null,
  }
}

function reqRows(c: Ctx): RequirementRowView[] {
  return (c.snap?.requirements ?? []).map(q => ({ key: q.id, id: q.id, title: q.title, covered: q.covered, word: COVERAGE_WORD[q.covered] }))
}

function planColumn(c: Ctx): PlanColumnView {
  const snap = c.snap
  const una = snap?.health.unavailable ?? {}
  // 'not-planned' is not a failure: the plan simply is not written yet, so the empty line is the
  // ordinary one ("Tasks appear here once the plan is written.", mockup planColumn).
  const reason = (r: Reason | undefined) => (r && r.code !== NOT_PLANNED ? EMPTY.notAvailable(r.message) : null)
  const unavailable = { plan: reason(una.plan), requirements: reason(una.requirements), tasks: reason(una.tasks) }
  const base: PlanColumnView = {
    title: c.campaignOn ? PLAN.campaign : PLAN.plan, loading: null, planFile: null, empty: null, why: null, groups: [], requirements: null,
    campaign: null, parked: null, health: snap ? healthView(c) : { lastCheck: '', kit: '', guards: '', activity: '', stopCampaign: null }, unavailable,
  }
  if (!snap) return { ...base, title: PLAN.plan, loading: PLAN.reading }
  if (c.campaignOn) {
    const camp = snap.campaign!
    return { ...base, campaign: campaignPart(c, camp), parked: parkedPart(c, camp) }
  }
  if (snap.run?.kind === 'translation' && !c.tasks.length) return { ...base, empty: EMPTY.plan }
  const reqs = snap.requirements ?? []
  const cov = reqs.filter(q => q.covered === 'passed').length
  const requirements = { summary: reqs.length ? PLAN.covered(cov, reqs.length) : '', rows: reqRows(c), empty: reqs.length ? null : (unavailable.requirements ?? EMPTY.requirements) }
  if (!c.tasks.length) return { ...base, empty: unavailable.tasks ?? EMPTY.plan, requirements }
  const groups: MilestoneGroupView[] = []
  const byName = new Map<string, MilestoneGroupView>()
  const doneIn = new Map<MilestoneGroupView, number>()
  for (const t of c.tasks) {
    const name = t.milestone ?? ''
    let g = byName.get(name)
    if (!g) {
      const m = snap.plan?.milestones.find(x => x.name === name)
      g = { key: 'ms:' + name, name: name || PLAN.noMilestone, due: m?.due ? PLAN.due(fmtDue(m.due)) : '', overdue: !!m?.overdue, progress: '', rows: [] }
      groups.push(g); byName.set(name, g); doneIn.set(g, 0)
    }
    g.rows.push(planRow(c, t))
    if (t.status === 'complete') doneIn.set(g, doneIn.get(g)! + 1)
  }
  for (const g of groups) g.progress = PLAN.ofDone(doneIn.get(g)!, g.rows.length)
  return {
    ...base,
    planFile: snap.plan?.file ? { name: baseName(snap.plan.file), path: snap.plan.file } : null,
    why: snap.plan?.file ? PLAN.whyOrder : null,
    groups, requirements,
  }
}

function selection(c: Ctx, sel: string | null): SelectionView | null {
  if (!sel || !c.snap) return null
  const snap = c.snap
  const at = sel.indexOf(':')
  const kind = at < 0 ? sel : sel.slice(0, at)
  const id = at < 0 ? '' : sel.slice(at + 1)
  if (kind === 'task') {
    const t = c.sb.taskById.get(Number(id))
    if (!t) return null
    const w = c.words.get(t.id)!
    const folded = foldedOn(c, t.id, t.status === 'complete')
    return {
      kind: 'task', key: sel, kicker: DETAIL.taskKicker(t.id, t.milestone), title: t.title, word: w.word, tone: w.tone,
      detail: taskDetail(t, detailCtx(c, true)), agents: agentsOn(c, 'task:' + String(t.id)).map(a => agentRow(a, c.now)), agentsTitle: DETAIL.agentsOnTask,
      empty: EMPTY.agents, folded: folded ? DETAIL.folded(folded) : null,
    }
  }
  if (kind === 'orch') {
    const o = orchView(c.input, c.agents, orchOpts(c))
    return {
      kind: 'orch', key: sel, kicker: DETAIL.orchKicker, title: DETAIL.orchestrator,
      status: DETAIL.orchState[o.status], dot: o.status === 'done' ? 'ok' : o.status === 'waiting' ? 'wait' : o.status === 'paused' ? 'idle' : 'run',
      model: c.input.session.modelLabel, doing: o.activity, recent: c.log.slice(0, 10), empty: EMPTY.recent,
    }
  }
  if (kind === 'agent') {
    const a = c.agents.find(x => x.id === id)
    if (!a) return null
    const st = a.station ? stationName(a.station) : DETAIL.phaseWork
    const s = parseStation(a.station)
    const from = a.handoffFrom ? c.agents.find(x => x.id === a.handoffFrom)?.name ?? null : null
    return {
      kind: 'agent', key: sel, agentId: a.id, kicker: `${st}${a.attempt > 1 ? `, attempt ${String(a.attempt)}` : ''}`, title: a.name,
      status: cap(AGENT_WORD[a.status]), dot: agentTone(a.status),
      station: s ? { label: stationName(a.station), sel: s.kind === 'task' ? 'task:' + String(s.id) : 'mod:' + s.id } : null,
      model: a.model ?? c.input.session.modelLabel, tokens: DETAIL.tokens(a.tokens), elapsed: agentRow(a, c.now).elapsed,
      startedBy: from ? DETAIL.handoffFrom(from) : DETAIL.orchestrator,
      history: a.recent.slice(0, 12).map((h, i) => ({ time: fmtClock(h.at), text: h.text, current: i === 0 })),
      lastError: a.status === 'failed' ? (a.lastError ?? a.activity) : null,
    }
  }
  if (kind === 'req') {
    const q = snap.requirements?.find(x => x.id === id)
    const cited = c.tasks.filter(t => t.requirements.includes(id)).map(t => ({ id: t.id, title: t.title, ring: gs(c, t) }))
    return {
      kind: 'req', key: sel, requirementId: id, kicker: `${id}${q?.file ? ', ' + q.file : ''}`, title: q?.title ?? id,
      covered: q?.covered ?? 'unknown', word: COVERAGE_WORD[q?.covered ?? 'unknown'], citedBy: cited, empty: EMPTY.citedBy,
    }
  }
  if (kind === 'reqs') {
    const reqs = snap.requirements ?? []
    const file = reqs[0]?.file ?? null
    return { kind: 'reqs', key: sel, title: PLAN.requirements, summary: reqs.length ? DETAIL.reqsSummary(reqs.length, file, reqs.filter(q => q.covered === 'passed').length) : EMPTY.requirements, rows: reqRows(c) }
  }
  if (kind === 'log') {
    const f = c.ui.actFilter
    return {
      kind: 'log', key: sel, title: DETAIL.activity, filter: f,
      filters: DETAIL.filters.map(([k, l]) => ({ id: k, label: l, pressed: k === f })), entries: filterLog(c.log, f), empty: EMPTY.filter,
    }
  }
  const camp = snap.campaign
  if (kind === 'mod' || kind === 'modlist') {
    const m = camp?.modules.find(x => x.id === id)
    if (!camp || !m) return null
    const ctx = unitCtx(c)
    // Every unit of the module (mockup detailHTML 'mod'); the rows no agent works on are kept while
    // the campaign block is the same object (interned) and, when it changes, every unit that did not
    // move keeps its row object (the view's, written back after share); the active ones are made
    // each derive.
    const base = part<ModuleStateRows>(c.parts, 'modrows:' + id, [camp, m, ctx.target], prev => moduleStateRows(camp, m, ctx.target, prev))
    return {
      kind: 'mod', key: sel, kicker: DETAIL.moduleKicker(id), title: m.name || id, stats: modStats(m),
      units: moduleUnitRows(camp, m, ctx, base), detail: moduleDetail(camp, m, ctx),
    }
  }
  if (kind === 'unit') {
    if (!camp) return null
    const index = Number(id)
    const act = camp.active.find(u => u.index === index || u.id === id)
    const park = camp.parked.find(p => p.index === index || p.id === id)
    const state = act?.step ?? (park ? 'parked' : unitStateAt(camp, index))
    if (state == null) return null
    const module = act?.module ?? park?.module ?? moduleAt(camp, index) ?? ''
    const name = act?.name ?? park?.name ?? CAMPAIGN.unnamed(module, index + 1)
    const steps = act?.state_by_step ? act.state_by_step.slice() : stepStates(state, false, stepsRan(camp), state === 'parked' ? parkedStep(park?.reason) : 2)
    const eqOk = state === 'reviewing' || state === 'verified' || state === 'integrated'
    const worker = act?.agent ? c.agents.find(a => a.id === act.agent) : undefined
    return {
      kind: 'unit', key: sel, index: act?.index ?? park?.index ?? index, unitId: act?.id ?? park?.id ?? null,
      kicker: DETAIL.unitKicker(module), title: name, state, stateWord: cap(unitStateText(state, inPlacePair(camp.pair))),
      dot: state === 'failed' ? 'bad' : state === 'parked' ? 'wait' : eqOk ? 'ok' : 'run', steps, trackAria: trackAria(steps),
      agent: unitCtx(c).agentName(act?.agent ?? null), message: act?.message ?? park?.reason ?? null, parked: state === 'parked',
      model: worker?.model ?? c.input.session.modelLabel,
    }
  }
  if (kind === 'inflight') {
    if (!camp) return null
    const ctx = unitCtx(c)
    return { kind: 'inflight', key: sel, title: CAMPAIGN.unitsInFlight, summary: DETAIL.inflightSummary(inFlightCount(camp), totalUnits(camp)), rows: camp.active.map(u => unitRow(u, ctx)) }
  }
  if (kind === 'group') {
    const complete = id === 'complete'
    const ts = c.tasks.filter(t => (complete ? t.status === 'complete' : t.status === 'pending'))
    return { kind: 'group', key: sel, title: DETAIL.groupTitle(ts.length, complete), rows: ts.map(t => planRow(c, t)) }
  }
  return null
}

function orchOpts(c: Ctx) {
  const k = c.snap?.now?.kind
  return {
    waiting: k === 'approval' || k === 'question' || k === 'held' || c.snap?.run?.state === 'waiting_human' || c.snap?.run?.state === 'held',
    paused: c.paused, finished: c.finished, nowTitle: c.snap?.now?.title ?? null, kitDown: c.kitDown,
  }
}

function inspector(c: Ctx, benchView: PaneView['bench']): InspectorView {
  const sel = selection(c, c.ui.sel)
  const recent = { title: DETAIL.recent, entries: c.log.slice(0, 6), empty: EMPTY.recent }
  if (c.campaignOn && c.snap?.campaign?.stage === 'running') {
    const units = benchView ? { ...benchView, title: CAMPAIGN.unitsInFlight } : null
    return { selection: sel, close: DETAIL.close, flight: null, units: units ?? { title: CAMPAIGN.unitsInFlight, count: CAMPAIGN.none, slots: [], more: null, inFlight: 0 }, recent }
  }
  const fl = c.tasks.filter(inFlightTask)
  return { selection: sel, close: DETAIL.close, flight: fl.length ? { title: DETAIL.tasksInFlight, count: nf(fl.length), rows: fl.map(t => planRow(c, t)) } : null, units: null, recent }
}

/** The station list, the same array while the snapshot (and, for modules, which ones have agents) is. */
function stationsAll(c: Ctx): readonly StationEntry[] {
  const camp = c.campaignOn ? c.snap!.campaign! : null
  if (camp) {
    if (!planned(camp)) return NO_STATIONS
    const live = new Set(c.visible.map(a => a.station))
    const ordered = camp.modules.slice().sort((a, b) => a.order - b.order)
    const liveKey = ordered.filter(m => live.has('module:' + m.id)).map(m => m.id).join('\u0001')
    return part(c.parts, 'stations', [camp, liveKey], () => ordered.map((m): StationEntry => {
      const s = modStats(m)
      return { key: 's:' + m.id, kind: 'mod', id: m.id, done: moduleDone(m), fl: live.has('module:' + m.id) || s.active > 0 }
    }))
  }
  return part(c.parts, 'stations', [c.snap, c.snap?.rev], () => taskStations(c.snap?.plan?.milestones ?? [], c.tasks))
}

/**
 * The general run's stations (mockup stationsDisplay): one position for every task id the plan
 * lists, in plan order, before that task exists (a slot), so stations already drawn keep their
 * place as planned tasks arrive; tasks the plan does not list follow in snapshot order. Without a
 * listed plan, the tasks in snapshot order.
 */
function taskStations(milestones: readonly { tasks: readonly number[] }[], tasks: readonly Task[]): StationEntry[] {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const entry = (t: Task): StationEntry => ({ key: 's:' + String(t.id), kind: 'task', id: t.id, done: t.status === 'complete', fl: inFlightTask(t) })
  const out: StationEntry[] = []
  const listed = new Set<number>()
  for (const m of milestones) for (const id of m.tasks) {
    if (listed.has(id)) continue
    listed.add(id)
    const t = byId.get(id)
    out.push(t ? entry(t) : { key: 's:' + String(id), kind: 'slot', id, done: false, fl: false })
  }
  for (const t of tasks) if (!listed.has(t.id)) out.push(entry(t))
  return out
}

function mapView(
  c: Ctx, memo: ModelMemo, box: { w: number; h: number }, stationSeen: ReadonlyMap<string, { station: string | null; since: number }>,
  pend: { list: readonly PendingPulse[]; wall: number; replay: boolean },
): { view: MapView; seats: ModelMemo['seats']; folded: string[]; pending: readonly PendingPulse[]; wake: number | null } {
  const snap = c.snap!
  const camp = c.campaignOn ? snap.campaign! : null
  const isT = !!camp || (snap.run?.kind === 'translation' && !c.stopped)
  const staffCount = c.visible.filter(a => a.station == null).length
  const stations = stationsAll(c)
  // The geometry changes only with the box, the station list or the staff stack (D.1).
  const L = part(c.parts, 'layout', [box.w, box.h, stations, staffCount], () => layout(box.w, box.h, stations, staffCount))
  const seatAgents: SeatAgent[] = c.visible.map(a => ({
    id: a.id, stationKey: a.stationKey, startedAt: a.startedAt, endedAt: a.endedAt,
    lingering: a.lingering, working: a.status === 'running',
    stationSince: stationSeen.get(a.id)?.since ?? 0,
  }))
  const sr = assignSeats(memo.seats, L, seatAgents, c.now)
  const folded = new Set(sr.folded)
  const P = new Map<string, { x: number; y: number }>()
  P.set('orch', { x: L.cx, y: L.cy })
  for (const s of L.st) if (s.kind !== 'slot') P.set(s.key, s)
  const nodes: MapNodeView[] = []
  const o = orchView(c.input, c.agents, orchOpts(c))
  nodes.push({ kind: 'orch', key: 'orch', x: L.cx, y: L.cy, selected: c.ui.sel === 'orch', sel: 'orch', aria: o.aria, status: o.status, activity: o.activity, labelWidth: L.orchLW })
  for (const s of L.st) {
    if (s.kind === 'slot') continue                 // a reserved position draws nothing
    if (s.kind === 'group') {
      const complete = s.group === 'complete'
      nodes.push({ kind: 'group', key: s.key, x: s.x, y: s.y, selected: false, sel: 'group:' + s.group, aria: MAP.groupAria(s.n, complete), group: s.group, n: s.n, title: MAP.group(s.n, complete), sub: MAP.groupSub(complete) })
    } else if (s.kind === 'mod') {
      const m = camp!.modules.find(x => x.id === s.id)!
      const st = modStats(m)
      const nlive = agentsOn(c, 'module:' + m.id).length
      const tone: Tone = st.failed ? 'bad' : st.verified === st.total ? 'ok' : nlive ? 'run' : 'idle'
      nodes.push({
        kind: 'mod', key: s.key, x: s.x, y: s.y, selected: c.ui.sel === 'mod:' + m.id, sel: 'mod:' + m.id,
        aria: MAP.moduleAria(m.id, st.verified, st.total, st.parked, nlive), id: m.id,
        pct: st.total ? Math.round(st.verified / st.total * 100) : 0, stats: st, line: MAP.moduleLine(st.verified, st.total), lineTone: tone,
        parked: st.parked ? MAP.parkedSuffix(st.parked) : null,
      })
    } else {
      const t = c.sb.taskById.get(s.id as number)!
      const w = c.words.get(t.id)!
      const f = foldedOn(c, t.id, t.status === 'complete')
      const selected = c.ui.sel === 'task:' + String(t.id)
      nodes.push(part(c.parts, 'mapst:' + s.key, [t, w, f, selected, s.x, s.y], (): MapNodeView => {
        const words = GATES.map(g => { const g2 = t.gates.find(x => x.key === g.key); return gateWord(g2?.status ?? 'pending', g2?.attempt ?? 0) })
        const gatesText = GATES.map((g, i) => `${g.id} ${g.name}: ${words[i]!.toLowerCase()}`).join('; ')
        return {
          kind: 'task', key: s.key, x: s.x, y: s.y, selected, sel: 'task:' + String(t.id),
          aria: MAP.taskAria(t.id, t.title, w.word, gatesText), id: t.id, title: t.title, ring: gs(c, t), word: w.word, tone: w.tone,
          done: f && t.status !== 'complete' ? MAP.doneSuffix(f) : null, pending: t.status === 'pending',
          tip: { title: MAP.tipTitle(t.id), rows: GATES.map((g, i) => ({ status: t.gates.find(x => x.key === g.key)?.status ?? 'pending', id: g.id, text: MAP.tipRow(g.name, words[i]!) })) },
        }
      }))
    }
  }
  if (!L.st.length && !c.finished && !c.stopped) {
    L.ghosts.forEach((g, i) => nodes.push({ kind: 'ghost', key: 'ghost:' + String(i), x: g.x, y: g.y, selected: false, sel: null, aria: '', text: i === 1 ? (isT ? EMPTY.mapGhostModules : EMPTY.mapGhostTasks) : null }))
  }
  const edges: MapEdgeView[] = []
  const agentPos = new Map<string, { x: number; y: number; st: string | null }>()
  for (const a of c.visible) {
    if (folded.has(a.id)) continue
    if (a.station == null) {
      const k = sr.state.staffSeats.get(a.id)
      if (k == null) continue
      agentPos.set(a.id, { x: L.staffX, y: staffY(L, k), st: null })
    } else {
      const k = sr.state.seats.get(a.id)
      if (k == null || k < 0) continue
      agentPos.set(a.id, { x: L.ax, y: seatY(L, k), st: sr.state.seatStation.get(a.id) ?? null })
    }
  }
  const rootId = c.input.tree?.id ?? null
  for (const a of c.visible) {
    const p = agentPos.get(a.id)
    if (!p) continue
    // A new node enters from its spawner (mockup renderMap): the handing-off or parent agent when it
    // is on the map, else its station, else the orchestrator.
    const spawner = a.handoffFrom ?? (a.parentId != null && a.parentId !== rootId && a.parentId !== ROOT_AGENT ? a.parentId : null)
    const stKey = a.stationKey != null && P.has(a.stationKey) ? a.stationKey : null
    const enterFrom = spawner != null && spawner !== a.id && agentPos.has(spawner) ? 'a:' + spawner : stKey ?? 'orch'
    nodes.push({
      kind: 'agent', key: 'a:' + a.id, x: p.x, y: p.y, selected: c.ui.sel === 'agent:' + a.id, sel: 'agent:' + a.id,
      aria: MAP.agentAria(nameOfAgent(a), a.station ? stationName(a.station) : '', AGENT_WORD[a.status], a.activity),
      agentId: a.id, status: a.status, glyph: a.glyph, name: a.name, attempt: a.attempt > 1 ? a.attempt : null, from: a.from, fromLabel: a.from ? cap(a.from) : null,
      activity: a.activity, staff: a.station == null, labelWidth: a.station == null ? L.staffLW : L.agW, station: p.st, ripple: a.status === 'failed',
      enterFrom,
    })
  }
  // "+n more working" (mockup renderMap): every working agent with a station but no seat, also when its station is not on the map.
  let overflow = 0
  for (const a of c.visible) if (!folded.has(a.id) && a.station != null && a.status === 'running' && !((sr.state.seats.get(a.id) ?? -1) >= 0)) overflow++
  if (overflow) nodes.push({ kind: 'chip', key: 'chip:more', x: L.ax, y: seatY(L, L.S - 1) + 30, selected: false, sel: 'log', aria: MAP.moreWorkingLabel(overflow), text: MAP.moreWorking(overflow) })
  if (sr.staffOver) nodes.push({ kind: 'chip', key: 'chip:staff', x: L.staffX, y: staffY(L, Math.max(0, L.maxStaff - 1)) + 30, selected: false, sel: 'log', aria: MAP.moreStaff(sr.staffOver), text: MAP.moreStaff(sr.staffOver) })
  // Edges: keyed; a worker's edge key carries its station, so a move fades the old edge and draws a new one.
  for (const s of L.st) {
    if (s.kind === 'slot') continue
    const isDone = s.kind === 'group' ? s.group === 'complete' : s.done
    const liveS = s.kind === 'mod' ? agentsOn(c, 'module:' + String(s.id)).length > 0 : s.kind === 'task' && (() => { const t = c.sb.taskById.get(s.id as number); return t?.status === 'in_progress' || t?.status === 'review' })()
    edges.push({ key: 'e:' + s.key, d: curve(L.cx + 30, L.cy, s.x - 25, s.y), cls: c.finished || isDone ? 'done' : liveS ? 'live' : '' })
  }
  for (const a of c.visible) {
    const p = agentPos.get(a.id)
    if (!p) continue
    const cls: MapEdgeView['cls'] = c.finished ? 'done' : a.status === 'running' ? 'live' : a.status === 'failed' ? 'fail' : 'done'
    if (a.station == null) { edges.push({ key: 'e:a:' + a.id, d: staffEdge(L.cx, L.cy, p.x, p.y), cls }); continue }
    const sp = p.st ? P.get(p.st) : undefined
    if (!sp) continue
    edges.push({ key: 'e:a:' + a.id + ':' + String(p.st), d: curve(sp.x + 34 + L.stW + 6, sp.y, p.x - 16, p.y), cls })
  }
  // Handoff pulses (handoffPulses): the waiting ones whose two agents are drawn. A replayed step
  // draws none for real (mockup `!instant`), so its pulses keep waiting for a frame that paints.
  const pulses: MapView['pulses'] = []
  let drawn: PendingPulse[] | null = null
  for (let i = 0; i < pend.list.length; i++) {
    const p = pend.list[i]!
    const a = agentPos.get(p.from), b = agentPos.get(p.to)
    if (!a || !b) continue
    pulses.push({ key: p.key, d: handoffArc(a, b) })
    if (p.wall == null && !pend.replay) (drawn ??= pend.list.slice())[i] = { ...p, wall: pend.wall }
  }
  const pending: readonly PendingPulse[] = drawn ?? pend.list
  const lit = !c.finished && !c.paused && c.working.length > 0
  const view: MapView = {
    W: L.W, H: L.H, cx: L.cx, cy: L.cy, ax: L.ax, stW: L.stW, agW: L.agW, span: L.span, nodes, edges, pulses, glow: lit,
    orbits: [0.55, 1].map(f => ({ rx: Math.max(0, (L.ax - L.cx - 60) * f), ry: Math.max(0, (L.span / 2) * f) })),
    legend: {
      items: [{ tone: 'run', text: MAP.legend[0] }, { tone: 'ok', text: MAP.legend[1] }, { tone: 'wait', text: MAP.legend[2] }, { tone: 'bad', text: MAP.legend[3] }],
      rings: isT ? MAP.ringsModules : MAP.ringsTasks, asOf: mapAsOf(c.kitDown, c.asOfMs), maxWidth: Math.max(160, L.ax - 60),
    },
    nodesLabel: MAP.nodesLabel(isT),
    table: mapTableView(c, folded),
    scrolls: L.scrolls,
  }
  return { view, seats: sr.state, folded: sr.folded, pending, wake: nextReseatAt(sr.state, seatAgents, c.now) }
}

/**
 * The hidden agents table (mockup updateMapTable, run on every full-screen render whichever view
 * shows): every drawn agent but those a full seat column folds in this pass. The Doing cell is what
 * the agent does, also while its row reads Paused.
 */
function mapTableView(c: Ctx, skip?: ReadonlySet<string>): MapTableView {
  const rows: string[][] = []
  for (const a of c.visible) {
    if (skip?.has(a.id)) continue
    rows.push([a.name, a.role, a.station ? stationName(a.station) : MAP.table.noTask, AGENT_WORD[a.status], a.rawActivity, fmtClock(a.startedAt)])
  }
  return { caption: MAP.table.caption, head: MAP.table.head, rows }
}

/**
 * The setup card's body names the profile the setup will use (A09 p5): the held choice or the
 * "Default for new repos" as the shell passes it (`ui.setupProfile`), so it never contradicts the
 * card's "Preset:" line; before the settings read answers, the snapshot's profile, else the mockup's
 * "standard".
 */
function stateScreen(snap: AidlcSnapshot, screen: PaneView['screen'], setupProfile: string | null): StateScreenView | null {
  if (screen === 'off') {
    // Switched off on the Plugins page: no command and no Turn on link (neither can work there).
    if (snap.now?.key === PLUGIN_OFF_KEY) {
      const p = STATE_SCREEN.pluginOff
      return { kind: 'off', heading: p.heading, lines: [...p.lines], examples: [], after: p.after, command: null, turnOn: null, primary: null, secondary: null, note: null, trackLabel: p.trackLabel }
    }
    const s = STATE_SCREEN.off
    return { kind: 'off', heading: s.heading, lines: [...s.lines], examples: [...s.examples], after: s.after, command: s.command, turnOn: s.turnOn, primary: null, secondary: null, note: null, trackLabel: s.trackLabel }
  }
  if (screen === 'notSetUp') {
    const s = STATE_SCREEN.notSetUp
    return { kind: 'notSetUp', heading: s.heading(snap.workspace.name), lines: [s.body(250, setupProfile ?? snap.config?.profile ?? 'standard')], examples: [], after: null, command: null, turnOn: null, primary: s.setup, secondary: s.preview, note: s.note, trackLabel: null }
  }
  return null
}

/** Announcements (13): agent started or failed, approval needed, task complete, run complete. */
/** The end announcement: a campaign's words when the run that ended was a campaign (see `campaignRun`). */
function announceComplete(snap: AidlcSnapshot | null): string {
  if (!campaignRun(snap)) return ANNOUNCE.runComplete
  return ANNOUNCE.campaignComplete(snap?.campaign != null && inPlacePair(snap.campaign.pair))
}

function announcements(c: Ctx, memo: ModelMemo): { messages: string[]; seenAgents: Map<string, { status: AgentInfo['status']; attempt: number }>; seenComplete: ReadonlySet<number> } {
  const messages: string[] = []
  const seenAgents = new Map<string, { status: AgentInfo['status']; attempt: number }>()
  for (const a of c.agents) {
    const prev = memo.seenAgents.get(a.id)
    seenAgents.set(a.id, prev && prev.status === a.status && prev.attempt === a.attempt ? prev : { status: a.status, attempt: a.attempt })
    if (!memo.started) continue
    if (!prev) messages.push(a.attempt > 1 ? ANNOUNCE.retrying(a.name) : ANNOUNCE.started(a.name))
    else if (prev.attempt < a.attempt && a.status === 'running') messages.push(ANNOUNCE.retrying(a.name))
    else if (prev.status !== 'failed' && a.status === 'failed') messages.push(ANNOUNCE.failed(a.name, a.activity))
  }
  // The complete task ids of this snapshot (made once per snapshot).
  const seenComplete = c.sb.completeIds
  if (memo.started && memo.seenComplete !== seenComplete) {
    for (const t of c.tasks) if (t.status === 'complete' && !memo.seenComplete.has(t.id)) messages.push(ANNOUNCE.taskComplete(t.id))
  }
  if (memo.started && c.complete && !memo.seenFinished) messages.push(announceComplete(c.snap))
  return { messages, seenAgents, seenComplete }
}

export interface DeriveResult { view: PaneView; memo: ModelMemo }

/** The whole view, keyed and shared with the previous one (D.1). */
export function derive(inputIn: PaneInput, uiIn: Partial<PaneUi>, now: number, memoIn?: ModelMemo | null, opts?: DeriveOptions): DeriveResult {
  const memo = memoIn ?? EMPTY_MEMO
  // Wall time (the activity throttle, the announcements, the pulse window): the pane clock unless
  // the caller passes another. One clock: its due times join `wakeAt`; two: they go to `wallWakeAt`.
  const wall = opts?.wall ?? now
  const oneClock = wall === now
  const replay = opts?.replay === true
  const ui: PaneUi = { ...DEFAULT_UI, ...uiIn }
  const P: Parts = { prev: memo.parts, next: new Map() }
  const snap = internSnapshot(P, inputIn.snapshot)
  const input: PaneInput = snap === inputIn.snapshot ? inputIn : { ...inputIn, snapshot: snap }
  const rev = snap?.rev ?? null
  const tick = Math.floor(now / 1000) * 1000
  const full = input.host.fullscreen
  const kind = full ? fullLayoutKind(ui.paneWidth) : 'docked'
  const lanesLayout = !full || kind === 'narrow'
  const screen: PaneView['screen'] = !snap ? 'loading' : !snap.session.active ? 'off' : !snap.workspace.installed ? 'notSetUp' : 'pane'
  const sb = part(P, 'snap', [snap, rev], () => snapBundle(snap))
  const phases = sb.phases
  const kitReason = snap ? kitDownReason(snap.kit) : null
  const kitDown = kitReason !== null
  const stale = snap?.health.check.result === 'stale'
  const paused = snap?.run?.state === 'paused'
  const finished = snap?.run?.state === 'finished'
  const complete = runComplete(snap)
  const stopped = !!snap?.detect?.stopped
  const campaignOn = !!snap?.campaign && !stopped && snap.campaign.stage !== 'cancelled'
  const tasks = snap?.tasks ?? []
  const history = snap?.team.history ?? NO_HISTORY
  const segs = part(P, 'segs', [history], () => segmentsByAgent(history))
  const ar = collectAgents({
    input, now, tick, paused, taskComplete: id => sb.completeIds.has(id), forcedFold: memo.forcedFold,
    shown: memo.shown, stationSeen: memo.stationSeen, handoffSeen: memo.handoffSeen, firstRun: !memo.started, segs,
    lingerMs: ui.lingerMs, failedLingerMs: ui.failedLingerMs, wall, instant: replay, resumedAt: memo.resumedAt ?? null,
  })
  // The run went on after a pause (or the pane first sees it going): agents interrupted before now
  // belong to an earlier pause from the next derive on.
  const resumedAt = snap && !paused && (memo.sawPaused === true || memo.resumedAt == null) ? now : memo.resumedAt ?? null
  const sawPaused = snap ? paused : memo.sawPaused === true
  let agents = ar.agents
  const approvalOpen = !!snap && (snap.now?.kind === 'approval' || snap.approvals.some(a => a.kind === 'design'))
  const c: Ctx = {
    input, snap, ui, now, tick, full, lanesLayout, kitDown, kitReason, stale, paused, finished, complete, campaignOn, stopped, phases,
    cur: sb.cur, agents, visible: agents.filter(a => a.visible), working: [], idx: indexAgents(agents, paused), words: new Map(), tasks,
    approvalOpen, asOfMs: sb.asOfMs, log: [], parts: P, sb, uctx: null,
  }
  const agentFields = agentsKey(agents)
  // Map first (full screen): a full seat column may fold the oldest lingering agent at once (6.3 rule 4).
  let seats = memo.seats
  let forcedFold: ReadonlySet<string> = memo.forcedFold
  if (forcedFold.size) {
    const ids = new Set(agents.map(a => a.id))
    if ([...forcedFold].some(id => !ids.has(id))) forcedFold = new Set([...forcedFold].filter(id => ids.has(id)))
  }
  const hp = snap ? handoffPulses(snap, memo, rev ?? 0, wall, input.tree) : { pending: memo.pulses, seenEdges: memo.seenEdges }
  const seenEdges = hp.seenEdges
  let pulses = hp.pending
  let map: MapView | null = null
  let wakeAt: number | null = ar.wakeAt
  const wake = (t: number | null) => { if (t != null && t > now && (wakeAt == null || t < wakeAt)) wakeAt = t }
  let wallWakeAt: number | null = null
  const wallWake = (t: number | null) => {
    if (oneClock) { wake(t); return }
    if (t != null && t > wall && (wallWakeAt == null || t < wallWakeAt)) wallWakeAt = t
  }
  wallWake(ar.wallWakeAt)
  c.working = c.visible.filter(a => a.status === 'running')
  // Task words (a paused run keeps each task's last word, 9.6), made again only when the snapshot,
  // the pause or a live retry changes.
  let retryKey = ''
  for (const [id, n] of c.idx.retry) retryKey += `${String(id)}:${String(n)};`
  const prevWords = memo.parts.get('words')?.value
  c.words = part(P, 'words', [snap, rev, paused, paused ? memo.pausedWords : null, retryKey], () => {
    const out = new Map<number, TaskWord>()
    for (const t of tasks) out.set(t.id, taskStatusWord(t, { paused, pausedWord: memo.pausedWords.get(t.id), retryAttempt: retryOn(c, t.id) }))
    return out
  })
  let pausedWords = memo.pausedWords
  if (!paused && c.words !== prevWords) {
    const next = new Map(memo.pausedWords)
    for (const [id, w] of c.words) next.set(id, w.word)
    pausedWords = next
  }
  // The list and what it keeps for the next derive; the kept lines are those of the derive this part was made in.
  const lg = part(P, 'log', [snap, rev, agentFields], () => deriveLog(snap, agents, memo.logKeep))
  const log = lg.log
  c.log = log
  // A replayed step draws nothing (mockup fastForward / applyStep: assignSeats runs only from
  // renderMap), so it seats nobody and forces no fold: the seats and forced folds are carried as
  // they were and the first drawn derive after the replay seats the agents still drawn, once.
  if (!replay && screen === 'pane' && full && !lanesLayout && ui.view === 'map' && ui.mapBox && ui.mapBox.w > 0 && ui.mapBox.h > 0) {
    const m = mapView(c, memo, ui.mapBox, ar.stationSeen, { list: pulses, wall, replay })
    map = m.view; seats = m.seats; pulses = m.pending; wake(m.wake)
    if (m.folded.length) {
      forcedFold = new Set([...forcedFold, ...m.folded])
      agents = agents.map(a => (m.folded.includes(a.id) ? { ...a, visible: false, lingering: false } : a))
      c.agents = agents; c.visible = agents.filter(a => a.visible); c.idx = indexAgents(agents, paused)
      c.working = c.visible.filter(a => a.status === 'running')
    }
  }
  // The agents table exists whenever the full-screen layout is drawn, under the timeline too
  // (mockup: #r-maptable sits in the map wrap, outside both views); the map carries the same object.
  const mapTable: MapTableView | null = map ? map.table : screen === 'pane' && full && !lanesLayout && snap ? mapTableView(c) : null
  const loadFailed = !snap && (ui.loadFailed || (ui.loadingSince != null && now - ui.loadingSince >= LOAD_LIMIT_MS))
  if (!snap && ui.loadingSince != null && !ui.loadFailed) wake(ui.loadingSince + LOAD_LIMIT_MS)
  const camp = campaignOn ? snap!.campaign! : null
  const phaseName = (phases[c.cur] ?? phases[0]!).full
  // A stopped campaign plans its work as ordinary tasks: the stopped card (NOW_CARDS.stopped, whose
  // key is always STOPPED_NOW_KEY) reads "Planning" (mockup nowCard), and so does any working card
  // until the run is past planning; later working cards name their phase.
  const planningAt = phases.findIndex(p => p.key === 'planning')
  const nowPhase = stopped && planningAt >= 0 && (snap?.now?.key === STOPPED_NOW_KEY || c.cur <= planningAt) ? phases[planningAt]!.full : phaseName
  const orch = orchView(input, c.agents, orchOpts(c))
  const now_ = !snap ? loadingNow(ui, now) : screen === 'pane'
    ? nowView(snap, {
      ui, kitDown, phaseName: nowPhase, working: c.working.length,
      // An interrupted root (Paused) works no more than an idle one.
      orchIdle: input.tree != null && (orch.status === 'done' || orch.status === 'paused'),
      stoppedPhase: planningAt >= 0 ? phases[planningAt]!.full : phaseName,
    })
    : null
  const benchR = camp && camp.stage === 'running' ? benchFor(camp, memo.bench, unitCtx(c)) : { view: null, slots: memo.bench.slice() }
  const ln = snap ? lanes(c) : { lanes: [], empty: null, upNext: { head: null, rows: [] }, complete: { head: null, rows: [] } }
  // The one 1 Hz clock (11.2, D.1) runs only while something works: the tab is visible, the run is
  // neither paused nor finished, and a drawn agent has not ended and is running, provisioning or
  // waiting. Ended, failed and paused agents show frozen elapsed times; folds wake by wakeAt.
  const clock = screen === 'pane' && input.host.visible && !finished && !paused
    && c.visible.some(a => a.endedAt == null && (a.status === 'running' || a.status === 'provisioning' || a.status === 'waiting'))
  const flags = { kitDown, stale, paused, finished, campaign: campaignOn, stopped, reducedMotion: input.host.reducedMotion, hidden: !input.host.visible, clock, ...dockedWidthFlags(ui.paneWidth) }
  const detect = snap ? detectView(c) : null
  const layerSel = !full || lanesLayout ? ui.layer : null
  const layerView = layerSel ? selection(c, layerSel) : null
  const layerKey = layerSel ? (layerSel.split(':')[0] ?? '') as keyof typeof DETAIL.layerTitle : null
  const layerTitle = layerKey ? DETAIL.layerTitle[layerKey] ?? '' : ''
  const runStart = toMs(snap?.run?.started_at)
  const runEnd = finished ? toMs(snap?.run?.ended_at) ?? tick : null
  const orchState = finished ? 'done' as const : paused ? 'paused' as const : 'running' as const
  // The timeline in two parts (D.1): the base (segments, lanes, attempts, words, links, footer) is
  // made again only when the history, the edges or an agent's state changes; the frame (span,
  // folding, positions, ticks) once per tick of the 1 Hz clock.
  const tlBase = screen === 'pane' && full && !lanesLayout && ui.view === 'timeline' && snap
    ? part(P, 'tlbase', [snap.team.history, snap.team.edges, agentFields], () => timelineBase({
      history: snap.team.history, edges: snap.team.edges,
      agents: c.agents.map(a => ({ id: a.id, name: a.name, status: a.status, attempt: a.attempt, startedAt: a.startedAt, endedAt: a.endedAt })),
      now: tick,
    }))
    : null
  const timeline = tlBase ? part(P, 'timeline', [tlBase, runStart, runEnd, orchState, tick], () => timelineFrame(tlBase, { runStart, runEnd, orch: orchState, now: tick })) : null
  const chatStatus = orch.status === 'done' ? CHAT.status.idle : orchOpts(c).waiting ? CHAT.status.waiting : orch.status === 'paused' ? CHAT.status.paused : CHAT.status.working
  const { done: tasksDone, total: tasksTotal } = taskTotals(c)
  const view: PaneView = {
    screen, mode: full ? 'full' : 'docked', layout: kind, lanesLayout, flags,
    chip: chipView(c, screen, loadFailed),
    header: headerView(c),
    track: trackView(c, !snap || screen === 'off'),
    asOf: mapAsOf(kitDown, c.asOfMs),
    detect,
    now: now_,
    orch,
    lanes: ln.lanes, laneEmpty: ln.empty, upNext: ln.upNext, complete: ln.complete,
    bench: benchR.view,
    parked: camp ? parkedPart(c, camp) : null,
    facts: snap ? factsView(c) : { rows: [], stopCampaign: null },
    factsBar: snap && screen === 'pane' ? factsBar(c) : null,
    campaign: camp ? campaignPart(c, camp) : null,
    plan: part(P, 'plan', [snap, rev, c.words, ui.sel], () => planColumn(c)),
    inspector: inspector(c, benchR.view),
    layer: layerView ? { title: layerTitle, label: DETAIL.layerLabel(layerTitle), back: DETAIL.back, view: layerView } : null,
    map, mapTable, timeline,
    chat: { orb: orch.status, status: chatStatus },
    stateScreen: snap ? stateScreen(snap, screen, ui.setupProfile || null) : null,
    log,
    counts: {
      working: c.working.length, agents: c.agents.length, tasksDone, tasksTotal,
      unitsVerified: camp ? verifiedUnits(camp) : 0, unitsTotal: camp ? totalUnits(camp) : 0, inFlightUnits: camp ? inFlightCount(camp) : 0,
    },
    announce: null, wakeAt: null, wallWakeAt: null,
  }
  // Announcements: merged, throttled, never on the first paint nor for a replayed step (mockup
  // announce returns while instant; what it saw still counts as seen), on the wall clock. A wall
  // clock that went back by more than the merge window is another clock (a harness that switched
  // its time base): what is queued is due one merge window from now.
  const an = announcements(c, memo)
  const nowKey = now_?.key ?? null
  const nowChanged = memo.started && nowKey !== memo.seenNowKey && now_ != null && now_.kind !== 'loading'
  let announcer = memo.announcer
  if (memo.wall != null && memo.wall - wall > MERGE_MS) {
    announcer = { ...announcer, dueAt: announcer.dueAt == null ? null : Math.min(announcer.dueAt, wall + MERGE_MS), lastAt: Math.min(announcer.lastAt, wall - MIN_GAP_MS) }
  }
  if (!replay) announcer = queueAnnouncement(announcer, an.messages, wall, nowChanged ? now_!.title : null)
  const fl = replay ? { state: announcer, text: null } : flushAnnouncements(announcer, wall)
  announcer = fl.state
  view.announce = fl.text
  wallWake(announcer.dueAt)
  view.wakeAt = wakeAt
  view.wallWakeAt = wallWakeAt
  const shared = share(memo.view, view)
  // The cache keeps what the view now holds, so the next frame's parts are the very same objects.
  keep(P, 'plan', shared.plan)
  keep(P, 'log', { log: shared.log, keep: lg.keep })
  keep(P, 'timeline', shared.timeline)
  if (shared.campaign) keep(P, 'campaign', shared.campaign)
  if (shared.parked) keep(P, 'parked', shared.parked)
  for (const r of shared.upNext.rows) keep(P, 'lane:' + r.key, r)
  for (const r of shared.complete.rows) keep(P, 'lane:' + r.key, r)
  if (shared.map) for (const n of shared.map.nodes) if (n.kind === 'task') keep(P, 'mapst:' + n.key, n)
  keepModuleRows(P, shared.inspector.selection)
  if (shared.layer) keepModuleRows(P, shared.layer.view)
  return {
    view: shared,
    memo: {
      // A frame is the first paint only once it has a snapshot: loading frames never count (13, D.1).
      started: memo.started || snap != null, shown: ar.shown, stationSeen: ar.stationSeen, handoffSeen: ar.handoffSeen, forcedFold, pausedWords, seats,
      bench: benchR.slots, seenEdges, pulses, announcer, seenAgents: an.seenAgents, seenComplete: an.seenComplete, seenNowKey: nowKey,
      seenFinished: complete, resumedAt, sawPaused, logKeep: lg.keep, wall, view: shared, parts: P.next,
    },
  }
}

/**
 * After `share`: a module view's rows no agent works on are kept as the objects the view now holds
 * (share may have swapped them for the previous view's equal rows), so the next derive with the same
 * campaign returns exactly the view's rows and share takes its identity path on every one, and the
 * next campaign change reuses them (moduleStateRows `prev`).
 */
function keepModuleRows(P: Parts, s: SelectionView | null): void {
  if (s?.kind !== 'mod') return
  const key = 'modrows:' + s.key.slice(s.key.indexOf(':') + 1)
  const e = P.next.get(key)
  if (!e) return
  const base = e.value as ModuleStateRows
  const units = s.units
  if (units.length !== base.rows.length) return
  let synced = true
  for (let i = 0; i < units.length; i++) { const r = base.rows[i]; if (r && r !== units[i]) { synced = false; break } }
  if (synced) return
  e.value = { ...base, rows: base.rows.map((r, i) => (r ? units[i]! : null)) }
}

function detectView(c: Ctx): PaneView['detect'] {
  const d = c.snap?.detect
  if (!d || d.kind === 'general') return null
  const kind = d.kind
  if (d.stopped) return { mode: 'stopped', kind, lead: '', text: DETECT.stopped, stop: DETECT.stop, why: DETECT.why, keepGoing: DETECT.keepGoing, popover: null }
  if (c.ui.stopAsk && !c.finished) return { mode: 'ask', kind, lead: '', text: DETECT.stopAsk, stop: DETECT.stop, why: DETECT.why, keepGoing: DETECT.keepGoing, popover: null }
  if (!detectShown(c)) return null
  return {
    mode: 'detected', kind, lead: DETECT.detected(kind), text: DETECT.body(d.pair, d.lines, d.files), stop: DETECT.stop, why: DETECT.why, keepGoing: DETECT.keepGoing,
    popover: c.ui.whyOpen ? { title: DETECT.whyTitle(kind), signals: d.signals.slice(), footer: DETECT.whyFooter, label: DETECT.whyLabel } : null,
  }
}

export type { LogEntry }
