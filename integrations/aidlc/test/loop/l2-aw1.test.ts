// Live L2 fix round of A11 (build/reports/L2-aw1.md):
//   1 (model-not-handled) a root turn that is running when the goal is blocked for a kit design approval is told
//     once to end its turn, and a question of the root about the approval is refused with the same text
//   2 (product) an open design approval keeps the Now card, with Approve design, while a question is open too
//   3 (product) the design card of a general run with a plan names the task and never says "Planning starts"
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody } from '../../src/contract/index.js'
import { ALSO_ASKED, designWaitText } from '../../src/host/loop/cards.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import { setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}
/** No other task can go on: only the design approval of Task 42 is left (no task is ready, and no other task is in progress or in review). */
const alone = (body: AidlcBody): AidlcBody => ({
  ...body,
  tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task.id !== 42 && task.status !== 'complete' && task.status !== 'abandoned' ? { ...task, status: 'complete' as const } : task)),
})
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const texts = (agent: LoopAgent) => (agent.steered as { text?: string }[]).map(entry => entry.text)
const ASK = JSON.stringify({ questions: [{ question: 'Should I wait for the design approval?', options: [{ label: 'Yes' }, { label: 'Explain the commands' }] }] })

test('a block for a design approval inside a running root turn steers exactly one notice; a question of the root is then refused and opens nothing (L2-aw1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  agent.status = 'running'
  assert.equal(s.loop.askGuard({ name: 'ask_user_question', agent, governing: agent.session }), undefined, 'another task is ready: a question may be asked')
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  const want = designWaitText(42)
  assert.deepEqual(texts(agent).filter(text => text === want), [want], 'one notice')
  // A later reconcile, and the same block again after a resume, tell nothing more.
  await withBody(s, agent, body => body)
  s.loop.ownGoal(() => s.loop.goal.resume(agent, s.loop.limitOf('s1')))
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(texts(agent).filter(text => text === want).length, 1)
  // The question call: refused by the guard with the same text, and the call opens no question.
  assert.deepEqual(s.loop.askGuard({ name: 'ask_user_question', agent, governing: agent.session }), { deny: want })
  assert.equal(s.loop.askGuard({ name: 'read', agent, governing: agent.session }), undefined)
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 3, callId: 'call-q', name: 'ask_user_question', arguments: ASK } })
  await s.settle()
  const memory = s.loop.memoryOf('s1')
  assert.deepEqual(memory.questions, [])
  assert.equal(memory.asked.size, 0)
  assert.equal(nowCard(s, agent)?.kind, 'approval')
  assert.equal(nowCard(s, agent)?.actions[0]?.id, 'approve')
})

test('a block for a design approval while the root is idle steers nothing (L2-aw1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(texts(agent).filter(text => text === designWaitText(42)).length, 0)
})

test('an open design approval keeps the Now card with Approve design while a question of the orchestrator is open; the question card comes back when the approval closes (L2-aw1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  s.questions.set('s1', [{ callId: 'call-9', question: 'Should service accounts share the limit?', detail: null, options: ['Yes', 'No'] }])
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-9', name: 'ask_user_question', arguments: '{}' } })
  await s.settle()
  assert.equal(s.loop.memoryOf('s1').questions.length, 1)
  const body = s.setup.runtime.body(agent.session)!
  assert.ok(body.approvals.some(entry => entry.id === 'question:call-9'), 'the question is still an approval of the body')
  assert.equal(body.now?.kind, 'approval')
  assert.equal(body.now?.actions[0]?.id, 'approve')
  assert.ok(body.now?.actions.some(action => action.approval === 'design:42'))
  assert.ok(body.now?.detail.endsWith(ALSO_ASKED), body.now?.detail)
  await withBody(s, agent, current => ({ ...current, approvals: current.approvals.filter(entry => entry.kind !== 'design' && entry.kind !== 'checkpoint') }))
  assert.equal(nowCard(s, agent)?.kind, 'question')
  assert.equal(nowCard(s, agent)?.actions[0]?.id, 'answer')
})

test('the design card of a general run whose plan has tasks names the task; it says the rest goes on only when another task is ready (L2-aw1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const ready = nowCard(s, agent)!
  assert.equal(ready.title, 'The design for Task 42 is ready for your approval')
  assert.match(ready.detail, /^Work on Task 42 starts once you approve\..*the rest of the run goes on meanwhile\.$/u)
  await withBody(s, agent, alone)
  const only = nowCard(s, agent)!
  assert.equal(only.title, 'The design for Task 42 is ready for your approval')
  assert.match(only.detail, /^Work on Task 42 starts once you approve\..*nothing is built before your approval\.$/u)
  assert.doesNotMatch(only.detail, /Planning starts|goes on meanwhile/u)
})
