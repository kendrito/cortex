// The kit wait after live scenario L4 v1 (build/reports/L4-av1.md, fix lists lv-L4-1-r1 and r2):
// while the kit is not ok (not found, Python missing or too old, or the kit stopped answering), the
// run waits (mockup 9.3 "Waiting for the AIDLC kit") instead of driving rounds. The run goal is
// blocked with aidlc-kit, the reminder tells the orchestrator to stop and end its turn (at once, also
// inside a running turn), no goal the loop creates, adopts or resumes runs a round, a resume says it
// waits for the kit, the person's own messages are still answered, and the kit coming back (the
// person's Retry, a status read that answers again) resumes the goal.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody } from '../../src/contract/index.js'
import type { KitLocation } from '../../src/kit/locate.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { failed, generalAnswer, KIT, ok, PYTHON } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { KIT_BACK_NOTE, KIT_WAIT_NOTE, pausedFromRecord } from '../../src/host/loop/loop.js'
import { KIT_BLOCK, LoopGoal, RUN_OBJECTIVE } from '../../src/host/loop/goal.js'
import type { GoalViewLike } from '../../src/host/loop/ports.js'
import { capReminder, KIT_STOPPED_PROBLEM, kitReminderText, kitWaitOf, kitWaitSuffix, REMINDER_CHARS } from '../../src/host/loop/state.js'
import type { KitWaitKind } from '../../src/host/loop/state.js'
import { KIT_REFUSED_CODES } from '../../src/host/internal.js'
import { ACTION_PATHS } from '../../src/host/loop/actions.js'
import { STATUS_MIN_INTERVAL_MS } from '../../src/host/scheduler.js'
import { asLoopAgent, cards, FakeGoals, forget, injected, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

const MISSING: KitLocation = { ok: false, source: 'setting', reason: { code: 'kit-missing', message: 'No AIDLC kit at C:/rig/empty-kit (The AIDLC kit folder): aidlc/cli/__main__.py is missing.' }, tried: [] }
const PYTHON_MISSING = { ok: false as const, reason: { code: 'python-missing', message: 'Python 3.11 or newer was not found. Gate checks and approvals are off until it is installed.' }, tried: [] }

const ops = (s: LoopSetup, op: string) => s.goals.calls.filter(call => call.op === op).length
const extra = (s: LoopSetup, name: string) => s.loop.host.counters.extra[name] ?? 0
const notes = (s: LoopSetup, note: string, id = 's1') => runRecords(s, id).filter(record => record.note === note).length
const reminders = (agent: LoopAgent) => injected(agent, 'reminder')
const kitBlocked = (s: LoopSetup, agent: LoopAgent) => {
  const view = s.goals.get(agent)
  return view?.phase === 'blocked' && view.blockedReason?.code === KIT_BLOCK
}
const say = (s: LoopSetup, agent: LoopAgent, text: string) => s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })

async function reopen(s: LoopSetup, agent: LoopAgent): Promise<LoopAgent> {
  const again = asLoopAgent(s.setup.fake.makeAgent(agent.session.id))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  return again
}

test('the kit not found from the start: the run waits with its goal blocked, the reminder says stop and end the turn, Retry with the kit back resumes it', async () => {
  let found: KitLocation = MISSING
  const s = await setupLoop({ answer: quiet, deps: { locate: () => found } })
  const agent = await s.root()
  const body = s.setup.runtime.body(agent.session)!
  assert.equal(body.kit.ok, false)
  assert.equal(body.now?.title, 'The AIDLC kit was not found')
  // The run started, but its goal never runs a round while the kit is missing.
  assert.equal(runRecords(s, 's1')[0]?.state, 'running')
  assert.ok(kitBlocked(s, agent), JSON.stringify(s.goals.get(agent)))
  assert.equal(ops(s, 'resume'), 0)
  // The round's context states the problem and tells the orchestrator to stop (no path to go looking for).
  const text = reminders(agent).at(-1)!.text
  assert.match(text, /^The AIDLC kit was not found\. The AIDLC run is waiting for it/u)
  assert.match(text, /Stop work on the run now and end your turn\. Do not look for the kit, Python or their files/u)
  assert.match(text, /clicks Retry the kit in the AIDLC pane/u)
  assert.match(text, /Still answer the person.s own messages\./u)
  assert.doesNotMatch(text, /empty-kit|C:\/rig|Next ready task/u)
  assert.ok(text.length <= REMINDER_CHARS)
  // One run record for the wait, one injection: a reconcile again adds neither.
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)
  assert.equal(extra(s, 'kitWaits'), 1)
  const injectedBefore = reminders(agent).length
  const blocksBefore = ops(s, 'block')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(reminders(agent).length, injectedBefore)
  assert.equal(ops(s, 'block'), blocksBefore)
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)

  // The person's own message is answered as usual: nothing creates or resumes the goal for it.
  const creates = ops(s, 'create')
  say(s, agent, 'What is the sum of 6305 and 5802?')
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.equal(ops(s, 'create'), creates)
  assert.equal(ops(s, 'resume'), 0)

  // /aidlc resume while the kit is still missing: the goal stays blocked (no round runs), and the
  // answer says so instead of a plain "AIDLC run resumed." (fix list lv-L4-1-r2 item 2).
  const waits = ', but it waits for the AIDLC kit: The AIDLC kit was not found. Use Retry the kit in the AIDLC pane.'
  const verb = await s.setup.runtime.registries.verbFor('resume')!.verb.handler({ agent, args: '' })
  assert.equal(verb.kind, 'success', verb.text)
  assert.equal(verb.text, `AIDLC run resumed${waits}`)
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.equal(ops(s, 'resume'), 0)
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Resumed with /aidlc resume, waiting for the AIDLC kit'))
  assert.equal(notes(s, KIT_WAIT_NOTE), 1, 'still one wait')
  const direct = await s.actions.resume(agent, { continue: false, raiseLimit: false, continuation: null }, 'command')
  assert.ok('ok' in direct)
  assert.equal(direct.kit?.problem, 'The AIDLC kit was not found.')
  await s.settle()

  // Resume, Raise the limit and Continue from the pane: each transcript card says the run waits for the kit.
  const KIT_WAITS = /, \d\d:\d\d, but it waits for the AIDLC kit: The AIDLC kit was not found\. Use Retry the kit in the AIDLC pane\.$/u
  const pane = await post(s, ACTION_PATHS.resume, { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(pane.status, 200, JSON.stringify(pane.json))
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC run resumed from the pane, ') && KIT_WAITS.test(text)), cards(agent).join(' | '))
  assert.ok(!cards(agent).some(text => /^AIDLC run resumed from the pane, \d\d:\d\d\.$/u.test(text)), 'never a plain resumed card while the kit is missing')
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Resumed from the pane, waiting for the AIDLC kit'))
  const raise = await post(s, ACTION_PATHS.resume, { session: 's1', continue: false, raiseLimit: true, continuation: null })
  assert.equal(raise.status, 200, JSON.stringify(raise.json))
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.ok(cards(agent).some(text => /^Round limit raised to [\d,]+ and the AIDLC run resumed, /u.test(text) && KIT_WAITS.test(text)), cards(agent).join(' | '))
  s.continuation.set('s1', 40)
  const go = await post(s, ACTION_PATHS.resume, { session: 's1', continue: true, raiseLimit: false, continuation: 40 })
  assert.equal(go.status, 200, JSON.stringify(go.json))
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC run continued after a provider error, ') && KIT_WAITS.test(text)), cards(agent).join(' | '))
  assert.equal(ops(s, 'resume'), 0, 'no resume reached the goal while the kit is missing')

  // The person fixes the kit setting and clicks Retry the kit: the goal is resumed, the reminder gives the run state again.
  found = KIT
  await s.setup.runtime.retryKit(s.setup.runtime.rootOf(agent.session))
  await s.settle()
  assert.equal(s.setup.runtime.body(agent.session)!.kit.ok, true)
  const view = s.goals.get(agent)!
  assert.equal(view.phase, 'active')
  assert.equal(view.activation, 'armed')
  assert.equal(view.blockedReason, undefined)
  assert.equal(notes(s, KIT_BACK_NOTE), 1)
  assert.equal(extra(s, 'kitBacks'), 1)
  assert.match(reminders(agent).at(-1)!.text, /Next ready task/u)
  assert.doesNotMatch(reminders(agent).at(-1)!.text, /Retry the kit/u)
  assert.notEqual(runRecords(s, 's1').at(-1)?.state, 'paused')
})

test('Python goes missing while a round runs: the goal is blocked and the reminder reaches the running turn; the chat resume and the stop guard run nothing; Python back resumes', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const root = s.setup.runtime.rootOf(agent.session)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  agent.status = 'running'
  const before = reminders(agent).length
  s.setup.python.result = PYTHON_MISSING
  await s.setup.runtime.retryKit(root)
  await s.settle()
  assert.ok(kitBlocked(s, agent), JSON.stringify(s.goals.get(agent)))
  // Injected while the turn still runs (an injected context reaches its next step), not at the turn end.
  assert.equal(agent.status, 'running')
  assert.equal(reminders(agent).length, before + 1)
  assert.match(reminders(agent).at(-1)!.text, /^Python for the AIDLC kit was not found\. The AIDLC run is waiting for it/u)
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)

  // The stop guard spawns no kit call while the run waits for the kit.
  const guards = () => s.setup.runner.calls.filter(entry => entry.call.kind === 'guard').length
  const guardCalls = guards()
  await s.loop.onTurnStopping(agent, 7, undefined)
  assert.equal(guards(), guardCalls)
  assert.equal(agent.steered.length, 0)

  // The goal resumed in the main chat (the goal bar, /goal resume) is blocked again at once.
  s.goals.resume(agent, s.goals.get(agent)!)
  await s.settle()
  assert.ok(kitBlocked(s, agent))
  assert.notEqual(runRecords(s, 's1').at(-1)?.state, 'paused')

  // Python is installed and the person retries: the goal runs again.
  agent.status = 'idle'
  s.setup.python.result = { ...PYTHON }
  await s.setup.runtime.retryKit(root)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(notes(s, KIT_BACK_NOTE), 1)
})

test('a restart while the kit is missing keeps the goal blocked; a pause made meanwhile stands when the kit is back; Resume runs it', async () => {
  let found: KitLocation = MISSING
  const s = await setupLoop({ answer: quiet, deps: { locate: () => found } })
  const agent = await s.root()
  assert.ok(kitBlocked(s, agent))
  const resumes = ops(s, 'resume')
  forget(s, 's1')
  const again = await reopen(s, agent)
  assert.ok(kitBlocked(s, again))
  assert.equal(ops(s, 'resume'), resumes, 'the restart does not resume a goal the kit wait holds')
  assert.equal(extra(s, 'restartResumed'), 0)
  assert.match(reminders(again).at(-1)!.text, /The AIDLC kit was not found\. The AIDLC run is waiting for it/u)

  // The person pauses while the run waits; the kit coming back does not override the pause.
  const paused = s.actions.pause(again)
  assert.equal(paused.kind, 'success')
  await s.settle()
  found = KIT
  await s.setup.runtime.retryKit(s.setup.runtime.rootOf(again.session))
  await s.settle()
  assert.equal(runRecords(s, 's1').at(-1)?.state, 'paused')
  assert.ok(kitBlocked(s, again))
  assert.equal(ops(s, 'resume'), resumes)

  // Resume from the pane: the kit is back, so the goal runs.
  const resumed = await s.actions.resume(again, { continue: false, raiseLimit: false, continuation: null }, 'pane')
  assert.ok('ok' in resumed)
  await s.settle()
  assert.equal(s.goals.get(again)?.phase, 'active')
  assert.equal(s.goals.get(again)?.activation, 'armed')
})

test('kitWaitOf: every kit that is not ok waits, in the order of the core problem card; a working kit does not', () => {
  const kit = (patch: Partial<AidlcBody['kit']>): AidlcBody => ({ kit: { ok: false, version: null, source: 'setting', python: null, warning: null, as_of: null, ...patch } } as unknown as AidlcBody)
  assert.equal(kitWaitOf(null), null)
  assert.equal(kitWaitOf(kit({ ok: true, python: '3.12.4', version: '0.2.0' })), null)
  assert.deepEqual(kitWaitOf(kit({ warning: { code: 'kit-missing', message: 'No AIDLC kit at C:/x.' } })), { kind: 'notFound', code: 'kit-missing', problem: 'The AIDLC kit was not found.' })
  assert.deepEqual(kitWaitOf(kit({ source: 'none', warning: null })), { kind: 'notFound', code: 'kit-not-found', problem: 'The AIDLC kit was not found.' })
  assert.equal(kitWaitOf(kit({ warning: { code: 'kit-path-relative', message: 'x' } }))?.problem, 'The AIDLC kit was not found.')
  // Not found wins over a Python code (source none), as in composeProblem and the pane kitDownReason.
  assert.equal(kitWaitOf(kit({ source: 'none', warning: { code: 'python-missing', message: 'x' } }))?.kind, 'notFound')
  assert.deepEqual(kitWaitOf(kit({ warning: { code: 'python-missing', message: 'x' } })), { kind: 'python', code: 'python-missing', problem: 'Python for the AIDLC kit was not found.' })
  assert.deepEqual(kitWaitOf(kit({ warning: { code: 'python-too-old', message: 'x' } })), { kind: 'pythonOld', code: 'python-too-old', problem: 'The Python that was found is too old for the AIDLC kit.' })
  // A kit that stopped answering waits too (fix list lv-L4-1-r2 item 1), named by its code.
  for (const code of ['kit-timeout', 'kit-exit', 'kit-spawn', 'kit-output', 'kit-bad-output', 'kit-circuit-open']) {
    assert.deepEqual(kitWaitOf(kit({ warning: { code, message: 'x' } })), { kind: 'stopped', code, problem: KIT_STOPPED_PROBLEM }, code)
  }
  // A refusal of the runner that only the person can fix is not "stopped" (H6-13): nothing continues by itself.
  // One row per runner refusal of the host set (KIT_REFUSED_CODES, src/host/internal.ts). "Not found" is asked first, as on
  // the Now card and in the pane (R3-13): a kit inside the workspace is a locate reason and reads "not found" everywhere.
  assert.deepEqual([...KIT_REFUSED_CODES].sort(), ['kit-args', 'kit-git-unsafe', 'kit-path-unsafe', 'kit-review-key', 'python-inside-workspace'])
  assert.deepEqual(kitWaitOf(kit({ warning: { code: 'kit-inside-workspace', message: 'x' } })), { kind: 'notFound', code: 'kit-inside-workspace', problem: 'The AIDLC kit was not found.' })
  assert.equal(kitWaitOf(kit({ source: 'none', warning: { code: 'kit-git-unsafe', message: 'x' } }))?.kind, 'notFound')
  for (const code of KIT_REFUSED_CODES) {
    if (code === 'kit-inside-workspace') continue
    assert.deepEqual(kitWaitOf(kit({ warning: { code, message: 'x' } })), { kind: 'refused', code, problem: 'The AIDLC kit cannot run in this workspace.' }, code)
  }
  const refused = kitReminderText({ kind: 'refused', code: 'kit-git-unsafe', problem: 'The AIDLC kit cannot run in this workspace.' })
  assert.match(refused, /The person fixes it and clicks Retry the kit/u)
  assert.doesNotMatch(refused, /reads the kit again|continues by itself once the kit answers/u)
  assert.deepEqual(kitWaitOf(kit({ warning: null })), { kind: 'stopped', code: 'kit-failed', problem: 'The AIDLC kit stopped responding.' })
  const kinds: [KitWaitKind, string][] = [['notFound', 'The AIDLC kit was not found.'], ['python', 'Python for the AIDLC kit was not found.'], ['pythonOld', 'The Python that was found is too old for the AIDLC kit.'], ['refused', 'The AIDLC kit cannot run in this workspace.'], ['stopped', KIT_STOPPED_PROBLEM]]
  for (const [kind, problem] of kinds) {
    const text = kitReminderText({ kind, code: 'x', problem })
    assert.equal(capReminder(text), text, 'within the reminder cap')
    assert.ok(text.startsWith(problem))
    assert.match(text, /end your turn/u)
    assert.match(text, /Retry the kit/u)
    assert.match(text, /Still answer the person.s own messages\./u)
  }
  // The stopped variant asks nothing of the person and forbids repairs; the others say the person fixes it.
  const stopped = kitReminderText({ kind: 'stopped', code: 'kit-timeout', problem: KIT_STOPPED_PROBLEM })
  assert.match(stopped, /Stop starting new run work and end your turn\. Do not try to repair the kit or Python/u)
  assert.match(stopped, /Cortex reads the kit again when your turn ends/u)
  assert.doesNotMatch(stopped, /The person fixes it|must fix/u)
  assert.match(kitReminderText({ kind: 'notFound', code: 'kit-missing', problem: 'The AIDLC kit was not found.' }), /The person fixes it/u)
  assert.equal(kitWaitSuffix({ kind: 'stopped', code: 'kit-timeout', problem: KIT_STOPPED_PROBLEM }), ', but it waits for the AIDLC kit: The AIDLC kit stopped responding. Use Retry the kit in the AIDLC pane.')
})

test('a kit timeout while a round runs blocks the goal with aidlc-kit and injects once; a status read that answers again resumes it with the back record', async () => {
  let down = false
  const answer: Answer = (workspace, call, signal) => (down && call.kind === 'status' ? failed('status', 'kit-timeout', 'aidlc status timed out after 30 s') : quiet(workspace, call, signal))
  const s = await setupLoop({ answer })
  const agent = await s.root()
  const reread = async (): Promise<void> => {
    s.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
    await s.setup.runtime.hubs.get(s.setup.runtime.rootOf(agent.session))!.scheduler.refreshStatus()
    await s.settle()
  }
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  agent.status = 'running'
  const before = reminders(agent).length
  const blocks = ops(s, 'block')

  // The status read times out while the round runs: the run waits for the kit.
  down = true
  await reread()
  const body = s.setup.runtime.body(agent.session)!
  assert.equal(body.kit.ok, false)
  assert.equal(body.kit.warning?.code, 'kit-timeout')
  assert.ok(kitBlocked(s, agent), JSON.stringify(s.goals.get(agent)))
  assert.equal(s.goals.get(agent)?.blockedReason?.message, `${KIT_WAIT_NOTE}: ${KIT_STOPPED_PROBLEM}`)
  assert.equal(ops(s, 'block'), blocks + 1)
  // Injected once, inside the running turn, with the stopped wording.
  assert.equal(agent.status, 'running')
  assert.equal(reminders(agent).length, before + 1)
  const text = reminders(agent).at(-1)!.text
  assert.match(text, /^The AIDLC kit stopped responding\. The AIDLC run waits for it/u)
  assert.match(text, /Stop starting new run work and end your turn\./u)
  assert.doesNotMatch(text, /Next ready task|The person fixes it/u)
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)
  assert.equal(extra(s, 'kitWaits'), 1)
  assert.notEqual(runRecords(s, 's1').at(-1)?.state, 'paused')

  // Another failed read: still one wait, one block, one injection.
  await reread()
  assert.ok(kitBlocked(s, agent))
  assert.equal(ops(s, 'block'), blocks + 1)
  assert.equal(reminders(agent).length, before + 1)
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)

  // The orchestrator ends its turn; the next status read answers: the goal runs again.
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.settle()
  down = false
  await reread()
  assert.equal(s.setup.runtime.body(agent.session)!.kit.ok, true)
  const view = s.goals.get(agent)!
  assert.equal(view.phase, 'active')
  assert.equal(view.activation, 'armed')
  assert.equal(view.blockedReason, undefined)
  assert.equal(notes(s, KIT_BACK_NOTE), 1)
  assert.equal(extra(s, 'kitBacks'), 1)
  assert.match(reminders(agent).at(-1)!.text, /Next ready task/u)
  assert.notEqual(runRecords(s, 's1').at(-1)?.state, 'paused')
})

test('the goal class keeps a hold: create, adopt and resume block at once; a goal blocked with the hold is not resumed', () => {
  const changes: string[] = []
  const goals = new FakeGoals((_session, operation) => { changes.push(operation) })
  let hold: { code: string; message: string } | null = { code: KIT_BLOCK, message: 'Waiting for the AIDLC kit: The AIDLC kit was not found.' }
  const goal = new LoopGoal(goals, () => undefined, () => hold)
  const a = { id: 's1', session: { id: 's1', header: { id: 's1' } }, ctx: {}, inject() {}, steer() {} } as never
  const created = goal.ensure(a, 64)
  assert.ok(created.ok)
  assert.equal(created.view.phase, 'blocked')
  assert.equal(created.view.blockedReason?.code, KIT_BLOCK)
  assert.deepEqual(changes, ['create', 'block'])
  // Resume while the hold lasts: no mutation.
  const still = goal.resume(a, 512)
  assert.ok(still.ok)
  assert.equal(still.view.phase, 'blocked')
  assert.deepEqual(changes, ['create', 'block'])
  // The hold ends: resume runs the goal.
  hold = null
  const back = goal.resume(a, 512)
  assert.ok(back.ok)
  assert.equal(back.view.phase, 'active')
  assert.equal(back.view.activation, 'armed')
  // Paused by the person, then resumed while a new hold lasts: active for a moment, blocked at once.
  goal.pause(a)
  hold = { code: KIT_BLOCK, message: 'Waiting for the AIDLC kit: Python for the AIDLC kit was not found.' }
  const held = goal.resume(a, 512)
  assert.ok(held.ok)
  assert.equal(held.view.phase, 'blocked')
  assert.deepEqual(changes.slice(-2), ['resume', 'block'])
  // An adopted run goal that is active is blocked too.
  hold = null
  goal.resume(a, 512)
  hold = { code: KIT_BLOCK, message: 'Waiting for the AIDLC kit: The AIDLC kit was not found.' }
  const adopted = goal.ensure(a, 64)
  assert.ok(adopted.ok)
  assert.equal(adopted.adopted, true)
  assert.equal(adopted.view.phase, 'blocked')
})

test('a run paused before a restart with its goal held by the kit wait is not shown as an orchestrator blocker', () => {
  const view: GoalViewLike = { id: 'goal-1', revision: 3, objective: RUN_OBJECTIVE, phase: 'blocked', blockedReason: { code: KIT_BLOCK, message: 'Waiting for the AIDLC kit: The AIDLC kit was not found.' }, maxGoalRounds: 64, roundsStarted: 2, activation: 'disarmed' }
  const at = '2026-11-14T22:00:00.000Z'
  assert.equal(pausedFromRecord('Paused by the person', view, null, at, 512).reason, 'person')
  assert.notEqual(pausedFromRecord(null, view, null, at, 512).reason, 'blocked')
})
