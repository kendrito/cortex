// The loop fixes of the 2026-11-15 round (build/resume/OPEN-FIXES-1115.md, section A11): the live
// runs L3 (one reminder per change, an interrupted turn, no plan after many steps), L5 (a question
// shows as needing the person), L6 (a campaign run keeps its phase, the per-task design card, a
// refused approval says why, the run continues after the setup) and adversarial round 2 (the done
// card with no check result, a stale finish check, no general run after Stop campaign or on
// "thanks", only a fork is called a fork, one memory per workspace, a person's stop during the
// heal backoff, approval traces bound to their record).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, GateKey, RunInfo } from '../../src/contract/index.js'
import { GATE_TABLE } from '../../src/contract/index.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { AT, failed, generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { noLeadNote, rosterHasLead } from '../../src/host/loop/actions.js'
import {
  approvalProblem, designCard, doneCard, NO_CHECK_DETAIL, OTHER_DRIVER_NOTE, PERMISSION_NEEDS,
} from '../../src/host/loop/cards.js'
import {
  changesKey, FINISH_STALE, HEAL_BACKOFF_MS, outsideDesigns, pausedFromRecord, PERMISSION_SHOW_MS, PERSON_NOTE, RootMemory, sealKey, STALL_GRACE_STEPS, STALL_MIN_STEPS,
  STALL_NOTICE_MS, STALL_NOTICE_STEPS, TASK_STALL_NOTICE_STEPS, TRACE_TTL_MS,
} from '../../src/host/loop/loop.js'
import { questionOfCall, sourcedNote } from '../../src/host/loop/ports.js'
import { doneNumbers, progressKeyOf } from '../../src/host/loop/state.js'
import { supersedeQueuedReminder } from '../../src/host/loop/wire.js'
import { asLoopAgent, cards, configKit, forget, injected, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

const APPROVE = '/api/aidlc/approve'
const RESUME = '/api/aidlc/run/resume'
const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const
const later = (minutes: number): string => new Date(Date.parse(AT) + minutes * 60_000).toISOString()
const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const outsideCards = (agent: LoopAgent): string[] => cards(agent).filter(text => text.includes('outside the pane'))
const say = (s: LoopSetup, agent: LoopAgent, text: string) => s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
const FEATURE = 'Build a CSV export feature with a backend API, database migrations and tests, step by step.'

/** Show the loop a crafted body. */
async function show(s: LoopSetup, agent: LoopAgent, body: AidlcBody): Promise<AidlcBody> {
  s.setup.runtime.body = () => body
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return body
}

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  return show(s, agent, edit(structuredClone(s.setup.runtime.body(agent.session)!)))
}

function restoreBody(s: LoopSetup): void {
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
}

async function reopen(s: LoopSetup, agent: LoopAgent): Promise<LoopAgent> {
  const again = asLoopAgent(s.setup.fake.makeAgent(agent.session.id))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  return again
}

/** A session switched on with only the records given in its log (an older build, or a campaign that ended). */
async function legacyOn(s: LoopSetup, id: string, extra: { type: string; data: unknown }[] = []): Promise<LoopAgent> {
  const agent = asLoopAgent(s.setup.fake.makeAgent(id))
  let seq = 0
  for (const event of [{ type: 'plugin:aidlc/activate', data: { on: true, by: 'user', reason: 'AIDLC was turned on' } }, ...extra]) {
    seq += 1
    agent.session.events.push({ ...event, ignorable: true, seq, time: Date.parse(AT) + seq * 1000 })
  }
  agent.session.seq = seq
  await s.setup.runtime.agentCreated(agent, 'resume')
  await s.settle()
  await s.setup.runtime.refresh(agent.session)
  await s.settle()
  assert.ok(s.setup.runtime.isActive(agent.session), 'fixture: the activation record folds')
  return agent
}

/** The body with a human design record on a task. */
function withDesign(body: AidlcBody, id: number, state: 'approve' | 'blocked' | 'stale' | 'unsealed', verdict: string, sealedAt: string): AidlcBody {
  return {
    ...body,
    tasks: body.tasks!.map(task => (task.id !== id ? task : { ...task, reviews: [...task.reviews.filter(review => review.gate !== 'design'), { gate: 'design' as GateKey, state, verdict, sealed_at: sealedAt, mode: 'human' as const }] })),
  }
}

/** Every task closed with passing gates, the plan file closed, and a full check of the given verdict. */
function closedPlan(body: AidlcBody, check: Partial<AidlcBody['health']['check']>): AidlcBody {
  return {
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS }, ...check } },
  }
}

/** Tool calls of the root (steps), as the session log commits them. */
function steps(s: LoopSetup, agent: LoopAgent, count: number, from = 0): void {
  for (let i = 0; i < count; i++) {
    s.commit(agent.session, { type: 'tool/call', data: { turn: 1, step: from + i, callId: `step-${String(from + i)}`, name: 'read_file', arguments: '{}' } })
  }
}

/** A run in Intake: no requirement, no plan, no task yet. */
const intake = (body: AidlcBody): AidlcBody => ({ ...body, tasks: [], plan: null, requirements: [], approvals: [] })

// ---- L3-av1 ------------------------------------------------------------------------------------------

test('the reminder goes out once per change: a resume right after it splices no second copy; after a turn end or a compaction it goes out again (L3-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const counters = s.setup.runtime.counters
  const start = counters.reminderInjections
  assert.ok(start >= 1, 'fixture: the start reminder was injected')
  assert.equal(s.loop.inject(agent, 'resume'), false, 'the same text is still ahead of the model')
  assert.equal(s.loop.inject(agent, 'start'), false)
  assert.equal(counters.reminderInjections, start)
  assert.equal(counters.extra.reminderDeduped, 2)
  // The model has read it once a turn ended: a resume says it again.
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(s.loop.inject(agent, 'resume'), true)
  assert.equal(counters.reminderInjections, start + 1)
  // After a compaction: always (the earlier copy may be gone).
  s.commit(agent.session, { type: 'compaction/end', data: {} })
  await s.settle()
  assert.equal(counters.reminderInjections, start + 2)
  assert.equal(counters.reminderInjections, (counters.extra.stateChanges ?? 0) + (counters.extra.reminderCompactions ?? 0) + (counters.extra.reminderForced ?? 0), 'injections = changes + compactions + forced')
})

test('a restart with autoResume on injects the reminder once, not once for the restart path and once for the resume (L3-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  // A new process: the loop remembers nothing, the goal comes back active and disarmed.
  forget(s, 's1')
  s.goals.put(agent, { activation: 'disarmed' })
  const again = await reopen(s, agent)
  assert.equal(s.goals.get(again)?.activation, 'armed')
  assert.equal(s.setup.runtime.counters.extra.restartResumed, 1)
  assert.equal(injected(again, 'reminder').length, 1)
})

test('a turn recorded interrupted with the run goal active and disarmed is healed like any other stop: the run never stays running with nothing driving it (L3-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.goals.disarm(agent)
  s.commit(agent.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'interrupted' } } })
  await s.settle()
  assert.equal(s.setup.runtime.counters.extra.selfHealScheduled, 1)
  assert.equal(s.goals.get(agent)?.activation, 'disarmed', 'nothing before the backoff')
  s.setup.clock.advance(HEAL_BACKOFF_MS[0])
  await s.settle()
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(lastRun(s)?.state, 'running')
  // An armed goal needs nothing: the round driver queues the next round itself.
  s.commit(agent.session, { type: 'turn/end', data: { turn: 4, reason: { kind: 'interrupted' } } })
  await s.settle()
  assert.equal(s.setup.runtime.counters.extra.selfHealScheduled, 1)
})

// ---- P3R2-2: no progress before a plan exists ----------------------------------------------------------

test('no plan after many steps: one notice to the orchestrator, then the run pauses with a card, a transcript line and a run record; Resume starts the window again (P3R2-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, intake)
  assert.equal(lastRun(s)?.state, 'running')
  steps(s, agent, STALL_NOTICE_STEPS - 1)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0)
  steps(s, agent, 1, STALL_NOTICE_STEPS - 1)
  await s.settle()
  const notices = injected(agent, 'notice')
  assert.equal(notices.length, 1)
  assert.match(notices[0]!.text, /no requirements, plan or tasks yet after 40 steps\.\nStop reading\. Write the requirements and the plan now, then create its tasks with aidlc_task_write\./u)
  assert.match(notices[0]!.text, /ask the person one question with ask_user_question/u)
  assert.equal(s.setup.runtime.counters.extra.stallNotices, 1)
  assert.equal(lastRun(s)?.state, 'running', 'the notice does not pause')
  // Counted from the notice: the same number of steps again, and still nothing.
  steps(s, agent, STALL_GRACE_STEPS - 1, 100)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(injected(agent, 'notice').length, 1, 'one notice per window')
  steps(s, agent, 1, 200)
  await s.settle()
  const total = STALL_NOTICE_STEPS + STALL_GRACE_STEPS
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, `No requirements, plan or tasks after ${String(total)} steps`)
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'paused')
  assert.equal(card?.title, 'Paused: no plan yet')
  assert.equal(card?.actions[0]?.id, 'resume')
  assert.ok(cards(agent).some(text => text.startsWith(`The AIDLC run paused after ${String(total)} steps with no requirements, plan or tasks`)), cards(agent).join(' | '))
  // The pause stops the turn (the goal went from active to paused), so no "paused" notice is left pending (P3R3-1).
  assert.equal(injected(agent, 'notice').length, 1)
  assert.equal(s.setup.runtime.counters.extra.stallPauses, 1)
  // More steps of the same turn change nothing while paused.
  steps(s, agent, STALL_NOTICE_STEPS, 300)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1)
  // The pause card comes back from the run record after a restart.
  const back = pausedFromRecord(String(lastRun(s)?.note), undefined, null, AT, 512)
  assert.equal(back.reason, 'stalled')
  assert.equal(back.card?.title, 'Paused: no plan yet')
  // Resume: running again, and the window starts from here.
  const resumed = await post(s, RESUME, { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(lastRun(s)?.state, 'running')
  steps(s, agent, STALL_NOTICE_STEPS - 1, 400)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1)
  restoreBody(s)
})

test('the no-progress window starts again with every sign of progress and with the person, has a time bound that needs some steps, and gives way to the wider window once tasks exist (P3R2-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const real = structuredClone(s.setup.runtime.body(agent.session)!)
  await show(s, agent, intake(structuredClone(real)))
  steps(s, agent, STALL_NOTICE_STEPS - 1)
  await s.settle()
  // A requirement appears: progress.
  await withBody(s, agent, body => ({ ...body, requirements: [{ id: 'REQ-001', title: 'Export', file: 'docs/requirements/export.md', tasks: [], covered: 'unknown' as const }] }))
  steps(s, agent, STALL_NOTICE_STEPS - 1, 100)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0)
  // The person speaks: the window starts again.
  say(s, agent, 'Start with the export.')
  await s.settle()
  steps(s, agent, STALL_NOTICE_STEPS - 1, 200)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0)
  // The clock alone never trips it; with a few steps taken it does.
  say(s, agent, 'Go on.')
  await s.settle()
  s.setup.clock.advance(STALL_NOTICE_MS + 1)
  steps(s, agent, STALL_MIN_STEPS - 1, 300)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0, 'too few steps for the time bound')
  steps(s, agent, 1, 400)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1)
  // With tasks in the plan this window does not apply; the wider one of adversarial round 3 does (adv3.test.ts).
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  assert.ok(STALL_NOTICE_STEPS < TASK_STALL_NOTICE_STEPS)
  steps(t, other, TASK_STALL_NOTICE_STEPS - 1)
  await t.settle()
  assert.equal(injected(other, 'notice').length, 0)
  assert.equal(lastRun(t)?.state, 'running')
  restoreBody(s)
})

test('progressKeyOf: a requirement, a plan file, a task, a ticked subtask, an approval and an agent are progress; the check and the time are not', () => {
  const base = { tasks: [], plan: null, requirements: [], approvals: [], at: AT, health: { check: { result: 'never' } } } as unknown as AidlcBody
  const key = progressKeyOf(base, 0)
  assert.equal(progressKeyOf({ ...base, at: later(5), health: { check: { result: 'passed' } } } as unknown as AidlcBody, 0), key)
  assert.notEqual(progressKeyOf({ ...base, requirements: [{ id: 'REQ-001' }] } as unknown as AidlcBody, 0), key)
  assert.notEqual(progressKeyOf({ ...base, plan: { file: 'aidlc/plans/p.md', status: 'draft' } } as unknown as AidlcBody, 0), key)
  assert.notEqual(progressKeyOf({ ...base, approvals: [{ id: 'design:1' }] } as unknown as AidlcBody, 0), key)
  assert.notEqual(progressKeyOf(base, 1), key)
  const task = { id: 1, status: 'pending', subtasks: [{ done: 0 }], acceptance: { done: 0 } }
  const withTask = progressKeyOf({ ...base, tasks: [task] } as unknown as AidlcBody, 0)
  assert.notEqual(withTask, key)
  assert.notEqual(progressKeyOf({ ...base, tasks: [{ ...task, subtasks: [{ done: 1 }] }] } as unknown as AidlcBody, 0), withTask)
})

// ---- P3R2-4: a person's stop during the heal backoff ---------------------------------------------------

test('a heal scheduled before a person stopped a turn does not arm the goal again: the run pauses with Resume (P3R2-4)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.goals.disarm(agent)
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'The provider answered 503.' } } } })
  s.loop.onActivation('s1', 'disarmed')
  await s.settle()
  assert.equal(s.setup.runtime.counters.extra.selfHealScheduled, 1)
  // During the backoff the person sends a message and stops its turn with Escape. The goal is
  // already disarmed, so no activation change tells the loop.
  s.setup.clock.advance(1000)
  s.commit(agent.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await s.settle()
  s.setup.clock.advance(HEAL_BACKOFF_MS[0])
  await s.settle()
  assert.equal(s.goals.get(agent)?.activation, 'disarmed', 'never re-armed over a person stop')
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, PERSON_NOTE)
  assert.equal(nowCard(s, agent)?.actions[0]?.id, 'resume')
  assert.equal(s.setup.runtime.counters.extra.selfHeals ?? 0, 0)
})

// ---- adv 2 r2: new runs, forks, workspaces ---------------------------------------------------------------

test('after a campaign was stopped, a message that asks for no general work starts no general run on its open tasks (R2-1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await legacyOn(s, 's9', [{ type: 'plugin:aidlc/run', data: { id: 'camp-1', kind: 'translation', state: 'cancelled', phase: null, goal: null, note: 'Campaign stopped' } }])
  assert.ok((s.setup.runtime.body(agent.session)?.tasks ?? []).some(task => task.status !== 'complete' && task.status !== 'abandoned'), 'fixture: the plan has open tasks')
  for (const text of ['start campaign', 'thanks', 'ok']) {
    say(s, agent, text)
    await s.settle()
  }
  assert.equal(runRecords(s, 's9').length, 0, 'no general run raced the campaign')
  assert.equal(s.goals.calls.filter(call => call.session === 's9').length, 0, 'no orphan goal')
  // A request that needs a plan still starts a general run.
  say(s, agent, FEATURE)
  await s.settle()
  assert.equal(lastRun(s, 's9')?.state, 'running')
  assert.notEqual(lastRun(s, 's9')?.id, 'camp-1')
})

test('a session switched on by an older build with no run and no open work starts nothing on thanks, and a run on a request (R2-10)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await legacyOn(s, 's8')
  await withBody(s, agent, body => closedPlan(body, {}))
  say(s, agent, 'thanks')
  await s.settle()
  assert.equal(runRecords(s, 's8').length, 0)
  assert.equal(s.goals.calls.filter(call => call.session === 's8').length, 0)
  say(s, agent, FEATURE)
  await s.settle()
  assert.equal(lastRun(s, 's8')?.state, 'running')
  restoreBody(s)
})

test('a second session on a run another session drives pauses with its own words; only a fork is called a fork (R2-6)', async () => {
  const s = await setupLoop({ answer: quiet })
  const original = await s.root('s1')
  assert.equal(lastRun(s)?.state, 'running')
  const second = asLoopAgent(s.setup.fake.makeAgent('s2'))
  for (const event of original.session.events) second.session.events.push({ ...event })
  second.session.seq = original.session.seq
  s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
  await s.setup.runtime.agentCreated(second, 'resume')
  await s.settle()
  assert.equal(lastRun(s, 's2')?.state, 'paused')
  assert.equal(lastRun(s, 's2')?.note, OTHER_DRIVER_NOTE)
  const card = nowCard(s, second)
  assert.equal(card?.title, 'Paused in this session')
  assert.doesNotMatch(`${card?.title ?? ''} ${card?.detail ?? ''}`, /fork/iu)
  assert.equal(s.goals.calls.filter(call => call.session === 's2').length, 0, 'no goal call in the second session')
  assert.equal(lastRun(s, 's1')?.state, 'running', 'the first one keeps its driver')
  // The card comes back from the run record after a restart.
  assert.equal(pausedFromRecord(OTHER_DRIVER_NOTE, undefined, null, AT, 512).card?.title, 'Paused in this session')
})

test('the loop keeps one memory per workspace, whatever the spelling of its root (R2-7)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const root = s.setup.runtime.rootOf(agent.session)
  const shared = s.loop.rootMemory(root)
  assert.equal(s.loop.rootMemory(`${root}/`), shared)
  assert.equal(s.loop.rootMemory(root.replace(/\\/gu, '/')), shared)
  if (process.platform === 'win32') assert.equal(s.loop.rootMemory(root.toUpperCase()), shared)
  // A pane approval recorded under another spelling still covers the record it wrote.
  s.loop.recordByPane(`${root}/`, ['design:44'])
  await withBody(s, agent, body => withDesign(body, 44, 'approve', 'APPROVE', later(5)))
  assert.deepEqual(outsideCards(agent), [])
  restoreBody(s)
})

// ---- adv 1 r2: approval traces -------------------------------------------------------------------------

test('a pane trace is bound to the record it wrote: it covers that seal only, for an hour until bound, and a request for changes is no approval (R2-2)', () => {
  const memory = new RootMemory()
  memory.record('design:42', 1000)
  assert.equal(memory.claim('design:42', 'seal-a', 2000), true)
  assert.equal(memory.claim('design:42', 'seal-a', 1000 + 10 * TRACE_TTL_MS), true, 'every session sees the same record')
  assert.equal(memory.claim('design:42', 'seal-b', 2000), false, 'never another record')
  memory.record('design:43', 1000)
  assert.equal(memory.claim('design:43', 'seal-c', 1000 + TRACE_TTL_MS), false, 'an unbound trace expires')
  assert.equal(memory.claim('design:44', 'seal-d', 2000), false)
  // A new click on the same approval (a revised design) starts a new trace.
  memory.record('design:42', 5000)
  assert.equal(memory.claim('design:42', 'seal-b', 6000), true)
  assert.notEqual(changesKey('design:42'), 'design:42')
  // A kit run checkpoint or question has no seal: its trace covers the run:node id for the hour of
  // the click only, so a later closure of the same id is not taken for the host's own.
  memory.record('run-7:review', 1000)
  assert.equal(memory.claim('run-7:review', '', 2000), true)
  assert.equal(memory.claim('run-7:review', '', 1000 + TRACE_TTL_MS - 1), true, 'every session within the hour')
  assert.equal(memory.claim('run-7:review', '', 1000 + TRACE_TTL_MS), false, 'a binding with no seal ends after the hour')
  assert.equal(memory.claim('design:42', 'seal-b', 6000 + 10 * TRACE_TTL_MS), true, 'a sealed binding stays')
})

test('outsideDesigns: changes rewritten to approve under the old seal and a task first seen with its approval are new; stale and back, or a seen seal, are not (R2-3, R2-4)', () => {
  const sealed = '2026-11-13T15:00:00.000Z'
  const base = (record: { state: string; verdict: string } | null): AidlcBody => ({
    at: AT, tasks: [{ id: 44, status: 'in_progress', reviews: record === null ? [] : [{ gate: 'design', ...record, sealed_at: sealed, mode: 'human' }] }], approvals: [], kit: { ok: false },
  }) as unknown as AidlcBody
  const approved = base({ state: 'approve', verdict: 'APPROVE' })
  // Sent back with changes, then the same record says APPROVE with the same seal.
  assert.deepEqual(outsideDesigns(base({ state: 'blocked', verdict: 'REQUEST_CHANGES' }), approved).map(found => [found.what, found.seal]), [['Design for Task 44', sealed]])
  // A task written together with its approval.
  assert.deepEqual(outsideDesigns({ ...approved, tasks: [] } as unknown as AidlcBody, approved).map(found => found.what), ['Design for Task 44'])
  // Stale (the design doc was edited) and back to approve with the same seal: nobody sealed anything,
  // when this session saw that seal on a valid approval. The verdict text alone proves nothing: a
  // record first seen stale, or an APPROVE whose seal was incomplete, that turns approve is new.
  assert.deepEqual(outsideDesigns(base({ state: 'stale', verdict: 'APPROVE' }), approved, new Set([sealKey(44, sealed)])), [])
  assert.deepEqual(outsideDesigns(base({ state: 'stale', verdict: 'APPROVE' }), approved).map(found => found.what), ['Design for Task 44'])
  assert.deepEqual(outsideDesigns(base({ state: 'unsealed', verdict: 'APPROVE' }), approved).map(found => [found.what, found.seal]), [['Design for Task 44', sealed]])
  // The same approval in both bodies, and a seal this session saw on an approval.
  assert.deepEqual(outsideDesigns(approved, approved), [])
  assert.deepEqual(outsideDesigns({ ...approved, tasks: [] } as unknown as AidlcBody, approved, new Set([sealKey(44, sealed)])), [])
  // An earlier body whose task list was not known judges nothing (the loop keeps the last known one).
  assert.deepEqual(outsideDesigns({ ...approved, tasks: null } as unknown as AidlcBody, approved), [])
})

test('an approval that appears after the person requested changes, or with another seal after a real approval, is flagged (R2-2)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'design:42')!
  const sent = await post(s, '/api/aidlc/request-changes', { session: 's1', approval: design.id, nonce: design.nonce, note: 'Use a cursor, not offsets.' })
  assert.equal(sent.status, 200, JSON.stringify(sent.json))
  await s.settle()
  await withBody(s, agent, body => withDesign(body, 42, 'approve', 'APPROVE', later(5)))
  assert.equal(outsideCards(agent).filter(text => text.startsWith('Design for Task 42 was approved outside the pane')).length, 1, cards(agent).join(' | '))
  restoreBody(s)
  // A real approval covers its own record, and no other one later.
  const t = await setupLoop()
  const other = await t.root()
  const open = t.setup.runtime.body(other.session)!.approvals.find(entry => entry.id === 'design:42')!
  const approved = await post(t, APPROVE, { session: 's1', approval: open.id, nonce: open.nonce })
  assert.equal(approved.status, 200, JSON.stringify(approved.json))
  await t.settle()
  await withBody(t, other, body => withDesign(body, 42, 'approve', 'APPROVE', later(5)))
  assert.deepEqual(outsideCards(other), [])
  // The design is edited and a script approves it again within the hour.
  await withBody(t, other, body => withDesign(body, 42, 'approve', 'APPROVE', later(20)))
  assert.equal(outsideCards(other).length, 1, cards(other).join(' | '))
  restoreBody(t)
})

test('a record sent back with changes and rewritten to approve under its seal, an approval forged while the task list was unreadable, and a new task with its approval are all flagged (R2-3, R2-4)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const real = structuredClone(s.setup.runtime.body(agent.session)!)
  const sealed = later(5)
  // R2-3: the session sees the request for changes, then the same seal approving.
  await show(s, agent, withDesign(structuredClone(real), 44, 'blocked', 'REQUEST_CHANGES', sealed))
  assert.deepEqual(outsideCards(agent), [])
  await show(s, agent, withDesign(structuredClone(real), 44, 'approve', 'APPROVE', sealed))
  assert.equal(outsideCards(agent).filter(text => text.startsWith('Design for Task 44 ')).length, 1, cards(agent).join(' | '))
  // R2-4: the task list is unreadable for a moment (the settings file made unparsable), an approval
  // is written meanwhile, then the list is back.
  const before = outsideCards(agent).length
  await show(s, agent, { ...structuredClone(real), tasks: null })
  await show(s, agent, withDesign(withDesign(structuredClone(real), 44, 'approve', 'APPROVE', sealed), 45, 'approve', 'APPROVE', later(9)))
  assert.equal(outsideCards(agent).length, before + 1)
  assert.ok(outsideCards(agent).at(-1)!.startsWith('Design for Task 45 '))
  // R2-4: a task file written together with a human approval.
  const model = real.tasks![0]!
  const born: AidlcBody = withDesign({ ...structuredClone(s.setup.runtime.body(agent.session)!), tasks: [...structuredClone(s.setup.runtime.body(agent.session)!.tasks!), { ...structuredClone(model), id: 99, file: 'aidlc/tasks/task-99-new.md', title: 'New task', reviews: [] }] }, 99, 'approve', 'APPROVE', later(12))
  await show(s, agent, born)
  assert.ok(outsideCards(agent).at(-1)!.startsWith('Design for Task 99 '), cards(agent).join(' | '))
  restoreBody(s)
})

test('a seal is seen only on a valid approval: an unsealed APPROVE completed under its time, and a record first seen stale that turns approve, are flagged; stale and back for a seal seen approving is quiet (R2-3)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const real = structuredClone(s.setup.runtime.body(agent.session)!)
  const sealed = later(5)
  const flagged = (task: number): number => outsideCards(agent).filter(text => text.startsWith(`Design for Task ${String(task)} was approved outside the pane`)).length
  // Step 1 of the forge: verdict APPROVE, mode human, a seal comment with the time and no body hash.
  await show(s, agent, withDesign(structuredClone(real), 44, 'unsealed', 'APPROVE', sealed))
  assert.deepEqual(outsideCards(agent), [])
  // Step 2: the seal is completed under the same time.
  await show(s, agent, withDesign(structuredClone(real), 44, 'approve', 'APPROVE', sealed))
  assert.equal(flagged(44), 1, cards(agent).join(' | '))
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Design for Task 44 approved outside the pane'))
  assert.equal(nowCard(s, agent)?.title, 'Design for Task 44 was approved outside the pane')
  // A record first seen stale after the baseline, then approving under the same seal.
  const other = later(9)
  const with44 = (): AidlcBody => withDesign(structuredClone(real), 44, 'approve', 'APPROVE', sealed)
  await show(s, agent, withDesign(with44(), 45, 'stale', 'APPROVE', other))
  assert.equal(flagged(45), 0)
  await show(s, agent, withDesign(with44(), 45, 'approve', 'APPROVE', other))
  assert.equal(flagged(45), 1, cards(agent).join(' | '))
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Design for Task 45 approved outside the pane'))
  assert.equal(nowCard(s, agent)?.title, 'Design for Task 45 was approved outside the pane')
  // Both seals were now seen approving: stale (the design doc edited) and back is sealed by nobody.
  const count = outsideCards(agent).length
  await show(s, agent, withDesign(withDesign(structuredClone(real), 44, 'stale', 'APPROVE', sealed), 45, 'approve', 'APPROVE', other))
  await show(s, agent, withDesign(with44(), 45, 'approve', 'APPROVE', other))
  assert.equal(outsideCards(agent).length, count)
  restoreBody(s)
})

test('the setup roster note follows the kit rule: a bare list, a role that names a lead in any case, an email, github login or name (L6-av1)', () => {
  assert.equal(rosterHasLead([{ name: 'Rig Tester', role: 'Tech Lead' }]), true, 'a bare list and a role "Tech Lead"')
  assert.equal(rosterHasLead({ members: [{ email: 'dev@example.invalid', role: 'developer' }, { github: 'rig-tester', role: 'tech-lead' }] }), true)
  assert.equal(rosterHasLead({ members: [{ email: 'lead@example.invalid', role: 'Team LEAD' }] }), true)
  assert.equal(rosterHasLead({ members: [{ email: 'dev@example.invalid', role: 'developer' }] }), false)
  assert.equal(rosterHasLead({ members: [{ role: 'tech-lead' }, 'tech-lead', null] }), false, 'a lead nobody can be matched to')
  assert.equal(rosterHasLead([]), false)
  assert.equal(rosterHasLead({ members: 'nobody' }), false)
  assert.equal(rosterHasLead(null), false)
  // The sentence says what to do and states no cause it cannot know.
  assert.match(noLeadNote(), /add your git email .* with the role tech-lead\.$/u)
  assert.doesNotMatch(noLeadNote(), /git has no email/iu)
  // R3-19: the roster is named where it is read, under the lifecycle folder of the workspace.
  assert.match(noLeadNote(), / listed in aidlc\/team\.json yet/u)
  assert.match(noLeadNote('docs\\lifecycle\\'), / listed in docs\/lifecycle\/team\.json yet/u)
  assert.match(approvalProblem('x@example.invalid is not a tech-lead in the team roster', false, 'docs/lifecycle'), /as a tech-lead in docs\/lifecycle\/team\.json,/u)
})

test('a refused request for changes is worded as one on the card, never as an approval (L6-av1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'design:42')!
  s.setup.runner.answer = (workspace, call, signal) =>
    call.kind === 'review-approve' ? failed(call.kind, 'kit-exit', 'no git identity: set one with git config user.email') : generalAnswer(workspace, call, signal)
  const refused = await post(s, '/api/aidlc/request-changes', { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Use a cursor, not offsets.' })
  assert.equal(refused.status, 502)
  await s.settle()
  const detail = nowCard(s, agent)?.detail ?? ''
  assert.match(detail, /^Your request for changes was not recorded\. Git has no name and email for this workspace, so the request cannot be signed\./u)
  assert.match(detail, /then send your note again\.$/u)
  assert.doesNotMatch(detail, /approve again|Your approval/u)
  assert.doesNotMatch(approvalProblem('x@example.invalid is not a tech-lead in the team roster', true), /approve again/u)
})

// ---- adv 4 r2: the finish and the done card ----------------------------------------------------------------

test('a finish check that reads stale (files changed while it ran) is run once more; still stale, a completion by the model pauses in its own words (N6)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  await withBody(s, agent, body => closedPlan(body, { result: 'stale' }))
  assert.equal(checks, 2, 'checked once more')
  assert.notEqual(lastRun(s)?.state, 'finished')
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, sourcedNote('error', FINISH_STALE))
  assert.doesNotMatch(FINISH_STALE, /gave no result/u)
  restoreBody(s)
  // The second check is the one that counts: a passing result finishes the run.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  let runs = 0
  const done = closedPlan(structuredClone(t.setup.runtime.body(other.session)!), { result: 'stale' })
  t.setup.runtime.check = async () => {
    runs += 1
    if (runs === 2) t.setup.runtime.body = () => ({ ...done, health: { ...done.health, check: { ...done.health.check, result: 'passed', as_of: new Date(t.setup.clock.now()).toISOString() } } })
  }
  await show(t, other, done)
  assert.equal(runs, 2)
  assert.equal(lastRun(t)?.state, 'finished')
  restoreBody(t)
})

test('the done card with no full-check result in hand (after a restart) claims nothing and lists no gate as unchecked; the numbers of the finish stand in while they are known (N3)', () => {
  const requirement = (id: string, covered: 'passed' | 'unknown') => ({ id, title: id, file: 'docs/requirements/R.md', tasks: [], covered })
  const gates = GATE_TABLE.map(entry => ({ key: entry.key, id: entry.id, label: entry.label, state: 'hard' as const }))
  const body = (check: AidlcBody['health']['check']): AidlcBody => ({
    at: AT, tasks: [{ id: 1, status: 'complete', gates: [] }, { id: 2, status: 'complete', gates: [] }],
    requirements: [requirement('REQ-001', 'passed'), requirement('REQ-002', 'passed'), requirement('REQ-003', 'unknown')],
    config: { profile: 'standard', mode: 'assisted', design_approval: 'off', gates }, health: { check },
  }) as unknown as AidlcBody
  const cardOf = (numbers: ReturnType<typeof doneNumbers>) => doneCard({ key: 'done:r', at: AT, numbers, agents: 2, retried: 0, elapsedMs: 600_000, endedAt: Date.parse(AT), laterFailing: null })
  const finished = body({ result: 'passed', as_of: AT, head: null, failing_hard: [], gates: { ...ALL_PASS } })
  const atFinish = doneNumbers(finished)
  assert.equal(atFinish.checked, true)
  assert.equal(atFinish.reqsCovered, 2)
  // After a restart the results are gone.
  const restarted = body({ result: 'never', as_of: null, head: null, failing_hard: [], gates: {} })
  const bare = doneNumbers(restarted)
  assert.equal(bare.checked, false)
  assert.equal(bare.validation, 'unchecked')
  assert.deepEqual(bare.unchecked, [])
  assert.equal(bare.tasksClosed, 2)
  const card = cardOf(bare)
  assert.equal(card.title, 'Every hard gate passed. The plan is complete.')
  assert.equal(card.detail, NO_CHECK_DETAIL)
  assert.doesNotMatch(JSON.stringify(card), /0 of 3|Not yet checked|no passing test|no test result/u)
  assert.deepEqual(card.stats.map(stat => stat.label), ['tasks closed', 'requirements, no check since the restart', 'agents used', 'elapsed'])
  assert.equal(card.stats[1]!.value, 'not checked')
  // In the process that finished the run, the finish's own numbers stand in (a kit retry empties the results for a moment).
  const kept = doneNumbers(restarted, new Set([1, 2, 3]), atFinish)
  assert.equal(kept.checked, true)
  assert.equal(kept.reqsCovered, 2)
  assert.equal(kept.tasksClosed, 3, 'the task count stays current')
  assert.equal(cardOf(kept).stats.find(stat => stat.label === 'requirements covered')?.value, '2 of 3')
  // A body with results is always judged by them.
  assert.equal(doneNumbers(finished, new Set(), bare).checked, true)
})

// ---- L5-av1: a question shows as needing the person -------------------------------------------------------

test('an ask_user_question call shows the question card and blocks the goal from the call itself, whether or not the projection lists it; its result releases it (L5-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const args = JSON.stringify({ questions: [{ id: 'q1', question: 'Have you approved it?', options: [{ label: 'Yes' }, { label: 'Not yet' }] }] })
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-7', name: 'ask_user_question', arguments: args } })
  await s.settle()
  assert.equal(s.questions.get('s1'), undefined, 'fixture: the projection lists nothing')
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'question')
  assert.equal(card?.title, 'Have you approved it?')
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(lastRun(s)?.state, 'waiting_human')
  const approval = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'question:call-7')
  assert.deepEqual(approval?.options, ['Yes', 'Not yet'])
  // The same card for a campaign run: it wins over the campaign's working card (priority 80).
  const live = s.setup.runtime.liveOf(agent.session)
  const campaign = s.loop.contribution({ session: agent.session, live: { ...live, run: { ...live.run!, id: 'camp-1', kind: 'translation' } }, body: s.setup.runtime.body(agent.session), kitOk: true })
  assert.equal(campaign?.now?.card.kind, 'question')
  assert.equal(campaign?.now?.priority, 80)
  // The answer arrives as the call's result.
  s.commit(agent.session, { type: 'tool/result', data: { message: { toolCallId: 'call-7' } } })
  await s.settle()
  assert.notEqual(nowCard(s, agent)?.kind, 'question')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(lastRun(s)?.state, 'running')
  // A call whose turn ended with no result is over as well.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 3, step: 1, callId: 'call-8', name: 'ask_user_question', arguments: args } })
  await s.settle()
  assert.equal(nowCard(s, agent)?.kind, 'question')
  s.commit(agent.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
  await s.settle()
  assert.notEqual(nowCard(s, agent)?.kind, 'question')
})

test('questionOfCall reads the question from the call arguments (JSON text or an object) and gives null for anything else', () => {
  const args = { questions: [{ question: 'Which format?', detail: 'CSV or JSON.', options: [{ label: 'CSV' }, { label: 'JSON' }] }, { question: 'Second' }] }
  const expected = { callId: 'c1', question: 'Which format? (and 1 more)', detail: 'CSV or JSON.', options: ['CSV', 'JSON'] }
  assert.deepEqual(questionOfCall('c1', JSON.stringify(args)), expected)
  assert.deepEqual(questionOfCall('c1', args), expected)
  for (const bad of ['{}', 'not json', null, undefined, 7, { questions: [] }]) assert.equal(questionOfCall('c1', bad), null)
  assert.equal(questionOfCall(undefined, args), null)
})

// ---- L6-av1: campaign runs ---------------------------------------------------------------------------------

test('a campaign run keeps its phase when it leaves an approval: the engine stage, else the phase it had before (L6-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const run = (phase: RunInfo['phase'], kind: RunInfo['kind'] = 'translation'): RunInfo => ({ id: 'camp-1', kind, state: 'waiting_human', phase, started_at: AT, ended_at: null, retries: 0 })
  const staged = (stage: string | null): AidlcBody => ({ campaign: stage === null ? null : { stage } }) as unknown as AidlcBody
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval'), staged('running')), 'implementation')
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval'), staged('integrating')), 'integration')
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval'), staged('design')), 'design')
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval'), staged(null)), null)
  // The phase the run had before the approval, when the stage does not say.
  s.loop.memoryOf('s1').phaseBefore = 'planning'
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval'), staged(null)), 'planning')
  assert.equal(s.loop.memoryOf('s1').phaseBefore, null)
  // Not in an approval: unchanged. A general run: its reconcile writes the current phase.
  assert.equal(s.loop.phaseAfterGate(agent.session, run('implementation'), staged('running')), 'implementation')
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval', 'general'), staged(null)), null)
})

test('the design card of a campaign that is translating names its task and never says that nothing is built; the mockup copy stays for the first approval (L6-av1)', () => {
  const approval = { id: 'design:2', nonce: 'n', kind: 'design' as const, task: 2, gate: 'design' as GateKey, run: null, node: null, question: null, options: [], command: null }
  const first = designCard(AT, approval, null, false)
  assert.equal(first.title, 'The design is ready for your approval')
  assert.match(first.detail, /^Planning starts once you approve\..*nothing is built before your approval\.$/u)
  const under = designCard(AT, approval, null, false, { underWay: true })
  assert.equal(under.title, 'The design for Task 2 is ready for your approval')
  assert.match(under.detail, /^Work on Task 2 starts once you approve\./u)
  assert.doesNotMatch(under.detail, /nothing is built|Planning starts/u)
  assert.equal(under.actions[0]?.id, first.actions[0]?.id)
  assert.equal(designCard(AT, approval, null, true, { underWay: true }).title, 'The revised design for Task 2 is ready for your approval')
})

test('an approval the kit refuses says why on the card in plain words, with a nonce that works for the next click (L6-av1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'design:42')!
  s.setup.runner.answer = (workspace, call, signal) =>
    call.kind === 'review-approve' ? failed(call.kind, 'kit-exit', 'no git identity: set one with git config user.email') : generalAnswer(workspace, call, signal)
  const refused = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(refused.status, 502)
  assert.match((refused.json as { message: string }).message, /^The kit did not record it: Git has no name and email for this workspace/u)
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'approval')
  assert.match(card!.detail, /^Your approval was not recorded\. Git has no name and email for this workspace, so the approval cannot be signed\. Set them with git config user\.name and git config user\.email, then approve again\.$/u)
  assert.equal(card?.actions[0]?.id, 'approve')
  const fresh = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'design:42')!
  assert.notEqual(fresh.nonce, design.nonce, 'the card holds the new nonce')
  // The next click, with the kit able to record it.
  s.setup.runner.answer = generalAnswer
  const approved = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: fresh.nonce })
  assert.equal(approved.status, 200, JSON.stringify(approved.json))
  await s.settle()
  assert.doesNotMatch(nowCard(s, agent)?.detail ?? '', /was not recorded/u)
  // The roster refusal, and any other reason as the kit gave it.
  assert.match(approvalProblem('rig-tester@example.invalid is not a tech-lead in the team roster; a design is approved by a tech-lead (REQ-AIDLC-008)'), /^Your git email is not listed as a tech-lead in aidlc\/team\.json/u)
  assert.equal(approvalProblem('the review record is locked'), 'the review record is locked')
})

test('a run that paused for want of the setup continues when the setup succeeds; a pause by the person stays (L6-av1)', async () => {
  const waiting = async (person: boolean): Promise<{ s: LoopSetup; agent: LoopAgent }> => {
    const s = await setupLoop({ installed: false })
    s.setup.runner.answer = configKit(s, quiet)
    const agent = await s.root()
    // A campaign that started before the setup: its orchestrator blocked and the run paused.
    s.setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'paused', phase: 'intake', goal: null, note: person ? PERSON_NOTE : 'AIDLC is not initialized' })
    await s.settle()
    if (person) s.loop.memoryOf('s1').paused = pausedFromRecord(PERSON_NOTE, undefined, null, AT, 512)
    const setup = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.kind === 'setup')!
    const answer = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    await s.settle()
    return { s, agent }
  }
  const { s, agent } = await waiting(false)
  const resumed = runRecords(s, 's1').find(record => record.note === 'Resumed after the setup')
  assert.equal(resumed?.state, 'running')
  assert.equal(resumed?.id, 'camp-1')
  assert.equal(resumed?.phase, 'intake')
  assert.notEqual(lastRun(s)?.state, 'paused')
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC is set up, so the run that waited for it continues')), cards(agent).join(' | '))
  const kept = await waiting(true)
  assert.equal(lastRun(kept.s)?.state, 'paused')
  assert.ok(!runRecords(kept.s, 's1').some(record => record.note === 'Resumed after the setup'))
})

// ---- L5-aw1: the phase while a person is waited for, and one current state snapshot per round ----------------

test('the run phase is approval only while a design approval is open: a question, a checkpoint or a hold past the design keeps the phase the run has (L5-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const run = (phase: RunInfo['phase'], kind: RunInfo['kind'] = 'translation'): RunInfo => ({ id: 'camp-1', kind, state: 'running', phase, started_at: AT, ended_at: null, retries: 0 })
  const approval = (id: string, kind: 'design' | 'checkpoint', task: number | null) => ({ id, nonce: 'n', kind, task, gate: kind === 'design' ? 'design' : null, run: task === null ? 'camp-1' : null, node: null, question: null, options: [], command: null })
  const body = (stage: string | null, approvals: unknown[]): AidlcBody => ({ campaign: stage === null ? null : { stage }, approvals, tasks: [] }) as unknown as AidlcBody
  // An orchestrator question while the campaign integrates (no approval in the body): the phase stays.
  assert.equal(s.loop.gatePhase(agent.session, run('integration'), body('integrating', [])), 'integration')
  assert.equal(s.loop.gatePhase(agent.session, run('validation'), body('running', [])), 'validation')
  // A design approval of one task while the engine is past the design never moves the track back.
  assert.equal(s.loop.gatePhase(agent.session, run('implementation'), body('running', [approval('design:7', 'design', 7)])), 'implementation')
  assert.equal(s.loop.gatePhase(agent.session, run('integration'), body('integrating', [approval('design:7', 'design', 7)])), 'integration')
  // A run record that still says approval past the design is put right from the engine stage.
  assert.equal(s.loop.gatePhase(agent.session, run('approval'), body('integrating', [])), 'integration')
  assert.equal(s.loop.gatePhase(agent.session, run(null), body('running', [])), 'implementation')
  // The design approval of the campaign itself: approval, and the phase before it is kept for later.
  assert.equal(s.loop.gatePhase(agent.session, run('design'), body('design', [approval('campaign-design:camp-1', 'design', null)])), 'approval')
  assert.equal(s.loop.memoryOf('s1').phaseBefore, 'design')
  s.loop.memoryOf('s1').phaseBefore = null
  // A general run: a design approval is approval; a checkpoint keeps the phase.
  const general = (phase: RunInfo['phase']): RunInfo => ({ ...run(phase, 'general'), id: 'run-1' })
  assert.equal(s.loop.gatePhase(agent.session, general('implementation'), body(null, [approval('design:42', 'design', 42)])), 'approval')
  assert.equal(s.loop.gatePhase(agent.session, general('implementation'), body(null, [approval('run:r1:n1', 'checkpoint', null)])), 'implementation')
  assert.equal(s.loop.memoryOf('s1').phaseBefore, null, 'a general run keeps no phase for later')
  // R3-2: the run of an in-place refactor campaign has kind general and a campaign id: it is judged as a campaign run.
  assert.equal(s.loop.gatePhase(agent.session, run('implementation', 'general'), body('running', [approval('design:7', 'design', 7)])), 'implementation')
  assert.equal(s.loop.phaseAfterGate(agent.session, run('approval', 'general'), body('integrating', [])), 'integration')
})

test('a question of the orchestrator makes the run wait for the person in the phase it is in, never in approval (L5-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const args = JSON.stringify({ questions: [{ id: 'q1', question: 'How should the port go on?', options: [{ label: 'Fix and restart' }, { label: 'Stop' }] }] })
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-9', name: 'ask_user_question', arguments: args } })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.notEqual(lastRun(s)?.phase, 'approval')
  assert.ok(GATE_TABLE.some(gate => gate.key === lastRun(s)?.phase), `a lifecycle phase, got ${String(lastRun(s)?.phase)}`)
  // Reconciling again while the question stays open writes nothing more.
  const records = runRecords(s, 's1').length
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(runRecords(s, 's1').length, records)
})

test('a new state reminder takes the place of the one still queued: the loop injects no second copy and counts it (L5-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const counters = s.setup.runtime.counters
  const before = injected(agent, 'reminder').length
  const injections = counters.reminderInjections
  const taken: unknown[] = []
  s.ports.supersedeReminder = (_agent, message) => { taken.push(message); return true }
  assert.equal(s.loop.inject(agent, 'compaction'), true)
  assert.equal(taken.length, 1)
  assert.equal((taken[0] as { kind?: string }).kind, 'reminder')
  assert.equal(injected(agent, 'reminder').length, before, 'nothing was added to the queue')
  assert.equal(counters.reminderInjections, injections + 1)
  assert.equal(counters.extra.reminderSuperseded, 1)
  // None queued (the port says so): injected as before.
  s.ports.supersedeReminder = () => false
  assert.equal(s.loop.inject(agent, 'compaction'), true)
  assert.equal(injected(agent, 'reminder').length, before + 1)
  assert.equal(counters.extra.reminderSuperseded, 1)
})

test('supersedeQueuedReminder replaces the last queued state snapshot in place, removes older ones and touches nothing else (L5-aw1)', () => {
  type Queued = { id: string; source: unknown }
  const snapshot = (id: string): Queued => ({ id, source: { kind: 'aidlc', form: 'snapshot', sections: [{ name: 'aidlc:resume', text: id }] } })
  const person: Queued = { id: 'u1', source: { kind: 'user' } }
  const notice: Queued = { id: 'n1', source: { kind: 'aidlc', form: 'notice', summary: 'x' } }
  const other: Queued = { id: 'o1', source: { kind: 'aidlc', form: 'snapshot', sections: [{ name: 'aidlc:guide', text: 'g' }] } }
  const queue: Queued[] = [snapshot('a'), person, snapshot('b'), notice, other, snapshot('c')]
  const inbox = {
    get nextStep() { return queue },
    remove(id: unknown) { const at = queue.findIndex(entry => entry.id === id); if (at < 0) return false; queue.splice(at, 1); return true },
    replace(id: unknown, message: unknown) { const at = queue.findIndex(entry => entry.id === id); if (at < 0) return false; queue.splice(at, 1, message as Queued); return true },
  }
  assert.equal(supersedeQueuedReminder({ inbox } as never, snapshot('d')), true)
  assert.deepEqual(queue.map(entry => entry.id), ['u1', 'n1', 'o1', 'd'])
  // Nothing of the loop queued: false, the queue as it was (the caller injects).
  queue.splice(0, queue.length, person, notice, other)
  assert.equal(supersedeQueuedReminder({ inbox } as never, snapshot('e')), false)
  assert.deepEqual(queue.map(entry => entry.id), ['u1', 'n1', 'o1'])
  // An agent with no inbox, or one that cannot replace: false.
  assert.equal(supersedeQueuedReminder({} as never, snapshot('f')), false)
  assert.equal(supersedeQueuedReminder({ inbox: { nextStep: [snapshot('a')] } } as never, snapshot('g')), false)
})

// ---- L1-aw1: a tool permission request shows as needing the person; the phase holds still ----------------

/** The body with every task past planning: intake, design and planning passed (or `planning` as given), the rest not started. */
function pastPlanning(body: AidlcBody, planning: 'pass' | 'warn' | 'running' = 'pass'): AidlcBody {
  const early: readonly GateKey[] = ['intake', 'design', 'planning']
  return {
    ...body, approvals: [],
    tasks: (body.tasks ?? []).map(task => ({
      ...task, blocking: null,
      gates: task.gates.map(gate => ({ ...gate, top: null, findingCount: 0, status: gate.key === 'planning' ? planning : early.includes(gate.key) ? 'pass' as const : 'pending' as const })),
    })),
  }
}
const permissionIds = (s: LoopSetup, agent: LoopAgent): string[] =>
  (s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.approvals ?? []).map(approval => approval.id).filter(id => id.startsWith('question:permission:'))
const askPermission = (s: LoopSetup, session: LoopAgent['session'], id: string, tool: string, callId: string, command: string, reason?: string) => {
  s.commit(session, { type: 'tool/call', data: { turn: 2, step: 1, callId, name: tool, arguments: JSON.stringify({ command }) } })
  s.commit(session, { type: 'approval/asked', data: { id, toolName: tool, callId, ...reason === undefined ? {} : { reason } } })
}

test('a re-check of a passed planning gate during implementation appends no run record and no reminder (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.phase, 'implementation')
  const records = runRecords(s, 's1').length
  const reminders = s.setup.runtime.counters.reminderInjections
  // A host check is in flight: the planning gate reads running, then passes again, three times over.
  for (let round = 0; round < 3; round++) {
    await withBody(s, agent, body => pastPlanning(body, 'running'))
    assert.equal(runRecords(s, 's1').length, records, 'no run record while the gate is checked again')
    await withBody(s, agent, body => pastPlanning(body, round === 1 ? 'warn' : 'pass'))
    assert.equal(runRecords(s, 's1').length, records, 'no run record when the check agrees')
  }
  assert.equal(lastRun(s)?.phase, 'implementation')
  assert.equal(s.setup.runtime.counters.reminderInjections, reminders, 'the model gets no new state reminder for a check in flight')
  // The same after a restart of the loop memory: the run record's phase is the floor.
  forget(s, 's1')
  await withBody(s, agent, body => pastPlanning(body, 'running'))
  assert.equal(lastRun(s)?.phase, 'implementation')
  restoreBody(s)
})

test('a question during implementation leaves the run phase implementation (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  assert.equal(lastRun(s)?.phase, 'implementation')
  const args = JSON.stringify({ questions: [{ id: 'q1', question: 'Git writes are blocked. Continue without commits?', options: [{ label: 'Continue without commits' }, { label: 'Stop' }] }] })
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-q', name: 'ask_user_question', arguments: args } })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(lastRun(s)?.phase, 'implementation')
  assert.equal(nowCard(s, agent)?.kind, 'question')
  // Answered: working again, still implementation.
  s.commit(agent.session, { type: 'tool/result', data: { message: { toolCallId: 'call-q' } } })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.phase, 'implementation')
  restoreBody(s)
})

test('an open tool permission request of the root is a Needs you card and waiting_human, and its decision ends both (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  const records = runRecords(s, 's1').length
  const blocks = s.goals.calls.filter(call => call.op === 'block').length
  askPermission(s, agent.session, 'ap-1', 'pwsh', 'call-1', './repair-acl.ps1 -Fix\nWrite-Host done', 'escalate sandbox to danger-full-access')
  await s.settle()
  // Not shown at once: a request answered by policy never reaches the pane.
  assert.deepEqual(permissionIds(s, agent), [])
  assert.equal(runRecords(s, 's1').length, records)
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'question')
  assert.equal(card?.title, 'The orchestrator asks to run pwsh: ./repair-acl.ps1 -Fix')
  assert.equal(card?.ask, PERMISSION_NEEDS)
  assert.match(card?.detail ?? '', /^Reason given: escalate sandbox to danger-full-access\. The run waits until you allow or reject it in the chat\.$/u)
  assert.deepEqual(card?.actions.map(action => [action.id, action.label, action.primary]), [['answer', 'Answer in chat', true]])
  assert.deepEqual(permissionIds(s, agent), ['question:permission:s1:ap-1'])
  assert.equal(card?.actions[0]?.approval, 'question:permission:s1:ap-1')
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(lastRun(s)?.phase, 'implementation', 'a permission request never moves the phase to approval')
  // Reconciling again while it stays open writes nothing more, and the card keeps its time.
  const waiting = runRecords(s, 's1').length
  s.setup.clock.advance(60_000)
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(runRecords(s, 's1').length, waiting)
  assert.equal(nowCard(s, agent)?.at, card?.at)
  // No goal call was made for it: the turn itself is held by the request.
  assert.equal(s.goals.calls.filter(call => call.op === 'block').length, blocks)
  // Decided (here: rejected): the card goes and the run works again.
  s.commit(agent.session, { type: 'approval/decided', data: { id: 'ap-1', outcome: 'rejected' } })
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), [])
  assert.notEqual(nowCard(s, agent)?.kind, 'question')
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.phase, 'implementation')
  restoreBody(s)
})

test('a permission request decided at once shows nothing and writes no run record (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  const records = runRecords(s, 's1').length
  askPermission(s, agent.session, 'ap-2', 'bash', 'call-2', 'npm test')
  s.commit(agent.session, { type: 'approval/decided', data: { id: 'ap-2', outcome: 'allowed-once' } })
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS * 2)
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), [])
  assert.equal(runRecords(s, 's1').length, records)
  // A request left open when the turn of the root ends is over too.
  askPermission(s, agent.session, 'ap-3', 'bash', 'call-3', 'npm run build')
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), ['question:permission:s1:ap-3'])
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), [])
  restoreBody(s)
})

test('a permission request of a child of the run shows on the root, naming the agent (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  const child = s.setup.fake.makeAgent('c1', { parentSession: 's1', origin: 'subagent' })
  const state = lastRun(s)?.state
  askPermission(s, child.session, 'ap-9', 'bash', 'call-9', 'git commit -m "feat: export"')
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'question')
  assert.equal(card?.title, 'An agent asks to run bash: git commit -m "feat: export"')
  assert.match(card?.detail ?? '', /^That agent waits until you allow or reject it in the chat\./u)
  assert.deepEqual(permissionIds(s, agent), ['question:permission:c1:ap-9'])
  // The child is not a tagged agent of the team here, so the root itself is not held: the run state stays.
  assert.equal(lastRun(s)?.state, state)
  // A session outside any AIDLC run is not folded.
  const stranger = s.setup.fake.makeAgent('x1')
  askPermission(s, stranger.session, 'ap-x', 'bash', 'call-x', 'ls')
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), ['question:permission:c1:ap-9'])
  // The decision arrives on the child's session.
  s.commit(child.session, { type: 'approval/decided', data: { id: 'ap-9', outcome: 'allowed-once' } })
  await s.settle()
  assert.deepEqual(permissionIds(s, agent), [])
  assert.notEqual(nowCard(s, agent)?.kind, 'question')
  restoreBody(s)
})

test('a restart with a permission request open: the request is gone with the process, so no card and no wait is left (L1-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => pastPlanning(body))
  askPermission(s, agent.session, 'ap-5', 'pwsh', 'call-5', './repair-acl.ps1')
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'waiting_human')
  // A new process: the memory is gone, the log still ends with the waiting record and the open ask.
  forget(s, 's1')
  const again = await reopen(s, agent)
  s.loop.reconcileNow(again.session)
  await s.settle()
  assert.deepEqual(permissionIds(s, again), [])
  assert.notEqual(nowCard(s, again)?.key, 'question:question:permission:s1:ap-5')
  assert.notEqual(lastRun(s)?.state, 'waiting_human', 'nothing waits for a request that no longer exists')
  // The old request's timer and a late decision change nothing.
  s.setup.clock.advance(PERMISSION_SHOW_MS * 2)
  s.commit(again.session, { type: 'approval/decided', data: { id: 'ap-5', outcome: 'unavailable' } })
  await s.settle()
  assert.deepEqual(permissionIds(s, again), [])
  restoreBody(s)
})

// ---- hand-off H2-15: a finish the loop started whose full check stays stale ------------------------------------

test('a finish the loop started whose full check reads stale is tried again after each round; the third in a row pauses the run in its own words (H2-15)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  await withBody(s, agent, body => closedPlan(body, { result: 'stale' }))
  assert.equal(checks, 2, 'the first finish: checked, and once more')
  assert.equal(s.loop.memoryOf('s1').finishStale, 1)
  assert.equal(s.loop.memoryOf('s1').finishKey, null, 'the key is given back, so the finish is tried again')
  assert.equal(lastRun(s)?.state, 'running')
  // The next round ends: the finish is tried again.
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(checks, 4)
  assert.equal(lastRun(s)?.state, 'running')
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(checks, 6)
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, sourcedNote('error', FINISH_STALE))
  assert.equal(s.goals.get(agent)?.phase, 'paused', 'no round runs under the paused card')
  // No more tries while paused.
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(checks, 6)
  restoreBody(s)
  // A fresh result in between starts the count again: two stale finishes never pause.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  t.setup.runtime.check = async () => undefined
  await withBody(t, other, body => closedPlan(body, { result: 'stale' }))
  t.loop.onTurnEnd(other.session, other, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await t.settle()
  assert.equal(t.loop.memoryOf('s1').finishStale, 2)
  assert.equal(lastRun(t)?.state, 'running')
  restoreBody(t)
})
