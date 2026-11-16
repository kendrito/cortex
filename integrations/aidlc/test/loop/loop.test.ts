// The long-running loop inside the real host core (MASTER-PLAN A.3 steps 1 to 11, D.2): start and
// adoption, the change-only state reminder with its counters, human gates and questions, the
// gate runner, self-healing with backoff, the round limit, the stop guard backoff and `held`, the
// restart path with autoResume on and off, the finish, general auto-start, and the rules that
// no model tool reaches `resume` and host-authored messages never pose as the person (#6450).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GATE_TABLE } from '../../src/contract/index.js'
import type { AidlcBody, GateKey, GateMode } from '../../src/contract/index.js'
import { bandOf, scoreGeneral } from '../../src/detect/index.js'
import { deriveTaskGates } from '../../src/snapshot/index.js'
import type { GateCheck, GateMemory } from '../../src/snapshot/index.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { contextPorts } from '../../src/host/loop/wire.js'
import { GATE_ATTEMPTS, HEAL_BACKOFF_MS, pausedFromRecord, PERSON_NOTE, STEER_BACKOFF_MS } from '../../src/host/loop/loop.js'
import { PAUSED_BEFORE_NOTE, RESTART_NOTE, stopGuardSteer } from '../../src/host/loop/cards.js'
import { approvalTraceNote, isApprovalTrace, lastRunRecord } from '../../src/host/loop/ports.js'
import { GATE_BLOCK, RUN_OBJECTIVE } from '../../src/host/loop/goal.js'
import { STATUS_MIN_INTERVAL_MS } from '../../src/host/scheduler.js'
import { asLoopAgent, cards, forget, injected, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

/** The general workspace without open approvals or kit run questions. */
function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

const KIT_GUARD_LEAD = 'A task in review status lacks a passing review on a hard gate. Run `aidlc review run` (or `aidlc review init --human` + finalize), or record a ## Review Waiver:.'
const stopGuard = (reason: string): Answer => (workspace, call, signal) =>
  call.kind === 'guard' && call.which === 'stop-guard' ? ok('guard', JSON.stringify({ decision: 'block', reason })) : quiet(workspace, call, signal)

/** No other task can go on: no task is ready, and no task but Task 42 (held by its design approval) is in progress or in review (H2-08). */
const alone = (body: AidlcBody): AidlcBody => ({
  ...body,
  tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task.id !== 42 && task.status !== 'complete' && task.status !== 'abandoned' ? { ...task, status: 'complete' as const } : task)),
})

const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
/** The loop's Now card for a session now (its provider over the body in hand). */
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null

/** A new agent for the same session, as Cortex creates after a restart or a reopen. */
async function reopen(s: LoopSetup, agent: LoopAgent): Promise<LoopAgent> {
  const again = asLoopAgent(s.setup.fake.makeAgent(agent.session.id))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  return again
}

const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const

/** Replace the published body (a crafted plan state) and let the loop read it. */
async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const current = s.setup.runtime.body(agent.session)!
  const next = edit(structuredClone(current))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}

test('activation starts one run with the stable objective and injects the first state reminder', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const run = lastRun(s)
  assert.equal(run?.state, 'running')
  assert.equal(run?.id, 'run-1')
  const view = s.goals.get(agent)
  assert.equal(view?.objective, RUN_OBJECTIVE)
  assert.equal(run?.goal, view?.id)
  assert.equal(s.goals.calls.filter(call => call.op === 'create').length, 1)
  assert.equal(s.goals.calls.filter(call => call.op === 'edit' && s.goals.get(agent)?.objective !== RUN_OBJECTIVE).length, 0)
  const reminders = injected(agent, 'reminder')
  assert.ok(reminders.length >= 1)
  assert.match(reminders[0]!.text, /Next ready task: Task 44/u)
  assert.equal(s.setup.runtime.counters.reminderInjections, reminders.length)
  // The loop registers no model tool: nothing a model calls reaches resume, approvals or settings.
  assert.equal(s.setup.runtime.registries.tools.all.length, 0)
})

test('the state reminder is injected only when its triple changes, after compaction and on resume (counter test)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const counters = s.setup.runtime.counters
  const start = counters.reminderInjections
  // A rebuild with the same phase, next task and failing gate: nothing.
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(counters.reminderInjections, start)
  // The next ready task changes while the root is idle: one injection at once.
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 44 ? { ...task, status: 'in_progress' as const } : task)) }))
  assert.equal(counters.reminderInjections, start + 1)
  assert.equal(counters.extra.stateChanges, 1)
  // While the root works, two changes coalesce into one injection at its turn end.
  agent.status = 'running'
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 45 ? { ...task, deps_complete: true } : task)) }))
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 47 ? { ...task, status: 'in_progress' as const } : task)) }))
  assert.equal(counters.reminderInjections, start + 1)
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(counters.reminderInjections, start + 2)
  assert.equal(counters.extra.stateChanges, 2)
  // After compaction: always.
  s.commit(agent.session, { type: 'compaction/end', data: {} })
  await s.settle()
  assert.equal(counters.reminderInjections, start + 3)
  assert.equal(counters.extra.reminderCompactions, 1)
  // A switch of the run state alone (held, waiting, running) is not a change of the triple: nothing (D.2 plus or minus 0).
  for (const state of ['held', 'waiting_human', 'running'] as const) {
    s.loop.appendRun(agent.session, state, null)
    s.loop.reconcileNow(agent.session)
    await s.settle()
  }
  assert.equal(counters.reminderInjections, start + 3)
  assert.equal(counters.extra.stateChanges, 2)
  assert.equal(counters.reminderInjections, (counters.extra.stateChanges ?? 0) + (counters.extra.reminderCompactions ?? 0) + (counters.extra.reminderForced ?? 0), 'L2: injections = changes + compactions + forced')
  // Every reminder is a host-authored context (kind reminder), never a user message, within its cap.
  for (const reminder of injected(agent, 'reminder')) assert.ok(reminder.text.length <= 680)
})

test('a design approval blocks the goal with aidlc-gate when nothing else can proceed, and the approval route releases it', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  // The general workspace: Task 42 waits for its design approval, Task 44 is ready, a kit run asks a question.
  assert.equal(lastRun(s)?.state, 'waiting_human')
  // Other tasks go on, so the run is not in the approval phase (H2-09: the track agrees with the reminder).
  assert.notEqual(lastRun(s)?.phase, 'approval')
  assert.equal(s.goals.get(agent)?.phase, 'active', 'another task can proceed: the goal keeps running')
  // No task ready, but Task 43 is in progress and no approval holds it: work goes on, no block (H2-08).
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task)) }))
  assert.equal(s.goals.get(agent)?.phase, 'active', 'a task in progress outside the approval keeps the goal running')
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(lastRun(s)?.phase, 'approval')
  const card = nowCard(s, agent)
  assert.ok(card !== null && (card.kind === 'approval' || card.kind === 'question'))
  // The approvals close: the goal is resumed by the loop (not by a model tool) and the run runs again.
  await withBody(s, agent, body => ({ ...body, approvals: [] }))
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(lastRun(s)?.state, 'running')
})

test('an orchestrator question blocks the goal, shows the question card, and the answer in chat resumes it', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.questions.set('s1', [{ callId: 'call-9', question: 'Should service accounts share the limit?', detail: 'Task 44 needs this.', options: ['Yes', 'No'] }])
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-9', name: 'ask_user_question', arguments: '{}' } })
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(lastRun(s)?.state, 'waiting_human')
  const body = s.setup.runtime.body(agent.session)!
  const approval = body.approvals.find(entry => entry.id === 'question:call-9')
  assert.equal(approval?.kind, 'question')
  assert.notEqual(approval?.nonce, '', 'the core fills the nonce')
  assert.equal(body.now?.kind, 'question')
  assert.equal(body.now?.actions[0]?.id, 'answer')
  s.questions.delete('s1')
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'Yes' }], source: { kind: 'user-question-reply', callId: 'call-9', outcome: 'answered' } } })
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(lastRun(s)?.state, 'running')
})

/**
 * Task 43's validation gate through the real derivation (snapshot/gates.ts) and its attempt memory:
 * `step(true)` is a re-check (running), `step(false)` the next failure with the same finding. `work`
 * is the handoff the task shows (work on the task changes it); null keeps the task's own.
 */
function gateSteps(s: LoopSetup, agent: LoopAgent) {
  const task = s.setup.runtime.body(agent.session)!.tasks!.find(entry => entry.id === 43)!
  const memory: GateMemory = new Map()
  const modes = Object.fromEntries(GATE_TABLE.map(gate => [gate.key, 'hard'])) as Record<GateKey, GateMode>
  const check: GateCheck = { status: 'FAIL', state: 'hard', findings: [{ level: 'error', message: 'test_cursor_resume failed', location: task.file }], at: '2026-11-14T10:00:00.000Z', head: null }
  const derive = (checking: boolean) => deriveTaskGates({ id: task.id, file: task.file, status: task.status, requirements: task.requirements }, { blocking: null, reviews: [], agents: [] }, {
    modes, checks: { validation: check }, kitOk: true, inFlight: checking ? { validation: 'all' } : {}, at: '2026-11-14T10:00:00.000Z',
  }, memory)
  return async (checking: boolean, work: number | null) => {
    const gates = derive(checking)
    await withBody(s, agent, body => ({
      ...body,
      tasks: body.tasks!.map(entry => (entry.id !== 43 ? entry : { ...entry, gates, ...work === null ? {} : { handoff: { agent: 'implementer-1', role: 'implementer', commits: work, tests_run: work } } })),
    }))
    return gates.find(gate => gate.key === 'validation')!
  }
}

test(`gate loop: ${String(GATE_ATTEMPTS)} failed attempts after work on the task pause the run with its finding; re-checks with no work on it never count (P3-4)`, async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const step = gateSteps(s, agent)
  // Re-checks caused by other work (another task's files, the prompt log): the snapshot's attempt
  // counter rises with every one, the task's own inputs do not. Never an attempt, never a pause.
  const seen: { status: string; attempt: number; as_of: string | null }[] = []
  for (let i = 1; i <= GATE_ATTEMPTS + 1; i++) {
    if (i > 1) seen.push(await step(true, null))
    const failed = await step(false, null)
    seen.push(failed)
    assert.equal(failed.attempt, i)
  }
  assert.deepEqual(seen.map(gate => gate.status), ['fail', 'running', 'fail', 'running', 'fail', 'running', 'fail'])
  assert.equal(new Set(seen.filter(gate => gate.status === 'fail').map(gate => gate.as_of)).size, 1, 'the same failure keeps its as_of')
  assert.notEqual(lastRun(s)?.state, 'paused', 'four re-checks with no work on Task 43: no pause')
  // Work on the task between failures (its handoff moved): each failure after it is an attempt.
  for (let attempt = 1; attempt <= GATE_ATTEMPTS; attempt++) {
    await step(true, attempt)
    // A second re-check with no new work is not another attempt.
    await step(false, attempt)
    await step(true, attempt)
    await step(false, attempt)
    if (attempt < GATE_ATTEMPTS) assert.notEqual(lastRun(s)?.state, 'paused', `not paused after attempt ${String(attempt)}`)
  }
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, 'Validation failed 3 times on Task 43')
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'paused')
  assert.match(card!.title, /Validation failed 3 times on Task 43/u)
  assert.match(card!.detail, /test_cursor_resume failed/u)
  // A person resumes: three more failed attempts are needed before it pauses again.
  const resumed = await s.actions.resume(agent, { continue: false, raiseLimit: false, continuation: null }, 'command')
  assert.ok('ok' in resumed, JSON.stringify(resumed))
  await s.settle()
  assert.notEqual(lastRun(s)?.state, 'paused')
  await step(true, 10)
  await step(false, 10)
  assert.notEqual(lastRun(s)?.state, 'paused', 'attempt 4 is the first after the resume')
})

test('gate loop: nothing counts while the campaign engine holds the goal (P3-4)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const step = gateSteps(s, agent)
  s.goals.block(agent, s.goals.get(agent)!, { code: 'aidlc-engine', message: 'The engine runs the units.' })
  await s.settle()
  for (let attempt = 1; attempt <= GATE_ATTEMPTS + 1; attempt++) {
    await step(true, attempt)
    await step(false, attempt)
  }
  assert.notEqual(lastRun(s)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, 'aidlc-engine')
})

test('self-healing: a disarm after a model error is re-armed after 30 s, 2 min and 10 min; the fourth in an hour pauses with Resume and Continue', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const fail = async (): Promise<void> => {
    s.goals.disarm(agent)
    s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'The provider answered 503.' } } } })
    s.loop.onActivation('s1', 'disarmed')
    await s.settle()
  }
  for (let i = 0; i < 3; i++) {
    await fail()
    assert.equal(s.goals.get(agent)?.activation, 'disarmed', 'nothing before the backoff')
    s.setup.clock.advance(HEAL_BACKOFF_MS[i]! - 1)
    assert.equal(s.goals.get(agent)?.activation, 'disarmed')
    s.setup.clock.advance(1)
    await s.settle()
    assert.equal(s.goals.get(agent)?.activation, 'armed', `re-armed after attempt ${String(i + 1)}`)
  }
  assert.equal(s.setup.runtime.counters.extra.selfHeals, 3)
  s.continuation.set('s1', 77)
  await fail()
  assert.equal(lastRun(s)?.state, 'paused')
  const card = nowCard(s, agent)
  assert.equal(card?.title, 'Paused after an error')
  assert.deepEqual(card?.actions.map(action => action.id), ['continue', 'resume', 'show-error'])
})

test('self-healing also runs while a human gate on another task is open (waiting_human) and while held', async () => {
  const fail = async (x: LoopSetup, a: LoopAgent): Promise<void> => {
    x.goals.disarm(a)
    x.commit(a.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'The provider answered 503.' } } } })
    x.loop.onActivation('s1', 'disarmed')
    await x.settle()
  }
  const s = await setupLoop()
  const agent = await s.root()
  // The general workspace: the design approval of Task 42 is open while Task 44 runs.
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  await fail(s, agent)
  s.setup.clock.advance(HEAL_BACKOFF_MS[0]!)
  await s.settle()
  assert.equal(s.goals.get(agent)?.activation, 'armed', 'healed while waiting_human')
  assert.equal(s.setup.runtime.counters.extra.selfHeals, 1)
  // Held by the stop guard (nothing else open): healed too.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  t.loop.memoryOf('s1').held = { task: 43, reason: 'held for the test', at: new Date(t.setup.clock.now()).toISOString() }
  t.loop.appendRun(other.session, 'held', 'held for the test')
  await t.settle()
  assert.equal(lastRun(t)?.state, 'held')
  await fail(t, other)
  t.setup.clock.advance(HEAL_BACKOFF_MS[0]!)
  await t.settle()
  assert.equal(t.goals.get(other)?.activation, 'armed', 'healed while held')
  assert.equal(t.setup.runtime.counters.extra.selfHeals, 1)
})

test('a person abort pauses the run with Resume and is never re-armed; max-tokens and a stop of the goal driver are healed; a disposal is left to the restart (P3-1)', async () => {
  const disarm = async (x: LoopSetup, a: LoopAgent, reason: unknown | null): Promise<void> => {
    x.goals.disarm(a)
    if (reason !== null) x.commit(a.session, { type: 'turn/end', data: { turn: 1, reason } })
    x.loop.onActivation('s1', 'disarmed')
    await x.settle()
  }
  // The person stopped their own turn (Escape): Paused with Resume, never re-armed by the loop.
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await disarm(s, agent, { kind: 'aborted', reason: { kind: 'user' } })
  assert.equal(s.setup.runtime.counters.extra.selfHealScheduled ?? 0, 0)
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, PERSON_NOTE)
  const card = nowCard(s, agent)
  assert.equal(card?.title, 'Paused')
  assert.deepEqual(card?.actions.map(action => action.id), ['resume'])
  s.setup.clock.advance(HEAL_BACKOFF_MS[2]!)
  await s.settle()
  assert.equal(s.goals.get(agent)?.activation, 'disarmed')
  // Max-tokens: healed after 30 s.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  await disarm(t, other, { kind: 'max-tokens' })
  assert.equal(t.setup.runtime.counters.extra.selfHealScheduled, 1)
  t.setup.clock.advance(HEAL_BACKOFF_MS[0]!)
  await t.settle()
  assert.equal(t.goals.get(other)?.activation, 'armed')
  // No recent cause (a failed durability flush, a driver failure): healed the same way, never a silent "running".
  const u = await setupLoop({ answer: quiet })
  const third = await u.root()
  await disarm(u, third, null)
  assert.equal(u.setup.runtime.counters.extra.selfHealScheduled, 1)
  u.setup.clock.advance(HEAL_BACKOFF_MS[0]!)
  await u.settle()
  assert.equal(u.goals.get(third)?.activation, 'armed')
  assert.ok(cards(third).some(text => text.includes('because the goal driver stopped')), cards(third).join(' | '))
  // A disposal aborts the round: the restart path of the next agent takes it.
  const v = await setupLoop({ answer: quiet })
  const fourth = await v.root()
  await disarm(v, fourth, { kind: 'aborted', reason: { kind: 'disposed' } })
  assert.equal(v.setup.runtime.counters.extra.selfHealScheduled ?? 0, 0)
  assert.notEqual(lastRun(v)?.state, 'paused')
})

test('round limit: the driver block at the cap is raised within maxRounds; at maxRounds the run pauses and only a click raises it', async () => {
  const s = await setupLoop({ answer: quiet, settings: { maxRounds: 6 } })
  const agent = await s.root()
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 6, 'the cap never exceeds the setting')
  // Below the setting: raised and resumed by itself.
  s.goals.put(agent, { maxGoalRounds: 4, roundsStarted: 4 })
  s.goals.block(agent, s.goals.get(agent)!, { code: 'round-limit', message: 'cap' })
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 6)
  // At the setting: paused with the round-limit card; nothing loops and nothing raises silently.
  s.goals.put(agent, { roundsStarted: 6 })
  s.goals.block(agent, s.goals.get(agent)!, { code: 'round-limit', message: 'cap' })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 6)
  const card = nowCard(s, agent)
  assert.equal(card?.title, 'Round limit reached (6 rounds)')
  assert.equal(card?.actions[0]?.id, 'raise-limit')
})

test('round limit after a restart: a raise a person made lives in the goal cap; the card shows the cap actually reached', async () => {
  const s = await setupLoop({ answer: quiet, settings: { maxRounds: 6 } })
  const agent = await s.root()
  // Before the restart the person raised the limit: the goal cap is 10, the memory of the raise is gone.
  forget(s, 's1')
  s.goals.put(agent, { maxGoalRounds: 10, roundsStarted: 10 })
  s.goals.block(agent, s.goals.get(agent)!, { code: 'round-limit', message: 'cap' })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 10, 'never lowered, never raised silently')
  assert.equal(nowCard(s, agent)?.title, 'Round limit reached (10 rounds)')
  assert.equal(s.loop.limitOf('s1'), 10)
  // Raise the limit and resume: the cap reached plus 256 (not the setting plus 256, which the cap already passed).
  const raise = await post(s, '/api/aidlc/run/resume', { session: 's1', continue: false, raiseLimit: true, continuation: null })
  assert.equal(raise.status, 200, JSON.stringify(raise.json))
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 266)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(s.loop.limitOf('s1'), 266)
})

test('stop guard: one steer per task per 10 minutes; within the backoff the run shows held with the held card', async () => {
  // The kit's stop-guard reason as the kit writes it (kit/aidlc/cli/commands/review/guards.py): its lead with instructions, then one line per gate.
  const reason = '[implementation] Task 43 is marked in review but no review record is sealed.'
  const s = await setupLoop({ answer: stopGuard(`${KIT_GUARD_LEAD}\n- ${reason}`) })
  const agent = await s.root()
  await s.loop.onTurnStopping(agent, 1, undefined)
  assert.equal(agent.steered.length, 1)
  assert.equal((agent.steered[0] as { kind: string }).kind, 'notice', 'a host notice, not the person')
  // The host's own words around the gate's line; never the kit's instructions (H6-1, H2-02).
  const steer = (agent.steered[0] as { text: string }).text
  assert.equal(steer, stopGuardSteer(43, [reason]))
  assert.ok(steer.includes(reason))
  assert.doesNotMatch(steer, /review init|review run|finalize|Waiver|init --human/u)
  assert.match(steer, /Say in one sentence that Task 43 waits for the review of a person and end your turn\.$/u)
  await s.loop.onTurnStopping(agent, 1, undefined)
  assert.equal(agent.steered.length, 1, 'once per turn')
  await s.loop.onTurnStopping(agent, 2, undefined)
  await s.settle()
  assert.equal(agent.steered.length, 1, 'once per task per 10 minutes')
  assert.equal(lastRun(s)?.state, 'held')
  const body = s.setup.runtime.body(agent.session)!
  assert.equal(body.now?.kind, 'held')
  assert.equal(body.now?.title, 'Held open: Task 43 has no review record')
  assert.equal(body.health.stopHeld, reason)
  s.setup.clock.advance(STEER_BACKOFF_MS)
  await s.loop.onTurnStopping(agent, 3, undefined)
  assert.equal(agent.steered.length, 2)
})

test('restart with autoResume on: the active, disarmed goal is resumed (cap raised first) and the reminder is injected again', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.goals.put(agent, { activation: 'disarmed', roundsStarted: 64, maxGoalRounds: 64 })
  const again = asLoopAgent(s.setup.fake.makeAgent('s1'))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 80)
  assert.equal(s.setup.runtime.counters.extra.restartResumed, 1)
  assert.equal(injected(again, 'reminder').length, 1)
})

test('restart while a human approval is open and another task is ready: the disarmed goal is armed again (A.3 steps 4 and 8)', async () => {
  // The general workspace: the design approval for Task 42 is open and Task 44 is ready.
  const s = await setupLoop()
  const agent = await s.root()
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  s.goals.put(agent, { activation: 'disarmed' })
  forget(s, 's1')
  await reopen(s, agent)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed', 'a round runs again')
  assert.equal(s.setup.runtime.counters.extra.restartResumed, 1)
})

test('restart while a human approval is open and nothing else can proceed: the goal is blocked with aidlc-gate and armed once the approvals close', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  // No task is ready and none is in progress outside the approval: the loop blocks the goal for the gate.
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  // After the restart the goal comes back active and disarmed.
  const { blockedReason: _gone, ...rest } = s.goals.get(agent)!
  s.goals.views.set('s1', { ...rest, phase: 'active', activation: 'disarmed' })
  forget(s, 's1')
  await reopen(s, agent)
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  // The approvals close: the gate releases the goal.
  await withBody(s, agent, body => ({ ...body, approvals: [] }))
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(lastRun(s)?.state, 'running')
})

test('restart with autoResume off: Paused with Resume, and no goal call', async () => {
  const s = await setupLoop({ answer: quiet, settings: { autoResume: false } })
  const agent = await s.root()
  s.goals.put(agent, { activation: 'disarmed' })
  const calls = s.goals.calls.length
  const again = asLoopAgent(s.setup.fake.makeAgent('s1'))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  assert.equal(s.goals.calls.length, calls)
  assert.equal(s.goals.get(agent)?.activation, 'disarmed')
  assert.equal(lastRun(s)?.state, 'paused')
  const card = nowCard(s, again)
  assert.equal(card?.kind, 'paused')
  assert.equal(card?.title, 'Paused', 'a plain pause, not an error')
  assert.equal(card?.detail, RESTART_NOTE)
  assert.deepEqual(card?.actions.map(action => action.id), ['resume'])
  assert.equal(lastRun(s)?.note, RESTART_NOTE)
})

test('a run paused before a restart gets its card back from the run record: the person, the limit, the gate loop', async () => {
  // A person paused it.
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.actions.pause(agent)
  await s.settle()
  assert.equal(lastRun(s)?.note, PERSON_NOTE)
  forget(s, 's1')
  const again = await reopen(s, agent)
  const card = nowCard(s, again)
  assert.equal(card?.title, 'Paused')
  assert.match(card!.detail, /You paused the run/u)
  assert.equal(s.goals.get(agent)?.phase, 'paused', 'no goal call: it stays paused')
  // Paused by the person, then an approval clicked: its trace record keeps the paused state, and the
  // card after a restart is still the person's pause, not an error with the trace's words.
  // The kit records the approval: from then on its resume answers carry no open approval (and no
  // run question), so no approval card can outrank the pause after the restart. The approve
  // route's closing host.refresh rebuilds the body from the cached kit inputs only; the kit status
  // re-read (KitScheduler.refreshStatus, which the watcher starts once the kit writes its record)
  // is what reads the closed approvals. The test has no watcher, so it starts that re-read itself.
  let approvedYet = false
  const closing: Answer = (workspace, call, signal) => {
    if (call.kind === 'review-approve') approvedYet = true
    return approvedYet ? quiet(workspace, call, signal) : generalAnswer(workspace, call, signal)
  }
  const p = await setupLoop({ answer: closing })
  const mine = await p.root()
  p.actions.pause(mine)
  await p.settle()
  const design = p.setup.runtime.body(mine.session)!.approvals.find(entry => entry.id === 'design:42')!
  const approved = await post(p, '/api/aidlc/approve', { session: 's1', approval: design.id, nonce: design.nonce })
  assert.equal(approved.status, 200, JSON.stringify(approved.json))
  await p.settle()
  assert.equal(lastRun(p)?.state, 'paused')
  assert.equal(lastRun(p)?.note, 'Design for Task 42 approved from the pane')
  // What the watcher would do after the kit writes its record: one status re-read (past the 2 s
  // rate limit on the fake clock). Not scheduler.retry(), which also starts a full check.
  p.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
  await p.setup.runtime.hubs.get(p.setup.runtime.rootOf(mine.session))!.scheduler.refreshStatus()
  await p.settle()
  // The status re-read appends no run record: the newest record is still the paused trace.
  assert.equal(lastRun(p)?.state, 'paused')
  assert.equal(lastRun(p)?.note, 'Design for Task 42 approved from the pane')
  assert.equal(p.setup.runtime.body(mine.session)!.approvals.length, 0)
  forget(p, 's1')
  const reopened = await reopen(p, mine)
  const paused = nowCard(p, reopened)
  assert.equal(paused?.title, 'Paused')
  assert.match(paused!.detail, /You paused the run/u)
  // The round limit: the cap the goal reached.
  const t = await setupLoop({ answer: quiet, settings: { maxRounds: 6 } })
  const other = await t.root()
  t.goals.put(other, { roundsStarted: 6 })
  t.goals.block(other, t.goals.get(other)!, { code: 'round-limit', message: 'cap' })
  await t.settle()
  forget(t, 's1')
  const back = await reopen(t, other)
  assert.equal(nowCard(t, back)?.title, 'Round limit reached (6 rounds)')
  // The pure rebuild: the gate loop names the gate and its finding; an unknown note is a plain pause; an error keeps its words.
  const at = '2026-11-14T10:00:00.000Z'
  const body = t.setup.runtime.body(back.session)
  assert.equal(pausedFromRecord('Validation failed 3 times on Task 43', undefined, body, at, 6).card?.title, 'Validation failed 3 times on Task 43')
  assert.equal(pausedFromRecord(null, undefined, body, at, 6).card?.detail, PAUSED_BEFORE_NOTE)
  const error = pausedFromRecord('The provider answered 503.', undefined, body, at, 6)
  assert.equal(error.reason, 'error')
  assert.equal(error.card, null, 'the error card (Continue, Resume) is built when shown')
  assert.equal(error.error, 'The provider answered 503.')
})

test("lastRunRecord: approval traces never decide why a run is paused (decision 27)", () => {
  const record = (state: string, note: string | null) => ({ type: 'plugin:aidlc/run', data: { id: 'run-1', kind: 'general', state, note } })
  const trace = approvalTraceNote('Design for Task 42', false)
  assert.equal(isApprovalTrace(trace), true)
  // (a) The person paused, then an approval was clicked: the person's note.
  assert.deepEqual(lastRunRecord([record('paused', PERSON_NOTE), record('paused', trace)]), { state: 'paused', note: PERSON_NOTE })
  // (b) A later real pause after the trace wins: the limit note.
  const limit = 'Round limit reached (262 rounds)'
  assert.deepEqual(lastRunRecord([record('paused', PERSON_NOTE), record('paused', trace), record('paused', limit)]), { state: 'paused', note: limit })
  // (c) A long checkpoint name is clipped (ends in an ellipsis) and still read as a trace.
  const long = approvalTraceNote('Checkpoint ' + 'x'.repeat(400), true)
  assert.ok(long.includes('… sent back with changes from the pane'), long)
  assert.equal(isApprovalTrace(long), true)
  assert.equal(lastRunRecord([record('paused', long)]), null)
})

test('finish: every task closed and the full check passed: complete, finished record, done card', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  await withBody(s, agent, body => ({
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } } },
  }))
  assert.ok(checks >= 1, 'a full check ran first')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.equal(lastRun(s)?.state, 'finished')
  assert.ok(cards(agent).some(text => text === 'AIDLC run finished: all eight gates passed.'))
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
  s.setup.runtime.rebuild(agent.session)
  await s.settle()
})

test('finish: a failing full check names its hard gate in the reminder, starts no check loop, and the run finishes once the gate is fixed', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  await withBody(s, agent, body => ({
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const })),
    health: { ...body.health, check: { result: 'failed', as_of: body.at, head: null, failing_hard: ['validation'], gates: { ...ALL_PASS, validation: 'FAIL' } } },
  }))
  const first = checks
  assert.ok(first >= 1, 'the full check ran')
  assert.notEqual(lastRun(s)?.state, 'finished')
  assert.notEqual(s.goals.get(agent)?.phase, 'complete')
  assert.match(injected(agent, 'reminder').at(-1)!.text, /Failing gate: Validation in the full check/u)
  // Nothing changed: the finish is not tried again (no check loop).
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(checks, first)
  // The model fixed it: the gate check passes, the finish runs again and completes.
  await withBody(s, agent, body => ({ ...body, health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS } } } }))
  assert.equal(checks, first + 1, 'one more full check, at the finish')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.equal(lastRun(s)?.state, 'finished')
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
  s.setup.runtime.rebuild(agent.session)
  await s.settle()
})

test('a goal the model marks complete while tasks are open does not finish the run: it pauses and says why', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.match(String(lastRun(s)?.note), /still has open tasks/u)
})

test('auto-start: a request at or above 0.70 promotes the session mid-session; suggest mentions once and never promotes', async () => {
  const strong = 'Build a CSV export feature with a backend API, database migrations and tests, step by step.'
  const s = await setupLoop({ answer: quiet })
  const agent = asLoopAgent(s.setup.fake.makeAgent('s2'))
  await s.setup.runtime.agentCreated(agent, 'new')
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: strong }], source: { kind: 'user' } } })
  await s.settle()
  const activation = s.setup.fake.appended.find(entry => entry.session === 's2' && entry.type === 'plugin:aidlc/activate')
  assert.deepEqual((activation?.data as { on: boolean; by: string }).by, 'auto')
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  const t = await setupLoop({ answer: quiet, settings: { autoStart: 'suggest' } })
  const other = asLoopAgent(t.setup.fake.makeAgent('s3'))
  await t.setup.runtime.agentCreated(other, 'new')
  for (let i = 0; i < 2; i++) {
    t.commit(other.session, { type: 'user/message', data: { content: [{ type: 'text', text: strong }], source: { kind: 'user' } } })
    await t.settle()
  }
  assert.equal(t.setup.fake.appended.filter(entry => entry.session === 's3' && entry.type === 'plugin:aidlc/activate').length, 0)
  assert.equal(cards(other).filter(text => text.includes('/aidlc on')).length, 1)
})

test('auto-start borderline: one structured call on the session model with only the text and the language table', async () => {
  const text = 'Build the export feature from the requirements'
  assert.equal(bandOf(scoreGeneral(text, null, { openTasks: 0 }).points), 'borderline', 'fixture: a borderline request')
  const s = await setupLoop({ answer: quiet, ask: () => '{"intent":"feature","source":null,"target":null,"scope":"module","confidence":0.9}' })
  const agent = asLoopAgent(s.setup.fake.makeAgent('s4'))
  await s.setup.runtime.agentCreated(agent, 'new')
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
  await s.settle()
  assert.equal(s.asked.length, 1)
  assert.match(s.asked[0]!.user, /^Request \(JSON string\): "Build the export feature from the requirements"\n\nCode in the workspace by language:\nnone found$/u)
  assert.equal(s.loop.autoStart.borderlineCalls, 1)
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  // A malformed answer does not enter.
  const t = await setupLoop({ answer: quiet, ask: () => 'Sure, this needs a plan!' })
  const other = asLoopAgent(t.setup.fake.makeAgent('s5'))
  await t.setup.runtime.agentCreated(other, 'new')
  t.commit(other.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
  await t.settle()
  assert.equal(t.setup.runtime.isActive(other.session), false)
})

test('host-authored messages keep a non-user source kind; only the request-changes note is the person (#6450)', () => {
  const sources: unknown[] = []
  const ports = contextPorts({}, {
    createUserMessage: message => { sources.push(message.source); return message },
    assembler: () => { throw new Error('unused') },
  })
  ports.message({ kind: 'reminder', text: 'Phase: Implementation.' })
  ports.message({ kind: 'notice', text: 'kept open', summary: 'held' })
  ports.message({ kind: 'person', text: 'Please split the writer.' })
  assert.deepEqual(sources.map(source => (source as { kind: string }).kind), ['aidlc', 'aidlc', 'user'])
  assert.equal((sources[0] as { form: string }).form, 'snapshot')
  assert.deepEqual((sources[0] as { sections: { name: string }[] }).sections.map(section => section.name), ['aidlc:resume'])
  assert.equal((sources[1] as { form: string }).form, 'notice')
})
