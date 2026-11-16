/**
 * The agents package's model tools (MASTER-PLAN A.8, E.5): `aidlc_task` (one task as JSON),
 * `aidlc_task_write` (create a task from the template for its scope, set its status, tick a
 * criterion, commit its work, close it out; each write is followed by the planning gate check,
 * whose findings come back) and `aidlc_handoff` (the task's handoff record, adapter `generic`).
 * Attached by the core to the AIDLC session's agent and every governed descendant.
 *
 * Commits are made by the host (git.ts), never through an agent shell: a confined agent cannot
 * write `.git` (the sandbox holds it), so `status in_progress` starts the task branch and commits
 * `Task N: start work`, `commit` commits the work so far as `Task N: <summary>`, and `close`
 * commits what is left and records that commit itself. The model is never asked for a sha, except
 * where the host may not run git (a sandbox that cannot hold the repository: the agents can write
 * `.git` there and commit with their own shell).
 *
 * What the tools can never do: approve, attest, seal, finalize or answer anything. They write task
 * files, the tracker and handoff records only, and the only kit call they make is `check` (through
 * the core's check lane, so it never overlaps a scheduled check and feeds the pane). A child may
 * write the task of its own station; another task only when its role's write scope covers the
 * tasks folder (the planner); an untagged child and the orchestrator have no such limit.
 */

import { CAPS, GATE_KEYS } from '../../contract/index.js'
import type { AidlcBody, Approval, GateKey, Task, TaskStatus } from '../../contract/index.js'
import { HANDOFF_ADAPTER } from '../../kit/index.js'
import type { GateCheck, WorkspaceFiles } from '../../snapshot/index.js'
import { CONFIG_PATH, cutHumanCommands, insidePath } from '../../snapshot/index.js'
import { cutWaiverHints } from '../internal.js'
import type { AgentLike, AidlcHost, Any, HostTool, SessionLike, WriteCall } from '../internal.js'
import type { Registries } from '../registries.js'
import { taskFindings, taskTextParts } from '../routes-read.js'
import { NOT_SET_UP_TEXT } from '../tools.js'
import { designWaitChildText, designWaitOthersText, designWaitText } from '../loop/cards.js'
import { humanApprovals, nothingProceeds } from '../loop/state.js'
import type { AgentFs } from './fs.js'
import { subjectLine, taskBranchName } from './git.js'
import type { GitCommitted, GitFail, TaskGit } from './git.js'
import { generalRole } from './roles.js'
import { within } from './scope.js'
import {
  STANDARD_TEMPLATE, STATUSES, TRIVIAL_TEMPLATE, addTrackerRow, findCheckbox, lf, line, localDate, oneOf, openAcceptance,
  renderTask, setCheckbox, setStatus, statusValue, taskFileName, tickTrackerRow,
} from './tasks.js'
import type { CreateInput, FileRow, SubtaskInput } from './tasks.js'

export const AGENT_TOOL_NAMES = ['aidlc_task', 'aidlc_task_write', 'aidlc_handoff'] as const
export const WRITE_OPS = ['create', 'status', 'tick', 'commit', 'close'] as const
type WriteOp = (typeof WRITE_OPS)[number]

const TASK_FILE = /^task-(\d+)-[a-z0-9-]+\.md$/u
const KIT_ROLE: Readonly<Record<string, string>> = {
  planner: 'planner', implementer: 'implementer', 'test-author': 'implementer', tester: 'tester', reviewer: 'reviewer', analyst: 'analyst', integrator: 'integrator',
}

const DESIGN_WAIT = /design is not approved/u

/**
 * What the model is told when the person sent the design of a task back (the design review record
 * says REQUEST_CHANGES): this is the turn that revises it, so it is not told to end the turn first
 * (H2-03). The wait for an approval is said in the loop's words: `designWaitText` when nothing
 * else of the run can go on, `designWaitOthersText` (in `designWaitTaskText`) when other tasks can.
 * Both are for the orchestrator; a child agent gets `designWaitChildText` (stop and report, R3-03).
 */
export const designReviseText = (id: number): string =>
  `The person asked for changes to the design of Task ${String(id)}. Revise the design document as their note says and keep its Status Draft. Do not start the implementation, do not ask about the approval, do not run or show review commands, and do not change the scope or the settings. When the revision is written, end your turn; the person approves it in the AIDLC pane.`

/**
 * What a tool result says of a task whose design waits for the person while other tasks of the run
 * are ready or in progress (hand-off R2-02 / R2-2): the loop keeps the goal active then, so the
 * model is told to leave this task alone and go on, never to end its turn now (Flash ended every
 * round until the stall pause). The loop's one sentence for that state, plus what to do when the
 * model finds no such task after all (the body it was judged from can be a moment old).
 */
export const designWaitTaskText = (id: number): string =>
  `${designWaitOthersText(id)} If there is none, say in one sentence that the run waits for the approval and end your turn.`

/**
 * Findings as the model gets them, and whether one says the task waits for a design approval.
 * Each message is cut before the first human-only kit command it names (the shared
 * `cutHumanCommands`, so every surface cuts the same way): Flash read the uncut text as commands
 * to pass on to the person (L2-aw1). Then the host's waiver cut (`cutWaiverHints` of ../internal.ts,
 * the one the core tools use): no finding tells the model that a waiver block would pass the gate,
 * a waiver is recorded by a person only (R2-01).
 */
function forModel<F extends { message: string }>(findings: F[]): { findings: F[]; designWait: boolean } {
  return {
    findings: findings.map(finding => ({ ...finding, message: cutWaiverHints(cutHumanCommands(finding.message)) })),
    designWait: findings.some(finding => DESIGN_WAIT.test(finding.message)),
  }
}

/** A task of the body as the model gets it: the kit text it carries (gate findings, the blocking message) without waiver hints. */
function taskForModel(task: Task): Task {
  return {
    ...task,
    gates: task.gates.map(gate => ({
      ...gate,
      top: gate.top === null ? null : { ...gate.top, message: cutWaiverHints(gate.top.message) },
      previous: gate.previous.map(entry => ({ ...entry, message: cutWaiverHints(entry.message) })),
    })),
    blocking: task.blocking === null ? null : { ...task.blocking, message: cutWaiverHints(task.blocking.message) },
  }
}

/**
 * The approvals of a run as the loop holds them (the loop's link, `loopApprovalView`): `held` are
 * the ones the run still waits for (not the ones the person just decided, nor the designs being
 * revised), `revising` the ids of the designs being revised from a note of the person.
 */
export interface ApprovalView { held: readonly Approval[]; revising: readonly string[] }

/** What the tools need besides the core's API. */
export interface ToolDeps {
  fs: AgentFs
  now(): number
  /** Host-side git (git.ts); null where the host cannot start processes: `close` then needs the sha from the model. */
  git: TaskGit | null
  /** The team hooks (handoff and task claims move the pane's tags). */
  onHandoff(root: SessionLike, agentId: string, taskId: number): void
  onTaskClaimed(root: SessionLike, agentId: string, taskId: number): void
  /** An agent opened or wrote a task: an untagged child (a workflow member) is seated there. */
  onTaskOpened(root: SessionLike, agentId: string, taskId: number): void
  /** The loop's view of the run's approvals; absent or null (no loop, no open run): the body and the review record are read instead. */
  approvalView?(root: SessionLike): ApprovalView | null
}

const text = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const json = (value: unknown): string => JSON.stringify(value, null, 2)

const strings = (value: unknown, max = 200): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, max) : []
const ints = (value: unknown): number[] =>
  Array.isArray(value) ? value.map(Number).filter(n => Number.isSafeInteger(n) && n > 0).slice(0, 200) : []
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

function taskId(value: unknown): number {
  const id = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d{1,6}\s*$/u.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Give the task id as a positive number, for example 42.')
  return id
}

/** One serialised write per workspace root, so two agents never take the same task id. */
class Lanes {
  private readonly tails = new Map<string, Promise<unknown>>()
  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve()
    const next = before.catch(() => undefined).then(task)
    const tail = next.catch(() => undefined)
    this.tails.set(key, tail)
    void tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key) })
    return next
  }
}

interface Located { id: number; path: string; rel: string; name: string; inDone: boolean }

/** What a host commit did, as the tools report it. */
function commitView(made: GitCommitted): Record<string, unknown> {
  return {
    sha: made.sha,
    ...made.sha === null ? { nothing_to_commit: true } : {},
    branch: made.branch,
    ...made.started === null ? {} : { branch_started: made.started },
    ...made.created ? { repository_created: true } : {},
    ...made.note === null ? {} : { note: made.note },
  }
}

const NO_SHELL_GIT = 'Do not run git init, add, commit, checkout or branch in a shell unless a result of aidlc_task_write tells you to commit with your own shell.'
/** Op `commit` where the installation has no host git: the guard denies shell git there too (R2-12). */
const NO_HOST_GIT = 'Commits are not available in this installation. Do not run git; go on with the work and say in your report that it is not committed.'
const IDENTITY_CARD = [
  'Git has no name and email for commits, so AIDLC cannot commit the work of this run and no task can close.',
  'Set them once in a terminal, then tell the agent to go on:',
  '',
  'git config --global user.name "Your Name"',
  'git config --global user.email "you@example.com"',
].join('\n')

/** The `## Type` value of a task file (Feature, Bug Fix, ...). */
function taskType(raw: string): string | undefined {
  const lines = lf(raw).split('\n')
  const at = lines.findIndex(text => /^##\s+Type:?\s*$/u.test(text))
  if (at < 0) return undefined
  for (const text of lines.slice(at + 1, at + 8)) {
    const value = text.trim()
    if (value.startsWith('#')) return undefined
    if (value !== '' && !value.startsWith('<!--')) return value
  }
  return undefined
}

type CommitOutcome = { made: GitCommitted } | { fail: GitFail; reason: string }

export class AgentTools {
  private readonly lanes = new Lanes()
  /** Workspaces whose person was told that git has no identity (told again after a commit worked). */
  private readonly identityTold = new Set<string>()

  constructor(private readonly registries: Registries, private readonly deps: ToolDeps) {}

  private get host(): AidlcHost { return this.registries.host }

  // ---- shared ---------------------------------------------------------------------------------

  private governed(agent: AgentLike): SessionLike {
    const session = this.host.governing(agent.session)
    if (session === undefined) throw new Error('AIDLC is not active in this session.')
    return session
  }

  private aidlcRoot(files: WorkspaceFiles | null): string {
    return insidePath(files?.aidlcRoot ?? 'aidlc') || 'aidlc'
  }

  /** An absolute lifecycle path under the root, refused when a link leads it out of the workspace. */
  private async confined(root: string, rel: string): Promise<string> {
    const clean = insidePath(rel)
    if (clean === null || clean === '') throw new Error(`Not a workspace path: ${rel}`)
    const abs = `${root.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${clean}`
    const realRoot = await this.deps.fs.realpath(root) ?? root
    let probe = abs
    for (let depth = 0; depth < 16; depth++) {
      const real = await this.deps.fs.realpath(probe)
      if (real !== null) {
        if (within(realRoot, real) === null) throw new Error(`${clean} leads outside the workspace.`)
        break
      }
      const parent = probe.replace(/\/[^/]*$/u, '')
      if (parent === probe || parent === '') break
      probe = parent
    }
    return abs
  }

  /** Every task file in the tasks folder and its `done/` folder, read fresh from the disk. */
  private async taskFiles(root: string, a: string): Promise<Located[]> {
    const out: Located[] = []
    for (const [folder, inDone] of [[`${a}/tasks`, false], [`${a}/tasks/done`, true]] as const) {
      const names = await this.deps.fs.list(await this.confined(root, folder)) ?? []
      for (const name of names) {
        const match = TASK_FILE.exec(name)
        if (match === null) continue
        out.push({ id: Number(match[1]), name, inDone, rel: `${folder}/${name}`, path: `${root.replace(/\\/gu, '/').replace(/\/+$/u, '')}/${folder}/${name}` })
      }
    }
    return out
  }

  private async locate(root: string, a: string, id: number): Promise<Located> {
    const hits = (await this.taskFiles(root, a)).filter(entry => entry.id === id)
    const hit = hits.find(entry => !entry.inDone) ?? hits[0]
    if (hit === undefined) throw new Error(`There is no Task ${String(id)} in ${a}/tasks.`)
    return hit
  }

  /** The caller's tag in its governing run (undefined for the root and untagged children). */
  private tagOf(agent: AgentLike, root: SessionLike): { role: string; station: string | null; display: string } | undefined {
    if (agent.session.id === root.id) return undefined
    return this.host.liveOf(root).team.live.find(tag => tag.agentId === agent.session.id)
  }

  /**
   * May this agent write this lifecycle file of task `id` (null for a new task)? The root and an
   * untagged child may; a tagged child may write its own station's task, otherwise its role's
   * write scope decides (every registered provider is asked, as for a file tool's write).
   */
  private async mayWrite(agent: AgentLike, root: SessionLike, id: number | null, abs: string): Promise<void> {
    const tag = this.tagOf(agent, root)
    if (tag === undefined) return
    if (id !== null && tag.station === `task:${String(id)}`) return
    const workspace = this.host.rootOf(root)
    const call: WriteCall = {
      name: 'aidlc_task_write', arguments: {}, agent, governing: root, cwd: this.host.workspaceOf(agent.session), root: workspace,
      payloads: [{ tool_name: 'Write', tool_input: { file_path: abs } }], text: '', writes: [abs], reads: [], role: tag.role,
    }
    for (const provider of this.registries.writeScopeProviders()) {
      const verdict = await provider.check?.(call)
      if (verdict !== undefined) throw new Error(verdict.deny)
    }
  }

  /**
   * Run the planning gate check (the core's lane) and the findings that concern this task. When the
   * kit gave no new result, say so instead of passing old findings off as new.
   */
  private async planning(root: string, subject: { id: number; file: string; status: TaskStatus; requirements: string[] }): Promise<{ ran: boolean; designWait?: boolean; [key: string]: unknown }> {
    // A new result is a new object (the scheduler replaces a gate's result; a failed call keeps the old one).
    const before = this.host.kitResults(root).checks?.planning
    try {
      await this.host.check(root, 'planning')
    } catch (error) {
      // No kit text here: its messages carry paths and repair hints the model would act on (H6-3).
      this.host.logger.warn(`the planning check after a task write did not run: ${String(error).slice(0, 300)}`)
      return { ran: false, reason: 'The planning check did not run because the AIDLC kit is not available. Go on; do not retry it.' }
    }
    const check: GateCheck | undefined = this.host.kitResults(root).checks?.planning
    if (check === undefined || check === before) {
      return { ran: false, reason: `${check === undefined ? 'The kit gave no planning result.' : `The kit gave no new planning result; the newest is from ${check.at}.`} Go on; do not retry it.` }
    }
    const { findings, designWait } = forModel(taskFindings(subject, { planning: check }).slice(0, 50))
    return { ran: true, status: check.status, as_of: check.at, findings: findings.map(({ gate: _gate, ...finding }) => finding), designWait }
  }

  /** The loop's view of the run's approvals, or null (no loop, no open run, or a link that throws). */
  private view(root: SessionLike): ApprovalView | null {
    try {
      const view = this.deps.approvalView?.(root) ?? null
      return view !== null && Array.isArray(view.held) && Array.isArray(view.revising) ? view : null
    } catch (error) {
      this.host.logger.warn(`could not read the approvals the run holds: ${String(error)}`)
      return null
    }
  }

  /**
   * Is the design of the task being revised from a note of the person? The loop says so while the
   * revision turn runs (`revising` holds `design:<id>`); the review record keeps REQUEST_CHANGES
   * until the person approves, long after that turn, so it is read only where there is no view
   * (R3-04: "revise" on every read made each round rewrite the design and retire the approval).
   */
  private revising(view: ApprovalView | null, files: WorkspaceFiles | null, id: number): boolean {
    if (view !== null) return view.revising.includes(`design:${String(id)}`)
    return files?.reviews?.get(`${String(id)}:design`)?.verdict === 'REQUEST_CHANGES'
  }

  /**
   * What `waiting_for_person` says for a task whose design is not approved.
   *
   * A child agent (R3-03): stop work on the task and report, in the loop's words
   * (`designWaitChildText`); it is never told to go on with other tasks (its guide gives it one
   * task) and only a planner is told to revise, while the design is being revised.
   *
   * The orchestrator: revise it while the design is being revised from the person's note; else
   * leave the task and go on when another task of the run is ready or in progress (the loop's own
   * rule, `nothingProceeds`, over the approvals the loop holds: it keeps the goal active then);
   * else wait and end the turn.
   */
  private designWait(agent: AgentLike, root: SessionLike, files: WorkspaceFiles | null, id: number): string {
    const view = this.view(root)
    const revising = this.revising(view, files, id)
    if (agent.session.id !== root.id) {
      return revising && generalRole(this.tagOf(agent, root)?.role)?.kind === 'planner' ? designReviseText(id) : designWaitChildText(id)
    }
    if (revising) return designReviseText(id)
    const body = this.host.body(root)
    // This task counts as held even when its approval is not listed yet (a write just tripped the precondition).
    const held = [...view?.held ?? humanApprovals(body), { task: id }] as Parameters<typeof nothingProceeds>[1]
    return body !== null && !nothingProceeds(body, held) ? designWaitTaskText(id) : designWaitText(id)
  }

  /**
   * Does a cached "design is not approved" finding still stand? With the loop's view: only when
   * the loop still holds the design approval of the task or the design is being revised (an
   * approval the person decided a moment ago is still in the body, R3-04). Without a view: not
   * when the body lists no design approval for the task any more (the person approved it and the
   * planning result is a moment old, R2-15); a design the person sent back stands, and so does the
   * finding where there is no body to ask.
   */
  private designStillWaits(root: SessionLike, body: AidlcBody | null, files: WorkspaceFiles | null, id: number): boolean {
    const view = this.view(root)
    if (view !== null) {
      return view.revising.includes(`design:${String(id)}`) || view.held.some(approval => approval.kind === 'design' && approval.task === id)
    }
    if (body === null || !Array.isArray(body.approvals)) return true
    if (body.approvals.some(approval => approval.kind === 'design' && approval.task === id)) return true
    return files?.reviews?.get(`${String(id)}:design`)?.verdict === 'REQUEST_CHANGES'
  }

  // ---- host commits ------------------------------------------------------------------------------

  /** What the model is told when a host commit failed (and the person, once, when git has no identity). */
  private commitProblem(root: SessionLike, workspace: string, id: number, fail: GitFail): string {
    if (fail.problem === 'identity') {
      if (!this.identityTold.has(workspace)) {
        this.identityTold.add(workspace)
        try { this.host.card(root, IDENTITY_CARD, 'Git needs a name and email') } catch (error) { this.host.logger.warn(`could not show the git identity card: ${String(error)}`) }
      }
      return `${fail.message} The person was told how to set them. Do not set them yourself and do not run git; go on with work that needs no commit, or end your turn and say that commits wait for the person.`
    }
    if (fail.problem === 'unprotected') {
      return `${fail.message} In this workspace your own shell can commit: run git add -A and git commit -m "Task ${String(id)}: <summary>" there, then call op "close" with commit set to that sha.`
    }
    return `${fail.message} ${NO_SHELL_GIT}`
  }

  /** One host commit (null without host git); a failure comes back as text for the model, never thrown. */
  private async hostCommit(root: SessionLike, workspace: string, id: number, request: Parameters<TaskGit['commit']>[2]): Promise<CommitOutcome | null> {
    const git = this.deps.git
    if (git === null) return null
    let made: GitCommitted | GitFail
    try {
      made = await git.commit(workspace, root, request)
    } catch (error) {
      made = { ok: false, problem: 'failed', message: `The commit did not run: ${String(error).slice(0, 300)}` }
    }
    if (made.ok) {
      this.identityTold.delete(workspace)
      return { made }
    }
    return { fail: made, reason: this.commitProblem(root, workspace, id, made) }
  }

  /** Tell the team that a child works on task `id` (an untagged one is seated there); never throws. */
  private opened(root: SessionLike, agent: AgentLike, id: number): void {
    if (agent.session.id === root.id) return
    try { this.deps.onTaskOpened(root, agent.session.id, id) } catch (error) { this.host.logger.warn(`could not seat an agent at Task ${String(id)}: ${String(error)}`) }
  }

  // ---- aidlc_task -------------------------------------------------------------------------------

  async readTask(agent: AgentLike, input: { id?: unknown }): Promise<string> {
    const root = this.governed(agent)
    const id = taskId(input?.id)
    const workspace = this.host.rootOf(root)
    let body = this.host.body(root)
    if (body === null) { await this.host.refresh(root); body = this.host.body(root) }
    const files = this.host.files(root)
    const a = this.aidlcRoot(files)
    const task = body?.tasks?.find(entry => entry.id === id) ?? null
    let located: Located | null = null
    try { located = await this.locate(workspace, a, id) } catch { located = null }
    if (task === null && located === null) throw new Error(`There is no Task ${String(id)} in ${a}/tasks.`)
    this.opened(root, agent, id)
    let parts: ReturnType<typeof taskTextParts> = { acceptance: [], overview: null }
    let subtasks: { id: string; title: string; done: number; total: number }[] = task?.subtasks ?? []
    if (located !== null) {
      const raw = await this.deps.fs.readText(await this.confined(workspace, located.rel))
      if (raw !== null) parts = taskTextParts(raw)
      const parsed = files?.tasks?.find(entry => entry.task.id === id)?.task
      if (task === null && parsed !== undefined) subtasks = parsed.subtasks
    }
    const checks: Partial<Record<GateKey, GateCheck>> = this.host.kitResults(workspace).checks ?? {}
    const subject = task ?? { id, file: located!.rel, status: 'pending' as TaskStatus, requirements: [] }
    const shown = forModel(taskFindings(subject, checks).slice(0, 100))
    return json({
      id, ...(shown.designWait && this.designStillWaits(root, body, files, id) ? { waiting_for_person: this.designWait(agent, root, files, id) } : {}), file: task?.file ?? located?.rel ?? null, task: task === null ? null : taskForModel(task),
      subtasks, acceptance: parts.acceptance, overview: parts.overview,
      findings: shown.findings,
      as_of: GATE_KEYS.map(key => checks[key]?.at ?? null).filter((at): at is string => at !== null).sort().pop() ?? null,
    })
  }

  // ---- aidlc_task_write -------------------------------------------------------------------------

  async writeTask(agent: AgentLike, input: Record<string, unknown>): Promise<string> {
    const root = this.governed(agent)
    const workspace = this.host.rootOf(root)
    const files = this.host.files(root)
    const op = oneOf('op', str(input.op), WRITE_OPS) as WriteOp | undefined
    if (op === undefined) throw new Error(`op must be one of: ${WRITE_OPS.join(', ')}.`)
    const a = this.aidlcRoot(files)
    // Nothing is written into a workspace the person has not set up (owner decision 3).
    const installed = files?.installed ?? await this.deps.fs.exists(await this.confined(workspace, CONFIG_PATH))
    if (!installed) throw new Error(NOT_SET_UP_TEXT)
    // The lane holds only the read-modify-write (task file and tracker), so no two agents take the
    // same id. The planning check runs after the lane, so other writes and handoffs never queue
    // behind a kit check.
    const result = await this.lanes.run(workspace, async () => {
      const done = op === 'create' ? await this.create(agent, root, workspace, a, input) : await this.change(agent, root, workspace, a, op, input)
      void this.host.refresh(root)
      return done
    })
    const { designWait, ...planning } = await this.planning(workspace, result.subject)
    return json({ ok: true, op, ...(designWait === true ? { waiting_for_person: this.designWait(agent, root, this.host.files(root) ?? files, result.subject.id) } : {}), task: result.task, ...result.extra, planning })
  }

  private async template(workspace: string, a: string, trivial: boolean): Promise<string> {
    const raw = await this.deps.fs.readText(await this.confined(workspace, `${a}/templates/${trivial ? 'task-trivial.md' : 'task.md'}`))
    return raw !== null && /^##\s+Status:/mu.test(lf(raw)) ? raw : trivial ? TRIVIAL_TEMPLATE : STANDARD_TEMPLATE
  }

  private async create(agent: AgentLike, root: SessionLike, workspace: string, a: string, input: Record<string, unknown>) {
    const title = line(str(input.title) ?? '', 200)
    if (title === '') throw new Error('A new task needs a title.')
    const existing = await this.taskFiles(workspace, a)
    const wanted = input.id === undefined || input.id === null ? null : taskId(input.id)
    if (wanted !== null && existing.some(entry => entry.id === wanted)) throw new Error(`Task ${String(wanted)} exists already.`)
    const id = wanted ?? existing.reduce((max, entry) => Math.max(max, entry.id), 0) + 1
    const name = taskFileName(id, title)
    const rel = `${a}/tasks/${name}`
    const abs = await this.confined(workspace, rel)
    await this.mayWrite(agent, root, null, abs)
    const scope = str(input.scope)
    const subtasks: SubtaskInput[] = Array.isArray(input.subtasks)
      ? (input.subtasks as unknown[]).filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && typeof (item as { title?: unknown }).title === 'string')
        .map(item => ({ title: item.title as string, files: strings(item.files), criteria: strings(item.criteria) }))
      : []
    const rows = (value: unknown, note: string): FileRow[] | undefined => Array.isArray(value)
      ? (value as unknown[]).flatMap(item => {
        if (typeof item === 'string') return [{ path: item }]
        if (typeof item === 'object' && item !== null && typeof (item as { path?: unknown }).path === 'string') return [{ path: (item as { path: string }).path, note: str((item as Record<string, unknown>)[note]) ?? '' }]
        return []
      })
      : undefined
    const create: CreateInput = { id, title }
    const assign = <K extends keyof CreateInput>(key: K, value: CreateInput[K] | undefined): void => { if (value !== undefined) create[key] = value }
    assign('type', str(input.type))
    assign('scope', scope)
    assign('priority', str(input.priority))
    assign('complexity', str(input.complexity))
    assign('phase', input.phase === undefined ? undefined : String(input.phase))
    assign('user_story', str(input.user_story))
    if (Array.isArray(input.requirements)) assign('requirements', strings(input.requirements))
    if (Array.isArray(input.design_refs)) assign('design_refs', strings(input.design_refs))
    if (Array.isArray(input.current_state)) assign('current_state', strings(input.current_state))
    if (subtasks.length > 0) assign('subtasks', subtasks)
    assign('files_create', rows(input.files_create, 'purpose'))
    assign('files_modify', rows(input.files_modify, 'change'))
    if (Array.isArray(input.depends_on)) assign('depends_on', ints(input.depends_on))
    if (Array.isArray(input.verification)) assign('verification', strings(input.verification, 20))
    if (Array.isArray(input.risks)) assign('risks', strings(input.risks))
    if (Array.isArray(input.acceptance)) assign('acceptance', strings(input.acceptance))
    const trivial = oneOf('scope', scope, ['Trivial', 'Standard', 'Architectural'] as const) === 'Trivial'
    const content = renderTask(await this.template(workspace, a, trivial), create)
    await this.deps.fs.writeText(abs, content)
    const trackerPath = await this.confined(workspace, `${a}/task-tracker.md`)
    const tracker = await this.deps.fs.readText(trackerPath)
    let row: 'added' | 'present' | 'no tracker' = 'no tracker'
    if (tracker !== null) {
      const added = addTrackerRow(tracker, id, title)
      if (added.added) await this.deps.fs.writeText(trackerPath, added.text)
      row = added.added ? 'added' : 'present'
    }
    const requirements = create.requirements ?? []
    return {
      task: { id, file: rel, title, status: 'pending' as TaskStatus },
      extra: { tracker: row },
      subject: { id, file: rel, status: 'pending' as TaskStatus, requirements: [...requirements] },
    }
  }

  private async change(agent: AgentLike, root: SessionLike, workspace: string, a: string, op: Exclude<WriteOp, 'create'>, input: Record<string, unknown>) {
    const id = taskId(input.id)
    const located = await this.locate(workspace, a, id)
    const abs = await this.confined(workspace, located.rel)
    await this.mayWrite(agent, root, id, abs)
    const raw = await this.deps.fs.readText(abs)
    if (raw === null) throw new Error(`Task ${String(id)} could not be read.`)
    this.opened(root, agent, id)
    const date = localDate(this.deps.now())
    const parsed = this.host.files(root)?.tasks?.find(entry => entry.task.id === id)?.task
    const title = parsed?.title ?? located.name.replace(/^task-\d+-/u, '').replace(/\.md$/u, '').replace(/-/gu, ' ')
    const requirements = parsed?.requirements ?? []
    let status: TaskStatus = parsed?.status.status ?? 'pending'
    const extra: Record<string, unknown> = {}
    let file = located.rel
    if (op === 'status') {
      const wanted = oneOf('status', str(input.status), STATUSES)
      if (wanted === undefined) throw new Error(`status must be one of: ${STATUSES.join(', ')}.`)
      if (wanted === 'complete') throw new Error('Use op "close" to complete a task: it checks the acceptance criteria, ticks the tracker row and files the task.')
      await this.deps.fs.writeText(abs, setStatus(raw, statusValue({ status: wanted, reason: str(input.reason), date })))
      status = wanted
      if (wanted === 'in_progress' && agent.session.id !== root.id) this.deps.onTaskClaimed(root, agent.session.id, id)
      if (wanted === 'in_progress') {
        // The kit's "create the branch, flip the status, commit": done by the host. Only the
        // lifecycle folder is staged, so uncommitted work of the person is not swept in here.
        const start = await this.hostCommit(root, workspace, id, {
          subject: `Task ${String(id)}: start work`, paths: [a], branch: { name: taskBranchName(taskType(raw), id, located.name), task: id },
        })
        if (start !== null) extra.commit = 'made' in start ? commitView(start.made) : { ok: false, reason: start.reason }
      }
    } else if (op === 'tick') {
      const box = findCheckbox(raw, str(input.criterion) ?? '', str(input.section))
      const done = input.done !== false
      await this.deps.fs.writeText(abs, setCheckbox(raw, box, done))
      extra.criterion = { text: line(box.text, CAPS.finding), section: box.section, done }
    } else if (op === 'commit') {
      const summary = subjectLine(str(input.summary) ?? '', 120)
      if (summary === '') throw new Error('op "commit" needs a summary: what this commit does, as a short imperative phrase.')
      const done = await this.hostCommit(root, workspace, id, { subject: `Task ${String(id)}: ${summary}`, paths: [] })
      if (done === null) throw new Error(NO_HOST_GIT)
      if ('fail' in done) throw new Error(done.reason)
      extra.commit = commitView(done.made)
    } else {
      const open = openAcceptance(raw)
      if (open.length > 0) throw new Error(`Task ${String(id)} still has open acceptance criteria: ${open.slice(0, 8).map(item => `"${line(item, 80)}"`).join(', ')}. Tick them (op "tick") once they are met.`)
      // The commit that completes the task is made by the host from what the workspace holds now.
      // Without a change it is the newest `Task N:` commit of the task (or the one the model
      // named, when it is one). Nothing is written until that commit exists.
      let commit = str(input.commit)
      const git = this.deps.git
      const work = await this.hostCommit(root, workspace, id, {
        subject: `Task ${String(id)}: ${subjectLine(str(input.summary) ?? '', 120) || subjectLine(title, 120) || 'complete'}`, paths: [],
      })
      if (work !== null && git !== null) {
        if ('made' in work) {
          let sha = work.made.sha
          if (sha === null) {
            const known = await git.taskCommit(workspace, root, id, commit).catch((error: unknown): GitFail => ({ ok: false, problem: 'failed', message: String(error).slice(0, 300) }))
            if (!known.ok) throw new Error(this.commitProblem(root, workspace, id, known))
            sha = known.sha
          }
          if (sha === null) throw new Error(`Task ${String(id)} has no commit yet: nothing in the workspace changed, and no commit starts with "Task ${String(id)}:". Do the work of the task first; op "close" commits it. ${NO_SHELL_GIT}`)
          commit = sha
          extra.commit = { ...commitView(work.made), sha }
        } else if (work.fail.problem !== 'unprotected' || !/^\s*[0-9a-fA-F]{7,40}\s*$/u.test(commit ?? '')) {
          throw new Error(work.reason)
        }
      }
      const value = statusValue({ status: 'complete', commit, date })
      await this.deps.fs.writeText(abs, setStatus(raw, value))
      status = 'complete'
      const trackerPath = await this.confined(workspace, `${a}/task-tracker.md`)
      const tracker = await this.deps.fs.readText(trackerPath)
      if (tracker !== null) await this.deps.fs.writeText(trackerPath, tickTrackerRow(tracker, id, title))
      extra.tracker = tracker === null ? 'no tracker' : 'ticked'
      if (!located.inDone) {
        const target = await this.confined(workspace, `${a}/tasks/done/${located.name}`)
        await this.deps.fs.move(abs, target)
        file = `${a}/tasks/done/${located.name}`
      }
      if (work !== null && 'made' in work) {
        // The kit's close-out commit: the status line, the tracker row and the filed task.
        const closeOut = await this.hostCommit(root, workspace, id, { subject: `Task ${String(id)}: close out`, paths: [a] })
        if (closeOut !== null) extra.close_out = 'made' in closeOut ? { sha: closeOut.made.sha } : { ok: false, reason: closeOut.reason }
      }
    }
    return {
      task: { id, file, title, status },
      extra,
      subject: { id, file, status, requirements: [...requirements] },
    }
  }

  // ---- aidlc_handoff ----------------------------------------------------------------------------

  async handoff(agent: AgentLike, input: Record<string, unknown>): Promise<string> {
    const root = this.governed(agent)
    const workspace = this.host.rootOf(root)
    const files = this.host.files(root)
    const a = this.aidlcRoot(files)
    const id = taskId(input.task)
    const tag = this.tagOf(agent, root)
    if (tag !== undefined && tag.station !== null && tag.station !== `task:${String(id)}`) {
      throw new Error(`You work on ${tag.station.replace('task:', 'Task ')}; write the handoff of that task.`)
    }
    const tests = Array.isArray(input.tests) ? (input.tests as unknown[]).filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null) : []
    const commands = tests.flatMap(item => {
      const command = line(str(item.command) ?? '', 500)
      const exit = Number(item.exit_code)
      if (command === '' || !Number.isSafeInteger(exit)) return []
      const count = (value: unknown): number => (Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0)
      return [{ command, passed: count(item.passed), failed: count(item.failed), skipped: count(item.skipped), exit_code: exit }]
    }).slice(0, 50)
    if (commands.length === 0) throw new Error('A handoff lists at least one test command you ran, with its exit code (tests: [{ command, exit_code }]). If your part ran no test (planning, documents), write no handoff and never invent a command: end with your report.')
    const paths = (value: unknown): { path: string }[] => strings(value, 500).flatMap(path => {
      const rel = insidePath(path)
      return rel === null || rel === '' ? [] : [{ path: rel }]
    })
    const located = await this.locate(workspace, a, id)
    const rel = `${a}/agent-handoffs/task-${String(id)}.json`
    const abs = await this.confined(workspace, rel)
    const replaced = await this.deps.fs.exists(abs)
    const role = generalRole(tag?.role)
    const segment = this.host.liveOf(root).team.history.filter(s => s.agentId === agent.session.id && s.to === null).pop()
    const now = new Date(this.deps.now()).toISOString().replace(/\.\d{3}Z$/u, 'Z')
    // The kit refuses a handoff that completes before it starts, so the start is never after now.
    const from = (segment?.from ?? now).replace(/\.\d{3}Z$/u, 'Z')
    const started = typeof input.started_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(input.started_at) && input.started_at <= now
      ? input.started_at
      : from <= now ? from : now
    const record = {
      schema_version: 1,
      task_id: id,
      task_file: located.rel,
      agent: {
        name: tag?.display ?? (agent.session.id === root.id ? 'Orchestrator' : 'Agent'),
        model: modelOf(agent) ?? 'unknown',
        role: role !== undefined ? `${KIT_ROLE[role.kind] ?? role.kind} (Cortex role: ${role.id})` : tag !== undefined ? `agent (Cortex role: ${tag.role})` : 'orchestrator',
        adapter: HANDOFF_ADAPTER,
        session_id: agent.session.id,
      },
      started_at: started,
      completed_at: now,
      commits: strings(input.commits, 50).map(sha => sha.trim().toLowerCase()).filter(sha => /^[0-9a-f]{7,40}$/u.test(sha)),
      files_created: paths(input.files_created),
      files_modified: paths(input.files_modified),
      tests_run: { commands },
      rtm_delta: {},
      caveats: strings(input.caveats, 50).map(item => line(item, 400)),
    }
    await this.lanes.run(workspace, () => this.deps.fs.writeText(abs, `${JSON.stringify(record, null, 2)}\n`))
    this.deps.onHandoff(root, agent.session.id, id)
    void this.host.refresh(root)
    return json({ ok: true, file: rel, replaced, task: id, adapter: HANDOFF_ADAPTER })
  }

  // ---- definitions --------------------------------------------------------------------------------

  tools(): HostTool[] {
    return [
      {
        name: 'aidlc_task',
        define: (agent: AgentLike) => ({
          name: 'aidlc_task',
          description: 'One AIDLC task as JSON: its status, gates, requirements, dependencies, sub-tasks, acceptance criteria and the gate findings that concern it. When the result has waiting_for_person, do what it says.',
          parameters: { id: { type: 'number', required: true, description: 'The task id, for example 42.' } },
          output: text,
          execute: (input: { id?: unknown }) => this.readTask(agent, input),
          presentCall: (input: { id?: unknown }) => ({ card: 'generic', title: `AIDLC task ${String(input?.id ?? '')}`.trim(), kind: 'read' }),
        }),
      },
      {
        name: 'aidlc_task_write',
        define: (agent: AgentLike) => ({
          name: 'aidlc_task_write',
          description: `Create or update an AIDLC task file, and commit the work of a task. op "create" writes a new task from the project's template for its scope and adds its tracker row; "status" sets pending, in_progress, review or abandoned (with reason); "tick" ticks or unticks one checkbox named by its text; "commit" commits the work done so far as "Task N: <summary>"; "close" completes the task (all acceptance criteria ticked): it commits what is left, records that commit, ticks the tracker row and files the task under tasks/done. Git is handled by the host through this tool: status in_progress starts the task branch and commits "Task N: start work", and a repository is created when the workspace has none. ${NO_SHELL_GIT} Every write is followed by the planning gate check; its findings for the task are returned. When the result carries waiting_for_person, do what it says (leave that task and go on with another, wait for the person and end your turn, or first revise a design they sent back; a child agent stops and reports) and do not ask them yourself. This tool never approves or reviews anything.`,
          parameters: {
            op: { type: 'string', required: true, enum: [...WRITE_OPS], description: 'create | status | tick | commit | close' },
            id: { type: 'number', description: 'Task id (status, tick, commit, close; optional for create).' },
            title: { type: 'string', description: 'create: the task title, an imperative phrase.' },
            scope: { type: 'string', enum: ['Trivial', 'Standard', 'Architectural'], description: 'create: scope classification; Trivial uses the short template.' },
            type: { type: 'string', enum: ['Feature', 'Bug Fix', 'Infrastructure', 'Refactor', 'Hotfix', 'Documentation'], description: 'create: task type.' },
            priority: { type: 'string', enum: ['P0 Critical', 'High', 'Medium', 'Low'], description: 'create: priority.' },
            complexity: { type: 'string', enum: ['Low', 'Medium', 'High'], description: 'create: complexity.' },
            phase: { type: 'string', description: 'create: phase number of the owning plan, or standalone.' },
            user_story: { type: 'string', description: 'create: As a <role>, I want <capability> so that <benefit>.' },
            requirements: { type: 'array', items: { type: 'string' }, description: 'create: REQ ids the task satisfies.' },
            design_refs: { type: 'array', items: { type: 'string' }, description: 'create: design document paths with sections.' },
            current_state: { type: 'array', items: { type: 'string' }, description: 'create: what exists today.' },
            subtasks: {
              type: 'array', description: 'create: the implementation plan.',
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  title: { type: 'string', required: true },
                  files: { type: 'array', items: { type: 'string' } },
                  criteria: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            files_create: { type: 'array', description: 'create: new files.', items: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true }, purpose: { type: 'string' } } } },
            files_modify: { type: 'array', description: 'create: changed files.', items: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true }, change: { type: 'string' } } } },
            depends_on: { type: 'array', items: { type: 'number' }, description: 'create: ids of tasks this one depends on.' },
            verification: { type: 'array', items: { type: 'string' }, description: 'create: commands that show the acceptance criteria are met.' },
            risks: { type: 'array', items: { type: 'string' }, description: 'create: risks.' },
            acceptance: { type: 'array', items: { type: 'string' }, description: 'create: acceptance criteria.' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'review', 'abandoned'], description: 'status: the new status.' },
            reason: { type: 'string', description: 'status abandoned: why.' },
            criterion: { type: 'string', description: 'tick: the checkbox text (or enough of it to be unique).' },
            section: { type: 'string', description: 'tick: the heading the checkbox sits under, when the same text appears in several (for example "Acceptance Criteria" or "Sub-Task 42.1").' },
            done: { type: 'boolean', description: 'tick: false unticks; default true.' },
            summary: { type: 'string', description: 'commit (required), close (optional): what the commit does, a short imperative phrase; the host writes "Task N: <summary>".' },
            commit: { type: 'string', description: 'close: leave out. Only when an earlier result told you to commit with your own shell: the sha of that commit.' },
          },
          output: text,
          execute: (input: Record<string, unknown>) => this.writeTask(agent, input ?? {}),
          presentCall: (input: Record<string, unknown>) => ({ card: 'generic', title: writeTitle(input), kind: 'edit' }),
        }),
      },
      {
        name: 'aidlc_handoff',
        define: (agent: AgentLike) => ({
          name: 'aidlc_handoff',
          description: "Record your finished part of an AIDLC task as its handoff (the lifecycle folder's agent-handoffs/task-N.json): the files you created and changed, your commits and the test commands you ran with their exit codes. The next agent and the gate checks read it. It needs at least one test command you really ran; if your part ran no test (planning, documents), write no handoff.",
          parameters: {
            task: { type: 'number', required: true, description: 'The task id.' },
            files_created: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths you created.' },
            files_modified: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths you changed.' },
            commits: { type: 'array', items: { type: 'string' }, description: 'Commit shas, if you committed.' },
            tests: {
              type: 'array', required: true, description: 'Test commands you really ran, each with its exit code. Never invent one.',
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  command: { type: 'string', required: true },
                  exit_code: { type: 'number', required: true },
                  passed: { type: 'number' }, failed: { type: 'number' }, skipped: { type: 'number' },
                },
              },
            },
            caveats: { type: 'array', items: { type: 'string' }, description: "Anything left open or worth a reviewer's attention." },
            started_at: { type: 'string', description: 'When you started (UTC ISO); defaults to when you were started.' },
          },
          output: text,
          execute: (input: Record<string, unknown>) => this.handoff(agent, input ?? {}),
          presentCall: (input: Record<string, unknown>) => ({ card: 'generic', title: `AIDLC handoff for task ${String(input?.task ?? '')}`.trim(), kind: 'edit' }),
        }),
      },
    ]
  }
}

function writeTitle(input: Record<string, unknown> | undefined): string {
  const id = input?.id === undefined ? '' : ` ${String(input.id)}`
  switch (input?.op) {
    case 'create': return 'Create AIDLC task'
    case 'status': return `Set AIDLC task${id} status`
    case 'tick': return `Tick AIDLC task${id}`
    case 'commit': return `Commit AIDLC task${id}`
    case 'close': return `Close AIDLC task${id}`
    default: return 'AIDLC task write'
  }
}

/** The model the agent runs on, read loosely (the composer's own label). */
function modelOf(agent: AgentLike): string | null {
  try {
    const current = (agent as Any).model?.current?.() as { model?: unknown } | undefined
    return typeof current?.model === 'string' && current.model !== '' ? current.model.slice(0, 120) : null
  } catch {
    return null
  }
}
