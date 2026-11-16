/**
 * What the loop reads from a published body (pure): the phase, the next ready task, the failing
 * gate with its top finding (the `aidlc:resume` state reminder of A.3 step 2), the open human
 * approvals, whether the plan is finished, the done card's numbers, and the fingerprint of an
 * approval's inputs (A.5 item 7: an approval whose inputs changed is refused).
 */

import { GATE_TABLE, gateLabel } from '../../contract/index.js'
import type { AgentSegment, AidlcBody, Approval, GateKey, GateStatus, Task, TaskGate } from '../../contract/index.js'
import type { KitResume } from '../../snapshot/index.js'
import { KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES } from '../internal.js'
import { clip } from './ports.js'

/** Characters per token used for the caps (conservative, as the core's guide uses). */
export const CHARS_PER_TOKEN = 3.5
/** The state reminder's cap: 200 tokens (D.2). */
export const REMINDER_TOKENS = 200
export const REMINDER_CHARS = Math.floor(REMINDER_TOKENS * CHARS_PER_TOKEN) - 20

const PASSED: ReadonlySet<GateStatus> = new Set(['pass', 'warn', 'skip'])

export const isOpenTask = (task: Task): boolean => task.status !== 'complete' && task.status !== 'abandoned'

/** The first pending task whose dependencies are complete, in plan order (A.3 step 2). */
export function nextReadyTask(body: AidlcBody | null): Task | null {
  for (const task of body?.tasks ?? []) if (task.status === 'pending' && task.deps_complete) return task
  return null
}

/**
 * The kit's open human approvals the run waits on (design approvals, checkpoints, kit run
 * questions). The setup consent is not one, and the orchestrator's own questions (`question:`
 * approvals the loop adds) are counted from the questions themselves.
 */
export function humanApprovals(body: AidlcBody | null): Approval[] {
  return (body?.approvals ?? []).filter(approval => approval.kind !== 'setup' && !approval.id.startsWith('question:'))
}

/** The first failing gate on an open task (plan order, then lifecycle order), with its top finding. */
export function failingGate(body: AidlcBody | null): { task: Task; gate: GateKey; finding: string | null } | null {
  for (const task of body?.tasks ?? []) {
    if (!isOpenTask(task)) continue
    for (const gate of task.gates) {
      if (gate.state !== 'off' && gate.status === 'fail') return { task, gate: gate.key, finding: gate.top?.message ?? null }
    }
  }
  return null
}

/**
 * Can no task go on while these approvals are open? No task that no approval holds is ready, and
 * every open task is pending or is the task of one of the approvals. A task in progress that no approval holds is work
 * that goes on, so the run is not waiting for the person alone (the rule of `currentPhase`).
 */
export function nothingProceeds(body: AidlcBody | null, approvals: readonly Approval[]): boolean {
  const held = new Set(approvals.map(approval => approval.task).filter((id): id is number => id !== null))
  // A ready task that is itself held is not work that goes on (R3-08: a caller may hold a task the body still lists pending).
  if ((body?.tasks ?? []).some(task => task.status === 'pending' && task.deps_complete && !held.has(task.id))) return false
  return (body?.tasks ?? []).filter(isOpenTask).every(task => held.has(task.id) || task.status === 'pending')
}

/** The key of one task's gate in `SettledGates` (`<task>:<gate>`). */
export const settledKey = (task: number, gate: GateKey): string => `${String(task)}:${gate}`

/** Per task and gate: the verdict the gate last settled as (any status but `running`). */
export type SettledGates = Map<string, GateStatus>

/**
 * What keeps the phase steady while a gate is checked again (L1-aw1: a planning gate that had
 * passed read `running` for a second on every host check, so the phase went implementation,
 * planning, implementation 22 times in 28 minutes, each flip a run record and a new state
 * reminder for the model). `settled` is what each gate last settled as; `floor` is the phase the
 * run record has, used for a running gate with no settled verdict in memory (after a restart): a
 * check in flight never moves the phase backward.
 */
export interface PhaseMemory { settled: ReadonlyMap<string, GateStatus>; floor: GateKey | null }

/** Record what every gate of the body that is not `running` reads now; entries of tasks gone from the body are dropped. */
export function noteSettled(settled: SettledGates, body: AidlcBody | null): void {
  if (body === null || body.tasks === null || body.health.unavailable.tasks !== undefined) return
  for (const task of body.tasks) {
    for (const gate of task.gates) if (gate.status !== 'running') settled.set(settledKey(task.id, gate.key), gate.status)
  }
  if (settled.size <= body.tasks.length * GATE_TABLE.length) return
  const ids = new Set(body.tasks.map(task => task.id))
  for (const key of [...settled.keys()]) if (!ids.has(Number(key.slice(0, key.indexOf(':'))))) settled.delete(key)
}

const GATE_ORDER = new Map(GATE_TABLE.map((gate, index) => [gate.key, index]))

/**
 * The status a gate counts as for the phase rule: its own, or while it reads `running` (an agent
 * works it, or a host check is in flight) the verdict it last settled as. With no verdict in
 * memory, a running gate before the run's phase counts as passed.
 */
function phaseStatus(task: number, gate: TaskGate, memory: PhaseMemory | undefined): GateStatus {
  if (gate.status !== 'running' || memory === undefined) return gate.status
  const last = memory.settled.get(settledKey(task, gate.key))
  if (last !== undefined) return last
  return memory.floor !== null && (GATE_ORDER.get(gate.key) ?? 0) < (GATE_ORDER.get(memory.floor) ?? 0) ? 'pass' : 'running'
}

/**
 * The current phase (FINAL-DESIGN phase rule): `approval` while a human approval is open and no
 * other task can proceed; otherwise the earliest gate in lifecycle order that is not passed on an
 * open task that is not held for a person; `audit` once every open task passed, `intake` without tasks.
 * With `memory`, a gate under a new check counts as what it last settled as (see `PhaseMemory`).
 */
export function currentPhase(body: AidlcBody | null, memory?: PhaseMemory): GateKey | 'approval' {
  const tasks = (body?.tasks ?? []).filter(isOpenTask)
  const approvals = humanApprovals(body)
  const held = new Set(approvals.map(approval => approval.task).filter((id): id is number => id !== null))
  if (approvals.length > 0 && nothingProceeds(body, approvals)) return 'approval'
  if (tasks.length === 0) return (body?.tasks ?? []).length === 0 ? 'intake' : 'audit'
  for (const { key } of GATE_TABLE) {
    for (const task of tasks) {
      if (held.has(task.id)) continue
      const gate = task.gates.find(entry => entry.key === key)
      if (gate !== undefined && gate.state !== 'off' && !PASSED.has(phaseStatus(task.id, gate, memory))) return key
    }
  }
  return 'audit'
}

/**
 * Why there is no next ready task (L3-av1: "every pending task waits on another" was said with no
 * task at all, and the orchestrator re-read the kit for 40 minutes instead of writing the plan):
 * `unknown` the task list could not be read, `none` the plan has no task yet, `blocked` pending
 * tasks exist and every one waits on another, `working` no task is pending but some are in progress
 * or in review, `closed` every task is closed.
 */
export type NoNextReason = 'unknown' | 'none' | 'blocked' | 'working' | 'closed'

/** Why no task is ready (null when one is). Part of the reminder key, so its text changes with it. */
export function noNextReason(body: AidlcBody | null): NoNextReason | null {
  if (nextReadyTask(body) !== null) return null
  if (body === null || body.tasks === null || body.health.unavailable.tasks !== undefined) return 'unknown'
  if (body.tasks.length === 0) return 'none'
  if (body.tasks.some(task => task.status === 'pending')) return 'blocked'
  return body.tasks.some(isOpenTask) ? 'working' : 'closed'
}

/** The reminder line when no task is ready: true for each reason, and with no tasks it names the next step. */
export const NO_NEXT_LINE: Readonly<Record<NoNextReason, string>> = {
  unknown: 'Next ready task: not known (the task list could not be read).',
  none: 'Tasks: none yet. Next step: write the requirements and the plan, then create its tasks with aidlc_task_write.',
  blocked: 'Next ready task: none (every pending task waits on another).',
  working: 'Next ready task: none (no task is pending; carry on with the tasks in progress).',
  closed: 'Next ready task: none (every task is closed).',
}

export interface ReminderState {
  phase: GateKey | 'approval'
  next: { id: number; title: string } | null
  /** Why no task is ready (null when `next` is set). */
  noNext: NoNextReason | null
  /** The failing gate: on an open task, or (every task closed) a hard gate the full check fails (`task` null). */
  failing: { task: number | null; gate: GateKey; finding: string | null } | null
  /**
   * Every task is closed but the plan file is still open: the file to close and the folder it is
   * moved to (under the workspace AIDLC root the plan file itself is in), else null. The run
   * finishes after that.
   */
  close: { file: string; done: string } | null
  /**
   * The run is a campaign's and the campaign is not over: its module tasks are the engine's, so the
   * reminder names no next task and no "carry on" (the campaign host's own line says what the root
   * does). Part of the reminder key.
   */
  campaign: boolean
}

/** The task line of a campaign run: never the general next-task line beside "Do not translate ... yourself". */
export const CAMPAIGN_TASKS_LINE = 'Tasks: the module tasks belong to the campaign. Do not start, do or delegate one yourself. Close one only when the Campaign line below asks you to; that line says what is yours to do.'
/** The last line of the loop's reminder part: where the details are read (the first line dropped when the reminder is over its cap). */
export const DETAILS_LINE = 'Read details with aidlc_status, aidlc_resume and aidlc_task.'
export const CAMPAIGN_DETAILS_LINE = 'Read details with campaign_status.'

/**
 * The reminder line while the run waits for a person and no task can go on (phase `approval`). It
 * is the only word the model gets on a message of the person during the wait, on a restart with the
 * gate open and in a turn that revises a design, so it says what is allowed: no task work, no
 * question about the approval, no review commands, an answer to the person, and a change to a
 * design document only when the person asks for it.
 */
export const APPROVAL_WAIT_LINE = 'The run waits for a person, who decides in the AIDLC pane. Do no task work, ask no question about the approval and run no review commands. If the person writes, answer them; change a design document only when they ask you to change it. Then end your turn.'

/** The folder a plan file is moved to when it is closed: `plans/done/` under the AIDLC root the file is in (default `aidlc`). */
export function plansDoneOf(file: string): string {
  const slashed = file.replace(/\\/gu, '/')
  const at = slashed.lastIndexOf('/plans/')
  const root = at > 0 ? slashed.slice(0, at) : slashed.startsWith('plans/') ? '' : 'aidlc'
  return `${root === '' ? '' : `${root}/`}plans/done/`
}

/** A hard gate the last full check fails while every task is closed (the finish waits on it), or null. */
export function finishFailure(body: AidlcBody | null): GateKey | null {
  if (body === null || !planFinished(body)) return null
  return body.health.check.failing_hard[0] ?? null
}

/** The triple the reminder is keyed on (phase, next ready task, failing gate and its finding). */
export function reminderState(body: AidlcBody | null, memory?: PhaseMemory, campaign = false): ReminderState {
  const next = nextReadyTask(body)
  const failing = failingGate(body)
  const finish = failing === null ? finishFailure(body) : null
  return {
    phase: currentPhase(body, memory),
    next: next === null ? null : { id: next.id, title: next.title },
    noNext: next === null ? noNextReason(body) : null,
    failing: failing !== null ? { task: failing.task.id, gate: failing.gate, finding: failing.finding } : finish === null ? null : { task: null, gate: finish, finding: null },
    close: closeOf(planToClose(body)),
    campaign,
  }
}

const closeOf = (file: string | null): ReminderState['close'] => (file === null ? null : { file, done: plansDoneOf(file) })

/**
 * The loop's part of the state reminder (one short paragraph, plain text, within the cap with the
 * other parts). It holds only the triple, so its text changes exactly when the triple does (the run
 * state is not in it: running, held and waiting are the pane's, not a reason to inject again).
 */
export function reminderText(state: ReminderState): string {
  const lines: string[] = []
  const phase = state.phase === 'approval' ? 'waiting for an approval by a person' : gateLabel(state.phase)
  lines.push(`Phase: ${phase}.`)
  // Waiting for a person with nothing else to do: never "carry on with the tasks in progress".
  if (state.phase === 'approval') lines.push(APPROVAL_WAIT_LINE)
  else if (state.campaign) lines.push(CAMPAIGN_TASKS_LINE)
  else lines.push(state.next === null ? NO_NEXT_LINE[state.noNext ?? 'unknown'] : `Next ready task: Task ${String(state.next.id)}, ${clip(state.next.title, 100)}.`)
  if (state.failing !== null) {
    const finding = state.failing.finding === null ? '' : `: ${clip(state.failing.finding, 220)}`
    lines.push(state.failing.task === null
      ? `Failing gate: ${gateLabel(state.failing.gate)} in the full check; every task is closed, so the run finishes once it passes.`
      : `Failing gate: ${gateLabel(state.failing.gate)} on Task ${String(state.failing.task)}${finding}`)
  }
  if (state.close !== null) lines.push(`Every task is closed. Close the plan: move ${clip(state.close.file, 120)} to ${clip(state.close.done, 80)} and set its Status to complete; the run finishes after that.`)
  lines.push(state.campaign ? CAMPAIGN_DETAILS_LINE : DETAILS_LINE)
  return lines.join('\n')
}

const DETAILS_LINES = /^Read details with [\w, ]+\.$/u
const FAILING_FINDING = /^(Failing gate: .+? on Task \d+): (.+)$/su
/** What a failing-gate finding is cut to when the reminder is over its cap. */
export const FINDING_SHORT = 100
/** A line is never clipped below this many characters; it is dropped whole instead. */
const LINE_FLOOR = 40

/**
 * Keep the joined reminder (the loop's part and the other parts, one line each) within its cap
 * (200 tokens), by lines: the instruction of the last line (the campaign line, the hold line) is
 * what the model must not lose, so the cut never falls there. In this order, each step only while
 * the text is still over the cap: the "Read details with ..." lines go, the finding of the failing
 * gate is cut to `FINDING_SHORT` characters, then the longest line before the last is clipped (or,
 * when it would get shorter than a clause, dropped). Only a last line that is over the cap by
 * itself is cut.
 */
export function capReminder(text: string): string {
  if (text.length <= REMINDER_CHARS) return text
  let lines = text.split('\n').filter(line => !DETAILS_LINES.test(line))
  const size = (): number => lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1)
  if (size() > REMINDER_CHARS) {
    lines = lines.map(line => {
      const failing = FAILING_FINDING.exec(line)
      return failing === null ? line : `${failing[1]!}: ${clip(failing[2]!, FINDING_SHORT)}`
    })
  }
  while (size() > REMINDER_CHARS && lines.length > 1) {
    let at = 0
    for (let i = 1; i < lines.length - 1; i++) if (lines[i]!.length > lines[at]!.length) at = i
    const keep = lines[at]!.length - (size() - REMINDER_CHARS)
    if (keep >= LINE_FLOOR) lines[at] = clip(lines[at]!, keep)
    else lines.splice(at, 1)
  }
  const joined = lines.join('\n')
  return joined.length <= REMINDER_CHARS ? joined : clip(joined, REMINDER_CHARS)
}

/**
 * Why the run waits for the kit, named like the pane's `kitDownReason`: the kit not found, Python
 * missing, Python too old, the kit refused by the runner for a reason only the person can fix
 * (`refused`), or the kit stopped answering (every other reason).
 */
export type KitWaitKind = 'notFound' | 'python' | 'pythonOld' | 'refused' | 'stopped'

/** A kit that is not ok: the run waits for it (no new rounds) until it is back. */
export interface KitWait { kind: KitWaitKind; code: string; problem: string }

/** The problem sentence of a kit that stopped answering (the core's card "The AIDLC kit stopped responding"). */
export const KIT_STOPPED_PROBLEM = 'The AIDLC kit stopped responding.'

/** The problem sentence of a kit the runner refuses to run in this workspace. */
export const KIT_REFUSED_PROBLEM = 'The AIDLC kit cannot run in this workspace.'

/**
 * The kit problem a run waits on (L4-av1, mockup 9.3 "Waiting for the AIDLC kit"): every kit that
 * is not ok, in the order of the core's problem card (runtime composeProblem) and the pane's
 * `kitDownReason`: the kit not found (no kit source, or a code of `KIT_NOT_FOUND_CODES`,
 * src/host/internal.ts; a kit inside the workspace is a locate reason and reads "not found" here
 * as on the Now card and in the pane), then Python missing, then Python too old, then a refusal of
 * the runner that only the person can fix (the host's one set `KIT_REFUSED_CODES`, the same file:
 * an unsafe git setup, an unsafe kit write path, a Python inside the workspace, the review key,
 * the arguments; a retry by itself never fixes them), else the kit stopped answering (a timeout,
 * an exit, unreadable output, the circuit open). Guards fail open in all of these, so no run work
 * goes on. Null when the kit is ok.
 */
export function kitWaitOf(body: AidlcBody | null): KitWait | null {
  if (body === null || body.kit.ok) return null
  const code = body.kit.warning?.code ?? ''
  if (body.kit.source === 'none' || KIT_NOT_FOUND_CODES.has(code)) return { kind: 'notFound', code: code === '' ? 'kit-not-found' : code, problem: 'The AIDLC kit was not found.' }
  if (code === 'python-missing') return { kind: 'python', code, problem: 'Python for the AIDLC kit was not found.' }
  if (code === 'python-too-old') return { kind: 'pythonOld', code, problem: 'The Python that was found is too old for the AIDLC kit.' }
  if (KIT_REFUSED_CODES.has(code)) return { kind: 'refused', code, problem: KIT_REFUSED_PROBLEM }
  return { kind: 'stopped', code: code === '' ? 'kit-failed' : code, problem: KIT_STOPPED_PROBLEM }
}

/**
 * The reminder while the run waits for the kit (L4-av1): the problem in plain words (no path, so
 * there is nothing to go looking for), stop and end the turn, the person's own messages are still
 * answered. The kit not found, Python or a refusal of the runner: the person fixes it and retries
 * (nothing continues by itself before that, and the reminder never says so). The kit stopped
 * answering: nothing for the person to fix by default; Cortex reads the kit again when the turn
 * ends, and the person can retry. Within the reminder cap.
 */
export function kitReminderText(kit: KitWait): string {
  if (kit.kind === 'stopped') {
    return [
      `${kit.problem} The AIDLC run waits for it, and so do its gate checks and approvals.`,
      'Stop starting new run work and end your turn. Do not try to repair the kit or Python, and do not look for their files.',
      'Cortex reads the kit again when your turn ends, and the person can click Retry the kit in the AIDLC pane; the run continues by itself once the kit answers.',
      "Still answer the person's own messages.",
    ].join('\n')
  }
  return [
    `${kit.problem} The AIDLC run is waiting for it, and so are its gate checks and approvals.`,
    'Stop work on the run now and end your turn. Do not look for the kit, Python or their files, and do not try to install or repair them.',
    'The person fixes it and clicks Retry the kit in the AIDLC pane; the run continues by itself after that.',
    "Still answer the person's own messages.",
  ].join('\n')
}

/**
 * The words a resume says while the run still waits for the kit (the route's transcript card, the
 * `/aidlc resume` answer): the resume took, but no round runs until the kit is back.
 */
export function kitWaitSuffix(kit: KitWait): string {
  return `, but it waits for the AIDLC kit: ${kit.problem} Use Retry the kit in the AIDLC pane.`
}

/** Rough token count (the same conservative estimate as the core's guide). */
export const tokensOf = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN)

const DONE_PLAN = /(^|\/)plans\/done\//u

/**
 * The plan file is closed: moved under `plans/done`, or its Status says complete or abandoned (the
 * kit's audit rule: a plan with every member complete and any other Status is "still active").
 */
export function planClosed(plan: AidlcBody['plan'] | undefined): boolean {
  if (plan === null || plan === undefined) return false
  const status = plan.status.trim().toLowerCase()
  return DONE_PLAN.test(plan.file.replace(/\\/gu, '/')) || status.startsWith('complete') || status.startsWith('abandoned')
}

/** Every task of the shown plan is closed (complete or abandoned) and at least one is complete; the plan file may still be open. */
export function tasksAllClosed(body: AidlcBody | null): boolean {
  const tasks = body?.tasks ?? []
  return body?.plan !== null && body?.plan !== undefined && tasks.length > 0 && tasks.every(task => !isOpenTask(task)) && tasks.some(task => task.status === 'complete')
}

/**
 * The plan is done (L1-av1): every task closed, at least one complete, and the plan file closed.
 * While the plan file is still active the orchestrator is still working (it closes the plan last),
 * so the run does not finish (the kit's audit would warn "the plan is still active").
 */
export function planFinished(body: AidlcBody | null): boolean {
  return tasksAllClosed(body) && planClosed(body?.plan)
}

/** Every task is closed but the plan file is still open: that file, else null. */
export function planToClose(body: AidlcBody | null): string | null {
  return body !== null && tasksAllClosed(body) && !planClosed(body.plan) ? body.plan!.file : null
}

/**
 * Work is open in the body: an open task, or a plan file that is not closed. Unknown (the task list
 * could not be read, `tasks` null or unavailable) is not open work.
 */
export function workOpen(body: AidlcBody | null): boolean {
  if (body === null || body.tasks === null || body.health.unavailable.tasks !== undefined) return false
  return body.tasks.some(isOpenTask) || (body.plan !== null && !planClosed(body.plan))
}

/** What the finish judged as the work (task ids and statuses, the plan file and its Status): a change means the work moved on. */
export function workKeyOf(body: AidlcBody | null): string {
  return JSON.stringify([(body?.tasks ?? []).map(task => [task.id, task.status]), body?.plan?.file ?? null, body?.plan?.status ?? null])
}

/**
 * What counts as progress of a run (P3R2-2, L3-av1): the task list with each task's status and its
 * ticked subtasks and acceptance items, the plan file and its Status, the requirements, the open
 * approvals, and how many agents have worked (`agents`: the team history length). While this stays
 * the same the root's steps are steps without progress.
 */
export function progressKeyOf(body: AidlcBody | null, agents = 0): string {
  return JSON.stringify([
    (body?.tasks ?? []).map(task => [task.id, task.status, task.subtasks.map(sub => sub.done), task.acceptance.done]),
    body?.plan?.file ?? null, body?.plan?.status ?? null,
    (body?.requirements ?? []).map(req => req.id),
    (body?.approvals ?? []).map(approval => approval.id),
    agents,
  ])
}

/**
 * Progress of a run that has tasks (adversarial round 3 P3R3-5): everything `progressKeyOf` holds,
 * plus each task's own inputs (`taskInputsKey`: its file, reviews, handoff, commit) and its gate
 * verdicts. A re-check that gives the same verdict (a new time, a new attempt number) is not progress. `agents` counts agents that ended done.
 * With `passed` (the loop's list of `<task>:<gate>` that reached pass or warn since the run started
 * or was resumed, P3R4-6) only an improving verdict is progress, once per task and gate: a gate
 * that regresses, or flaps between fail and pass, starts no window again.
 */
export function taskProgressKeyOf(body: AidlcBody | null, agents = 0, passed?: readonly string[]): string {
  return JSON.stringify([
    progressKeyOf(body, agents),
    (body?.tasks ?? []).map(task => [task.id, taskInputsKey(task), passed === undefined ? task.gates.map(gate => [gate.key, gate.state, gate.status]) : null]),
    passed ?? null,
  ])
}

/**
 * Progress of a campaign stage the root drives (P3R4-5): the stage, the unit totals, the modules and
 * the evidence. The plan file and its tasks are in `taskProgressKeyOf` beside it.
 */
export function campaignProgressKeyOf(body: AidlcBody | null): string {
  const campaign = body?.campaign ?? null
  if (campaign === null) return 'null'
  return JSON.stringify([campaign.stage, campaign.totals, campaign.modules.length, campaign.files, campaign.loc, campaign.evidence])
}

/** The task a run with tasks is working on: the first one in progress, else the next ready one, else the first open one. */
export function workingTask(body: AidlcBody | null): Task | null {
  const tasks = body?.tasks ?? []
  return tasks.find(task => task.status === 'in_progress') ?? nextReadyTask(body) ?? tasks.find(isOpenTask) ?? null
}

/** Agents that ended done (any station): the only agents that count as progress (a short agent that fails or is stopped does not). */
export function doneAgents(history: readonly AgentSegment[]): number {
  let count = 0
  for (const segment of history) if (segment.outcome === 'done') count += 1
  return count
}

/**
 * May the loop finish a run that is not general (adversarial round 3 N10)? Only when the campaign
 * engine has nothing left: the campaign is done, or it is integrating and no unit is queued,
 * captured, in progress, failed or stale (every unit verified, integrated or parked). Closed kit
 * tasks and a closed plan file say nothing about the units: the model has closed them itself before.
 */
export function campaignSettled(body: AidlcBody | null): boolean {
  const campaign = body?.campaign ?? null
  if (campaign === null) return false
  if (campaign.stage === 'done') return true
  if (campaign.stage !== 'integrating') return false
  const totals = campaign.totals
  return totals.queued + totals.captured + totals.in_progress + totals.failed + totals.stale === 0
}

/** Tasks that closed between two bodies (status became complete). */
export function closedTasks(before: AidlcBody | null, after: AidlcBody): number[] {
  const was = new Map((before?.tasks ?? []).map(task => [task.id, task.status]))
  return (after.tasks ?? []).filter(task => task.status === 'complete' && was.has(task.id) && was.get(task.id) !== 'complete').map(task => task.id)
}

/**
 * The inputs an approval was shown with (A.5 item 7): its own fields, for a task's approval the
 * task's title, status, requirements and design references, and for the campaign's own design
 * approval the terms it covers (`terms`, see `LoopHost.fingerprint`). A changed fingerprint retires
 * the nonce the person holds, so an approval of something that changed is refused.
 */
export function approvalFingerprint(approval: Approval, body: AidlcBody | null, terms: string | null = null): string {
  const task = approval.task === null ? null : (body?.tasks ?? []).find(entry => entry.id === approval.task) ?? null
  const inputs: unknown[] = [
    approval.kind, approval.task, approval.gate, approval.run, approval.node, approval.question, approval.options, approval.command,
    task === null ? null : [task.title, task.status, task.requirements, task.design_refs, task.file],
  ]
  if (terms !== null) inputs.push(terms)
  return JSON.stringify(inputs)
}

/**
 * What the body itself says of the terms a campaign design approval covers (the campaign, the pair,
 * the size and the unsafe budget), for the fingerprint of that approval: a campaign whose terms
 * were rewritten before the approval retires the nonce the person holds. The campaign host adds a
 * digest of the full terms (policy, thresholds, folders) through the loop-campaign link
 * (`campaign-link.ts` `registerCampaignTerms`).
 */
export function campaignTermsOf(body: AidlcBody | null): string | null {
  const campaign = body?.campaign ?? null
  return campaign === null ? null : JSON.stringify([campaign.id, campaign.pair, campaign.files, campaign.loc.total, campaign.unsafe.budget])
}

/** Is the approval still open in the kit's `resume --json` (read fresh by the approve route)? */
export function openInKit(approval: Approval, resume: KitResume): boolean {
  if (approval.kind === 'design') return resume.tasks.some(task => task.id === approval.task && task.blocking !== null && task.blocking.designApproval)
  if (approval.run === null) return false
  return resume.runs.some(run => run.id === approval.run && run.nodes.some(node => node.node === approval.node))
}

/**
 * A task's own inputs (P3-4): what its task file, its review records and its handoff say. A gate
 * failure counts toward the gate loop only when this changed since the last counted failure (or an
 * agent working the task finished), so a re-check caused by another task's files, the prompt log
 * or a restart is never an attempt.
 */
export function taskInputsKey(task: Task): string {
  return JSON.stringify([
    task.title, task.status, task.since, task.commit, task.requirements, task.design_refs, task.depends_on,
    task.subtasks.map(sub => [sub.id, sub.done, sub.total]), [task.acceptance.done, task.acceptance.total],
    task.reviews.map(review => [review.gate, review.state, review.verdict, review.sealed_at]), task.handoff, task.tracker.ticked,
  ])
}

/** Agents that finished work at a task's station (`outcome: 'done'`; a restart ends agents as `failed`). */
export function finishedAgents(history: readonly AgentSegment[], task: number): number {
  const station = `task:${String(task)}`
  let count = 0
  for (const segment of history) if (segment.station === station && segment.outcome === 'done') count += 1
  return count
}

/** One observation of a failing gate: a new attempt number, a new time or a new finding is a new one. */
export const gateObservation = (gate: Pick<TaskGate, 'attempt' | 'as_of' | 'top'>): string => `${String(gate.attempt)}|${gate.as_of ?? ''}|${gate.top?.message ?? ''}`

/** The gates the kit's stop guard judges (kit `REVIEWABLE_GATES`). */
export const REVIEWABLE_GATES: ReadonlySet<GateKey> = new Set(['design', 'implementation', 'validation', 'integration'])

/**
 * Can the kit's stop guard block at all (D.2 "Turn path: only guards that might match")? Only when a
 * reviewable gate is `hard` in the config; an unknown config is judged by the kit.
 */
export function stopGuardCanBlock(body: AidlcBody | null): boolean {
  const gates = body?.config?.gates
  if (gates === undefined || gates === null) return true
  return gates.some(gate => REVIEWABLE_GATES.has(gate.key) && gate.state === 'hard')
}

/** The full check's failing hard gate the finish waits on, with what a person can read about it. */
export function finishGate(body: AidlcBody): { gate: GateKey; finding: string | null; person: boolean } | null {
  const check = body.health.check
  const gate = check.failing_hard[0] ?? GATE_TABLE.find(entry => check.gates[entry.key] === 'FAIL')?.key ?? null
  if (gate === null) return null
  const blocked = (body.tasks ?? []).find(task => task.blocking !== null && task.blocking.gate === gate)
  const person = blocked?.blocking?.human_step === true || (gate === 'design' && body.config?.design_approval === 'record')
  return { gate, finding: blocked?.blocking?.message ?? null, person }
}

export interface DoneNumbers {
  allEight: boolean
  warned: string[]
  /** Requirements with static coverage only (excluded from `reqsCovered`, named by the card). */
  staticOnly: string[]
  /** Tasks of the run closed as complete: the body's task entries plus the ones the loop saw close in this run. */
  tasksClosed: number
  /** Requirements with a passing test (`covered === 'passed'`); static coverage is NOT counted here (copy.ts doneGeneral). */
  reqsCovered: number
  reqsTotal: number
  /** Requirements with no test result at all (`covered === 'unknown'`). */
  reqsUnknown: number
  /**
   * Whether the Validation gate checked the requirements: `off` in the profile, `skipped` by the
   * full check, else `on`. Off or skipped: no requirement was checked, so no coverage is claimed
   * (never "0 of N"; the card says "not checked").
   */
  validation: 'on' | 'off' | 'skipped' | 'unchecked'
  /**
   * Whether the body holds a full-check result at all. False after a restart (results are host
   * memory only) until a check runs again: the card then says so instead of listing every gate as
   * "not yet checked" and every requirement as uncovered (adv 4 r2 N3).
   */
  checked: boolean
  /** Closed tasks whose deploy readiness gate is on and has no result. */
  noResultTasks: number[]
  /** Gates off in the profile (or skipped by the full check). */
  off: string[]
  /** Gates the newest check has no result for (not off): with a result for other gates, they were not checked again since a restart (N12). */
  unchecked: string[]
  /** Soft gates the full check fails. */
  softFailed: string[]
}

/**
 * The done card's facts, from the current body (FINAL-DESIGN 5.4 honest titles), rebuilt on every
 * snapshot. `closedInRun`: task ids the loop saw complete during this run, so a closed plan whose
 * tasks the body no longer lists still counts them (the body's task list is only the shown list).
 * `kept`: the numbers the finish itself gave in this process; they stand in (with the current task
 * count) while the body holds no full-check result, such as during a kit retry (adv 4 r2 N3).
 */
export function doneNumbers(body: AidlcBody, closedInRun: ReadonlySet<number> = new Set(), kept: DoneNumbers | null = null): DoneNumbers {
  const gates = body.health.check.gates
  const hasCheck = GATE_TABLE.some(gate => gates[gate.key] !== undefined)
  const modes = new Map((body.config?.gates ?? []).map(gate => [gate.key, gate.state]))
  const states = GATE_TABLE.map(gate => gates[gate.key])
  const warned = GATE_TABLE.filter(gate => gates[gate.key] === 'WARN').map(gate => gate.label)
  const requirements = body.requirements ?? []
  const noResultTasks = (body.tasks ?? [])
    .filter(task => task.status === 'complete' && task.gates.some(gate => gate.key === 'deployment' && gate.state !== 'off' && gate.status === 'unknown'))
    .map(task => task.id)
  const isOff = (key: GateKey): boolean => modes.get(key) === 'off' || gates[key] === 'SKIP'
  const closed = new Set(closedInRun)
  for (const task of body.tasks ?? []) if (task.status === 'complete') closed.add(task.id)
  if (!hasCheck) {
    if (kept !== null && kept.checked) return { ...kept, tasksClosed: Math.max(kept.tasksClosed, closed.size) }
    // No full-check result in hand (after a restart): nothing is claimed and nothing is listed as failing or unchecked.
    return {
      allEight: false, warned: [], staticOnly: [], tasksClosed: closed.size, reqsCovered: 0, reqsTotal: requirements.length, reqsUnknown: requirements.length,
      validation: modes.get('validation') === 'off' ? 'off' : 'unchecked', checked: false, noResultTasks: [],
      off: GATE_TABLE.filter(gate => modes.get(gate.key) === 'off').map(gate => gate.label), unchecked: [], softFailed: [],
    }
  }
  const unchecked = GATE_TABLE.filter(gate => !isOff(gate.key) && gates[gate.key] === undefined).map(gate => gate.label)
  // Only some gates were checked since the finish (single-gate checks after a kit retry): the
  // verdicts of the finish this process made stand while they are known (adv 4 r3 N12).
  if (unchecked.length > 0 && kept !== null && kept.checked) return { ...kept, tasksClosed: Math.max(kept.tasksClosed, closed.size) }
  const validation = modes.get('validation') === 'off' ? 'off' : gates.validation === 'SKIP' ? 'skipped' : 'on'
  const checked = validation === 'on'
  return {
    checked: true,
    allEight: states.every(state => state === 'PASS') && noResultTasks.length === 0,
    warned,
    staticOnly: checked ? requirements.filter(req => req.covered === 'static').map(req => req.id) : [],
    tasksClosed: closed.size,
    reqsCovered: checked ? requirements.filter(req => req.covered === 'passed').length : 0,
    reqsTotal: requirements.length,
    reqsUnknown: checked ? requirements.filter(req => req.covered === 'unknown').length : requirements.length,
    validation,
    noResultTasks,
    off: GATE_TABLE.filter(gate => isOff(gate.key)).map(gate => gate.label),
    unchecked,
    softFailed: GATE_TABLE.filter(gate => gates[gate.key] === 'FAIL' && modes.get(gate.key) !== 'hard' && !isOff(gate.key)).map(gate => gate.label),
  }
}
