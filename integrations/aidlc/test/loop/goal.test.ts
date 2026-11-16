// The run's goal driven exactly as Q5 allows (MASTER-PLAN A.3 steps 2, 4, 5, 8, 9): create or
// adopt, the stale-revision retry, block with aidlc-gate only from active, resume from blocked,
// paused and active + disarmed, the cap raised before a resume and never past the limit, complete.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SessionLike } from '../../src/host/internal.js'
import { GATE_BLOCK, LoopGoal, MIN_ROUNDS, RUN_OBJECTIVE, isRunGoal, resumable, roundCap } from '../../src/host/loop/goal.js'
import { FakeGoals } from './helpers.js'

const agent = (id = 's1') => ({ id, session: { id, header: { id } } as SessionLike, ctx: {}, inject() {}, steer() {} })

function fresh() {
  const changes: string[] = []
  const goals = new FakeGoals((_session, operation) => { changes.push(operation) })
  return { goals, changes, loop: new LoopGoal(goals) }
}

test('the round cap is tasks x 12, at least 64, never above the limit', () => {
  assert.equal(roundCap(0, 512), MIN_ROUNDS)
  assert.equal(roundCap(3, 512), 64)
  assert.equal(roundCap(10, 512), 120)
  assert.equal(roundCap(100, 512), 512)
  assert.equal(roundCap(10, 6), 6)
})

test('create once with the stable objective; a second ensure adopts the same goal; nothing is edited per round', () => {
  const { goals, loop } = fresh()
  const a = agent()
  const first = loop.ensure(a, 64)
  assert.ok(first.ok)
  assert.equal(first.view.objective, RUN_OBJECTIVE)
  assert.equal(first.adopted, false)
  const again = loop.ensure(a, 64)
  assert.ok(again.ok)
  assert.equal(again.adopted, true)
  assert.equal(again.view.id, first.view.id)
  assert.deepEqual(goals.calls.map(call => call.op), ['create'])
})

test("a goal with another objective is the person's own: no second driver", () => {
  const { goals, loop } = fresh()
  const a = agent()
  goals.create(a, { objective: 'Ship the release notes' })
  const result = loop.ensure(a, 64)
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.code, 'foreign')
  assert.equal(goals.calls.length, 1)
})

test('a complete goal is replaced by a new run goal', () => {
  const { goals, loop } = fresh()
  const a = agent()
  const first = loop.ensure(a, 64)
  assert.ok(first.ok)
  goals.complete(a, first.view)
  const next = loop.ensure(a, 64)
  assert.ok(next.ok)
  assert.notEqual(next.view.id, first.view.id)
  assert.equal(isRunGoal(next.view), true)
})

test('a stale revision is read again and retried once', () => {
  const { goals, loop } = fresh()
  const a = agent()
  loop.ensure(a, 64)
  goals.staleOnce = true
  const blocked = loop.blockForGate(a, 'Design approval for Task 42')
  assert.ok(blocked.ok)
  assert.equal(blocked.view.phase, 'blocked')
  assert.equal(blocked.view.blockedReason?.code, GATE_BLOCK)
})

test('block only from active; resume from blocked, paused and active + disarmed; an armed goal is left alone', () => {
  const { goals, loop } = fresh()
  const a = agent()
  loop.ensure(a, 64)
  assert.equal(loop.resume(a, 512).ok, true)
  assert.equal(goals.calls.filter(call => call.op === 'resume').length, 0, 'an active, armed goal needs no resume')
  loop.blockForGate(a, 'gate')
  assert.equal(loop.blockForGate(a, 'again').ok, true)
  assert.equal(goals.calls.filter(call => call.op === 'block').length, 1, 'a blocked goal is not blocked twice')
  assert.equal(loop.resume(a, 512).ok, true)
  assert.equal(goals.get(a)?.phase, 'active')
  loop.pause(a)
  assert.equal(goals.get(a)?.phase, 'paused')
  assert.equal(loop.resume(a, 512).ok, true)
  goals.disarm(a)
  assert.equal(resumable(goals.get(a)!), true)
  assert.equal(loop.resume(a, 512).ok, true)
  assert.equal(goals.get(a)?.activation, 'armed')
})

test('at the cap the cap is raised with edit before the resume, never past the limit', () => {
  const { goals, loop } = fresh()
  const a = agent()
  loop.ensure(a, 64)
  goals.put(a, { roundsStarted: 64, phase: 'blocked', blockedReason: { code: 'round-limit', message: 'cap' }, activation: 'disarmed' })
  const resumed = loop.resume(a, 512)
  assert.ok(resumed.ok)
  assert.deepEqual(goals.calls.slice(-2).map(call => call.op), ['edit', 'resume'])
  assert.equal(goals.get(a)?.maxGoalRounds, 80)
  // At the limit: nothing is raised and nothing resumes.
  goals.put(a, { roundsStarted: 512, maxGoalRounds: 512, phase: 'blocked', blockedReason: { code: 'round-limit', message: 'cap' }, activation: 'disarmed' })
  const before = goals.calls.length
  const refused = loop.resume(a, 512)
  assert.equal(refused.ok, false)
  assert.equal(!refused.ok && refused.code, 'limit')
  assert.equal(goals.calls.length, before)
  assert.equal(goals.get(a)?.maxGoalRounds, 512)
  // A person's raise adds up to 256 over the limit it was given.
  const raised = loop.resume(a, 512 + 256, 256)
  assert.ok(raised.ok)
  assert.equal(goals.get(a)?.maxGoalRounds, 768)
})

test('the cap follows the plan size upward only', () => {
  const { goals, loop } = fresh()
  const a = agent()
  loop.ensure(a, 64)
  loop.sizeTo(a, 10, 512)
  assert.equal(goals.get(a)?.maxGoalRounds, 120)
  loop.sizeTo(a, 2, 512)
  assert.equal(goals.get(a)?.maxGoalRounds, 120)
})

test('complete at the finish; no goal service answers no-service', () => {
  const { goals, loop } = fresh()
  const a = agent()
  loop.ensure(a, 64)
  assert.equal(loop.complete(a).ok, true)
  assert.equal(goals.get(a)?.phase, 'complete')
  const none = new LoopGoal(null)
  const result = none.ensure(a, 64)
  assert.equal(!result.ok && result.code, 'no-service')
})
