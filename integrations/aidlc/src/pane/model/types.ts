/**
 * The pane's view model: what `derive()` returns and the components draw (FINAL-DESIGN 12.4).
 * Plain data only, so structural sharing keeps the identity of every untouched part. Words are
 * final text (copy.ts); tones name the state colour token (`ok`, `run`, `bad`, `wait`, `idle`,
 * `ink2`); times are already formatted.
 */

import type { AgentGlyph, GateKey, GateMode, GateStatus, NowActionId, NowKind, Requirement, StepStatus, UnitState } from '../../contract/index.js'
import type { Announcer } from './announce.js'
import type { AgentState, PipState } from './copy.js'
import type { FullLayoutKind } from './layout.js'
import type { LogKeep } from './log.js'
import type { SeatState } from './seats.js'
import type { TimelineView } from './timeline.js'

export type Tone = 'ok' | 'run' | 'bad' | 'wait' | 'idle' | 'ink2'

/** Pane-local interface state the components own and pass in (selection, open lane, layer, ...). */
export interface PaneUi {
  paneWidth: number                       // the pane's own width (container queries)
  mapBox: { w: number; h: number } | null // the map area, measured by a ResizeObserver; null when no map is drawn
  view: 'map' | 'timeline'
  sel: string | null                      // full-screen selection: "task:41", "agent:d1", "orch", "req:REQ-001", "reqs", "log", "mod:poly", "unit:92", "inflight", "group:complete"
  layer: string | null                    // docked layer, same keys
  open: string | null                     // expanded lane key ("t:41", "m:poly")
  completeAll: boolean                    // "Show all n" under Complete
  actFilter: 'all' | 'agents' | 'gates' | 'you'
  noteOpen: boolean                       // "Request changes" note box
  /** The approval the note box was opened for; an open box is drawn only for that approval (null: any). */
  noteFor: string | null
  stopAsk: boolean                        // "Stop campaign" confirmation
  whyOpen: boolean                        // detection "Why" popover
  drawer: boolean                         // plan column drawer (860 to 1179 px)
  inFlight: NowActionId | null            // an action click waiting for its snapshot
  loadingSince: number | null             // when the pane started waiting for its first snapshot
  loadFailed: boolean                     // the source reported that the first fetch failed
  approveRoute: boolean                   // the approve route exists (otherwise the card shows the command)
  waferFocus: number                      // roving tab stop in the wafer (unit index)
  /**
   * How long a finished agent lingers before it folds into its task's "n done", in the `now` time
   * base derive is called with (product: 20 s, 6.3 rule 4), and a failed one (60 s). A source whose
   * clock is not wall time passes its own windows; a non-finite value means the source folds: an
   * agent it still holds (tree node or tag) lingers, one it has dropped (only in the history) has
   * folded. The development harness passes Infinity: it drops an agent at the mockup's wall-clock
   * fold (6 s / speed, across fast-forwards and held steps), which its scripted clock cannot express.
   */
  lingerMs: number
  failedLingerMs: number
  /**
   * The kit profile a setup of this not-set-up repo will use, named in the setup card's body line
   * ("profile minimal" under "Preset: Light"): the profile of the choice held on the card, else of the
   * "Default for new repos" values the settings read answered (`RepoConfig.values` when `exists` is
   * false: already what setup writes, A10 `setupProfile`). The shell's settings controller passes it
   * (A08a); null until the settings read answers: the snapshot's profile, else "standard" (mockup).
   */
  setupProfile: string | null
}

export const DEFAULT_UI: PaneUi = {
  paneWidth: 420, mapBox: null, view: 'map', sel: null, layer: null, open: null, completeAll: false, actFilter: 'all',
  noteOpen: false, noteFor: null, stopAsk: false, whyOpen: false, drawer: false, inFlight: null, loadingSince: null, loadFailed: false,
  approveRoute: true, waferFocus: 0, lingerMs: 20000, failedLingerMs: 60000, setupProfile: null,
}

/**
 * How a derive is made besides its input, UI and pane clock (derive's last argument).
 * `wall`: the wall clock in ms for the 250 ms activity throttle, the announcement merging and the
 * handoff pulse window (the mockup runs them on its real-time clock, also while its scripted run clock
 * stands still). Omitted: the pane clock. In the product both are the same value; a harness with a
 * scripted pane clock passes the real time here and schedules `view.wallWakeAt` on it.
 * `replay`: the derive replays a fast-forwarded step whose view is never drawn (mockup `instant`):
 * activity texts show at once, nothing is queued for the screen reader, no pulse starts its window.
 * It draws no map either (`view.map` is null): nobody is seated and no fold is forced, so the first
 * drawn derive after the replay seats the agents still drawn once, in start order (mockup renderMap).
 */
export interface DeriveOptions {
  readonly wall?: number
  readonly replay?: boolean
}

/** A handoff waiting to pulse on the map (model.ts handoffPulses). */
export interface PendingPulse {
  readonly key: string
  readonly from: string
  readonly to: string
  readonly rev: number                // the snapshot revision of its step (kept up to the revision after next)
  readonly wall: number | null        // the wall time it was first drawn on a painted frame (null: not drawn yet)
}

/** What derive remembers between calls (seats for life, stable bench slots, throttles, announcements). */
export interface ModelMemo {
  readonly started: boolean
  readonly shown: ReadonlyMap<string, { text: string; at: number }>
  readonly stationSeen: ReadonlyMap<string, { station: string | null; since: number }>
  readonly handoffSeen: ReadonlyMap<string, { from: string; rev: number }>
  readonly forcedFold: ReadonlySet<string>
  readonly pausedWords: ReadonlyMap<number, string>
  readonly seats: SeatState
  readonly bench: readonly (string | null)[]
  readonly seenEdges: ReadonlySet<string>
  readonly pulses: readonly PendingPulse[]
  readonly announcer: Announcer
  readonly seenAgents: ReadonlyMap<string, { status: AgentState; attempt: number }>
  readonly seenComplete: ReadonlySet<number>
  readonly seenNowKey: string | null
  readonly seenFinished: boolean
  /**
   * The `now` of the derive that first saw the run go on after a pause, or first saw it at all not
   * paused (null: never). An interrupted agent that ended before it was stopped by an earlier pause
   * or restart and stays folded at the next pause (agents.ts `resumedAt`, live L3-aw1).
   */
  readonly resumedAt?: number | null
  /** Whether the last derive with a snapshot saw the run paused. */
  readonly sawPaused?: boolean
  /** The activity list kept between derives (log.ts): lines stay after their state moved on, as the mockup's event log. */
  readonly logKeep: LogKeep
  /** The wall time of the last derive (null before the first): a clock that went back is another clock. */
  readonly wall: number | null
  readonly view: PaneView | null
  /**
   * Parts of the last view with the inputs they were made from (D.1): a part whose inputs are the
   * same objects as last time (the same snapshot, the same task, the same 1 Hz tick) is reused as
   * it is, so an activity-only frame re-makes only what the activity touches. Inputs are values:
   * a new snapshot is a new object, never an edited old one.
   */
  readonly parts: PartCache
}

/** One reusable part of the view: the inputs it was made from (compared with Object.is) and the part. */
export type PartCache = ReadonlyMap<string, { readonly deps: readonly unknown[]; value: unknown }>

export interface TrackPip {
  key: string; name: string; full: string; gateId: string | null; human: boolean
  state: PipState; isNow: boolean; connector: boolean
  /**
   * A gate phase behind the current one, or any gate phase of a finished run, with no result (never checked, ERROR, DELEGATED, results
   * lost after a restart). FINAL-DESIGN 4.2 unknown mark: the pip draws a dashed 1.5 px ink-3
   * outline with no fill (like `.rail i.unknown` and `.gm.unknown`), its connector stays pending,
   * and the word is "no result". `state` stays 'pending' so maps keyed on PipState still hold.
   */
  unknown: boolean
  aria: string; title: string; label: string         // label: "G-REQ" or "You"
}
export interface TrackView { pips: TrackPip[]; dim: boolean; wide: boolean; current: number }

export interface ChipView { dot: Tone | null; text: string; aria: string }

export interface HeaderStat { value: string; total: string | null; label: string; aria: string | null }
export interface HeaderView {
  title: string; meta: string
  stats: { first: HeaderStat; agents: HeaderStat; tokens: HeaderStat }
  column: string; columnToggle: string | null       // the plan-column toggle (860 to 1179 px only)
}

export interface NowActionView { id: NowActionId; label: string; primary: boolean; disabled: boolean; approval: string | null }
export interface NowView {
  key: string; kind: NowKind | 'loading'; dot: Tone
  state: string; time: string
  title: string; detail: string
  clampTitle: boolean; clampDetail: boolean
  refs: { label: string; path: string; segments: string[] }[]
  actions: NowActionView[]
  link: { id: NowActionId | 'open-ref'; label: string; path: string | null } | null
  command: { text: string; copyLabel: string } | null
  fine: string | null
  stats: { value: string; label: string }[]
  needs: { text: string; needed: boolean }
  /** `busy`: an action is in flight (`ui.inFlight`), so the note box disables Send and Cancel. */
  note: { open: boolean; busy: boolean; label: string; placeholder: string; send: string; cancel: string } | null
  disabled: boolean                                  // kit down: approve is disabled
}

export interface DetectView {
  mode: 'detected' | 'ask' | 'stopped'
  kind: 'translation' | 'refactor'
  lead: string; text: string
  stop: string; why: string; keepGoing: string
  popover: { title: string; signals: string[]; footer: string; label: string } | null
}

export interface AgentRowView {
  key: string; id: string; status: AgentState; glyph: AgentGlyph
  name: string; attempt: number | null; from: string | null; fromLabel: string | null
  activity: string; failed: boolean; elapsed: string; linger: boolean
  aria: string
}

export interface OrchView { status: 'running' | 'waiting' | 'done' | 'paused'; activity: string; aria: string; statusWord: string }

export interface GateRowView {
  key: GateKey; id: string; name: string; mode: GateMode; status: GateStatus; word: string
  finding: { text: string; tone: 'bad' | 'warn' } | null; moreFindings: string | null
  history: string[]; aria: string
}
export interface SubsView { text: string; segments: { title: string; done: number; total: number; pct: number; full: boolean; tip: string }[]; more: string | null; aria: string }
export interface TaskDetailView {
  id: number; label: string; gates: GateRowView[]
  notYetChecked: string | null; offInProfile: string | null
  requirements: string[]; subs: SubsView; depends: string; review: string; file: string
  asOf: string; staleTimes: boolean
}

export interface ModStats { total: number; verified: number; active: number; failed: number; parked: number; queued: number }

export interface TaskLaneView {
  key: string; kind: 'task'; section: 'flight' | 'next' | 'done'
  id: number; title: string; ring: GateStatus[]; rail: GateStatus[]
  word: string; tone: Tone; folded: number; foldedText: string; right: string | null; rightCode: boolean
  aria: string; expanded: boolean; detail: TaskDetailView | null
  agents: AgentRowView[]; more: number; moreText: string | null; moreAria: string | null
}
export interface ModuleLaneView {
  key: string; kind: 'module'; section: 'flight' | 'next' | 'done'
  id: string; name: string; stats: ModStats; pct: number; line: string; tone: Tone
  aria: string; expanded: boolean; detail: ModuleDetailView | null
  agents: AgentRowView[]; more: number; moreText: string | null; moreAria: string | null
}
export interface StaffLaneView { key: 'staff'; kind: 'staff'; section: 'flight'; label: string; sub: string; agents: AgentRowView[]; more: number; moreText: string | null; moreAria: string | null }
export type LaneView = TaskLaneView | ModuleLaneView | StaffLaneView

export interface ListHead { title: string; count: string; right: string | null; toggle: string | null }

export interface UnitRowView {
  key: string; index: number; id: string | null; name: string; nameSegments: string[]; module: string
  state: UnitState; capturing: boolean; steps: StepStatus[]; trackAria: string
  sentence: string; bad: boolean; agent: string | null; aria: string
}
export interface BenchView { title: string; count: string; slots: (UnitRowView | null)[]; more: string | null; inFlight: number }
export interface ParkedRowView { key: string; index: number; id: string; name: string; nameSegments: string[]; module: string; bridge: string; reason: string }
export interface ParkedView { title: string; count: string; rows: ParkedRowView[] }

export interface ModuleDetailView {
  summary: string; grouped: boolean; cells: string; offset: number; rows: UnitRowView[]; openList: string | null
  /** Known unit names of this module by global unit index (active and parked units carry names). */
  names: Record<number, string>
}

export interface WaferRowView { key: string; module: string; pct: number; verified: number; total: number; cells: string; offset: number; aria: string | null }
export interface CampaignView {
  pair: string; pairLine: string; stage: string
  /** The campaign is an in-place refactor (nothing is translated): `CAMPAIGN.cellAria(name, state, refactor)` words a cell. */
  refactor: boolean
  planned: boolean; sentence: string | null
  big: { value: string; label: string; lines: string } | null
  bar: { key: string; label: string; cls: string; count: number }[]
  barAria: string
  legend: { key: string; label: string; cls: string; count: string }[]
  wafer: { grouped: boolean; label: string; rows: WaferRowView[]; scale: string | null; names: Record<number, string> } | null
  evidence: {
    equivalence: { value: string; label: string; detail: string; bad: boolean }
    /**
     * `budget` and `used` are the meter: the worst unit against the per-unit limit when the block
     * carries it, else 0 and 0 (no cells). `bad`: a unit is over the limit, or blocks exist where none are allowed.
     */
    unsafe: { value: string; label: string; budget: number; used: number; detail: string; bad: boolean }
    coverage: { value: string; detail: string }
    lint: { title: string; value: string; label: string; detail: string }
  } | null
  beforeApproval: string | null
  notLiveVerified: string | null
  indexTier: string | null
}

export interface FactRow { key: string; label: string; value: string; link: string | null; tone: Tone | null }
export interface FactsView { rows: FactRow[]; stopCampaign: string | null }
export interface FactsBarView {
  first: { text: string; link: string | null; strong: string | null; tone: Tone | null }
  check: { dot: Tone; lead: string; text: string }
  activity: string
}

export interface PlanRowView { key: string; id: number; title: string; rail: GateStatus[]; word: string; tone: Tone; selected: boolean; aria: string }
export interface MilestoneGroupView { key: string; name: string; due: string; overdue: boolean; progress: string; rows: PlanRowView[] }
export interface RequirementRowView { key: string; id: string; title: string; covered: Requirement['covered']; word: string }
export interface HealthView { lastCheck: string; kit: string; guards: string; activity: string; stopCampaign: string | null }
export interface PlanColumnView {
  title: string
  loading: string | null
  planFile: { name: string; path: string } | null
  empty: string | null
  why: string | null
  groups: MilestoneGroupView[]
  requirements: { summary: string; rows: RequirementRowView[]; empty: string | null } | null
  campaign: CampaignView | null
  parked: ParkedView | null
  health: HealthView
  unavailable: { plan: string | null; requirements: string | null; tasks: string | null }
}

export interface LogEntry { key: string; at: number; time: string; text: string; kind: 'agent' | 'gate' | 'task' | 'you' }

export type SelectionView =
  | { kind: 'task'; key: string; kicker: string; title: string; word: string; tone: Tone; detail: TaskDetailView; agents: AgentRowView[]; agentsTitle: string; empty: string; folded: string | null }
  | { kind: 'agent'; key: string; kicker: string; title: string; status: string; dot: Tone; station: { label: string; sel: string } | null; model: string | null; tokens: string; elapsed: string; startedBy: string; history: { time: string; text: string; current: boolean }[]; lastError: string | null; agentId: string }
  | { kind: 'orch'; key: string; kicker: string; title: string; status: string; dot: Tone; model: string | null; doing: string; recent: LogEntry[]; empty: string }
  | { kind: 'req'; key: string; kicker: string; title: string; covered: Requirement['covered']; word: string; citedBy: { id: number; title: string; ring: GateStatus[] }[]; empty: string; requirementId: string }
  | { kind: 'reqs'; key: string; title: string; summary: string; rows: RequirementRowView[] }
  | { kind: 'log'; key: string; title: string; filter: PaneUi['actFilter']; filters: { id: PaneUi['actFilter']; label: string; pressed: boolean }[]; entries: LogEntry[]; empty: string }
  | { kind: 'mod'; key: string; kicker: string; title: string; stats: ModStats; units: UnitRowView[]; detail: ModuleDetailView }
  | { kind: 'unit'; key: string; kicker: string; title: string; state: UnitState; stateWord: string; dot: Tone; steps: StepStatus[]; trackAria: string; agent: string | null; message: string | null; parked: boolean; unitId: string | null; index: number
      /** The model label (FINAL-DESIGN 5.8): the unit's agent's own, else the session's configured one. */
      model: string | null }
  | { kind: 'inflight'; key: string; title: string; summary: string; rows: UnitRowView[] }
  | { kind: 'group'; key: string; title: string; rows: PlanRowView[] }

export interface InspectorView {
  selection: SelectionView | null
  close: string
  flight: { title: string; count: string; rows: PlanRowView[] } | null
  units: BenchView | null
  recent: { title: string; entries: LogEntry[]; empty: string }
}

export interface MapNodeBase { key: string; x: number; y: number; selected: boolean; aria: string; sel: string | null }
export type MapNodeView =
  | (MapNodeBase & { kind: 'orch'; status: OrchView['status']; activity: string; labelWidth: number })
  | (MapNodeBase & { kind: 'task'; id: number; title: string; ring: GateStatus[]; word: string; tone: Tone; done: string | null; pending: boolean; tip: { title: string; rows: { status: GateStatus; id: string; text: string }[] } })
  | (MapNodeBase & { kind: 'mod'; id: string; pct: number; stats: ModStats; line: string; lineTone: Tone; parked: string | null })
  | (MapNodeBase & { kind: 'group'; group: 'complete' | 'pending'; n: number; title: string; sub: string })
  | (MapNodeBase & { kind: 'ghost'; text: string | null })
  | (MapNodeBase & { kind: 'chip'; text: string })
  | (MapNodeBase & { kind: 'agent'; agentId: string; status: AgentState; glyph: AgentGlyph; name: string; attempt: number | null; from: string | null; fromLabel: string | null; activity: string; staff: boolean; labelWidth: number; station: string | null; ripple: boolean
      /** Where a new node enters from (mockup renderMap): 'a:<spawner>' when the handing-off or parent agent is on the map, else its station key, else 'orch'. */
      enterFrom: string })
export interface MapEdgeView { key: string; d: string; cls: 'live' | 'done' | 'fail' | '' }
export interface MapView {
  W: number; H: number; cx: number; cy: number; ax: number; stW: number; agW: number; span: number
  nodes: MapNodeView[]; edges: MapEdgeView[]
  pulses: { key: string; d: string }[]        // handoffs that just happened (drawn once by the motion layer)
  glow: boolean; orbits: { rx: number; ry: number }[]
  legend: { items: { tone: Tone; text: string }[]; rings: string; asOf: string | null; maxWidth: number }
  nodesLabel: string
  table: MapTableView
  scrolls: boolean
}
/** The hidden agents table of full screen (mockup updateMapTable): drawn under the map and the timeline alike. */
export interface MapTableView { caption: string; head: readonly string[]; rows: string[][] }

export interface StateScreenView {
  kind: 'off' | 'notSetUp'
  heading: string; lines: string[]; examples: string[]; after: string | null
  command: string | null; turnOn: string | null
  primary: string | null; secondary: string | null; note: string | null
  trackLabel: string | null
}

export interface ChatHeadView { orb: 'running' | 'waiting' | 'done' | 'paused'; status: string }

export interface PaneView {
  screen: 'loading' | 'off' | 'notSetUp' | 'pane'
  mode: 'docked' | 'full'
  layout: FullLayoutKind | 'docked'
  lanesLayout: boolean                  // docked, or full screen under 560 px
  flags: { kitDown: boolean; stale: boolean; paused: boolean; finished: boolean; campaign: boolean; stopped: boolean; reducedMotion: boolean; hidden: boolean; clock: boolean; smallRail: boolean; hideElapsed: boolean; wrapTitles: boolean }
  chip: ChipView
  header: HeaderView
  track: TrackView
  asOf: string | null
  detect: DetectView | null
  now: NowView | null
  orch: OrchView
  lanes: LaneView[]
  laneEmpty: string | null
  upNext: { head: ListHead | null; rows: LaneView[] }
  complete: { head: ListHead | null; rows: LaneView[] }
  bench: BenchView | null
  parked: ParkedView | null
  facts: FactsView
  factsBar: FactsBarView | null
  campaign: CampaignView | null
  plan: PlanColumnView
  inspector: InspectorView
  layer: { title: string; label: string; back: string; view: SelectionView } | null
  map: MapView | null
  /** The screen-reader agents table, whenever the full-screen layout is drawn (map or timeline view); null otherwise. */
  mapTable: MapTableView | null
  timeline: TimelineView | null
  chat: ChatHeadView
  stateScreen: StateScreenView | null
  log: LogEntry[]
  counts: { working: number; agents: number; tasksDone: number; tasksTotal: number; unitsVerified: number; unitsTotal: number; inFlightUnits: number }
  announce: string | null
  /** When a derive is due again on the pane clock (folds, re-seats; the throttle and announcements too when the wall time is the pane clock). */
  wakeAt: number | null
  /** When a derive is due again on the wall clock, when the caller passed a wall time other than the pane clock (activity throttle, announcements). */
  wallWakeAt: number | null
}
