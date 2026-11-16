/**
 * The long-running loop (MASTER-PLAN A.3 "Long-running loop" steps 1 to 11; package A11). One
 * `LoopHost` serves every AIDLC root session of the host; it adds behaviour only through the
 * registries (E.5) and six plain listeners its entry wires (`session/event`,
 * `goal/activation-changed`, `agent/error`, `agent/turn-stopping`, `agent/status`, `agent/disposed`).
 *
 *   start         activation (manual or auto) + an installed workspace: one `run` record and the
 *                 run's goal (created, or adopted when it is the run's own); a workspace without
 *                 lifecycle files shows the setup card first and nothing is written (decision 3).
 *                 A person's request in an AIDLC session whose run is missing or ended starts a
 *                 new run when the general start decision says it needs a plan (S2-5)
 *   drive         the goal round driver queues rounds; the loop never edits the objective; the
 *                 cap follows the plan's size (tasks x 12, at least 64, within `maxRounds`)
 *   state         the `aidlc:resume` reminder (<= 200 tokens) is injected only when (phase, next
 *                 task, failing gate and finding) changed, after compaction, and on resume or fork,
 *                 at a turn boundary so changes inside one turn give one row
 *   gates         the core's scheduler runs the checks; the loop counts failed attempts per task and
 *                 gate, an attempt being a failure after work on that task (its own inputs changed,
 *                 or an agent at its station finished): 3 pause the run. A full check runs when a
 *                 task closes and at the finish; a finish that keeps failing is bounded the same way
 *   human gates   open approvals and the orchestrator's questions: `waiting_human`, the goal is
 *                 blocked with `aidlc-gate` when no other task can proceed, resumed when they close.
 *                 An approval no pane click or chat answer recorded, and a settings change no pane
 *                 save recorded, leave a transcript card, a run record and a Now card (P1-2).
 *                 After "Request changes" the approval is not on offer while the note is applied
 *                 (the working card "Revising the design from your note"); a root that works on
 *                 after it was told to wait is stopped by the host after 20 more steps
 *   heal          a disarm after a model error, max-tokens or a stop of the goal driver is re-armed
 *                 after 30 s, 2 min, 10 min (at most 3 per hour); after that the run pauses with the
 *                 error, Resume and, when the conversation is continuable, Continue. A person's
 *                 abort pauses the run (never overridden)
 *   stop guard    the kit's stop guard (only when it can block, and never while the run waits for a
 *                 person) steers a turn back open at most once per task per 10 min, in the host's
 *                 own words (never the kit's instructions); within the backoff the run shows `held`
 *                 until the guard stops blocking
 *   restart       `agent/created` for a root whose run is running or waiting: body rebuilt, then
 *                 `autoResume` on resumes the goal (cap raised within the limit), off pauses with Resume;
 *                 a run paused before the restart gets its card back from its run record. A fork,
 *                 or a second live session on the same run, pauses: never a second driver (S2-2)
 *   limit         at `maxRounds` (plus what a person added) the run pauses with "Round limit
 *                 reached"; only "Raise the limit and resume" (a click) adds 256
 *   kit wait      any kit that is not ok (not found, Python missing or too old, stopped
 *                 responding): the run goal is blocked with `aidlc-kit` and the reminder tells the
 *                 orchestrator to stop and end its turn (at once, also inside a running turn); no
 *                 goal the loop creates, adopts or resumes runs a round until the kit is back (the
 *                 turn-end status read, the loop's own re-read while a kit that stopped answering
 *                 is waited for (65 s, 2 min, then every 10 min), or the person's Retry), then the
 *                 goal is resumed. The person's own messages are answered as usual (L4-av1, mockup 9.3)
 *   finish        every task closed: a fresh full check, then `complete` and `run {state:'finished'}`;
 *                 a campaign run only when its engine has nothing left (done, or integrating with
 *                 every unit verified, integrated or parked)
 *   no progress   a general run with no task yet whose root takes 40 steps (or 15 minutes with at
 *                 least 10 steps) while nothing appears (no requirement, plan, task, approval or
 *                 agent) gets one notice; the same again after it pauses the run with a card. A
 *                 run with tasks has a wider window: 80 steps with no task status, ticked item,
 *                 approval or gate verdict moving give one notice, 120 pause it with the task named.
 *                 A pause stops the live turn (the pause port runs as the host, wire.ts)
 *   questions     an `ask_user_question` call of the root is an open question from the call itself
 *                 until its result arrives, whether or not the `userQuestions` projection lists it
 *
 * `resume` is called only from the action routes, the `/aidlc resume` verb, the restart path, the
 * self-healing re-arm, the loop's own gate release and the start of a run that adopts the session's
 * run goal (a new run after `/aidlc off` and on, the ordinary run after "stop campaign"), never from
 * a model tool (the loop registers no tool). A resume a person makes in the main chat (the goal bar, `/goal resume`) is adopted as
 * a person's resume of the run.
 */

import { createHash, randomBytes } from 'node:crypto'
import { GATE_TABLE, gateLabel, isCampaignRunId } from '../../contract/index.js'
import type { AidlcBody, AidlcLive, AidlcRecords, Approval, GateKey, Iso, NowCard, RunInfo, RunState } from '../../contract/index.js'
import type { KitResume } from '../../snapshot/index.js'
import { CAMPAIGN_APPROVAL_PREFIX, isCampaignView } from '../campaign/approval.js'
import { DESIGN_GATE_MESSAGE, ENGINE_BLOCK, ENGINE_MESSAGES, ENGINE_OWNED_BLOCKS, engineOwned } from '../campaign/goal.js'
import { workspaceKey } from '../hub.js'
import type { AgentLike, AidlcHost, Any, BodyContribution, EventLike, GuardCall, GuardVerdict, NowProviderInput, SessionLike } from '../internal.js'
import { NOW_PRIORITY } from '../internal.js'
import type { Registries } from '../registries.js'
import {
  ALSO_ASKED, ALSO_PERMISSION, designWaitText, blockedCard, campaignHeldLine, campaignStallNote, campaignStallNotice, campaignStalledCard, CAMPAIGN_NOT_DONE_NOTE, CAMPAIGN_NOT_DONE_NOTICE, CAMPAIGN_STALL_NOTE,
  CAMPAIGN_STALL_PAUSED_NOTICE, checkpointCard, CLEARED_NOTE, clearedPauseCard, configOutsideCard, designCard, doneCard, errorCard,
  finishLoopCard, finishLoopNote, FORK_NOTE, forkPauseCard, foreignGoalCard, gateLoopCard, stopGuardReasons, heldCard, HELD_NO_REASON, limitCard, OTHER_DRIVER_NOTE, otherDriverPauseCard, OUTSIDE_PRIORITY,
  outsideCard, PAUSED_BEFORE_NOTE, permissionApproval, permissionCard, personPauseCard, questionApproval, questionCard, REFUSED_OVER_CAMPAIGN, RESTART_NOTE, restartPauseCard, revisingCard, setupCard, STALL_NOTE,
  STALL_PAUSED_NOTICE, stalledCard, stallNote, stallNotice, stopGuardSteer, TASK_STALL_NOTE, TASK_STALL_PAUSED_NOTICE, taskStalledCard, taskStallNote, taskStallNotice, TRANSCRIPT, UNKNOWN_ERROR, waiverCard,
} from './cards.js'
import type { OutsideApproval } from './cards.js'
import { campaignDoneCheck, campaignTerms, isWaiverApproval, registerLoopLink, WAIVER_NOTE, waiverApprovalId } from './campaign-link.js'
import type { CampaignDoneVerdict } from './campaign-link.js'
import { AutoStart, personText, SWITCH_EVENTS } from './detect.js'
import { DRIVER_LIMIT_BLOCK, GATE_BLOCK, isRunGoal, KIT_BLOCK, LoopGoal, resumable, roundCap } from './goal.js'
import type { GoalOutcome } from './goal.js'
import type { GoalBlock, GoalViewLike, LoopPorts, OpenQuestion, PermissionAsk } from './ports.js'
import { approvalTraceNote, clip, commandSummary, CONFIG_OUTSIDE_NOTE, errorText, GATE_ATTEMPTS, questionOfCall, readSourcedNote, RUN_CODE, SHELL_TOOLS, sourcedNote } from './ports.js'
import { inPlacePair } from '../../pane/model/campaign.js'
import {
  approvalFingerprint, campaignProgressKeyOf, campaignSettled, campaignTermsOf, capReminder, closedTasks, currentPhase, doneAgents, doneNumbers, failingGate, finishedAgents, finishFailure, finishGate,
  gateObservation, humanApprovals, isOpenTask, kitReminderText, kitWaitOf, noNextReason, noteSettled, nothingProceeds, openInKit, planClosed, planFinished, plansDoneOf, planToClose, progressKeyOf, REVIEWABLE_GATES,
  reminderState, reminderText, stopGuardCanBlock, taskInputsKey, taskProgressKeyOf, workingTask, workKeyOf, workOpen,
} from './state.js'
import type { DoneNumbers, KitWait, PhaseMemory, SettledGates } from './state.js'

/** Run states in which the loop drives. */
export const OPEN_RUN: ReadonlySet<RunState> = new Set(['running', 'waiting_human', 'held', 'paused'])
/** Run states in which a session drives its run (one driver per run id, S2-2). */
export const DRIVING_RUN: ReadonlySet<RunState> = new Set(['running', 'waiting_human', 'held'])
/**
 * Run states in which a disarmed goal is healed: the goal may still be active while a human gate on
 * another task is open (`waiting_human`) or the stop guard holds a turn (`held`); a paused run never.
 */
export const HEALABLE_RUN: ReadonlySet<RunState> = DRIVING_RUN
/** The run record note of a person's pause. Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const PERSON_NOTE = 'Paused by the person'
/** The run record note when this session's work after the finish reopens the run (L1-av1). */
export const REOPEN_NOTE = 'Work continued after the finish'
/** The run record note when the run starts waiting for the kit (not found, Python missing or too old; L4-av1, mockup 9.3). */
export const KIT_WAIT_NOTE = 'Waiting for the AIDLC kit'
/** The run record note when the kit is back after a wait and the run goes on. */
export const KIT_BACK_NOTE = 'The AIDLC kit is back'
/** The run record note of the one extra round given to close a plan file the model left active. */
export const PLAN_OPEN_NOTE = 'The goal was completed with the plan file still active: one more round to close it'
/** Run record note: the kit tasks and the full check passed, the campaign host said its campaign is not done (P3R4-2). */
export const CAMPAIGN_HELD_NOTE = 'Not finished: the campaign is not done'
/**
 * The patterns the restart path reads these run record notes back with (records written before the
 * run record had a `code`), and the writers of the two notes that are composed here.
 * Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts).
 */
export const GATE_LOOP_NOTE = /^(.+) failed (\d+) times on Task (\d+)$/u
export const FINISH_LOOP_NOTE = /^(.+) failed \d+ times in the full check$/u
export const FINISH_PERSON_NOTE = /^(.+) needs a review by a person in the full check$/u
export const LIMIT_NOTE = /^Round limit reached \(([\d,]+) rounds\)$/u
/** The lead of the goal service's refusal of a second goal, read back as the foreign-goal pause. Never reword (see above). */
export const FOREIGN_GOAL_LEAD = 'This session already has a goal'
export const gateLoopNote = (gate: GateKey, task: number): string => `${gateLabel(gate)} failed ${String(GATE_ATTEMPTS)} times on Task ${String(task)}`
export const limitNote = (rounds: number): string => `Round limit reached (${rounds.toLocaleString('en-US')} rounds)`
/** Self-healing backoff (A.3 step 6) and its hourly budget. */
export const HEAL_BACKOFF_MS = [30_000, 120_000, 600_000] as const
export const HEAL_PER_HOUR = 3
const HOUR = 3_600_000
/** The error a pause after repeated driver stops shows (P3-1). */
export const DRIVER_STOPPED = 'The goal driver stopped queueing rounds.'
/** The error when the finishing full check gave no result (a kit timeout, a crash, the circuit open). */
export const FINISH_NO_RESULT = 'The full check at the finish gave no result, so the run could not finish. Resume to check again.'
/** The error when the finishing full check ran but files changed during it, twice (adv 4 r2 N6). */
export const FINISH_STALE = 'Files changed while the full check at the finish ran, so its result is out of date and the run could not finish. Resume to check again.'
/**
 * The no-progress window before a plan exists (P3R2-2, L3-av1: 118 steps and 40 minutes in Intake
 * with no plan). Steps are tool calls of the root with no change of `progressKeyOf`. One notice,
 * then the run pauses with a card. The time bounds count only once the root took some steps, so a
 * run nobody drives is not paused by the clock alone.
 */
export const STALL_NOTICE_STEPS = 40
export const STALL_NOTICE_MS = 15 * 60_000
/** After the notice: this many more steps, or this much more time, with still no progress pause the run. */
export const STALL_GRACE_STEPS = 40
export const STALL_GRACE_MS = 15 * 60_000
export const STALL_MIN_STEPS = 10
/**
 * The wider window of a run that has tasks (adversarial round 3 P3R3-5): root steps with no change
 * of `taskProgressKeyOf` (task statuses, ticked items, approvals, gate verdicts, agents that ended
 * done). One notice, then the run pauses with a card that names the task. Steps only: a long build
 * or a long agent is one step, so the clock alone never pauses a run that works.
 */
export const TASK_STALL_NOTICE_STEPS = 80
export const TASK_STALL_PAUSE_STEPS = 120
/**
 * A root turn of a goal round that ends with no tool call (words only) counts as this many steps of
 * the open no-progress window (P3R4-4, model-not-handled): a root that answers every round in words
 * only reaches the notice in 5 rounds and the pause in 10, instead of hundreds of full-context rounds.
 */
export const WORDS_ONLY_STEPS = 8
/** A kit wait that began inside a running turn: the root may take this many more steps before the host stops the turn (P3R4-6). */
export const KIT_WAIT_STEPS = 20
/** A root that was told inside its turn that the run waits for a design approval may take this many more steps before the host stops the turn (H2-04). */
export const DESIGN_WAIT_STEPS = 20
/**
 * How long a decision the kit recorded hides its approval while the body still lists it (the kit is
 * read again a moment later, H2-13). After that the card comes back, so a record the kit does not
 * take as an approval is never hidden for good.
 */
export const DECIDED_KEEP_MS = 30_000
/** Campaign stages the root drives itself (the engine drives `running`): the no-progress window applies there (P3R4-5). */
const ROOT_STAGES: ReadonlySet<string> = new Set(['inventory', 'design', 'integrating'])
/**
 * While the run waits for a kit that stopped answering, the loop reads the kit again by itself
 * (adversarial round 3 P3R3-3): first when the runner's circuit has closed (60 s, plus a margin),
 * then after 2 minutes, then every 10 minutes. No model tokens: a status read and the marked checks.
 */
export const KIT_RETRY_MS = [65_000, 120_000, 600_000] as const
/** The AIDLC model tools that write a task (A12: `aidlc_task_write`, `aidlc_handoff`). */
export const TASK_WRITE_TOOLS: ReadonlySet<string> = new Set(['aidlc_task_write', 'aidlc_handoff'])
/** The Cortex file tools that write (the names the core guard maps to a write or an edit, src/host/guards.ts `mapToolCall`). */
export const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch'])
/**
 * Work tools that hand work to another agent: what that agent writes is this session's work
 * (H2-16), and the root may not use them while it was told to wait for a design approval. Wider
 * than the agent team's `DELEGATION_TOOLS` (agents/team.ts: the two tools that create a child the
 * team tags): a workflow and a message to another agent start work too.
 */
export const WORK_DELEGATION_TOOLS: ReadonlySet<string> = new Set(['subagent', 'subagent_fork', 'workflow', 'send_message'])
/**
 * Root tool calls that can create work (adversarial round 3 P3R3-4): task and plan writes, file
 * writes and edits, shell commands, delegations. Only these, made since the finish (or since the
 * last root turn that ended with no open work), make open work this session's own. Every name is
 * a tool Cortex has, none of another harness (test/loop/handoff2.test.ts checks each against the
 * map of the guard).
 */
export const WORK_TOOLS: ReadonlySet<string> = new Set([...TASK_WRITE_TOOLS, ...FILE_WRITE_TOOLS, ...SHELL_TOOLS, ...WORK_DELEGATION_TOOLS])
/** Completions of the goal by the model while the campaign still has units, before the run pauses and says so (N10). */
export const CAMPAIGN_COMPLETES_MAX = 3
/** Stop guard backoff: one steer per task per 10 minutes (A.3 step 7). */
export const STEER_BACKOFF_MS = 600_000
/**
 * A tool permission request shows as needing the person once it has stayed open this long (L1-aw1).
 * A request a policy or an automatic reviewer answers at once never shows and writes no run record.
 */
export const PERMISSION_SHOW_MS = 1_500
/** Tool calls kept per session for the command line of a permission card (the newest ones). */
const CALLS_KEPT = 8
/** Characters of a call's arguments kept for that line. */
const CALL_ARGS_KEPT = 2_000
export { GATE_ATTEMPTS }
/** Goal blocks the round driver writes on a failure the loop heals like a model error. */
const DRIVER_FAILURE_BLOCKS: ReadonlySet<string> = new Set(['queue-failed', 'prompt-rejected'])
/** A turn end counts as the cause of a disarm for this long. */
const CAUSE_WINDOW_MS = 120_000
/** How long a pane approval or chat answer counts as the host's own for a record that appears (P1-2). */
export const TRACE_TTL_MS = HOUR
/** The reminder's order among the parts (the campaign stage line is 60). */
export const REMINDER_PART = { id: 'loop', order: 10 } as const

export type PauseReason = 'error' | 'limit' | 'gate' | 'finish' | 'person' | 'restart' | 'foreign' | 'blocked' | 'no-goal' | 'fork' | 'cleared' | 'other-driver' | 'stalled'

export interface Paused { reason: PauseReason; at: Iso; error: string | null; card: NowCard | null; task?: number; gate?: string }

/** A pause that only says "another session drives this run": a fork, or a second session on the run. */
const viewPause = (paused: Paused | null): boolean => paused !== null && (paused.reason === 'fork' || paused.reason === 'other-driver')
/** Run ids of campaign runs (the campaign id; the contract's one rule). */
const isCampaignRun = (run: { id: string } | null): boolean => run !== null && isCampaignRunId(run.id)
/** Is this the run of a campaign: a translation, or any run with a campaign id (the run of an in-place refactor campaign has kind `general`)? */
export const campaignRun = (run: RunInfo): boolean => run.kind !== 'general' || isCampaignRun(run)
/** Is the campaign of this body an in-place refactor (the pair "current code" to "refactored code")? Its cards never say translation. */
const refactorCampaign = (body: AidlcBody | null): boolean => {
  const pair = body?.campaign?.pair ?? null
  return pair !== null && pair !== undefined && inPlacePair(pair)
}

/**
 * The open work of a body as keys (`task:<id>` per open task, `plan:<file>` for a plan file that is
 * not closed), or null when the task list could not be read (the same rule as `workOpen`).
 */
export function openWork(body: AidlcBody | null): string[] | null {
  if (body === null || body.tasks === null || body.health.unavailable.tasks !== undefined) return null
  const keys = body.tasks.filter(isOpenTask).map(task => `task:${String(task.id)}`)
  if (body.plan !== null && !planClosed(body.plan)) keys.push(`plan:${body.plan.file}`)
  return keys
}

/** The gate loop of one task and gate: failed attempts since the baseline, and the baseline (P3-4). */
interface GateLoopEntry {
  count: number
  /** The failure last seen (`gateObservation`); a new one is judged once. */
  obs: string
  /** The task's own inputs and its finished agents when the count last moved (or started again). */
  inputs: string
  done: number
}

/** What the loop keeps per root session (host memory; the durable facts are the records). */
export class RunMemory {
  /** The workspace of the session (its `workspaceKey`, so any spelling of the root is the same; set on the first reconcile). */
  root: string | null = null
  /** The inputs each approval was shown with in this session's body. */
  fingerprints = new Map<string, string>()
  /** Per task and gate (`<task>:<gate>`): the gate loop (P3-4). */
  gateLoop = new Map<string, GateLoopEntry>()
  paused: Paused | null = null
  heal = { at: [] as number[], timer: null as unknown, scheduled: false }
  lastEnd: { kind: string; message: string | null; at: number } | null = null
  steers = new Map<string, number>()
  steeredTurn = -1
  held: { task: number | null; reason: string; at: Iso } | null = null
  /**
   * The hash of the last injected reminder's state (the triple plus the other parts), whether a
   * change waits for the turn end, and whether that injection is still ahead of the model (`fresh`:
   * no root turn has ended since), so a resume right after it does not splice the same text twice
   * (L3-av1: the restart path and the resume path each injected it).
   */
  reminder: { key: string | null; dirty: boolean; fresh: boolean } = { key: null, dirty: false, fresh: false }
  /** Tasks whose design was revised from a note of the person: the approval card says so. Set when `revising` ends, never before; a task leaves it with a new note, when its design approval leaves the body and at a run start. */
  revised = new Set<number>()
  /**
   * Design approvals the person sent back with a note (by approval id) while the note is being
   * applied (H2-03, the mockup's requestChanges): not held for a person, no Approve on offer, the
   * working card instead. `turns`: root turn ends left until the revision counts as made (the turn
   * that was running when the note arrived, then the turn the note starts). `calls`: the work-creating
   * calls of the root (`workCalls`) when the turn that applies the note began; a revision turn
   * that made none wrote nothing, and the card does not say "revised". Ended by those turn ends,
   * when the approval leaves the body, and by a pause or a resume.
   */
  revising = new Map<string, { task: number | null; turns: number; at: Iso; calls: number }>()
  /**
   * Approvals whose decision the kit just recorded (by approval id, with the inputs they had and
   * the time), kept while the body still lists them (H2-13): not held, no card, and a second click
   * is answered ok with nothing written. An entry goes when the approval leaves the body, when its
   * inputs change and after `DECIDED_KEEP_MS`.
   */
  decided = new Map<string, { fingerprint: string; at: number; timer: unknown }>()
  /** Kit design approvals whose wait a running root turn was told about, one notice per approval id (L2-aw1). */
  designWaitTold = new Set<string>()
  /**
   * The root was told inside its turn that the run waits for this design approval (H2-04): the
   * approval, the root's tool calls at that moment, and whether the host stopped the turn. Cleared
   * at the turn end, when the approval closes and on a message of the person.
   */
  designWait: { id: string; calls: number; stopped: boolean } | null = null
  /**
   * The goal was blocked for a human gate while the turn of the root was running (R3-05): a design
   * approval that opens later in the same turn (the goal already blocked for a question, which the
   * person then answers) still gets its wait notice and its bound. Cleared at the turn end and on
   * a message of the person.
   */
  gateInTurn = false
  /** A request of the person arrived before the workspace was set up: the setup click starts the run with it (H2-12). */
  requestBeforeSetup = false
  allowance = 0
  finishKey: string | null = null
  finishing = false
  /** The model (or anyone but the loop) completed the goal while the finish check was in flight (P3-3). */
  finishByModel = false
  /** Round ends with every task closed and the same failing full check (P3-5). */
  finishFails: { key: string; count: number } | null = null
  /** Finishes the loop started, in a row, whose full check gave no fresh result (H2-15): the third pauses the run. */
  finishStale = 0
  /** The done card the Now provider last gave (JSON): a reconcile whose current body gives another one rebuilds (L1-av1). */
  doneShown: string | null = null
  /** A finish waits for the root to be idle (its turn was running tool calls, L1-av1); `byModel` when the model completed the goal. */
  finishDeferred: { byModel: boolean } | null = null
  /** Tool calls of the root so far (host memory): the steps of the no-progress windows. */
  toolCalls = 0
  /** `toolCalls` at the root's last turn end: a turn end with none since is a words-only round (P3R4-4). */
  callsAtTurnEnd = 0
  /** Work-creating tool calls of the root so far (`WORK_TOOLS`, host memory): work after the finish reopens the run. */
  workCalls = 0
  /**
   * `workCalls` when this process finished the run, moved forward at every root turn end of the
   * finished run whose body shows no open work (null: not finished here, or after a restart). Open
   * work is this session's own only when it made a work-creating call since then (P3R3-4).
   */
  callsAtFinish: number | null = null
  /**
   * Open work (`openWork` keys: open task ids, the open plan file) seen in a body of the finished
   * run while this session had made no work-creating call since the baseline: work of another
   * session or of a person. It never reopens the run, whatever this session does later; an entry
   * goes when that work closes (P3R3-4, a3-r2).
   */
  foreignOpen = new Set<string>()
  /** Open work (`openWork` keys) of the finished run that a turn of this session wrote itself (H2-16); an entry goes when that work closes. */
  ownOpen = new Set<string>()
  /**
   * What the root's current turn of a finished run wrote, from its work-creating calls (H2-16):
   * `base` the work that was open at the first such call (not this turn's), task ids named by
   * `aidlc_task_write`, whether any task or plan may have been written (a new task, a delegation,
   * a shell command that names them) and the paths its file tools wrote. Null between such turns.
   */
  turnWork: { base: Set<string>; ids: Set<number>; anyTask: boolean; anyPlan: boolean; paths: string[] } | null = null
  /** Task ids seen complete during the current run (the done card counts them when the body lists them no more). */
  closedRun: { run: string; ids: Set<number> } | null = null
  /** The model completed the goal with every task closed but the plan file open: one more round was given to close it. */
  planNudged = false
  /** An approval or settings change made outside the pane, shown until the person acts (P1-2). */
  outside: NowCard | null = null
  /** The settings this session last saw (undefined before the first read). */
  configKey: string | null | undefined = undefined
  /**
   * Design record seals (`<task>:<sealed_at>`) this session has seen on a valid approval (state
   * `approve`; at the baseline body also an approval gone stale): such a seal is never new again
   * (P1-2). A seal seen only on an unsealed or stale record is not known (adv 1 r2 R2-3).
   */
  seals = new Set<string>()
  providerApprovals = ''
  /** Whether the last Now provider call saw the workspace set up (the setup card follows the body). */
  providerInstalled: boolean | null = null
  /** An `ask_user_question` call is in flight: its result opens (or settles) a question. */
  askPending = false
  /**
   * `ask_user_question` calls of the root with no result yet, folded from the call itself (L5-av1:
   * the question card must not depend on the `userQuestions` projection listing the call).
   */
  asked = new Map<string, OpenQuestion>()
  prevBody: AidlcBody | null = null
  /** The last body whose task list was known: design records are judged against it (adv 1 r2 R2-4). */
  judged: AidlcBody | null = null
  /**
   * The last click on an approval the kit refused: shown on that approval's card until it closes or
   * changes (L6-av1). `recorded`: the kit did record the click (a request for changes whose note
   * could not be sent on), so the card shows the problem with no "was not recorded" lead.
   */
  approveFailed: { id: string; problem: string; changes: boolean; recorded?: boolean } | null = null
  /**
   * Since when each open approval's card is shown: the card keeps that time through every rebuild
   * (L6-aw1: the card of an approval asked for at 04:27 read 04:38 after refused clicks). An entry
   * goes when the approval closes or what it covers changes.
   */
  approvalAt = new Map<string, Iso>()
  /** The numbers of the finish this process made (they stand in while the body holds no check result). */
  finishNumbers: { run: string; numbers: DoneNumbers } | null = null
  /** The phase a campaign run had before the loop set `approval` (it gets it back when the approval closes, L6-av1). */
  phaseBefore: GateKey | null = null
  /**
   * The open no-progress window (P3R2-2, P3R3-5, P3R4-5): before a plan exists (`plan`), on the
   * tasks of the plan (`tasks`) or in a campaign stage the root drives (`campaign`). The progress
   * it started from, when, at how many root tool calls, and whether the notice went out.
   */
  stall: { mode: 'plan' | 'tasks' | 'campaign'; key: string; at: number; calls: number; noticed: { at: number; calls: number } | null } | null = null
  /** The run waits for a person's request before its goal is created (manual `/aidlc on` with no plan). */
  waitingForRequest = false
  questions: readonly OpenQuestion[] = []
  /**
   * Tool permission requests of the root and of the run's agents with no decision yet, oldest
   * first (the sessions' `approval/asked`; L1-aw1). Only the ones marked `shown` count.
   */
  permissions = new Map<string, PermissionAsk>()
  /** The shown permission requests the last reconcile saw (their keys): a change rebuilds the body. */
  permissionsSeen = ''
  /** What each gate last settled as: the phase holds still while a gate is checked again (L1-aw1). */
  settled: SettledGates = new Map()
  startedAt: number | null = null
  /** A start in flight (one at a time per session). */
  starting: Promise<StartOutcome> | null = null
  /** The kit problem the run waits on (L4-av1): since when, whether its run record was written, and the loop's own re-reads so far. */
  kitWait: { code: string; since: Iso; noted: boolean; reads: number; calls: number | null; stopped: boolean } | null = null
  /** The host stopped the root's turn itself (a kit wait or a design wait the turn ignored), and when: the `aborted:user` end that follows is not a person's stop. */
  hostStop: number | null = null
  /** Gates (`<task>:<gate>`) that reached pass or warn since the run started or was resumed: an improving verdict is progress once (P3R4-6). */
  gatesPassed = new Set<string>()
  /** The timer of the next re-read while the run waits for a kit that stopped answering (P3R3-3). */
  kitRetry: unknown = null
  /** Whether the last Now provider call saw a campaign block (a fork's pause card yields to the campaign view card). */
  providerCampaign = false
  /** Whether the last Now provider call saw this session as one that only shows a campaign (`campaignView`). */
  providerView = false
  /**
   * The campaign host held this session as a view of a campaign (seen by `campaignView`). The
   * campaign host drops its view before it writes the take-over record, so that record ends the
   * loop pause of such a session whatever the pause reason (a fork of a paused run inherits a
   * person, error or limit pause; a3-r2). Cleared by the take-over and by a resume of the person.
   */
  viewSeen = false
  /** Goal completions by the model while the campaign still had units, in this run (N10). */
  campaignCompletes = 0
  /**
   * The campaign host said at the finish that its campaign is not done (P3R4-2): the run stays open,
   * the reminder and the Now card say why. `waivable`: only G-VAL fails, so the person may accept
   * the evidence (N15). Cleared by the finish, a new run, a person's resume and a reopen.
   */
  campaignHold: { run: string; problem: string; waivable: boolean; at: Iso } | null = null
}

/**
 * What the loop keeps per workspace root: the approval nonces are host-global (keyed by approval
 * id), so their retirement and rotation are judged per root, and so are the traces of approvals
 * and settings saves the host recorded itself (P1-2, S2-9).
 */
export class RootMemory {
  /** Nonces retired because the approval's inputs changed (a click with one is answered "changed"). */
  retired = new Map<string, Set<string>>()
  /** The fingerprint a nonce was last rotated for: a second session seeing the same change does not rotate again. */
  rotatedFor = new Map<string, string>()
  /**
   * Approvals the host recorded (pane click, chat answer), by approval id or `design:<task>`, with
   * the time and the seal of the record it turned out to be (adv 1 r2 R2-2): a trace is bound to the
   * first record that matches it and never covers another one. A request for changes is not an
   * approval: its trace has its own key (`changesKey`).
   */
  recorded = new Map<string, { at: number; seal: string | null }>()
  /** The settings a pane save (or the setup) wrote last. */
  paneConfigKey: string | null = null
  /** Pane saves in flight (their file writes are not "outside the pane"). */
  configSaving = 0

  retire(id: string, nonce: string): void {
    const set = this.retired.get(id) ?? new Set<string>()
    set.add(nonce)
    if (set.size > 8) set.delete(set.values().next().value as string)
    this.retired.set(id, set)
  }

  record(key: string, now: number): void {
    this.recorded.set(key, { at: now, seal: null })
    if (this.recorded.size > 200) {
      for (const [entry, trace] of this.recorded) if (now - trace.at >= TRACE_TTL_MS) this.recorded.delete(entry)
    }
  }

  /**
   * Does a trace cover the record with this seal ('' for a kit run approval, which has none)? A
   * trace not bound yet is bound to it (within the hour of the click); a bound one covers only its
   * own record, however often it is seen (every session on the workspace sees the same record).
   * A binding with no seal names no record, only the `run:node` id, so it covers that id for the
   * hour of the click and no longer: a later closure of the same id is not the host's.
   */
  claim(key: string, seal: string, now: number): boolean {
    const trace = this.recorded.get(key)
    if (trace === undefined) return false
    const fresh = now - trace.at < TRACE_TTL_MS
    if (trace.seal !== null) return trace.seal === seal && (trace.seal !== '' || fresh)
    if (!fresh) return false
    trace.seal = seal
    return true
  }
}

/** The trace key of a request for changes (never the key of an approval). */
export const changesKey = (id: string): string => `${id}#changes`

export type StartOutcome = 'started' | 'adopted' | 'setup' | 'waiting' | 'skipped' | 'foreign' | 'failed'

export interface LoopDeps {
  host: AidlcHost
  ports: LoopPorts
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** Workspace summary for auto-start scoring; null switches scoring off. */
  summarize: ((root: string) => Promise<import('../../detect/index.js').WorkspaceSummary>) | null
  /** A fresh run id (default: time + random). */
  runId?: () => string
}

const iso = (ms: number): Iso => new Date(ms).toISOString()

/**
 * Is a campaign about to take the session (S2-5)? A non-general detection newer than the last run's
 * start, or a campaign mark with no run yet. A campaign whose run has ended does not block a new
 * general run.
 */
export function campaignPending(live: AidlcLive): boolean {
  const run = live.run
  const detect = live.detect
  if (detect !== null && detect.kind !== 'general' && !detect.stopped && (run === null || Date.parse(detect.at) > Date.parse(run.started_at))) return true
  return live.campaign !== null && run === null
}

/**
 * The lead of every blocker note of a pause the host made itself (`pauseBlocked`: the goal was
 * completed while a gate fails, the plan is open or the campaign is not done): nothing was asked
 * of the person, so the card after a restart does not end "Answer in the chat" either.
 */
const HOST_BLOCK_LEAD = 'The orchestrator marked the goal complete'

/** The task id an `aidlc_task_write` or `aidlc_handoff` call names: a positive number, or a string of digits (as the tool reads it), else null. */
export function writtenTaskId(value: unknown): number | null {
  const id = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d{1,6}\s*$/u.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(id) && id >= 1 ? id : null
}

/**
 * Do the tasks of this run belong to a campaign that is not over (the reminder then names no next
 * task)? A campaign run (a translation, or an in-place refactor whose run has kind `general` and a
 * campaign id) whose body has a campaign block in a stage before done or cancelled.
 */
export function campaignOwnsTasks(run: RunInfo | null, body: AidlcBody | null): boolean {
  const stage = body?.campaign?.stage ?? null
  return run !== null && campaignRun(run) && stage !== null && stage !== 'done' && stage !== 'cancelled'
}

/**
 * For the campaign host (A13), through the one typed link (`campaign-link.ts`, which the loop of a
 * host fills in its constructor): `personTurnedOff(host, session)` (the person switched AIDLC off
 * with `/aidlc off`, MASTER-PLAN A.8) and `startAfterCampaignStop(host, agent, why)` (the ordinary
 * run after "stop campaign", FINAL-DESIGN 9.8). Both answer "no" when no loop runs.
 */
export { personTurnedOff, startAfterCampaignStop } from './campaign-link.js'

export class LoopHost {
  readonly goal: LoopGoal
  readonly autoStart: AutoStart
  private readonly memory = new Map<string, RunMemory>()
  private readonly roots = new Map<string, RootMemory>()
  /** Agent instances the restart path has seen (a new instance after a restart or reopen goes through it once). */
  private readonly seen = new WeakSet<object>()
  /** Agents the restart path has finished with: a disarm before that belongs to the restart (P3-1). */
  private readonly ready = new WeakSet<object>()
  /** >0 while the loop itself mutates a goal (its own `goal/change` events are not reactions). */
  private own = 0
  /** The newest tool calls per session (call id to its arguments, cut): the command a permission request is about. */
  private readonly calls = new Map<string, Map<string, unknown>>()
  /** Open permission requests (`<asking session>:<request id>`) to the root session whose memory holds them. */
  private readonly permissionRoots = new Map<string, string>()
  private readonly jobs = new Set<Promise<unknown>>()
  private disposed = false

  constructor(readonly deps: LoopDeps) {
    // While the run waits for the kit, every goal the loop creates, adopts or resumes stays blocked (L4-av1).
    this.goal = new LoopGoal(deps.ports.goals, message => deps.host.logger.warn(message), agent => this.kitHold(agent))
    const events = deps.ports.events
    this.autoStart = new AutoStart({
      host: deps.host, ask: deps.ports.ask, summarize: deps.summarize, now: deps.now,
      ...events === undefined ? {} : { events: (session: SessionLike) => events.call(deps.ports, session) },
    })
    this.unlink = registerLoopLink(deps.host, {
      personOff: session => this.autoStart.personOff(session),
      startAfterStop: (agent, why) => this.startAfterStop(agent, why),
      // For the agent tools (A12): what is held for a person now and what is being revised, as the cards read it.
      approvalView: session => {
        const run = deps.host.liveOf(session).run
        const memory = this.memory.get(session.id)
        return run === null || memory === undefined || !OPEN_RUN.has(run.state) ? null : { held: this.holding(memory, run, deps.host.body(session)), revising: [...memory.revising.keys()] }
      },
    })
  }

  /** Takes the calls of the loop out of the loop-campaign link again (dispose). */
  private readonly unlink: () => void

  get host(): AidlcHost { return this.deps.host }

  memoryOf(sessionId: string): RunMemory {
    let entry = this.memory.get(sessionId)
    if (entry === undefined) { entry = new RunMemory(); this.memory.set(sessionId, entry) }
    return entry
  }

  /** Per workspace, whatever the spelling of its root (`workspaceKey`, S2-7). */
  rootMemory(root: string): RootMemory {
    const key = workspaceKey(root)
    let entry = this.roots.get(key)
    if (entry === undefined) { entry = new RootMemory(); this.roots.set(key, entry) }
    return entry
  }

  /** Work in flight (starts, finishes, restarts, detection): the suites await it. */
  track<T>(job: Promise<T>): Promise<T> {
    this.jobs.add(job)
    void job.catch(error => this.host.logger.warn(`loop: ${errorText(error)}`)).finally(() => this.jobs.delete(job))
    return job
  }

  async idle(): Promise<void> {
    for (let i = 0; i < 20 && this.jobs.size > 0; i++) await Promise.allSettled([...this.jobs])
  }

  private count(name: string, by = 1): void {
    const extra = this.host.counters.extra
    extra[name] = (extra[name] ?? 0) + by
  }

  /** A goal mutation made by the loop itself. */
  ownGoal<T>(work: () => T): T {
    this.own += 1
    try { return work() } finally { this.own -= 1 }
  }

  /**
   * The rounds the run may reach: the setting plus what a person added with "Raise the limit", and
   * never below the goal's own cap (a person's raise survives a restart in the goal, not in memory).
   */
  limitOf(sessionId: string): number {
    const agent = this.host.agentOf(sessionId)
    const cap = agent === undefined ? 0 : this.goal.view(agent)?.maxGoalRounds ?? 0
    return Math.max(this.host.settings().maxRounds + this.memoryOf(sessionId).allowance, cap)
  }

  private isRoot(session: SessionLike): boolean { return !this.host.isChild(session) }

  private agentOf(session: SessionLike): AgentLike | undefined { return this.host.agentOf(session.id) }

  private idleAgent(agent: AgentLike): boolean {
    const status = (agent as Any).status
    return status === undefined || status === 'idle'
  }

  /**
   * Append a run record when it changes the folded run (state, phase); false when unchanged or
   * refused. `code` is the machine-read reason (`RUN_CODE`): the restart path reads it before the
   * wording of the note (H1-07).
   */
  appendRun(session: SessionLike, state: RunState, note: string | null, phase?: AidlcRecords['plugin:aidlc/run']['phase'], goal?: string | null, code?: string): boolean {
    const live = this.host.liveOf(session)
    const run = live.run
    if (run === null) return false
    const nextPhase = phase === undefined ? run.phase : phase
    if (run.state === state && run.phase === nextPhase && note === null) return false
    return this.host.append(session, 'plugin:aidlc/run', {
      id: run.id, kind: run.kind, state, phase: nextPhase, goal: goal ?? this.goal.view(this.agentOf(session) as AgentLike)?.id ?? null, note: note === null ? null : clip(note, 400),
      ...code === undefined ? {} : { code },
    })
  }

  /** The record of a pause: its words for people and its machine-read reason. */
  private pauseRecord(session: SessionLike, note: string, code: string, phase?: AidlcRecords['plugin:aidlc/run']['phase'], goal?: string | null): boolean {
    return this.appendRun(session, 'paused', note, phase, goal, code)
  }

  /** The record of an approval trace or a settings change outside the pane: the run keeps its state. */
  private traceRecord(session: SessionLike, note: string): void {
    const run = this.host.liveOf(session).run
    if (run !== null) this.appendRun(session, run.state, note, undefined, undefined, RUN_CODE.trace)
  }

  // ---- sessions on one workspace ------------------------------------------------------------------

  /** The live root sessions the loop knows on a workspace root. */
  private sessionsOn(root: string): SessionLike[] {
    const out: SessionLike[] = []
    const key = workspaceKey(root)
    for (const [id, memory] of this.memory) {
      if (memory.root !== key) continue
      const agent = this.host.agentOf(id)
      if (agent !== undefined && this.isRoot(agent.session)) out.push(agent.session)
    }
    return out
  }

  /** Rebuild every session on a root (a nonce rotated or dropped: every body shows the current one, S2-9). */
  rebuildRoot(root: string, except?: string): void {
    for (const session of this.sessionsOn(root)) if (session.id !== except) this.host.rebuild(session)
  }

  /**
   * Does another live root session drive the same run (S2-2)? A fork inherits the run id with the
   * records; only one session may drive it at a time.
   */
  otherDriver(session: SessionLike, runId: string): boolean {
    for (const [id, memory] of this.memory) {
      if (id === session.id || memory.paused !== null) continue
      const agent = this.host.agentOf(id)
      if (agent === undefined || !this.isRoot(agent.session) || !this.host.isActive(agent.session)) continue
      // A session the campaign host holds as a view drives nothing, whatever its run record says.
      if (isCampaignView(this.host, agent.session)) continue
      const run = this.host.liveOf(agent.session).run
      if (run !== null && run.id === runId && DRIVING_RUN.has(run.state)) return true
    }
    return false
  }

  /** The host is about to record an approval itself (pane click, chat answer): its record is not "outside the pane". */
  recordByPane(root: string, keys: readonly string[]): void {
    const memory = this.rootMemory(root)
    const now = this.deps.now()
    for (const key of keys) memory.record(key, now)
  }

  /** The recording failed: the approval was not the host's after all. */
  forgetPane(root: string, keys: readonly string[]): void {
    const memory = this.roots.get(workspaceKey(root))
    if (memory !== undefined) for (const key of keys) memory.recorded.delete(key)
  }

  /**
   * What the repo settings file says now, for the outside-the-pane check: a hash of the parsed file
   * (null when unknown: no file in hand, or a file that cannot be read at the moment, such as one
   * half written). The body's config is not used: its gate modes come from the kit's status, which
   * is read later than the file, so a pane save would look like a second change when it arrives.
   */
  private configKeyOf(session: SessionLike): string | null {
    const config = this.host.files(session)?.config ?? null
    if (config === null) return null
    // The parsed file is a new object only when the file was read again: hash it once per object.
    let key = this.configKeys.get(config)
    if (key === undefined) {
      key = createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 32)
      this.configKeys.set(config, key)
    }
    return key
  }

  private readonly configKeys = new WeakMap<object, string>()

  /** A pane settings save (or the setup) is writing the file: hold the outside check for that root. */
  configSaving(root: string, delta: 1 | -1): void {
    const memory = this.rootMemory(root)
    memory.configSaving = Math.max(0, memory.configSaving + delta)
  }

  /** A pane settings save (or the setup) is done: what the file says now is the person's. */
  configSaved(session: SessionLike): void {
    const key = this.configKeyOf(session)
    this.rootMemory(this.host.rootOf(session)).paneConfigKey = key
    this.memoryOf(session.id).configKey = key
  }

  /** The person acted (a message, a click): an outside-the-pane notice has been seen. */
  clearOutside(session: SessionLike): void {
    const memory = this.memory.get(session.id)
    if (memory === undefined || memory.outside === null) return
    memory.outside = null
    this.host.rebuild(session)
  }

  // ---- start ------------------------------------------------------------------------------------

  /** Does this body hold work a goal round can do without a new request (a plan with open tasks)? */
  private hasWork(body: AidlcBody | null): boolean {
    return (body?.tasks ?? []).some(isOpenTask)
  }

  /**
   * Start a run for a root session that is under AIDLC (A.3 step 1). Nothing happens for a child,
   * a session whose run is already open, a campaign about to start (the campaign host starts
   * those), or a workspace that is not set up (the setup card asks first). One start at a time.
   */
  start(agent: AgentLike, why: string, asRequest = false): Promise<StartOutcome> {
    const memory = this.memoryOf(agent.session.id)
    if (memory.starting !== null) return memory.starting
    const job = this.startNow(agent, memory, why, asRequest).finally(() => { if (memory.starting === job) memory.starting = null })
    memory.starting = job
    return job
  }

  /**
   * The ordinary run after a person's "stop campaign" (FINAL-DESIGN 9.8, the mockup's doStop; the
   * campaign host calls it through the link once its `cancelled` record is written): a general run
   * is started, or the session's run goal adopted, as a request of the person: no start decision is
   * asked, no "Waiting for a request" record is written, and the run-started record carries `why`.
   * True when that run drives now.
   */
  async startAfterStop(agent: AgentLike, why: string): Promise<boolean> {
    if (this.disposed) return false
    const memory = this.memoryOf(agent.session.id)
    // A start already in flight decided before the stop: it is let finish, then this one decides.
    if (memory.starting !== null) await memory.starting.catch(() => undefined)
    const outcome = await this.start(agent, why, true)
    return outcome === 'started' || outcome === 'adopted'
  }

  /**
   * A run goal the new run adopted may be paused or blocked from before (the person turned AIDLC
   * off and on again, H2-01; a campaign was stopped): it is resumed, so the run drives. A hold of
   * the campaign engine stays, and so does the kit wait (the goal class keeps that block). False
   * when the run paused instead (the round limit, an error).
   */
  private resumeAdopted(agent: AgentLike, view: GoalViewLike): boolean {
    if (!isRunGoal(view) || !resumable(view)) return true
    if (engineOwned(view)) return true
    const resumed = this.ownGoal(() => this.goal.resume(agent, this.limitOf(agent.session.id)))
    if (resumed.ok) return true
    if (resumed.code === 'limit') this.pauseForLimit(agent)
    else this.pauseForError(agent, resumed.message)
    return false
  }

  private async startNow(agent: AgentLike, memory: RunMemory, why: string, asRequest = false): Promise<StartOutcome> {
    const host = this.host
    const session = agent.session
    this.ready.add(agent)
    if (!this.isRoot(session) || !host.isActive(session)) return 'skipped'
    const live = host.liveOf(session)
    if (live.run !== null && OPEN_RUN.has(live.run.state)) return 'skipped'
    if (campaignPending(live)) return 'skipped'
    let body = host.body(session)
    if (body === null) { await host.refresh(session); body = host.body(session) }
    if (body === null || !body.workspace.installed) {
      // The request is kept: the setup click starts the run with it (H2-12, the guide says so).
      if (why === 'request' || asRequest) memory.requestBeforeSetup = true
      host.rebuild(session)
      return 'setup'
    }
    memory.requestBeforeSetup = false
    const again = host.liveOf(session)
    if (again.run !== null && OPEN_RUN.has(again.run.state)) return 'skipped'
    const id = this.deps.runId?.() ?? `run-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    memory.paused = null
    memory.held = null
    // A plan that is already finished (a new request after a finished run) is not finished again
    // until it changes or the model completes the goal: the new request comes first.
    memory.finishKey = planFinished(body) ? finishKeyOf(body) : null
    memory.finishByModel = false
    memory.finishFails = null
    memory.finishStale = 0
    memory.doneShown = null
    memory.finishDeferred = null
    memory.callsAtFinish = null
    memory.foreignOpen.clear()
    memory.ownOpen.clear()
    memory.turnWork = null
    memory.closedRun = null
    memory.planNudged = false
    memory.finishNumbers = null
    memory.stall = null
    memory.phaseBefore = null
    memory.campaignCompletes = 0
    memory.campaignHold = null
    memory.gatesPassed.clear()
    memory.designWait = null
    memory.gateInTurn = false
    memory.revised.clear()
    this.endRevising(memory, false)
    memory.startedAt = this.deps.now()
    // Failures from before the run do not count toward the gate loop.
    this.resetGateCount(session)
    const phase = currentPhase(body)
    // A manual `/aidlc on` with no plan and no request waits for the person's request before the
    // goal exists, so no round runs on nothing (auto-start always comes with the request).
    if (!this.hasWork(body) && again.mode !== 'auto' && why !== 'request' && !asRequest) {
      memory.waitingForRequest = true
      host.append(session, 'plugin:aidlc/run', { id, kind: 'general', state: 'running', phase, goal: null, note: 'Waiting for a request' })
      return 'waiting'
    }
    memory.waitingForRequest = false
    const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body?.tasks ?? []).length, this.limitOf(session.id))))
    if (!ensured.ok) {
      const at = iso(this.deps.now())
      memory.paused = ensured.code === 'foreign'
        ? { reason: 'foreign', at, error: ensured.message, card: foreignGoalCard(at) }
        : { reason: 'no-goal', at, error: ensured.message, card: errorCard(at, ensured.message, false) }
      host.append(session, 'plugin:aidlc/run', { id, kind: 'general', state: 'paused', phase, goal: ensured.view?.id ?? null, note: sourcedNote('goal', ensured.message), code: ensured.code === 'foreign' ? RUN_CODE.foreign : RUN_CODE.noGoal })
      return ensured.code === 'foreign' ? 'foreign' : 'failed'
    }
    // A start as the person's request says why it started, also when the session's run goal was adopted.
    host.append(session, 'plugin:aidlc/run', { id, kind: 'general', state: 'running', phase, goal: ensured.view.id, note: ensured.adopted === true && !asRequest ? 'Adopted the session goal' : `Run started: ${clip(why, 200)}` })
    if (!this.resumeAdopted(agent, ensured.view)) return 'failed'
    this.inject(agent, 'start')
    return ensured.adopted === true ? 'adopted' : 'started'
  }

  /**
   * A run that waited for a request gets its goal now, when the person's words are a request. The
   * same general start decision as for a session with no open work (`wantsRun`) decides, unless the
   * plan already has open work or the caller has just decided it (`decided`): a question, "thanks"
   * or a status check gets its ordinary turn and the run keeps waiting (L12-aw1: a status question
   * became a 64-round goal on an empty workspace; the same class as R2-10).
   */
  private async startOnRequest(agent: AgentLike, text: string, decided = false): Promise<void> {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const waits = (): boolean => {
      const live = this.host.liveOf(session)
      return memory.waitingForRequest || (live.run !== null && live.run.state === 'running' && this.goal.view(agent) === undefined && live.run.kind === 'general')
    }
    if (!waits()) return
    if (!decided && !this.hasWork(this.host.body(session))) {
      if (!(await this.autoStart.wantsRun(agent, text))) {
        this.count('requestWaitKept')
        return
      }
      // The run may have started, paused or ended while the decision was made.
      if (!waits() || !this.host.isActive(session) || campaignPending(this.host.liveOf(session))) return
    }
    const body = this.host.body(session)
    memory.waitingForRequest = false
    const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body?.tasks ?? []).length, this.limitOf(session.id))))
    if (!ensured.ok) {
      const at = iso(this.deps.now())
      memory.paused = ensured.code === 'foreign' ? { reason: 'foreign', at, error: ensured.message, card: foreignGoalCard(at) } : { reason: 'no-goal', at, error: ensured.message, card: errorCard(at, ensured.message, false) }
      this.pauseRecord(session, sourcedNote('goal', ensured.message), ensured.code === 'foreign' ? RUN_CODE.foreign : RUN_CODE.noGoal)
      this.host.rebuild(session)
      return
    }
    this.appendRun(session, 'running', 'Run started: the request arrived', undefined, ensured.view.id)
    this.resumeAdopted(agent, ensured.view)
  }

  /**
   * A person's message in an AIDLC root (S2-5). An open run: the request a waiting run waited for,
   * or the answer to a kit run question. No run yet (a session switched on by an older build): the
   * request starts one. An ended run: a new run starts when the plan has open work or the general
   * start decision (the auto-start scoring and its borderline call) says the request needs a plan.
   */
  private async onActiveMessage(agent: AgentLike, text: string): Promise<void> {
    const session = agent.session
    this.clearOutside(session)
    const live = this.host.liveOf(session)
    const run = live.run
    if (run !== null && OPEN_RUN.has(run.state)) {
      // The person spoke: the window before a plan exists starts again (P3R2-2).
      const memory = this.memory.get(session.id)
      const shown = this.host.body(session)
      if (memory !== undefined) {
        memory.stall = null
        // The person spoke: the turn that answers them is not bounded by the design wait (H2-04).
        memory.designWait = null
        memory.gateInTurn = false
        if (shown !== null) this.trackStall(session, memory, shown)
      }
      await this.startOnRequest(agent, text)
      await this.answerKitQuestion(agent, text)
      return
    }
    if (text.trim() === '' || campaignPending(live)) return
    // Open tasks start a run without asking (the plan is the request). Not right after a campaign:
    // its open module and design tasks belong to it, and "start campaign" starts it again (adv 2 r2
    // R2-1: an orphan general goal raced the campaign). And never on words that ask for nothing in a
    // session with no run yet (R2-10: "thanks" in a session switched on by an older build).
    const afterCampaign = run !== null && run.kind !== 'general'
    if ((afterCampaign || !this.hasWork(this.host.body(session))) && !(await this.autoStart.wantsRun(agent, text))) return
    // The campaign host may have taken the session while the decision was made.
    if (!this.host.isActive(session) || campaignPending(this.host.liveOf(session))) return
    await this.start(agent, 'request')
    // A start already in flight (the activation) may have written "Waiting for a request": this is it.
    if (this.memoryOf(session.id).waitingForRequest) await this.startOnRequest(agent, text, true)
  }

  // ---- events -------------------------------------------------------------------------------------

  /**
   * Run after the current commit: an append to a session from inside one of its own `session/event`
   * observers throws, and the projections (questions, continuation) have folded the event by then.
   */
  later(work: () => unknown): void {
    void this.track(Promise.resolve().then(() => { if (!this.disposed) return work() }))
  }

  /** Event types the loop reacts to (everything else is skipped without a microtask). */
  static readonly EVENTS: ReadonlySet<string> = new Set([
    'plugin:aidlc/activate', 'plugin:aidlc/run', 'user/message', 'tool/call', 'tool/result', 'turn/start', 'compaction/end', 'goal/change',
  ])

  /** A committed event of any live session (the entry subscribes `session/event`); handled after the commit. */
  onEvent(session: SessionLike, event: EventLike): void {
    if (this.disposed) return
    // A tool permission request of any session, a child's included: folded for its run's root (L1-aw1).
    if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      if (this.memory.size > 0) this.later(() => this.onPermission(session, event))
      return
    }
    if (event.type === 'tool/call' && this.memory.size > 0) this.noteCall(session, event)
    const switching = SWITCH_EVENTS.has(event.type)
    if ((!switching && !LoopHost.EVENTS.has(event.type)) || !this.isRoot(session)) return
    if (switching) {
      // The person's `/aidlc on|off` is folded during its own commit, so the next message already sees it.
      this.autoStart.observe(session.id, event)
      if (event.type !== 'plugin:aidlc/activate') return
    }
    if (event.type === 'tool/call') {
      // Counted during the commit (one add): a tool call of the root after the finish is work that reopens the run.
      const memory = this.memory.get(session.id)
      if (memory !== undefined) {
        memory.toolCalls += 1
        const name = (event.data as { name?: unknown } | undefined)?.name
        if (typeof name === 'string' && WORK_TOOLS.has(name)) {
          memory.workCalls += 1
          // A finished run: what this call may have written decides whose the open work is (H2-16).
          if (memory.callsAtFinish !== null) this.noteWork(session, memory, name, (event.data as { arguments?: unknown } | undefined)?.arguments)
        }
        // Steps with no progress (P3R2-2, P3R3-5): judged after the commit, only when a bound is reached.
        if (this.stallDue(memory) !== null) this.later(() => this.checkStall(session))
        // A turn that goes on stepping while the run waits for the kit (P3R4-6).
        const wait = memory.kitWait
        if (wait !== null && wait.calls !== null && !wait.stopped && memory.toolCalls - wait.calls >= KIT_WAIT_STEPS) this.later(() => this.stopForKit(session))
        // A turn that goes on stepping after it was told that the run waits for a design approval (H2-04).
        const design = memory.designWait
        if (design !== null && !design.stopped && memory.toolCalls - design.calls >= DESIGN_WAIT_STEPS) this.later(() => this.stopForDesignWait(session))
      }
      if ((event.data as { name?: unknown } | undefined)?.name !== 'ask_user_question') return
    }
    // A loop goal change is read now: whether the loop made it is known only during the commit.
    const own = event.type === 'goal/change' && this.own > 0
    this.later(() => this.handleEvent(session, event, own))
  }

  private handleEvent(session: SessionLike, event: EventLike, own: boolean): void {
    if (this.disposed) return
    const agent = this.agentOf(session)
    if (agent === undefined) return
    const data = (event.data ?? {}) as Record<string, unknown>
    switch (event.type) {
      case 'plugin:aidlc/activate': {
        if (event.ignorable !== true) return
        if (data.on === true) {
          // After the writer's synchronous work: a campaign detection appended right after the
          // activation (the campaign host) takes the session, and the general run does not start.
          void this.track(this.start(agent, typeof data.reason === 'string' ? data.reason : 'AIDLC was turned on'))
        } else {
          // AIDLC is off for the session (H2-01): its run goal must not start another round with
          // no guard and no pane. An active run goal is paused as the host (which stops a live
          // round); a goal held for a person, the kit or the campaign engine stays as it is.
          // Turning AIDLC on again adopts the goal and resumes it (`resumeAdopted`).
          const view = this.goal.view(agent)
          if (view !== undefined && isRunGoal(view) && view.phase === 'active') this.pauseGoal(agent)
          this.stopTimers(session.id)
          this.dropDecided(this.memory.get(session.id))
          this.memory.delete(session.id)
          this.autoStart.forget(session.id)
        }
        return
      }
      case 'plugin:aidlc/run': {
        if (event.ignorable !== true) return
        const state = data.state
        if (state === 'finished' || state === 'cancelled' || state === 'failed') this.stopTimers(session.id)
        // The campaign host made this session the writer of the campaign ("start campaign" in a fork
        // or a second session writes a driving run record; a read-only view never gets one, and the
        // loop writes none while such a pause lasts): the fork pause ends, so the campaign's own
        // card shows, a stop is healed and this session counts as the driver (adv round 3 R3-2).
        else if (typeof data.id === 'string' && isCampaignRunId(data.id) && typeof state === 'string' && DRIVING_RUN.has(state as RunState)) this.adopted(session)
        return
      }
      case 'user/message': {
        const text = personText(data)
        if (text !== null) {
          if (this.host.isActive(session)) void this.track(this.onActiveMessage(agent, text))
          else void this.track(this.autoStart.onPersonMessage(agent, text))
          return
        }
        const source = data.source as { kind?: unknown; callId?: unknown } | undefined
        if (source?.kind === 'user-question-reply') {
          if (typeof source.callId === 'string') this.memory.get(session.id)?.asked.delete(source.callId)
          this.questionsChanged(agent)
        }
        return
      }
      case 'tool/call':
        if (data.name === 'ask_user_question' && this.host.isActive(session)) {
          // Refused by the guard while the run waits for a design approval: no question opens (L2-aw1).
          if (this.designWaitRefusal(agent) !== null) return
          const memory = this.memoryOf(session.id)
          memory.askPending = true
          // The call itself is the question (L5-av1): it shows as needing the person whether or not
          // the `userQuestions` projection lists it, until its result arrives.
          const asked = questionOfCall(data.callId, data.arguments)
          if (asked !== null) memory.asked.set(asked.callId, asked)
          this.questionsChanged(agent)
        }
        return
      case 'tool/result': {
        const memory = this.memory.get(session.id)
        if (memory === undefined) return
        const callId = (data.message as { toolCallId?: unknown } | null | undefined)?.toolCallId
        const answered = typeof callId === 'string' && memory.asked.delete(callId)
        if (answered || memory.askPending || memory.questions.length > 0) {
          memory.askPending = false
          this.questionsChanged(agent)
        }
        return
      }
      case 'turn/start': {
        const memory = this.memory.get(session.id)
        if (memory?.held !== null && memory?.held !== undefined && this.deps.now() - Date.parse(memory.held.at) >= STEER_BACKOFF_MS) {
          memory.held = null
          this.reconcileNow(session)
        }
        return
      }
      case 'compaction/end':
        if (this.host.isActive(session)) this.inject(agent, 'compaction')
        return
      case 'goal/change':
        if (!own) this.onGoalChange(agent, data)
        return
      default:
    }
  }

  // ---- tool permission requests (L1-aw1) ------------------------------------------------------------

  /** Keep the newest calls of a session (one map write per call), so a permission card can name the command. */
  private noteCall(session: SessionLike, event: EventLike): void {
    const data = event.data as { callId?: unknown; arguments?: unknown } | undefined
    if (typeof data?.callId !== 'string') return
    let calls = this.calls.get(session.id)
    if (calls === undefined) { calls = new Map(); this.calls.set(session.id, calls) }
    const args = data.arguments
    calls.set(data.callId, typeof args === 'string' && args.length > CALL_ARGS_KEPT ? args.slice(0, CALL_ARGS_KEPT) : args)
    if (calls.size > CALLS_KEPT) calls.delete(calls.keys().next().value as string)
  }

  /**
   * `approval/asked` and `approval/decided` of a session (the tool permission request the chat
   * shows). While one of the root or of an agent of its run is open, the pane must say the person
   * is needed: a Now card, and `waiting_human` while nothing else can proceed. Folded from the
   * live events only: a request does not outlive the process, so a restart starts with none.
   */
  private onPermission(session: SessionLike, event: EventLike): void {
    const data = (event.data ?? {}) as { id?: unknown; toolName?: unknown; callId?: unknown; reason?: unknown }
    if (typeof data.id !== 'string' || data.id === '') return
    const key = `${session.id}:${data.id}`
    if (event.type === 'approval/decided') { this.permissionClosed(key); return }
    const root = this.host.governing(session)
    if (root === undefined || !this.isRoot(root) || !this.host.isActive(root) || this.memory.get(this.permissionRoots.get(key) ?? '')?.permissions.has(key) === true) return
    const run = this.host.liveOf(root).run
    // A finished run still shows a request (L9-aw1: the orchestrator works on after the finish).
    if (run === null || (!OPEN_RUN.has(run.state) && run.state !== 'finished')) return
    const memory = this.memoryOf(root.id)
    const callArgs = typeof data.callId === 'string' ? this.calls.get(session.id)?.get(data.callId) : undefined
    const ask: PermissionAsk = {
      key, session: session.id, child: session.id !== root.id,
      tool: clip(typeof data.toolName === 'string' && data.toolName !== '' ? data.toolName : 'a tool', 60),
      summary: callArgs === undefined ? null : commandSummary(callArgs),
      reason: typeof data.reason === 'string' && data.reason.trim() !== '' ? clip(data.reason, 300) : null,
      at: iso(this.deps.now()), shown: false, timer: null,
    }
    memory.permissions.set(key, ask)
    this.permissionRoots.set(key, root.id)
    // Shown only when it is still open after a moment: an answer by policy or by a reviewer shows nothing.
    ask.timer = this.deps.setTimer(() => {
      ask.timer = null
      if (this.disposed || this.memory.get(root.id) !== memory || memory.permissions.get(key) !== ask) return
      ask.shown = true
      this.reconcileNow(root)
    }, PERMISSION_SHOW_MS)
  }

  /** A permission request was decided, or it can no longer be open: the card goes and the run works again. */
  private permissionClosed(key: string): void {
    const rootId = this.permissionRoots.get(key)
    if (rootId === undefined) return
    this.permissionRoots.delete(key)
    const memory = this.memory.get(rootId)
    const ask = memory?.permissions.get(key)
    if (memory === undefined || ask === undefined) return
    memory.permissions.delete(key)
    if (ask.timer !== null) { this.deps.clearTimer(ask.timer); ask.timer = null }
    if (!ask.shown) return
    const root = this.host.agentOf(rootId)?.session
    if (root !== undefined) this.reconcileNow(root)
  }

  /** Every request a session asked is over (its turn ended, or its agent is gone): none of them can still be answered. */
  private permissionsOver(sessionId: string): void {
    const prefix = `${sessionId}:`
    for (const key of [...this.permissionRoots.keys()]) if (key.startsWith(prefix)) this.permissionClosed(key)
  }

  /** The permission requests the pane shows, oldest first. */
  private shownPermissions(memory: RunMemory): PermissionAsk[] {
    if (memory.permissions.size === 0) return []
    return [...memory.permissions.values()].filter(ask => ask.shown)
  }

  /**
   * Can nothing proceed until the person answers? The root's own request stops its turn. A child's
   * request stops that child; the run waits when every live agent of the run has one open (the
   * root is then waiting for them). With other agents at work the run stays `running` and the card
   * says other tasks keep running.
   */
  private permissionBlocks(session: SessionLike, asks: readonly PermissionAsk[], live: AidlcLive): boolean {
    if (asks.length === 0) return false
    const asking = new Set(asks.map(ask => ask.session))
    const others = (live.team.live ?? []).filter(tag => !asking.has(tag.agentId)).length
    return others === 0 && (asking.has(session.id) || (live.team.live ?? []).length > 0)
  }

  /** Who asks, for the card title: the orchestrator, or the agent by its display name. */
  private askerOf(ask: PermissionAsk, live: AidlcLive): string {
    if (!ask.child) return 'The orchestrator'
    const tag = (live.team.live ?? []).find(entry => entry.agentId === ask.session)
    return tag === undefined ? 'An agent' : `The ${tag.display} agent`
  }

  /** The phase memory of a session's run (see `PhaseMemory`): its settled gates and the phase its run record has. */
  phaseMemory(session: SessionLike): PhaseMemory {
    const phase = this.host.liveOf(session).run?.phase ?? null
    return { settled: this.memoryOf(session.id).settled, floor: phase === 'approval' ? null : phase }
  }

  /** Open questions of the root changed (asked, answered, timed out). */
  private questionsChanged(agent: AgentLike): void {
    this.reconcileNow(agent.session)
  }

  /**
   * The root's turn ended (registry hook; governed sessions only). With every task closed and the
   * full check failing, each such round end counts toward the finish bound (P3-5).
   */
  onTurnEnd(session: SessionLike, agent: AgentLike | undefined, event: EventLike): void {
    // A child whose turn ended has no permission request open any more.
    if (!this.isRoot(session)) { this.calls.delete(session.id); this.later(() => this.permissionsOver(session.id)); return }
    if (agent === undefined) return
    const memory = this.memoryOf(session.id)
    const reason = ((event.data ?? {}) as { reason?: { kind?: string; error?: { message?: string }; reason?: { kind?: string } } }).reason
    const kind = reason?.kind ?? 'completed'
    // The host stopped this turn itself (a kit wait it ignored, P3R4-6): not a person's stop.
    const hostStopped = kind === 'aborted' && memory.hostStop !== null && this.deps.now() - memory.hostStop < 60_000
    memory.hostStop = null
    memory.lastEnd = {
      kind: kind === 'aborted' ? (hostStopped ? 'aborted:host' : `aborted:${reason?.reason?.kind ?? 'unknown'}`) : kind,
      message: kind === 'error' ? (reason?.error?.message ?? 'The model call failed.') : kind === 'max-tokens' ? 'The answer reached the output token limit.' : null,
      at: this.deps.now(),
    }
    // The turn that was told to wait for a design approval is over (H2-04).
    memory.designWait = null
    memory.gateInTurn = false
    // A turn ended while a design is revised from a note (H2-03): after the turn the note started,
    // the approval is on offer again. Only a turn that completed counts as a revision made.
    if (memory.revising.size > 0) {
      let ended = false
      for (const [id, entry] of [...memory.revising]) {
        entry.turns -= 1
        // "Revised" only when the turn that applied the note completed and wrote something (a work-creating call).
        if (entry.turns <= 0) ended = this.endRevising(memory, kind === 'completed' && memory.workCalls > entry.calls, id) || ended
        // The turn that was running when the note arrived ended: the turn the note starts begins here.
        else entry.calls = memory.workCalls
      }
      if (ended) this.later(() => this.reconcileNow(session))
    }
    // A turn ended: whatever was injected before it has been read (see `inject`).
    memory.reminder.fresh = false
    if (memory.reminder.dirty) this.inject(agent, 'change')
    this.countFinishRound(agent, memory)
    // A goal round that ended with words only is steps of the open no-progress window (P3R4-4).
    if (memory.toolCalls === memory.callsAtTurnEnd && memory.stall !== null && kind === 'completed') {
      const view = this.goal.view(agent)
      if (view !== undefined && isRunGoal(view) && view.phase === 'active') {
        memory.toolCalls += WORDS_ONLY_STEPS
        this.count('wordsOnlyRounds')
      }
    }
    memory.callsAtTurnEnd = memory.toolCalls
    // No call of the root is in flight after its turn, so none of its permission requests is open any more.
    this.later(() => this.permissionsOver(session.id))
    this.calls.delete(session.id)
    // No call of the root is in flight after its turn: a question call with no result is over (L5-av1).
    if (memory.asked.size > 0) { memory.asked.clear(); this.later(() => this.reconcileNow(session)) }
    // The no-progress window is judged at a turn end too (its time bound, P3R2-2).
    if (memory.stall !== null) this.later(() => this.checkStall(session))
    // A turn recorded `interrupted` (crash recovery closes an open tail turn this way when a session
    // is loaded; L3-av1) starts no round by itself: a run goal left active and disarmed is healed like
    // any other stop, so the run never stays "running" with nothing driving it.
    if (kind === 'interrupted') this.later(() => this.afterDisarm(agent))
    // A finish that waited for the turn: tried once the root is idle (also on its `agent/status`).
    if (memory.finishDeferred !== null) this.later(() => this.finishWhenIdle(agent))
    // A finish whose full check gave no fresh result is tried again after each round (H2-15).
    else if (memory.finishStale > 0) this.later(() => this.reconcileNow(session))
    // A turn of a finished run made work-creating calls: when the workspace, read again, shows no
    // open work, they were not work on the plan, and the baseline moves past them (P3R3-4).
    if (memory.callsAtFinish !== null && memory.workCalls !== memory.callsAtFinish) {
      const calls = memory.workCalls
      this.later(() => this.settleWorkCalls(agent, calls))
    }
    // P1-2: a settings file a script of this turn changed is flagged at the end of that turn, even
    // when the body does not change yet (the gate modes come from the kit's status, read later). The
    // hub's watcher has re-read the file by then; without one, the next turn end or body change does.
    // After the commit: the card and the run record cannot be appended from inside it.
    if (memory.configKey !== undefined) this.later(() => this.checkConfig(agent))
  }

  /**
   * After a root turn of a finished general run that made work-creating calls: the body is read
   * again, and when it shows no open work (or only work kept in `foreignOpen`) the baseline moves
   * to the calls made up to that turn end.
   * Open work that appears later (another session's plan on the same workspace, a task file added
   * by hand) is then not this session's, whatever it did before (P3R3-4).
   */
  private async settleWorkCalls(agent: AgentLike, calls: number): Promise<void> {
    const session = agent.session
    const memory = this.memory.get(session.id)
    const run = this.host.liveOf(session).run
    if (memory === undefined || memory.callsAtFinish === null || run === null || run.state !== 'finished' || this.agentOf(session) !== agent) { if (memory !== undefined) memory.turnWork = null; return }
    const turn = memory.turnWork
    await this.host.refresh(session)
    const body = this.host.body(session)
    if (this.disposed || body === null || memory.callsAtFinish === null || this.host.liveOf(session).run?.state !== 'finished') { if (memory.turnWork === turn) memory.turnWork = null; return }
    // The body read after the turn is judged with what that turn wrote; later work is not this turn's (H2-16).
    const own = this.ownOpenWork(memory, body)
    if (memory.turnWork === turn) memory.turnWork = null
    // Open work that is all known as not this session work (seen before its work calls) does not hold the baseline.
    const open = openWork(body)
    if (open === null || own) return
    memory.callsAtFinish = Math.max(memory.callsAtFinish, calls)
  }

  /**
   * A work-creating call of the root in a finished run (H2-16): the first one of a turn takes the
   * work that is open at that moment as the base (it was there before this turn wrote anything, so
   * it is not this turn's), and each call adds what it may have written: the task an
   * `aidlc_task_write` names (a new task when it names none), any task or plan for a delegation or
   * a shell command that names tasks or plans, and the path a file tool writes.
   */
  private noteWork(session: SessionLike, memory: RunMemory, name: string, args: unknown): void {
    let turn = memory.turnWork
    if (turn === null) {
      turn = { base: new Set(openWork(this.host.body(session)) ?? []), ids: new Set(), anyTask: false, anyPlan: false, paths: [] }
      memory.turnWork = turn
      for (const key of turn.base) if (!memory.ownOpen.has(key)) memory.foreignOpen.add(key)
    }
    let parsed: unknown = args
    if (typeof args === 'string') { try { parsed = JSON.parse(args) } catch { parsed = null } }
    const input = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
    if (name === 'aidlc_task_write' || name === 'aidlc_handoff') {
      // The tool takes the id as a number or as a string of digits (agents/tools.ts `taskId`).
      const id = writtenTaskId(input.id) ?? writtenTaskId(input.task)
      if (id === null) turn.anyTask = true
      else turn.ids.add(id)
      return
    }
    if (WORK_DELEGATION_TOOLS.has(name)) { turn.anyTask = true; turn.anyPlan = true; return }
    const text = typeof args === 'string' ? args : JSON.stringify(input)
    if (SHELL_TOOLS.has(name) || name === 'apply_patch') {
      // A command is read by its words: one that names tasks or plans may have written any of them.
      if (/\btasks?\b/iu.test(text)) turn.anyTask = true
      if (/\bplans?\b/iu.test(text)) turn.anyPlan = true
      return
    }
    for (const key of ['file_path', 'path', 'filename', 'file', 'target']) {
      const value = input[key]
      if (typeof value === 'string' && value !== '' && turn.paths.length < 64) turn.paths.push(value.replace(/\\/gu, '/').toLowerCase())
    }
  }

  /**
   * The campaign host made this session the writer of its campaign run (a take-over in a fork or a
   * second session; adversarial round 3 R3-2): the pause of a session that only showed the campaign
   * ends here. That is a fork or other-driver pause, and also any other pause (person, error,
   * limit: a fork made after the original was paused inherits it) of a session the campaign host
   * held as a view; the loop itself writes no driving record while such a session is paused.
   */
  private adopted(session: SessionLike): void {
    const memory = this.memory.get(session.id)
    if (memory === undefined) return
    const view = viewPause(memory.paused) || memory.viewSeen || isCampaignView(this.host, session)
    memory.viewSeen = false
    if (!view || memory.paused === null) return
    memory.paused = null
    memory.heal.at = []
    this.count('campaignAdopted')
    this.host.rebuild(session)
  }

  /**
   * Does this session only show a campaign another session writes (a fork, a second session on
   * the run)? True for a campaign run when the loop paused it as a fork or a second driver, or when
   * the campaign host holds the session as a view (`isCampaignView`: a fork made after the original
   * was paused inherits a person, error or limit pause, so the pause reason alone does not say it).
   * Such a session is never driven by Resume: the person says "start campaign" there, the campaign
   * host checks who writes and takes the campaign over, and its run record ends the pause (`adopted`).
   */
  campaignView(session: SessionLike): boolean {
    if (!isCampaignRun(this.host.liveOf(session).run)) return false
    const memory = this.memory.get(session.id)
    const held = isCampaignView(this.host, session)
    if (held && memory !== undefined) memory.viewSeen = true
    return held || viewPause(memory?.paused ?? null)
  }

  /** `agent/status` idle of a root: a finish that waited for its turn runs now (L1-av1). */
  onIdle(agent: AgentLike): void {
    if (this.disposed || !this.isRoot(agent.session)) return
    if ((this.memory.get(agent.session.id)?.finishDeferred ?? null) === null) return
    this.later(() => this.finishWhenIdle(agent))
  }

  private finishWhenIdle(agent: AgentLike): void {
    const memory = this.memory.get(agent.session.id)
    if (memory === undefined || memory.finishDeferred === null || this.agentOf(agent.session) !== agent) return
    // A pause made while the finish waited (Pause, /aidlc pause, the orchestrator's own block, the
    // limit, an error) wins: no check, no completion. Resuming tries the finish again (`clearPause`
    // resets the finish key).
    if (this.pausedRun(agent.session, memory)) { memory.finishDeferred = null; return }
    if (!this.idleAgent(agent)) return
    const { byModel } = memory.finishDeferred
    memory.finishDeferred = null
    void this.track(this.finish(agent, byModel))
  }

  /** The run is paused (the loop's memory or the run record): a finish the loop starts itself never runs then. */
  private pausedRun(session: SessionLike, memory: RunMemory): boolean {
    return memory.paused !== null || this.host.liveOf(session).run?.state === 'paused'
  }

  /** The settings check outside a reconcile (a root turn end): the same rule as `watchOutside`. */
  private checkConfig(agent: AgentLike): void {
    const session = agent.session
    const memory = this.memory.get(session.id)
    if (memory === undefined || this.agentOf(session) !== agent || !this.host.isActive(session)) return
    const body = this.host.body(session)
    if (body === null) return
    if (this.configOutside(session, memory, this.host.rootOf(session), body)) this.host.rebuild(session)
  }

  /** P3-5: a round ended with the plan finished and the same failing full check; 3 of them pause the run. */
  private countFinishRound(agent: AgentLike, memory: RunMemory): void {
    const session = agent.session
    const run = this.host.liveOf(session).run
    if (!this.host.isActive(session) || run === null || !DRIVING_RUN.has(run.state) || memory.paused !== null) return
    const body = this.host.body(session)
    if (body === null || !planFinished(body) || !body.kit.ok || body.health.check.result !== 'failed') { memory.finishFails = null; return }
    // Only a verdict the loop's own finish check gave on this very state counts.
    const key = finishKeyOf(body)
    const failing = finishGate(body)
    if (failing === null || memory.finishKey !== key || memory.finishing) return
    memory.finishFails = memory.finishFails?.key === key ? { key, count: memory.finishFails.count + 1 } : { key, count: 1 }
    if (failing.person || memory.finishFails.count >= GATE_ATTEMPTS) this.later(() => this.pauseFinishLoop(agent, failing))
  }

  /** `agent/error` (the driver disarms on it). */
  onAgentError(agent: AgentLike, error: unknown): void {
    if (!this.isRoot(agent.session)) return
    this.memoryOf(agent.session.id).lastEnd = { kind: 'error', message: clip(errorText(error ?? 'The agent failed.'), 400), at: this.deps.now() }
  }

  /** `agent/disposed`: the session's memory goes (P3-10); a reopened session gets it back from its records and its goal. */
  onAgentDisposed(agent: AgentLike): void {
    const id = agent.session.id
    const current = this.host.agentOf(id)
    if (current !== undefined && current !== agent) return
    // The auto-start memory and the person's switch go too; a reopened session reads its log again.
    this.autoStart.drop(id)
    // Its permission requests can no longer be answered, and its calls are not needed.
    this.later(() => this.permissionsOver(id))
    this.calls.delete(id)
    const memory = this.memory.get(id)
    if (memory === undefined) return
    this.stopTimers(id)
    for (const [key, ask] of memory.permissions) {
      this.permissionRoots.delete(key)
      if (ask.timer !== null) { this.deps.clearTimer(ask.timer); ask.timer = null }
    }
    this.dropDecided(memory)
    this.memory.delete(id)
    this.reconciling.delete(id)
    const root = memory.root
    if (root !== null && ![...this.memory.values()].some(other => other.root === root)) this.roots.delete(root)
  }

  /**
   * A question node of a kit run (kind `question` with a run): the Now card says "Answer in chat",
   * and the person's next message is the answer. The kit's own human command records it (an agent
   * cannot: the kit's guard denies human commands to agents). Three traces: the card, the kit's
   * record, a run record (P1-4).
   */
  private async answerKitQuestion(agent: AgentLike, text: string): Promise<void> {
    const session = agent.session
    // Only while that question is the Now card (no orchestrator question or earlier approval shown first).
    const approval = humanApprovals(this.host.body(session))[0]
    if (this.memoryOf(session.id).questions.length > 0 || approval === undefined || approval.kind !== 'question' || approval.run === null || text.trim() === '') return
    const options = approval.options
    const typed = text.trim()
    const choice = options.find(option => option.toLowerCase() === typed.toLowerCase()) ?? clip(typed, 2000)
    const root = this.host.rootOf(session)
    this.recordByPane(root, [approval.id])
    const outcome = await this.host.kit(root, { kind: 'run-answer', run: approval.run, ...approval.node === null ? {} : { node: approval.node }, choice })
    if (!outcome.ok) { this.forgetPane(root, [approval.id]); this.host.logger.warn(`loop: the answer could not be recorded: ${outcome.reason.message}`); return }
    this.host.card(session, TRANSCRIPT.answeredInChat(approval, this.deps.now()), 'Answered in chat')
    this.traceRecord(session, approvalTraceNote(`Question ${approval.node ?? ''}`, 'chat'))
    this.host.nonces.drop(approval.id, root)
    this.rebuildRoot(root)
    await this.host.refresh(session)
  }

  // ---- goal reactions -----------------------------------------------------------------------------

  /** A goal change the loop did not make (the round driver, the model, the campaign host, a person). */
  private onGoalChange(agent: AgentLike, data: Record<string, unknown>): void {
    const session = agent.session
    if (!this.host.isActive(session)) return
    const live = this.host.liveOf(session)
    if (live.run === null || !OPEN_RUN.has(live.run.state)) return
    const operation = data.operation
    if (operation === 'clear') { this.goalCleared(agent); return }
    const goal = data.goal as { objective?: string; phase?: string; blockedReason?: { code?: string; message?: string } } | undefined
    if (goal === undefined || goal.objective === undefined) return
    if (!isRunGoal({ objective: goal.objective } as GoalViewLike)) return
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    const paused = memory.paused !== null || live.run.state === 'paused'
    if (operation === 'resume') { this.chatResumed(agent); return }
    if (operation === 'complete') { void this.track(this.finish(agent, true)); return }
    if (operation === 'block') {
      const code = goal.blockedReason?.code ?? ''
      const message = goal.blockedReason?.message ?? ''
      if (code === GATE_BLOCK || code === KIT_BLOCK || ENGINE_OWNED_BLOCKS.has(code)) return
      if (code === DRIVER_LIMIT_BLOCK) { if (!paused) this.atLimit(agent); return }
      if (DRIVER_FAILURE_BLOCKS.has(code)) { if (!paused) this.heal(agent, message || 'A goal round could not start.', false); return }
      memory.paused = { reason: 'blocked', at, error: message, card: blockedCard(at, message || 'The orchestrator reported a blocker.') }
      memory.finishDeferred = null
      // The model's own words never stand as a run record note by themselves (R3-1).
      this.pauseRecord(session, sourcedNote('blocker', message || 'The orchestrator reported a blocker.'), RUN_CODE.blocked)
      this.host.rebuild(session)
      return
    }
    if (operation === 'pause' && !paused) {
      // The round driver pauses a goal whose round a person aborted (or a person paused it in the chat).
      memory.paused = { reason: 'person', at, error: null, card: personPauseCard(at) }
      memory.finishDeferred = null
      this.pauseRecord(session, PERSON_NOTE, RUN_CODE.person)
      this.host.rebuild(session)
    }
  }

  /**
   * The person cleared the run's goal in the chat (`/goal clear`, P3-2): a person's stop. The run
   * pauses with its own card; nothing creates a goal again until a person resumes the run (the
   * restart path leaves a paused run as it is).
   */
  private goalCleared(agent: AgentLike): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const run = this.host.liveOf(session).run
    // A paused run stays as it is (Resume creates the goal again); a run still waiting for its
    // request had no goal of its own, so what was cleared was someone else's.
    if (run === null || run.state === 'paused' || memory.paused !== null || memory.waitingForRequest) return
    const now = this.deps.now()
    const at = iso(now)
    memory.paused = { reason: 'cleared', at, error: null, card: clearedPauseCard(at) }
    this.stopTimers(session.id)
    this.pauseRecord(session, CLEARED_NOTE, RUN_CODE.cleared)
    this.host.card(session, TRANSCRIPT.cleared(now), 'AIDLC run paused')
    this.host.rebuild(session)
  }

  /**
   * A resume of the run's goal the loop did not make (the main chat's "Resume goal", `/goal resume`,
   * P3-2): a person's resume of a paused run, with the bookkeeping of the resume route. A run that
   * is not paused needs nothing (the campaign host resumes its own goal after an engine stage).
   * Another live session driving the same run gets the goal paused again (S2-2).
   */
  private chatResumed(agent: AgentLike): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const run = this.host.liveOf(session).run
    // Not paused: nothing to adopt, but a run waiting for the kit keeps its goal blocked (L4-av1).
    if (run === null || (memory.paused === null && run.state !== 'paused')) { this.holdForKit(agent); return }
    // A session that only shows a campaign never drives it by a resume (R3-3): "start campaign" does.
    if (this.campaignView(session) || this.otherDriver(session, run.id)) {
      this.ownGoal(() => this.goal.pause(agent))
      return
    }
    this.clearPause(session, memory)
    const body = this.host.body(session)
    const gateOpen = this.holding(memory, run, body).length > 0 || memory.questions.length > 0
    this.host.append(session, 'plugin:aidlc/run', {
      id: run.id, kind: run.kind, state: gateOpen ? 'waiting_human' : 'running', phase: gateOpen ? this.gatePhase(session, run, body) : this.phaseAfterGate(session, run, body),
      goal: this.goal.view(agent)?.id ?? null, note: `Resumed from the chat${this.kitProblem(session) === null ? '' : ', waiting for the AIDLC kit'}`,
    })
    this.inject(agent, 'resume')
    // A run waiting for the kit gets its goal blocked again here (waitForKit).
    this.reconcileNow(session)
  }

  /** A person resumes the run: every pause, hold and count starts again (the resume route, the chat). */
  clearPause(session: SessionLike, memory: RunMemory): void {
    memory.paused = null
    memory.held = null
    memory.heal.at = []
    memory.finishKey = null
    memory.finishByModel = false
    memory.finishFails = null
    memory.finishStale = 0
    memory.finishDeferred = null
    memory.outside = null
    memory.stall = null
    memory.campaignCompletes = 0
    memory.campaignHold = null
    memory.gatesPassed.clear()
    memory.viewSeen = false
    memory.designWait = null
    // A resume ends a revision that was under way: the approval is on offer again.
    this.endRevising(memory, false)
    // The turn end that led to the pause (a person's stop, a turn the pause cancelled) is not the cause of a later disarm.
    memory.lastEnd = null
    // Three more failed attempts of a gate are needed before the run pauses again.
    this.resetGateCount(session)
  }

  /** `goal/activation-changed`: a disarm the loop did not make is judged after its cause landed (A.3 step 6, P3-1). */
  onActivation(sessionId: string, activation: string | undefined): void {
    if (this.disposed || activation !== 'disarmed') return
    const agent = this.host.agentOf(sessionId)
    if (agent === undefined || !this.isRoot(agent.session)) return
    // The cause (a turn end or an agent error) lands in the same tick, after the driver's disarm.
    this.later(() => this.afterDisarm(agent))
  }

  /**
   * A run goal left active and disarmed while the run drives (P3-1): a model error or max-tokens is
   * healed; a person's abort pauses the run (never re-armed on its own); a disposal belongs to the
   * restart path; any other stop (a failed durability flush, a driver failure, a parent abort, no
   * recent cause) is healed with the same backoff, so the run never stays "running" with nothing
   * driving it. A disarm before the restart path finished with this agent is the restart's.
   */
  private afterDisarm(agent: AgentLike): void {
    const session = agent.session
    if (!this.host.isActive(session) || !this.ready.has(agent)) return
    const live = this.host.liveOf(session)
    const memory = this.memoryOf(session.id)
    if (live.run === null || !HEALABLE_RUN.has(live.run.state) || memory.paused !== null || memory.waitingForRequest) return
    const view = this.goal.view(agent)
    if (view === undefined || !isRunGoal(view) || view.phase !== 'active' || view.activation !== 'disarmed') return
    const last = memory.lastEnd
    const cause = last !== null && this.deps.now() - last.at <= CAUSE_WINDOW_MS ? last : null
    if (cause?.kind === 'aborted:disposed') return
    if (cause?.kind === 'aborted:user') { this.personStopped(agent); return }
    if (cause?.kind === 'error' || cause?.kind === 'max-tokens') { this.heal(agent, cause.message ?? 'The model call failed.'); return }
    this.heal(agent, DRIVER_STOPPED, false)
  }

  /** A person stopped a turn while the run drove: the run pauses with Resume (A.3 step 6, P3-1). */
  private personStopped(agent: AgentLike): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    memory.paused = { reason: 'person', at, error: null, card: personPauseCard(at) }
    memory.finishDeferred = null
    this.pauseRecord(session, PERSON_NOTE, RUN_CODE.person)
    this.host.rebuild(session)
  }

  /** Re-arm with backoff, at most 3 times an hour; then pause with the error (and Continue when continuable). */
  heal(agent: AgentLike, error: string, model = true): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    if (memory.heal.scheduled) return
    const now = this.deps.now()
    memory.heal.at = memory.heal.at.filter(at => now - at < HOUR)
    if (memory.heal.at.length >= HEAL_PER_HOUR) { this.pauseForError(agent, error); return }
    const attempt = memory.heal.at.length
    memory.heal.at.push(now)
    memory.heal.scheduled = true
    this.count('selfHealScheduled')
    memory.heal.timer = this.deps.setTimer(() => {
      memory.heal.scheduled = false
      memory.heal.timer = null
      if (this.disposed) return
      const live = this.host.liveOf(session)
      if (live.run === null || !HEALABLE_RUN.has(live.run.state) || memory.paused !== null) return
      const view = this.goal.view(agent)
      if (view === undefined || !isRunGoal(view)) return
      // A person stopped a turn after this heal was scheduled (Escape during the backoff): their stop
      // stands, the goal is not armed again and the run pauses with Resume (adv 3 r2 P3R2-4).
      const end = memory.lastEnd
      if (end !== null && end.kind === 'aborted:user' && end.at >= now) { this.personStopped(agent); return }
      const healable = (view.phase === 'active' && view.activation === 'disarmed') || (view.phase === 'blocked' && DRIVER_FAILURE_BLOCKS.has(view.blockedReason?.code ?? ''))
      if (!healable) return
      const result = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
      if (!result.ok) { if (result.code === 'limit') this.pauseForLimit(agent); else this.pauseForError(agent, `${error} ${result.message}`); return }
      // The run waits for the kit (the goal class blocked the resumed goal): the kit's return resumes it.
      if (kitHeld(result.view)) return
      this.count('selfHeals')
      this.host.card(session, TRANSCRIPT.selfHealed(attempt + 1, HEAL_PER_HOUR, model), 'AIDLC continued after an error')
      this.inject(agent, 'resume')
    }, HEAL_BACKOFF_MS[Math.min(attempt, HEAL_BACKOFF_MS.length - 1)]!)
  }

  pauseForError(agent: AgentLike, error: string): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    memory.paused = { reason: 'error', at, error: clip(error, 400), card: null }
    memory.finishDeferred = null
    // Provider and service text never stands as a run record note by itself (R3-1).
    this.pauseRecord(session, sourcedNote('error', error), RUN_CODE.error)
    this.host.rebuild(session)
  }

  /** The goal reached its cap: raised within the limit and resumed, or paused at the limit. Never while the run is paused. */
  atLimit(agent: AgentLike): void {
    const run = this.host.liveOf(agent.session).run
    if (this.memoryOf(agent.session.id).paused !== null || run === null || run.state === 'paused') return
    const result = this.ownGoal(() => this.goal.resume(agent, this.limitOf(agent.session.id)))
    if (!result.ok && result.code === 'limit') this.pauseForLimit(agent)
    else if (!result.ok) this.pauseForError(agent, result.message)
  }

  pauseForLimit(agent: AgentLike): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    const limit = this.limitOf(session.id)
    memory.paused = { reason: 'limit', at, error: null, card: limitCard(at, limit) }
    memory.finishDeferred = null
    this.pauseRecord(session, limitNote(limit), RUN_CODE.limit(limit))
    this.host.rebuild(session)
  }

  // ---- the kit wait (L4-av1) ----------------------------------------------------------------------

  /**
   * The kit problem this session's run waits on: every kit that is not ok (the core's problem card:
   * not found, Python missing or too old, stopped responding), for a root under AIDLC whose run is
   * general or not started yet. A campaign run is left to the campaign host. Null when there is
   * nothing to wait for.
   */
  kitProblem(session: SessionLike): KitWait | null {
    if (!this.isRoot(session) || !this.host.isActive(session)) return null
    const run = this.host.liveOf(session).run
    if (run !== null && campaignRun(run) && OPEN_RUN.has(run.state)) return null
    return kitWaitOf(this.host.body(session))
  }

  /** The block the run's goal keeps while the run waits for the kit (the goal class applies it), or null. */
  private kitHold(agent: AgentLike): GoalBlock | null {
    const kit = this.kitProblem(agent.session)
    return kit === null ? null : { code: KIT_BLOCK, message: clip(`${KIT_WAIT_NOTE}: ${kit.problem}`, 400) }
  }

  /**
   * The kit wait began inside a running turn and the root took KIT_WAIT_STEPS more steps (the
   * reminder said to stop): the host stops that turn (P3R4-6). The kit card and the wait stay; the
   * goal stays held for the kit and goes on once the kit is back. The `aborted` end of the stopped
   * turn is the host's, never read as a person's stop.
   */
  private stopForKit(session: SessionLike): void {
    const agent = this.agentOf(session)
    const memory = this.memory.get(session.id)
    const wait = memory?.kitWait ?? null
    if (agent === undefined || memory === undefined || wait === null || wait.stopped || memory.paused !== null || this.idleAgent(agent)) return
    wait.stopped = true
    this.count('kitWaitStops')
    this.stopTurn(agent, memory, 'the kit wait')
  }

  /**
   * The host stops the root's live turn (what the person's Stop does, with the inbox kept): the
   * `aborted` end that follows is the host's (`hostStop`), never read as a person's stop.
   */
  private stopTurn(agent: AgentLike, memory: RunMemory, why: string): void {
    memory.hostStop = this.deps.now()
    try {
      const cancel = (agent as Any).cancel
      if (typeof cancel === 'function') { cancel.call(agent, { kind: 'user' }, { keepInbox: true }); return }
    } catch (error) {
      this.host.logger.warn(`loop: the turn could not be stopped for ${why}: ${errorText(error)}`)
    }
    memory.hostStop = null
  }

  /**
   * The root was told inside its turn that the run waits for a design approval and took
   * DESIGN_WAIT_STEPS more steps (H2-04; the kit wait has the same bound): the host stops that
   * turn. The goal stays blocked for the gate and the approval card stays; the approval resumes
   * the run.
   */
  private stopForDesignWait(session: SessionLike): void {
    const agent = this.agentOf(session)
    const memory = this.memory.get(session.id)
    const wait = memory?.designWait ?? null
    if (agent === undefined || memory === undefined || wait === null || wait.stopped || memory.paused !== null || this.idleAgent(agent)) return
    // Still waiting: the approval is open and the goal is held for it.
    const run = this.host.liveOf(session).run
    const view = this.goal.view(agent)
    const open = run !== null && this.holding(memory, run, this.host.body(session)).some(entry => entry.id === wait.id)
    if (!open || view === undefined || view.phase !== 'blocked' || view.blockedReason?.code !== GATE_BLOCK) { memory.designWait = null; return }
    wait.stopped = true
    this.count('designWaitStops')
    this.stopTurn(agent, memory, 'the design wait')
  }

  /** Block an active run goal while the run waits for the kit (also after a resume the loop did not make, such as the chat's). */
  private holdForKit(agent: AgentLike): void {
    const hold = this.kitHold(agent)
    if (hold === null) return
    const view = this.goal.view(agent)
    if (view !== undefined && isRunGoal(view) && view.phase === 'active') this.ownGoal(() => this.goal.block(agent, hold))
  }

  /**
   * The kit is not ok: not found, Python missing or too old, or the kit stopped answering (L4-av1,
   * mockup 9.3 "Waiting for the AIDLC kit"): no new rounds until it is back. The run goal is blocked with `aidlc-kit` (a round in
   * flight finishes its turn), the reminder says so at once, also inside a running turn (an injected
   * context reaches the turn's next step, so the orchestrator stops there instead of looking for the
   * kit), and one run record notes the wait. The person's own messages are answered as usual: a
   * blocked goal only stops the goal's rounds. A paused run stays paused; the wait is remembered.
   */
  private waitForKit(agent: AgentLike, memory: RunMemory, kit: KitWait, paused: boolean): void {
    const session = agent.session
    // One wait until the kit is back, however its reason moves meanwhile (a timeout that opens the
    // circuit, a setting fixed to a kit that then times out): one run record, one count. The
    // reminder follows the reason (its change key is its text).
    // A wait that begins while the root's turn runs is bounded: KIT_WAIT_STEPS more steps, then the host stops the turn (P3R4-6).
    if (memory.kitWait === null) memory.kitWait = { code: kit.code, since: iso(this.deps.now()), noted: false, reads: 0, calls: this.idleAgent(agent) ? null : memory.toolCalls, stopped: false }
    else memory.kitWait.code = kit.code
    // A paused run reads nothing by itself; a kit the person must fix (not found, Python) is read on Retry.
    if (paused || kit.kind !== 'stopped') this.stopKitRetry(memory)
    if (paused) return
    if (kit.kind === 'stopped') this.armKitRetry(session, memory)
    this.holdForKit(agent)
    if (!memory.kitWait.noted) {
      memory.kitWait.noted = true
      const run = this.host.liveOf(session).run
      if (run !== null) this.appendRun(session, run.state, KIT_WAIT_NOTE)
      this.count('kitWaits')
    }
    if (this.reminderNow(session).key !== memory.reminder.key) this.inject(agent, 'change')
  }

  /**
   * The kit is back (the person's Retry, a fixed setting): a goal the wait blocked is resumed, one
   * run record notes it and the reminder gives the run state again. A paused run stays paused (its
   * Resume resumes the goal). True when the run paused instead (the limit, an error).
   */
  private kitBack(agent: AgentLike, memory: RunMemory, paused: boolean): boolean {
    const session = agent.session
    memory.kitWait = null
    this.stopKitRetry(memory)
    if (paused) return false
    const view = this.goal.view(agent)
    if (view !== undefined && isRunGoal(view) && kitHeld(view)) {
      const resumed = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
      if (!resumed.ok) {
        if (resumed.code === 'limit') this.pauseForLimit(agent)
        else this.pauseForError(agent, resumed.message)
        return true
      }
    }
    const run = this.host.liveOf(session).run
    if (run !== null) this.appendRun(session, run.state, KIT_BACK_NOTE)
    this.count('kitBacks')
    this.inject(agent, 'resume')
    return false
  }

  /**
   * The run waits for a kit that stopped answering and nothing else would ask it again once the
   * root is idle (adversarial round 3 P3R3-3: the one read at the turn end was refused by the open
   * circuit, and the run stayed blocked for good although the kit answered a minute later). One
   * timer per wait: when it fires the workspace hub reads the kit again (`status` and `resume`, and
   * the gates are marked for their check), and a kit that answers gives a new body, which resumes
   * the goal through `kitBack`. A kit that stays down gets the next read later (65 s, 2 min, then
   * every 10 min) and no run record. Stopped by `kitBack`, a pause, the end of the run, a disposed
   * agent and the loop's disposal.
   */
  private armKitRetry(session: SessionLike, memory: RunMemory): void {
    if (memory.kitRetry !== null || memory.kitWait === null || this.disposed) return
    const wait = memory.kitWait
    const delay = KIT_RETRY_MS[Math.min(wait.reads, KIT_RETRY_MS.length - 1)]!
    memory.kitRetry = this.deps.setTimer(() => {
      memory.kitRetry = null
      if (this.disposed || this.memory.get(session.id) !== memory || memory.kitWait !== wait) return
      const run = this.host.liveOf(session).run
      if (run === null || !OPEN_RUN.has(run.state) || run.state === 'paused' || memory.paused !== null || this.agentOf(session) === undefined) return
      wait.reads += 1
      this.count('kitRetryReads')
      void this.track(this.host.refresh(session).then(() => {
        // Still down (a kit that is back cleared the wait in `kitBack`): the next read is armed.
        if (memory.kitWait !== wait || this.memory.get(session.id) !== memory) return
        const kit = this.kitProblem(session)
        if (kit !== null && kit.kind === 'stopped' && !this.pausedRun(session, memory)) this.armKitRetry(session, memory)
      }))
    }, delay)
  }

  private stopKitRetry(memory: RunMemory): void {
    if (memory.kitRetry === null) return
    this.deps.clearTimer(memory.kitRetry)
    memory.kitRetry = null
  }

  // ---- the body changed -------------------------------------------------------------------------

  private readonly reconciling = new Set<string>()

  /** Registry hook: a new body was published for a session (handled after the current commit, once per burst). */
  onBodyChanged(session: SessionLike, _body: AidlcBody): void {
    if (this.disposed || !this.isRoot(session) || this.reconciling.has(session.id)) return
    this.reconciling.add(session.id)
    this.later(() => {
      this.reconciling.delete(session.id)
      this.reconcileNow(session)
    })
  }

  reconcileNow(session: SessionLike): void {
    const body = this.host.body(session)
    if (body !== null) this.reconcile(session, body)
    else this.host.rebuild(session)
  }

  private reconcile(session: SessionLike, body: AidlcBody): void {
    const host = this.host
    const agent = this.agentOf(session)
    if (agent === undefined || !host.isActive(session)) return
    const memory = this.memoryOf(session.id)
    const root = host.rootOf(session)
    memory.root = workspaceKey(root)
    let rebuild = this.trackApprovals(session, memory, root, body)
    const questions = this.openQuestions(session, memory)
    const questionKey = questions.map(q => q.callId).join(',')
    if (questionKey !== memory.questions.map(q => q.callId).join(',')) { memory.questions = questions; rebuild = true }
    const permissionKey = this.shownPermissions(memory).map(ask => ask.key).join(',')
    if (permissionKey !== memory.permissionsSeen) { memory.permissionsSeen = permissionKey; rebuild = true }
    noteSettled(memory.settled, body)
    const before = memory.prevBody
    memory.prevBody = body
    if (this.watchOutside(agent, memory, root, before, body)) rebuild = true
    const live = host.liveOf(session)
    const run = live.run
    if (run !== null) this.noteClosed(memory, run.id, body)
    if (run === null || !OPEN_RUN.has(run.state)) {
      if (run !== null && run.state === 'finished' && run.kind === 'general') {
        // Work this session did after the finish (a task created or opened again, a new plan file):
        // the run continues and the Done card gives way to the working state (L1-av1).
        // Only open work that appeared after a work-creating call of this session is its own: what
        // was open while it had made none (the plan of another session, a task file added by hand)
        // never reopens the run, whatever this session does later (P3R3-4).
        if (this.ownOpenWork(memory, body) && this.workedSinceFinish(memory) && !campaignPending(live)) { this.reopen(agent, memory, body); return }
        // The done card is rebuilt from the current body on every snapshot: a body that gives another
        // card than the one shown (stats, detail, a later check) rebuilds once.
        if (this.doneJson(run, body, live, memory) !== memory.doneShown) rebuild = true
      }
      if (rebuild) host.rebuild(session)
      return
    }
    // The cap follows the plan's size (never lowered, never above the limit).
    const tasks = (body.tasks ?? []).length
    if (tasks > (before?.tasks ?? []).length) this.ownGoal(() => this.goal.sizeTo(agent, tasks, this.limitOf(session.id)))
    const closedNow = closedTasks(before, body).length > 0
    // The stop guard's hold ends with its reason (P3-9).
    if (memory.held !== null && heldResolved(body, memory.held.task)) { memory.held = null; rebuild = true }
    // A paused run (a person, an error, the limit, a restart, a fork, or the campaign host's
    // toolchain stop) is left as it is until someone resumes it.
    const paused = memory.paused !== null || run.state === 'paused'
    // A paused run revises nothing: the approval is on offer again (H2-03).
    if (paused && this.endRevising(memory, false)) rebuild = true
    // The kit is not ok (not found, Python missing or too old, stopped responding): the run waits
    // (no gate counts, no finish, no close-out check, no gate release) until it is back (L4-av1).
    if (!campaignRun(run)) {
      const kit = kitWaitOf(body)
      if (kit !== null) {
        memory.stall = null
        this.waitForKit(agent, memory, kit, paused)
        if (rebuild) host.rebuild(session)
        return
      }
      const view = this.goal.view(agent)
      if (memory.kitWait !== null || (view !== undefined && kitHeld(view))) {
        if (this.kitBack(agent, memory, paused)) return
      }
    }
    if (!paused) this.countGateFailures(agent, memory, body, live)
    if (!paused && memory.paused === null) this.humanGates(agent, memory, body, live)
    this.trackStall(session, memory, body)
    if (!planFinished(body)) memory.finishFails = null
    // The finish is tried again when a task, the full check's verdict or the kit's health changes
    // (the check's own time is not part of the key, so the loop's own check does not start a check loop).
    // A campaign run is never finished on its kit tasks and plan alone (N10): the engine must have nothing left.
    let finishing = false
    if (!paused && memory.paused === null && planFinished(body) && !memory.finishing && (!campaignRun(run) || campaignSettled(body))) {
      const key = finishKeyOf(body)
      if (memory.finishKey !== key) {
        finishing = true
        if (this.idleAgent(agent)) { memory.finishKey = key; void this.track(this.finish(agent, false)) }
        // The root's turn is still running tool calls: the finish waits until it is idle (L1-av1).
        else memory.finishDeferred = { byModel: memory.finishDeferred?.byModel ?? false }
      }
    }
    // A task closed: its full check (A.3 "a full check runs at task close-out"), unless the finish
    // starting now runs that same full check (one full check at the finish, MASTER-PLAN D).
    if (closedNow && !finishing) void this.track(host.check(root))
    // The state reminder: changed now, injected at once while the root is idle, else at its turn end.
    const reminder = this.reminderNow(session)
    if (reminder.text !== '' && reminder.key !== memory.reminder.key && !paused) {
      memory.reminder.dirty = true
      if (this.idleAgent(agent)) this.inject(agent, 'change')
    }
    if (rebuild) host.rebuild(session)
  }

  /**
   * The root's open questions: what the `userQuestions` projection lists, plus every
   * `ask_user_question` call of the root that has no result yet and is not listed there (L5-av1: the
   * question card and the goal block must not depend on the projection folding the call).
   */
  private openQuestions(session: SessionLike, memory: RunMemory): readonly OpenQuestion[] {
    const listed = this.deps.ports.questions(session)
    if (memory.asked.size === 0) return listed
    const ids = new Set(listed.map(question => question.callId))
    const own = [...memory.asked.values()].filter(question => !ids.has(question.callId))
    return own.length === 0 ? listed : [...listed, ...own]
  }

  // ---- no progress (P3R2-2 before a plan exists, P3R3-5 with tasks) ----------------------------------

  /**
   * Two windows over a general run that is running (not paused, not waiting for a person, the kit
   * or a request). Before the plan has a task (`plan`): it starts again whenever `progressKeyOf`
   * changes (a requirement, a plan file, a task, an approval, an agent that ended done). With open
   * tasks and no approval or question open (`tasks`, the wider one): whenever `taskProgressKeyOf`
   * changes (a task status, a ticked item, a handoff, a review, a gate verdict, an agent that ended
   * done). An agent that only started, failed or was stopped is not progress, so short agents do
   * not restart a window. Both start again when the person speaks and when the run is resumed.
   */
  private trackStall(session: SessionLike, memory: RunMemory, body: AidlcBody): void {
    const live = this.host.liveOf(session)
    const run = live.run
    // A campaign stage the root drives itself (inventory, design, integration) with the goal not held
    // by the engine has its own window (P3R4-5); the engine's own stage has the engine's bounds.
    const agent = this.agentOf(session)
    const view = agent === undefined ? undefined : this.goal.view(agent)
    const stage = body.campaign?.stage ?? null
    const campaign = run !== null && campaignRun(run) && stage !== null && ROOT_STAGES.has(stage)
      && !engineOwned(view)
    // A permission request waiting for the person is not a run with no progress (L1-aw1). A run held
    // by the stop guard is bounded too (P3R4-6), and so is a run that waits for a person on one
    // task while its goal is active and the root works on the others (H2-04).
    const gated = view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK
    const working = run !== null && (run.state === 'running' || run.state === 'held' || (run.state === 'waiting_human' && view !== undefined && view.phase === 'active'))
    const applies = run !== null && (!campaignRun(run) || campaign) && working && memory.paused === null && !memory.waitingForRequest && body.kit.ok && this.shownPermissions(memory).length === 0
    const reason = applies && !campaign ? noNextReason(body) : 'unknown'
    // Waiting for a person only when the run really waits: a question (the root's turn hangs on it),
    // or an approval the goal is blocked for. An open approval beside work that goes on is no wait.
    const waiting = memory.questions.length > 0 || (gated && this.holding(memory, run, body).length > 0)
    const mode = !applies ? null
      : campaign ? (waiting ? null : 'campaign' as const)
        : reason === 'unknown' ? null
          : reason === 'none' ? 'plan' as const
            : (body.tasks ?? []).some(isOpenTask) && !waiting ? 'tasks' as const : null
    if (mode === null) { memory.stall = null; return }
    const agents = doneAgents(live.team.history)
    // A gate verdict counts only when it improves (fail or unknown to pass or warn), once per task and gate between resumes (P3R4-6).
    for (const task of body.tasks ?? []) for (const gate of task.gates) if (gate.status === 'pass' || gate.status === 'warn') memory.gatesPassed.add(`${String(task.id)}:${gate.key}`)
    const passed = [...memory.gatesPassed].sort()
    const key = mode === 'plan' ? progressKeyOf(body, agents)
      : mode === 'tasks' ? taskProgressKeyOf(body, agents, passed)
        : JSON.stringify([taskProgressKeyOf(body, agents, passed), campaignProgressKeyOf(body)])
    if (memory.stall === null || memory.stall.mode !== mode || memory.stall.key !== key) memory.stall = { mode, key, at: this.deps.now(), calls: memory.toolCalls, noticed: null }
  }

  /** Which bound of the window is reached: the notice, then the pause. */
  private stallDue(memory: RunMemory): 'notice' | 'pause' | null {
    const stall = memory.stall
    if (stall === null) return null
    const steps = memory.toolCalls - stall.calls
    if (stall.mode !== 'plan') {
      if (stall.noticed === null) return steps >= TASK_STALL_NOTICE_STEPS ? 'notice' : null
      return steps >= TASK_STALL_PAUSE_STEPS ? 'pause' : null
    }
    const now = this.deps.now()
    if (stall.noticed === null) {
      return steps >= STALL_NOTICE_STEPS || (steps >= STALL_MIN_STEPS && now - stall.at >= STALL_NOTICE_MS) ? 'notice' : null
    }
    const more = memory.toolCalls - stall.noticed.calls
    return more >= STALL_GRACE_STEPS || (more >= STALL_MIN_STEPS && now - stall.noticed.at >= STALL_GRACE_MS) ? 'pause' : null
  }

  /**
   * Pause the run goal as the host. True when no turn of the root goes on after it: the root is
   * idle, or the goal went from active to paused. The pause port runs outside the root's initiator
   * scope (wire.ts `hostGoals`), so the round driver takes it for the host's and cancels the live
   * turn (P3R3-1); a goal that was not active (no goal service, a gate block) leaves the turn alone.
   */
  private pauseGoal(agent: AgentLike): boolean {
    const before = this.goal.view(agent)
    const outcome = this.ownGoal(() => this.goal.pause(agent))
    return this.idleAgent(agent) || (before !== undefined && before.phase === 'active' && outcome.ok && outcome.view.phase === 'paused')
  }

  /**
   * The root took many steps and nothing moved: first one notice to the orchestrator (write the
   * plan now, or finish the next item of the task, or ask the person), then the run pauses with a
   * card, a transcript line and a run record. The pause stops the live turn (`pauseGoal`); only when
   * a turn still goes on is the orchestrator told to end it, so no "paused" notice stays pending for
   * the turn after Resume. Resume starts the window again.
   */
  private checkStall(session: SessionLike): void {
    const agent = this.agentOf(session)
    const memory = this.memory.get(session.id)
    if (agent === undefined || memory === undefined || !this.host.isActive(session)) return
    const body = this.host.body(session)
    if (body === null) return
    this.trackStall(session, memory, body)
    const stall = memory.stall
    const due = this.stallDue(memory)
    if (stall === null || due === null) return
    const now = this.deps.now()
    const steps = memory.toolCalls - stall.calls
    const tasks = stall.mode !== 'plan'
    const campaign = stall.mode === 'campaign' ? body.campaign?.stage ?? 'campaign' : null
    const working = stall.mode === 'tasks' ? workingTask(body) : null
    const task = working === null ? null : { id: working.id, title: working.title }
    const tell = (text: string, summary: string): void => {
      try { agent.inject(this.deps.ports.message({ kind: 'notice', text, summary })) } catch (error) { this.host.logger.warn(`loop: the notice could not be injected: ${errorText(error)}`) }
    }
    if (due === 'notice') {
      stall.noticed = { at: now, calls: memory.toolCalls }
      this.count(tasks ? 'taskStallNotices' : 'stallNotices')
      if (campaign !== null) tell(campaignStallNotice(steps, campaign), 'AIDLC: no campaign progress after many steps.')
      else if (tasks) tell(taskStallNotice(steps, task), 'AIDLC: no progress after many steps.')
      else tell(stallNotice(steps), 'AIDLC: no plan yet after many steps.')
      return
    }
    const at = iso(now)
    memory.paused = campaign !== null
      ? { reason: 'stalled', at, error: null, card: campaignStalledCard(at, steps, campaign) }
      : tasks
        ? { reason: 'stalled', at, error: null, card: taskStalledCard(at, steps, task), ...task === null ? {} : { task: task.id } }
        : { reason: 'stalled', at, error: null, card: stalledCard(at, steps) }
    memory.finishDeferred = null
    memory.stall = null
    const stopped = this.pauseGoal(agent)
    // A campaign stage has its own note, line and notice, so the restart path gives its own card back (H2-14).
    if (campaign !== null) {
      this.pauseRecord(session, campaignStallNote(steps, campaign), RUN_CODE.campaignStalled(campaign, steps))
      this.host.card(session, TRANSCRIPT.campaignStalled(steps, campaign, now), 'AIDLC run paused')
    } else if (tasks) {
      this.pauseRecord(session, taskStallNote(steps, task?.id ?? null), RUN_CODE.taskStalled(task?.id ?? null, steps))
      this.host.card(session, TRANSCRIPT.taskStalled(steps, task?.id ?? null, now), 'AIDLC run paused')
    } else {
      this.pauseRecord(session, stallNote(steps), RUN_CODE.stalled(steps))
      this.host.card(session, TRANSCRIPT.stalled(steps, now), 'AIDLC run paused')
    }
    this.count(tasks ? 'taskStallPauses' : 'stallPauses')
    if (!stopped) {
      if (campaign !== null) tell(CAMPAIGN_STALL_PAUSED_NOTICE, 'AIDLC paused the run: no campaign progress.')
      else if (tasks) tell(TASK_STALL_PAUSED_NOTICE, 'AIDLC paused the run: no progress.')
      else tell(STALL_PAUSED_NOTICE, 'AIDLC paused the run: no plan yet.')
    }
    this.host.rebuild(session)
  }

  /**
   * The inputs an approval is shown with (`approvalFingerprint`). The campaign's own design approval
   * adds the terms it covers: what the body says of them and, when the campaign host registered
   * one, its digest of the full terms (H3-13, H4-7), so terms rewritten before the approval retire
   * the nonce the person holds. One rule for the fold and for the approve route.
   */
  fingerprint(session: SessionLike, approval: Approval, body: AidlcBody | null): string {
    if (!approval.id.startsWith(CAMPAIGN_APPROVAL_PREFIX)) return approvalFingerprint(approval, body)
    return approvalFingerprint(approval, body, JSON.stringify([campaignTermsOf(body), campaignTerms(this.host, session, approval.id)]))
  }

  /**
   * The approvals that hold this session's run for a person (`heldApprovals`), without the ones the
   * person just decided (`decided`, H2-13) and the designs being revised from a note (`revising`,
   * H2-03): neither blocks the goal, shows a card or refuses a question.
   */
  holding(memory: RunMemory, run: RunInfo | null, body: AidlcBody | null): Approval[] {
    const all = heldApprovals(run, body)
    if (memory.decided.size === 0 && memory.revising.size === 0) return all
    return all.filter(approval => !this.skipped(memory, approval.id))
  }

  /** Is this approval decided or being revised (see `holding`)? A decided one only for `DECIDED_KEEP_MS`. */
  private skipped(memory: RunMemory, id: string): boolean {
    if (memory.revising.has(id)) return true
    const decided = memory.decided.get(id)
    return decided !== undefined && this.deps.now() - decided.at < DECIDED_KEEP_MS
  }

  /** The body as the run's phase and the reminder read it: without the approvals that are decided (and, with `revising`, the ones being revised). */
  private seenBody(memory: RunMemory, body: AidlcBody, revising: boolean): AidlcBody {
    if (memory.decided.size === 0 && (!revising || memory.revising.size === 0)) return body
    const approvals = body.approvals.filter(approval => !(revising && memory.revising.has(approval.id)) && !(memory.decided.has(approval.id) && this.skipped(memory, approval.id)))
    return approvals.length === body.approvals.length ? body : { ...body, approvals }
  }

  /**
   * The kit recorded the person's decision on an approval (the approve route): the approval is
   * hidden while the body still lists it (H2-13), so the goal resumes at once and the card goes.
   * One timer brings the card back when the body still lists it after `DECIDED_KEEP_MS`.
   */
  noteDecided(session: SessionLike, approval: Approval, body: AidlcBody | null): void {
    const memory = this.memoryOf(session.id)
    this.dropDecided(memory, approval.id)
    const entry = { fingerprint: this.fingerprint(session, approval, body), at: this.deps.now(), timer: null as unknown }
    entry.timer = this.deps.setTimer(() => {
      entry.timer = null
      if (this.disposed || this.memory.get(session.id) !== memory || memory.decided.get(approval.id) !== entry) return
      memory.decided.delete(approval.id)
      this.reconcileNow(session)
      this.host.rebuild(session)
    }, DECIDED_KEEP_MS)
    memory.decided.set(approval.id, entry)
  }

  /** Forget a decided approval (one, or all of a session), with its timer. */
  private dropDecided(memory: RunMemory | undefined, id?: string): void {
    if (memory === undefined) return
    for (const [key, entry] of [...memory.decided]) {
      if (id !== undefined && key !== id) continue
      if (entry.timer !== null) this.deps.clearTimer(entry.timer)
      memory.decided.delete(key)
    }
  }

  /**
   * The person sent a design back with a note (the request-changes route, H2-03): until the turn
   * that applies the note has ended, the approval is not on offer. `busy`: the root's turn was
   * running and the note waits behind it, so two turn ends pass before the revision is made.
   */
  noteRevising(session: SessionLike, approval: Approval, busy: boolean): void {
    const memory = this.memoryOf(session.id)
    // A new note: what the card says of the design is decided again when this revision ends (R3-06).
    if (approval.task !== null) memory.revised.delete(approval.task)
    memory.revising.set(approval.id, { task: approval.task, turns: busy ? 2 : 1, at: iso(this.deps.now()), calls: memory.workCalls })
  }

  /**
   * The note of a request for changes could not be sent to the orchestrator (the request-changes
   * route): no turn will apply it, so the revision ends for that approval and the approval is on
   * offer again, not as "revised".
   */
  endRevisingFor(session: SessionLike, id: string): void {
    const memory = this.memory.get(session.id)
    if (memory !== undefined) this.endRevising(memory, false, id)
  }

  /** Is a design of this session being revised from a note? (the approve route refuses a click meanwhile) */
  isRevising(sessionId: string, id: string): boolean {
    return this.memory.get(sessionId)?.revising.has(id) === true
  }

  /** Did the kit just record the person's decision on this approval? (a second click is answered ok) */
  isDecided(sessionId: string, id: string): boolean {
    const memory = this.memory.get(sessionId)
    return memory !== undefined && memory.decided.has(id) && this.skipped(memory, id)
  }

  /**
   * End a revision (one approval, or every one): the approval is on offer again, as "revised" only
   * when the turn that applied the note completed and wrote something (`revised`); otherwise the
   * ordinary approval card comes back. True when something ended.
   */
  private endRevising(memory: RunMemory, revised: boolean, id?: string): boolean {
    let ended = false
    for (const [key, entry] of [...memory.revising]) {
      if (id !== undefined && key !== id) continue
      memory.revising.delete(key)
      if (revised && entry.task !== null) memory.revised.add(entry.task)
      ended = true
    }
    return ended
  }

  /**
   * Approvals' inputs (A.5 item 7): a changed approval retires the nonce the pane holds (a click on
   * what the person saw before the change is refused); a closed one drops its nonce. Nonces are
   * host-global, so a change another session on the root already rotated for is not rotated again,
   * and every session on the root is rebuilt with the current nonce (S2-9). True when this
   * session's Now card or a nonce needs a rebuild.
   */
  private trackApprovals(session: SessionLike, memory: RunMemory, root: string, body: AidlcBody): boolean {
    const nonces = this.host.nonces
    const shared = this.rootMemory(root)
    let changed = false
    let rotated = false
    const seen = new Set<string>()
    for (const approval of body.approvals) {
      seen.add(approval.id)
      const fingerprint = this.fingerprint(session, approval, body)
      // A decision the kit recorded hides its approval until the body drops it; inputs that changed
      // since make it a new ask (H2-13).
      const decided = memory.decided.get(approval.id)
      if (decided !== undefined && decided.fingerprint !== fingerprint) { this.dropDecided(memory, approval.id); changed = true }
      const known = memory.fingerprints.get(approval.id)
      if (known !== undefined && known !== fingerprint) {
        if (shared.rotatedFor.get(approval.id) !== fingerprint) {
          shared.retire(approval.id, nonces.of(approval.id, root))
          nonces.rotate(approval.id, root)
          shared.rotatedFor.set(approval.id, fingerprint)
          rotated = true
        }
        changed = true
        // What the person clicked on changed: the refusal of that click says nothing about this one.
        if (memory.approveFailed?.id === approval.id) memory.approveFailed = null
        // A changed approval is a new ask: its card gets the time of the change.
        memory.approvalAt.delete(approval.id)
      }
      memory.fingerprints.set(approval.id, fingerprint)
    }
    if (memory.approveFailed !== null && !seen.has(memory.approveFailed.id)) memory.approveFailed = null
    // An approval that left the body is neither decided nor revised any more (H2-13, H2-03).
    for (const id of [...memory.decided.keys()]) if (!seen.has(id)) { this.dropDecided(memory, id); changed = true }
    for (const id of [...memory.revising.keys()]) if (!seen.has(id) && this.endRevising(memory, false, id)) changed = true
    if (memory.designWait !== null && !seen.has(memory.designWait.id)) memory.designWait = null
    for (const id of [...memory.fingerprints.keys()]) {
      if (seen.has(id)) continue
      memory.fingerprints.delete(id)
      memory.approvalAt.delete(id)
      // A design approval that left the body (approved, or its task gone): one that opens again later is a plain ask, not "revised" (R3-06).
      const design = /^design:(\d+)$/u.exec(id)
      if (design !== null) memory.revised.delete(Number(design[1]))
      if (!this.sessionsOn(root).some(other => other.id !== session.id && this.memory.get(other.id)?.fingerprints.has(id) === true)) {
        shared.retired.delete(id)
        shared.rotatedFor.delete(id)
        nonces.drop(id, root)
      }
    }
    if (rotated) this.rebuildRoot(root, session.id)
    const ids = body.approvals.map(approval => approval.id).sort().join(',')
    if (ids !== memory.providerApprovals) changed = true
    if (memory.providerInstalled !== body.workspace.installed) changed = true
    // A campaign block that appeared or went: a fork's pause card yields to the campaign view card (R3-2).
    // The same when the campaign host starts or stops holding the session as a view, for any pause reason (a3-r2).
    if (memory.paused !== null) {
      const view = this.campaignView(session)
      if (view !== memory.providerView || (view && memory.providerCampaign !== (body.campaign !== null))) changed = true
    }
    return changed
  }

  /**
   * P1-2: approvals and settings changes no pane click, chat answer or pane save recorded. A human
   * design record that appeared (or changed) for a task with no pane trace, a kit run checkpoint or
   * question that closed while its run goes on, and a settings file that changed with no pane save
   * each leave a transcript card, a run record and a Now card in this session. The first body a
   * session sees is the baseline (nothing before it is judged).
   */
  private watchOutside(agent: AgentLike, memory: RunMemory, root: string, before: AidlcBody | null, body: AidlcBody): boolean {
    const session = agent.session
    const shared = this.rootMemory(root)
    const now = this.deps.now()
    let flagged = this.configOutside(session, memory, root, body)
    const seals = memory.seals
    const appeared: OutsideFound[] = []
    // Design records are judged only in a body whose task list is known, against the last such body
    // (R2-4): a task list that was unreadable for a moment (a file half written, the settings file
    // made unparsable) hides nothing, and its body adds no seal. The first known body is the baseline.
    if (body.tasks !== null && body.health.unavailable.tasks === undefined) {
      const baseline = memory.judged === null
      if (memory.judged !== null) appeared.push(...outsideDesigns(memory.judged, body, seals))
      memory.judged = body
      // A seal is known only once its record was seen valid (R2-3): state `approve`. A record with
      // verdict APPROVE that is unsealed, or stale after the baseline, adds nothing, so completing
      // its seal (or a request for changes rewritten to approve) under the same time is new. At the
      // baseline a stale approval counts: it was sealed before this session looked.
      for (const task of body.tasks) {
        for (const review of task.reviews) {
          if (review.gate !== 'design' || review.sealed_at === null) continue
          if (review.state === 'approve' || (baseline && review.state === 'stale' && approves(review))) seals.add(sealKey(task.id, review.sealed_at))
        }
      }
      if (seals.size > 2000) for (const key of [...seals].slice(0, seals.size - 2000)) seals.delete(key)
    }
    if (before !== null) appeared.push(...outsideRunApprovals(before, body, this.host.kitResults(root).resume?.value ?? null))
    for (const found of appeared) {
      // A pane click or chat answer covers exactly the record it wrote (R2-2): the trace is bound to
      // that record's seal on the first match and never covers another one.
      if (found.keys.some(key => shared.claim(key, found.seal ?? '', now))) continue
      const approval: OutsideApproval = { what: found.what, task: found.task, file: found.task === null ? null : this.reviewPath(session, found.task) }
      this.host.card(session, TRANSCRIPT.outside(approval, now), 'Approved outside the pane')
      this.traceRecord(session, approvalTraceNote(found.what, 'outside'))
      memory.outside = outsideCard(iso(now), approval)
      this.count('outsideApprovals')
      flagged = true
    }
    return flagged
  }

  /**
   * P1-2: the repo settings file changed while no pane save (or setup) held the root, to something
   * no pane save wrote: a transcript card, a run record and a Now card. An unknown key (no file in
   * hand, a file half written) keeps the last known one, so it is never a change by itself.
   */
  private configOutside(session: SessionLike, memory: RunMemory, root: string, body: AidlcBody): boolean {
    const config = this.configKeyOf(session)
    if (config === null) return false
    const known = memory.configKey
    memory.configKey = config
    if (known === undefined || known === null || known === config) return false
    const shared = this.rootMemory(root)
    if (shared.configSaving > 0 || shared.paneConfigKey === config) return false
    const now = this.deps.now()
    this.host.card(session, TRANSCRIPT.configOutside(body.workspace.name, now), 'AIDLC settings changed outside the pane')
    this.traceRecord(session, CONFIG_OUTSIDE_NOTE)
    memory.outside = configOutsideCard(iso(now), body.workspace.name)
    this.count('outsideSettings')
    return true
  }

  /** The workspace-relative path of a task's design review record (for the outside card). */
  private reviewPath(session: SessionLike, task: number): string {
    const files = this.host.files(session)
    const path = files?.reviews.get(`${String(task)}:design`)?.path ?? null
    if (path === null) return `${files?.aidlcRoot ?? 'aidlc'}/reviews/review-${String(task)}-design.md`
    const slashed = path.replace(/\\/gu, '/')
    const root = (files?.root ?? '').replace(/\\/gu, '/').replace(/\/+$/u, '')
    return root !== '' && slashed.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? slashed.slice(root.length + 1) : slashed
  }

  /**
   * A.3 step 3 (P3-4): the same gate failing three attempts on one task pauses the run with its
   * finding. A failure is an attempt only when there was work on that task since the last counted
   * one (or since the count started again): the task's own inputs changed (its task file, its review
   * records, its handoff), or an agent at its station finished. A re-check caused by another task's
   * files, the prompt log or a restart that ended its agents is not an attempt. Nothing counts while
   * the campaign engine holds the goal. The count starts again when the run starts, when a person
   * resumes it and when the gate passes.
   */
  private countGateFailures(agent: AgentLike, memory: RunMemory, body: AidlcBody, live: AidlcLive): void {
    const view = this.goal.view(agent)
    if (engineOwned(view)) return
    for (const task of body.tasks ?? []) {
      if (!isOpenTask(task)) continue
      const inputs = taskInputsKey(task)
      const done = finishedAgents(live.team.history, task.id)
      for (const gate of task.gates) {
        if (gate.state === 'off') continue
        const key = `${String(task.id)}:${gate.key}`
        const obs = gateObservation(gate)
        let entry = memory.gateLoop.get(key)
        if (entry === undefined) { entry = { count: 0, obs, inputs, done }; memory.gateLoop.set(key, entry) }
        if (gate.status === 'pass' || gate.status === 'warn' || gate.status === 'skip') { entry.count = 0; entry.obs = obs; entry.inputs = inputs; entry.done = done; continue }
        if (gate.status !== 'fail' || entry.obs === obs) continue
        entry.obs = obs
        // A re-check with no work on this task since the last counted failure.
        if (entry.inputs === inputs && done <= entry.done) continue
        entry.inputs = inputs
        entry.done = done
        entry.count += 1
        if (entry.count < GATE_ATTEMPTS) continue
        const at = iso(this.deps.now())
        memory.paused = { reason: 'gate', at, error: gate.top?.message ?? null, card: gateLoopCard(at, task.id, gate.key, gate.top?.message ?? null), task: task.id, gate: gate.key }
        // The failing result may arrive on the root's own chain (its aidlc_check): the pause stops that turn (P3R3-1).
        this.pauseGoal(agent)
        this.pauseRecord(agent.session, gateLoopNote(gate.key, task.id), RUN_CODE.gate(gate.key, task.id))
        this.host.rebuild(agent.session)
        return
      }
    }
  }

  /** The run starts or a person resumes it: every gate's count starts again from where it is now. */
  resetGateCount(session: SessionLike): void {
    const memory = this.memoryOf(session.id)
    memory.gateLoop.clear()
    const history = this.host.liveOf(session).team.history
    for (const task of this.host.body(session)?.tasks ?? []) {
      const inputs = taskInputsKey(task)
      const done = finishedAgents(history, task.id)
      for (const gate of task.gates) memory.gateLoop.set(`${String(task.id)}:${gate.key}`, { count: 0, obs: gateObservation(gate), inputs, done })
    }
  }

  /**
   * The refusal of an `ask_user_question` call of the root while the run waits for a kit design
   * approval and nothing else is ready (L2-aw1): the text the tool error carries, or null when the
   * question may be asked. The approval is given in the pane only, so a question about it only
   * costs tokens and, before this rule, took the Now card away from the approval.
   */
  designWaitRefusal(agent: AgentLike): string | null {
    const session = agent.session
    if (!this.isRoot(session) || !this.host.isActive(session)) return null
    const memory = this.memory.get(session.id)
    if (memory === undefined || memory.questions.length > 0 || memory.asked.size > 0) return null
    const run = this.host.liveOf(session).run
    const body = this.host.body(session)
    if (run === null || body === null || !OPEN_RUN.has(run.state)) return null
    // Not while another task goes on (H2-08), and not for a design that is being revised (H2-03).
    const approvals = this.holding(memory, run, body)
    if (!nothingProceeds(body, approvals)) return null
    const design = kitDesignApproval(approvals)
    if (design === undefined) return null
    const view = this.goal.view(agent)
    const gated = view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK
    return gated || memory.designWaitTold.has(design.id) ? designWaitText(design.task!) : null
  }

  /**
   * The guard rule of that refusal (registered with the loop's other rules). A root turn that was
   * told inside its turn to wait for the design approval (`designWait`) may not hand work to
   * another agent either: an agent it starts now builds after the root is stopped, while the card
   * says nothing is built before the approval. A message of the person clears `designWait`, so a
   * turn the person starts delegates again.
   */
  askGuard(call: Pick<GuardCall, 'name' | 'agent' | 'governing'>): GuardVerdict {
    if (call.agent.session.id !== call.governing.id) return undefined
    const ask = call.name === 'ask_user_question'
    if (!ask && !WORK_DELEGATION_TOOLS.has(call.name)) return undefined
    if (!ask && (this.memory.get(call.agent.session.id)?.designWait ?? null) === null) return undefined
    const deny = this.designWaitRefusal(call.agent)
    if (deny === null) return undefined
    this.count(ask ? 'designWaitAsksRefused' : 'designWaitDelegationsRefused')
    return { deny }
  }

  /** Human gates (A.3 step 4): waiting while an approval or a question is open; the goal blocked when nothing else can proceed. */
  private humanGates(agent: AgentLike, memory: RunMemory, body: AidlcBody, live: AidlcLive): void {
    const session = agent.session
    const run = live.run!
    // Approvals the person just decided, and designs being revised from a note, hold nothing (H2-13, H2-03).
    const approvals = this.holding(memory, run, body)
    const seen = this.seenBody(memory, body, true)
    const open = approvals.length + memory.questions.length
    const view = this.goal.view(agent)
    if (memory.designWait !== null && !approvals.some(entry => entry.id === memory.designWait!.id)) memory.designWait = null
    // An approval that closed is not "told" any more: when it opens again its notice goes out again.
    for (const id of memory.designWaitTold) if (!approvals.some(entry => entry.id === id)) memory.designWaitTold.delete(id)
    if (open > 0) {
      // Nothing else can proceed: a question (the root's turn hangs on it), or no task that is ready
      // or in progress outside the open approvals (H2-08: a task in progress is work that goes on).
      const nothingElse = memory.questions.length > 0 || nothingProceeds(body, approvals)
      // Work can go on again beside what is still open (one of two design approvals was given, a
      // question was answered while a task is in progress): a goal the loop blocked for the gate is
      // released, as it would not have been blocked in this state. Never the campaign's own design
      // gate (the campaign host lifts it), and not while a design is revised from a note (H2-03).
      if (!nothingElse && view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK && view.blockedReason.message !== DESIGN_GATE_MESSAGE
        && !body.approvals.some(entry => memory.revising.has(entry.id))) {
        const resumed = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
        if (!resumed.ok && resumed.code === 'limit') { this.pauseForLimit(agent); return }
        // Any other failure pauses with its reason, as every other resume of the loop does (R3-07).
        else if (!resumed.ok) { this.pauseForError(agent, resumed.message); return }
        this.count('gateReleasedForWork')
        this.inject(agent, 'resume')
      }
      const busy = !this.idleAgent(agent)
      let blockedNow = false
      if (nothingElse && view !== undefined && view.phase === 'active') {
        const blocked: GoalOutcome = this.ownGoal(() => this.goal.blockForGate(agent, gateWhy(memory.questions, approvals)))
        blockedNow = blocked.ok
        if (blocked.ok && busy) memory.gateInTurn = true
      }
      // A root turn that is still running is told once per approval that the run waits and that
      // it ends its turn (L2-aw1: Flash went on and asked the person about the approval), and it
      // may take DESIGN_WAIT_STEPS more steps before the host stops it (H2-04). Also when the goal
      // was blocked earlier in this turn (for a question the person answered since) and the design
      // approval is what is left (R3-05): that turn is told, bounded and may not delegate either.
      const design = memory.questions.length === 0 ? kitDesignApproval(approvals) : undefined
      const gatedInTurn = memory.gateInTurn && view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK
      if (nothingElse && design !== undefined && busy && (blockedNow || gatedInTurn)) {
        if (memory.designWait === null || memory.designWait.id !== design.id) memory.designWait = { id: design.id, calls: memory.toolCalls, stopped: false }
        if (!memory.designWaitTold.has(design.id)) {
          memory.designWaitTold.add(design.id)
          this.count('designWaitNotices')
          try {
            const message = this.deps.ports.message({ kind: 'notice', text: designWaitText(design.task!), summary: `AIDLC: the design of Task ${String(design.task)} waits for your approval.` })
            agent.steer(message)
          } catch (error) { this.host.logger.warn(`loop: the design wait notice could not be queued: ${errorText(error)}`) }
        }
      }
      // `approval` only while a design approval is open; a question or a later hold keeps the phase
      // the run is in (L5-aw1). A waiting run whose hold changed kind gets its phase corrected.
      const phase = this.gatePhase(session, run, seen)
      if (run.state === 'running' || run.state === 'held' || (run.state === 'waiting_human' && run.phase !== phase)) this.appendRun(session, 'waiting_human', null, phase)
      return
    }
    // A tool permission request waits in the chat and nothing else can proceed (L1-aw1): the run
    // waits for the person in the phase it is in. The goal is left alone: the turn itself is held
    // by the request and goes on with the decision.
    if (this.permissionBlocks(session, this.shownPermissions(memory), live)) {
      if (run.state === 'running' || run.state === 'held') this.appendRun(session, 'waiting_human', null, this.gatePhase(session, run, seen))
      return
    }
    // The campaign's own design gate (its exact message) is lifted by the campaign host only, when
    // the person decided: never by the loop, whether or not the approval is in this body. A gate
    // held for a design that is being revised stays too: the turn that applies the note is the
    // person's, and the gate is the same one when the revised design comes back (H2-03).
    const revising = memory.revising.size > 0 && body.approvals.some(entry => memory.revising.has(entry.id))
    if (!revising && view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK && view.blockedReason.message !== DESIGN_GATE_MESSAGE) {
      const resumed = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
      if (!resumed.ok && resumed.code === 'limit') { this.pauseForLimit(agent); return }
      // Any other failure: the goal is still blocked, so no reminder and no running record; the run pauses with the reason (R3-07).
      else if (!resumed.ok) { this.pauseForError(agent, resumed.message); return }
      this.inject(agent, 'resume')
    }
    const state: RunState = memory.held !== null ? 'held' : 'running'
    // A gate checked again counts as what it last settled as: no step back to an earlier phase and
    // no run record for a check in flight (L1-aw1).
    const general = !campaignRun(run)
    const phase = general ? currentPhase(seen, this.phaseMemory(session)) : this.phaseAfterGate(session, run, body)
    if (run.state !== state || (general && run.phase !== phase) || run.phase === 'approval') this.appendRun(session, state, null, phase)
  }

  /**
   * The phase a run record carries while the run waits for a person (L5-aw1: the phase track went
   * back to Design while the campaign was integrating, because every open question or approval
   * wrote `approval`, which a workspace without an Approval step shows as Design). `approval` only
   * while a design approval is open, and for a campaign only until its engine is past the design
   * (stage `running` or `integrating`: a per-task design approval there never moves the track back).
   * Anything else a person is waited for (an orchestrator question, a checkpoint, a later hold)
   * keeps the phase the run has: implementation, validation, integration. A general run is in
   * `approval` only when its phase rule says so (`currentPhase`: no other task can go on), so the
   * track never shows Approval while the reminder says Implementation (H2-09).
   */
  gatePhase(session: SessionLike, run: RunInfo, body: AidlcBody | null): GateKey | 'approval' | null {
    const general = !campaignRun(run)
    const stage = general ? null : body?.campaign?.stage ?? null
    const pastDesign = stage === 'running' || stage === 'integrating'
    const design = !pastDesign && humanApprovals(body).some(approval => approval.kind === 'design')
    if (design && !general) {
      // A campaign run gets its phase back when the approval closes (L6-av1).
      if (run.phase !== null && run.phase !== 'approval') this.memoryOf(session.id).phaseBefore = run.phase
      return 'approval'
    }
    // A general run: the phase its rule gives now (the one the reminder states), `approval` only
    // when that rule says so and a design approval is what is waited for.
    if (general) {
      const derived = currentPhase(body, this.phaseMemory(session))
      if (derived !== 'approval') return derived
      if (design) return 'approval'
      return run.phase !== null && run.phase !== 'approval' ? run.phase : null
    }
    if (run.phase !== null && run.phase !== 'approval') return run.phase
    return this.phaseAfterGate(session, { ...run, phase: 'approval' }, body)
  }

  /**
   * The phase a run record carries when the run leaves `approval`. A general run: null here (the
   * next reconcile writes its current phase). A campaign run never loses its phase (L6-av1: the
   * record after a per-task design approval had phase null, so the stepper fell back to Planning
   * while the campaign was translating): the engine's stage decides while it is running or
   * integrating, else the phase the run had before the approval, else the stage.
   */
  phaseAfterGate(session: SessionLike, run: RunInfo, body: AidlcBody | null): GateKey | null {
    if (run.phase !== 'approval') return run.phase
    if (!campaignRun(run)) return null
    const memory = this.memory.get(session.id)
    const before = memory?.phaseBefore ?? null
    if (memory !== undefined) memory.phaseBefore = null
    const stage = body?.campaign?.stage ?? null
    if (stage === 'running') return 'implementation'
    if (stage === 'integrating') return 'integration'
    return before ?? (stage === 'inventory' ? 'intake' : stage === 'design' ? 'design' : null)
  }

  // ---- finish -------------------------------------------------------------------------------------

  /**
   * A.3 step 9: a full check; when it ran now and passes, `complete` and `run {state:'finished'}`.
   * A check the kit could not run (a timeout, a crash, the circuit open) leaves the run open; the
   * kit problem card says why, and the finish is tried again when the kit is back (pass 4 item 1).
   * A completion by the model that arrives while the check is in flight is kept (P3-3). A failing
   * gate a person must review pauses the run at once (P3-5).
   *
   * L1-av1: never while the root's turn is running tool calls (the orchestrator is still working;
   * the finish waits until the root is idle), never while the plan file is still active
   * (`planFinished`), and not when the work (tasks, plan file) moved on during the check.
   */
  async finish(agent: AgentLike, byModel: boolean): Promise<void> {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    if (memory.finishing) { if (byModel) memory.finishByModel = true; return }
    // A campaign run is finished only when the engine has nothing left (N10): closed kit tasks and a
    // closed plan, or a goal the model completed, say nothing about the units.
    const first = this.host.liveOf(session).run
    if (first !== null && campaignRun(first) && !campaignSettled(this.host.body(session))) {
      memory.finishDeferred = null
      if (byModel && OPEN_RUN.has(first.state)) this.campaignNotDone(agent, memory)
      return
    }
    // A finish the loop starts itself never overrides a pause (a person's, the orchestrator's block,
    // the limit, an error): no check, no completion; resuming tries it again.
    if (!byModel && !memory.finishByModel && this.pausedRun(session, memory)) { memory.finishDeferred = null; return }
    // Nor while the run waits for the kit (its full check cannot run): the kit's return changes the
    // finish key (kit.ok is part of it), so the reconcile tries again then.
    if (!byModel && !memory.finishByModel && this.kitProblem(session) !== null) { memory.finishDeferred = null; return }
    if (!this.idleAgent(agent)) {
      memory.finishDeferred = { byModel: byModel || (memory.finishDeferred?.byModel ?? false) }
      return
    }
    const begin = this.host.body(session)
    // Nothing to finish (a task opened again while the finish waited): the reconcile decides again.
    if (!byModel && !memory.finishByModel && !planFinished(begin)) return
    const work = workKeyOf(begin)
    memory.finishing = true
    memory.finishByModel = memory.finishByModel || byModel
    try {
      const root = this.host.rootOf(session)
      let started = this.deps.now()
      await this.host.check(root)
      let body = this.host.body(session)
      // Files changed while the check ran, so its verdict reads stale: checked once more (adv 4 r2 N6).
      if (body !== null && body.kit.ok && body.health.check.result === 'stale') {
        started = this.deps.now()
        await this.host.check(root)
        body = this.host.body(session)
      }
      const live = this.host.liveOf(session)
      if (body === null || live.run === null || !OPEN_RUN.has(live.run.state)) return
      const view = this.goal.view(agent)
      const model = memory.finishByModel || (view !== undefined && isRunGoal(view) && view.phase === 'complete')
      // Paused during the check: the pause stands (resuming tries the finish again).
      if (!model && this.pausedRun(session, memory)) { memory.finishDeferred = null; return }
      const check = body.health.check
      // The work moved on during the check (a task or the plan file changed): not this finish; the
      // reconcile judges the new state (after this one has let go).
      if (!model && workKeyOf(body) !== work) {
        memory.finishKey = null
        this.later(() => this.reconcileNow(session))
        return
      }
      // Tried again only when a task, the check's verdict or the kit's health changes from here.
      memory.finishKey = finishKeyOf(body)
      const at = iso(this.deps.now())
      if (!planFinished(body)) {
        if (model) this.completedEarly(agent, memory, body, at)
        return
      }
      const fresh = body.kit.ok && (check.result === 'passed' || check.result === 'failed') && check.as_of !== null && Date.parse(check.as_of) >= started
      if (!fresh) {
        // No result now: a goal the model completed would wait for nothing, so the run pauses and
        // says so (a check that ran but is out of date again in its own words); otherwise the rounds
        // go on and the finish is tried again.
        const why = body.kit.ok && check.result === 'stale' ? FINISH_STALE : FINISH_NO_RESULT
        if (model) { this.pauseForError(agent, why); return }
        // A finish the loop started (H2-15): with the kit ok the key is given back, so the next
        // round end or body tries again, and the third finish in a row with no fresh result pauses
        // the run with the reason. A kit that is not ok is the kit wait's (its return tries again).
        if (body.kit.ok) {
          memory.finishKey = null
          memory.finishStale += 1
          if (memory.finishStale >= GATE_ATTEMPTS) {
            memory.finishStale = 0
            this.pauseGoal(agent)
            this.pauseForError(agent, why)
          }
        }
        return
      }
      memory.finishStale = 0
      if (check.result !== 'passed') {
        const failing = finishGate(body)
        if (failing !== null && failing.person) { this.pauseFinishLoop(agent, failing); return }
        if (model) {
          // The orchestrator called the run complete, but a hard gate says otherwise.
          const open = failingGate(body)
          const hard = open === null ? finishFailure(body) : null
          const what = open !== null ? `${gateLabel(open.gate)} on Task ${String(open.task.id)}` : hard !== null ? `${gateLabel(hard)} in the full check` : 'a hard gate'
          this.pauseBlocked(agent, at, `The orchestrator marked the goal complete, but ${what} does not pass.`)
        }
        return
      }
      // A campaign run: the campaign host judges its campaign first (P3R4-2). Not done: nothing is
      // finished or completed, the finish key stays (tried again when the work, the check or the
      // campaign's evidence moves), and the reminder and the Now card carry the problem.
      const campaign = campaignRun(live.run)
      let verdict: CampaignDoneVerdict | null = null
      if (campaign) {
        verdict = await this.campaignVerdict(session, live.run.id)
        const after = this.host.liveOf(session).run
        if (after === null || after.id !== live.run.id || !OPEN_RUN.has(after.state)) return
        if (verdict !== null && !verdict.done) { this.campaignNotFinished(agent, memory, after, verdict); return }
      }
      if (view !== undefined && isRunGoal(view) && view.phase !== 'complete') this.ownGoal(() => this.goal.complete(agent))
      const numbers = doneNumbers(body, this.closedIds(memory, live.run.id))
      memory.finishNumbers = { run: live.run.id, numbers }
      memory.finishFails = null
      memory.finishDeferred = null
      memory.doneShown = null
      memory.callsAtFinish = memory.workCalls
      memory.foreignOpen.clear()
      memory.ownOpen.clear()
      memory.turnWork = null
      const judged = verdict !== null && verdict.done
      memory.campaignHold = null
      this.appendRun(session, 'finished', 'Every task closed and the full check passed', null)
      // N14: a campaign run with no campaign check registered is a closed run that waits for the
      // campaign's own check, never "AIDLC run finished" before the campaign is judged.
      if (campaign && !judged) this.host.card(session, TRANSCRIPT.closedForCampaign(numbers.allEight), 'AIDLC run closed')
      else this.host.card(session, TRANSCRIPT.finished(numbers.allEight), 'AIDLC run finished')
      this.stopTimers(session.id)
      this.host.rebuild(session)
    } finally {
      memory.finishing = false
      memory.finishByModel = false
    }
  }

  /**
   * The model completed the goal before the plan was finished. Every task closed but the plan file
   * still open: once per run, one more round with the reminder saying to close the plan (a new run
   * goal; the kit's bookkeeping step is not a reason to stop a person). Otherwise (open tasks, or the
   * plan file still open after that round) the run pauses and says why.
   */
  private completedEarly(agent: AgentLike, memory: RunMemory, body: AidlcBody, at: Iso): void {
    const session = agent.session
    const file = planToClose(body)
    if (file !== null && !memory.planNudged) {
      memory.planNudged = true
      const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body.tasks ?? []).length, this.limitOf(session.id))))
      if (ensured.ok && isRunGoal(ensured.view)) {
        if (ensured.view.phase === 'active' && ensured.view.activation === 'disarmed') this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
        this.appendRun(session, 'running', PLAN_OPEN_NOTE, currentPhase(body, this.phaseMemory(session)), ensured.view.id)
        this.inject(agent, 'resume')
        this.host.rebuild(session)
        return
      }
    }
    this.pauseBlocked(agent, at, file !== null
      ? `The orchestrator marked the goal complete, but the plan file ${clip(file, 200)} is still active. Move it to ${clip(plansDoneOf(file), 80)} and set its Status to complete.`
      : 'The orchestrator marked the goal complete, but the plan still has open tasks.')
  }

  /**
   * The campaign host's verdict on its campaign at the finish (P3R4-2): null when no campaign host
   * registered a check, or the check failed (the finish then goes on and its line waits for the
   * campaign's own check, N14).
   */
  private async campaignVerdict(session: SessionLike, runId: string): Promise<CampaignDoneVerdict | null> {
    const check = campaignDoneCheck(this.host)
    if (check === null) return null
    try {
      const verdict = await check(session, runId)
      if (verdict === null || typeof verdict !== 'object' || typeof verdict.done !== 'boolean') return null
      return verdict
    } catch (error) {
      this.host.logger.warn(`loop: the campaign check failed: ${errorText(error)}`)
      return null
    }
  }

  /**
   * The campaign is not done at the finish of its run (P3R4-2, N14): no finished record, no goal
   * completion, no "AIDLC run finished" line. A goal the model completed is given back, so the run
   * goes on; the reminder and the Now card say why. When only G-VAL stands in the way (`waivable`)
   * the person is offered "Accept the evidence" (N15): the waiver approval holds the goal as any
   * human gate does. The same verdict again writes nothing.
   */
  private campaignNotFinished(agent: AgentLike, memory: RunMemory, run: RunInfo, verdict: Extract<CampaignDoneVerdict, { done: false }>): void {
    const session = agent.session
    const problem = clip(verdict.problem.replace(/\s+/gu, ' ').trim() || 'The campaign host did not say why.', 400)
    const held = memory.campaignHold
    const same = held !== null && held.run === run.id && held.problem === problem && held.waivable === verdict.waivable
    memory.finishDeferred = null
    this.count('campaignFinishHeld')
    const now = this.deps.now()
    if (!same) memory.campaignHold = { run: run.id, problem, waivable: verdict.waivable, at: iso(now) }
    // A goal the model completed (now or again) is given back, so the run never sits with no goal.
    const view = this.goal.view(agent)
    if (view === undefined || !isRunGoal(view) || view.phase === 'complete') {
      // The same bound as N10: the third completion of a campaign that is not done pauses the run.
      if (view !== undefined && isRunGoal(view) && view.phase === 'complete') {
        memory.campaignCompletes += 1
        if (memory.campaignCompletes >= CAMPAIGN_COMPLETES_MAX) {
          this.pauseBlocked(agent, iso(now), `The orchestrator marked the goal complete ${String(memory.campaignCompletes)} times while the campaign is not done: ${clip(problem, 200)}`)
          return
        }
      }
      const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((this.host.body(session)?.tasks ?? []).length, this.limitOf(session.id))))
      if (!ensured.ok) { this.pauseForError(agent, ensured.message); return }
      if (!verdict.waivable && ensured.view.phase === 'active' && ensured.view.activation === 'disarmed') this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
      if (same) this.inject(agent, 'resume')
    }
    if (same) return
    this.appendRun(session, run.state, CAMPAIGN_HELD_NOTE, undefined, this.goal.view(agent)?.id ?? null)
    this.host.card(session, TRANSCRIPT.campaignHeld(problem, verdict.waivable), 'The campaign is not done')
    this.host.rebuild(session)
    // The waiver approval is in the next body: the gate holds the goal then (`humanGates`).
    this.later(() => this.reconcileNow(session))
  }

  /**
   * The model completed the goal of a campaign run whose engine still has units to translate or
   * check (N10, model-not-handled: Flash has closed module tasks and completed the goal itself
   * before). The run is not finished: it gets a run goal again (the old one is complete), held for
   * the engine while the engine translates, with one notice, a transcript line and a run record in
   * the run's state. The third time in a run it pauses and says why, so it cannot loop.
   */
  private campaignNotDone(agent: AgentLike, memory: RunMemory): void {
    const session = agent.session
    const run = this.host.liveOf(session).run
    // A paused run stays as it is: Resume gives it a run goal again.
    if (run === null || run.state === 'paused' || memory.paused !== null) return
    const body = this.host.body(session)
    const now = this.deps.now()
    const translating = body?.campaign?.stage === 'running'
    const inFlight = body?.campaign?.totals.in_progress ?? 0
    memory.campaignCompletes += 1
    this.count('campaignCompletesRefused')
    if (memory.campaignCompletes >= CAMPAIGN_COMPLETES_MAX) {
      this.pauseBlocked(agent, iso(now), `The orchestrator marked the goal complete ${String(memory.campaignCompletes)} times while the campaign still has units to translate or check.`)
      return
    }
    const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body?.tasks ?? []).length, this.limitOf(session.id))))
    if (!ensured.ok) { this.pauseForError(agent, ensured.message); return }
    // While the engine translates, the root runs decision rounds only: the new goal is held as the campaign host holds it.
    if (translating && ensured.view.phase === 'active') {
      this.ownGoal(() => this.goal.block(agent, { code: ENGINE_BLOCK, message: ENGINE_MESSAGES.inFlight(inFlight) }))
    } else if (ensured.view.phase === 'active' && ensured.view.activation === 'disarmed') this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
    this.appendRun(session, run.state, CAMPAIGN_NOT_DONE_NOTE, undefined, ensured.view.id)
    this.host.card(session, TRANSCRIPT.campaignNotDone(now), 'The campaign is not done')
    try {
      agent.inject(this.deps.ports.message({ kind: 'notice', text: CAMPAIGN_NOT_DONE_NOTICE, summary: 'AIDLC: the campaign is not finished.' }))
    } catch (error) { this.host.logger.warn(`loop: the notice could not be injected: ${errorText(error)}`) }
    this.host.rebuild(session)
  }

  /**
   * Work this session did after the run finished (L1-av1, P3R3-4): it made a work-creating tool
   * call (`WORK_TOOLS`: a task write, a file write or edit, a shell command, a delegation) since
   * the finish, or since its last turn that ended with no open work. A turn that only reads, or an
   * idle root, never makes another session's open work its own; after a restart nothing counts.
   */
  private workedSinceFinish(memory: RunMemory): boolean {
    return memory.callsAtFinish !== null && memory.workCalls !== memory.callsAtFinish
  }

  /**
   * Does the body of a finished run hold open work that is this session work (P3R3-4, H2-16)? Each
   * piece of open work is judged once, when it is first seen: it is this session's (`ownOpen`)
   * only when the root's current turn wrote that task or plan file (`turnWork`: the task an
   * `aidlc_task_write` names, a path a file tool wrote, or a delegation or shell command that may
   * have written it); anything else is kept in `foreignOpen` (the plan of another session on the
   * same workspace, a task file added by hand, work that was open before this turn's first work
   * call, work that appears between that call and the end of the turn) and never counts, whatever
   * this session does later, unless a turn of this session writes that very task or file. An entry
   * goes when that work closes, so a task this session opens again is its own. An unreadable task
   * list says nothing (nothing kept, nothing dropped, no open work).
   */
  private ownOpenWork(memory: RunMemory, body: AidlcBody): boolean {
    const open = openWork(body)
    if (open === null) return false
    const now = new Set(open)
    for (const key of [...memory.foreignOpen]) if (!now.has(key)) memory.foreignOpen.delete(key)
    for (const key of [...memory.ownOpen]) if (!now.has(key)) memory.ownOpen.delete(key)
    const turn = memory.callsAtFinish !== null && memory.workCalls !== memory.callsAtFinish ? memory.turnWork : null
    if (turn !== null) for (const key of [...turn.base]) if (!now.has(key)) turn.base.delete(key)
    for (const key of open) {
      if (memory.ownOpen.has(key)) continue
      const known = memory.foreignOpen.has(key)
      // Work known as not this session's becomes its own only by a write that names it.
      if (turn !== null && wroteWork(turn, key, body, known || turn.base.has(key))) { memory.foreignOpen.delete(key); memory.ownOpen.add(key) }
      else memory.foreignOpen.add(key)
    }
    return open.some(key => memory.ownOpen.has(key))
  }

  /**
   * The finished run continues (L1-av1 "any task created or changed after the finish replaces the
   * Done card with a working state"): the same run id goes back to running, with a run goal (a new
   * one: the old one is complete), every count from zero, the reminder and a transcript line.
   */
  private reopen(agent: AgentLike, memory: RunMemory, body: AidlcBody): void {
    const session = agent.session
    const now = this.deps.now()
    const at = iso(now)
    memory.paused = null
    memory.held = null
    memory.heal.at = []
    memory.finishKey = null
    memory.finishByModel = false
    memory.finishFails = null
    memory.finishStale = 0
    memory.finishDeferred = null
    memory.callsAtFinish = null
    memory.foreignOpen.clear()
    memory.ownOpen.clear()
    memory.turnWork = null
    memory.doneShown = null
    memory.planNudged = false
    memory.finishNumbers = null
    memory.stall = null
    this.resetGateCount(session)
    const phase = currentPhase(body)
    const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body.tasks ?? []).length, this.limitOf(session.id))))
    if (!ensured.ok) {
      memory.paused = ensured.code === 'foreign'
        ? { reason: 'foreign', at, error: ensured.message, card: foreignGoalCard(at) }
        : { reason: 'no-goal', at, error: ensured.message, card: errorCard(at, ensured.message, false) }
      this.pauseRecord(session, sourcedNote('goal', ensured.message), ensured.code === 'foreign' ? RUN_CODE.foreign : RUN_CODE.noGoal, phase, ensured.view?.id ?? null)
      this.host.rebuild(session)
      return
    }
    this.appendRun(session, 'running', REOPEN_NOTE, phase, ensured.view.id)
    // An adopted run goal that is paused or blocked from before is resumed (H2-01); the limit or an error pauses the run instead.
    if (!this.resumeAdopted(agent, ensured.view)) return
    this.host.card(session, TRANSCRIPT.reopened(now), 'AIDLC run continues')
    this.inject(agent, 'resume')
    this.host.rebuild(session)
  }

  /** Task ids seen complete in this run (kept in step with the body: a task opened again leaves the set). */
  private noteClosed(memory: RunMemory, runId: string, body: AidlcBody): void {
    if (memory.closedRun === null || memory.closedRun.run !== runId) memory.closedRun = { run: runId, ids: new Set() }
    const ids = memory.closedRun.ids
    for (const task of body.tasks ?? []) {
      if (task.status === 'complete') ids.add(task.id)
      else ids.delete(task.id)
    }
  }

  private closedIds(memory: RunMemory, runId: string): ReadonlySet<number> {
    return memory.closedRun !== null && memory.closedRun.run === runId ? memory.closedRun.ids : new Set()
  }

  /** The done card this body gives (JSON), or null while work is open. */
  private doneJson(run: RunInfo, body: AidlcBody, live: AidlcLive, memory: RunMemory): string | null {
    return workOpen(body) ? null : JSON.stringify(this.doneCardOf(run, body, live, memory))
  }

  /** The host stops the run with a reason of its own. Nothing was asked of the person, and the card says so (`BLOCKED_NOT_ASKED`), also after a restart (`HOST_BLOCK_LEAD`). */
  private pauseBlocked(agent: AgentLike, at: Iso, message: string): void {
    const memory = this.memoryOf(agent.session.id)
    memory.paused = { reason: 'blocked', at, error: message, card: blockedCard(at, message, false) }
    memory.finishDeferred = null
    // The message may name a file (the plan file): it gets the blocker lead like the model's own words (R3-1).
    this.pauseRecord(agent.session, sourcedNote('blocker', message), RUN_CODE.blocked)
    this.host.rebuild(agent.session)
  }

  /** P3-5: the finish keeps failing (or a person must review the failing gate): paused so it does not loop. */
  pauseFinishLoop(agent: AgentLike, failing: { gate: GateKey; finding: string | null; person: boolean }): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const run = this.host.liveOf(session).run
    if (memory.paused !== null || run === null || !DRIVING_RUN.has(run.state)) return
    const at = iso(this.deps.now())
    memory.paused = { reason: 'finish', at, error: failing.finding, card: finishLoopCard(at, failing.gate, failing.finding, failing.person), gate: failing.gate }
    memory.finishFails = null
    this.pauseGoal(agent)
    this.pauseRecord(session, finishLoopNote(failing.gate, failing.person), RUN_CODE.finish(failing.gate, failing.person))
    this.host.rebuild(session)
  }

  /** The done card of a finished general run, from the current body and the run (also after a restart). */
  private doneCardOf(run: RunInfo, body: AidlcBody, live: AidlcLive, memory: RunMemory): NowCard {
    const ended = run.ended_at === null ? this.deps.now() : Date.parse(run.ended_at)
    const check = body.health.check
    const since = check.as_of === null ? null : Date.parse(check.as_of)
    const laterFailing = check.result === 'failed' && check.failing_hard.length > 0 && since !== null && since > ended
      ? { gates: check.failing_hard.map(gateLabel), since } : null
    return doneCard({
      key: `done:${run.id}`, at: run.ended_at ?? iso(ended), laterFailing,
      numbers: doneNumbers(body, this.closedIds(memory, run.id), memory.finishNumbers?.run === run.id ? memory.finishNumbers.numbers : null),
      agents: body.health.activity.agents, retried: live.team.history.filter(segment => segment.retryOf !== null).length,
      elapsedMs: Math.max(0, ended - Date.parse(run.started_at)), endedAt: ended,
    })
  }

  // ---- restart (A.3 step 8) -----------------------------------------------------------------------

  /** Registry hook: an agent appeared (new, opened at start, reopened, re-created, forked). */
  async onAgentCreated(agent: AgentLike, source: unknown): Promise<void> {
    if (this.disposed || !this.isRoot(agent.session) || this.seen.has(agent)) return
    this.seen.add(agent)
    try {
      const session = agent.session
      // A new agent for the session (a restart, a reopen): nothing injected before is ahead of it.
      const known = this.memory.get(session.id)
      if (known !== undefined) known.reminder = { key: null, dirty: false, fresh: false }
      // A brand-new session has no history to read for the person's switch (any other source is
      // read from its stored log on the first message that needs it: resume, fork, plugin start).
      if (source === 'startup' && session.header.isSeeded !== true) this.autoStart.fresh(session.id)
      if (!this.host.isActive(session)) return
      const live = this.host.liveOf(session)
      const run = live.run
      if (run === null) return
      // A fork that drives its run itself (a campaign it took over: the campaign host's driving
      // record; a general run the person resumed in the fork: the resume record, both in the fork's
      // own part of the log) is not paused as a fork again on a plugin start or a restart (R4-3, H2-10).
      const forked = session.header.isSeeded === true && source !== 'resume' && !(await this.drivesOwn(session, run.id))
      if (this.disposed || this.host.liveOf(session).run?.id !== run.id) return
      if (DRIVING_RUN.has(run.state)) {
        // A fork, or a second live session on the same run, never drives it (S2-2).
        if (forked || this.otherDriver(session, run.id)) { this.pauseFork(agent, forked); return }
        await this.restart(agent)
      } else if (run.state === 'paused' && this.memoryOf(session.id).paused === null) {
        // A run paused before the restart keeps its pause; the card is rebuilt from the run record's
        // note (why it was paused) and the goal, as it was before the restart.
        const record = await (this.deps.ports.lastRun?.(session) ?? Promise.resolve(null)).catch(() => null)
        const memory = this.memoryOf(session.id)
        if (memory.paused !== null || this.host.liveOf(session).run?.state !== 'paused') return
        const was = record?.state === 'paused' ? record : null
        memory.paused = pausedFromRecord(was?.note ?? null, this.goal.view(agent), this.host.body(session), iso(this.deps.now()), this.limitOf(session.id), was?.code ?? null)
        this.host.rebuild(session)
      }
    } finally {
      this.ready.add(agent)
    }
  }

  /**
   * Did this session itself write a driving record of the run after its fork point (the campaign
   * host's take-over record, or a record of the run it drove since)? Read from the stored log once
   * per created agent; only the events after the inherited prefix count (the `session/end-seed`
   * marker, else the session's `inheritedEventCount`). False when the log cannot be read.
   */
  private async drivesOwn(session: SessionLike, runId: string): Promise<boolean> {
    const events = await (this.deps.ports.events?.(session) ?? Promise.resolve(null)).catch(() => null)
    if (events === null) return false
    let start = -1
    for (let index = events.length - 1; index >= 0; index--) {
      if ((events[index] as { type?: unknown } | null)?.type === 'session/end-seed') { start = index + 1; break }
    }
    if (start < 0) {
      const inherited = (session as unknown as { inheritedEventCount?: unknown }).inheritedEventCount
      if (typeof inherited !== 'number' || inherited <= 0) return false
      start = inherited
    }
    return events.slice(start).some(event => {
      const entry = event as { type?: unknown; data?: { id?: unknown; state?: unknown } } | null
      return entry?.type === 'plugin:aidlc/run' && entry.data?.id === runId && typeof entry.data.state === 'string' && DRIVING_RUN.has(entry.data.state as RunState)
    })
  }

  /**
   * A fork with a driving run, or a second session on a run another one drives: paused with its own
   * card, no goal call (S2-2). Only a fork is called a fork (adv 2 r2 R2-6): an original that is
   * reopened while another session drives its run says that instead.
   */
  private pauseFork(agent: AgentLike, forked: boolean): void {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    memory.paused = forked ? { reason: 'fork', at, error: null, card: forkPauseCard(at) } : { reason: 'other-driver', at, error: null, card: otherDriverPauseCard(at) }
    this.pauseRecord(session, forked ? FORK_NOTE : OTHER_DRIVER_NOTE, forked ? RUN_CODE.fork : RUN_CODE.otherDriver)
    this.host.rebuild(session)
    this.inject(agent, 'fork')
  }

  private async restart(agent: AgentLike): Promise<void> {
    const session = agent.session
    const host = this.host
    const memory = this.memoryOf(session.id)
    const first = host.liveOf(session).run
    let view = this.goal.view(agent)
    // A campaign whose goal the engine holds resumes its units by itself (requests/A13.md item 4).
    if (first !== null && isCampaignRunId(first.id) && engineOwned(view)) return
    if (!host.settings().autoResume) {
      // The run goal is active and armed: the process did not restart (activation is process
      // memory), the plugin was only started again and the goal's rounds go on. Nothing is paused
      // under a "Cortex restarted" card (H2-11): the body is read again and the state is injected.
      if (view !== undefined && isRunGoal(view) && view.phase === 'active' && view.activation === 'armed') {
        await host.refresh(session)
        if (!this.disposed && this.agentOf(session) === agent) this.inject(agent, 'resume')
        return
      }
      // Paused with Resume, and no goal call (decided before the body is rebuilt, so nothing resumes meanwhile).
      const at = iso(this.deps.now())
      memory.paused = { reason: 'restart', at, error: null, card: restartPauseCard(at) }
      this.pauseRecord(session, RESTART_NOTE, RUN_CODE.restart)
      this.count('restartPaused')
      await host.refresh(session)
      host.rebuild(session)
      return
    }
    // The body is rebuilt from disk before anything moves (A.3 step 8).
    await host.refresh(session)
    const live = host.liveOf(session)
    const run = live.run
    if (run === null || !OPEN_RUN.has(run.state) || memory.paused !== null) return
    // Two sessions on one run reopened together: the first one drives it.
    if (this.otherDriver(session, run.id)) { this.pauseFork(agent, false); return }
    const body = host.body(session)
    memory.prevBody = body
    view = this.goal.view(agent)
    if (view === undefined && run.kind === 'general' && !this.hasWork(body)) {
      // The run was waiting for a request when the session stopped: it still waits.
      memory.waitingForRequest = true
      return
    }
    // The run's goal completed (the model, or a stop between the completion and the finished
    // record): the finish runs, never a new goal on a finished plan (P3-11).
    if (view !== undefined && isRunGoal(view) && view.phase === 'complete') { await this.finish(agent, true); return }
    const questions = this.deps.ports.questions(session)
    // The approvals that hold this run (`holding`): a module design approval of a campaign past its design holds nothing.
    const holding = this.holding(memory, run, body)
    const gateOpen = holding.length > 0 || questions.length > 0 || (view?.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK)
    if (gateOpen) {
      // A.3 step 8 "no human gate is open" read with step 4 (notes/A11.md decision 26): the goal comes
      // back active and disarmed, and nothing else would ever arm it. When nothing else can proceed
      // it is blocked with aidlc-gate, so the gate's close releases it; otherwise it is resumed, as
      // step 4 keeps the goal running while another task is ready.
      if (view !== undefined && isRunGoal(view) && view.phase === 'active' && view.activation === 'disarmed') {
        const nothingElse = questions.length > 0 || nothingProceeds(body, holding)
        if (nothingElse) this.ownGoal(() => this.goal.blockForGate(agent, gateWhy(questions, holding)))
        else {
          const resumed: GoalOutcome = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
          if (!resumed.ok) {
            if (resumed.code === 'limit') this.pauseForLimit(agent)
            else this.pauseForError(agent, resumed.message)
            return
          }
          if (!kitHeld(resumed.view)) this.count('restartResumed')
        }
      }
      this.inject(agent, 'resume')
      return
    }
    if (view === undefined || (view.phase === 'complete' && !isRunGoal(view))) {
      const ensured = this.ownGoal(() => this.goal.ensure(agent, roundCap((body?.tasks ?? []).length, this.limitOf(session.id))))
      if (!ensured.ok) { this.pauseForError(agent, ensured.message); return }
      view = ensured.view
    } else if (!isRunGoal(view)) return
    if (!resumable(view)) { this.inject(agent, 'resume'); return }
    const resumed: GoalOutcome = this.ownGoal(() => this.goal.resume(agent, this.limitOf(session.id)))
    if (!resumed.ok) {
      if (resumed.code === 'limit') this.pauseForLimit(agent)
      else this.pauseForError(agent, resumed.message)
      return
    }
    // A goal the kit wait keeps blocked was not resumed: the kit's return resumes it (L4-av1).
    if (!kitHeld(resumed.view)) this.count('restartResumed')
    this.inject(agent, 'resume')
  }

  // ---- the state reminder -----------------------------------------------------------------------

  /** The loop's reminder part: phase, next ready task, failing gate (null when the session runs no loop). */
  reminderPart(session: SessionLike): string | null {
    if (!this.host.isActive(session) || this.host.isChild(session)) return null
    const live = this.host.liveOf(session)
    if (live.run === null || !OPEN_RUN.has(live.run.state)) return null
    const body = this.host.body(session)
    // While the run waits for the kit the reminder says only that: stop, end the turn, the person retries (L4-av1).
    const kit = campaignRun(live.run) ? null : kitWaitOf(body)
    if (kit !== null) return kitReminderText(kit)
    const text = reminderText(reminderState(this.reminderBody(session, body), this.phaseMemory(session), campaignOwnsTasks(live.run, body)))
    // The campaign host said the campaign is not done (P3R4-2): the reminder says why, once per change.
    const hold = this.memory.get(session.id)?.campaignHold ?? null
    return hold === null || hold.run !== live.run.id ? text : [text, campaignHeldLine(hold.problem, hold.waivable)].join('\n')
  }

  /** The body the reminder reads: an approval the person just decided is not waited for any more (H2-13). */
  private reminderBody(session: SessionLike, body: AidlcBody | null): AidlcBody | null {
    const memory = this.memory.get(session.id)
    return body === null || memory === undefined ? body : this.seenBody(memory, body, false)
  }

  /**
   * The reminder now and its change key: a hash of the triple (phase, next task, failing gate and
   * finding) and of the joined parts (the campaign stage line). The parts hold no run state, so a
   * switch between running, held and waiting is not a change (D.2 "plus or minus 0").
   */
  private reminderNow(session: SessionLike): { text: string; key: string } {
    const text = capReminder(this.host.reminder(session))
    if (text === '') return { text, key: '' }
    // While the run waits for the kit the reminder holds no run state, so a moving body is no change (L4-av1).
    const state = this.kitProblem(session) === null ? JSON.stringify(reminderState(this.reminderBody(session, this.host.body(session)), this.phaseMemory(session), campaignOwnsTasks(this.host.liveOf(session).run, this.host.body(session)))) : 'kit'
    const key = createHash('sha256').update(state).update('\u0000').update(text).digest('hex').slice(0, 32)
    return { text, key }
  }

  /**
   * Inject the reminder: `change` only when the text differs from the last injected one; the
   * forced kinds (start, compaction, resume, fork) always. One row per injection, collapsed (a
   * `snapshot` context with the `aidlc:resume` section).
   */
  inject(agent: AgentLike, why: 'change' | 'start' | 'compaction' | 'resume' | 'fork'): boolean {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const { text, key } = this.reminderNow(session)
    memory.reminder.dirty = false
    if (text === '') return false
    if (why === 'change' && key === memory.reminder.key) return false
    // The same text is already ahead of the model (injected since the last root turn ended, no
    // compaction since): a start or a resume right after it does not splice a second copy (L3-av1:
    // the restart path and the resume path each injected it, and the next turn got it twice).
    if ((why === 'start' || why === 'resume') && key === memory.reminder.key && memory.reminder.fresh) { this.count('reminderDeduped'); return false }
    try {
      // A snapshot that is still queued (no step has taken it) is replaced by this one: the model
      // gets one current state per round, never a pile of older ones that contradict it (L5-aw1).
      const message = this.deps.ports.message({ kind: 'reminder', text })
      if (this.deps.ports.supersedeReminder?.(agent, message) === true) this.count('reminderSuperseded')
      else agent.inject(message)
    } catch (error) {
      this.host.logger.warn(`loop: the state reminder could not be injected: ${errorText(error)}`)
      return false
    }
    memory.reminder.key = key
    memory.reminder.fresh = true
    this.host.counters.reminderInjections += 1
    if (why === 'change') this.count('stateChanges')
    else if (why === 'compaction') this.count('reminderCompactions')
    else this.count('reminderForced')
    return true
  }

  // ---- stop guard (A.3 step 7) --------------------------------------------------------------------

  /**
   * `agent/turn-stopping` of a governed root: the kit's stop guard, with a per-task backoff and a
   * visible `held` state. The guard is spawned only when it can block (D.2 "Turn path"): never a
   * second time in a turn it already steered (the kit answers `stop_hook_active` with 0 at once),
   * and never without a hard reviewable gate in the config (minimal and standard profiles). The
   * hold ends when the guard stops blocking (P3-9).
   *
   * The guard is not asked while the run waits for a person (H2-02): a missing review is exactly
   * what the person is asked for, and the turn is meant to end. What the root is told is the host's
   * own sentence around the gate's reason lines (`stopGuardSteer`, H6-1), never the kit's text: the
   * kit names review commands that are closed in Cortex and a waiver that would pass a hard review
   * gate without a person.
   */
  async onTurnStopping(agent: AgentLike, turn: number, signal: AbortSignal | undefined): Promise<void> {
    const session = agent.session
    if (this.disposed || !this.isRoot(session) || !this.host.isActive(session)) return
    const live = this.host.liveOf(session)
    if (live.run === null || !OPEN_RUN.has(live.run.state) || live.run.state === 'paused') return
    const memory = this.memoryOf(session.id)
    if (memory.steeredTurn === turn) return
    // The run waits for the kit (L4-av1): the guard cannot run, and the turn is meant to end.
    if (this.kitProblem(session) !== null) { this.releaseHeld(session, memory); return }
    const body = this.host.body(session)
    if (!stopGuardCanBlock(body)) { this.releaseHeld(session, memory); return }
    if (this.waitsForPerson(agent, memory, live.run, body)) { this.releaseHeld(session, memory); return }
    const payload = { session_id: session.id, hook_event_name: 'Stop', stop_hook_active: false }
    const outcome = await this.host.kit(this.host.rootOf(session), { kind: 'guard', which: 'stop-guard', payload: JSON.stringify(payload) }, signal === undefined ? {} : { signal })
    if (!outcome.ok || outcome.code !== 0) return
    const raw = stopBlockOf(outcome.stdout)
    if (raw === null) { this.releaseHeld(session, memory); return }
    if (memory.steeredTurn === turn || signal?.aborted === true) return
    const task = taskOf(raw)
    // Only the gate's reason lines are kept, cut for the model; the kit's instructions never go on.
    const reasons = stopGuardReasons(raw)
    const reason = reasons.length === 0 ? HELD_NO_REASON : reasons.join(' ')
    const key = task === null ? 'run' : String(task)
    const now = this.deps.now()
    const last = memory.steers.get(key)
    if (last !== undefined && now - last < STEER_BACKOFF_MS) {
      // Within the backoff: no second steer; the run shows `held` with what is missing.
      if (memory.held === null) {
        memory.held = { task, reason: clip(reason, 600), at: iso(now) }
        this.count('stopHeld')
        // The reason is the kit's text: it never stands as a run record note by itself (R3-1).
        if (live.run.state === 'running') this.appendRun(session, 'held', sourcedNote('guard', reason))
        this.host.rebuild(session)
      }
      return
    }
    memory.steers.set(key, now)
    memory.steeredTurn = turn
    this.count('stopSteers')
    agent.steer(this.deps.ports.message({ kind: 'notice', text: stopGuardSteer(task, reasons), summary: 'AIDLC: a task in review waits for the review of a person.' }))
  }

  /**
   * Does the run wait for a person now, so that a turn of the root is meant to end (H2-02)? The
   * goal is blocked for a human gate, an approval is open and no task can go on, or the full check
   * fails a gate only a person's review passes.
   */
  private waitsForPerson(agent: AgentLike, memory: RunMemory, run: RunInfo, body: AidlcBody | null): boolean {
    const view = this.goal.view(agent)
    if (view !== undefined && view.phase === 'blocked' && view.blockedReason?.code === GATE_BLOCK) return true
    const approvals = this.holding(memory, run, body)
    if (approvals.length > 0 && nothingProceeds(body, approvals)) return true
    return body !== null && finishGate(body)?.person === true
  }

  /** The stop guard no longer blocks: the hold ends now, not at a turn start 10 minutes later. */
  private releaseHeld(session: SessionLike, memory: RunMemory): void {
    if (memory.held === null) return
    memory.held = null
    this.later(() => this.reconcileNow(session))
  }

  // ---- the Now card and approvals ---------------------------------------------------------------

  /** The Now card of an open kit approval (design, checkpoint, kit question), with its priority. */
  private approvalNow(memory: RunMemory, run: RunInfo, body: AidlcBody | null, approval: Approval, at: Iso, others: boolean): NonNullable<BodyContribution['now']> {
    const task = approval.task === null ? null : (body?.tasks ?? []).find(entry => entry.id === approval.task) ?? null
    // The last click on this approval was refused by the kit: the card says why (L6-av1).
    const problem = memory.approveFailed !== null && memory.approveFailed.id === approval.id ? memory.approveFailed.problem : null
    // A campaign that is translating or integrating: the card names the task and does not say nothing is built (L6-av1).
    const stage = body?.campaign?.stage ?? null
    const translating = campaignRun(run) && (stage === 'running' || stage === 'integrating')
    // A general run whose plan already has tasks: the card names the task too, and says that the
    // rest goes on only when another task is ready (L2-aw1: "Planning starts once you approve"
    // beside a plan of seven tasks).
    const planned = !campaignRun(run) && approval.task !== null && (body?.tasks ?? []).length > 0
    const underWay = translating || planned
    const alone = planned && nothingProceeds(body, this.holding(memory, run, body))
    // The card keeps the time it was first shown: a rebuild (a nonce, a refused click) never restamps it (L6-aw1).
    const since = memory.approvalAt.get(approval.id) ?? at
    memory.approvalAt.set(approval.id, since)
    const campaign = approval.id.startsWith(CAMPAIGN_APPROVAL_PREFIX)
    const made = approval.kind === 'design' ? designCard(since, approval, task, approval.task !== null && memory.revised.has(approval.task), { underWay, alone, problem, changes: problem !== null && memory.approveFailed?.changes === true, recorded: problem !== null && memory.approveFailed?.recorded === true, campaign, refactor: campaign && refactorCampaign(body) })
      : approval.kind === 'checkpoint' ? checkpointCard(since, approval) : questionCard(since, approval, approval.question === null ? null : 'A step of the kit run waits for your answer.', others)
    const card = problem === null || approval.kind === 'design' ? made : { ...made, detail: clip(`Your approval was not recorded. ${problem}`, 600) }
    // The campaign host shows its own card for its design approval (one above this priority). It
    // knows nothing of a click the route refused, so while there is a reason to show, this card
    // goes in front of it: the person never keeps "Approve design" on offer with no word why (L6-aw1).
    return { card, priority: campaign && problem !== null ? NOW_PRIORITY.approval + REFUSED_OVER_CAMPAIGN : NOW_PRIORITY.approval }
  }

  /** Registry Now provider: setup, questions, approvals, paused, outside the pane, held, done (A.3, FINAL-DESIGN 5.4, 9.2, 9.6). */
  contribution(input: NowProviderInput): BodyContribution | null {
    const { session, live, body } = input
    if (!this.isRoot(session)) return null
    const memory = this.memoryOf(session.id)
    const at = iso(this.deps.now())
    memory.providerApprovals = (body?.approvals ?? []).map(approval => approval.id).sort().join(',')
    const installed = body?.workspace.installed ?? true
    memory.providerInstalled = body === null ? null : installed
    memory.providerCampaign = (body?.campaign ?? null) !== null
    memory.providerView = this.campaignView(session)
    if (!installed) {
      const id = setupApprovalId(session.id)
      const approval: Approval = { id, nonce: '', kind: 'setup', task: null, gate: null, run: null, node: null, question: null, options: [], command: null }
      return { now: { card: setupCard(at, body?.workspace.name ?? 'this workspace', id), priority: NOW_PRIORITY.approval }, approvals: [approval] }
    }
    const questions = memory.questions.map(questionApproval)
    const run = live.run
    // Open tool permission requests of an open or finished run: each is an approval answered in the chat (L1-aw1, L9-aw1).
    const asks = run !== null && (OPEN_RUN.has(run.state) || run.state === 'finished') ? this.shownPermissions(memory) : []
    const out: BodyContribution = { approvals: asks.length === 0 ? questions : [...questions, ...asks.map(ask => permissionApproval(ask, this.askerOf(ask, live)))], stopHeld: memory.held?.reason ?? null }
    memory.doneShown = null
    // The G-VAL waiver (N15): offered while the campaign host holds the finish on G-VAL alone.
    const waiver = this.waiverOf(memory, run)
    if (waiver !== null) out.approvals = [...out.approvals ?? [], waiver]
    const others = (live.team.live ?? []).length > 0
    // An open question of the orchestrator, or a tool permission request, comes before everything the
    // run shows, the Done card included (L9-aw1: a finished run with an open ask_user_question read
    // "Done ... Nothing needed from you" while the map said "Asking you a question"; FINAL-DESIGN 5.4
    // "the card must agree with the pane"). The Done card comes back once it is answered.
    if (run !== null && (OPEN_RUN.has(run.state) || run.state === 'finished')) {
      const first = questions[0]
      const ask = asks[0]
      // An open kit design or checkpoint approval keeps the Now card while a question or a tool
      // permission request is open too (L2-aw1, H2-07: the approval is given in the pane only, and
      // the other card left no "Approve design" anywhere). The question or the request stays in
      // the chat and in the approvals; its card comes back when the approval closes.
      const held = (first !== undefined || ask !== undefined) && OPEN_RUN.has(run.state) && waiver === null
        ? this.holding(memory, run, body).find(entry => !isWaiverApproval(entry) && (entry.kind === 'design' || entry.kind === 'checkpoint')) : undefined
      if (held !== undefined) {
        const made = this.approvalNow(memory, run, body, held, at, others)
        out.now = { ...made, card: { ...made.card, detail: clip(`${made.card.detail} ${first !== undefined ? ALSO_ASKED : ALSO_PERMISSION}`, 600) } }
        return out
      }
      if (first !== undefined) {
        const question = memory.questions[0]!
        out.now = { card: questionCard(at, first, question.detail ?? null, others), priority: NOW_PRIORITY.question }
        return out
      }
      if (ask !== undefined) {
        // Another agent is at work when one is live that has no request open itself.
        const asking = new Set(asks.map(entry => entry.session))
        const working = (live.team.live ?? []).some(tag => !asking.has(tag.agentId))
        out.now = { card: permissionCard(ask, this.askerOf(ask, live), asks.length - 1, working), priority: NOW_PRIORITY.question }
        return out
      }
    }
    // The Done card only while no work is open (L1-av1), rebuilt from this body every time.
    if (run !== null && run.state === 'finished' && run.kind === 'general' && body !== null && !workOpen(body)) {
      const done = this.doneCardOf(run, body, live, memory)
      memory.doneShown = JSON.stringify(done)
      out.now = { card: done, priority: NOW_PRIORITY.done }
      if (memory.outside !== null) out.now = { card: memory.outside, priority: OUTSIDE_PRIORITY }
      return out
    }
    if (run === null || !OPEN_RUN.has(run.state)) {
      if (memory.outside !== null) out.now = { card: memory.outside, priority: OUTSIDE_PRIORITY }
      return out
    }
    if (waiver !== null) {
      const since = memory.approvalAt.get(waiver.id) ?? at
      memory.approvalAt.set(waiver.id, since)
      out.now = { card: waiverCard(since, waiver, memory.campaignHold!.problem, refactorCampaign(body)), priority: NOW_PRIORITY.approval }
      return out
    }
    const kit = this.holding(memory, run, body).filter(entry => !isWaiverApproval(entry))
    const approval = kit[0]
    if (approval !== undefined) {
      out.now = this.approvalNow(memory, run, body, approval, at, others)
      return out
    }
    // A design the person sent back with a note is being revised (H2-03, the mockup's
    // requestChanges): the working card, and no approval on offer until the revision is made.
    if (memory.paused === null && memory.revising.size > 0) {
      const revising = (body?.approvals ?? []).find(entry => memory.revising.has(entry.id))
      if (revising !== undefined) {
        out.now = { card: revisingCard(memory.revising.get(revising.id)!.at, revising.id), priority: NOW_PRIORITY.approval }
        return out
      }
    }
    if (memory.paused !== null) {
      const paused = memory.paused
      // A session that only shows a campaign (a fork, a second session): the campaign host's view
      // card says so and how to continue it here; the pause card of the loop, whatever its reason (a
      // fork of a paused run inherits a person, error or limit pause), does not hide it (R3-2, a3-r2).
      if (memory.providerView && memory.providerCampaign) return out
      // The pause stops no agent: the error card says how many are still at work (H6-7).
      const card = paused.card ?? errorCard(paused.at, paused.error ?? UNKNOWN_ERROR, this.deps.ports.continuation(session) !== null, (live.team.live ?? []).length)
      out.now = { card, priority: NOW_PRIORITY.paused }
      return out
    }
    if (memory.outside !== null) { out.now = { card: memory.outside, priority: OUTSIDE_PRIORITY }; return out }
    if (memory.held !== null) out.now = { card: heldCard(memory.held.at, memory.held.task, memory.held.reason), priority: NOW_PRIORITY.held }
    return out
  }

  /** The waiver approval of the run while the campaign host holds its finish on G-VAL alone (N15), or null. */
  waiverOf(memory: RunMemory, run: RunInfo | null): Approval | null {
    const hold = memory.campaignHold
    if (hold === null || !hold.waivable || run === null || run.id !== hold.run || !DRIVING_RUN.has(run.state)) return null
    return { id: waiverApprovalId(run.id), nonce: '', kind: 'checkpoint', task: null, gate: null, run: run.id, node: 'gval', question: hold.problem, options: [], command: null }
  }

  /**
   * The person accepted the evidence as it is (N15, the approve route; Cortex's own step): the run goal
   * completes and the finished record carries exactly `WAIVER_NOTE`, which the campaign host reads
   * as the waiver. The route is the only caller; no model tool reaches it.
   */
  acceptEvidence(agent: AgentLike, runId: string): boolean {
    const session = agent.session
    const memory = this.memoryOf(session.id)
    const live = this.host.liveOf(session)
    if (live.run === null || live.run.id !== runId || this.waiverOf(memory, live.run) === null) return false
    const view = this.goal.view(agent)
    if (view !== undefined && isRunGoal(view) && view.phase !== 'complete') this.ownGoal(() => this.goal.complete(agent))
    memory.campaignHold = null
    memory.finishFails = null
    memory.finishDeferred = null
    memory.doneShown = null
    memory.callsAtFinish = memory.workCalls
    memory.foreignOpen.clear()
    // As `finish` does: work from before this finish is never read as new own work that reopens the run (R3-10).
    memory.ownOpen.clear()
    memory.turnWork = null
    const body = this.host.body(session)
    if (body !== null) memory.finishNumbers = { run: runId, numbers: doneNumbers(body, this.closedIds(memory, runId)) }
    memory.approvalAt.delete(waiverApprovalId(runId))
    this.appendRun(session, 'finished', WAIVER_NOTE, null, undefined, RUN_CODE.waiver)
    this.stopTimers(session.id)
    this.host.rebuild(session)
    return true
  }

  // ---- teardown -----------------------------------------------------------------------------------

  private stopTimers(sessionId: string): void {
    const memory = this.memory.get(sessionId)
    if (memory === undefined) return
    if (memory.heal.timer !== null) this.deps.clearTimer(memory.heal.timer)
    memory.heal.timer = null
    memory.heal.scheduled = false
    this.stopKitRetry(memory)
  }

  dispose(): void {
    this.disposed = true
    this.unlink()
    for (const memory of this.memory.values()) this.dropDecided(memory)
    for (const id of this.memory.keys()) this.stopTimers(id)
    for (const memory of this.memory.values()) for (const ask of memory.permissions.values()) if (ask.timer !== null) { this.deps.clearTimer(ask.timer); ask.timer = null }
  }

  /** Register everything with the core (E.5). Returns the disposer. */
  register(registries: Registries, actions: { register(registries: Registries): (() => void)[] }, guardRule: Parameters<Registries['registerGuardRule']>[0]): () => void {
    const off: (() => void)[] = []
    off.push(...actions.register(registries))
    off.push(registries.registerGuardRule(guardRule))
    off.push(registries.registerGuardRule(call => this.askGuard(call)))
    off.push(registries.registerNowProvider(input => this.contribution(input)))
    off.push(registries.registerStateReminder({ ...REMINDER_PART, text: session => this.reminderPart(session) }))
    off.push(registries.onTurnEnd((session, agent, event) => this.onTurnEnd(session, agent, event)))
    off.push(registries.onAgentCreated((agent, info) => { void this.track(this.onAgentCreated(agent, info.source)) }))
    off.push(registries.onBodyChanged((session, change) => this.onBodyChanged(session, change.body)))
    return () => {
      this.dispose()
      for (const dispose of off.reverse()) { try { dispose() } catch { /* already gone */ } }
    }
  }
}

const baseName = (path: string): string => path.replace(/\\/gu, '/').split('/').filter(Boolean).pop()?.toLowerCase() ?? ''

/** Did a file tool of the turn write the file with this name? */
function wrotePath(paths: readonly string[], file: string): boolean {
  const name = baseName(file)
  return name !== '' && paths.some(path => path === name || path.endsWith(`/${name}`))
}

/**
 * Did the root's turn write this open work (H2-16)? A task: an `aidlc_task_write` that names it, or
 * a file tool that wrote its task file. A plan: a file tool that wrote the plan file. Unless
 * `exact` (work that was open before, or is known as another's), also what the turn may have
 * written without naming it: a new task, a delegation, a shell command that names tasks or plans.
 */
function wroteWork(turn: NonNullable<RunMemory['turnWork']>, key: string, body: AidlcBody, exact: boolean): boolean {
  if (key.startsWith('task:')) {
    const id = Number(key.slice('task:'.length))
    if (turn.ids.has(id)) return true
    const file = (body.tasks ?? []).find(task => task.id === id)?.file
    if (file !== undefined && wrotePath(turn.paths, file)) return true
    return !exact && turn.anyTask
  }
  return wrotePath(turn.paths, key.slice('plan:'.length)) || (!exact && turn.anyPlan)
}

/** The setup approval of a session (kind `setup`; the core fills its nonce). */
export const setupApprovalId = (sessionId: string): string => `setup:${sessionId}`.slice(0, 200)

/**
 * The approvals that hold the run for a person. A campaign run whose campaign design is approved
 * (the engine is past the design: running, integrating, done) is not held for the design approval
 * of a module task (a task the campaign host maps to a module, `Task.module`): the campaign design
 * approval covers them, and the engine does not wait for them either (requests/A13.md item 38).
 */
export function heldApprovals(run: RunInfo | null, body: AidlcBody | null): Approval[] {
  const all = humanApprovals(body)
  if (run === null || !campaignRun(run)) return all
  const stage = body?.campaign?.stage ?? null
  if (stage !== 'running' && stage !== 'integrating' && stage !== 'done') return all
  const modules = new Set((body?.tasks ?? []).filter(task => task.module !== null && task.module !== undefined).map(task => task.id))
  return all.filter(approval => !(approval.kind === 'design' && approval.task !== null && !approval.id.startsWith(CAMPAIGN_APPROVAL_PREFIX) && modules.has(approval.task)))
}

/** The first design approval of a kit task (never the campaign's own design approval). */
const kitDesignApproval = (approvals: readonly Approval[]): Approval | undefined =>
  approvals.find(entry => entry.kind === 'design' && entry.task !== null && !entry.id.startsWith(CAMPAIGN_APPROVAL_PREFIX))

/** Is the goal blocked by the kit wait (L4-av1)? */
const kitHeld = (view: GoalViewLike): boolean => view.phase === 'blocked' && view.blockedReason?.code === KIT_BLOCK

/** The aidlc-gate block message: the first open question, else the first approval, in plain words. */
function gateWhy(questions: readonly OpenQuestion[], approvals: readonly Approval[]): string {
  const head = approvals[0]
  if (questions[0] !== undefined) return clip(questions[0].question, 400)
  if (head === undefined || head.kind !== 'design') return 'Waiting for a person'
  // The campaign's design approval blocks with the campaign's own words, so the campaign host can lift the gate.
  return head.id.startsWith(CAMPAIGN_APPROVAL_PREFIX) ? DESIGN_GATE_MESSAGE : `Design approval for Task ${String(head.task ?? '')}`
}

/**
 * Has the stop guard's hold on a task lost its reason (P3-9)? The task closed, or every hard
 * reviewable gate on it has an approving review record. A hold that names no task ends when the
 * guard stops blocking (the guard is asked again at every turn stop).
 */
export function heldResolved(body: AidlcBody, task: number | null): boolean {
  if (task === null) return false
  const found = (body.tasks ?? []).find(entry => entry.id === task)
  if (found === undefined || !isOpenTask(found)) return true
  const reviewable = found.gates.filter(gate => REVIEWABLE_GATES.has(gate.key) && gate.state === 'hard')
  return reviewable.length > 0 && reviewable.every(gate => found.reviews.some(review => review.gate === gate.key && review.state === 'approve'))
}

/** What the finish waits on: the task statuses, the full check's verdict per gate and the kit's health (not the check's time). */
export function finishKeyOf(body: AidlcBody): string {
  const check = body.health.check
  // A campaign block adds what the campaign host judges at the finish (P3R4-2): its stage, parked
  // units and evidence, so a finish the campaign held is tried again when they move.
  const campaign = body.campaign ?? null
  return JSON.stringify([(body.tasks ?? []).map(task => [task.id, task.status]), check.failing_hard, GATE_TABLE.map(gate => check.gates[gate.key] ?? null), body.kit.ok,
    campaign === null ? null : [campaign.stage, campaign.totals.parked, campaign.totals.failed, campaign.evidence]])
}

/** A design record's seal, as `RunMemory.seals` keeps it. */
export const sealKey = (task: number, sealedAt: string): string => `${String(task)}:${sealedAt}`

/** An approval found with no sign of who made it: the trace keys that would cover it, and its record's seal (null for a kit run approval). */
export interface OutsideFound { keys: string[]; what: string; task: number | null; seal: string | null }

/** Does a review record say APPROVE (approved now, or approved and gone stale since)? */
export function approves(review: { state: string; verdict: string | null }): boolean {
  return review.state === 'approve' || (review.verdict ?? '').trim().toUpperCase() === 'APPROVE'
}

/**
 * Human design records that approve now and did not before (P1-2, adv 1 r2), between the last body
 * whose task list was known (`before`) and this one. Whether the host recorded them is judged by
 * the caller (`RootMemory.claim`).
 *
 * A record is new when its task was not in the earlier body (a task file written together with its
 * approval, R2-4), had no design record there, had one with another seal, or had one with the same
 * seal that was not a valid approval there: a request for changes rewritten to APPROVE under its
 * old seal, an APPROVE whose seal was incomplete (`unsealed`) and was completed under the same
 * time, or a stale one (R2-3). The verdict text alone never makes the earlier record an approval.
 * It is not new when this session has seen that seal on a valid approval (`seen`, `sealKey`): a
 * record that went stale (its design doc was edited) and came back to approve with the same seal
 * was sealed by nobody, and a task that left the list and came back brings nothing new. A record
 * first seen stale after the baseline is not in `seen`, so its return to approve is new.
 */
export function outsideDesigns(before: AidlcBody, body: AidlcBody, seen: ReadonlySet<string> = new Set()): OutsideFound[] {
  const out: OutsideFound[] = []
  const earlier = before.tasks
  if (earlier === null || earlier === undefined) return out
  for (const task of body.tasks ?? []) {
    const review = task.reviews.find(entry => entry.gate === 'design')
    if (review === undefined || review.state !== 'approve' || review.mode !== 'human') continue
    const was = earlier.find(entry => entry.id === task.id)?.reviews.find(entry => entry.gate === 'design')
    if (was !== undefined && was.state === 'approve' && was.sealed_at === review.sealed_at) continue
    if (review.sealed_at !== null && seen.has(sealKey(task.id, review.sealed_at))) continue
    out.push({ keys: [`design:${String(task.id)}`], what: `Design for Task ${String(task.id)}`, task: task.id, seal: review.sealed_at })
  }
  return out
}

/**
 * Kit run checkpoints and questions that closed between two bodies with no sign they were refused
 * or abandoned (P1-2): gone from the approvals while the kit still lists the run with the node no
 * longer waiting.
 */
export function outsideRunApprovals(before: AidlcBody, body: AidlcBody, resume: KitResume | null): OutsideFound[] {
  const out: OutsideFound[] = []
  if (resume === null || !body.kit.ok) return out
  for (const approval of humanApprovals(before)) {
    if (approval.kind === 'design' || approval.run === null || body.approvals.some(entry => entry.id === approval.id)) continue
    if (!resume.runs.some(run => run.id === approval.run) || openInKit(approval, resume)) continue
    const what = `${approval.kind === 'checkpoint' ? 'Checkpoint' : 'Question'} ${approval.node ?? ''} of run ${approval.run}`
    out.push({ keys: [approval.id], what, task: null, seal: null })
  }
  return out
}

/** Both kinds between two bodies (the loop judges design records against the last body with a known task list). */
export function outsideApprovals(before: AidlcBody, body: AidlcBody, resume: KitResume | null, seen: ReadonlySet<string> = new Set()): OutsideFound[] {
  return [...outsideDesigns(before, body, seen), ...outsideRunApprovals(before, body, resume)]
}

/** The gate a run record note names, by its label ("Validation") or key ("validation"). */
function gateNamed(name: string): GateKey | null {
  const lower = name.trim().toLowerCase()
  return GATE_TABLE.find(gate => gate.key === lower || gate.label.toLowerCase() === lower)?.key ?? null
}

/**
 * The pause of a run that was already paused before a restart, rebuilt from the note of its last
 * run record and the goal as it came back (A.3 step 8): a person's pause, the round limit (the cap
 * the goal actually reached), the gate loop (with the gate's current finding), a finish that kept
 * failing, a restart with `autoResume` off, a fork, a cleared goal, a goal of another driver, an
 * orchestrator blocker, or an error (Continue and Resume). Without a note the card says the run
 * was paused before the restart.
 *
 * The record's `code` (`RUN_CODE`) is read first (H1-07): the wording of the note decides only for
 * records written before the code existed, or with a code this build does not know. The notes read
 * below are frozen for those records (test/loop/notes-frozen.test.ts).
 */
export function pausedFromRecord(note: string | null, view: GoalViewLike | undefined, body: AidlcBody | null, at: Iso, limit: number, code: string | null = null): Paused {
  // A note with a lead carries text the host did not write (R3-1): it is never read as one of the
  // host's own notes below, whatever it says after the lead.
  const sourced = readSourcedNote((note ?? '').trim())
  if (code !== null && code !== '') {
    const known = pausedFromCode(code, sourced.text, view, body, at, limit)
    if (known !== null) return known
  }
  const text = sourced.lead === null ? sourced.text : ''
  if (text === PERSON_NOTE) return { reason: 'person', at, error: null, card: personPauseCard(at) }
  if (text === RESTART_NOTE) return { reason: 'restart', at, error: null, card: restartPauseCard(at) }
  if (text === FORK_NOTE) return { reason: 'fork', at, error: null, card: forkPauseCard(at) }
  if (text === OTHER_DRIVER_NOTE) return { reason: 'other-driver', at, error: null, card: otherDriverPauseCard(at) }
  const stalled = STALL_NOTE.exec(text)
  if (stalled !== null) return { reason: 'stalled', at, error: null, card: stalledCard(at, Number(stalled[1])) }
  const taskStalled = TASK_STALL_NOTE.exec(text)
  if (taskStalled !== null) {
    const id = taskStalled[1] === undefined ? null : Number(taskStalled[1])
    const found = id === null ? null : (body?.tasks ?? []).find(task => task.id === id) ?? null
    const named = id === null ? null : { id, title: found?.title ?? 'as the plan lists it' }
    return { reason: 'stalled', at, error: null, card: taskStalledCard(at, Number(taskStalled[2]), named), ...id === null ? {} : { task: id } }
  }
  const campaignStalled = CAMPAIGN_STALL_NOTE.exec(text)
  if (campaignStalled !== null) return { reason: 'stalled', at, error: null, card: campaignStalledCard(at, Number(campaignStalled[2]), campaignStalled[1]!) }
  if (text === CLEARED_NOTE) return { reason: 'cleared', at, error: null, card: clearedPauseCard(at) }
  const rounds = LIMIT_NOTE.exec(text)
  if (rounds !== null || (view?.phase === 'blocked' && view.blockedReason?.code === DRIVER_LIMIT_BLOCK)) {
    const reached = Math.max(rounds === null ? 0 : Number(rounds[1]!.replace(/,/gu, '')), view?.maxGoalRounds ?? 0)
    return { reason: 'limit', at, error: null, card: limitCard(at, reached > 0 ? reached : limit) }
  }
  const loop = GATE_LOOP_NOTE.exec(text)
  const gate = loop === null ? null : gateNamed(loop[1]!)
  if (loop !== null && gate !== null) {
    const id = Number(loop[3])
    const finding = (body?.tasks ?? []).find(task => task.id === id)?.gates.find(entry => entry.key === gate)?.top?.message ?? null
    return { reason: 'gate', at, error: finding, card: gateLoopCard(at, id, gate, finding), task: id, gate }
  }
  const finish = FINISH_LOOP_NOTE.exec(text) ?? FINISH_PERSON_NOTE.exec(text)
  const finishGateKey = finish === null ? null : gateNamed(finish[1]!)
  if (finish !== null && finishGateKey !== null) {
    const person = FINISH_PERSON_NOTE.test(text)
    const finding = body === null ? null : finishGate(body)?.finding ?? null
    return { reason: 'finish', at, error: finding, card: finishLoopCard(at, finishGateKey, finding, person), gate: finishGateKey }
  }
  // From here the words after the lead are shown as what they are: a blocker, a goal that did not start, an error.
  const said = sourced.text
  if (said.startsWith(FOREIGN_GOAL_LEAD) && (sourced.lead === null || sourced.lead === 'goal')) return { reason: 'foreign', at, error: said, card: foreignGoalCard(at) }
  const block = view?.phase === 'blocked' ? view.blockedReason?.code ?? '' : null
  if (block !== null && block !== GATE_BLOCK && block !== KIT_BLOCK && !ENGINE_OWNED_BLOCKS.has(block) && !DRIVER_FAILURE_BLOCKS.has(block)) {
    const message = view?.blockedReason?.message || said || 'The orchestrator reported a blocker.'
    return { reason: 'blocked', at, error: message, card: blockedCard(at, message) }
  }
  if (sourced.lead === 'blocker' || (sourced.lead === null && said.startsWith(HOST_BLOCK_LEAD))) return { reason: 'blocked', at, error: said, card: blockedCard(at, said, !said.startsWith(HOST_BLOCK_LEAD)) }
  if (said === '') return { reason: 'restart', at, error: null, card: restartPauseCard(at, PAUSED_BEFORE_NOTE) }
  return { reason: 'error', at, error: clip(said, 400), card: null }
}

/**
 * The pause a run record's `code` names (`RUN_CODE`), or null for a code this build does not know
 * or whose parts cannot be read (the caller then reads the note). `said`: the words of the note
 * after its lead, shown as what they are (a blocker, an error); they decide nothing.
 */
function pausedFromCode(code: string, said: string, view: GoalViewLike | undefined, body: AidlcBody | null, at: Iso, limit: number): Paused | null {
  const [kind = '', first = '', second = ''] = code.split(':')
  const count = (text: string): number | null => (/^\d{1,9}$/u.test(text) ? Number(text) : null)
  switch (kind) {
    case RUN_CODE.person: return { reason: 'person', at, error: null, card: personPauseCard(at) }
    case RUN_CODE.restart: return { reason: 'restart', at, error: null, card: restartPauseCard(at) }
    case RUN_CODE.fork: return { reason: 'fork', at, error: null, card: forkPauseCard(at) }
    case RUN_CODE.otherDriver: return { reason: 'other-driver', at, error: null, card: otherDriverPauseCard(at) }
    case RUN_CODE.cleared: return { reason: 'cleared', at, error: null, card: clearedPauseCard(at) }
    case 'stalled': {
      const steps = count(first)
      return steps === null ? null : { reason: 'stalled', at, error: null, card: stalledCard(at, steps) }
    }
    case 'task-stalled': {
      const steps = count(second)
      if (steps === null) return null
      const id = count(first)
      const found = id === null ? null : (body?.tasks ?? []).find(task => task.id === id) ?? null
      const named = id === null ? null : { id, title: found?.title ?? 'as the plan lists it' }
      return { reason: 'stalled', at, error: null, card: taskStalledCard(at, steps, named), ...id === null ? {} : { task: id } }
    }
    case 'campaign-stalled': {
      const steps = count(second)
      return steps === null || first === '' ? null : { reason: 'stalled', at, error: null, card: campaignStalledCard(at, steps, first) }
    }
    case 'limit': {
      const reached = Math.max(count(first) ?? 0, view?.maxGoalRounds ?? 0)
      return { reason: 'limit', at, error: null, card: limitCard(at, reached > 0 ? reached : limit) }
    }
    case 'gate': {
      const gate = gateNamed(first)
      const id = count(second)
      if (gate === null || id === null) return null
      const finding = (body?.tasks ?? []).find(task => task.id === id)?.gates.find(entry => entry.key === gate)?.top?.message ?? null
      return { reason: 'gate', at, error: finding, card: gateLoopCard(at, id, gate, finding), task: id, gate }
    }
    case 'finish':
    case 'finish-person': {
      const gate = gateNamed(first)
      if (gate === null) return null
      const finding = body === null ? null : finishGate(body)?.finding ?? null
      return { reason: 'finish', at, error: finding, card: finishLoopCard(at, gate, finding, kind === 'finish-person'), gate }
    }
    case RUN_CODE.foreign: return { reason: 'foreign', at, error: said === '' ? null : said, card: foreignGoalCard(at) }
    case RUN_CODE.blocked: {
      const message = said !== '' ? said : (view?.phase === 'blocked' ? view.blockedReason?.message : undefined) || 'The orchestrator reported a blocker.'
      return { reason: 'blocked', at, error: message, card: blockedCard(at, message, !message.startsWith(HOST_BLOCK_LEAD)) }
    }
    case RUN_CODE.noGoal: return said === '' ? null : { reason: 'no-goal', at, error: clip(said, 400), card: errorCard(at, clip(said, 400), false) }
    case RUN_CODE.error: return said === '' ? null : { reason: 'error', at, error: clip(said, 400), card: null }
    default: return null
  }
}

/** The stop guard's verdict: the reason when it blocks the end of the turn. */
export function stopBlockOf(stdout: string): string | null {
  const line = stdout.trim().split(/\r?\n/u).at(-1) ?? ''
  if (line === '') return null
  try {
    const parsed = JSON.parse(line) as { decision?: unknown; reason?: unknown }
    return parsed.decision === 'block' ? clip(String(parsed.reason ?? 'The AIDLC stop guard kept this turn open.'), 2000) : null
  } catch {
    return null
  }
}

/** The task a stop-guard reason names ("Task 43", "task-43"), for the per-task backoff. */
export function taskOf(reason: string): number | null {
  const match = /\btask[\s-]*0*(\d{1,6})\b/iu.exec(reason)
  return match === null ? null : Number(match[1])
}
