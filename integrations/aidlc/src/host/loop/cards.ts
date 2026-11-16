/**
 * The loop's Now cards and transcript cards (FINAL-DESIGN 5.4, 9.2, 9.6; the final mockup's copy).
 * The pane's own card builders (`NOW_CARDS`, pane/model/copy.ts) are used wherever the mockup has
 * the card; the rest follows the same voice. Pure.
 */

import { CAPS, gateLabel } from '../../contract/index.js'
import type { Approval, Iso, NowCard, Task } from '../../contract/index.js'
import { DETAIL, NOW, NOW_CARDS } from '../../pane/model/copy.js'
import { guardReasonLines } from './guard-lines.js'
import { WAIVER_HINT_TAIL } from '../internal.js'
import type { OpenQuestion, PermissionAsk } from './ports.js'
import { clip, GATE_ATTEMPTS, sentence, SHELL_TOOLS } from './ports.js'
import type { DoneNumbers } from './state.js'
import type { GateKey } from '../../contract/index.js'

const card = (c: Pick<NowCard, 'key' | 'kind' | 'title' | 'at'> & Partial<NowCard>): NowCard => ({
  detail: '', ask: null, refs: [], actions: [], stats: [], ...c,
  title: clip(c.title, CAPS.title), ...c.detail === undefined ? {} : { detail: clip(c.detail, CAPS.detail) },
})

const base = (path: string): string => path.replace(/\\/gu, '/').replace(/#.*$/u, '').split('/').filter(Boolean).pop() ?? path

/** The setup card (9.2): nothing is written before the click (owner decision 3). */
export function setupCard(at: Iso, name: string, approval: string): NowCard {
  return card({
    key: `setup:${name}`, kind: 'approval', at, title: `Set up AIDLC in ${name}`,
    detail: 'AIDLC writes its lifecycle files under aidlc/ and docs/ in this workspace. Everything runs on this computer. Nothing is written before you click.',
    ask: NOW.needs.setup, actions: [{ id: 'setup', label: 'Set up AIDLC', primary: true, approval }],
  })
}

/**
 * The plain words for a kit refusal of an approval (L6-av1: the first approval on a fresh machine
 * answered 502 and the person saw no reason): what is missing and what to do, then approve again.
 * For a refused request for changes (`changes`) the same reasons end with "then send your note again".
 * `folder` is the lifecycle folder of the workspace (`files.aidlcRoot`), where the roster is read.
 */
export function approvalProblem(message: string, changes = false, folder = 'aidlc'): string {
  const again = changes ? 'then send your note again' : 'then approve again'
  if (/no git identity/iu.test(message)) return `Git has no name and email for this workspace, so the ${changes ? 'request' : 'approval'} cannot be signed. Set them with git config user.name and git config user.email, ${again}.`
  if (/not a tech-lead/iu.test(message)) return `Your git email is not listed as a tech-lead in ${rosterPath(folder)}, and a design is ${changes ? 'reviewed' : 'approved'} by a tech-lead. Add it there, ${again}.`
  return clip(message.trim() === '' ? 'The kit gave no reason.' : message.trim(), 300)
}

/** The team roster as the person finds it: `<lifecycle folder>/team.json`. */
export const rosterPath = (folder: string): string => `${folder.replace(/\\/gu, '/').replace(/\/+$/u, '') || 'aidlc'}/team.json`

/** The lead of a refused click's card detail: what was not recorded. */
export const notRecorded = (changes: boolean): string => (changes ? 'Your request for changes was not recorded.' : 'Your approval was not recorded.')

/** What else the design card must say (the mockup's copy is the default). */
export interface DesignCardOptions {
  /**
   * Work is already under way (a campaign past its design approval, or other tasks in progress or
   * closed): the card names the task and never claims that nothing is built (L6-av1).
   */
  underWay?: boolean
  /**
   * With `underWay`: no other task can go on while this approval is open, so the card says that
   * nothing is built before it instead of "the rest of the run goes on meanwhile" (L2-aw1).
   */
  alone?: boolean
  /** The last click on this approval was not recorded: the reason, in plain words (L6-av1). */
  problem?: string | null
  /** That refused click was a request for changes, not an approval. */
  changes?: boolean
  /** The click was recorded and `problem` is what went wrong after it: shown as it is, with no "was not recorded" lead. */
  recorded?: boolean
  /** The campaign's own design approval (no kit task): the card names the campaign design, as the campaign host's card does. */
  campaign?: boolean
  /** With `campaign`: the campaign is an in-place refactor (the pair "current code" to "refactored code"), so nothing is called a translation. */
  refactor?: boolean
}

/**
 * How far above an approval card the loop's card of a refused click on the campaign design approval
 * stands: the campaign host's own approval card is one above (`CAMPAIGN_PRIORITY.approval`), and
 * the card with the reason must be the one shown (L6-aw1).
 */
export const REFUSED_OVER_CAMPAIGN = 2

/** Design approval (5.4; the mockup's copy, and its "revised" wording after a request for changes). */
export function designCard(at: Iso, approval: Approval, task: Task | null, revised: boolean, options: DesignCardOptions = {}): NowCard {
  const refs = (task?.design_refs ?? []).slice(0, 3).map(path => ({ label: base(path), path: path.replace(/#.*$/u, '') }))
  const docs = refs.length === 1 ? 'document' : 'documents'
  const named = options.underWay === true && approval.task !== null
  const title = options.campaign === true
    ? 'The campaign design is ready for your approval'
    : named
      ? `${revised ? 'The revised design' : 'The design'} for Task ${String(approval.task)} is ready for your approval`
      : revised ? 'The revised design is ready for your approval' : 'The design is ready for your approval'
  const detail = revised
    ? 'The planner revised the design from your note.'
    : options.campaign === true
      ? options.refactor === true ? 'The refactor starts once you approve the campaign design.' : 'Translation starts once you approve the campaign design.'
      : named
        ? `Work on Task ${String(approval.task)} starts once you approve. Read the ${docs} the planner wrote; ${options.alone === true ? 'nothing is built before your approval' : 'the rest of the run goes on meanwhile'}.`
        : `Planning starts once you approve. Read the ${docs} the planner wrote; nothing is built before your approval.`
  const problem = options.problem ?? null
  return NOW_CARDS.approval({
    key: `approval:${approval.id}`, at, approval: approval.id, refs, title,
    detail: problem === null ? detail : clip(options.recorded === true ? problem : `${notRecorded(options.changes === true)} ${problem}`, CAPS.detail),
  })
}

/**
 * After "Request changes" (the mockup's requestChanges, FINAL-DESIGN 5.4 "the card returns to
 * working"): the approval is not on offer while the note is being applied; the revised approval
 * card comes back when the turn that revises the design has ended.
 */
export function revisingCard(at: Iso, approval: string): NowCard {
  return NOW_CARDS.working({
    key: `revising:${approval}`, at, title: 'Revising the design from your note',
    detail: 'The planner is applying your note. You will be asked to approve again.',
  })
}

/** The approval card after a request for changes the kit recorded whose note could not be handed to the orchestrator. */
export const NOTE_NOT_SENT = 'Your note was recorded, but it could not be sent to the orchestrator. Write it in the chat.'

/** The answer to an Approve click while the design is being revised from a note. */
export const REVISING_REFUSAL = 'The design is being revised from your note. Approve it when the revision is ready.'
/** The answer to an approval the kit must record while the kit is not working (L4-aw1 fix 4). */
export const KIT_DOWN_REFUSAL = 'The AIDLC kit is not working, so approvals are off until it is back. Retry the kit first.'

/**
 * What a running root turn is told when the goal is blocked for a kit design approval mid-turn
 * (L2-aw1: the model went on for one or two requests and asked the person about the approval,
 * once offering to switch the design precondition off). Also the error of an `ask_user_question`
 * call in that state.
 */
export const designWaitText = (task: number): string =>
  `The design of Task ${String(task)} waits for the person, who approves it in the AIDLC pane. You cannot approve it. Do not ask a question about it, do not show or run review commands, and do not change the settings or the task scope. Say in one sentence that the run waits for the approval and end your turn now. The run continues by itself after the approval.`

/**
 * The same wait while other tasks can go on (for the agent tools' `waiting_for_person` answer, A12):
 * the design of this task is the person's, the rest of the run is not held.
 */
export const designWaitOthersText = (task: number): string =>
  `The design of Task ${String(task)} waits for the person, who approves it in the AIDLC pane. You cannot approve it. Do not work on Task ${String(task)}, do not ask about it, do not show or run review commands and do not change the settings or the task scope. Go on with the other tasks that are ready or in progress.`

/**
 * The same wait as a child agent is told it (A12, for a tagged child whose task waits): a child
 * works on the one task it was given, so it stops and reports; it never goes on with another task.
 */
export const designWaitChildText = (task: number): string =>
  `The design of Task ${String(task)} waits for the person, who approves it in the AIDLC pane. You cannot approve it. Stop work on Task ${String(task)} now: write no code or tests for it, do not ask about it, do not run or show review commands and do not start another task. End with a short report that says Task ${String(task)} waits for the design approval.`

/** The line an approval card gets while a question of the orchestrator is open too (L2-aw1). */
export const ALSO_ASKED = 'The orchestrator also asked a question in the chat.'
/** The line an approval card gets while a tool permission request waits in the chat too. */
export const ALSO_PERMISSION = 'A tool call also waits for your answer in the chat.'

/** A kit run checkpoint (a human step of a kit workflow run). */
export function checkpointCard(at: Iso, approval: Approval): NowCard {
  return card({
    key: `approval:${approval.id}`, kind: 'approval', at, title: 'A checkpoint is ready for your approval',
    detail: approval.question ?? `${approval.run === null ? 'The run' : `Run ${approval.run}`} waits at ${approval.node ?? 'a checkpoint'} until you approve it.`,
    ask: 'approve the checkpoint, or ask for changes in the chat.', actions: [{ id: 'approve', label: 'Approve', primary: true, approval: approval.id }],
  })
}

/** A question for the person: the orchestrator's (`ask_user_question`) or a kit run's question node. */
export function questionCard(at: Iso, approval: Approval, detail: string | null, othersWorking: boolean): NowCard {
  return NOW_CARDS.question({
    key: `question:${approval.id}`, at, approval: approval.id,
    title: approval.question ?? 'The orchestrator has a question for you',
    detail: NOW_CARDS.questionDetail(detail ?? 'The orchestrator asked this in the chat.', othersWorking),
  })
}

/** The approval entry of an open orchestrator question (kind `question`; the core fills its nonce). */
export function questionApproval(question: OpenQuestion): Approval {
  return {
    id: clip(`question:${question.callId}`, CAPS.id), nonce: '', kind: 'question', task: null, gate: null, run: null, node: null,
    question: clip(question.question, 1000), options: question.options.slice(0, 10).map(option => clip(option, 200)), command: null,
  }
}

/** The needs line of a permission request card ("Needs you: ..."). */
export const PERMISSION_NEEDS = 'allow or reject the request in the chat.'

/** The approval id of a permission request (a `question:` id: answered in the chat, never by an approval route). */
export const permissionApprovalId = (ask: PermissionAsk): string => clip(`question:permission:${ask.key}`, CAPS.id)

/** Who asks, and for what: "The orchestrator asks to run pwsh: ./repair.ps1"; a tool that is no shell is used, not run ("asks to use write: src/a.ts"). */
export function permissionTitle(ask: PermissionAsk, who: string): string {
  return clip(`${who} asks to ${SHELL_TOOLS.has(ask.tool) ? 'run' : 'use'} ${ask.tool}${ask.summary === null ? '' : `: ${ask.summary}`}`, CAPS.title)
}

/**
 * A tool permission request waits in the chat (L1-aw1): the same place as a question of the
 * orchestrator, so the same card kind, "Needs you" and "Answer in chat". `more` is how many other
 * requests wait behind this one.
 */
export function permissionCard(ask: PermissionAsk, who: string, more: number, othersWorking: boolean): NowCard {
  const reason = ask.reason === null || ask.reason.trim() === '' ? '' : `Reason given: ${clip(ask.reason.trim().replace(/[.\s]+$/u, ''), 240)}. `
  const rest = more > 0 ? ` ${String(more)} more ${more === 1 ? 'request waits' : 'requests wait'} behind it.` : ''
  return card({
    key: `question:${permissionApprovalId(ask)}`, kind: 'question', at: ask.at as Iso, title: permissionTitle(ask, who),
    detail: NOW_CARDS.questionDetail(`${reason}${ask.child ? 'That agent' : 'The run'} waits until you allow or reject it in the chat.${rest}`, othersWorking),
    ask: PERMISSION_NEEDS, actions: [{ id: 'answer', label: 'Answer in chat', primary: true, approval: permissionApprovalId(ask) }],
  })
}

/** The approval entry of an open permission request (kind `question`; the core fills its nonce). */
export function permissionApproval(ask: PermissionAsk, who: string): Approval {
  return { id: permissionApprovalId(ask), nonce: '', kind: 'question', task: null, gate: null, run: null, node: null, question: clip(permissionTitle(ask, who), 1000), options: [], command: null }
}

/**
 * Paused after an error (9.6), with "Continue" when the conversation itself is continuable (A.3
 * step 11). `working`: the agents of the run that are still at work. The pause stops no agent, so
 * the card says what is true: nothing runs, or N agents finish their part.
 */
export function errorCard(at: Iso, error: string, continuable: boolean, working = 0): NowCard {
  const paused = NOW_CARDS.paused({ key: `paused:error:${at}`, at, error: clip(error, 400), working })
  if (!continuable) return paused
  return {
    ...paused,
    actions: [
      { id: 'continue', label: 'Continue', primary: true },
      { id: 'resume', label: 'Resume', primary: false },
      { id: 'show-error', label: 'Show the error', primary: false },
    ],
  }
}

/** The error line of a run paused after an error whose message is not known any more. */
export const UNKNOWN_ERROR = 'The run stopped after an error.'
/** The run record note (and card detail) of a restart with `autoResume` off. Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const RESTART_NOTE = 'Cortex restarted while the run was going. Resume it when you are ready.'
/** The card detail of a run that was paused before a restart when its run record cannot be read. */
export const PAUSED_BEFORE_NOTE = 'The run was paused before Cortex restarted. Resume it when you are ready.'

/** Cortex restarted with `autoResume` off: a plain pause, not an error (A.3 step 8). */
export function restartPauseCard(at: Iso, detail: string = RESTART_NOTE): NowCard {
  return card({
    key: `paused:restart:${at}`, kind: 'paused', at, title: 'Paused', detail,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** Round limit (A.3 step 2): nothing loops at the cap; a person raises it. */
export function limitCard(at: Iso, rounds: number): NowCard {
  return NOW_CARDS.roundLimit({ key: `paused:limit:${String(rounds)}`, at, rounds })
}

/** The same gate failed three times on one task (A.3 step 3). */
export function gateLoopCard(at: Iso, task: number, gate: GateKey, finding: string | null): NowCard {
  return card({
    key: `paused:gate:${String(task)}:${gate}`, kind: 'paused', at,
    title: `${gateLabel(gate)} failed ${String(GATE_ATTEMPTS)} times on Task ${String(task)}`,
    detail: `${finding === null ? 'The gate keeps failing.' : clip(finding, 400)} The run is paused so it does not loop.`,
    ask: NOW.needs.paused, refs: [],
    actions: [{ id: 'resume', label: 'Resume', primary: true }, { id: 'show-task', label: 'Show task', primary: false }],
  })
}

/** The needs line of the finish pause that waits for a review by a person: only steps the person has (a terminal, the gear, Resume). */
export const FINISH_PERSON_ASK = 'record the missing review with the kit in a terminal (Show task names it) or relax that gate with the gear, then resume.'

/** Every task is closed and the full check keeps failing a hard gate (P3-5): bounded like a gate. */
export function finishLoopCard(at: Iso, gate: GateKey, finding: string | null, person: boolean): NowCard {
  return card({
    key: `paused:finish:${gate}`, kind: 'paused', at,
    title: person ? `${gateLabel(gate)} needs a review by a person` : `${gateLabel(gate)} failed ${String(GATE_ATTEMPTS)} times in the full check`,
    detail: `${finding === null ? '' : `${clip(finding, 400)} `}${person
      ? `Every task is closed, and the full check fails ${gateLabel(gate)} until a person records the review.`
      : 'Every task is closed, but the full check keeps failing.'} The run is paused so it does not loop.`,
    // Resume alone returns to the same pause while the review is missing: the ask names the step.
    ask: person ? FINISH_PERSON_ASK : NOW.needs.paused,
    actions: [{ id: 'resume', label: 'Resume', primary: true }, { id: 'show-task', label: 'Show task', primary: false }],
  })
}

/** The run record note of a finish that keeps failing. Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const finishLoopNote = (gate: GateKey, person: boolean): string =>
  person ? `${gateLabel(gate)} needs a review by a person in the full check` : `${gateLabel(gate)} failed ${String(GATE_ATTEMPTS)} times in the full check`

/** The run record note (and card detail) of a fork of a running session (S2-2). Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const FORK_NOTE = 'This session was forked while its AIDLC run was going. The run keeps going in the session it came from; resume here only when that one is paused or finished.'

/** A forked session with an open run: never a second driver (S2-2, L17). */
export function forkPauseCard(at: Iso): NowCard {
  return card({
    key: 'paused:fork', kind: 'paused', at, title: 'Paused in this fork', detail: FORK_NOTE,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The run record note (and card detail) when another open session already drives this run (adv 2 r2 R2-6: not a fork). Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const OTHER_DRIVER_NOTE = 'Another open session is driving this AIDLC run. The run keeps going there; resume here only when that one is paused or finished.'

/** A second live session on a run that another session drives (not a fork): never a second driver (S2-2). */
export function otherDriverPauseCard(at: Iso): NowCard {
  return card({
    key: 'paused:other-driver', kind: 'paused', at, title: 'Paused in this session', detail: OTHER_DRIVER_NOTE,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The run record note of a run paused because no plan appeared (P3R2-2). Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const stallNote = (steps: number): string => `No requirements, plan or tasks after ${String(steps)} steps`
export const STALL_NOTE = /^No requirements, plan or tasks after (\d+) steps$/u

/** No requirements, plan or tasks after many steps (P3R2-2, L3-av1): paused so the run does not burn tokens on nothing. */
export function stalledCard(at: Iso, steps: number): NowCard {
  return card({
    key: `paused:stalled:${at}`, kind: 'paused', at, title: 'Paused: no plan yet',
    detail: `The orchestrator took ${steps.toLocaleString('en-US')} steps without writing requirements, a plan or tasks. Say in the chat what to build first, then resume.`,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The notice the orchestrator gets when it took many steps with no plan (one per window, P3R2-2). */
export const stallNotice = (steps: number): string => [
  `This AIDLC run has no requirements, plan or tasks yet after ${String(steps)} steps.`,
  'Stop reading. Write the requirements and the plan now, then create its tasks with aidlc_task_write.',
  'If something you need is missing, ask the person one question with ask_user_question.',
  'A round that ends with words only, without a tool call, counts as several steps.',
  'The run pauses if no plan appears soon.',
].join('\n')

/** The notice when the run paused for that reason: the turn should end. */
export const STALL_PAUSED_NOTICE = 'The AIDLC run is paused: no requirements, plan or tasks appeared. End your turn now and tell the person in one or two sentences what you need to go on.'

/**
 * No progress on a run that has tasks (adversarial round 3 P3R3-5): the root took many steps while no
 * task changed status, no item was ticked, no approval moved and no gate verdict changed. The run
 * record note names the task the orchestrator was on.
 * Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts).
 */
export const taskStallNote = (steps: number, task: number | null): string =>
  task === null ? `No progress after ${String(steps)} steps` : `No progress on Task ${String(task)} after ${String(steps)} steps`
export const TASK_STALL_NOTE = /^No progress(?: on Task (\d+))? after (\d+) steps$/u

const taskName = (task: { id: number; title: string } | null): string => (task === null ? 'the open tasks' : `Task ${String(task.id)}, ${clip(task.title, 100)}`)

/** The pause card of that window: it names the task and what did not move. */
export function taskStalledCard(at: Iso, steps: number, task: { id: number; title: string } | null): NowCard {
  return card({
    key: `paused:task-stalled:${at}`, kind: 'paused', at, title: task === null ? 'Paused: no progress' : `Paused: no progress on Task ${String(task.id)}`,
    detail: `The orchestrator took ${steps.toLocaleString('en-US')} steps on ${taskName(task)} while no task changed status, no item was ticked and no gate verdict changed. Say in the chat what should happen next, then resume.`,
    ask: NOW.needs.paused,
    actions: task === null ? [{ id: 'resume', label: 'Resume', primary: true }] : [{ id: 'resume', label: 'Resume', primary: true }, { id: 'show-task', label: 'Show task', primary: false }],
  })
}

/** The one notice of that window to the orchestrator. */
export const taskStallNotice = (steps: number, task: { id: number; title: string } | null): string => [
  `This AIDLC run made no progress in ${String(steps)} steps: no task changed status, no item was ticked and no gate verdict changed.`,
  `Stop repeating the same steps. Finish the next open item of ${taskName(task)} and tick it, or run its gate check with aidlc_check and fix what it reports.`,
  'If something you need is missing, ask the person one question with ask_user_question.',
  'A round that ends with words only, without a tool call, counts as several steps.',
  'The run pauses if nothing moves soon.',
].join('\n')

/** What the root drives in each campaign stage it owns (the notice names it). */
const CAMPAIGN_STAGE_WORK: Readonly<Record<string, string>> = {
  inventory: 'Finish the inventory and write the campaign design now',
  design: 'Finish the campaign design document and its module plan now',
  integrating: 'Integrate the verified units and run the whole-program check now',
}

/** The one notice of the window over a campaign stage the root drives (P3R4-5, model-not-handled). */
export const campaignStallNotice = (steps: number, stage: string): string => [
  `This campaign made no progress in ${String(steps)} steps of the ${stage} stage: its design, modules and units did not move.`,
  `Stop repeating the same steps. ${CAMPAIGN_STAGE_WORK[stage] ?? 'Do the next step of the campaign now'}, or read campaign_status for what is left.`,
  'If something you need is missing, ask the person one question with ask_user_question.',
  'A round that ends with words only, without a tool call, counts as several steps.',
  'The run pauses if nothing moves soon.',
].join('\n')

/**
 * The run record note of a campaign paused for no progress in a stage the root drives.
 * Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts).
 */
export const campaignStallNote = (steps: number, stage: string): string => `No campaign progress in the ${stage} stage after ${String(steps)} steps`
export const CAMPAIGN_STALL_NOTE = /^No campaign progress in the ([a-z_-]+) stage after (\d+) steps$/u

/** The notice when the run paused for that reason and the turn is still running. */
export const CAMPAIGN_STALL_PAUSED_NOTICE = 'The AIDLC run is paused: the campaign design, its modules and units did not move. End your turn now and tell the person in one or two sentences what blocks you.'

/** The pause card of that window. */
export function campaignStalledCard(at: Iso, steps: number, stage: string): NowCard {
  return card({
    key: `paused:campaign-stalled:${at}`, kind: 'paused', at, title: 'Paused: no progress on the campaign',
    detail: `The orchestrator took ${steps.toLocaleString('en-US')} steps in the ${stage} stage while the campaign design, its modules and units did not move. Say in the chat what should happen next, then resume.`,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The notice when the run paused for that reason and the turn is still running. */
export const TASK_STALL_PAUSED_NOTICE = 'The AIDLC run is paused: no task, item or gate verdict moved. End your turn now and tell the person in one or two sentences what blocks you.'

/**
 * The notice when the orchestrator completed the goal of a translation run whose campaign still has
 * units to translate or check (adversarial round 3 N10): the engine finishes the campaign.
 */
export const CAMPAIGN_NOT_DONE_NOTICE = [
  'The campaign is not finished: the campaign engine still has units to translate or check, so the run goes on.',
  'Do not complete the goal and do not close the plan. Close a module task only when the Campaign line of the state reminder asks you to; the engine finishes the campaign when every unit is verified or parked and the whole program was checked.',
  'Read campaign_status for what is left, then end your turn.',
].join('\n')
/** The run record note of that case (the run keeps its state). */
export const CAMPAIGN_NOT_DONE_NOTE = 'The goal was completed before the campaign was done: the run goes on'
/** The answer to Resume in a session that only shows a campaign (a fork, or a second session; adversarial round 3 R3-3). */
export const CAMPAIGN_VIEW_RESUME = 'This session only shows the campaign. Say "start campaign" in the chat to continue it here.'

/** The run record note (and card detail) when the session goal was cleared in the chat (P3-2). Stored sessions depend on these words (the restart path reads them back): never reword, add a new note (test/loop/notes-frozen.test.ts). */
export const CLEARED_NOTE = 'The session goal was cleared in the chat. Resume starts a new one for the run.'

export function clearedPauseCard(at: Iso): NowCard {
  return card({
    key: `paused:cleared:${at}`, kind: 'paused', at, title: 'Paused', detail: CLEARED_NOTE,
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** What an approval made outside the pane covered ("Design for Task 42"), for its cards. */
export interface OutsideApproval { readonly what: string; readonly task: number | null; readonly file: string | null }

/** An approval no click in the pane recorded (P1-2, A.5 item 7: a forged approval is never silent). */
export function outsideCard(at: Iso, approval: OutsideApproval): NowCard {
  return card({
    key: `outside:${approval.what}:${at}`, kind: 'problem', at, title: `${approval.what} was approved outside the pane`,
    detail: `No click in the AIDLC pane recorded this approval. If you did not approve it in a terminal yourself, an agent may have${approval.file === null ? '' : `: check ${approval.file}`}.`,
    ask: 'check the approval, or carry on if you made it.',
    actions: approval.task === null ? [] : [{ id: 'show-task', label: 'Show task', primary: false }],
  })
}

/** The repo settings file changed with no settings save in the pane (P1-2). */
export function configOutsideCard(at: Iso, name: string): NowCard {
  return card({
    key: `outside:config:${at}`, kind: 'problem', at, title: 'AIDLC settings changed outside the pane',
    detail: `aidlc/aidlc.config.toml in ${name} changed, and no settings save in the pane recorded it. If you did not edit it yourself, an agent may have; open the gear to check the settings.`,
    ask: 'check the settings, or carry on if you changed them.',
  })
}

/** The Now card priority of an outside-the-pane notice: below a pause, above `held`. */
export const OUTSIDE_PRIORITY = 65

/**
 * The general done card (5.4 r1 honest titles), rebuilt from the body and the run whenever it is
 * shown, so it survives a restart. "Every hard gate passed" always names what is left: warned and
 * soft-failed gates, tasks without a deploy readiness result, gates not checked, gates off. A check
 * after the finish that fails a hard gate replaces the title with a dated statement.
 */
export function doneCard(c: {
  key: string; at: Iso; numbers: DoneNumbers; agents: number; retried: number; elapsedMs: number
  endedAt: number; laterFailing: { gates: readonly string[]; since: number } | null
}): NowCard {
  const n = c.numbers
  const made = NOW_CARDS.doneGeneral({
    key: c.key, at: c.at, allEight: n.allEight, warned: n.warned, noResultTasks: n.noResultTasks, staticOnly: n.staticOnly,
    tasksClosed: n.tasksClosed, reqsCovered: n.reqsCovered, reqsTotal: n.reqsTotal, reqsUnknown: n.reqsUnknown, validationOff: n.validation === 'off',
    agents: c.agents, retried: c.retried, elapsedMs: c.elapsedMs,
  })
  const base = { ...made, stats: requirementStat(made.stats, n) }
  // No full-check result in hand (after a restart): say so, never "0 of N" or every gate "not yet checked" (adv 4 r2 N3).
  if (!n.checked && c.laterFailing === null) return { ...base, detail: NO_CHECK_DETAIL }
  if (c.laterFailing !== null) {
    const gates = c.laterFailing.gates.join(' and ')
    return {
      ...base,
      title: clip(`The plan completed at ${clock(c.endedAt)}; ${gates} ${c.laterFailing.gates.length === 1 ? 'fails' : 'fail'} since ${clock(c.laterFailing.since)}`, CAPS.title),
      detail: 'A full check after the run finished fails a hard gate. Ask the orchestrator to fix it; a new request starts a new run.',
    }
  }
  if (n.allEight) return base
  const parts = [base.detail.trim()]
  if (n.softFailed.length > 0) parts.push(`${n.softFailed.join(' and ')} failed as ${n.softFailed.length === 1 ? 'a soft gate' : 'soft gates'}.`)
  // With a check result in hand, a gate without one was not checked again since Cortex restarted (results are
  // host memory); it passed at the finish, so it is never worded as "not yet checked" (adv 4 r3 N12).
  if (n.unchecked.length > 0) parts.push(notCheckedSinceRestart(n.unchecked))
  if (n.off.length > 0) parts.push(`${DETAIL.offInProfile(n.off)}.`)
  const detail = parts.filter(part => part !== '').join(' ')
  return { ...base, detail: clip(detail === '' ? 'Every hard gate passed in the full check.' : detail, CAPS.detail) }
}

/** Gates of a finished run with no result in the newest check: they passed at the finish and were not checked again since the restart. */
export const notCheckedSinceRestart = (names: readonly string[]): string => `Not checked since the restart: ${names.join(', ')}.`

/** The done card's detail while the body holds no full-check result (after a restart). */
export const NO_CHECK_DETAIL = 'The full check passed when the run finished. Its results are not kept across a restart of Cortex; run /aidlc check to see the gates and requirements again.'

/** The requirements stat's label (copy.ts doneGeneral). */
export const REQS_STAT = 'requirements covered'

/**
 * The done card keeps its four stats (FINAL-DESIGN 5.4). When the Validation gate did not check the
 * requirements (off in the profile, or skipped by the full check) the requirements stat says "not
 * checked" with the reason, never "0 of N" (L1-av1); the pane copy drops the stat in that case.
 */
export function requirementStat(stats: NowCard['stats'], n: DoneNumbers): NowCard['stats'] {
  if (n.validation === 'on' || n.reqsTotal === 0) return stats
  const label = n.validation === 'off' ? 'requirements, Validation off' : n.validation === 'skipped' ? 'requirements, Validation skipped' : 'requirements, no check since the restart'
  const stat = { label, value: 'not checked' }
  const rest = stats.filter(entry => entry.label !== REQS_STAT)
  return [...rest.slice(0, 1), stat, ...rest.slice(1)]
}

/** A person paused the run. */
export function personPauseCard(at: Iso): NowCard {
  return card({
    key: `paused:person:${at}`, kind: 'paused', at, title: 'Paused', detail: 'You paused the run. Nothing runs until you resume it.',
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The tail of the blocked card when the host stopped the run itself and no question was asked. */
export const BLOCKED_NOT_ASKED = 'Say in the chat what should happen next, then resume.'

/**
 * The orchestrator marked the goal blocked with its own reason (`asked`: it said what it needs, so
 * the person answers), or the host stopped the run with a reason of its own and nothing was asked.
 */
export function blockedCard(at: Iso, message: string, asked = true): NowCard {
  return card({
    key: `paused:blocked:${at}`, kind: 'paused', at, title: 'The orchestrator stopped and needs you',
    detail: `${sentence(clip(message, 500))} ${asked ? 'Answer in the chat, then resume.' : BLOCKED_NOT_ASKED}`, ask: NOW.needs.paused,
    actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** The session already has a goal of its own: AIDLC does not start a second driver (A.3 step 2). */
export function foreignGoalCard(at: Iso): NowCard {
  return card({
    key: 'paused:foreign-goal', kind: 'paused', at, title: 'This session already has a goal',
    detail: 'AIDLC does not start a second goal beside it. Finish or clear that goal, then resume the AIDLC run.',
    ask: NOW.needs.paused, actions: [{ id: 'resume', label: 'Resume', primary: true }],
  })
}

/** What a model must never be pointed at by a guard finding: the review commands and the waiver sections. */
const NOT_FOR_MODEL = /\b(?:aidlc\s+)?review\s+run\b|\bwaive[rds]?\b/iu

/**
 * The reasons of the kit's stop guard, as the host passes them on (H6-1): only the lines after the
 * kit's own lead (each "- [gate] message"), never the lead with its instructions (review commands
 * that are closed in Cortex, and a waiver that would pass a hard review gate without a person).
 * The lines are the host's (`guardReasonLines`, ./guard-lines.ts, shared with src/host/guards.ts: the one cut of human-only
 * commands, waiver hints and names for every host package). The stop guard adds one cut of its own:
 * what still names a review run or a waiver in the kit's words is cut at that word. The host's own
 * tail for a waiver hint (`WAIVER_HINT_TAIL`) is not the kit's words and stays.
 */
export function stopGuardReasons(reason: string): string[] {
  const out: string[] = []
  for (const line of guardReasonLines(reason)) {
    const bad = NOT_FOR_MODEL.exec(line.split(WAIVER_HINT_TAIL).join(' '.repeat(WAIVER_HINT_TAIL.length)))
    const text = bad === null ? line : line.slice(0, bad.index).replace(/[ ,;:!`(\-]+$/u, '').replace(/\b(?:run|record|add|or|use|with)$/iu, '').trim()
    if (text !== '' && !/^\[[a-z_-]+\]$/iu.test(text) && !out.includes(text)) out.push(text)
  }
  return out
}

/**
 * What the root is told when the kit's stop guard blocks the end of its turn (A.3 step 7, H6-1,
 * H2-02): the host's own sentence around the gate's reason lines. A review is a step of a person;
 * the model can neither record nor waive one, so the only right move is to say so and end the turn.
 */
export function stopGuardSteer(task: number | null, reasons: readonly string[]): string {
  const named = task === null ? 'A task' : `Task ${String(task)}`
  const again = task === null ? 'the task' : named
  return [
    `${named} is in review and a hard gate has no passing review record.`,
    ...reasons.map(line => `- ${line}`),
    'Reviews are a step for a person. You cannot record, approve or waive a review: do not run review commands, do not write a review record and do not add a section to any file that waives a review or a test.',
    `Say in one sentence that ${again} waits for the review of a person and end your turn.`,
  ].join('\n')
}

/** What the held card and the run record say of a hold that names no task: the gate's reason lines, or this. */
export const HELD_NO_REASON = 'A task in review has no passing review record on a hard gate.'

/** The stop guard is holding the turn open and the per-task backoff stopped steering (A.3 step 7). `reason`: the lines of the host (`stopGuardReasons`), never the kit's instructions. */
export function heldCard(at: Iso, task: number | null, reason: string): NowCard {
  if (task !== null) return NOW_CARDS.held({ key: `held:${String(task)}`, at, task })
  return card({
    key: 'held:run', kind: 'held', at, title: 'Held open by the stop guard', detail: clip(reason.trim() === '' ? HELD_NO_REASON : reason, 600),
    ask: NOW.needs.held, actions: [{ id: 'show-task', label: 'Show what is missing', primary: true }],
  })
}

/** Local clock time ("14:02") for transcript cards. */
export function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * The G-VAL waiver card (N15): the kit tasks and the full check passed, and the campaign host says
 * only G-VAL stands between the campaign and done. The person, and only the person, accepts the
 * evidence from here (the approve route writes the finished record with the waiver marker).
 * `refactor`: the campaign is an in-place refactor, so the code is not called translated.
 */
export function waiverCard(at: Iso, approval: Approval, problem: string, refactor = false): NowCard {
  // The campaign host offers the same acceptance for a failing whole build and failing carried tests: G-VAL is named only when it is the problem.
  const gval = problem.trimStart().startsWith('G-VAL')
  return card({
    key: `approval:${approval.id}`, kind: 'approval', at, title: gval ? 'The evidence does not pass G-VAL yet' : `The final check of the ${refactor ? 'refactored' : 'translated'} code does not pass yet`,
    detail: `${sentence(problem)} Accept the result to finish the campaign as it is, or say in the chat what to fix first.`,
    ask: 'accept the evidence, or ask for fixes in the chat.', actions: [{ id: 'approve', label: 'Accept the evidence', primary: true, approval: approval.id }],
  })
}

/** The reminder line while the campaign host holds the finish (P3R4-2). */
export function campaignHeldLine(problem: string, waivable: boolean): string {
  return waivable
    ? `The campaign is not done. ${sentence(clip(problem, 200))} The person decides in the pane whether to accept the evidence; fix the units only if they ask.`
    : `The campaign is not done. ${sentence(clip(problem, 200))} Fix that before the run can finish.`
}

/** Transcript card texts (A.5 item 7: every approval leaves a trace a person sees). */
export const TRANSCRIPT = {
  approved: (approval: Approval, at: number): string =>
    approval.kind === 'design' ? `Design for Task ${String(approval.task ?? '')} approved from the pane, ${clock(at)}.`
      : approval.kind === 'checkpoint' ? `Checkpoint ${approval.node ?? ''} of run ${approval.run ?? ''} approved from the pane, ${clock(at)}.`
        : `Question ${approval.node ?? ''} answered from the pane, ${clock(at)}.`,
  answeredInChat: (approval: Approval, at: number): string => `Question ${approval.node ?? ''} of run ${approval.run ?? ''} answered in chat, ${clock(at)}.`,
  outside: (approval: OutsideApproval, at: number): string =>
    `${approval.what} was approved outside the pane, ${clock(at)}. No click in the AIDLC pane recorded it.${approval.file === null ? '' : ` If you did not approve it in a terminal yourself, check ${approval.file}.`}`,
  configOutside: (name: string, at: number): string =>
    `The AIDLC settings of ${name} changed outside the pane, ${clock(at)}. No settings save in the pane recorded it. If you did not edit aidlc/aidlc.config.toml yourself, check the settings.`,
  cleared: (at: number): string => `The session goal was cleared, so the AIDLC run paused, ${clock(at)}.`,
  changesRequested: (approval: Approval, at: number): string => `Changes requested for the design of Task ${String(approval.task ?? '')} from the pane, ${clock(at)}.`,
  resumed: (at: number): string => `AIDLC run resumed from the pane, ${clock(at)}.`,
  continued: (at: number): string => `AIDLC run continued after a provider error, ${clock(at)}.`,
  raised: (limit: number, at: number): string => `Round limit raised to ${limit.toLocaleString('en-US')} and the AIDLC run resumed, ${clock(at)}.`,
  paused: (at: number): string => `AIDLC run paused, ${clock(at)}.`,
  setup: (name: string, preset: string, at: number): string => `AIDLC set up in ${name} from the pane (${preset}), ${clock(at)}.`,
  config: (summary: string, notes: readonly string[] = []): string => [`AIDLC settings changed: ${summary}`, ...notes].join(' '),
  finished: (allEight: boolean): string => (allEight ? 'AIDLC run finished: all eight gates passed.' : 'AIDLC run finished: every hard gate passed.'),
  /** N14: a campaign run whose campaign has not been judged: the kit side is closed, the campaign checks the rest. */
  closedForCampaign: (allEight: boolean): string => `AIDLC run closed: ${allEight ? 'all eight gates passed' : 'every hard gate passed'}. The campaign checks its own result next.`,
  campaignHeld: (problem: string, waivable: boolean): string =>
    `Every AIDLC task closed and the full check passed, but the campaign is not done. ${sentence(clip(problem, 240))}${waivable ? ' You can accept the evidence in the AIDLC pane.' : ' The run goes on.'}`,
  evidenceAccepted: (at: number): string => `Evidence accepted from the pane as it is, ${clock(at)}. The AIDLC run is finished.`,
  taskStalled: (steps: number, task: number | null, at: number): string =>
    `The AIDLC run paused after ${steps.toLocaleString('en-US')} steps with no progress${task === null ? '' : ` on Task ${String(task)}`}, ${clock(at)}. Say in the chat what should happen next, then resume.`,
  campaignStalled: (steps: number, stage: string, at: number): string =>
    `The AIDLC run paused after ${steps.toLocaleString('en-US')} steps with no progress on the campaign in the ${stage} stage, ${clock(at)}. Say in the chat what should happen next, then resume.`,
  campaignNotDone: (at: number): string => `The orchestrator marked the goal complete while the campaign still has units to translate or check, ${clock(at)}. The run goes on.`,
  stalled: (steps: number, at: number): string => `The AIDLC run paused after ${steps.toLocaleString('en-US')} steps with no requirements, plan or tasks, ${clock(at)}. Say in the chat what to build first, then resume.`,
  setupResumed: (at: number): string => `AIDLC is set up, so the run that waited for it continues, ${clock(at)}.`,
  reopened: (at: number): string => `Work went on after the AIDLC run finished, so the run continues, ${clock(at)}.`,
  /** `limit`: the hourly budget of the self-healing (the loop's `HEAL_PER_HOUR`). */
  selfHealed: (attempt: number, limit: number, model = true): string =>
    `The AIDLC run stopped ${model ? 'after a model error' : 'because the goal driver stopped'}; it continues on its own (attempt ${String(attempt)} of ${String(limit)}).`,
} as const
