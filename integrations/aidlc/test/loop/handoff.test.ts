// Hand-off round h1-r1 of A11 (build/defects/handoff-1-r1.md to handoff-7-r1.md). Nothing here was
// run live: these suites are the proof this build has, and the hand-off test plan names what the
// company team checks in a real session.
//   H1-01 / H3-1  the ordinary run after "stop campaign" (the export the campaign host calls)
//   H1-06         every POST route is denied to agents by the pattern built from the contract table
//   H1-07         the run record `code` is written and read before the wording of the note
//   H2-01         `/aidlc off` pauses the run goal; on again adopts and resumes it
//   H2-02 / H6-1  the stop guard is not asked while the run waits for a person; its steer is the host text
//   H2-04         a root that works on after the design-wait notice is stopped; the stall window while waiting on one task
//   H2-05         the reminder while the run waits for a person
//   H2-07         a tool permission request does not take the Now card from an open approval
//   H2-08 / H2-09 nothing proceeds only when no task is ready or in progress outside the approvals
//   H2-11         a plugin start with a live armed goal and autoResume off pauses nothing
//   H2-12         a request made before the setup starts the run at the setup click
//   H3-13 / H4-7  the campaign design approval's fingerprint holds the terms
//   H6-7, H6-10, H6-11, H6-13, H6-14, H6-17: card and reminder wording
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACTION_ROUTE_NAMES, apiPath } from '../../src/contract/index.js'
import type { AidlcBody, Approval, Campaign } from '../../src/contract/index.js'
import { campaignBlock } from '../fixtures/contract/snapshots.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { AT, generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { ACTION_PATHS } from '../../src/host/loop/actions.js'
import { registerCampaignTerms } from '../../src/host/loop/campaign-link.js'
import {
  ALSO_PERMISSION, checkpointCard, errorCard, FINISH_PERSON_ASK, finishLoopCard, stopGuardReasons, heldCard, HELD_NO_REASON, stopGuardSteer, TRANSCRIPT,
} from '../../src/host/loop/cards.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import { DENY_ACTION, DENY_CONFIG, targetsActionRoute } from '../../src/host/loop/guards.js'
import { DESIGN_WAIT_STEPS, pausedFromRecord, PERMISSION_SHOW_MS, startAfterCampaignStop, TASK_STALL_NOTICE_STEPS } from '../../src/host/loop/loop.js'
import { lastRunRecord, RUN_CODE } from '../../src/host/loop/ports.js'
import { APPROVAL_WAIT_LINE, capReminder, nothingProceeds, plansDoneOf, reminderState, reminderText } from '../../src/host/loop/state.js'
import { asLoopAgent, configKit, forget, injected, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
/** The general workspace without open approvals or kit run questions. */
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))
const KIT_GUARD_LEAD = 'A task in review status lacks a passing review on a hard gate. Run `aidlc review run` (or `aidlc review init --human` + finalize), or record a ## Review Waiver:.'
const guarding = (base: Answer, reason: string): Answer => (workspace, call, signal) =>
  call.kind === 'guard' && call.which === 'stop-guard' ? ok('guard', JSON.stringify({ decision: 'block', reason })) : base(workspace, call, signal)

const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1) as { state: string; phase: unknown; note: unknown; id: string; goal: unknown; kind?: string; code?: string } | undefined
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const guardCalls = (s: LoopSetup) => s.setup.runner.calls.filter(entry => entry.call.kind === 'guard').length

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}
/** No other task can go on: no task is ready, and no task but Task 42 (held by its design approval) is in progress or in review. */
const alone = (body: AidlcBody): AidlcBody => ({
  ...body,
  tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task.id !== 42 && task.status !== 'complete' && task.status !== 'abandoned' ? { ...task, status: 'complete' as const } : task)),
})
function steps(s: LoopSetup, agent: LoopAgent, count: number, from = 0): void {
  for (let i = 0; i < count; i++) s.commit(agent.session, { type: 'tool/call', data: { turn: 1, step: from + i, callId: `step-${String(from + i)}`, name: 'read_file', arguments: '{}' } })
}
const endTurn = async (s: LoopSetup, agent: LoopAgent, reason: unknown = { kind: 'completed' }): Promise<void> => {
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason } })
  await s.settle()
}

// ---- H1-01 / H3-1 ----------------------------------------------------------------------------------

const WHY = 'The campaign was stopped; planning the port as ordinary tasks'

async function stoppedCampaign(s: LoopSetup, agent: LoopAgent): Promise<void> {
  const goal = s.goals.get(agent)?.id ?? null
  s.setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'running', phase: 'implementation', goal, note: 'The engine translates the units' })
  await s.settle()
  // The person says "stop campaign": the campaign host writes the cancelled record, then calls the loop.
  s.setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'cancelled', phase: 'planning', goal, note: 'Campaign stopped by the person' })
  await s.settle()
  assert.equal(s.setup.runtime.liveOf(agent.session).run?.state, 'cancelled', 'fixture: the campaign run is cancelled')
}

test('after "stop campaign" the loop starts the ordinary run as a request of the person: a general running record with the reason, an active goal, no wait for a request (H1-01, H3-1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await stoppedCampaign(s, agent)
  // A workspace with no plan yet, in a session switched on by hand: an ordinary start would wait for a request.
  await withBody(s, agent, body => ({ ...body, tasks: [], approvals: [] }))
  const started = await startAfterCampaignStop(s.loop.host, agent, WHY)
  await s.settle()
  assert.equal(started, true)
  const run = lastRun(s)!
  assert.notEqual(run.id, 'camp-1')
  assert.equal(run.kind, 'general')
  assert.equal(run.state, 'running')
  assert.equal(runRecords(s, 's1').some(record => record.id === run.id && record.note === `Run started: ${WHY}`), true, 'the run-started record carries the reason')
  assert.equal(runRecords(s, 's1').some(record => record.id === run.id && record.note === 'Waiting for a request'), false)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(s.loop.memoryOf('s1').waitingForRequest, false)
})

test('the ordinary run after a stop adopts a run goal the stop left paused and resumes it; with no loop for the host nothing starts (H1-01)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await stoppedCampaign(s, agent)
  s.goals.pause(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  assert.equal(await startAfterCampaignStop(s.loop.host, agent, WHY), true)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(lastRun(s)?.kind, 'general')
  assert.notEqual(lastRun(s)?.state, 'paused')
  assert.equal(await startAfterCampaignStop({} as never, agent, WHY), false, 'a host with no loop')
})

// ---- H1-06 -----------------------------------------------------------------------------------------

test('every POST route the host registers is denied to agents by the guard pattern, which is built from the contract table of action routes (H1-06)', async () => {
  const s = await setupLoop()
  await s.root()
  const posts = s.setup.runtime.registries.routes.all.filter(entry => entry.method === 'POST')
  assert.ok(posts.length >= 6, 'the six action routes of the loop are registered')
  for (const entry of posts) {
    assert.equal(targetsActionRoute(`curl -X POST http://127.0.0.1:3090${entry.path} -d {}`), true, entry.path)
    assert.equal(targetsActionRoute(entry.path), true, entry.path)
  }
  for (const name of Object.values(ACTION_ROUTE_NAMES)) assert.equal(targetsActionRoute(apiPath(name)), true, name)
  // The loop registers every name of the table but the campaign host's own route.
  assert.deepEqual(Object.values(ACTION_PATHS).sort(), Object.values(ACTION_ROUTE_NAMES).filter(name => name !== ACTION_ROUTE_NAMES.stopCampaign).map(apiPath).sort())
  assert.equal(targetsActionRoute('curl http://127.0.0.1:3090/api/aidlc/snapshot?session=s1'), false, 'a read route is not an action')
  assert.equal(targetsActionRoute('curl -X POST http://127.0.0.1:3090/api//aidlc//run//resume'), true, 'doubled slashes')
})

// ---- H1-07 -----------------------------------------------------------------------------------------

test('a pause writes its machine-read code with the note, and the restart path reads the code before the wording (H1-07)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.actions.pause(agent)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.code, RUN_CODE.person)
  // The words can change without changing what a restart rebuilds.
  assert.equal(pausedFromRecord('Some later wording of this pause', undefined, null, AT, 512, RUN_CODE.person).reason, 'person')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.restart).reason, 'restart')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.fork).card?.title, 'Paused in this fork')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.otherDriver).reason, 'other-driver')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.cleared).reason, 'cleared')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.stalled(80)).card?.title, 'Paused: no plan yet')
  const task = pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.taskStalled(43, 120))
  assert.equal(task.card?.title, 'Paused: no progress on Task 43')
  assert.equal(task.task, 43)
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.taskStalled(null, 120)).card?.title, 'Paused: no progress')
  // H2-14: a campaign stall comes back as the campaign card, by its code and by its own note.
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.campaignStalled('design', 120)).card?.title, 'Paused: no progress on the campaign')
  assert.equal(pausedFromRecord('No campaign progress in the design stage after 120 steps', undefined, null, AT, 512).card?.title, 'Paused: no progress on the campaign')
  assert.match(pausedFromRecord('No campaign progress in the integrating stage after 131 steps', undefined, null, AT, 512).card?.detail ?? '', /131 steps in the integrating stage/u)
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.limit(256)).card?.title, 'Round limit reached (256 rounds)')
  const gate = pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.gate('validation', 43))
  assert.deepEqual([gate.reason, gate.task, gate.gate], ['gate', 43, 'validation'])
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.finish('validation', false)).card?.title, 'Validation failed 3 times in the full check')
  assert.equal(pausedFromRecord('x', undefined, null, AT, 512, RUN_CODE.finish('design', true)).card?.title, 'Design needs a review by a person')
  assert.equal(pausedFromRecord('Goal not started: anything', undefined, null, AT, 512, RUN_CODE.foreign).reason, 'foreign')
  assert.equal(pausedFromRecord('Orchestrator blocker: needs a key', undefined, null, AT, 512, RUN_CODE.blocked).error, 'needs a key')
  assert.equal(pausedFromRecord('Stopped on an error: provider 502', undefined, null, AT, 512, RUN_CODE.error).error, 'provider 502')
  // A code this build does not know, or one it cannot read, falls back to the note.
  assert.equal(pausedFromRecord('Paused by the person', undefined, null, AT, 512, 'a-later-code').reason, 'person')
  assert.equal(pausedFromRecord('Paused by the person', undefined, null, AT, 512, 'gate:nonsense:x').reason, 'person')
  // An approval trace is skipped by its code, whatever its words; an old one by its words.
  const events = [
    { type: 'plugin:aidlc/run', data: { state: 'paused', note: 'Paused by the person', code: RUN_CODE.person } },
    { type: 'plugin:aidlc/run', data: { state: 'paused', note: 'Some later wording of an approval trace', code: RUN_CODE.trace } },
    { type: 'plugin:aidlc/run', data: { state: 'paused', note: 'Design for Task 42 approved from the pane' } },
  ]
  assert.deepEqual(lastRunRecord(events), { state: 'paused', note: 'Paused by the person', code: 'person' })
})

// ---- H2-01 -----------------------------------------------------------------------------------------

test('/aidlc off pauses an active run goal so no round runs with AIDLC off; turning it on again adopts the goal and resumes it (H2-01)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  await s.setup.runtime.activate(agent, false)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'paused', 'no round can start: the goal is paused')
  assert.equal(s.goals.get(agent)?.activation, 'disarmed')
  assert.equal(lastRun(s)?.state, 'cancelled')
  const creates = s.goals.calls.filter(call => call.op === 'create').length
  await s.setup.runtime.activate(agent, true)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(s.goals.calls.filter(call => call.op === 'create').length, creates, 'the same goal, adopted')
  assert.equal(lastRun(s)?.state, 'running')
})

test('/aidlc off leaves a goal that is blocked for a person as it is; on again gives an active, armed goal that is blocked again only for the gate (H2-01)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  const pauses = s.goals.calls.filter(call => call.op === 'pause').length
  await s.setup.runtime.activate(agent, false)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'left as it is')
  assert.equal(s.goals.calls.filter(call => call.op === 'pause').length, pauses)
  // On again with nothing waiting for a person: the adopted goal is resumed.
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
  s.setup.runner.answer = quiet
  await s.setup.runtime.refresh(agent.session)
  await s.setup.runtime.activate(agent, true)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
})

// ---- H2-02 / H6-1 ----------------------------------------------------------------------------------

test('the stop guard is not asked while the run waits for a design approval and nothing else can go on; no steer reaches the root (H2-02)', async () => {
  const s = await setupLoop({ answer: guarding(generalAnswer, `${KIT_GUARD_LEAD}\n- [design] task-42: no human review record`) })
  const agent = await s.root()
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  const before = guardCalls(s)
  await s.loop.onTurnStopping(agent, 1, undefined)
  await s.settle()
  assert.equal(guardCalls(s), before, 'the kit guard was not spawned')
  assert.equal(agent.steered.length, 0)
  assert.notEqual(lastRun(s)?.state, 'held')
})

test('the stop guard steer and the held card carry the gate lines in the host words, never the kit instructions (H6-1, H2-02)', () => {
  const raw = `${KIT_GUARD_LEAD}\n- [implementation] task-43: review record missing; run aidlc review init --human --task 43\n- [validation] task-43: no passing review - record a ## Review Waiver: block or run aidlc review run`
  const reasons = stopGuardReasons(raw)
  assert.equal(reasons.length, 2)
  const steer = stopGuardSteer(43, reasons)
  for (const text of [steer, reasons.join(' '), heldCard(AT, null, reasons.join(' ')).detail]) {
    assert.doesNotMatch(text, /review init|review run|finalize|init --human|Waiver/u, text)
  }
  assert.match(steer, /^Task 43 is in review and a hard gate has no passing review record\./u)
  assert.match(steer, /You cannot record, approve or waive a review: do not run review commands/u)
  assert.match(steer, /end your turn\.$/u)
  assert.match(reasons[0]!, /^\[implementation\] task-43: review record missing \(a step for a person\)$/u)
  // A reason with no gate lines (an older kit): the generic sentence, still no instruction.
  assert.deepEqual(stopGuardReasons(KIT_GUARD_LEAD), [])
  assert.equal(heldCard(AT, null, '').detail, HELD_NO_REASON)
  assert.match(stopGuardSteer(null, []), /^A task is in review.*Say in one sentence that the task waits for the review of a person and end your turn\.$/su)
})

// ---- H2-04 -----------------------------------------------------------------------------------------

test('a root that keeps working after the design-wait notice is stopped by the host after 20 more steps; the goal stays blocked and the stop is not read as the person (H2-04)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const cancelled: unknown[][] = []
  ;(agent as unknown as { cancel(...args: unknown[]): void }).cancel = (...args: unknown[]) => { cancelled.push(args) }
  agent.status = 'running'
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(agent.steered.length, 1, 'the notice')
  steps(s, agent, DESIGN_WAIT_STEPS - 1)
  await s.settle()
  assert.equal(cancelled.length, 0)
  steps(s, agent, 1, DESIGN_WAIT_STEPS)
  await s.settle()
  assert.deepEqual(cancelled, [[{ kind: 'user' }, { keepInbox: true }]])
  assert.equal(s.loop.host.counters.extra.designWaitStops, 1)
  steps(s, agent, 5, 100)
  await s.settle()
  assert.equal(cancelled.length, 1, 'stopped once')
  agent.status = 'idle'
  await endTurn(s, agent, { kind: 'aborted', reason: { kind: 'user' } })
  assert.equal(lastRun(s)?.state, 'waiting_human', 'the host stop is not a pause by the person')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(nowCard(s, agent)?.kind, 'approval', 'the approval card stays')
})

test('the design-wait bound ends when the person writes, and at the turn end (H2-04)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const cancelled: unknown[][] = []
  ;(agent as unknown as { cancel(...args: unknown[]): void }).cancel = (...args: unknown[]) => { cancelled.push(args) }
  agent.status = 'running'
  await withBody(s, agent, alone)
  assert.notEqual(s.loop.memoryOf('s1').designWait, null)
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'What does the design say about retries?' }], source: { kind: 'user' } } })
  await s.settle()
  assert.equal(s.loop.memoryOf('s1').designWait, null)
  steps(s, agent, DESIGN_WAIT_STEPS + 5)
  await s.settle()
  assert.equal(cancelled.length, 0, 'the turn that answers the person is not stopped')
})

test('a run that waits for a person on one task while its goal is active has the no-progress window; a goal blocked for the gate has none (H2-04)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  // The general workspace: the design approval of Task 42 is open, Task 44 is ready, the goal is active.
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  agent.status = 'running'
  steps(s, agent, TASK_STALL_NOTICE_STEPS)
  await s.settle()
  const notices = injected(agent, 'notice').filter(entry => /made no progress in 80 steps/u.test(entry.text))
  assert.equal(notices.length, 1, 'the root that works on the other tasks is bounded')
  const t = await setupLoop()
  const other = await t.root()
  await withBody(t, other, alone)
  assert.equal(t.goals.get(other)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(t.loop.memoryOf('s1').stall, null, 'waiting for the person is not a run with no progress')
})

// ---- H2-05, H2-08 ----------------------------------------------------------------------------------

test('the reminder of a run that waits for a person says so and never "carry on with the tasks in progress" (H2-05, H2-08)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const waiting = alone(structuredClone(s.setup.runtime.body(agent.session)!))
  // Task 42 is in progress and held by its design approval; nothing else is open.
  assert.equal(waiting.tasks!.find(task => task.id === 42)?.status, 'in_progress')
  assert.equal(nothingProceeds(waiting, waiting.approvals), true)
  const state = reminderState(waiting)
  assert.equal(state.phase, 'approval')
  const text = reminderText(state)
  assert.ok(text.includes(APPROVAL_WAIT_LINE))
  assert.doesNotMatch(text, /carry on|Next ready task/u)
  assert.match(text, /no task work/iu)
  assert.match(text, /end your turn/u)
  assert.equal(capReminder(text), text, 'within the reminder cap')
  // A task in progress that no approval holds is work that goes on: not the approval phase.
  const body = structuredClone(s.setup.runtime.body(agent.session)!)
  const working = { ...body, tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task)) }
  assert.equal(nothingProceeds(working, working.approvals), false)
  assert.notEqual(reminderState(working).phase, 'approval')
  assert.doesNotMatch(reminderText(reminderState(working)), /waits for a person/u)
})

// ---- H2-07 -----------------------------------------------------------------------------------------

test('a tool permission request does not take the Now card from an open design approval; the card says a tool call waits in the chat too (H2-07)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  assert.equal(nowCard(s, agent)?.kind, 'approval')
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-p', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) } })
  s.commit(agent.session, { type: 'approval/asked', data: { id: 'ap-1', toolName: 'bash', callId: 'call-p' } })
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  const shown = s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })!
  assert.ok((shown.approvals ?? []).some(entry => entry.id.startsWith('question:permission:')), 'the request is still an approval answered in the chat')
  assert.equal(shown.now?.card.kind, 'approval')
  assert.ok(shown.now?.card.actions.some(action => action.approval === 'design:42'), 'Approve design stays on offer')
  assert.ok(shown.now?.card.detail.endsWith(ALSO_PERMISSION), shown.now?.card.detail)
  // The request is decided: the approval card is the plain one again.
  s.commit(agent.session, { type: 'approval/decided', data: { id: 'ap-1' } })
  await s.settle()
  assert.doesNotMatch(nowCard(s, agent)?.detail ?? '', /tool call also waits/u)
})

// ---- H2-11 -----------------------------------------------------------------------------------------

test('a plugin start with autoResume off while the run goal is active and armed pauses nothing: the process did not restart (H2-11)', async () => {
  const s = await setupLoop({ answer: quiet, settings: { autoResume: false } })
  const agent = await s.root()
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  const records = runRecords(s, 's1').length
  forget(s, 's1')
  const again = asLoopAgent(s.setup.fake.makeAgent('s1'))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'plugin-start')
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(s.loop.memoryOf('s1').paused, null)
  assert.equal(runRecords(s, 's1').filter(record => record.state === 'paused').length, 0)
  assert.equal(s.setup.runtime.counters.extra.restartPaused ?? 0, 0)
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.ok(runRecords(s, 's1').length >= records)
  // A real restart (the goal comes back disarmed) still pauses with Resume.
  s.goals.put(agent, { activation: 'disarmed' })
  forget(s, 's1')
  const cold = asLoopAgent(s.setup.fake.makeAgent('s1'))
  ;(cold as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(cold, 'resume')
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.code, RUN_CODE.restart)
})

// ---- H2-12 -----------------------------------------------------------------------------------------

test('a request made before the setup is taken up by the setup click: the run starts with a goal, it does not wait for a request (H2-12)', async () => {
  for (const asked of [true, false]) {
    const s = await setupLoop({ installed: false })
    s.setup.runner.answer = configKit(s, quiet)
    const agent = await s.root()
    const setup = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.kind === 'setup')!
    if (asked) {
      assert.equal(await s.loop.start(agent, 'request'), 'setup')
      assert.equal(s.loop.memoryOf('s1').requestBeforeSetup, true)
    }
    // After the setup the workspace has no plan yet (a new repo).
    const real = Object.getPrototypeOf(s.setup.runtime).body as (session: unknown) => AidlcBody | null
    s.setup.runtime.body = session => {
      const body = real.call(s.setup.runtime, session)
      return body === null || !body.workspace.installed ? body : { ...body, tasks: [], approvals: body.approvals.filter(entry => entry.kind === 'setup') }
    }
    const answer = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    await s.settle()
    const notes = runRecords(s, 's1').map(record => record.note)
    if (asked) {
      assert.ok(notes.includes('Run started: request'), notes.join(' | '))
      assert.ok(!notes.includes('Waiting for a request'))
      assert.equal(s.goals.get(agent)?.phase, 'active')
      assert.equal(s.loop.memoryOf('s1').requestBeforeSetup, false)
    } else {
      assert.ok(notes.includes('Waiting for a request'), notes.join(' | '))
      assert.equal(s.goals.get(agent), undefined)
    }
  }
})

// ---- H3-13 / H4-7 ----------------------------------------------------------------------------------

test('the fingerprint of the campaign design approval holds the terms: a changed unsafe budget or a changed terms digest of the campaign host changes it (H3-13, H4-7)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const approval: Approval = { id: 'campaign-design:camp-1', nonce: '', kind: 'design', task: null, gate: null, run: null, node: null, question: null, options: [], command: null }
  const campaign: Campaign = { ...campaignBlock(), id: 'camp-1', stage: 'design' }
  const body = { ...s.setup.runtime.body(agent.session)!, campaign }
  const first = s.loop.fingerprint(agent.session, approval, body)
  assert.equal(s.loop.fingerprint(agent.session, approval, structuredClone(body)), first, 'stable for the same terms')
  const budget = { ...body, campaign: { ...campaign, unsafe: { ...campaign.unsafe, budget: campaign.unsafe.budget + 5 } } }
  assert.notEqual(s.loop.fingerprint(agent.session, approval, budget), first, 'the unsafe budget is part of the terms')
  // The campaign host registers a digest of the full terms (policy, thresholds, folders).
  let digest = 'terms-1'
  const off = registerCampaignTerms(s.loop.host, (session, id) => { assert.equal(session.id, 's1'); assert.equal(id, approval.id); return digest })
  const withTerms = s.loop.fingerprint(agent.session, approval, body)
  assert.notEqual(withTerms, first)
  digest = 'terms-2'
  assert.notEqual(s.loop.fingerprint(agent.session, approval, body), withTerms, 'a changed policy changes the fingerprint')
  off()
  assert.equal(s.loop.fingerprint(agent.session, approval, body), first)
  // A kit approval is not touched by the campaign terms.
  const design = s.setup.runtime.body(agent.session)!.approvals[0] ?? { ...approval, id: 'design:42', task: 42 }
  const plain = s.loop.fingerprint(agent.session, design, body)
  const stop = registerCampaignTerms(s.loop.host, () => 'other')
  assert.equal(s.loop.fingerprint(agent.session, design, body), plain)
  stop()
})

// ---- wording: H6-7, H6-10, H6-11, H6-13, H6-14, H6-17 ------------------------------------------------

test('an error pause says what is true about the agents: it stops none of them (H6-7)', async () => {
  assert.match(errorCard(AT, 'The model call failed.', false, 0).detail, /^The model call failed\. Nothing runs until you resume\.$/u)
  assert.match(errorCard(AT, 'The model call failed.', true, 2).detail, /2 agents that were already working finish their part; nothing new starts until you resume\.$/u)
  assert.deepEqual(errorCard(AT, 'x', true, 1).actions.map(action => action.id), ['continue', 'resume', 'show-error'])
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.loop.pauseForError(agent, 'provider 502')
  await s.settle()
  const live = s.setup.runtime.liveOf(agent.session)
  const tag = { agentId: 'child-1', role: 'implementer', display: 'Implementer', glyph: 'impl', station: 'task:43', gate: null, attempt: 1, retryOf: null, handoffFrom: null, unit: null }
  const one = s.loop.contribution({ session: agent.session, live: { ...live, team: { ...live.team, live: [tag as never] } }, body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card
  assert.equal(one?.title, 'Paused after an error')
  assert.doesNotMatch(one?.detail ?? '', /were stopped/u)
  assert.match(one?.detail ?? '', /1 agent that was already working finishes its part/u)
  assert.match(nowCard(s, agent)?.detail ?? '', /Nothing runs until you resume\.$/u)
})

test('card, refusal and reminder wording of the hand-off review (H6-10, H6-11, H6-14, H6-17)', () => {
  assert.match(TRANSCRIPT.evidenceAccepted(Date.parse(AT)), /^Evidence accepted from the pane as it is, \d\d:\d\d\. The AIDLC run is finished\.$/u)
  assert.match(DENY_ACTION, /Cortex asks the person in the AIDLC pane: say in one sentence what waits for them and end your turn\.$/u)
  assert.doesNotMatch(DENY_ACTION, /Ask the person in chat/u)
  assert.match(DENY_CONFIG, /Do not work around it and do not suggest turning a gate off or lowering a setting\. If the person asked for a settings change, point them to the gear\.$/u)
  assert.doesNotMatch(DENY_CONFIG, /what you would change/u)
  assert.equal(finishLoopCard(AT, 'design', null, true).ask, FINISH_PERSON_ASK)
  assert.equal(FINISH_PERSON_ASK, 'record the missing review with the kit in a terminal (Show task names it) or relax that gate with the gear, then resume.')
  assert.notEqual(finishLoopCard(AT, 'validation', null, false).ask, FINISH_PERSON_ASK)
  const checkpoint: Approval = { id: 'run::node', nonce: '', kind: 'checkpoint', task: null, gate: null, run: null, node: 'sign-off', question: null, options: [], command: null }
  assert.equal(checkpointCard(AT, checkpoint).detail, 'The run waits at sign-off until you approve it.')
  assert.equal(checkpointCard(AT, { ...checkpoint, run: 'run-7' }).detail, 'Run run-7 waits at sign-off until you approve it.')
  // The plan is moved to plans/done under the AIDLC root the plan file is in.
  assert.equal(plansDoneOf('aidlc/plans/plan-a.md'), 'aidlc/plans/done/')
  assert.equal(plansDoneOf('process\\lifecycle\\plans\\active\\plan-a.md'), 'process/lifecycle/plans/done/')
  assert.equal(plansDoneOf('plan-a.md'), 'aidlc/plans/done/')
  const text = reminderText({ phase: 'audit', next: null, noNext: 'closed', failing: null, close: { file: 'process/lifecycle/plans/plan-a.md', done: plansDoneOf('process/lifecycle/plans/plan-a.md') }, campaign: false })
  assert.match(text, /move process\/lifecycle\/plans\/plan-a\.md to process\/lifecycle\/plans\/done\/ and set its Status to complete/u)
  assert.doesNotMatch(text, / aidlc\/plans\/done/u)
})
