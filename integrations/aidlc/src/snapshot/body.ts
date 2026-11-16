/**
 * The snapshot body (MASTER-PLAN A.4 `AidlcBody`): tier 1 (the parsed workspace) merged with
 * tier 2 (the kit's `status`, `resume` and per-gate `check` results, each with its own time) and
 * the host's own state (kit health, in-flight checks, live agent tags, guard counters, Now card,
 * campaign block). Every kit string is neutralised here; paths are copied as they are; every
 * string is cut to its contract cap. Pure, except for the gate attempt memory it updates.
 */

import { CAPS, GATE_KEYS, GATE_TABLE } from '../contract/index.js'
import type {
  AgentTag, AidlcBody, Approval, Campaign, GateKey, GateMode, Iso, Milestone, NowCard, Reason, Requirement, Review, Task, TaskStatus,
} from '../contract/index.js'
import { configBlock, PROFILE_GATES } from './config.js'
import { contractFinding, deriveTaskGates, ownsFinding, pruneMemory, REVIEWABLE_GATES } from './gates.js'
import type { GateMemory, GateSubject } from './gates.js'
import type { GateCheck, KitFinding, KitResume, KitStatus, Timed } from './kit.js'
import { kitMessage, neutralize, neutralizeOrNull } from './neutral.js'
import { clip, slashPath } from './text.js'
import type { CoverageInputs, PlanEntry, TaskEntry, WorkspaceFiles } from './workspace.js'

/** Tier 2: the kit's latest results as the host's scheduler holds them. */
export interface KitInputs {
  status?: Timed<KitStatus> | null
  resume?: Timed<KitResume> | null
  checks?: Partial<Record<GateKey, GateCheck>>
}

/** What the host adds: its own state at build time. */
export interface HostState {
  /** Build time (UTC ISO). */
  at: Iso
  /** Today's date (YYYY-MM-DD, the host's local calendar, as the kit judges overdue milestones). */
  today: string
  kit: AidlcBody['kit']
  now?: NowCard | null
  campaign?: Campaign | null
  /** Approvals the host makes itself (setup consent, orchestrator questions), added after the kit's. */
  approvals?: readonly Approval[]
  /** The one-time nonce of an open approval (host memory only); empty when the host has none. */
  nonce?: (approvalId: string) => string
  inFlight?: Partial<Record<GateKey, readonly number[] | 'all'>>
  /** Live agent tags (`team.live`); a tag at station `task:N` with a gate marks that gate running. */
  team?: readonly AgentTag[]
  check?: { running: boolean; stale: boolean }
  guards?: AidlcBody['health']['guards']
  stopHeld?: string | null
  activity?: AidlcBody['health']['activity']
  errors?: readonly Reason[]
  /** Campaign: the module each task stands for. */
  taskModules?: ReadonlyMap<number, string>
  /**
   * When the current run started (UTC ISO, `live.run.started_at`). It decides what of the closed
   * work belongs to this run: a plan under `plans/done` is shown only when it was written, or one
   * of its tasks was closed, at or after this time; a task under `tasks/done` that the shown plan
   * does not list stays listed (under Complete) only when its file changed at or after it.
   * Absent, null or unparseable (no run): neither, so a new run never starts on an old plan.
   */
  runStartedAt?: Iso | null
}

export interface BuildInput { files: WorkspaceFiles; kit: KitInputs; host: HostState; memory: GateMemory }

const HUMAN_STEP = /a human's step/iu
const ERRORS_CAP = 20

/** A UTC ISO time for a date or date-time string, or null. */
export function toIso(value: string | null | undefined): Iso | null {
  if (value === null || value === undefined || value.length === 0) return null
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T00:00:00Z` : value)
  if (Number.isNaN(ms)) return null
  const iso = new Date(ms).toISOString()
  return /^\d{4}-/u.test(iso) ? iso : null
}

const name = (text: string): string => clip(text, CAPS.name)

/** Gate modes: the kit's resolved states (status) win over the TypeScript reading of the config. */
function gateModes(files: WorkspaceFiles, status: KitStatus | null): Record<GateKey, GateMode> {
  const modes = { ...(files.config?.gates ?? PROFILE_GATES.standard) }
  if (status !== null) for (const key of GATE_KEYS) if (status.gates[key] !== undefined) modes[key] = status.gates[key]!
  return modes
}

/** The run's start as epoch ms, or null when there is no run (absent, null or unparseable). */
export function runStartMs(host: Pick<HostState, 'runStartedAt'>): number | null {
  const value = host.runStartedAt
  if (typeof value !== 'string' || value.length === 0) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * The plan the pane shows. An open plan (not under `plans/done`) wins: active before draft before
 * anything else, then one with open tasks, newest, by name. With no open plan, a plan under
 * `plans/done` only when it belongs to the current run (`runStart`, epoch ms): its file was
 * written at or after the run started, or one of its Task Breakdown members is in `doneInRun`
 * (a `tasks/done` file changed at or after the run started). Among those the newest (then the
 * later name), so a run whose plan was closed still shows it with its tasks under Complete
 * (FINAL-DESIGN 9.7). Without a run start no done plan qualifies: a new run on a workspace whose
 * last plan is done starts with `plan: null` (the "before the plan exists" state), never with the
 * old plan read as finished.
 */
export function choosePlan(
  plans: readonly PlanEntry[], doneIds: ReadonlySet<number>, runStart: number | null = null, doneInRun: ReadonlySet<number> = new Set(),
): PlanEntry | null {
  const rank = (entry: PlanEntry): number => (entry.plan.status === 'active' ? 0 : entry.plan.status === 'draft' ? 1 : 2)
  const open = (entry: PlanEntry): number => (entry.plan.tasks.some(id => !doneIds.has(id)) ? 0 : 1)
  const byName = (a: PlanEntry, b: PlanEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const candidates = plans.filter(entry => !entry.inDone)
  if (candidates.length > 0) {
    candidates.sort((a, b) => rank(a) - rank(b) || open(a) - open(b) || b.mtimeMs - a.mtimeMs || byName(a, b))
    return candidates[0]!
  }
  if (runStart === null) return null
  let newest: PlanEntry | null = null
  for (const entry of plans) {
    if (!(entry.mtimeMs >= runStart || entry.plan.tasks.some(id => doneInRun.has(id)))) continue
    if (newest === null || entry.mtimeMs > newest.mtimeMs || (entry.mtimeMs === newest.mtimeMs && byName(entry, newest) > 0)) newest = entry
  }
  return newest
}

function planBlock(entry: PlanEntry | null, doneIds: ReadonlySet<number>, today: string, kit: KitInputs, note: (r: Reason) => void): AidlcBody['plan'] {
  if (entry === null) return null
  const { plan } = entry
  // The kit's `status.active_plans` and `resume.next_milestone` only ever cover `plans/plan-*.md`
  // (status.py `_active_plans`), so for a plan under `plans/done` they are leftovers of a status
  // taken before the move (an old 2/3, a next milestone on a finished plan): the files decide.
  const kitPlan = entry.inDone ? null : kit.status?.value.activePlans.find(p => p.file === entry.name) ?? null
  let milestones: Milestone[] = []
  if (plan.milestoneProblems.length > 0) {
    note({ code: 'plan-milestones', message: clip(`The Milestones table of ${entry.path} is not valid: ${plan.milestoneProblems[0]!}`, 400) })
  } else {
    milestones = plan.milestones.map(m => {
      const complete = m.tasks.filter(id => doneIds.has(id)).length
      const fromKit = kitPlan?.milestones?.find(k => k.name === m.name) ?? null
      return {
        name: m.name, due: m.due, tasks: m.tasks.slice(0, 400),
        complete: fromKit?.complete ?? complete, members: fromKit?.members ?? m.tasks.length,
        overdue: fromKit?.overdue ?? (m.due !== null && m.due < today && complete < m.tasks.length),
      }
    }).slice(0, 200)
  }
  const members = plan.tasks.length
  const complete = plan.tasks.filter(id => doneIds.has(id)).length
  const kitNext = entry.inDone ? null : kit.resume?.value.nextMilestone ?? null
  let next: { name: string; due: string | null } | null = null
  if (kitNext !== null && (kitNext.plan === null || kitNext.plan === entry.name)) next = { name: clip(kitNext.name, 200), due: kitNext.due }
  else {
    const first = milestones.filter(m => m.complete < m.members && m.due !== null).sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : 0))[0]
    next = first === undefined ? null : { name: first.name, due: first.due }
  }
  return {
    file: entry.path, title: plan.title, status: name(plan.status),
    progress: { complete: kitPlan?.complete ?? complete, members: kitPlan?.members ?? members },
    milestones, next_milestone: next === null ? null : { name: next.name, due: next.due === null ? null : clip(next.due, 40) },
  }
}

/**
 * The validation gate's findings that decide one requirement, by the kit's own message forms
 * (`aidlc/cli/verifiers/rtm.py`): a failed tagged test, a tagged test that did not run, no
 * verifying test at all, and a waiver that is stale because a test now verifies the requirement.
 */
const REQ_FAILED = /^REQ (.+?): a tagged test failed/u
const REQ_NOT_RUN = /^REQ (.+?) not run: /u
const REQ_NO_TEST = /^REQ (.+?) has no verifying test/u
const WAIVER_STALE = /^RTM waiver for (.+?) is stale: /u
/** The kit's aggregate line when test results were read: how many requirements a passing tagged test covers. */
const PASSING_COUNT = /^(\d{1,9}) REQs covered by passing tests\b/u
/** The kit's matrix summary: the waived orphans (requirement, test and unknown-REQ rows) it applied. */
const MATRIX_WAIVED = /^matrix: \d{1,9} REQs, \d{1,9} test files, \d{1,9} REQs covered by tests, (\d{1,9}) waived orphans/u
const RESULTS_UNREADABLE = /^test results could not be read/u
const STATIC_COVERAGE = /^coverage is static: /u

/**
 * Requirement coverage from the validation gate's last check, for every requirement at once.
 *
 * The kit names a requirement only when something is wrong with it: a failed tagged test, a
 * tagged test absent or skipped in the results ("not run"), or no verifying test (an orphan). A
 * requirement whose tagged test passed gets no finding, and neither does an orphan the RTM
 * waivers file accepts; so "no finding" alone never means passing. Here a requirement reads:
 * - `failed`, `not_run` from its own finding; an orphan (no verifying test) is `not_run`;
 * - `not_run` when it is a waived orphan (the waivers file lists it and no stale-waiver finding
 *   says a test now verifies it): a waiver is an accepted gap, never coverage;
 * - `unknown` when the gate is off, skipped or raised, or the results could not be read, or the
 *   waivers file could not be read (a waived orphan cannot be told from a covered requirement);
 * - otherwise (a silent requirement) `passed` with results, `static` without (the kit's
 *   static-coverage finding), but only while the check still speaks for today's files. It does
 *   not when `inputs` says a requirement file or folder, the config or the waivers file changed
 *   after the check (`newestMs` later than `check.at`, or `check.at` unreadable), or the waivers
 *   file the kit applied waived orphans from is gone; then every silent requirement reads
 *   `unknown` until the next check, since nothing says which of them the kit judged.
 *
 * The kit's "N REQs covered by passing tests" is an extra guard only: it counts every requirement
 * with a passing tagged test, including one that also has a failing test (`_judge_results`), so
 * at check time the silent ones are never more than N, but fewer is normal; more than N means the
 * files changed and the silent ones read `unknown`. Callers without `inputs` (unit tests of the
 * kit-only rules) get the count guard alone. A file saved while the kit was running, before
 * `check.at`, is not caught by the time test (the residual window, notes A05.md).
 */
export function coverageOf(
  ids: readonly string[], check: GateCheck | undefined, mode: GateMode, waived: ReadonlySet<string> | null, inputs?: CoverageInputs,
): Map<string, Requirement['covered']> {
  const out = new Map<string, Requirement['covered']>()
  if (check === undefined || mode === 'off' || check.status === 'SKIP' || check.status === 'ERROR') {
    for (const id of ids) out.set(id, 'unknown')
    return out
  }
  const failed = new Set<string>()
  const notRun = new Set<string>()
  const stale = new Set<string>()
  let passing: number | null = null
  let waivedOrphans = 0
  let unreadable = false
  let isStatic = false
  for (const finding of check.findings) {
    const message = finding.message
    const failedId = REQ_FAILED.exec(message)?.[1]
    if (failedId !== undefined) { failed.add(failedId); continue }
    const notRunId = REQ_NOT_RUN.exec(message)?.[1] ?? REQ_NO_TEST.exec(message)?.[1]
    if (notRunId !== undefined) { notRun.add(notRunId); continue }
    const staleId = WAIVER_STALE.exec(message)?.[1]
    if (staleId !== undefined) { stale.add(staleId); continue }
    if (finding.level === 'info') {
      const count = PASSING_COUNT.exec(message)?.[1]
      if (count !== undefined) { passing = Number(count); continue }
      const matrixWaived = MATRIX_WAIVED.exec(message)?.[1]
      if (matrixWaived !== undefined) waivedOrphans = Number(matrixWaived)
    } else if (finding.level === 'error' && RESULTS_UNREADABLE.test(message)) unreadable = true
    else if (STATIC_COVERAGE.test(message)) isStatic = true
  }
  const rest: string[] = []
  for (const id of ids) {
    if (failed.has(id)) out.set(id, 'failed')
    else if (notRun.has(id)) out.set(id, 'not_run')
    else if (unreadable || waived === null) out.set(id, 'unknown')
    else if (waived.has(id) && !stale.has(id)) out.set(id, 'not_run')
    else rest.push(id)
  }
  // `!(a <= b)` is true for an unreadable check time (NaN) as well: an undated check proves nothing new.
  const changed = inputs !== undefined && (!(inputs.newestMs <= Date.parse(check.at)) || (!inputs.waiversFile && waivedOrphans > 0))
  const word: Requirement['covered'] = changed ? 'unknown'
    : passing !== null ? (rest.length <= passing ? 'passed' : 'unknown')
      : (isStatic ? 'static' : 'unknown')
  for (const id of rest) out.set(id, word)
  return out
}

function reviewsOf(files: WorkspaceFiles, task: number, status: TaskStatus, checks: Partial<Record<GateKey, GateCheck>>): Review[] {
  const required = files.config?.review === 'required'
  const out: Review[] = []
  for (const gate of REVIEWABLE_GATES) {
    const record = files.reviews.get(`${String(task)}:${gate}`)
    if (record === undefined) {
      if (required && (status === 'review' || status === 'complete')) out.push({ gate, state: 'missing', verdict: null, sealed_at: null, mode: null })
      continue
    }
    const recordName = `review-${String(task)}-${gate}.md`
    const stale = checks[gate]?.findings.some(f => f.location !== null && f.location.replace(/\\/gu, '/').endsWith(recordName) && /\bstale\b/iu.test(f.message)) ?? false
    let state: Review['state']
    if (!record.sealed) state = 'unsealed'
    else if (stale) state = 'stale'
    else if (record.verdict === 'APPROVE') state = 'approve'
    else state = 'blocked'
    out.push({ gate, state, verdict: record.verdict, sealed_at: toIso(record.sealedAt), mode: record.mode })
  }
  return out
}

function approvalsOf(resume: KitResume | null, host: HostState): Approval[] {
  const out: Approval[] = []
  const nonce = host.nonce ?? ((): string => '')
  if (resume !== null) {
    for (const task of resume.tasks) {
      const block = task.blocking
      if (block === null || !block.designApproval) continue
      const command = resume.next.human.find(cmd => new RegExp(`--task\\s+${String(task.id)}\\b.*--gate\\s+design\\b`, 'u').test(cmd))
      if (command === undefined && !HUMAN_STEP.test(block.message)) continue
      const id = `design:${String(task.id)}`
      out.push({
        id, nonce: clip(nonce(id), CAPS.id), kind: 'design', task: task.id, gate: 'design', run: null, node: null, question: null, options: [],
        command: clip(neutralize(command ?? `python aidlc/cli review approve --task ${String(task.id)} --gate design`), 400),
      })
    }
    for (const run of resume.runs) {
      for (const node of run.nodes) {
        const id = clip(`run:${run.id}:${node.node}`, CAPS.id)
        out.push({
          id, nonce: clip(nonce(id), CAPS.id), kind: node.kind === 'question' ? 'question' : 'checkpoint', task: null, gate: null,
          run: clip(run.id, CAPS.id), node: clip(node.node, CAPS.id),
          question: node.question === null ? null : clip(neutralize(node.question), 1000),
          options: node.options.slice(0, 10).map(option => clip(neutralize(option), 200)),
          command: node.command === null || node.command.length === 0 ? null : clip(neutralize(node.command), 400),
        })
      }
    }
  }
  for (const approval of host.approvals ?? []) if (!out.some(item => item.id === approval.id)) out.push(approval)
  return out.slice(0, 50)
}

function nowCard(card: NowCard | null | undefined): NowCard | null {
  if (card === null || card === undefined) return null
  return {
    ...card,
    title: clip(neutralize(card.title), CAPS.title), detail: clip(neutralize(card.detail), CAPS.detail),
    ask: card.ask === null ? null : clip(neutralize(card.ask), CAPS.finding),
  }
}

/** One entry per task id: the active file wins over a copy under `tasks/done`. */
function entriesById(entries: readonly TaskEntry[]): Map<number, TaskEntry> {
  const byId = new Map<number, TaskEntry>()
  for (const entry of entries) {
    const held = byId.get(entry.task.id)
    if (held === undefined || (held.inDone && !entry.inDone)) byId.set(entry.task.id, entry)
  }
  return byId
}

/** A `tasks/done` file changed at or after the run started (`runStart`, epoch ms): work closed in this run. */
const closedInRun = (entry: TaskEntry, runStart: number | null): boolean => entry.inDone && runStart !== null && entry.mtimeMs >= runStart

/**
 * Order of the snapshot's tasks: the plan's Task Breakdown (done members included), then the
 * other active tasks by id, then the tasks under `tasks/done` that the shown plan does not list
 * and whose file changed at or after the run started (this run's work), by id. Without a run start
 * none of those are listed. Older done tasks outside the plan are not listed; they count in
 * `done_count`. The contract cap cuts from the end, so closed standalone tasks are cut first,
 * never an open one.
 */
function orderTasks(byId: ReadonlyMap<number, TaskEntry>, plan: PlanEntry | null, runStart: number | null): TaskEntry[] {
  const out: TaskEntry[] = []
  const placed = new Set<number>()
  for (const id of plan?.plan.tasks ?? []) {
    const entry = byId.get(id)
    if (entry === undefined || placed.has(id)) continue
    out.push(entry)
    placed.add(id)
  }
  const byTaskId = (a: TaskEntry, b: TaskEntry): number => a.task.id - b.task.id
  const unplaced = [...byId.values()].filter(entry => !placed.has(entry.task.id))
  const active = unplaced.filter(entry => !entry.inDone).sort(byTaskId)
  const closed = unplaced.filter(entry => closedInRun(entry, runStart)).sort(byTaskId)
  return [...out, ...active, ...closed]
}

/** Assemble the body. `rev` is 0 here; the builder stamps the revision. */
export function assembleBody(input: BuildInput): AidlcBody {
  const { files, kit, host, memory } = input
  const status = kit.status?.value ?? null
  const resume = kit.resume?.value ?? null
  const checks = kit.checks ?? {}
  const errors: Reason[] = [...(host.errors ?? [])]
  const note = (reason: Reason): void => { errors.push(reason) }
  for (const problem of files.problems) note(problem)

  const modes = gateModes(files, status)
  const entries = files.tasks ?? []
  const doneIds = new Set(entries.filter(entry => entry.inDone).map(entry => entry.task.id))
  const completeIds = new Set([...doneIds, ...entries.filter(entry => entry.task.status.status === 'complete').map(entry => entry.task.id)])
  const runStart = runStartMs(host)
  const doneInRun = new Set(entries.filter(entry => closedInRun(entry, runStart)).map(entry => entry.task.id))
  const planEntry = files.installed ? choosePlan(files.plans, doneIds, runStart, doneInRun) : null
  const plan = planBlock(planEntry, doneIds, host.today, kit, note)
  const milestoneOf = new Map<number, string>()
  for (const milestone of plan?.milestones ?? []) for (const id of milestone.tasks) if (!milestoneOf.has(id)) milestoneOf.set(id, milestone.name)

  const byId = entriesById(entries)
  const ordered = orderTasks(byId, planEntry, runStart)
  const shown = ordered.slice(0, CAPS.tasks)
  const kitOk = host.kit.ok
  const resumeAt = kit.resume?.at ?? host.at
  const tracker = files.tracker
  const tags = host.team ?? []
  const subjects: GateSubject[] = []
  // Ownership is judged against every task file in the workspace (done tasks and tasks past the
  // cap included), so a finding about a task that is not shown is still somebody's.
  const everyTask: GateSubject[] = entries.map(entry => ({ id: entry.task.id, file: entry.path, status: entry.task.status.status, requirements: entry.task.requirements }))
  const unownedFindings = new Map<GateKey, KitFinding[]>()
  for (const key of GATE_KEYS) {
    const check = checks[key]
    if (check === undefined) continue
    unownedFindings.set(key, check.findings.filter(finding => finding.level !== 'info' && !everyTask.some(task => ownsFinding(task, finding, key))))
  }
  const unowned: Partial<Record<GateKey, boolean>> = {}
  for (const [key, list] of unownedFindings) unowned[key] = list.length > 0

  const tasks: Task[] | null = files.tasks === null ? null : shown.map(entry => {
    const parsed = entry.task
    const subject: GateSubject = { id: parsed.id, file: entry.path, status: parsed.status.status, requirements: parsed.requirements }
    subjects.push(subject)
    const kitTask = resume?.tasks.find(t => t.id === parsed.id) ?? null
    const block = kitTask?.blocking ?? null
    const humanCommand = resume?.next.human.some(cmd => new RegExp(`--task\\s+${String(parsed.id)}\\b`, 'u').test(cmd)) ?? false
    const blocking = block === null || block.gate === null ? null : {
      gate: block.gate, message: clip(kitMessage(block.message), 400),
      human_step: block.designApproval && (HUMAN_STEP.test(block.message) || humanCommand),
    }
    const reviews = reviewsOf(files, parsed.id, parsed.status.status, checks)
    const agents = tags.filter(tag => tag.station === `task:${String(parsed.id)}`).map(tag => ({ gate: tag.gate, attempt: tag.attempt }))
    const gates = deriveTaskGates(subject, {
      blocking: blocking === null ? null : { gate: blocking.gate, message: blocking.message, human: blocking.human_step, at: resumeAt },
      reviews, agents,
    }, { modes, checks, kitOk, inFlight: host.inFlight ?? {}, unowned, at: host.at }, memory)
    const handoff = files.handoffs.get(parsed.id)
    return {
      id: parsed.id, file: entry.path, title: parsed.title,
      type: parsed.type === null ? null : name(parsed.type), scope: parsed.scope === null ? null : clip(parsed.scope, CAPS.title),
      priority: parsed.priority === null ? null : name(parsed.priority), milestone: milestoneOf.get(parsed.id) ?? null,
      status: parsed.status.status, since: parsed.status.since, commit: parsed.status.commit,
      requirements: parsed.requirements.filter(id => id.length <= 40), design_refs: parsed.designRefs.filter(ref => ref.length <= CAPS.path),
      depends_on: parsed.dependsOn.filter(id => id >= 1), deps_complete: parsed.dependsOn.every(id => completeIds.has(id)),
      subtasks: parsed.subtasks, acceptance: parsed.acceptance, gates, blocking, reviews,
      handoff: handoff === undefined ? null : {
        agent: clip(neutralize(handoff.agent), CAPS.id), role: name(handoff.role), commits: handoff.commits, tests_run: handoff.testsRun,
      },
      tracker: { row: tracker?.mentioned.has(parsed.id) ?? false, ticked: tracker?.ticked.has(parsed.id) ?? false },
      module: host.taskModules?.get(parsed.id) ?? null,
    }
  })
  pruneMemory(memory, new Set(subjects.map(subject => subject.id)))

  // Requirements, with the tasks that cite them and coverage from the validation gate. Every task
  // file counts, done ones and ones past the cap included (a requirement is cited by a closed task
  // as much as by an open one): listed tasks first in list order, then the others by id.
  const citing = new Map<string, number[]>()
  const cite = (entry: TaskEntry): void => {
    for (const id of new Set(entry.task.requirements)) {
      const list = citing.get(id)
      if (list === undefined) citing.set(id, [entry.task.id])
      else list.push(entry.task.id)
    }
  }
  const listed = new Set<number>()
  for (const entry of ordered) { listed.add(entry.task.id); cite(entry) }
  for (const entry of [...byId.values()].filter(e => !listed.has(e.task.id)).sort((a, b) => a.task.id - b.task.id)) cite(entry)
  // Coverage is judged over every requirement the workspace defines (the kit's count covers them
  // all), before the contract caps cut the list.
  const covered = files.requirements === null ? null
    : coverageOf(files.requirements.map(req => req.id), checks.validation, modes.validation, files.waivedReqs, files.coverageInputs)
  const requirements: Requirement[] | null = files.requirements === null ? null : files.requirements.slice(0, 2000)
    .filter(req => req.id.length <= 40 && req.file.length <= CAPS.path)
    .map(req => ({ id: req.id, title: req.title, file: req.file, tasks: (citing.get(req.id) ?? []).slice(0, 400), covered: covered!.get(req.id) ?? 'unknown' }))

  // Findings no task owns go to Health (errors and warnings only).
  for (const gate of GATE_TABLE) {
    for (const finding of unownedFindings.get(gate.key) ?? []) {
      note({ code: `gate-${gate.key}`, message: clip(`${gate.label}: ${contractFinding(finding).message}`, 400) })
    }
  }

  // A verifier that raised (ERROR) has no findings, only its exception text: Health shows it.
  const erroredGates = GATE_TABLE.filter(gate => checks[gate.key]?.status === 'ERROR' && checks[gate.key]!.state !== 'off')
  for (const gate of erroredGates) {
    const error = checks[gate.key]!.error ?? null
    note({ code: `gate-${gate.key}`, message: clip(`${gate.label}: the check stopped with an error${error === null || error.length === 0 ? '' : `: ${error}`}`, 400) })
  }

  // Health.
  const gateResults: AidlcBody['health']['check']['gates'] = {}
  let newest: GateCheck | null = null
  for (const key of GATE_KEYS) {
    const check = checks[key]
    if (check === undefined) continue
    if (check.status === 'PASS' || check.status === 'WARN' || check.status === 'FAIL' || check.status === 'SKIP') gateResults[key] = check.status
    if (newest === null || check.at > newest.at) newest = check
  }
  // As the kit judges: a hard FAIL fails the check, and so does a verifier that raised on any gate
  // that is not off (hard or soft); a hard gate that raised also counts as failing hard.
  const failingHard = GATE_KEYS.filter(key => (checks[key]?.status === 'FAIL' || checks[key]?.status === 'ERROR') && modes[key] === 'hard')
  const result: AidlcBody['health']['check']['result'] = host.check?.running === true ? 'running'
    : newest === null ? 'never' : host.check?.stale === true ? 'stale' : failingHard.length > 0 || erroredGates.length > 0 ? 'failed' : 'passed'
  const activeIds = entries.filter(entry => !entry.inDone).map(entry => entry.task.id)
  const drift = status?.trackerMissingRows ?? (tracker === null ? [] : activeIds.filter(id => !tracker.mentioned.has(id)))
  const unavailable = { ...files.unavailable }

  const kitBlock: AidlcBody['kit'] = {
    ...host.kit, warning: host.kit.warning === null ? null : { code: name(host.kit.warning.code), message: clip(neutralize(host.kit.warning.message), 400) },
  }
  const root = slashPath(files.root)
  const folder = root.split('/').filter(part => part.length > 0).pop() ?? root

  return {
    v: 1, rev: 0, at: host.at,
    workspace: { root: clip(root, CAPS.path), name: clip(folder, CAPS.title), installed: files.installed },
    kit: kitBlock,
    config: files.config === null ? null : configBlock({ ...files.config, gates: modes }),
    now: nowCard(host.now),
    plan,
    requirements,
    tasks,
    tasks_omitted: files.tasks === null ? 0 : Math.max(0, ordered.length - shown.length),
    done_count: status?.doneTaskCount ?? doneIds.size,
    approvals: approvalsOf(resume, host),
    campaign: host.campaign ?? null,
    health: {
      check: {
        result, as_of: newest === null ? null : newest.at, head: newest === null || newest.head === null ? null : clip(newest.head, 64),
        failing_hard: failingHard, gates: gateResults,
      },
      uncommitted: resume?.uncommitted?.length ?? 0,
      tracker_drift: drift.filter(id => id >= 1).slice(0, CAPS.tasks),
      guards: host.guards === undefined ? { failOpen: 0, denied: 0, lastDenial: null }
        : { ...host.guards, lastDenial: host.guards.lastDenial === null ? null : clip(neutralize(host.guards.lastDenial), 400) },
      stopHeld: host.stopHeld === undefined || host.stopHeld === null ? null : clip(neutralizeOrNull(host.stopHeld) ?? '', 400),
      errors: dedupe(errors).slice(0, ERRORS_CAP).map(reason => ({ code: name(reason.code.length === 0 ? 'error' : reason.code), message: clip(neutralize(reason.message), 400) })),
      unavailable,
      activity: host.activity ?? { events: 0, agents: 0, tokens: 0 },
    },
  }
}

function dedupe(reasons: readonly Reason[]): Reason[] {
  const seen = new Set<string>()
  const out: Reason[] = []
  for (const reason of reasons) {
    const key = `${reason.code}\u0000${reason.message}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(reason)
  }
  return out
}
