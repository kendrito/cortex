/**
 * Every sentence the pane shows, in one file (FINAL-DESIGN 14), copied from the approved mockup.
 * Words that depend on data are small functions. The Now card builders at the end produce
 * contract `NowCard`s with the mockup's exact wording; the host's Now providers (A11, A13) and the
 * scripted scenarios (A04) use them so the real pane and the mockup say the same thing.
 *
 * No maker names, no cost in currency, no vendor branding (FINAL-DESIGN 15).
 */

import type { ArtifactKey, ArtifactLevel, ConfigMode, DesignPrecondition, GateLevel, GateStatus, Iso, NowCard, Requirement, SetupPlan } from '../../contract/index.js'
import type { UnitState } from '../../contract/index.js'
import { fmtClock, fmtK, fmtK1, fmtMin, nf, plural } from './format.js'
import { liveLabelForPair } from '../../campaign/live-label.js'

/**
 * How long the pane waits for its first snapshot before the load-failed card (FINAL-DESIGN 9.5).
 * The one number: the model's cards and wake, the shell's timer and the client feed read it.
 */
export const LOAD_LIMIT_MS = 4000

/**
 * The preset names, by the kit profile each preset is made of. The one table: the settings sheet
 * (`SETTINGS.presets`), the header meta and the setup body (`profileLabel`) and the Plugins card read it.
 */
export const PRESET_NAME = { minimal: 'Light', standard: 'Balanced', full: 'Strict' } as const

/** The mode names, by the kit mode. The one table: the settings sheet (`SETTINGS.modes`) and the Plugins card read it. */
export const MODE_NAME: Readonly<Record<ConfigMode, string>> = { governance: 'Process only', assisted: 'With agent team', orchestrated: 'With workflows' }

/**
 * The one name of the repo's setup in the pane: the preset name the settings sheet and the Plugins
 * card use ("Light preset"), never the kit's profile word beside it. A profile no preset is made
 * of (maintainer) keeps its own word ("maintainer profile").
 */
export function profileLabel(profile: string): string {
  const preset = (PRESET_NAME as Readonly<Record<string, string | undefined>>)[profile.trim().toLowerCase()]
  return preset ? `${preset} preset` : `${profile} profile`
}

// ---------------------------------------------------------------------------------------------
// Vocabulary words (FINAL-DESIGN 4.2 to 4.4)
// ---------------------------------------------------------------------------------------------

/** Gate state words (4.2); "Passed, hh:mm" adds the time where a list shows one. */
export const GATE_WORD: Readonly<Record<GateStatus, string>> = {
  pending: 'Not yet', running: 'Checking', pass: 'Passed', warn: 'Passed with a warning', fail: 'Failed',
  waiting: 'Needs you', skip: 'Off in this profile', unknown: 'No result',
}

/** The gate word, with "Retrying, attempt 2" for a failed gate that is being checked again (4.2 r1). */
export function gateWord(status: GateStatus, attempt = 0): string {
  return status === 'running' && attempt > 1 ? `Retrying, attempt ${String(attempt)}` : GATE_WORD[status]
}

/** Track pip states and their spoken words (5.3, 13). */
export type PipState = 'pending' | 'cur' | 'checking' | 'waiting' | 'pass' | 'warn' | 'fail' | 'off'
export const PIP_WORD: Readonly<Record<PipState, string>> = {
  pending: 'not started', cur: 'in progress', checking: 'being checked', waiting: 'waiting for you',
  pass: 'passed', warn: 'passed with a warning', fail: 'failed', off: 'off in this profile',
}
/** A gate phase behind the current one that has no result (drawn pending, never "passed"). */
export const PIP_NO_RESULT = 'no result'
/** The Approval diamond behind the current phase while an open task still needs a design approval. */
export const PIP_NOT_APPROVED = 'not approved yet'

/** Task status words (4.3). */
export const TASK_WORD = {
  complete: 'Complete', waiting: 'Waiting for you', review: 'In review', inProgress: 'In progress',
  ready: 'Ready', upNext: 'Up next', abandoned: 'Abandoned',
  retrying: (attempt: number) => `Retrying, attempt ${String(attempt)}`,
  checking: (gate: string) => `Checking ${gate}`,
  failedAt: (gate: string) => `Failed at ${gate}`,
} as const

/** Agent states in the pane's own words (4.4; mockup agentStatusWord). */
export type AgentState = 'provisioning' | 'running' | 'done' | 'failed' | 'waiting' | 'paused'
export const AGENT_WORD: Readonly<Record<AgentState, string>> = {
  provisioning: 'Starting', running: 'working', done: 'finished', failed: 'failed', waiting: 'waiting', paused: 'Paused',
}

/** Requirement coverage words (5.8). */
export const COVERAGE_WORD: Readonly<Record<Requirement['covered'], string>> = {
  passed: 'Passing', static: 'Static only', not_run: 'Not run', failed: 'Failing', unknown: 'No result',
}

/** Unit states in sentences (mockup stateText). */
export const UNIT_STATE_TEXT: Readonly<Record<UnitState, string>> = {
  queued: 'queued', captured: 'behaviour captured', translating: 'translating', compiling: 'compiling',
  equivalence: 'checking equivalence', reviewing: 'in review', verified: 'verified', integrated: 'integrated',
  failed: 'mismatch, retrying', parked: 'parked', stale: 'out of date, queued again',
}

/** The unit state word of a campaign; an in-place refactor translates nothing, so its units are "refactoring". */
export function unitStateText(state: UnitState, refactor = false): string {
  return refactor && state === 'translating' ? 'refactoring' : UNIT_STATE_TEXT[state]
}

/** Campaign stage words on the pair line (8.1). */
export const STAGE_WORD: Readonly<Record<string, string>> = {
  inventory: 'Inventory', design: 'Design', running: 'Translating', integrating: 'Integrating', done: 'Verified',
  paused: 'Paused', cancelled: 'Stopped',
}

/** The stage word of a campaign; an in-place refactor translates nothing, so its running stage reads "Refactoring". */
export function stageWord(stage: string, refactor = false): string {
  return refactor && stage === 'running' ? 'Refactoring' : STAGE_WORD[stage] ?? ''
}

/** Plan track pips (5.3): the gate kind word, the accessible name, the tooltip and the label. */
export const TRACK = {
  /** `off`: the pip itself is drawn off. The current phase of a Light run can have its gate off: "gate off, in progress". */
  kind: (mode: GateLevel | null | undefined, off: boolean): string => (mode === 'hard' ? 'hard gate' : mode === 'off' && !off ? 'gate off' : 'soft gate'),
  aria: (gateId: string, full: string, kind: string, word: string) => `${gateId} ${full}, ${kind}, ${word}`,
  humanAria: (word: string) => `Design approval: ${word}`,
  title: (full: string, gateId: string | null, word: string) => `${full}${gateId ? ', ' + gateId : ''}: ${word}`,
  humanLabel: 'You',
} as const

/** The five-step unit track (8.3). */
export const STEPS: readonly (readonly [string, string])[] = [['CAP', 'Captured'], ['COM', 'Compiles'], ['EQV', 'Equivalent'], ['REV', 'Reviewed'], ['INT', 'Integrated']]

// ---------------------------------------------------------------------------------------------
// Pane chrome
// ---------------------------------------------------------------------------------------------

export const HEADER = {
  loadingMeta: 'Reading the plan',
  tasks: 'tasks', tasksComplete: 'tasks complete', unitsVerified: 'units verified', tokens: 'tokens',
  agentsWorking: (n: number) => (n === 1 ? 'agent working' : 'agents working'),
  noTasks: 'No tasks yet', noTokens: 'No tokens used yet',
  column: (campaign: boolean) => (campaign ? 'Campaign' : 'Plan'),
  columnToggle: (shown: boolean, campaign: boolean) => `${shown ? 'Hide' : 'Show'} the ${campaign ? 'campaign' : 'plan'} column`,
  asOf: (clock: string) => `as of ${clock}`,
  /** The meta line of a general run: "<repo>, Balanced preset, 3 of 7 tasks complete" plus the as-of suffix. */
  meta: (repo: string, profile: string | null, done: number, total: number, asOf: string) =>
    `${repo}${profile ? `, ${profile}` : ''}${total ? `, ${nf(done)} of ${nf(total)} tasks complete` : ''}${asOf}`,
  /** The meta line of a campaign: "<repo>, C++ to Rust, about 2 h left"; an in-place refactor translates nothing. */
  metaCampaign: (repo: string, pair: { from: string; to: string }, refactor: boolean, eta: string, asOf: string) =>
    `${repo}, ${refactor ? 'refactor in place' : `${pair.from} to ${pair.to}`}${eta ? ', ' + eta : ''}${asOf}`,
} as const

export const CHIP = { starting: 'Starting', kitProblem: 'Kit problem', paused: 'Paused', done: 'Done', needsYou: 'Needs you' } as const

export const NOW = {
  nothingNeeded: 'Nothing needed from you.',
  neededFromYou: 'Needed from you:',
  stateWord: { approval: 'Needs you', question: 'Needs you', held: 'Needs you', paused: 'Paused', problem: 'Problem', done: 'Done', loading: 'Starting' },
  /** Default needs lines when the host sent none but the card has a primary action (5.4 r1). */
  needs: {
    approval: 'approve the design or ask for changes.',
    approvalNoRoute: 'run the approval command, or ask for changes.',
    question: "answer the orchestrator's question in the chat.",
    held: 'record the missing review with the kit in a terminal, or relax the gate with the gear.',
    paused: 'resume the run when you are ready.',
    problem: 'retry the kit, or check its path.',
    loadFailed: 'retry, or check that the aidlc folder is readable.',
    setup: 'set up AIDLC in this workspace, or leave it off.',
    generic: (label: string) => `${label.toLowerCase().replace(/\.+$/u, '')}.`,
  },
  fine: 'Approving records a human review under your git identity. Agents cannot approve.',
  /** The campaign's own design approval (kind design, no task): a session run record, not a kit review. */
  fineCampaign: 'Approving is recorded in this session with the terms shown. Agents cannot approve.',
  /** The G-VAL waiver (kind checkpoint, node gval). */
  fineWaiver: 'Accepting is recorded in this session. Agents cannot accept.',
  fineNoRoute: 'The command records a human review under your git identity. Agents cannot run it.',
  noRouteDetail: 'This Cortex version cannot approve from the pane, so run the command below in a terminal.',
  approving: 'Approving',
  openDesign: 'Open the design',
  copy: 'Copy', copyLabel: 'Copy the approval command',
  note: { label: 'Note for the planner', placeholder: 'What should change in the design?', send: 'Send to the planner', cancel: 'Cancel' },
  loadingTitle: 'Reading the plan', loadingDetail: 'The pane fills in as soon as the first snapshot arrives.',
  loadFailedTitle: 'The plan could not be read',
  loadFailedDetail: `No snapshot arrived within ${String(LOAD_LIMIT_MS / 1000)} s. The AIDLC files may be locked or the kit may still be starting.`,
  retry: 'Retry',
  plain: (phase: string, working: number) => `${phase}${working ? `, ${plural(working, 'agent')} working` : ''}`,
  /** The plain card while the run is running but no agent works and the orchestrator is idle (idle dot). */
  plainIdle: 'Waiting for the next round',
} as const

/** One review gate of a finished campaign: its mode in the profile and its last result. */
export interface DoneReviewGate { mode: 'hard' | 'soft' | 'off'; status: GateStatus }
/** The Integration and Audit gates as the done translation card words them (`doneReviewText`). */
export interface DoneReview { integration: DoneReviewGate; audit: DoneReviewGate }

const DONE_REVIEW_FLOW = 'Merge and audit followed the normal review flow.'

function doneGateText(name: 'Integration' | 'Audit', g: DoneReviewGate): string {
  if (g.mode === 'off') return `The ${name} gate is off in this profile.`
  if (g.status === 'pass') return `${name} passed.`
  if (g.status === 'warn') return `${name} passed with warnings.`
  if (g.status === 'fail') return `${name} did not pass${g.mode === 'soft' ? ' (a soft gate in this profile)' : ''}.`
  if (g.status === 'skip') return `${name} was skipped.`
  return `${name} has no result yet.`
}

/**
 * The review sentence of the done translation card (8.6), worded from the Integration and Audit
 * gate modes and results. The mockup sentence ("Merge and audit followed the normal review flow.")
 * only when both gates are on and passed; otherwise one sentence per gate ("The Integration gate
 * is off in this profile.", "Audit passed with warnings."), so the card never claims a merge review
 * the profile turned off or an audit pass that was a warning. `review` not sent (a host that does
 * not pass the gates yet): the mockup sentence.
 */
export function doneReviewText(review: DoneReview | null | undefined): string {
  if (review == null) return DONE_REVIEW_FLOW
  const { integration: i, audit: a } = review
  if (i.mode !== 'off' && a.mode !== 'off' && i.status === 'pass' && a.status === 'pass') return DONE_REVIEW_FLOW
  if (i.mode === 'off' && a.mode === 'off') return 'The Integration and Audit gates are off in this profile.'
  return `${doneGateText('Integration', i)} ${doneGateText('Audit', a)}`
}

export const DETECT = {
  detected: (kind: 'translation' | 'refactor') => (kind === 'translation' ? 'Translation campaign detected:' : 'Large refactor detected:'),
  /**
   * The strip text after the lead: the pair, then the size. The size clause is left out when no
   * file was counted (the scan ran out of time, no summary, no file of the source language yet):
   * "0 lines in 0 files" is never written, by the rule of `detectSizeText` (src/detect/record.ts).
   * With neither a pair nor a size the text names what was detected, so the strip is never empty.
   */
  body: (pair: { from: string; to: string } | null, lines: number, files: number) => {
    const f = Number.isFinite(files) ? Math.max(0, Math.round(files)) : 0
    const l = Number.isFinite(lines) ? Math.max(0, Math.round(lines)) : 0
    const size = f > 0 ? `${nf(l)} ${l === 1 ? 'line' : 'lines'} in ${nf(f)} ${f === 1 ? 'file' : 'files'}` : null
    const pairText = pair ? `${pair.from} to ${pair.to}` : null
    if (pairText === null && size === null) return 'The size is not counted yet.'
    return `${[pairText, size].filter(x => x !== null).join(', ')}.`
  },
  stop: 'Stop campaign', why: 'Why', keepGoing: 'Keep going',
  stopAsk: 'Run this as an ordinary task instead? Evidence so far is kept.',
  stopped: 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume.',
  whyTitle: (kind: 'translation' | 'refactor') => (kind === 'translation' ? 'Why this looks like a translation' : 'Why this looks like a large refactor'),
  whyFooter: 'Nothing in the source changes until you approve the campaign design.',
  whyLabel: 'Why this was detected',
} as const

export const EMPTY = {
  lanes: 'Tasks appear here once the design is approved and the plan is written.',
  plan: 'Tasks appear here once the plan is written.',
  mapGhostTasks: 'Tasks appear here once the plan is written.',
  mapGhostModules: 'Modules appear here once the inventory is planned.',
  requirements: 'No requirements written yet.',
  requirementsShort: 'No requirements yet',
  recent: 'Nothing yet.',
  agents: 'None right now.',
  filter: 'Nothing in this filter yet.',
  citedBy: 'No task cites it yet.',
  notAvailable: (reason: string | null) => (reason ? `Not available: ${reason}` : 'Not available'),
} as const

export const LANES = {
  /** The visually hidden level 3 heading that opens the lane tree (FINAL-DESIGN 13 headings). */
  heading: 'Tasks',
  orchestrator: 'Orchestrator',
  staff: (campaignInventory: boolean) => (campaignInventory ? 'Inventory' : 'Design and planning'),
  noTask: 'No task yet',
  done: (n: number) => `${nf(n)} done`,
  after: (deps: readonly number[]) => `after ${deps.join(', ')}`,
  /** The "attempt N" tag after the name of an agent in a lane row. */
  attempt: (n: number) => `attempt ${String(n)}`,
  moreAgents: (n: number) => `+${nf(n)} more agent${n > 1 ? 's' : ''}`,
  moreAgentsLabel: (n: number) => `${nf(n)} more ${n === 1 ? 'agent' : 'agents'}. Open the activity list.`,
  upNext: 'Up next', complete: 'Complete', showAll: (n: number) => `Show all ${nf(n)}`, showFewer: 'Show fewer',
  due: (milestone: string, due: string) => (due ? `${milestone}, due ${due}` : milestone),
  // Counts only the gates in the profile; off gates are named apart, never counted as not passed (A.8b).
  laneAria: (id: number, title: string, word: string, passed: number, on: number, off: number) =>
    `Task ${String(id)}, ${title}, ${word.toLowerCase()}. ${String(passed)} of ${String(on)} gates passed${off > 0 ? `, ${String(off)} off in this profile` : ''}.`,
  moduleAria: (id: string, verified: number, total: number) => `Module ${id}, ${nf(verified)} of ${nf(total)} units verified.`,
  moduleLine: (verified: number, total: number, failed: number, parked: number) =>
    `${nf(verified)} of ${nf(total)} verified${failed ? `, ${nf(failed)} retrying` : ''}${parked ? `, ${nf(parked)} parked` : ''}`,
  orchAria: (status: string, activity: string) => `Orchestrator, ${status}: ${activity}`,
  agentAria: (name: string, word: string, text: string) => `${name}, ${word}: ${text}`,
} as const

export const DETAIL = {
  notYetChecked: (names: readonly string[]) => `Not yet checked: ${names.join(', ')}`,
  offInProfile: (names: readonly string[]) => `Off in this profile: ${names.join(', ')}`,
  attemptFailed: (attempt: number, clock: string, message: string) => `Attempt ${String(attempt)} failed at ${clock}: ${message || 'see the task log'}`,
  moreFindings: (n: number) => `${nf(n)} more finding${n === 1 ? '' : 's'}`,
  subsDone: (done: number, total: number) => `${nf(done)} of ${nf(total)} done`,
  subsMore: (n: number) => `+${nf(n)} more`,
  /** A task with no sub-tasks: never "0 of 0 done". */
  noSubs: 'None', noSubsAria: 'No sub-tasks',
  /** A sub-task with no steps (total 0) is never done: "not started". */
  subState: (done: number, total: number) => (total <= 0 ? 'not started' : done >= total ? 'done' : done ? 'in progress' : 'not started'),
  /** A sub-task segment tooltip: "Title: 2 of 3"; the title alone when it has no steps. */
  subTip: (title: string, done: number, total: number) => (total > 0 ? `${title}: ${String(done)} of ${String(total)}` : title),
  noDeps: 'None',
  /** A task that names no requirement. */
  noReqs: 'None',
  dep: (id: number, word: string | null) => `Task ${String(id)}${word ? ', ' + word.toLowerCase() : ''}`,
  noReview: 'No review record yet',
  reviewWord: { approve: 'Approved', blocked: 'Changes requested', unsealed: 'Not sealed yet', stale: 'Out of date', missing: '' },
  review: (verdict: string, clock: string) => (clock ? `${verdict}, sealed ${clock}` : verdict),
  // No time (the kit never answered and no gate has a result): no blank "as of" (requests/A23.md 28).
  gatesAsOf: (clock: string) => (clock ? `Gate results as of ${clock}` : 'No gate results yet'),
  // An off gate is neither hard nor soft: its name carries no hardness (A.8b).
  gateAria: (id: string, name: string, mode: 'hard' | 'soft' | 'off', word: string, finding: string | null) =>
    `${id} ${name}${mode === 'off' ? '' : `, ${mode} gate`}: ${word}${finding ? '. ' + finding : ''}`,
  gatesLabel: (id: number) => `Gates for task ${String(id)}`,
  facts: { requirements: 'Requirements', subtasks: 'Sub-tasks', dependsOn: 'Depends on', review: 'Review', file: 'File' },
  taskKicker: (id: number, milestone: string | null) => `Task ${String(id)}${milestone ? `, ${milestone}` : ''}`,
  agentsOnTask: 'Agents on this task',
  folded: (n: number) => `${nf(n)} finished agent${n > 1 ? 's' : ''} folded into the task`,
  tasksInFlight: 'Tasks in flight',
  orchKicker: 'Main agent of this session', doing: 'Doing', recent: 'Recent', activity: 'Activity', startedBy: 'Started by',
  lastError: 'Last error', openConversation: "Open this agent's conversation",
  orchestrator: 'Orchestrator', handoffFrom: (who: string) => `Handoff from ${who}`,
  phaseWork: 'Phase work, no task',
  orchState: { done: 'Idle', waiting: 'Waiting for you', paused: 'Paused', running: 'Working' },
  tokens: (n: number) => `${fmtK(n)} tokens`,
  citedBy: 'Cited by', coveringTests: 'Covering tests',
  reqsSummary: (n: number, file: string | null, covered: number) => `${nf(n)}${file ? ` in ${file}` : ''}, ${nf(covered)} covered by passing tests`,
  filters: [['all', 'All'], ['agents', 'Agents'], ['gates', 'Gates'], ['you', 'You']] as const,
  moduleKicker: (id: string) => `Module ${id}`,
  unitKicker: (module: string) => `Unit in module ${module}`,
  units: 'Units',
  inflightSummary: (n: number, total: number) => `${nf(n)} of ${nf(total)} units are between capture and review.`,
  groupTitle: (n: number, complete: boolean) => (complete ? `${nf(n)} complete` : `${nf(n)} up next`),
  layerTitle: { agent: 'Agent', orch: 'Agent', req: 'Requirement', reqs: 'Requirements', log: 'Activity', mod: 'Module', unit: 'Unit', task: 'Task', inflight: 'Units in flight', group: 'Tasks', modlist: 'Module' },
  back: 'Back to the overview', close: 'Close the details',
  layerLabel: (title: string) => `${title} details`,
} as const

export const FACTS = {
  requirements: (n: number) => plural(n, 'requirement'),
  coveredByPassing: (n: number) => `${nf(n)} covered by passing tests`,
  notTestedYet: 'not tested yet',
  failing: (n: number) => `${nf(n)} failing`,
  passing: (n: number) => `${nf(n)} passing`,
  units: 'Units', unitsVerified: (v: number, total: number) => `${nf(v)} of ${nf(total)} verified`,
  unitsVerifiedBar: (v: number, total: number) => `${nf(v)} of ${nf(total)} units verified`,
  requirementsLabel: 'Requirements',
  lastGateCheck: 'Last gate check', kit: 'Kit', activity: 'Activity', guards: 'Guards',
  never: 'never',
  // An empty clock (no gate check ever answered) never leaves a blank slot before the comma (requests/A23.md 28).
  beforeKitStopped: (clock: string) => (clock ? `${clock}, before the kit stopped` : 'never, the kit stopped'),
  outOfDate: (clock: string) => (clock ? `${clock}, out of date` : 'out of date'),
  checked: (clock: string, word: string) => `${clock}, ${word}`,
  kitNotResponding: 'not responding',
  kitLine: (version: string | null, mode: string | null) => `${version ?? 'version unknown'}${mode ? `, ${mode}` : ''}`,
  nothingYet: 'nothing yet',
  blocked: (n: number) => `${plural(n, 'action')} blocked`,
  barGateResults: 'Gate results ', barChecked: 'Checked ', notCheckedYet: 'Not checked yet',
  barAsOf: (clock: string) => `as of ${clock}`, barOutOfDate: (clock: string) => (clock ? `${clock}, out of date` : 'out of date'),
  barOutOfDateLead: 'Out of date',
  stopCampaign: 'Stop campaign',
} as const

export const CHECK_WORD = {
  passed: 'passed', running: 'running', never: 'never', stale: 'out of date',
  passedWithWarnings: (n: number) => `passed with ${plural(n, 'warning')}`,
  failed: (gate: string | null) => (gate ? `failed: ${gate}` : 'failed'),
} as const

export const PLAN = {
  plan: 'Plan', requirements: 'Requirements', health: 'Health', campaign: 'Campaign',
  whyOrder: 'Why this order', reading: 'Reading the plan',
  /** The "Why this order" popover: while the plan file is read, when the read failed, and when the plan gives no reason. */
  whyLoading: 'Reading the plan file', whyFailed: 'The plan file could not be read.', whyNone: 'The plan gives no reason for its order.',
  due: (due: string) => (due ? `, due ${due}` : ''), overdue: 'overdue', ofDone: (done: number, total: number) => `${nf(done)} of ${nf(total)}`,
  noMilestone: 'Other tasks',
  covered: (covered: number, total: number) => `${nf(covered)} of ${nf(total)} covered`,
  lastCheck: (text: string) => `Last gate check ${text}`,
  kitNotResponding: (clock: string) => (clock ? `${clock}, kit not responding` : 'never, kit not responding'),
  kitMode: (version: string | null, mode: string | null) => `Kit ${version ?? 'version unknown'}${mode ? `, ${mode} mode` : ''}`,
  guards: (n: number) => `Guards: ${n ? `${plural(n, 'action')} blocked` : 'nothing blocked'}`,
  activity: (events: number) => `Activity, ${events ? plural(events, 'event') : 'nothing yet'}`,
  taskRowAria: (id: number, title: string, word: string) => `Task ${String(id)}, ${title}, ${word}`,
} as const

/**
 * Why the kit is down (snapshot kit.ok false), read from the snapshot by the model (L4 v1):
 * notFound = no usable kit at its path (kit.source none, or a locate reason), the card
 * "The AIDLC kit was not found"; python = warning code python-missing, pythonOld = python-too-old
 * (the Python probe failed), the card "Python 3.11 or newer was not found" / "The Python found is
 * older than 3.11"; refused = the runner does not start the kit in this workspace (an unsafe git
 * setup or kit path, a Python inside the workspace, the review key, the arguments), the card "The
 * AIDLC kit cannot run in this workspace": the kit did not stop and a retry by itself never brings
 * it back; stopped = every other code: the kit stopped answering (timeout, spawn or output
 * failure), the card "The AIDLC kit stopped responding".
 */
export type KitDownReason = 'notFound' | 'python' | 'pythonOld' | 'refused' | 'stopped'

/** The one phrase per reason that the Facts rows, the facts bar and Health share. */
const KIT_DOWN_WHAT: Readonly<Record<KitDownReason, string>> = {
  notFound: 'kit not found', python: 'Python not found', pythonOld: 'Python too old', refused: 'kit cannot run', stopped: 'kit not responding',
}

/** Why no gate check ever ran, after "never, " (Facts "Last gate check"). */
const KIT_DOWN_NEVER: Readonly<Record<KitDownReason, string>> = {
  notFound: 'the kit was not found', python: 'Python was not found', pythonOld: 'the Python found is too old', refused: 'the kit cannot run here', stopped: 'the kit stopped',
}

/**
 * Kit-down words by reason. The timeout case keeps the mockup words ("not responding",
 * "before the kit stopped", the Health kit line with version and mode); an empty clock never
 * leaves a blank slot before a comma (requests/A23.md 28).
 */
export const KIT_DOWN = {
  what: KIT_DOWN_WHAT,
  never: KIT_DOWN_NEVER,
  /** Facts "Kit" row value. */
  kit: (r: KitDownReason): string => (r === 'stopped' ? FACTS.kitNotResponding : r === 'notFound' ? 'not found' : r === 'refused' ? 'cannot run here' : KIT_DOWN_WHAT[r]),
  /** Facts "Last gate check" value. */
  lastCheck: (r: KitDownReason, clock: string): string =>
    (r === 'stopped' ? FACTS.beforeKitStopped(clock) : clock ? `${clock}, ${KIT_DOWN_WHAT[r]} now` : `never, ${KIT_DOWN_NEVER[r]}`),
  /** Facts bar check text when no gate result has a time (bad dot, no lead). */
  barNoCheck: (r: KitDownReason): string => `No gate check, ${KIT_DOWN_WHAT[r]}`,
  /** Health "Last gate check ..." text (inside PLAN.lastCheck). */
  health: (r: KitDownReason, clock: string): string =>
    (r === 'stopped' ? PLAN.kitNotResponding(clock) : `${clock || 'never'}, ${KIT_DOWN_WHAT[r]}`),
  /** Health kit line. */
  healthKit: (r: KitDownReason, version: string | null, mode: string | null): string =>
    (r === 'stopped' ? PLAN.kitMode(version, mode) : r === 'notFound' ? 'Kit not found' : r === 'refused' ? `Kit ${version ?? 'version unknown'}, cannot run here` : `Kit ${version ?? 'version unknown'}, ${KIT_DOWN_WHAT[r]}`),
} as const

export const MAP = {
  legend: ['Working', 'Passed', 'Needs you or warned', 'Failed'] as const,
  ringsTasks: "Rings show each task's 8 gates", ringsModules: "Rings show each module's units",
  asOf: (clock: string) => `Gate results as of ${clock}`,
  moreWorking: (n: number) => `+${nf(n)} more working`, moreWorkingLabel: (n: number) => `+${nf(n)} more working. Open the activity list.`,
  moreStaff: (n: number) => `+${nf(n)}`,
  group: (n: number, complete: boolean) => `${nf(n)} ${complete ? 'complete' : 'up next'}`,
  groupSub: (complete: boolean) => (complete ? 'Folded' : 'Not started'),
  groupAria: (n: number, complete: boolean) => `${nf(n)} ${complete ? 'complete tasks' : 'tasks up next'}, grouped`,
  nodesLabel: (campaign: boolean) => `Agent map: orchestrator, ${campaign ? 'modules' : 'tasks'} and agents. Use arrow keys to move between nodes.`,
  tipTitle: (id: number) => `Task ${String(id)} gates`,
  tipRow: (name: string, word: string) => `${name}: ${word.toLowerCase()}`,
  taskAria: (id: number, title: string, word: string, gates: string) => `Task ${String(id)}, ${title}, ${word}. ${gates}`,
  moduleAria: (id: string, verified: number, total: number, parked: number, agents: number) =>
    `Module ${id}, ${nf(verified)} of ${nf(total)} units verified${parked ? `, ${nf(parked)} parked` : ''}, ${plural(agents, 'agent')}`,
  moduleLine: (verified: number, total: number) => `${nf(verified)} of ${nf(total)} verified`,
  parkedSuffix: (n: number) => `, ${nf(n)} parked`,
  doneSuffix: (n: number) => `${nf(n)} done`,
  agentAria: (name: string, station: string, word: string, text: string) => `${name}${station ? ', ' + station : ''}, ${word}: ${text}`,
  table: { caption: 'Agents on the map', head: ['Agent', 'Role', 'Task', 'Status', 'Doing', 'Started'] as const, noTask: 'No task' },
  view: { map: 'Map', timeline: 'Timeline', label: 'View' },
} as const

export const TIMELINE = {
  orchestrator: 'Orchestrator', wholeRun: 'Orchestrator, whole run', now: 'now',
  /** The name of the one roving group of timeline bars (keyboard reach, FINAL-DESIGN 13). */
  barsLabel: 'Agent timeline. Use arrow keys to move between bars.',
  folded: (n: number) => `${plural(n, 'finished agent')}`,
  foot: (working: number, finished: number, retried: number, failed: number) =>
    `${nf(working)} working, ${nf(finished)} finished${retried ? `, ${nf(retried)} failed and retried` : ''}${failed ? `, ${nf(failed)} failed` : ''}.`,
  table: { caption: 'Agent timeline', head: ['Agent', 'Task or module', 'From', 'To', 'Outcome'] as const, noTask: 'No task', working: 'working', failed: 'failed', finished: 'finished' },
  segTitle: (name: string, station: string, attempt: number) => `${name}${station ? ', ' + station : ''}${attempt > 1 ? ', attempt ' + String(attempt) : ''}`,
  segAria: (name: string, station: string, from: string, to: string) => `${name}${station ? ', ' + station : ''}, ${from} to ${to}`,
  labelWithAttempt: (label: string, attempt: number) => (attempt > 1 && label ? `${label}, attempt ${String(attempt)}` : label),
} as const

/** A figure the engine has not measured yet (contract `null`): one string for the tiles, unit facts and the done card. */
const NOT_MEASURED = 'Not measured yet'

export const CAMPAIGN = {
  regionLabel: 'Campaign',
  /**
   * The mockup line "48.2k lines in 312 files, 214 units". `loc` is the lines of the units to
   * translate (the block's `loc.total`), which can be smaller than the physical line count the
   * detection shows for the same files: when the detection shows another count (`qualify`,
   * model.ts `campaignPart`) the number is labelled, "606 lines to translate in 3 files" beside the
   * strip's "1,301 lines in 3 files" (N9); an in-place refactor reads "to refactor".
   * The unlabelled line keeps the mockup rows in the full-screen plan column (requests/A04.md 31).
   */
  pairLine: (loc: number, files: number, units: number | null, refactor = false, qualify = false) =>
    `${fmtK(loc)} ${loc === 1 ? 'line' : 'lines'}${qualify ? ` to ${refactor ? 'refactor' : 'translate'}` : ''} in ${plural(files, 'file')}${units != null ? `, ${plural(units, 'unit')}` : ''}`,
  designSentence: 'The planner is cutting the code into units, leaves first. The count appears when the plan is written.',
  inventorySentence: (files: number) => `Reading ${nf(files)} files read-only: symbols, the call graph and the existing tests. Units are planned after the inventory.`,
  big: (total: number) => `of ${nf(total)} ${total === 1 ? 'unit' : 'units'} verified`,
  lines: (verified: number, total: number) => `${fmtK(verified)} of ${fmtK1(total)} lines`,
  beforeApproval: 'Each unit is captured, translated, compiled, checked against the original and reviewed before it counts.',
  segments: [['integrated', 'Integrated', 'k-int'], ['verified', 'Verified', 'k-ver'], ['in_progress', 'In progress', 'k-prog'], ['captured', 'Captured', 'k-cap'], ['parked', 'Parked', 'k-park'], ['failed', 'Failed', 'k-fail'], ['stale', 'Out of date', 'k-stale'], ['queued', 'Queued', 'k-que']] as const,
  waferLabel: 'Units by module. Use arrow keys to move between units.',
  waferGroupedLabel: 'Units by module, grouped',
  scale: (n: number) => `1 cell = ${String(n)} units, shown in the least advanced state of its group`,
  rowAria: (module: string, verified: number, total: number) => `Module ${module}: ${nf(verified)} of ${nf(total)} units verified. Open its unit list.`,
  cellAria: (name: string, state: UnitState, refactor = false) => `${name}, ${unitStateText(state, refactor)}`,
  unnamed: (module: string, n: number) => `${module} unit ${nf(n)}`,
  evidence: {
    equivalence: 'Equivalence', pairsMatch: 'pairs match', noMismatch: 'No open mismatches', mismatches: (n: number) => plural(n, 'open mismatch', 'open mismatches'),
    unsafe: 'Unsafe budget',
    /**
     * The unsafe tile's label beside the count. The budget is a limit per unit, so the campaign's
     * total is never written "of <budget>": "blocks", or "blocks, none allowed" when the limit is 0.
     */
    blocks: (used: number | null, budget: number) => (budget <= 0 ? 'blocks, none allowed' : used === 1 ? 'block' : 'blocks'),
    /** The limit sentence after the tile's line: units over it when known (bad text), else the limit. */
    unsafeLimit: (budget: number, over: number | null) => (over != null && over > 0 ? `${plural(over, 'unit')} over the limit of ${nf(budget)}`
      : budget > 0 ? `Limit ${nf(budget)} per unit` : ''),
    /** Test-suite pairs and campaigns with no golden capture: the carried suite is the check. */
    carriedTests: (n: number) => (n === 1 ? 'carried test' : 'carried tests'), bySuite: 'Checked by the carried test suite', notCompared: 'Not compared yet',
    /**
     * The unsafe tile's line from `unsafe.used` and `unsafe.justified` (the mockup sentence only when
     * every block has one). `used` null: the engine has not measured unsafe blocks yet, so the tile
     * says so and never claims none were used or that each has a justification.
     */
    unsafeDetail: (used: number | null, justified: number) => (used == null ? NOT_MEASURED
      : used <= 0 ? 'No unsafe blocks used'
      : justified >= used ? 'Each one has a justification comment'
      : `${nf(Math.max(0, justified))} of ${nf(used)} have a justification comment`),
    coverage: 'Source coverage',
    /** No fuzzing clause when no fuzzing ran; "No carried tests yet" when neither exists. */
    carried: (tests: number, minutes: number) => (tests <= 0 && minutes <= 0 ? 'No carried tests yet'
      : minutes <= 0 ? `${fmtK(tests)} carried ${tests === 1 ? 'test' : 'tests'}`
      : tests <= 0 ? `${nf(minutes)} min fuzzing`
      : `${fmtK(tests)} carried ${tests === 1 ? 'test' : 'tests'}, ${nf(minutes)} min fuzzing`),
    lint: 'Lint', warnings: 'warnings',
    /**
     * The lint tile's line. The contract carries the tool and its warning count only, never whether
     * the mapping-table rules are enforced, so the tile says what the last run found (the mockup
     * line "Mapping-table rules enforced" is not claimed). With no tool there is no lint result; with a tool but `warnings`
     * null the engine has not measured lint yet ("Not measured yet", never "clean").
     */
    lintDetail: (tool: string | null, warnings: number | null) => (tool == null ? 'No lint result yet'
      : warnings == null ? NOT_MEASURED
      : warnings > 0 ? 'From the last lint run' : 'Clean on the last lint run'),
  },
  /** The F.5 item 2 per-pair label ("C++ to Rust full loop not live-verified"), shared with the docs (campaign/live-label.ts). */
  notLiveVerified: (pair: { from: string; to: string }) => liveLabelForPair(pair, false),
  bench: 'On the bench', unitsInFlight: 'Units in flight', inFlight: (n: number) => `${nf(n)} in flight`, none: 'none',
  moreInFlight: (n: number) => `+${nf(n)} more in flight`,
  /** The mockup title, only when a parked row has a bridge; else "Parked". */
  parkedTitle: 'Parked, bridged to the source build', parkedTitlePlain: 'Parked',
  needsPerson: 'Needs a person or a stronger model.',
  moduleSummary: (verified: number, active: number, queued: number, parked: number) =>
    `${nf(verified)} verified, ${nf(active)} in flight, ${nf(queued)} queued${parked ? `, ${nf(parked)} parked` : ''}`,
  openUnitList: 'Open the unit list',
  unitRowAria: (name: string, state: string, sentence: string) => `${name}, ${state}. ${sentence}`,
  beingCaptured: 'being captured',
  trackAria: (words: readonly string[]) => STEPS.map((step, i) => `${step[1]}: ${words[i] ?? 'not yet'}`).join(', '),
  /** The unit view heading's level word while no evidence record of the unit's current state is in hand. */
  evidenceUnread: 'not read yet',
  /** The same heading word when the evidence record could not be fetched ("Evidence: could not be read"). */
  evidenceFailed: 'could not be read',
  evidenceLevel: { 'differential+fuzz': 'differential and fuzz', differential: 'differential', 'tests-only': 'tests only', static: 'static', parked: 'parked' },
  evidenceTitle: (level: string) => `Evidence: ${level}`,
} as const

/** The step sentence of a unit row (mockup stepSentence), worded for the campaign's target language. */
export function stepSentence(state: UnitState, opts: { capturing?: boolean; pairs?: number | null; round?: number | null; rounds?: number | null; message?: string | null; target?: string | null; refactor?: boolean }): string {
  if (state === 'queued' && opts.capturing) return 'Capturing golden I/O'
  const rust = (opts.target ?? '').toLowerCase() === 'rust'
  switch (state) {
    case 'captured': return opts.pairs != null ? `Behaviour captured: ${nf(opts.pairs)} golden pairs` : 'Behaviour captured'
    case 'translating': return opts.refactor ? 'Refactoring' : `Translating to ${opts.target || 'the target'}`
    case 'compiling': return `${rust ? 'cargo check' : 'Compile check'}, repair round ${String(opts.round ?? 1)}${opts.rounds != null && opts.rounds > 0 ? ` of ${String(opts.rounds)}` : ''}`
    case 'equivalence': return opts.pairs != null ? `Comparing outputs on ${nf(opts.pairs)} pairs` : 'Comparing outputs'
    case 'reviewing': return rust ? 'Clippy and unsafe review' : 'Lint and idiom review'
    case 'failed': return opts.message || 'Not equivalent'
    case 'parked': return opts.message || 'Parked'
    case 'verified': return 'Verified'
    case 'integrated': return 'Integrated'
    case 'stale': return 'Source changed, queued again'
    case 'queued': return 'Queued'
  }
}

/**
 * A parked reason followed by what is needed, never doubled (8.4 r2): a reason that already opens
 * with those words (the engine parks a unit after three agent failures as "Needs a person or a
 * stronger model: <message>", `src/host/campaign/engine.ts`) is closed with one period and nothing
 * is appended.
 */
export function parkedReason(reason: string): string {
  const r = reason.trim().replace(/\.+$/u, '')
  if (!r) return CAMPAIGN.needsPerson
  const lead = CAMPAIGN.needsPerson.replace(/\.+$/u, '').toLowerCase()
  return r.toLowerCase().startsWith(lead) ? `${r}.` : `${r}. ${CAMPAIGN.needsPerson}`
}

export const STATE_SCREEN = {
  off: {
    heading: 'AIDLC is off for this session',
    lines: ['AIDLC starts by itself when a request needs a plan, or when it looks like a large refactor or a code translation.'],
    examples: ['"Move invoice export to a streaming pipeline with an audit trail"', '"Port this C++ library to Rust"'],
    after: 'Approvals stay with you.',
    command: '/aidlc on', turnOn: 'Turn on now',
    trackLabel: 'Lifecycle phases, not started',
  },
  /**
   * The plugin itself is switched off on the Plugins page (the host plugin-off card): `/aidlc on` and
   * "Turn on now" cannot work there, so the off screen names the one place that can turn it on.
   */
  pluginOff: {
    heading: 'AIDLC is switched off',
    lines: ['AIDLC was switched off on the Plugins page, so this session is not planned, gated or updated here.'],
    after: 'Turn AIDLC on from its card on the Plugins page to continue.',
    trackLabel: 'Lifecycle phases, switched off',
  },
  notSetUp: {
    heading: (name: string) => `Set up AIDLC in ${name}`,
    body: (count: number, profile: string) => `About ${nf(count)} files under aidlc/ and docs/, ${profileLabel(profile)}. Everything runs on this computer.`,
    setup: 'Set up AIDLC', preview: 'Preview the files',
    note: 'Nothing is written before you click. To remove it later, delete aidlc/ and the files AIDLC added under docs/ (Preview lists them), then run /aidlc off.',
  },
} as const

export const CHAT = {
  orchestrator: 'Orchestrator', placeholder: 'Message the orchestrator', hint: "Goes to this session's main agent.",
  jump: 'Jump to latest', queued: 'Queued', noMessages: 'No messages yet', send: 'Send',
  expand: 'Expand the chat', collapse: 'Collapse the chat', newMessage: 'New message',
  label: 'Conversation with the orchestrator',
  attachElsewhere: 'Attach files in the main chat', openInChat: 'Open in chat',
  /** The compact approval and question row's link (MASTER-PLAN A.7). */
  review: 'Review',
  /** Lines under the field for a send the mini chat keeps ("Open in chat" follows the first three). */
  commandElsewhere: 'Commands go in the main chat',
  mainBusy: 'Finish the message in the main chat first',
  answerElsewhere: 'Answer the question in the main chat',
  noConversation: 'No conversation to send to yet',
  status: { idle: 'idle', waiting: 'waiting for you', paused: 'paused', working: 'working' },
} as const

// ---------------------------------------------------------------------------------------------
// Component words taken over from the components' own strings files (requests A08a 1, A08b 3,
// A08c 1, A08d 3). Same names and values as there, so each component switches one import.
// ---------------------------------------------------------------------------------------------

/** Shell toasts (mockup wording; the last two are MASTER-PLAN A.5 item 5 and an action's own failure). */
export const TOAST = {
  sent: 'Sent to the planner',
  resumed: 'Resumed',
  retrying: 'Retrying the kit',
  stopped: 'Campaign stopped',
  settingUp: 'Setting up AIDLC',
  copied: 'Command copied',
  selected: 'Command selected. Press Ctrl+C, or Cmd+C on a Mac.',
  /** The toast after an approve click, by the approval's kind (a G-VAL waiver accepts evidence, it approves no design). */
  approvedFor: (kind: string | null, waiver: boolean): string => (waiver ? 'Evidence accepted' : kind === 'design' ? 'Design approved' : kind === 'checkpoint' ? 'Checkpoint approved' : 'Approval recorded'),
  /** A "Check again" click (resume on a stalled or failing check card). */
  checking: 'Checking again',
  /** The setup preview: files per top folder, e.g. "aidlc/ 231 files, docs/ 17 files". */
  preview: (plan: SetupPlan): string => {
    const by = new Map<string, number>()
    for (const f of plan.files) { if (f.action === 'keep') continue; const top = f.path.split('/')[0] ?? f.path; by.set(top, (by.get(top) ?? 0) + 1) }
    const parts = [...by].map(([dir, n]) => `${dir}/ ${nf(n)} file${n === 1 ? '' : 's'}`)
    return parts.length ? parts.join(', ') : `${nf(plan.count)} files`
  },
  kit: (version: string | null, source: string): string => `Kit ${version ?? 'version unknown'}, ${source === 'bundled' ? 'bundled with Cortex' : source === 'setting' ? 'from the Kit folder setting' : source === 'env' ? 'from the environment' : 'not found'}`,
  failed: (message: string): string => message,
  /** No snapshot confirmed an action within 10 s (MASTER-PLAN A.5 item 5). */
  notConfirmed: 'Not confirmed yet. Check the Now card before you try again.',
} as const

/** Shell region and control labels. */
export const SHELL = {
  paneLabel: 'AIDLC',
  lanesRegion: 'Tasks and agents',
  nowLabel: 'Now',
  trackLabel: 'Lifecycle phases',
  rightLabel: 'Now, details and chat',
  team: 'Agent team',
  chatRegion: 'Mini chat',
} as const

/** Lanes words the view does not carry (gate list in an expanded task lane, 5.6 item 1). */
export const LANE_TEXT = {
  /** The gate's hardness after its name in the gate list (mockup `<em>hard</em>`). */
  mode: (hard: boolean) => (hard ? 'hard' : 'soft'),
  /** While the rest of a gate's findings load ("2 more findings" loads the rest lazily). */
  findingsLoading: 'Loading the findings',
  /** Toast when they could not be loaded. */
  findingsFailed: 'The findings could not be loaded. Try again.',
  /** Accessible name of the extra findings' button: "Show 2 more findings for Implementation". */
  findingsLabel: (more: string, gate: string) => `Show ${more} for ${gate}`,
} as const

/** Full-screen detail words (mockup detailHTML 'req' and 'log'). */
export const FULL = {
  /** Requirement view, "Covering tests" (the list is fetched when the view opens). */
  tests: {
    none: 'No result yet',
    staticOnly: 'Tagged test found, no result file',
    word: { passed: 'passed', failed: 'failed', not_run: 'not run', static: 'static only', unknown: 'no result' } as Readonly<Record<string, string>>,
    line: (id: string, word: string) => `${id}, ${word}`,
    /** The one line of the list when the tests could not be fetched. */
    failed: 'The tests could not be loaded.',
    /** The one line of the list while the tests are being fetched. */
    loading: 'Reading the tests',
  },
  /** The Activity view's filter chips. */
  filterLabel: 'Filter',
} as const

/** Campaign view words (mockup moduleDetailHTML, detailHTML 'mod' and 'unit'; FINAL-DESIGN 8.5). */
export const CAMP = {
  /** Module detail pills (mockup detailHTML 'mod'). */
  pillVerified: (n: number) => `${nf(n)} verified`,
  pillInFlight: (n: number) => `${nf(n)} in flight`,
  pillRetrying: (n: number) => `${nf(n)} retrying`,
  pillParked: (n: number) => `${nf(n)} parked`,
  /** The module's cells in a lane (mockup moduleDetailHTML). */
  cellsLabel: (module: string) => `Units in ${module}`,
  cellsGroupedLabel: (module: string, group: number) => `Units in ${module}, grouped by ${String(group)}`,
  /** Unit view fact labels. */
  facts: {
    golden: 'Golden pairs', fuzz: 'Fuzz parity', coverage: 'Coverage', lint: 'Lint', unsafe: 'Unsafe',
    attempts: 'Attempts', agent: 'Agent', model: 'Model', target: 'Target',
  },
  notCompared: 'Not compared yet',
  match: (matched: number, total: number) => `${nf(matched)} of ${nf(total)} match`,
  notRun: 'Not run yet',
  fuzz: (seconds: number, runs: number | null, differences: number | null) =>
    `${nf(seconds)} s${runs != null ? `, ${nf(runs)} runs` : ''}${differences != null ? `, ${plural(differences, 'difference')}` : ''}`,
  notMeasured: NOT_MEASURED,
  coverage: (pct: number) => `${String(pct)}% of the source unit`,
  lintClean: (tool: string) => `${tool} clean`,
  lintWarnings: (n: number) => plural(n, 'warning'),
  none: 'None',
  unsafe: (blocks: number, justified: number) => `${plural(blocks, 'block')}, ${justified >= blocks ? 'justified' : `${nf(justified)} justified`}`,
  attempts: (attempts: number, rounds: number) => `${nf(attempts)}${rounds ? `, ${plural(rounds, 'repair round')}` : ''}`,
  noAgent: 'None right now',
  finding: 'Finding',
  /** A value that is still being fetched (the unit's evidence is lazy, 8.5). */
  pending: '–',
  /** The index tier in use (MASTER-PLAN B.3), under the inventory or design sentence: "Index: Parser (tree-sitter)". */
  indexTier: (label: string) => `Index: ${label}`,
  /** Lint tool word when the campaign names none. */
  lintTool: 'Lint',
  /** Unit view: whether the target harness was shown to run the translated code (`UnitEvidence.null_check`). */
  nullCheck: {
    label: 'Target harness shown to run the translated code',
    value: { ran: 'yes', 'could-not-tell': 'could not tell', skipped: 'not run' } as Readonly<Record<'ran' | 'could-not-tell' | 'skipped', string>>,
  },
} as const

// ---------------------------------------------------------------------------------------------
// The settings sheet (MASTER-PLAN A.8b) and the note box, taken over from the shell files
// (components/shell/settings.ts, components/shell/actions.ts) with the same names and values.
// ---------------------------------------------------------------------------------------------

export const SETTINGS = {
  gear: 'AIDLC settings for this repo',
  title: 'AIDLC settings for this repo',
  close: 'Close the settings',
  loading: 'Reading the settings',
  retry: 'Try again',
  sections: { preset: 'Preset', mode: 'Mode', checkpoints: 'Checkpoints', documents: 'Required documents', reviews: 'Reviews and approvals', more: 'More' },
  presets: {
    light: { name: PRESET_NAME.minimal, text: 'Three checks that only warn, no required documents and no sign-offs. The most hands-off.' },
    balanced: { name: PRESET_NAME.standard, text: 'Every phase is checked and most checks block. Design documents need an approved status.' },
    strict: { name: PRESET_NAME.full, text: "Every check blocks, every document is required and the design needs a person's sign-off." },
    custom: { name: 'Custom', text: 'Your own mix: a value below differs from the preset.' },
  },
  reset: (preset: string): string => `Reset to ${preset}`,
  modes: MODE_NAME,
  modeHelp: { governance: 'Checks and documents, no agent team.', assisted: 'Checks and documents, and an agent team does the work.', orchestrated: 'Not available in Cortex yet.' } as Readonly<Record<ConfigMode, string>>,
  levels: { hard: 'Blocks', soft: 'Warns', off: 'Off' } as Readonly<Record<GateLevel, string>>,
  artifactLevels: { required: 'Required', optional: 'Optional', off: 'Off' } as Readonly<Record<ArtifactLevel, string>>,
  artifacts: {
    hld: 'High-level design', lld: 'Low-level design', adr: 'Architecture decision records', runbook: 'Runbook',
    agent_manifest: 'Agent handoff', hotfix: 'Hotfix record', rtm: 'Traceability matrix', review: 'Review records',
  } as Readonly<Record<ArtifactKey, string>>,
  signoff: "Needs a person's sign-off",
  signoffHelp: 'Checked gates wait for a person before they pass. The design sign-off is given in this pane; the others are recorded with the kit in a terminal.',
  /** The questions asked before a change that weakens the lifecycle is saved (one copy for the pane and the host). */
  confirm: {
    gateOff: (label: string): string => `Turn off ${label} checks?`,
    signoffOff: (label: string): string => `Stop requiring a sign-off for ${label}?`,
    designOff: 'Stop requiring design approval before building?',
  },
  design: 'Design approval before building',
  designRules: { off: 'Off', status: 'Approved status on design docs', record: "A person's sign-off record" } as Readonly<Record<DesignPrecondition, string>>,
  testResults: 'Test results file',
  testResultsHelp: 'A path or a pattern, for example build/junit.xml. Empty: none.',
  promptLog: 'Prompt log',
  promptLogOn: 'Keep a log of prompts in aidlc/prompt',
  versioned: 'Keep full responses in git',
  auditSince: 'Audit rules start on',
  auditHelp: 'Empty: the audit completion rules are off.',
  fixedNote: 'Edit aidlc/aidlc.config.toml to change.',
  changed: 'changed from the preset',
  overridden: 'Set by an override in aidlc/aidlc.config.toml.',
  footer: 'Saved in aidlc/aidlc.config.toml in this repo. Every chat in this repo uses it.',
  setupNote: 'Nothing is written before you click Set up AIDLC.',
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving',
  previewing: 'Checking',
  /** The confirm-step entry of a mode change: the files the kit adds, per top folder (the setup preview words). */
  modeChange: (mode: string, count: number, folders: string): string => count > 0
    ? `Change the mode to ${mode}? The kit adds ${String(count)} file${count === 1 ? '' : 's'}: ${folders}`
    : `Change the mode to ${mode}? The kit adds no files.`,
  /** The same entry when these actions cannot list the files (no preview route). */
  modeChangeUnlisted: (mode: string): string => `Change the mode to ${mode}? The kit adds the files that mode needs.`,
  confirmTitle: 'Before saving',
  back: 'Back',
  confirmSave: 'Confirm and save',
  saved: 'AIDLC settings saved',
  setupLine: 'Preset',
  change: 'Change',
  changeLabel: 'Change the AIDLC preset for this repo',
} as const

export const READ_FAILED = 'The settings could not be read.'
export const PREVIEW_FAILED = 'The files of the new mode could not be listed. Nothing was saved.'
export const SAVE_FAILED = 'The settings could not be saved.'

/** A note sent when no approval is open any more (the host's own words for a closed approval). */
export const NO_APPROVAL = 'This approval is no longer open.'

export const ORCH_ACTIVITY = {
  reviewing: 'Reviewing agent results', working: 'Working', paused: 'Paused', idle: 'Idle',
  /** The status word of an orchestrator that is done, in its accessible name ("Orchestrator, idle: Idle"). */
  idleWord: 'idle',
  /** The orchestrator line while the kit is down and the run is open (mockup 9.3 `kit` scenario). */
  kitWait: 'Waiting for the AIDLC kit',
  agentsWorking: (n: number) => `${plural(n, 'agent')} working`,
} as const

export const ANNOUNCE = {
  started: (name: string) => `${name} started`,
  retrying: (name: string) => `${name} retrying`,
  failed: (name: string, text: string) => `${name} failed. ${text}`,
  taskComplete: (id: number) => `Task ${String(id)} complete`,
  runComplete: 'Run complete',
  /** The mockup words for a translation; an in-place refactor translates nothing. */
  campaignComplete: (refactor = false) => (refactor ? 'Campaign complete' : 'Translation campaign complete'),
} as const

/** True for the adapter label of a real FFI bridge (C++ to Rust "FFI stub"). */
export function isFfi(bridge: string | null | undefined): boolean {
  return bridge != null && bridge.trim().toLowerCase() === 'ffi stub'
}

/** "A", "A and B", "A, B and C". */
export function listAnd(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`
}

/**
 * The first detail sentence of a done card the person accepted as it is. A waiver is offered when
 * the last check did not pass (the validation evidence, or the build), so the sentence names no gate.
 */
export const DONE_WAIVED = 'You accepted it although its last check did not pass; the evidence report says which.'

/** Activity log sentences (5.8 Activity; mockup logE calls). */
export const LOG = {
  started: (name: string, station: string) => `${name} started${station ? ' on ' + station : ''}`,
  startedAttempt: (name: string, attempt: number) => `${name} started attempt ${String(attempt)}`,
  failed: (name: string, text: string) => `${name} failed${text ? ': ' + text : ''}`,
  handoff: (from: string, to: string) => `${from} handed off to ${to}`,
  gateChecking: (task: number, gate: string) => `Task ${String(task)}: checking ${gate}`,
  gateRetrying: (task: number, gate: string, attempt: number) => `Task ${String(task)}: retrying ${gate}, attempt ${String(attempt)}`,
  gateResult: (task: number, gate: string, status: GateStatus) => `Task ${String(task)}: ${gate} ${GATE_WORD[status].toLowerCase()}`,
  /** An earlier failed attempt of a gate (mockup tGate fail line: the same words as when it failed). */
  gateFailedAttempt: (task: number, gate: string) => `Task ${String(task)}: ${gate} failed`,
  /**
   * The honest close line (mockup completeTask r4): "every gate" only when all eight passed, "every
   * hard gate" only when every hard gate passed (a pass or a pass with a warning), else no claim.
   */
  taskClosed: (task: number, everyGatePassed: boolean, everyHardGatePassed: boolean) => (everyGatePassed ? `Task ${String(task)} closed with every gate passed`
    : everyHardGatePassed ? `Task ${String(task)} closed, every hard gate passed` : `Task ${String(task)} closed`),
  /** An approval the Now card asks for (mockup: design and campaign design; questions log nothing). */
  approvalRequested: (kind: string, campaign = false) => (kind === 'design' ? (campaign ? 'Campaign design approval requested' : 'Design approval requested') : 'Your approval was requested'),
  approvedByYou: 'Design approved by you',
  /** The run's end (mockup general script end; honest: "every hard gate" only when none fails). */
  runComplete: (everyHardGatePassed: boolean) => (everyHardGatePassed ? 'Run complete, every hard gate passed' : 'Run complete'),
  campaignComplete: 'Campaign complete',
  /**
   * A unit that could not be made equivalent stays in the source language (mockup advanceCampaign).
   * Only a real FFI bridge (adapter label "FFI stub") reads "bridged through FFI"; another label is
   * named as it is ("Stays JavaScript", "Subprocess shim"); no bridge reads "parked".
   */
  unitParked: (unit: string, bridge: string | null) => (isFfi(bridge) ? `${unit} parked and bridged through FFI` : bridge ? `${unit} parked (${bridge})` : `${unit} parked`),
  /**
   * What a first snapshot taken mid-campaign finds already done (a page loaded again; the mockup log
   * lives in memory and never reloads). `timed`: the line stands at the approval's own time; else it
   * stands at the snapshot's time and says "earlier".
   */
  campaignDesignApproved: (timed: boolean) => (timed ? 'Campaign design approved' : 'Campaign design approved earlier'),
  unitsParkedSoFar: (count: number) => `${nf(count)} ${count === 1 ? 'unit' : 'units'} parked so far`,
} as const

// ---------------------------------------------------------------------------------------------
// Now card builders (contract NowCards with the mockup's wording)
// ---------------------------------------------------------------------------------------------

type CardBase = { key: string; at: Iso }

/** The key of the stopped campaign's card. The model owns it: NOW_CARDS.stopped always emits it,
 *  whatever key the caller passes, and derive reads "Planning" for the card with this key. */
export const STOPPED_NOW_KEY = 'stopped'

const card = (c: CardBase & Partial<NowCard> & Pick<NowCard, 'kind' | 'title'>): NowCard => ({
  detail: '', ask: null, refs: [], actions: [], stats: [], ...c,
})

export const NOW_CARDS = {
  working(c: CardBase & { title: string; detail?: string }): NowCard {
    return card({ ...c, kind: 'working' })
  },
  /** Design or campaign design approval (5.4). `approval` is the approval id the buttons carry. */
  approval(c: CardBase & { title: string; detail: string; refs: { label: string; path: string }[]; approval: string }): NowCard {
    return card({
      key: c.key, at: c.at, kind: 'approval', title: c.title, detail: c.detail, refs: c.refs.slice(0, 3), ask: NOW.needs.approval,
      actions: [{ id: 'approve', label: 'Approve design', primary: true, approval: c.approval }, { id: 'request-changes', label: 'Request changes', primary: false, approval: c.approval }],
    })
  },
  question(c: CardBase & { title: string; detail: string; approval: string }): NowCard {
    return card({ key: c.key, at: c.at, kind: 'question', title: c.title, detail: c.detail, ask: NOW.needs.question, actions: [{ id: 'answer', label: 'Answer in chat', primary: true, approval: c.approval }] })
  },
  /** "Other tasks keep running." is added only while an agent is working (5.4 r2). */
  questionDetail(detail: string, othersWorking: boolean): string {
    return `${detail}${othersWorking ? ' Other tasks keep running.' : ''}`
  },
  held(c: CardBase & { task: number }): NowCard {
    const t = String(c.task)
    return card({
      key: c.key, at: c.at, kind: 'held', title: `Held open: Task ${t} has no review record`,
      detail: `The stop guard kept the turn open because Task ${t} is marked in review and a hard gate has no passing review record. The pane records design approvals only, and the orchestrator cannot record a review.`,
      ask: `record the review for Task ${t} with the kit in a terminal, or relax that gate with the gear.`,
      actions: [{ id: 'show-task', label: 'Show what is missing', primary: true }],
    })
  },
  /**
   * `working`: agents still working when the run paused. A pause stops no agent: those already
   * working finish their part, so the card never says they were stopped. Absent: no claim about agents.
   */
  paused(c: CardBase & { error: string; working?: number }): NowCard {
    const w = c.working
    const tail = w == null ? 'Nothing new starts until you resume.'
      : w <= 0 ? 'Nothing runs until you resume.'
      : w === 1 ? '1 agent that was already working finishes its part; nothing new starts until you resume.'
      : `${nf(w)} agents that were already working finish their part; nothing new starts until you resume.`
    return card({
      key: c.key, at: c.at, kind: 'paused', title: 'Paused after an error', detail: `${c.error} ${tail}`,
      ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }, { id: 'show-error', label: 'Show the error', primary: false }],
    })
  },
  roundLimit(c: CardBase & { rounds: number }): NowCard {
    return card({
      key: c.key, at: c.at, kind: 'paused', title: `Round limit reached (${nf(c.rounds)} rounds)`, detail: 'The run stopped at its round limit. Nothing runs until you raise it.',
      ask: NOW.needs.paused, actions: [{ id: 'raise-limit', label: 'Raise the limit and resume', primary: true }, { id: 'show-task', label: 'Show task', primary: false }],
    })
  },
  /** The kit stopped answering (9.3): times are the call's time and the newest result shown. */
  kitTimeout(c: CardBase & { command: string; seconds: number; since: Iso; asOf: Iso | null }): NowCard {
    return card({
      key: c.key, at: c.at, kind: 'problem', title: 'The AIDLC kit stopped responding',
      detail: `${c.command} timed out after ${String(c.seconds)} s at ${fmtClock(c.since)}.${c.asOf ? ` Gate results are from ${fmtClock(c.asOf)}, before it stopped.` : ''} Guards are failing open, so writes under aidlc/reviews are not being checked.`,
      ask: NOW.needs.problem, actions: [{ id: 'retry-kit', label: 'Retry the kit', primary: true }, { id: 'show-kit', label: 'Show kit path', primary: false }],
    })
  },
  pythonMissing(c: CardBase & { tooOld?: boolean }): NowCard {
    return card({
      key: c.key, at: c.at, kind: 'problem', title: c.tooOld ? 'The Python found is older than 3.11' : 'Python 3.11 or newer was not found',
      detail: 'Gate checks and approvals are off until it is installed. Guards are failing open, so writes under aidlc/reviews are not being checked.', ask: 'retry, or show the setup steps.',
      actions: [{ id: 'retry-kit', label: 'Retry', primary: true }, { id: 'show-kit', label: 'Show setup', primary: false }],
    })
  },
  /**
   * Done, general run (5.4 r1 honest titles).
   * `reqsCovered` is the count of requirements with a passing test (`covered === 'passed'`), static
   * coverage EXCLUDED (mockup `cov = passed`). Static-only requirements come in `staticOnly` and are
   * subtracted once for the "no passing test" count; a caller that adds them to `reqsCovered` makes
   * that count (and the "requirements covered" stat) too low.
   * `reqsUnknown` counts requirements with no test result at all (`covered === 'unknown'`: Validation
   * off, never run, results lost after a restart); they read "no test result", never "no passing
   * test" (a negative claim made without data). `validationOff` words them as "Validation is off in
   * this profile" and, with `reqsUnknown` absent, counts every requirement neither passed nor static
   * as unknown. When no requirement has a result the "requirements covered" stat is dropped (never
   * "0 of N" beside Facts "not tested yet").
   */
  doneGeneral(c: CardBase & {
    allEight: boolean; warned: readonly string[]; noResultTasks: readonly number[]; staticOnly: readonly string[]; tasksClosed: number
    /** Requirements with a passing test, static coverage excluded (mockup cov). */
    reqsCovered: number
    reqsTotal: number; agents: number; retried: number; elapsedMs: number
    /** Requirements with no test result (covered unknown); absent = 0, or all untested when `validationOff`. */
    reqsUnknown?: number
    /** The Validation gate is off in this profile (Light setup): nothing has a test result. */
    validationOff?: boolean
  }): NowCard {
    const left = [
      c.warned.length ? `${listAnd(c.warned)} passed with ${c.warned.length === 1 ? 'a warning' : 'warnings'}` : '',
      c.noResultTasks.length ? `${c.noResultTasks.length === 1 ? 'Task' : 'Tasks'} ${listAnd(c.noResultTasks.map(String))} ${c.noResultTasks.length === 1 ? 'has' : 'have'} no deploy readiness result` : '',
    ].filter(Boolean).join('; ')
    const staticLine = c.staticOnly.length ? `${c.staticOnly.join(', ')} ${c.staticOnly.length === 1 ? 'has' : 'have'} static coverage only.` : ''
    // "Every requirement traces to a passing test" only when every requirement is covered by a
    // passing test; otherwise the requirements without one are named by count (static-only ones by name).
    const everyCovered = c.reqsTotal > 0 && c.reqsCovered >= c.reqsTotal && c.staticOnly.length === 0
    const notCovered = Math.max(0, c.reqsTotal - c.reqsCovered - c.staticOnly.length)
    const unknown = Math.min(notCovered, Math.max(0, c.reqsUnknown ?? (c.validationOff ? notCovered : 0)))
    const untested = notCovered - unknown
    const reqs = (n: number, one: string, many: string): string => `${nf(n)} ${n === 1 ? one : many}`
    const gapLine = untested > 0 ? `${reqs(untested, 'requirement has', 'requirements have')} no passing test.` : ''
    const unknownLine = unknown <= 0 ? ''
      : c.validationOff ? `Validation is off in this profile, so ${reqs(unknown, 'requirement has', 'requirements have')} no test result.`
      : `${reqs(unknown, 'requirement has', 'requirements have')} no test result.`
    const detail = c.allEight && everyCovered ? 'Every requirement traces to a passing test.' : [left ? `${left}.` : '', staticLine, gapLine, unknownLine].filter(Boolean).join(' ')
    // Nothing has a result (no passing, static or failing test): no "0 of N" stat.
    const anyResult = c.reqsCovered > 0 || c.staticOnly.length > 0 || untested > 0
    return card({
      key: c.key, at: c.at, kind: 'done',
      title: c.allEight ? 'All eight gates passed. The plan is complete.' : 'Every hard gate passed. The plan is complete.',
      detail,
      stats: [
        { label: 'tasks closed', value: nf(c.tasksClosed) },
        ...(anyResult ? [{ label: 'requirements covered', value: `${nf(c.reqsCovered)} of ${nf(c.reqsTotal)}` }] : []),
        { label: 'agents used', value: `${nf(c.agents)}, ${nf(c.retried)} retried` },
        { label: 'elapsed', value: fmtMin(c.elapsedMs) },
      ],
      actions: [{ id: 'open-summary', label: 'Open the summary', primary: false }],
    })
  },
  /**
   * Done, translation campaign (8.6). `unsafeUsed` null: the engine never measured unsafe blocks
   * (contract `Campaign.unsafe.used` null), so the stat reads "not measured yet", never "0 of N".
   * The unsafe budget is a limit per unit: the stat is the count, with "limit B per unit" when B > 0.
   * `bridge`: the adapter's bridge label. Only "FFI stub" keeps the mockup's FFI words; another
   * label is named; null or absent claims no bridge.
   * `waived`: the person accepted the campaign although its last check (the validation evidence or
   * the build) did not pass: "Translation accepted as it is.", never "Translation verified."
   * `tests`: a test-suite pair's carried tests (its check); the stat replaces "differential cases".
   * `refactor`: an in-place refactor translates nothing: "Refactor verified. N of M units are
   * refactored.", and no unsafe stat (the code stays in its language).
   */
  doneTranslation(c: CardBase & {
    verified: number; total: number; target: string; parked: number; linesVerified: number; cases: number; unsafeUsed: number | null; unsafeBudget: number
    review?: DoneReview | null; bridge?: string | null; waived?: boolean; tests?: number | null; refactor?: boolean
  }): NowCard {
    const flow = doneReviewText(c.review)
    const bridge = c.bridge ?? null
    const one = c.parked === 1
    const stays = isFfi(bridge) ? `${one ? 'One unit stays' : `${nf(c.parked)} units stay`} in the source language behind an FFI bridge`
      : bridge ? `${one ? 'One unit stays' : `${nf(c.parked)} units stay`} in the source language (${bridge})`
      : one ? 'One unit stays as it was' : `${nf(c.parked)} units stay as they were`
    const parkedLine = c.parked ? `${stays} with ${one ? 'its reason' : 'their reasons'} recorded.` : ''
    const units = c.refactor ? `${nf(c.verified)} of ${nf(c.total)} units are refactored.` : `${nf(c.verified)} of ${nf(c.total)} units are in ${c.target}.`
    const what = c.refactor ? 'Refactor' : 'Translation'
    return card({
      key: c.key, at: c.at, kind: 'done', title: c.waived ? `${what} accepted as it is. ${units}` : `${what} verified. ${units}`,
      detail: [c.waived ? DONE_WAIVED : '', parkedLine, flow].filter(Boolean).join(' '),
      stats: [
        { label: 'lines verified', value: fmtK(c.linesVerified) },
        c.tests != null ? { label: 'carried tests passed', value: nf(c.tests) } : { label: 'differential cases', value: fmtK(c.cases) },
        ...(c.refactor ? [] : [{ label: 'unsafe blocks', value: c.unsafeUsed == null ? NOT_MEASURED.toLowerCase() : c.unsafeBudget > 0 ? `${nf(c.unsafeUsed)}, limit ${nf(c.unsafeBudget)} per unit` : nf(c.unsafeUsed) }]),
        { label: isFfi(bridge) ? 'parked, bridged' : 'parked', value: nf(c.parked) },
      ],
      actions: [{ id: 'open-summary', label: 'Open the evidence report', primary: false }],
    })
  },
  /**
   * Campaign working card (mockup campNow), computed from the same lists as the bench (11.11).
   * `bridge` as in `doneTranslation`: "parked behind an FFI bridge" only for the FFI label.
   * `refactor`: an in-place refactor translates nothing ("Refactoring units, leaves first", "An agent is retrying it").
   */
  campaignWorking(c: CardBase & { verified: number; total: number; inFlight: number; parked: number; working: number; mismatch?: { unit: string; summary: string } | null; bridge?: string | null; refactor?: boolean }): NowCard {
    const bridge = c.bridge ?? null
    const parked = !c.parked ? '' : isFfi(bridge) ? `, ${nf(c.parked)} parked behind an FFI bridge` : bridge ? `, ${nf(c.parked)} parked (${bridge})` : `, ${nf(c.parked)} parked`
    const tail = `${nf(c.verified)} of ${nf(c.total)} units verified, ${nf(c.inFlight)} in flight${parked}.`
    if (!c.inFlight && !c.working) {
      return card({ key: c.key, at: c.at, kind: 'working', title: 'Every unit is verified or parked', detail: `${nf(c.verified)} of ${nf(c.total)} units verified${parked}. Integration starts next.` })
    }
    if (c.mismatch) {
      return card({ key: c.key, at: c.at, kind: 'working', title: 'Retrying a unit after an output mismatch', detail: `${c.mismatch.unit}: ${c.mismatch.summary}. ${c.refactor ? 'An agent' : 'A translator'} is retrying it with the mismatch attached. ${nf(c.verified)} of ${nf(c.total)} units verified.` })
    }
    return card({ key: c.key, at: c.at, kind: 'working', title: c.refactor ? 'Refactoring units, leaves first' : 'Translating units, leaves first', detail: tail })
  },
  /** The stopped campaign's card (mockup nowCard, state "Planning"). Its key is always
   *  STOPPED_NOW_KEY; a caller's key is ignored so the state word never depends on it. */
  stopped(c: { at: Iso; key?: string; refactor?: boolean }): NowCard {
    return card({ key: STOPPED_NOW_KEY, at: c.at, kind: 'working', title: c.refactor ? 'Running the refactor as an ordinary task' : 'Running the port as an ordinary task', detail: 'The campaign was stopped. The orchestrator is planning the work as ordinary tasks; the inventory and evidence so far are kept.' })
  },
} as const
