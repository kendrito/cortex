// Hand-off review round 3 of A11 (build/notes/A11.md "Hand-off round h3-r1"), on fakes:
//   R3-05  a design approval that opens while the goal is already blocked for a question in the same turn
//   R3-06  the "revised" mark of a task is cleared (a new note, the approval left the body, a run start)
//   R3-07  a gate release that fails for another reason than the limit pauses the run
//   R3-08  a ready task that is itself held is not work that goes on
//   R3-04  the approval view of the loop for the agent tools; R3-03 the child text; R3-14 hostMessage
//   R3-1, R3-2, R3-3, R3-8  (review 6) campaign reminder wording, refactor campaigns, host pauses
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, Approval } from '../../src/contract/index.js'
import { loopApprovalView } from '../../src/host/loop/campaign-link.js'
import {
  BLOCKED_NOT_ASKED, CAMPAIGN_NOT_DONE_NOTICE, designCard, designWaitChildText, designWaitText, finishLoopCard, finishLoopNote, gateLoopCard, waiverCard,
} from '../../src/host/loop/cards.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import { campaignOwnsTasks, campaignRun, DESIGN_WAIT_STEPS, gateLoopNote, pausedFromRecord } from '../../src/host/loop/loop.js'
import { GATE_ATTEMPTS, sourcedNote } from '../../src/host/loop/ports.js'
import { CAMPAIGN_TASKS_LINE, nothingProceeds, reminderState, reminderText } from '../../src/host/loop/state.js'
import { hostMessage } from '../../src/host/loop/wire.js'
import { post, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

const APPROVE = '/api/aidlc/approve'
const CHANGES = '/api/aidlc/request-changes'
const AT = '2026-11-15T10:00:00.000Z'

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}
/** No other task can go on: only the design approval of Task 42 is left. */
const alone = (body: AidlcBody): AidlcBody => ({
  ...body,
  tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task.id !== 42 && task.status !== 'complete' && task.status !== 'abandoned' ? { ...task, status: 'complete' as const } : task)),
})
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const texts = (agent: LoopAgent) => (agent.steered as { text?: string }[]).map(entry => entry.text)
const extra = (s: LoopSetup, name: string): number => s.loop.host.counters.extra[name] ?? 0
function approvalOf(s: LoopSetup, agent: LoopAgent, id: string): Approval {
  const found = s.setup.runtime.body(agent.session)?.approvals.find(entry => entry.id === id)
  assert.ok(found !== undefined, `approval ${id} is open`)
  return found
}
function steps(s: LoopSetup, agent: LoopAgent, count: number, from = 0): void {
  for (let i = 0; i < count; i++) s.commit(agent.session, { type: 'tool/call', data: { turn: 1, step: from + i, callId: `step-${String(from + i)}`, name: 'read_file', arguments: '{}' } })
}

// ---- R3-05 ----------------------------------------------------------------------------------------

test('R3-05: a design approval that opens while the goal is blocked for a question in the same turn: after the answer one notice, no delegation, and the turn is stopped after 20 steps', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const cancelled: unknown[][] = []
  ;(agent as unknown as { cancel(...args: unknown[]): void }).cancel = (...args: unknown[]) => { cancelled.push(args) }
  agent.status = 'running'
  const design = approvalOf(s, agent, 'design:42')
  // The approval is not in the body yet; the root asks a question in its running turn.
  await withBody(s, agent, body => ({ ...body, approvals: body.approvals.filter(entry => entry.kind !== 'design') }))
  s.questions.set('s1', [{ callId: 'call-9', question: 'Should service accounts share the limit?', detail: null, options: ['Yes', 'No'] }])
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-9', name: 'ask_user_question', arguments: '{}' } })
  await s.settle()
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK, 'blocked for the question')
  assert.equal(s.loop.memoryOf('s1').gateInTurn, true)
  // The body arrives with the design approval and nothing else to do: the question is still open, nothing is told.
  await withBody(s, agent, body => alone({ ...body, approvals: [...body.approvals, design] }))
  const want = designWaitText(42)
  assert.equal(texts(agent).filter(text => text === want).length, 0, 'no notice while the question is open')
  assert.equal(s.loop.memoryOf('s1').designWait, null)
  // The person answers: the goal is still blocked, the turn goes on. It is told once, bounded and may not delegate.
  s.questions.set('s1', [])
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'Yes' }], source: { kind: 'user-question-reply', callId: 'call-9', outcome: 'answered' } } })
  await s.settle()
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.deepEqual(texts(agent).filter(text => text === want), [want], 'one notice')
  assert.equal(extra(s, 'designWaitNotices'), 1)
  assert.notEqual(s.loop.memoryOf('s1').designWait, null)
  assert.deepEqual(s.loop.askGuard({ name: 'subagent', agent, governing: agent.session }), { deny: want })
  steps(s, agent, DESIGN_WAIT_STEPS + 1, 10)
  await s.settle()
  assert.equal(cancelled.length, 1, 'the host stops the turn')
  assert.equal(extra(s, 'designWaitStops'), 1)
  // The turn end clears the mark: a later reconcile of an idle root tells nothing.
  agent.status = 'idle'
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await s.settle()
  assert.equal(s.loop.memoryOf('s1').gateInTurn, false)
})

// ---- R3-06 ----------------------------------------------------------------------------------------

test('R3-06: revised, approved, and the approval of the same task opens again: the plain card', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approvalOf(s, agent, 'design:42')
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Split the writer.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  await withBody(s, agent, body => ({ ...alone(body), approvals: body.approvals.filter(entry => entry.id === 'design:42') }))
  // The turn the note started rewrote the document.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-edit', name: 'edit', arguments: JSON.stringify({ file_path: 'docs/design/hld/export.md', old_string: 'a', new_string: 'b' }) } })
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(nowCard(s, agent)?.title, 'The revised design for Task 42 is ready for your approval')
  assert.equal(s.loop.memoryOf('s1').revised.has(42), true)
  // A second note clears the mark until that revision ends.
  s.loop.noteRevising(agent.session, approvalOf(s, agent, 'design:42'), false)
  assert.equal(s.loop.memoryOf('s1').revised.has(42), false)
  s.loop.endRevisingFor(agent.session, 'design:42')
  s.loop.memoryOf('s1').revised.add(42)
  // The approval leaves the body (the person approved), then opens again later (the design went stale).
  const kept = approvalOf(s, agent, 'design:42')
  await withBody(s, agent, body => ({ ...body, approvals: [] }))
  assert.equal(s.loop.memoryOf('s1').revised.has(42), false, 'cleared when the approval left the body')
  await withBody(s, agent, body => ({ ...body, approvals: [kept] }))
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'approval')
  assert.equal(card?.title, 'The design for Task 42 is ready for your approval')
  assert.doesNotMatch(card?.detail ?? '', /revised the design/u)
})

// ---- R3-07 ----------------------------------------------------------------------------------------

test('R3-07: a gate release whose resume fails for another reason than the limit pauses the run with the reason; no running record over a blocked goal', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  await withBody(s, agent, alone)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  const real = s.loop.goal.resume.bind(s.loop.goal)
  s.loop.goal.resume = () => ({ ok: false, code: "error", message: "The goal service refused the resume." })
  // Every approval is gone: the gate would be released.
  await withBody(s, agent, body => ({ ...body, approvals: [] }))
  s.loop.goal.resume = real
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'the goal is still blocked')
  const memory = s.loop.memoryOf('s1')
  assert.notEqual(memory.paused, null, 'the run is paused')
  assert.match(String(memory.paused?.error), /The goal service refused the resume\./u)
  assert.equal(s.setup.runtime.liveOf(agent.session).run?.state, 'paused')
})

// ---- R3-08 ----------------------------------------------------------------------------------------

test('R3-08: a ready task that is itself held by an approval is not work that goes on', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const body = s.setup.runtime.body(agent.session)!
  const design = approvalOf(s, agent, 'design:42')
  // Task 42 is the only ready task, still listed pending, and its design approval holds it.
  const only: AidlcBody = {
    ...body,
    tasks: body.tasks!.map(task => (task.id === 42 ? { ...task, status: 'pending' as const, deps_complete: true } : task.status === 'pending' ? { ...task, deps_complete: false } : task.status === 'complete' || task.status === 'abandoned' ? task : { ...task, status: 'complete' as const })),
    approvals: [design],
  }
  assert.equal(nothingProceeds(only, [design]), true, 'the held task is the only ready one')
  assert.equal(nothingProceeds(only, []), false, 'not held: it can go on')
  // Another ready task that no approval holds is work that goes on.
  const other = only.tasks!.find(task => task.id !== 42 && task.status === 'pending')
  if (other !== undefined) {
    const two: AidlcBody = { ...only, tasks: only.tasks!.map(task => (task.id === other.id ? { ...task, deps_complete: true } : task)) }
    assert.equal(nothingProceeds(two, [design]), false)
  }
})

// ---- R3-04 link, R3-03 text, R3-14 ------------------------------------------------------------------

test('R3-04: the approval view of the loop: what is held for a person and what is being revised; null with no loop or no open run', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  assert.equal(loopApprovalView({}, agent.session), null, 'no loop registered for that host')
  const view = loopApprovalView(s.loop.host, agent.session)
  assert.ok(view !== null)
  assert.ok(view.held.some(entry => entry.id === 'design:42'))
  assert.deepEqual(view.revising, [])
  // Being revised from a note: not held, listed as revising.
  const design = approvalOf(s, agent, 'design:42')
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Split the writer.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  const revising = loopApprovalView(s.loop.host, agent.session)
  assert.deepEqual(revising?.revising, ['design:42'])
  assert.equal(revising?.held.some(entry => entry.id === 'design:42'), false)
  s.loop.endRevisingFor(agent.session, 'design:42')
  // Approved a moment ago: the body may still list it, the view does not hold it.
  const fresh = approvalOf(s, agent, 'design:42')
  const approve = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: fresh.nonce })
  assert.equal(approve.status, 200, JSON.stringify(approve.json))
  const after = loopApprovalView(s.loop.host, agent.session)
  assert.equal(after?.held.some(entry => entry.id === 'design:42') ?? false, false)
  // A session the loop has no memory of.
  assert.equal(loopApprovalView(s.loop.host, { id: 'unknown', header: {} } as unknown as LoopAgent['session']), null)
})

test('R3-03: the design wait as a child agent is told it: stop, report, start no other task', () => {
  assert.equal(designWaitChildText(7), 'The design of Task 7 waits for the person, who approves it in the AIDLC pane. You cannot approve it. Stop work on Task 7 now: write no code or tests for it, do not ask about it, do not run or show review commands and do not start another task. End with a short report that says Task 7 waits for the design approval.')
  assert.doesNotMatch(designWaitChildText(7), /Go on with/u)
})

test('R3-14: hostMessage builds the three shapes; only the words of the person are a user message', () => {
  const made: { content: { type: 'text'; text: string }[]; source: { kind: string; form?: string; summary?: string; sections?: { name: string; text: string }[] } }[] = []
  const create = (message: (typeof made)[number]): unknown => { made.push(message); return message }
  hostMessage(create, { kind: 'reminder', text: 'Phase: Planning.' })
  hostMessage(create, { kind: 'notice', text: 'End your turn.', summary: 's'.repeat(200) })
  hostMessage(create, { kind: 'person', text: 'Split the writer.' })
  assert.deepEqual(made[0], { content: [{ type: 'text', text: '<aidlc_state>\nPhase: Planning.\n</aidlc_state>' }], source: { kind: 'aidlc', form: 'snapshot', sections: [{ name: 'aidlc:resume', text: 'Phase: Planning.' }] } })
  assert.equal(made[1]?.source.kind, 'aidlc')
  assert.equal(made[1]?.source.form, 'notice')
  assert.ok((made[1]?.source.summary ?? '').length <= 120)
  assert.deepEqual(made[2], { content: [{ type: 'text', text: 'Split the writer.' }], source: { kind: 'user' } })
})

// ---- R3-09: the attempt count -----------------------------------------------------------------------

test('R3-09: the gate-loop and finish-loop texts name the attempt count of the loop; the stored notes keep their words', () => {
  assert.equal(GATE_ATTEMPTS, 3)
  assert.equal(gateLoopCard(AT, 7, 'validation', null).title, `Validation failed ${String(GATE_ATTEMPTS)} times on Task 7`)
  assert.equal(finishLoopCard(AT, 'validation', null, false).title, `Validation failed ${String(GATE_ATTEMPTS)} times in the full check`)
  assert.equal(finishLoopNote('validation', false), 'Validation failed 3 times in the full check')
  assert.equal(gateLoopNote('validation', 7), 'Validation failed 3 times on Task 7')
})

// ---- review 6: R3-1, R3-2, R3-3, R3-8 ---------------------------------------------------------------

test('R3-1: the campaign reminder line and the not-done notice forbid no close the Campaign line asks for', () => {
  assert.equal(CAMPAIGN_TASKS_LINE, 'Tasks: the module tasks belong to the campaign. Do not start, do or delegate one yourself. Close one only when the Campaign line below asks you to; that line says what is yours to do.')
  assert.doesNotMatch(CAMPAIGN_TASKS_LINE, /or close one yourself/u)
  const notice = CAMPAIGN_NOT_DONE_NOTICE.split('\n')
  assert.equal(notice[1], 'Do not complete the goal and do not close the plan. Close a module task only when the Campaign line of the state reminder asks you to; the engine finishes the campaign when every unit is verified or parked and the whole program was checked.')
  assert.match(CAMPAIGN_NOT_DONE_NOTICE, /only when the Campaign line/u)
  assert.doesNotMatch(CAMPAIGN_NOT_DONE_NOTICE, /do not close module tasks/u)
})

test('R3-2: a refactor campaign (run kind general, a campaign id) is a campaign run: its reminder names no next task', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const body = s.setup.runtime.body(agent.session)!
  const run = { id: 'camp-1', kind: 'general' as const, state: 'running' as const, phase: null, started_at: AT, ended_at: null, retries: 0 }
  const withStage = (stage: string): AidlcBody => ({ ...body, approvals: [], campaign: { stage } } as unknown as AidlcBody)
  assert.equal(campaignRun(run), true)
  assert.equal(campaignRun({ ...run, id: 'run-1' }), false)
  assert.equal(campaignRun({ ...run, id: 'run-1', kind: 'translation' }), true)
  for (const stage of ['inventory', 'design', 'running', 'integrating', 'paused']) assert.equal(campaignOwnsTasks(run, withStage(stage)), true, stage)
  for (const stage of ['done', 'cancelled']) assert.equal(campaignOwnsTasks(run, withStage(stage)), false, stage)
  assert.equal(campaignOwnsTasks({ ...run, id: 'run-1' }, withStage('running')), false, 'an ordinary general run')
  const text = reminderText(reminderState(withStage('running'), undefined, campaignOwnsTasks(run, withStage('running'))))
  assert.ok(text.split('\n').includes(CAMPAIGN_TASKS_LINE), text)
  assert.doesNotMatch(text, /Next ready task/u)
})

test('R3-3: the cards of a refactor campaign never say translation', () => {
  const approval = { id: 'campaign-design:camp-1', kind: 'design', task: null, run: null, node: null, question: null, nonce: 'n' } as unknown as Approval
  assert.equal(designCard(AT, approval, null, false, { campaign: true }).detail, 'Translation starts once you approve the campaign design.')
  assert.equal(designCard(AT, approval, null, false, { campaign: true, refactor: true }).detail, 'The refactor starts once you approve the campaign design.')
  const waiver = { ...approval, id: 'gval-waiver:camp-1' } as Approval
  assert.equal(waiverCard(AT, waiver, 'the whole build fails').title, 'The final check of the translated code does not pass yet')
  assert.equal(waiverCard(AT, waiver, 'the whole build fails', true).title, 'The final check of the refactored code does not pass yet')
  assert.equal(waiverCard(AT, waiver, 'G-VAL does not pass: 1 unit parked.', true).title, 'The evidence does not pass G-VAL yet')
})

test('R3-8: a pause the host made after a completed goal asks nothing: the card never ends "Answer in the chat", also after a restart', () => {
  for (const said of [
    'The orchestrator marked the goal complete, but Validation on Task 7 does not pass.',
    'The orchestrator marked the goal complete, but the plan still has open tasks.',
    'The orchestrator marked the goal complete, but the plan file aidlc/plans/p.md is still active. Move it to aidlc/plans/done/p.md and set its Status to complete.',
    'The orchestrator marked the goal complete 3 times while the campaign still has units to translate or check.',
  ]) {
    const back = pausedFromRecord(sourcedNote('blocker', said), undefined, null, AT, 512)
    assert.equal(back.reason, 'blocked', said)
    assert.ok(back.card?.detail.endsWith(BLOCKED_NOT_ASKED), back.card?.detail)
    assert.doesNotMatch(back.card?.detail ?? '', /Answer in the chat|then resume\. .*then resume\./u)
  }
  // The words of the orchestrator itself keep the answer tail.
  const own = pausedFromRecord(sourcedNote('blocker', 'I need the database password.'), undefined, null, AT, 512)
  assert.equal(own.card?.detail, 'I need the database password. Answer in the chat, then resume.')
})
