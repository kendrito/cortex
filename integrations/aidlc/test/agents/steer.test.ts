// Steering while the root waits on its agents (MASTER-PLAN A.3 step 12, #6052): a person's
// message sent while the AIDLC root is inside an agent wait is admitted at the next step
// boundary, and the children keep running; a foreground workflow on the root is turned away.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WORKFLOW_DENY, isAgentWait } from '../../src/host/agents/steer.js'
import type { AgentsSetup, FakeAgent } from './helpers.js'
import { activeAgent, flush, reentrant, setupAgents } from './helpers.js'

interface Message { id: string; source: { kind: string }; content: unknown[] }
interface Inbox { nextTurn: Message[]; nextStep: Message[]; remove(id: string): boolean; splice(target: 'next-turn' | 'next-step', start: number, deleteCount: number, inserted: Message[]): Message[] }

/**
 * Give a fake agent the inbox and loop faces the release uses, recording steers and cancels. Like
 * the real `ReactLoopInbox`, every change appends to the agent's session, so it throws while that
 * session publishes an event (a re-entrant append).
 */
function withLoop(s: AgentsSetup, agent: FakeAgent) {
  const guard = (): void => { if (s.publishing(agent.session.id)) throw reentrant() }
  const inbox: Inbox = {
    nextTurn: [], nextStep: [],
    remove(id) {
      guard()
      const index = inbox.nextTurn.findIndex(message => message.id === id)
      if (index < 0) return false
      inbox.nextTurn.splice(index, 1)
      return true
    },
    splice(target, start, deleteCount, inserted) {
      guard()
      return (target === 'next-turn' ? inbox.nextTurn : inbox.nextStep).splice(start, deleteCount, ...inserted)
    },
  }
  const record = { steered: [] as Message[], cancelled: 0, interrupted: 0 }
  Object.assign(agent, {
    inbox,
    steer(message: Message) { guard(); inbox.nextStep.push(message); record.steered.push(message) },
    cancel() { record.cancelled += 1 },
    interrupt() { record.interrupted += 1 },
    status: 'running',
  })
  return { inbox, record }
}

const person = (id: string): Message => ({ id, source: { kind: 'user' }, content: [{ type: 'text', text: id }] })
const notice = (id: string): Message => ({ id, source: { kind: 'subagent' }, content: [] })

test("a person's queued message during job_output wait: true moves to the next step; notices stay; children keep running", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const { inbox, record } = withLoop(s, root)
  const child = await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  const childLoop = withLoop(s, child)
  s.commit(root.session, { type: 'turn/start', data: { turn: 2 } })
  s.commit(root.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'w1', name: 'job_output', arguments: JSON.stringify({ job_id: 'job-1', wait: true }) } })
  await flush(1)
  assert.equal(s.agents.steer.waiting(root.id), true)
  // The person sends from the main composer or the mini chat while the agent works: queued for the next turn.
  inbox.nextTurn.push(notice('n1'), person('m1'))
  s.events.emit('agent/inbox/inserted', { agent: root, message: inbox.nextTurn[1] })
  // Admitted at the next step boundary: moved to the next step through the agent's own steer.
  assert.deepEqual(inbox.nextStep.map(message => message.id), ['m1'])
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['n1'], 'a completion notice keeps its place')
  assert.deepEqual(record.steered.map(message => message.id), ['m1'])
  // Nothing was cancelled or interrupted: the children keep running.
  assert.equal(record.cancelled + record.interrupted + childLoop.record.cancelled + childLoop.record.interrupted, 0)
  assert.equal((child as unknown as { status: string }).status, 'running')
  assert.equal(s.setup.runtime.liveOf(root.session).team.live.length, 1)
  assert.equal(s.setup.runtime.counters.extra.steerReleases, 1)
  // The wait is over once its result arrives: a later queued message stays queued.
  s.commit(root.session, { type: 'tool/result', data: { turn: 2, step: 1, message: { role: 'tool', toolCallId: 'w1', content: [] } } })
  assert.equal(s.agents.steer.waiting(root.id), false)
  inbox.nextTurn.push(person('m2'))
  s.events.emit('agent/inbox/inserted', { agent: root, message: inbox.nextTurn[1] })
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['n1', 'm2'])
})

test('a message already queued when the wait starts is released at once; a foreground workflow wait releases too; a turn end clears waits', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const { inbox } = withLoop(s, root)
  inbox.nextTurn.push(person('early'))
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'wf', name: 'workflow', arguments: JSON.stringify({ script: 'x', meta: { name: 'build' } }) } })
  // Moving it appends to the root, which is still publishing the wait's tool/call: the move waits
  // for the commit to return (a microtask), then happens without a failed append.
  assert.equal(s.agents.steer.waiting(root.id), true)
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['early'])
  await flush(1)
  assert.deepEqual(inbox.nextStep.map(message => message.id), ['early'])
  assert.deepEqual(inbox.nextTurn, [])
  assert.equal(s.setup.runtime.counters.extra.steerReleases, 1)
  assert.deepEqual(s.setup.fake.warnings.filter(text => /queued message|reenter/u.test(text)), [])
  s.commit(root.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(s.agents.steer.waiting(root.id), false)
})

test('no release outside an agent wait, outside AIDLC, or for a child', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const { inbox } = withLoop(s, root)
  // An ordinary tool call is no wait.
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'b', name: 'bash', arguments: JSON.stringify({ command: 'ls' }) } })
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 2, callId: 'j', name: 'job_output', arguments: JSON.stringify({ job_id: 'x' }) } })
  inbox.nextTurn.push(person('q'))
  s.events.emit('agent/inbox/inserted', { agent: root, message: inbox.nextTurn[0] })
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['q'])
  // A session not under AIDLC.
  const plain = s.setup.fake.makeAgent('plain')
  await s.setup.runtime.agentCreated(plain, 'new')
  const loop = withLoop(s, plain)
  s.commit(plain.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'w', name: 'job_output', arguments: JSON.stringify({ job_id: 'x', wait: true }) } })
  loop.inbox.nextTurn.push(person('p'))
  s.events.emit('agent/inbox/inserted', { agent: plain, message: loop.inbox.nextTurn[0] })
  assert.deepEqual(loop.inbox.nextTurn.map(message => message.id), ['p'])
  // A child: a person never writes to it from the composer of the run.
  const child = await s.child(root, 'c1')
  const childLoop = withLoop(s, child)
  s.commit(child.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'cw', name: 'job_output', arguments: JSON.stringify({ job_id: 'x', wait: true }) } })
  assert.equal(s.agents.steer.waiting(child.id), false)
  assert.deepEqual(childLoop.record.steered, [])
  assert.equal(isAgentWait('workflow', { run_in_background: true }), false)
  assert.equal(isAgentWait('wait_agent', {}), true)
})

test('a foreground workflow on the AIDLC root is turned away with the instruction to run it in the background', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const workflowTool = { name: 'workflow', parameters: { script: {}, meta: {}, run_in_background: {} } }
  Object.assign(root.ctx.tools, { get: (name: string) => (name === 'workflow' ? workflowTool : undefined) })
  const decide = async (agent: FakeAgent, args: unknown) => (await s.setup.runtime.preExecute({ name: 'workflow', arguments: args, agent }, async () => ({ kind: 'allow' }))) as { kind: string; reason?: string }
  assert.deepEqual(await decide(root, { script: 'x', meta: { name: 'w' } }), { kind: 'deny', reason: WORKFLOW_DENY })
  assert.deepEqual(await decide(root, JSON.stringify({ script: 'x', meta: { name: 'w' }, run_in_background: true })), { kind: 'allow' })
  // Without a background option the call goes ahead (it cannot be run any other way).
  Object.assign(root.ctx.tools, { get: () => ({ name: 'workflow', parameters: { script: {} } }) })
  assert.deepEqual(await decide(root, { script: 'x' }), { kind: 'allow' })
  // A child's workflow is not the root's wait.
  const child = await s.child(root, 'c1')
  Object.assign(child.ctx.tools, { get: () => workflowTool })
  assert.deepEqual(await decide(child, { script: 'x' }), { kind: 'allow' })
  assert.doesNotMatch(WORKFLOW_DENY, /claude|anthropic|openai/iu)
})

test("a steer that fails puts the person's message back where it was; no release when the turn no longer runs", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const { inbox, record } = withLoop(s, root)
  Object.assign(root, { steer() { throw new Error('current turn no longer accepts steering') } })
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'w1', name: 'job_output', arguments: JSON.stringify({ job_id: 'job-1', wait: true }) } })
  await flush(1)
  inbox.nextTurn.push(notice('n1'), person('m1'), notice('n2'))
  s.events.emit('agent/inbox/inserted', { agent: root, message: inbox.nextTurn[1] })
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['n1', 'm1', 'n2'], 'the message stays queued at its place')
  assert.deepEqual(inbox.nextStep, [])
  assert.equal(s.setup.runtime.counters.extra.steerReleases ?? 0, 0)
  assert.equal(s.agents.steer.release(root), 0)
  assert.equal(record.cancelled + record.interrupted, 0)
  // A turn that no longer runs is never steered (the queue's Steer action refuses it too).
  const idle = s.setup.fake.makeAgent('idle')
  const loop = withLoop(s, idle)
  Object.assign(idle, { status: 'idle' })
  loop.inbox.nextTurn.push(person('p'))
  assert.equal(s.agents.steer.release(idle), 0)
  assert.deepEqual(loop.inbox.nextTurn.map(message => message.id), ['p'])
  assert.deepEqual(loop.record.steered, [])
})
