/**
 * Turns the scripted run (`mock.ts`) into the contract the pane reads (`AidlcSnapshot` + `AgentNode`,
 * MASTER-PLAN A.4): the fake source stands in for the host's snapshot builder and the client's tree join,
 * so the pane only ever sees contract shapes. The Now card is the mockup's `nowCard` ported to the
 * contract (title, detail, ask, refs, actions, stats); everything the mockup renders around it (the state
 * word, the dot, the "Needed from you" line, the fine print) is the pane's own copy.
 *
 * Conventions this mapping fixes for the pane (also in build/notes/A04.md):
 * - an approval card with no `approve` action and a non-null `approvals[].command` means the approve route
 *   is unavailable (&noroute=1): the pane shows the copy-command block;
 * - the plan's milestones list every planned task id (the plan table) while `tasks` holds the task files
 *   written so far, as the scripts add them one by one;
 * - the tree root is the session (`session.id`); team edges name it `ROOT_AGENT` ('root');
 * - a campaign whose units are not planned yet has `modules: []`, `units: ''` and zero totals;
 * - a milestone whose mockup label has no time (Wave 2 and 3: "Nov 20") is due as a local date
 *   ('2026-11-20'); one with a time (Wave 1: "Nov 12, 14:20") as a full ISO time;
 * - the source folds (the harness passes non-finite linger windows, `DEMO_LINGER`): the tree holds
 *   exactly the agents the mockup still draws (`gone !== true`); `team.history` keeps the newest segment
 *   of every agent the mockup folded into its task's "n done" (`counted`), so the pane folds and counts
 *   it from the history; an agent folded on a task without a count (the agents a held turn stopped, a
 *   failed one after its minute) has no segment left there, so the pane neither draws nor counts it;
 * - the snapshot is dated at the newest event of its step (`lastStamp`), never older than what it holds;
 * - the held task (no review record) is blocked on a person: `blocking.human_step` at implementation.
 */

import {
  CAMPAIGN_CAPS, CAPS, GATE_TABLE, ROOT_AGENT, UNIT_CHARS, UNIT_STRING_MAX,
} from '../../contract/index.js'
import type {
  AgentNode, AgentSegment, AgentTag, AidlcSnapshot, Campaign, CampaignActive, CampaignModule, GateDef, GateId, GateKey, Milestone,
  GateMode, NowCard, Reason, RepoConfigValues, Requirement, StepStatus, Task, TaskGate, TeamEdge, UnitState,
} from '../../contract/index.js'
import { permissionApproval, permissionCard } from '../../host/loop/cards.js'
import type { PermissionAsk } from '../../host/loop/ports.js'
import { NOW_CARDS } from '../model/copy.js'
import { configBlock } from './config.js'
import {
  counts, fmtClock, fmtK, fmtMin, gateDef, GATES, inFlightUnits, lastStamp, live, MILESTONES, MODEL, modStats, nf, orchAct, phases, plural,
  roleIcon, roleName, START, TASKDEF, verifiedN, working,
} from './mock.js'
import type { MockAgent, MockCampaign, MockGate, MockRun, MockSeg, MockTask, MockUnit, UnitStateName } from './mock.js'
import type { Player } from './player.js'

export const DEV_SESSION_ID = 'dev-session'
/** The scripted campaign's bridge label (C++ to Rust: the adapter's "FFI stub") and its repair round limit (mockup "of 6"). */
export const DEV_BRIDGE = 'FFI stub'
export const DEV_REPAIR_ROUNDS = 6
export const iso = (ms: number): string => new Date(ms).toISOString()
const cut = (s: string, n: number): string => s.length <= n ? s : s.slice(0, n)
const keyOf = (id: GateId): GateKey => GATE_TABLE.find(g => g.id === id)!.key
const isHard = (id: GateId): boolean => gateDef(id).hard

/** Extra switches of the fake source that the mockup does not have. */
export interface ContractOptions {
  /** Campaign adapter not verified on a real toolchain (shows B.6's label; the mockup has no such line). */
  unverified?: boolean
  /** Activity text per agent as the source shows it (250 ms throttle); default: the newest text. */
  activityText?: (a: MockAgent) => string
  /**
   * Saved repo settings (`config.ts`; the `cfg=` parameter or a save in the settings layer): the config block
   * and every task gate follow its gate modes as the host derives them: an Off gate is `off` with status
   * `skip` and keeps its attempt and history; a `fail` on a gate that is not hard is a `warn` (task gates,
   * `health.check.gates`), and the check fails only on a hard gate. Absent or null: the mockup's gates
   * (standard profile, design approval by record), unchanged.
   */
  config?: RepoConfigValues | null
  /** The chat session the snapshot and the tree belong to (`DevSource.switchSession`); default `DEV_SESSION_ID`. */
  sessionId?: string
}

/** The gate modes of saved settings, or null for the mockup's own. */
export type Modes = Readonly<Record<GateKey, GateMode>> | null
const modesOf = (opts: ContractOptions): Modes => opts.config?.gates ?? null
const modeOf = (modes: Modes, id: GateId): GateMode => modes === null ? (isHard(id) ? 'hard' : 'soft') : modes[keyOf(id)]
/** Saved settings only: a `fail` on a gate that is not hard is a `warn` (the host's rule); otherwise unchanged. */
function demote<S extends string>(modes: Modes, id: GateId, status: S): S | 'warn' {
  return modes !== null && status === 'fail' && modeOf(modes, id) !== 'hard' ? 'warn' : status
}

/* ---------------------------------------------------------------- tasks, requirements, plan */

function taskGate(id: GateId, g: MockGate, modes: Modes): TaskGate {
  const state = modeOf(modes, id)
  const prev = g.previous ?? []
  const done = g.status !== 'pending'
  const attempt = g.attempt ?? (done ? prev.length + 1 : 0)
  const previous = prev.slice(-20).map(p => ({ status: p.status, message: cut(p.message ?? '', CAPS.finding), at: iso(p.at ?? START), attempt: p.attempt }))
  // a gate the saved settings turn off is not checked: no result and no finding, but it keeps its attempt
  // and history as the host does (snapshot/gates.ts nextAttempt keeps both for `skip`)
  if (state === 'off') return { key: keyOf(id), id, state, status: 'skip', top: null, findingCount: 0, source: 'derived', as_of: null, attempt, previous }
  // with saved settings, errors on a gate that does not block read as a warning (snapshot/gates.ts:
  // `mode === 'hard' ? 'fail' : 'warn'`); the finding keeps its error level. No saved settings: the mockup's status.
  const status = demote(modes, id, g.status)
  return {
    key: keyOf(id), id, state, status,
    top: g.finding !== undefined && g.finding !== '' ? { level: g.status === 'warn' ? 'warning' : g.status === 'fail' ? 'error' : 'info', message: cut(g.finding, CAPS.finding), location: null } : null,
    findingCount: g.finding !== undefined && g.finding !== '' ? 1 : 0,
    source: done ? 'check' : 'derived', as_of: done && g.at !== undefined ? iso(g.at) : null,
    attempt, previous,
  }
}

/** The held scenario's blocker: the stop guard kept the turn open because the task has no review record. */
const HELD_BLOCKING = { gate: 'implementation', message: 'No review record', human_step: true } as const

export function toTask(r: MockRun, t: MockTask, modes: Modes = null): Task {
  const hardFail = GATES.find(g => modeOf(modes, g.id) === 'hard' && t.gates[g.id].status === 'fail')
  const waitingGate = GATES.find(g => modeOf(modes, g.id) !== 'off' && t.gates[g.id].status === 'waiting')
  // mockup statusWord: a waiting gate or the held task reads "Waiting for you"; the contract says so with a human step
  const blocking = waitingGate !== undefined
    ? { gate: keyOf(waitingGate.id), message: cut(t.gates[waitingGate.id].finding ?? 'Needs a person', CAPS.finding), human_step: true }
    : r.held !== undefined && r.held.task === t.id ? { ...HELD_BLOCKING }
    : hardFail !== undefined ? { gate: keyOf(hardFail.id), message: cut(t.gates[hardFail.id].finding ?? `${hardFail.name} failed`, CAPS.finding), human_step: false } : null
  return {
    id: t.id, file: `aidlc/tasks/${t.status === 'complete' ? 'done/' : ''}task-${String(t.id)}.md`, title: t.title,
    type: null, scope: null, priority: null, milestone: t.ms, status: t.status, since: t.since === null ? null : iso(t.since), commit: t.commit ?? null,
    requirements: t.reqs.slice(), design_refs: ['docs/design/hld/export-pipeline.md'], depends_on: t.deps.slice(),
    deps_complete: t.deps.every(d => r.tasks.find(x => x.id === d)?.status === 'complete'),
    subtasks: t.subs.map((s, i) => ({ id: `${String(t.id)}.${String(i + 1)}`, title: s.title, done: s.done, total: s.total })),
    acceptance: { done: t.subs.filter(s => s.done >= s.total).length, total: t.subs.length },
    gates: GATES.map(g => taskGate(g.id, t.gates[g.id], modes)),
    blocking,
    reviews: t.review === null ? [] : [{ gate: 'implementation', state: 'approve', verdict: t.review.verdict, sealed_at: iso(t.review.at), mode: 'headless' }],
    handoff: null, tracker: { row: true, ticked: t.status === 'complete' }, module: null,
  }
}

/** Task ids the plan lists for a milestone (TASKDEF, then the &tasks= padding in Wave 3). */
const milestoneOf = (id: number): string => TASKDEF[id]?.ms ?? 'Wave 3'
const pad2 = (n: number): string => String(n).padStart(2, '0')
/**
 * A milestone's due value as the plan file would carry it: a local date ('2026-11-20') when the mockup's
 * label has no time ("Nov 20"), a full ISO time when it has one ("Nov 12, 14:20"). The pane prints a
 * date as "Nov 20" and a time as "Nov 12, 14:20" (A03 `fmtDue`).
 */
function dueValue(name: string): string | null {
  const m = MILESTONES[name]; if (m === undefined) return null
  if (/\d:\d/u.test(m.label)) return iso(m.due)
  const d = new Date(m.due)
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function planBlock(r: MockRun): AidlcSnapshot['plan'] {
  const ids = r.planIds
  const names: string[] = []; for (const id of ids) { const ms = milestoneOf(id); if (!names.includes(ms)) names.push(ms) }
  const milestones: Milestone[] = names.map((name): Milestone => {
    const planned = ids.filter(id => milestoneOf(id) === name)
    const complete = r.tasks.filter(t => t.ms === name && t.status === 'complete').length
    const due = MILESTONES[name]?.due ?? null   // overdue from the number, whatever the due value shows
    return { name, due: dueValue(name), tasks: planned, complete, members: planned.length, overdue: due !== null && r.clock > due && complete < r.tasks.filter(t => t.ms === name).length }
  })
  const next = milestones.find(m => m.complete < m.members) ?? null
  return {
    file: 'aidlc/plans/plan-export-v2.md', title: r.title, status: r.finished ? 'complete' : 'in_progress',
    progress: { complete: counts(r).done, members: ids.length }, milestones, next_milestone: next === null ? null : { name: next.name, due: next.due },
  }
}

function requirements(r: MockRun): Requirement[] {
  return r.reqs.map(q => ({
    id: q.id, title: q.title, file: 'docs/requirements/export.md', covered: q.covered,
    tasks: r.tasks.filter(t => t.reqs.includes(q.id)).map(t => t.id),
  }))
}

/* ---------------------------------------------------------------- the Now card (mockup `nowCard`) */

const ref = (path: string): { label: string; path: string } => ({ label: cut(path.split('/').at(-1) ?? path, CAPS.title), path })
const APPROVAL_ID = (r: MockRun): string => `appr-design-${String(r.step)}`
const QUESTION_ID = 'appr-question-44'
export const SETUP_ID = 'appr-setup'

/**
 * The open tool permission request of the dev permission state (`scn=permission`, requests/A11.md item 46), in
 * the host's shape, so the Now card and the approval entry are the host's own (`permissionCard`, `permissionApproval`)
 * and the harness pictures carry the app copy. Null when the run has none.
 */
function devPermission(r: MockRun): PermissionAsk | null {
  const p = r.permission
  if (p === undefined || p === null || r.question === undefined || r.question === null) return null
  return { key: `${p.session}:dev-permission`, session: p.session, child: true, tool: p.tool, summary: p.summary, reason: null, at: iso(lastStamp(r)), shown: true, timer: null }
}

export function nowCard(p: Player, r: MockRun): NowCard {
  const at = iso(lastStamp(r))   // the card follows the events of its step (an approval reads newer than what led to it)
  const card = (c: Partial<NowCard> & Pick<NowCard, 'key' | 'kind' | 'title'>): NowCard => ({
    key: c.key, kind: c.kind, title: c.title, detail: c.detail ?? '', ask: c.ask ?? null, at, refs: c.refs ?? [], actions: c.actions ?? [], stats: c.stats ?? [],
  })
  if (r.kitDown !== undefined) {
    return card({ key: 'kit', kind: 'problem', title: 'The AIDLC kit stopped responding', ask: 'retry the kit, or check its path.',
      detail: `aidlc status timed out after 30 s at ${fmtClock(r.kitDown.since)}. Gate results are from ${fmtClock(r.kitDown.asOf)}, before it stopped. Guards are failing open, so writes under aidlc/reviews are not being checked.`,
      actions: [{ id: 'retry-kit', label: 'Retry the kit', primary: true }, { id: 'show-kit', label: 'Show kit path', primary: false }] })
  }
  const ask = devPermission(r)
  if (ask !== null) return permissionCard(ask, r.permission!.who, 0, working(r).length > 0)
  if (r.question !== undefined && r.question !== null) {
    return card({ key: 'question', kind: 'question', title: r.question.title, detail: r.question.detail, ask: "answer the orchestrator's question in the chat.",
      actions: [{ id: 'answer', label: 'Answer in chat', primary: true, approval: QUESTION_ID }] })
  }
  if (r.paused !== undefined) {
    return card({ key: 'paused', kind: 'paused', title: 'Paused after an error', detail: r.paused.error + ' Agents in flight were stopped; their work so far is kept.', ask: 'resume the run when you are ready.',
      actions: [{ id: 'resume', label: 'Resume', primary: true }, { id: 'show-error', label: 'Show the error', primary: false }] })
  }
  if (r.held !== undefined) {
    // The product's own held card (DEVIATIONS 123: its sentences differ from the mockup's).
    return NOW_CARDS.held({ key: 'held', at, task: 43 })
  }
  if (r.approval !== null) {
    const a = r.approval; const id = APPROVAL_ID(r)
    const changes = { id: 'request-changes' as const, label: 'Request changes', primary: false, approval: id }
    return card({ key: 'approval:' + a.title, kind: 'approval', title: a.title, detail: a.detail, refs: a.refs.slice(0, 10).map(ref),
      ask: p.opts.noRoute ? 'run the approval command, or ask for changes.' : 'approve the design or ask for changes.',
      actions: p.opts.noRoute ? [changes] : [{ id: 'approve', label: 'Approve design', primary: true, approval: id }, changes] })
  }
  if (r.finished) {
    if (r.kind === 'translation') {
      const c = r.campaign!; const pk = c.units.filter(u => u.state === 'parked').length
      // The product's own done card (`NOW_CARDS.doneTranslation`), so the parity pictures show what the app
      // says: the unsafe stat reads "1, limit 8 per unit" (DEVIATIONS 120) and the parked sentence says
      // "in the source language" where the mockup says "in C++" (DEVIATIONS 118).
      return NOW_CARDS.doneTranslation({
        key: 'done', at, verified: verifiedN(c), total: c.units.length, target: 'Rust', parked: pk,
        linesVerified: c.units.filter(u => u.state !== 'parked').reduce((s, u) => s + u.loc, 0), cases: c.golden.total + 2400,
        unsafeUsed: c.unsafe.used, unsafeBudget: c.unsafe.budget, bridge: DEV_BRIDGE,
      })
    }
    const n = r.agents.length, retries = r.agents.filter(a => a.attempt > 1).length, cov = r.reqs.filter(q => q.covered === 'passed').length
    // (r2) honest title: "All eight gates passed" only when every gate passed for the whole plan
    const warned = GATES.filter(g => r.projGates[g.id].status === 'warn')
    const odd = r.tasks.filter(t => Object.values(t.gates).some(g => g.status === 'unknown'))
    const allEight = warned.length === 0 && odd.length === 0 && GATES.every(g => r.projGates[g.id].status === 'pass') && r.tasks.every(t => GATES.every(g => t.gates[g.id].status === 'pass'))
    const left = [warned.length > 0 ? `${warned.map(g => g.name).join(' and ')} passed with a warning` : '', odd.length > 0 ? `Task ${odd.map(t => String(t.id)).join(', ')} has no deploy readiness result` : ''].filter(Boolean).join('; ')
    return card({ key: 'done', kind: 'done', title: allEight ? 'All eight gates passed. The plan is complete.' : 'Every hard gate passed. The plan is complete.',
      detail: allEight ? 'Every requirement traces to a passing test.' : `${left}. REQ-008 has static coverage only.`,
      stats: [
        { value: String(counts(r).done), label: 'tasks closed' },
        { value: `${String(cov)} of ${String(r.reqs.length)}`, label: 'requirements covered' },
        { value: `${String(n)}, ${String(retries)} retried`, label: 'agents used' },
        { value: fmtMin(r.clock - START), label: 'elapsed' },
      ],
      // the mockup also has a "Record the REQ-008 test" button; the contract has no action id for it (notes, gap 3)
      actions: [{ id: 'open-summary', label: 'Open the summary', primary: false }] })
  }
  if (r.stopped) {
    return card({ key: 'stopped', kind: 'working', title: 'Running the port as an ordinary task',
      detail: 'The campaign was stopped. The orchestrator is planning the work as ordinary tasks; the inventory and evidence so far are kept.' })
  }
  const P = phases(r); const ph = P[r.phase] ?? P[0]!; const phName = ph.full ?? ph.name
  if (r.nowMsg.key > 0) return card({ key: 'w' + String(r.nowMsg.key), kind: 'working', title: cut(r.nowMsg.title, CAPS.title), detail: cut(r.nowMsg.detail, CAPS.detail) })
  const n = working(r).length
  return card({ key: 'w0', kind: 'working', title: `${phName}${n > 0 ? `, ${plural(n, 'agent')} working` : ''}` })
}

/* ---------------------------------------------------------------- campaign */

const STEP_OF: Readonly<Record<UnitStateName, readonly string[]>> = {
  queued: ['', '', '', '', ''], captured: ['pass', '', '', '', ''], translating: ['pass', 'running', '', '', ''], compiling: ['pass', 'running', '', '', ''],
  equivalence: ['pass', 'pass', 'running', '', ''], failed: ['pass', 'pass', 'fail', '', ''], reviewing: ['pass', 'pass', 'pass', 'running', ''],
  verified: ['pass', 'pass', 'pass', 'pass', ''], integrated: ['pass', 'pass', 'pass', 'pass', 'pass'], parked: ['pass', 'pass', 'waiting', '', ''],
}
/** Mockup `stepStates`: the five-step track of one unit (Captured, Compiles, Equivalent, Reviewed, Integrated). */
export function stepStates(u: Pick<MockUnit, 'state' | 'agent'>): CampaignActive['state_by_step'] {
  const raw = u.state === 'queued' && u.agent !== null ? ['running', '', '', '', ''] : STEP_OF[u.state]
  return raw.map(s => (s === '' ? 'pending' : s) as StepStatus) as CampaignActive['state_by_step']
}
/** Mockup `etaText` minutes (null unless running). */
export function etaMinutes(c: MockCampaign): number | null {
  if (c.stage !== 'running') return null
  const left = c.units.length - verifiedN(c) - c.units.filter(u => u.state === 'parked').length
  return Math.max(5, Math.round(left * 0.19 / 5) * 5)
}

function campaignBlock(r: MockRun, opts: ContractOptions): Campaign {
  const c = r.campaign!; const planned = c.planned
  const k = (...s: UnitStateName[]) => c.units.filter(u => s.includes(u.state)).length
  const modules: CampaignModule[] = planned ? c.modules.map((m): CampaignModule => {
    const st = modStats(c, m.id); const us = c.units.filter(u => u.mod === m.id)
    const cnt: Partial<Record<UnitState, number>> = {}; for (const u of us) cnt[u.state] = (cnt[u.state] ?? 0) + 1
    return { id: m.id, name: m.id, order: m.order, total: st.total, verified: st.verified, parked: st.parked, in_flight: inFlightUnits(c).filter(u => u.mod === m.id).length, counts: cnt }
  }) : []
  const fl = planned ? inFlightUnits(c) : []
  const active: CampaignActive[] = fl.slice(0, CAMPAIGN_CAPS.active).map((u): CampaignActive => ({
    id: u.name, index: u.idx, name: u.name, module: u.mod, step: u.state, state_by_step: stepStates(u), agent: u.agent,
    attempt: Math.max(1, u.attempts + (u.state === 'failed' ? 0 : 1)), round: u.state === 'compiling' ? u.round : null, pairs: u.pairs,
    message: u.msg === undefined || u.msg === null ? null : cut(u.msg, CAPS.finding),
  }))
  const parked = planned ? c.units.filter(u => u.state === 'parked').map(u => ({ id: u.name, index: u.idx, name: u.name, module: u.mod, reason: u.msg ?? 'Recursion depth differs on 3 inputs', bridge: DEV_BRIDGE })) : []
  const mismatched = c.units.filter(u => u.state === 'failed' && u.msg !== undefined && u.msg !== null).slice(0, c.mismatches)
  const unitString = planned ? c.units.map(u => UNIT_CHARS[u.state]).join('') : ''
  return {
    id: 'camp-libgeo', stage: r.stopped ? 'cancelled' : c.stage, pair: { from: 'C++', to: 'Rust' }, files: c.files,
    loc: { total: c.loc, verified: c.units.filter(u => u.state === 'verified' || u.state === 'integrated').reduce((a, u) => a + u.loc, 0) },
    eta_minutes: etaMinutes(c),
    totals: planned
      ? { queued: k('queued'), captured: k('captured'), in_progress: k('translating', 'compiling', 'equivalence', 'reviewing'), verified: k('verified'), integrated: k('integrated'), parked: k('parked'), failed: k('failed'), stale: 0 }
      : { queued: 0, captured: 0, in_progress: 0, verified: 0, integrated: 0, parked: 0, failed: 0, stale: 0 },
    modules,
    units: unitString.length > UNIT_STRING_MAX ? null : unitString,
    unit_index: planned ? c.modules.map(m => ({ module: m.id, count: m.count })) : [],
    active, parked,
    evidence: {
      golden: { ...c.golden }, mismatches: mismatched.map(u => ({ unit: u.name, summary: cut(u.msg ?? '', CAPS.finding) })),
      fuzz_seconds: c.fuzzMin * 60, coverage_src: c.coverage, tests_carried: c.testsCarried, lint: { tool: 'clippy', warnings: c.lint },
    },
    // The scripted campaign never has two unsafe blocks in one unit, so the mockup's "used of budget" meter is
    // also the worst unit against the limit; no unit is over it. `repair_rounds`: the mockup's "of 6".
    unsafe: { budget: c.unsafe.budget, used: c.unsafe.used, justified: c.unsafe.used, worst: c.unsafe.used, over: 0 },
    repair_rounds: DEV_REPAIR_ROUNDS,
    index_tier: { tier: 2, label: DEV_INDEX_TIER_LABEL },
    live_verified: opts.unverified !== true,
    as_of: iso(r.check.at ?? r.clock),
  }
}

/**
 * The index tier label the host sends for tier 2 (`src/campaign/types.ts` `TIER_LABELS[2]`), so the
 * harness shows the line the app shows ("Index: Parser (tree-sitter)", DEVIATIONS 47). A copy, not an
 * import: the pane bundle does not load the campaign engine; `contract-map.test.ts` keeps them equal.
 */
export const DEV_INDEX_TIER_LABEL = 'Parser (tree-sitter)'

/* ---------------------------------------------------------------- team and tree */

function stationOf(r: MockRun, s: number | string | null): string | null {
  if (s === null) return null
  return r.kind === 'translation' ? `module:${String(s)}` : `task:${String(s)}`
}
const parentOf = (from: string): string => from === 'orch' ? ROOT_AGENT : from

/** The newest handoff into each agent, in one pass over the links (mapping N agents stays N + links, not N x links). */
function handoffsIn(r: MockRun): Map<string, string> {
  const m = new Map<string, string>()
  for (const l of r.links) if (l.kind === 'handoff' && l.from !== 'orch') m.set(l.to, l.from)
  return m
}

export function tagOf(r: MockRun, a: MockAgent, handIn?: ReadonlyMap<string, string>): AgentTag {
  const hand = handIn !== undefined ? handIn.get(a.id) : r.links.slice().reverse().find(l => l.to === a.id && l.kind === 'handoff' && l.from !== 'orch')?.from
  const unit = r.campaign?.units.find(u => u.agent === a.id)
  return {
    agentId: a.id, role: a.role, display: roleName(a.role), glyph: roleIcon(a.role), station: stationOf(r, a.station), gate: null,
    attempt: a.attempt, retryOf: a.attempt > 1 ? a.id : null, handoffFrom: hand ?? null, unit: unit === undefined ? null : unit.name,
  }
}

/**
 * An agent the mockup folded on a task without counting it in that task's "n done" (`t.finished`): the
 * agents a held turn stopped, a failed agent after its minute. Its segments leave the history, so the
 * pane (which counts every folded agent it knows only from the history) neither draws nor counts it.
 * Folds off a task (staff, modules) never count, so those keep their segments for the timeline.
 */
export const uncountedFold = (r: MockRun, a: MockAgent): boolean => a.gone === true && a.counted !== true && r.kind === 'general' && typeof a.station === 'number'

/**
 * The segments `team.history` carries, oldest first: every segment except those of `uncountedFold`
 * agents, cut to `CAPS.history` by dropping the oldest; the newest segment of every counted fold is
 * never cut (it is what makes the pane count that agent), so the cut takes the oldest of the others.
 */
export function historySegs(r: MockRun, byId: ReadonlyMap<string, MockAgent>): MockSeg[] {
  const keep = r.segs.filter(s => { const a = byId.get(s.a); return a !== undefined && !uncountedFold(r, a) })
  if (keep.length <= CAPS.history) return keep
  const need = new Map<string, number>()   // counted fold -> index of its newest segment in `keep`
  keep.forEach((s, i) => { const a = byId.get(s.a)!; if (a.gone === true && a.counted === true) need.set(s.a, i) })
  const must = new Set(need.values())
  let room = CAPS.history - must.size
  const out: MockSeg[] = []   // newest first
  for (let i = keep.length - 1; i >= 0; i--) {
    if (must.has(i)) out.push(keep[i]!)
    else if (room > 0) { out.push(keep[i]!); room-- }
  }
  if (out.length > CAPS.history) out.length = CAPS.history
  return out.reverse()
}

function team(r: MockRun): AidlcSnapshot['team'] {
  const byId = new Map(r.agents.map(a => [a.id, a]))
  const history: AgentSegment[] = historySegs(r, byId).map((s): AgentSegment => {
    const a = byId.get(s.a)!
    return {
      agentId: s.a, role: a.role, display: roleName(a.role), station: stationOf(r, s.st), from: iso(s.t0), to: s.t1 === null ? null : iso(s.t1),
      outcome: s.t1 === null ? 'running' : (s.outcome ?? 'done'), parent: parentOf(a.from), retryOf: s.att > 1 ? s.a : null,
    }
  })
  const edges: TeamEdge[] = r.links.slice(-CAPS.edges).map((l): TeamEdge => ({ from: parentOf(l.from), to: l.to, kind: l.kind === 'spawn' ? 'spawned' : 'handoff', at: iso(l.at) }))
  const registry: { id: string; name: string; role: string }[] = []
  for (const a of r.agents) if (!registry.some(x => x.id === a.role)) registry.push({ id: a.role, name: roleName(a.role), role: a.role })
  const hand = handoffsIn(r)
  return { live: live(r).slice(-CAPS.live).map(a => tagOf(r, a, hand)), history, edges, registry: registry.slice(0, CAPS.registry) }
}

const NODE_STATUS: Readonly<Record<MockAgent['status'], AgentNode['status']>> = { running: 'running', done: 'completed', failed: 'failed', waiting: 'waiting', paused: 'interrupted' }
const ORCH_STATUS: Readonly<Record<MockRun['orch']['status'], AgentNode['status']>> = { running: 'running', waiting: 'waiting', done: 'idle', paused: 'idle' }

/**
 * Agents in the tree: exactly the agents the mockup still draws (`gone !== true`). The source folds:
 * an agent leaves the tree at the moment the mock sets `gone` (its wall-clock linger, on the source's
 * fold timer, also while the run clock stands still), and the pane, given non-finite linger windows,
 * draws what the tree holds and folds what it dropped. "n done" comes from the history (`historySegs`).
 */
const inTree = (a: MockAgent): boolean => a.gone !== true

/** The client-assembled agent tree: the session's orchestrator with the run's agents under it (`inTree`). */
export function toTree(p: Player, opts: ContractOptions = {}): AgentNode | null {
  const r = p.run; if (r === null || p.loading) return null
  const text = opts.activityText ?? ((a: MockAgent) => a.activity)
  const hand = handoffsIn(r)
  const rootId = opts.sessionId ?? DEV_SESSION_ID
  const children: AgentNode[] = r.agents.filter(inTree).map((a): AgentNode => ({
    id: a.id, parentId: rootId, depth: 1, label: roleName(a.role), status: NODE_STATUS[a.status],
    // a paused agent keeps the text it had (mockup agent table: "Paused" is the status column, from `interrupted`)
    activity: { tool: null, text: cut(text(a), CAPS.activity), since: a.history[0]?.t ?? a.startedAt },
    recent: a.history.slice(0, CAPS.recent).map(h => ({ text: cut(h.text, CAPS.activity), at: h.t })),
    steps: 0, toolCalls: 0, tokens: a.tokens, model: a.model, startedAt: a.startedAt, endedAt: a.endedAt,
    lastError: a.status === 'failed' ? cut(a.activity, CAPS.finding) : null, tag: tagOf(r, a, hand), children: [],
  }))
  return {
    id: rootId, parentId: null, depth: 0, label: 'Orchestrator', status: ORCH_STATUS[r.orch.status],
    activity: { tool: null, text: cut(orchAct(r), CAPS.activity), since: r.clock },
    recent: r.log.slice(0, CAPS.recent).map(e => ({ text: cut(e.text, CAPS.activity), at: e.t })),
    steps: r.step, toolCalls: 0, tokens: 0, model: MODEL, startedAt: START, endedAt: r.finished ? r.clock : null,
    lastError: r.paused !== undefined ? r.paused.error : null, tag: null, children,
  }
}

/* ---------------------------------------------------------------- snapshot */

function checkResult(res: string): AidlcSnapshot['health']['check']['result'] {
  if (res === 'passed' || res === 'running' || res === 'stale' || res === 'never') return res
  return res.startsWith('failed') ? 'failed' : 'never'
}
const PHASE_KEY: Readonly<Record<string, GateKey | 'approval'>> = {
  Intake: 'intake', Design: 'design', Approval: 'approval', Planning: 'planning', Implementation: 'implementation', Validation: 'validation', Integration: 'integration', Deploy: 'deployment', Audit: 'audit',
}

function base(p: Player, rev: number, at: number, opts: ContractOptions): AidlcSnapshot {
  const repo = p.run?.repo ?? 'billing-service'
  return {
    v: 1, rev, at: iso(at),
    session: { id: opts.sessionId ?? DEV_SESSION_ID, active: p.scenario !== 'off', mode: 'auto', campaign: null },
    workspace: { root: `/work/${repo}`, name: repo, installed: p.scenario !== 'notinit' },
    kit: { ok: true, version: '0.2.0', source: 'bundled', python: 'python 3.12', warning: null, as_of: iso(at) },
    config: opts.config != null ? configBlock(opts.config) : { profile: 'standard', mode: p.run?.mode ?? 'orchestrated', design_approval: 'record', gates: GATE_TABLE.map((g): GateDef => ({ key: g.key, id: g.id, label: g.label, state: isHard(g.id) ? 'hard' : 'soft' })) },
    run: null, now: null, plan: null, requirements: null, tasks: null, tasks_omitted: 0, done_count: 0, approvals: [],
    team: { live: [], history: [], edges: [], registry: [] }, detect: null, campaign: null,
    health: {
      check: { result: 'never', as_of: null, head: null, failing_hard: [], gates: {} },
      uncommitted: 0, tracker_drift: [], guards: { failOpen: 0, denied: 0, lastDenial: null }, stopHeld: null, errors: [], unavailable: {},
      activity: { events: 0, agents: 0, tokens: 0 },
    },
  }
}

/** The snapshot for the player's current state; null while loading (the pane's own loading screens). */
export function toSnapshot(p: Player, rev: number, opts: ContractOptions = {}): AidlcSnapshot | null {
  if (p.loading) return null
  const r = p.run
  if (r === null) {
    const s = base(p, rev, START, opts)
    if (p.scenario === 'notinit') {
      s.config = null
      s.health.unavailable = { config: { code: 'not-installed', message: 'This workspace has no AIDLC files yet.' } }
      s.approvals = [{ id: SETUP_ID, nonce: 'dev-setup', kind: 'setup', task: null, gate: null, run: null, node: null, question: null, options: [], command: null }]
    } else {
      const off: Reason = { code: 'off', message: 'AIDLC is off for this session.' }
      s.health.unavailable = { plan: off, requirements: off, tasks: off }
    }
    return s
  }
  // dated at the newest event of the step: every event, gate result, edge and the Now card are at or before it
  const s = base(p, rev, lastStamp(r), opts)
  const modes = modesOf(opts)
  const runId = `run-${r.kind}`
  const P = phases(r); const ph = P[r.phase]
  s.session.campaign = r.kind === 'translation' && !r.stopped ? 'translation' : null
  s.run = {
    id: runId, kind: r.kind,
    state: r.finished ? 'finished' : r.stopped ? 'cancelled' : r.paused !== undefined ? 'paused' : r.held !== undefined ? 'held'
      : r.approval !== null || (r.question !== undefined && r.question !== null) ? 'waiting_human' : 'running',
    phase: ph === undefined ? null : PHASE_KEY[ph.name] ?? null,
    started_at: iso(START), ended_at: r.finished || r.stopped ? iso(r.clock) : null, retries: 0,
  }
  if (r.kitDown !== undefined) s.kit = { ok: false, version: '0.2.0', source: 'bundled', python: 'python 3.12', warning: { code: 'kit-timeout', message: `aidlc status timed out after 30 s at ${fmtClock(r.kitDown.since)}` }, as_of: iso(r.kitDown.asOf) }
  else s.kit.as_of = r.check.at === null ? null : iso(r.check.at)
  s.now = nowCard(p, r)

  const unavailable: AidlcSnapshot['health']['unavailable'] = {}
  if (r.kind === 'general') {
    s.requirements = requirements(r)
    // before the plan exists there is simply no plan yet: no "not available" reason (the pane says "Tasks appear here once the plan is written.")
    if (r.planIds.length > 0) { s.plan = planBlock(r); s.tasks = r.tasks.map(t => toTask(r, t, modes)) }
  } else {
    s.requirements = []; s.tasks = []
    unavailable.plan = { code: 'campaign', message: 'A translation campaign is planned by module in the campaign block.' }
  }
  s.done_count = counts(r).done

  if (r.approval !== null) s.approvals = [{ id: APPROVAL_ID(r), nonce: `dev-${String(r.step)}`, kind: 'design', task: null, gate: 'design', run: runId, node: null, question: null, options: [], command: r.approval.cmd }]
  else if (devPermission(r) !== null) s.approvals = [permissionApproval(devPermission(r)!, r.permission!.who)]
  else if (r.question !== undefined && r.question !== null) s.approvals = [{ id: QUESTION_ID, nonce: 'dev-question', kind: 'question', task: 44, gate: null, run: runId, node: null, question: r.question.title, options: [], command: null }]

  s.team = team(r)
  if (r.detect !== null) {
    s.detect = { kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: r.detect.lines, files: r.detect.files, score: 0.86, signals: r.detect.signals.slice(0, 12), reversible: true, at: iso(r.detect.at), stopped: r.stopped }
  }
  if (r.campaign !== null) s.campaign = campaignBlock(r, opts)

  const failingHard = new Set<GateKey>()
  for (const g of GATES) if (modeOf(modes, g.id) === 'hard' && (r.projGates[g.id].status === 'fail' || r.tasks.some(t => t.gates[g.id].status === 'fail'))) failingHard.add(keyOf(g.id))
  const gates: AidlcSnapshot['health']['check']['gates'] = {}
  for (const g of GATES) { const st = modeOf(modes, g.id) === 'off' ? 'skip' : demote(modes, g.id, r.projGates[g.id].status); if (st === 'pass' || st === 'warn' || st === 'fail' || st === 'skip') gates[keyOf(g.id)] = st === 'pass' ? 'PASS' : st === 'warn' ? 'WARN' : st === 'fail' ? 'FAIL' : 'SKIP' }
  // with saved settings the check fails only on a hard gate (snapshot/body.ts: failingHard decides the result)
  const mockResult = checkResult(r.check.result)
  const result = modes !== null && mockResult === 'failed' && failingHard.size === 0 ? 'passed' : mockResult
  s.health = {
    check: { result, as_of: r.check.at === null ? null : iso(r.check.at), head: r.check.at === null ? null : '1f3a9c2', failing_hard: [...failingHard], gates },
    uncommitted: 0, tracker_drift: [], guards: { failOpen: r.kitDown !== undefined ? 1 : 0, denied: r.guards, lastDenial: null },
    stopHeld: r.held !== undefined ? 'Task 43 is marked in review but no review was sealed.' : null,
    errors: r.paused !== undefined ? [{ code: 'run-loop-stopped', message: r.paused.error }] : [],
    unavailable,
    activity: { events: r.log.length, agents: r.agents.length, tokens: r.agents.reduce((sum, a) => sum + a.tokens, 0) },
  }
  return s
}
