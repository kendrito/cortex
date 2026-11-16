import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROFILE_GATES, deriveTaskGates, ownsFinding } from '../../src/snapshot/index.js'
import type { GateCheck, GateContext, GateMemory, GateSubject, KitFinding, TaskGateFacts } from '../../src/snapshot/index.js'
import type { GateKey, GateStatus, Review, TaskStatus } from '../../src/contract/index.js'

const AT = '2026-11-13T14:00:00.000Z'
const CHECK_AT = '2026-11-13T13:58:00.000Z'

const subject = (status: TaskStatus = 'in_progress', id = 42): GateSubject => ({
  id, file: `aidlc/tasks/task-${String(id)}-streaming-writer.md`, status, requirements: ['REQ-003', 'REQ-004'],
})
const pass = (findings: KitFinding[] = []): GateCheck => ({ status: 'PASS', state: 'hard', findings, at: CHECK_AT, head: 'abc' })
const fail = (findings: KitFinding[], status: GateCheck['status'] = 'FAIL'): GateCheck => ({ status, state: 'hard', findings, at: CHECK_AT, head: 'abc' })
const mine = (message: string, level: KitFinding['level'] = 'error'): KitFinding => ({ level, message, location: 'aidlc/tasks/task-42-streaming-writer.md:7' })
const theirs = (message: string): KitFinding => ({ level: 'error', message, location: 'aidlc/tasks/task-43-resumable-backfill.md' })
const nowhere = (message: string): KitFinding => ({ level: 'error', message, location: 'docs/verification/RTM.md' })

const allPass = (): Partial<Record<GateKey, GateCheck>> => ({
  intake: pass(), design: pass(), planning: pass(), implementation: pass(), validation: pass(), integration: pass(), deployment: pass(), audit: pass(),
})
const context = (overrides: Partial<GateContext> = {}): GateContext => ({
  modes: PROFILE_GATES.standard, checks: allPass(), kitOk: true, inFlight: {}, at: AT, ...overrides,
})
const facts = (overrides: Partial<TaskGateFacts> = {}): TaskGateFacts => ({ blocking: null, reviews: [], agents: [], ...overrides })
const statuses = (task: GateSubject, f = facts(), c = context(), memory: GateMemory = new Map()): Record<GateKey, GateStatus> => {
  const out = {} as Record<GateKey, GateStatus>
  for (const gate of deriveTaskGates(task, f, c, memory)) out[gate.key] = gate.status
  return out
}

test('a gate passes for a task only once the task reached its phase', () => {
  assert.deepEqual(statuses(subject('pending')), {
    intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pending', validation: 'pending', integration: 'pending', deployment: 'pending', audit: 'pending',
  })
  assert.deepEqual(statuses(subject('review')), {
    intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'pass', integration: 'pending', deployment: 'pending', audit: 'pending',
  })
  assert.equal(Object.values(statuses(subject('complete'))).every(status => status === 'pass'), true)
})

test('eight gates in lifecycle order, with key, id, mode, source and time', () => {
  const gates = deriveTaskGates(subject('review'), facts(), context(), new Map())
  assert.deepEqual(gates.map(g => g.id), ['G-REQ', 'G-DES', 'G-PLN', 'G-IMP', 'G-VAL', 'G-MRG', 'G-DEP', 'G-AUD'])
  assert.deepEqual(gates.map(g => g.state), ['hard', 'soft', 'hard', 'hard', 'soft', 'hard', 'soft', 'hard'])
  assert.equal(gates[3]!.source, 'check')
  assert.equal(gates[3]!.as_of, CHECK_AT)
  assert.equal(gates[3]!.attempt, 1)
  assert.equal(gates[5]!.status, 'pending')
  assert.equal(gates[5]!.attempt, 0)
})

test('findings are attributed by task file, review record and (validation) requirement', () => {
  const task = subject()
  assert.equal(ownsFinding(task, mine('x'), 'planning'), true)
  assert.equal(ownsFinding(task, { level: 'error', message: 'x', location: 'aidlc\\tasks\\done\\task-42-streaming-writer.md' }, 'audit'), true)
  assert.equal(ownsFinding(task, { level: 'error', message: 'x', location: 'aidlc/reviews/review-42-design.md' }, 'design'), true)
  assert.equal(ownsFinding(task, { level: 'error', message: 'x', location: 'aidlc/reviews/review-420-design.md' }, 'design'), false)
  assert.equal(ownsFinding(task, theirs('x'), 'planning'), false)
  assert.equal(ownsFinding(task, { level: 'error', message: 'REQ REQ-004: a tagged test failed', location: 'tests/x.py' }, 'validation'), true)
  assert.equal(ownsFinding(task, { level: 'error', message: 'REQ REQ-0041 failed', location: 'tests/x.py' }, 'validation'), false)
  assert.equal(ownsFinding(task, { level: 'error', message: 'REQ REQ-004: failed', location: 'tests/x.py' }, 'intake'), false)
})

test('a failure is shown whatever the phase; a soft gate fails as warn; the top finding is neutralised, its path kept', () => {
  const checks = { ...allPass(), audit: fail([mine('task file names Claude Code in aidlc/adapters/claude-code/CLAUDE.md')]), design: fail([mine('ref missing')], 'WARN') }
  const gates = deriveTaskGates(subject('pending'), facts(), context({ checks }), new Map())
  const audit = gates.find(g => g.key === 'audit')!
  assert.equal(audit.status, 'fail')
  assert.deepEqual(audit.top, { level: 'error', message: 'task file names the agent in aidlc/adapters/claude-code/CLAUDE.md', location: 'aidlc/tasks/task-42-streaming-writer.md:7' })
  assert.equal(audit.findingCount, 1)
  assert.equal(gates.find(g => g.key === 'design')!.status, 'warn')
  const warnOnly = deriveTaskGates(subject('pending'), facts(), context({ checks: { ...allPass(), planning: fail([mine('w', 'warning')], 'WARN') } }), new Map())
  assert.equal(warnOnly.find(g => g.key === 'planning')!.status, 'warn')
})

test("a gate failed on findings no task owns is unknown for a task that reached it, never pass; failures of other tasks do not count", () => {
  const checks = { ...allPass(), audit: fail([nowhere('rtm artifact is required')]), planning: fail([theirs('bad schema')]) }
  const done = statuses(subject('complete'), facts(), context({ checks }))
  assert.equal(done.audit, 'unknown')
  assert.equal(done.planning, 'unknown')
  const pending = statuses(subject('pending'), facts(), context({ checks }))
  assert.equal(pending.audit, 'pending')
  // When the host knows another task owns every finding, this task passes; when one is nobody's, unknown.
  const known = statuses(subject('complete'), facts(), context({ checks, unowned: { planning: false, audit: true } }))
  assert.equal(known.planning, 'pass')
  assert.equal(known.audit, 'unknown')
  const checks2 = { ...allPass(), planning: fail([theirs('bad'), { level: 'info', message: 'fine', location: null }]) }
  assert.equal(statuses(subject('pending'), facts(), context({ checks: { ...checks2, planning: { ...checks2.planning!, status: 'ERROR' } } })).planning, 'unknown')
  assert.equal(statuses(subject('complete'), facts(), context({ checks: { ...allPass(), integration: { ...pass(), status: 'DELEGATED' } } })).integration, 'unknown')
})

test('no result: unknown once the task reached the gate, pending only ahead of it, unknown when the kit cannot run; off gates skip; a SKIP result skips', () => {
  const none = context({ checks: {} })
  assert.deepEqual(statuses(subject('review'), facts(), none), {
    intake: 'unknown', design: 'unknown', planning: 'unknown', implementation: 'unknown', validation: 'unknown', integration: 'pending', deployment: 'pending', audit: 'pending',
  })
  assert.deepEqual(statuses(subject('pending'), facts(), none), {
    intake: 'unknown', design: 'unknown', planning: 'unknown', implementation: 'pending', validation: 'pending', integration: 'pending', deployment: 'pending', audit: 'pending',
  })
  assert.equal(Object.values(statuses(subject('review'), facts(), { ...none, kitOk: false })).every(s => s === 'unknown'), true)
  const minimal = statuses(subject('complete'), facts(), context({ modes: PROFILE_GATES.minimal }))
  assert.equal(minimal.intake, 'skip')
  assert.equal(minimal.validation, 'skip')
  assert.equal(minimal.planning, 'pass')
  assert.equal(statuses(subject('complete'), facts(), context({ checks: { ...allPass(), deployment: { ...pass(), status: 'SKIP' } } })).deployment, 'skip')
  const gates = deriveTaskGates(subject('complete'), facts(), context({ modes: PROFILE_GATES.minimal }), new Map())
  assert.equal(gates[0]!.state, 'off')
  assert.equal(gates[0]!.attempt, 0)
})

test("a closed task with no result in memory (a restart) reads no result on every gate, never not started", () => {
  const none = context({ checks: {} })
  const gates = deriveTaskGates(subject('complete'), facts(), none, new Map())
  assert.equal(gates.every(gate => gate.status === 'unknown'), true)
  assert.equal(gates.every(gate => gate.source === 'derived' && gate.as_of === null && gate.top === null && gate.attempt === 0), true)
  // A partial result set (only some gates checked since the restart): the rest still read unknown.
  const partial = statuses(subject('complete'), facts(), context({ checks: { planning: pass(), audit: pass() } }))
  assert.deepEqual(partial, {
    intake: 'unknown', design: 'unknown', planning: 'pass', implementation: 'unknown', validation: 'unknown', integration: 'unknown', deployment: 'unknown', audit: 'pass',
  })
  // An off gate still skips; a check in flight still runs.
  assert.equal(statuses(subject('complete'), facts(), context({ checks: {}, modes: PROFILE_GATES.minimal })).intake, 'skip')
  assert.equal(statuses(subject('complete'), facts(), context({ checks: {}, inFlight: { audit: 'all' } })).audit, 'running')
})

test('a human step makes the blocking gate waiting; a non-human block fails it; the message is the top finding', () => {
  const blocking = { gate: 'planning' as const, message: "design is not approved (a human's step: see Next)", human: true, at: AT }
  const gates = deriveTaskGates(subject(), facts({ blocking }), context(), new Map())
  const planning = gates.find(g => g.key === 'planning')!
  assert.equal(planning.status, 'waiting')
  assert.equal(planning.source, 'resume')
  assert.equal(planning.as_of, AT)
  assert.equal(planning.top!.message, blocking.message)
  const hard = deriveTaskGates(subject(), facts({ blocking: { ...blocking, human: false } }), context(), new Map())
  assert.equal(hard.find(g => g.key === 'planning')!.status, 'fail')
  // Waiting wins over a check in flight.
  assert.equal(statuses(subject(), facts({ blocking }), context({ inFlight: { planning: 'all' } })).planning, 'waiting')
})

test('a sealed review that does not approve blocks its gate', () => {
  const reviews: Review[] = [{ gate: 'implementation', state: 'blocked', verdict: 'REQUEST_CHANGES', sealed_at: '2026-11-13T13:20:00.000Z', mode: 'human' }]
  const gates = deriveTaskGates(subject('review'), facts({ reviews }), context(), new Map())
  const impl = gates.find(g => g.key === 'implementation')!
  assert.equal(impl.status, 'fail')
  assert.equal(impl.source, 'review')
  assert.equal(impl.top!.message, 'The implementation review was sealed with REQUEST_CHANGES verdict.')
  const approve: Review[] = [{ gate: 'implementation', state: 'approve', verdict: 'APPROVE', sealed_at: null, mode: 'headless' }]
  assert.equal(statuses(subject('review'), facts({ reviews: approve })).implementation, 'pass')
  const design: Review[] = [{ gate: 'design', state: 'blocked', verdict: 'BLOCK', sealed_at: null, mode: 'human' }]
  assert.equal(statuses(subject('pending'), facts({ reviews: design })).design, 'warn')
})

test('running: a host check in flight (all tasks or listed ones, where it matters) or a tagged agent on the gate', () => {
  assert.equal(statuses(subject('review'), facts(), context({ inFlight: { validation: 'all' } })).validation, 'running')
  assert.equal(statuses(subject('pending'), facts(), context({ inFlight: { audit: 'all' } })).audit, 'pending')
  assert.equal(statuses(subject('pending'), facts(), context({ inFlight: { planning: [41, 43] } })).planning, 'pass')
  assert.equal(statuses(subject('pending'), facts(), context({ inFlight: { planning: [42] } })).planning, 'running')
  const failing = { ...allPass(), audit: fail([mine('x')]) }
  assert.equal(statuses(subject('pending'), facts(), context({ checks: failing, inFlight: { audit: 'all' } })).audit, 'running')
  assert.equal(statuses(subject('in_progress'), facts({ agents: [{ gate: 'implementation', attempt: 1 }] })).implementation, 'running')
  assert.equal(statuses(subject('in_progress'), facts({ agents: [{ gate: null, attempt: 1 }] })).implementation, 'pending')
  assert.equal(statuses(subject('complete'), facts({ agents: [{ gate: 'intake', attempt: 1 }] }), context({ modes: PROFILE_GATES.minimal })).intake, 'skip')
})

test('retries: fail then running starts attempt 2 and keeps the failure in previous; an agent attempt wins when higher', () => {
  const memory: GateMemory = new Map()
  const task = subject('in_progress')
  const failing = { ...allPass(), implementation: fail([mine('expected cursor 18400, got 18000')]) }
  const first = deriveTaskGates(task, facts(), context({ checks: failing }), memory).find(g => g.key === 'implementation')!
  assert.equal(first.status, 'fail')
  assert.equal(first.attempt, 1)
  assert.deepEqual(first.previous, [])
  const retry = deriveTaskGates(task, facts({ agents: [{ gate: 'implementation', attempt: 2 }] }), context({ checks: failing, at: '2026-11-13T14:05:00.000Z' }), memory)
    .find(g => g.key === 'implementation')!
  assert.equal(retry.status, 'running')
  assert.equal(retry.attempt, 2)
  assert.deepEqual(retry.previous, [{ status: 'fail', message: 'expected cursor 18400, got 18000', at: CHECK_AT, attempt: 1 }])
  // Still running in the next build: nothing new is added.
  const again = deriveTaskGates(task, facts({ agents: [{ gate: 'implementation', attempt: 2 }] }), context({ checks: failing }), memory).find(g => g.key === 'implementation')!
  assert.equal(again.attempt, 2)
  assert.equal(again.previous.length, 1)
  // Fails again, then a third attempt.
  deriveTaskGates(task, facts(), context({ checks: failing }), memory)
  const third = deriveTaskGates(task, facts({ agents: [{ gate: 'implementation', attempt: 3 }] }), context({ checks: failing }), memory).find(g => g.key === 'implementation')!
  assert.equal(third.attempt, 3)
  assert.equal(third.previous.length, 2)
  // An agent that arrives already at attempt 4 (the host restarted) is believed.
  const fresh = deriveTaskGates(task, facts({ agents: [{ gate: 'implementation', attempt: 4 }] }), context(), new Map()).find(g => g.key === 'implementation')!
  assert.equal(fresh.attempt, 4)
})
