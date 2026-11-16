// The finish after live scenario L1 v1 (build/reports/L1-av1.md, fix list lv-L1-1-r1): the run never
// finishes while the plan file is still active or while the root's turn is running tool calls; work
// this session does after the finish replaces the Done card with a working state (the same run goes
// on and finishes again); the done card is rebuilt from the current body on every snapshot, counts
// every task of the run (not only the shown list) and never claims "0 of N" requirements.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, Task } from '../../src/contract/index.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { PLAN_OPEN_NOTE, REOPEN_NOTE } from '../../src/host/loop/loop.js'
import { RUN_OBJECTIVE } from '../../src/host/loop/goal.js'
import { cards, flush, injected, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const
const DONE_FILE = 'aidlc/plans/done/plan-export-v2.md'

const RESUME = '/api/aidlc/run/resume'
const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const creates = (s: LoopSetup) => s.goals.calls.filter(call => call.op === 'create').length

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}

function restoreBody(s: LoopSetup): void {
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
}

/** Every task closed with passing gates and a passing full check; the plan file closed unless `planOpen`. */
function allClosed(body: AidlcBody, options: { planOpen?: boolean; gates?: AidlcBody['health']['check']['gates'] } = {}): AidlcBody {
  return {
    ...body,
    plan: options.planOpen === true ? body.plan : { ...body.plan!, file: DONE_FILE, status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS, ...options.gates } } },
  }
}

/** A task the orchestrator creates after the finish (L1-av1: Task 3 at 16:28:52). */
function newTask(body: AidlcBody, id: number, status: Task['status']): AidlcBody {
  const model = body.tasks![0]!
  return { ...body, tasks: [...body.tasks!, { ...structuredClone(model), id, file: `aidlc/tasks/task-${String(id)}-late.md`, title: `Late task ${String(id)}`, status }] }
}

const idle = async (s: LoopSetup, agent: LoopAgent): Promise<void> => {
  agent.status = 'idle'
  s.events.emit('agent/status', { agent, status: 'idle' })
  await s.settle()
}

test('the run does not finish while the plan file is still active; the reminder says to close it; it finishes once the plan file is closed', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => allClosed(body, { planOpen: true }))
  assert.notEqual(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.notEqual(nowCard(s, agent)?.kind, 'done')
  assert.match(injected(agent, 'reminder').at(-1)!.text, /Every task is closed\. Close the plan: move aidlc\/plans\/plan-export-v2\.md to aidlc\/plans\/done\//u)
  await withBody(s, agent, body => ({ ...body, plan: { ...body.plan!, file: DONE_FILE, status: 'complete (2026-11-14)' } }))
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.equal(nowCard(s, agent)?.kind, 'done')
  restoreBody(s)
})

test('while the root turn is running tool calls the finish waits; it runs once the root is idle (agent/status) or at the turn end', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  agent.status = 'running'
  await withBody(s, agent, body => allClosed(body))
  assert.equal(checks, 0, 'no check yet: the finish waits for the turn (and covers the close-out check)')
  assert.notEqual(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  // A body change while the turn still runs changes nothing.
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(checks, 0)
  await idle(s, agent)
  assert.equal(checks, 1, 'one full check, at the finish')
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  restoreBody(s)
  // The same through the turn end, when no status event arrives.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  t.setup.runtime.check = async () => undefined
  other.status = 'running'
  await withBody(t, other, body => allClosed(body))
  assert.notEqual(lastRun(t)?.state, 'finished')
  other.status = 'idle'
  t.commit(other.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await t.settle()
  assert.equal(lastRun(t)?.state, 'finished')
  restoreBody(t)
})

test('a model completion during a running turn waits for the turn too, then finishes', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => allClosed(body, { planOpen: true }))
  agent.status = 'running'
  await withBody(s, agent, body => ({ ...body, plan: { ...body.plan!, file: DONE_FILE, status: 'complete (2026-11-14)' } }))
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.notEqual(lastRun(s)?.state, 'finished', 'the turn that completed the goal is still running')
  await idle(s, agent)
  assert.equal(lastRun(s)?.state, 'finished')
  restoreBody(s)
})

test('work this session does after the finish replaces the Done card with a working state; the run finishes again and counts every task', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  const closed = await withBody(s, agent, body => allClosed(body))
  const tasks = closed.tasks!.length
  assert.equal(lastRun(s)?.state, 'finished')
  const run = lastRun(s)!.id
  const done = nowCard(s, agent)
  assert.equal(done?.kind, 'done')
  assert.equal(done?.stats.find(stat => stat.label === 'tasks closed')?.value, String(tasks))
  const goalsBefore = creates(s)
  // The orchestrator keeps working in the same turn and creates a task (L1-av1, 16:28:52): its own
  // task write is what makes the open work this session's (P3R3-4).
  agent.status = 'running'
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 1, callId: 'call-task-48', name: 'aidlc_task_write', arguments: '{}' } })
  await withBody(s, agent, body => newTask(body, 48, 'in_progress'))
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, REOPEN_NOTE)
  assert.equal(lastRun(s)?.id, run, 'the same run continues')
  assert.equal(creates(s), goalsBefore + 1, 'a run goal again (the old one is complete)')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.objective, RUN_OBJECTIVE)
  assert.notEqual(nowCard(s, agent)?.kind, 'done', 'the Done card is gone')
  assert.ok(cards(agent).some(text => text.startsWith('Work went on after the AIDLC run finished, so the run continues')), cards(agent).join(' | '))
  // It closes the task while the turn still runs: no finish yet.
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 48 ? { ...task, status: 'complete' as const } : task)) }))
  assert.equal(lastRun(s)?.state, 'running')
  await idle(s, agent)
  assert.equal(lastRun(s)?.state, 'finished')
  const again = nowCard(s, agent)
  assert.equal(again?.kind, 'done')
  assert.equal(again?.stats.find(stat => stat.label === 'tasks closed')?.value, String(tasks + 1), 'every task of the run, the late one included')
  restoreBody(s)
})

test('after the finish, open work this session did not do never reopens the run, and the Done card is not shown over it', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => allClosed(body))
  assert.equal(lastRun(s)?.state, 'finished')
  const goals = creates(s)
  // Another session (or a person) adds a task while this root is idle and has made no tool call.
  await withBody(s, agent, body => newTask(body, 48, 'pending'))
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(creates(s), goals)
  assert.notEqual(nowCard(s, agent)?.kind, 'done', 'no Done card while work is open')
  // An unrelated tool call of this root does not make that task its own (P3R3-4, a3-r2): the task was
  // open before the call, so the run stays finished and no goal rounds start on it.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 1, callId: 'call-48', name: 'edit', arguments: '{}' } })
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(creates(s), goals, 'no goal on work this session did not create')
  assert.notEqual(nowCard(s, agent)?.kind, 'done', 'still no Done card while work is open')
  // That task closes and this session opens it again after its own task write: its own work, the run continues.
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 48 ? { ...task, status: 'complete' as const } : task)) }))
  assert.equal(lastRun(s)?.state, 'finished')
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 2, callId: 'call-48b', name: 'aidlc_task_write', arguments: JSON.stringify({ op: 'status', id: 48, status: 'pending' }) } })
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id === 48 ? { ...task, status: 'pending' as const } : task)) }))
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, REOPEN_NOTE)
  assert.equal(creates(s), goals + 1)
  restoreBody(s)
})

test('the done card is rebuilt from the current body on every snapshot: no stale warning, the tasks of a closed plan still counted (L1-av1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  const closed = await withBody(s, agent, body => allClosed(body, { gates: { audit: 'WARN' } }))
  const tasks = closed.tasks!.length
  assert.equal(lastRun(s)?.state, 'finished')
  assert.match(nowCard(s, agent)!.detail, /Audit passed with a warning/u)
  let rebuilds = 0
  const rebuild = s.setup.runtime.rebuild.bind(s.setup.runtime)
  s.setup.runtime.rebuild = session => { rebuilds += 1; rebuild(session) }
  // The plan moved to plans/done and the body lists no task any more; a later full check passes.
  const later = new Date(Date.parse(closed.at) + 120_000).toISOString()
  await withBody(s, agent, body => ({
    ...body, plan: null, tasks: [], done_count: tasks,
    health: { ...body.health, check: { result: 'passed', as_of: later, head: null, failing_hard: [], gates: { ...ALL_PASS } } },
  }))
  assert.ok(rebuilds >= 1, 'a body that gives another done card rebuilds')
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'done')
  assert.doesNotMatch(card!.detail, /warning/u)
  assert.equal(card?.stats.find(stat => stat.label === 'tasks closed')?.value, String(tasks), 'the tasks seen closed in the run')
  restoreBody(s)
})

test('a model completion with every task closed but the plan file active gets one more round to close it, then a pause that names the file', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => allClosed(body, { planOpen: true }))
  const goals = creates(s)
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, PLAN_OPEN_NOTE)
  assert.equal(creates(s), goals + 1)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.match(injected(agent, 'reminder').at(-1)!.text, /Close the plan: move aidlc\/plans\/plan-export-v2\.md/u)
  // Completed again with the plan file still active: a person is asked.
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.match(String(lastRun(s)?.note), /^Orchestrator blocker: The orchestrator marked the goal complete, but the plan file aidlc\/plans\/plan-export-v2\.md is still active\./u)
  restoreBody(s)
})

test('when the work moves on during the finish check the run does not finish', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const held: (() => void)[] = []
  let holding = true
  s.setup.runtime.check = () => (holding ? new Promise<void>(resolve => { held.push(resolve) }) : Promise.resolve())
  const closed = allClosed(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => closed
  s.loop.reconcileNow(agent.session)
  await flush()
  assert.equal(held.length, 1, 'the finish check is in flight')
  // A task is created while the check runs.
  const moved = newTask(closed, 48, 'pending')
  s.setup.runtime.body = () => moved
  holding = false
  for (const resolve of held.splice(0)) resolve()
  await s.settle()
  assert.notEqual(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  restoreBody(s)
})

// lv-L1-1-r2: a finish that waited for the turn (or was checking) never overrides a pause made in
// the meantime; resuming finishes the run.

test('a deferred finish does not override Pause (/aidlc pause) made while it waited; resuming finishes the run', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  agent.status = 'running'
  await withBody(s, agent, body => allClosed(body))
  assert.equal(checks, 0, 'the finish waits for the turn')
  const paused = await s.actions.pause(agent)
  assert.equal(paused.kind, 'success')
  assert.equal(lastRun(s)?.state, 'paused')
  // The round driver cancels the turn: the turn ends and the root goes idle.
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await s.settle()
  s.events.emit('agent/status', { agent, status: 'idle' })
  await s.settle()
  assert.equal(checks, 0, 'no check while paused')
  assert.equal(lastRun(s)?.state, 'paused', 'the pause stands')
  assert.equal(s.goals.get(agent)?.phase, 'paused', 'the goal is not completed')
  assert.notEqual(nowCard(s, agent)?.kind, 'done')
  assert.equal(nowCard(s, agent)?.kind, 'paused')
  // Resume with the verb: the finish runs again.
  const resumed = await s.actions.resume(agent, { continue: false, raiseLimit: false, continuation: null }, 'command')
  assert.ok('ok' in resumed, JSON.stringify(resumed))
  await s.settle()
  assert.equal(checks, 1, 'one full check, at the finish')
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.equal(nowCard(s, agent)?.kind, 'done')
  restoreBody(s)
})

test('a deferred finish does not override the orchestrator blocking the goal with its own question; resuming finishes the run', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  agent.status = 'running'
  await withBody(s, agent, body => allClosed(body))
  assert.equal(checks, 0)
  // Everything is closed, then the orchestrator blocks the goal with its own reason.
  s.goals.block(agent, s.goals.get(agent)!, { code: 'needs-person', message: 'Which region should the export default to?' })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  await idle(s, agent)
  assert.equal(checks, 0, 'no check while the question waits')
  assert.equal(lastRun(s)?.state, 'paused', 'the block stands')
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'the goal is not completed')
  const card = nowCard(s, agent)
  assert.notEqual(card?.kind, 'done')
  assert.equal(card?.kind, 'paused')
  assert.equal(card?.title, 'The orchestrator stopped and needs you')
  // Resume from the pane: the finish runs again.
  const resumed = await post(s, RESUME, { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  await s.settle()
  assert.equal(checks, 1)
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.equal(nowCard(s, agent)?.kind, 'done')
  restoreBody(s)
})

test('a pause made during the finish check stands: the goal is not completed and the run is not finished', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const held: (() => void)[] = []
  let holding = true
  s.setup.runtime.check = () => (holding ? new Promise<void>(resolve => { held.push(resolve) }) : Promise.resolve())
  const closed = allClosed(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => closed
  s.loop.reconcileNow(agent.session)
  await flush()
  assert.equal(held.length, 1, 'the finish check is in flight')
  await s.actions.pause(agent)
  holding = false
  for (const resolve of held.splice(0)) resolve()
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  assert.notEqual(nowCard(s, agent)?.kind, 'done')
  const resumed = await post(s, RESUME, { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  restoreBody(s)
})

// ---- hand-off H2-16: open work that appears inside a turn of this session ------------------------------

test('open work of another session that appears between this session work call and the end of that turn is not its own; a task file this turn wrote is (H2-16)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => allClosed(body))
  assert.equal(lastRun(s)?.state, 'finished')
  const goals = creates(s)
  // This root runs a test command (a work-creating call that names no task and no plan).
  agent.status = 'running'
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 1, callId: 'call-a', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) } })
  // Before that turn ends, another session adds Task 48 to the workspace.
  await withBody(s, agent, body => newTask(body, 48, 'pending'))
  assert.equal(lastRun(s)?.state, 'finished', 'not this turn work: the run stays finished')
  assert.equal(creates(s), goals)
  // Later work of this session never makes it its own either.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 2, callId: 'call-b', name: 'edit', arguments: JSON.stringify({ file_path: 'src/export/writer.ts' }) } })
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  // The same turn writes a task file of its own: that task is this session work, and the run continues.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 3, callId: 'call-c', name: 'write', arguments: JSON.stringify({ file_path: 'C:\\work\\repo\\aidlc\\tasks\\task-49-late.md', content: '# Task 49' }) } })
  await withBody(s, agent, body => newTask(body, 49, 'pending'))
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, REOPEN_NOTE)
  assert.equal(creates(s), goals + 1)
  restoreBody(s)
})

test('a delegation or a task write of the turn makes a new task this session work; a shell command that names no task does not (H2-16)', async () => {
  for (const [name, args, own] of [
    ['subagent', { agent: 'planner', prompt: 'Plan the follow-up' }, true],
    ['aidlc_task_write', { op: 'create', title: 'Follow-up' }, true],
    ['bash', { command: 'aidlc task new --title follow-up' }, true],
    ['bash', { command: 'git status' }, false],
  ] as const) {
    const s = await setupLoop({ answer: quiet })
    const agent = await s.root()
    s.setup.runtime.check = async () => undefined
    await withBody(s, agent, body => allClosed(body))
    assert.equal(lastRun(s)?.state, 'finished')
    s.commit(agent.session, { type: 'tool/call', data: { turn: 9, step: 1, callId: 'call-x', name, arguments: JSON.stringify(args) } })
    await withBody(s, agent, body => newTask(body, 48, 'pending'))
    assert.equal(lastRun(s)?.state, own ? 'running' : 'finished', `${name} ${JSON.stringify(args)}`)
    restoreBody(s)
  }
})
