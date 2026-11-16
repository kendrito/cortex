// Hand-off review round 2 of A11 (build/notes/A11.md "Hand-off round h2-r1"), on fakes:
//   R2-04  a goal blocked for a human gate is released when work can go on beside what is still open
//   R2-03  a root told to wait for a design approval may not delegate; a message of the person allows it again
//   R2-06  the "revised" card only when the revision turn wrote something
//   R2-07  a note that cannot be sent ends the revision and says so on the card
//   R2-08  a design approval that closed and opens again gets its notice again
//   R2-13  an aidlc_task_write id given as a string of digits is read as the id
//   R2-14  every work tool name is a tool Cortex has
//   R2-15  the planning check runs again after a recorded approval
//   R2-4   the review key guard rule
//   R2-1, R2-18  the reminder of a campaign run, and the cap by lines
//   R2-3, R2-5, R2-8, R2-14  card copy
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, Approval } from '../../src/contract/index.js'
import { DELEGATION_TOOLS } from '../../src/host/agents/team.js'
import { mapToolCall } from '../../src/host/guards.js'
import type { GuardCall, GuardPayload } from '../../src/host/internal.js'
import {
  BLOCKED_NOT_ASKED, blockedCard, campaignHeldLine, designWaitOthersText, designWaitText, finishLoopCard, FINISH_PERSON_ASK, NOTE_NOT_SENT, permissionTitle, TRANSCRIPT, waiverCard,
} from '../../src/host/loop/cards.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import { DENY_CREDENTIALS, DENY_REVIEW_KEY, loopGuardRule } from '../../src/host/loop/guards.js'
import { campaignOwnsTasks, FILE_WRITE_TOOLS, HEAL_PER_HOUR, TASK_WRITE_TOOLS, WORK_DELEGATION_TOOLS, WORK_TOOLS, writtenTaskId } from '../../src/host/loop/loop.js'
import { sentence, SHELL_TOOLS } from '../../src/host/loop/ports.js'
import type { PermissionAsk } from '../../src/host/loop/ports.js'
import { CAMPAIGN_DETAILS_LINE, CAMPAIGN_TASKS_LINE, capReminder, DETAILS_LINE, FINDING_SHORT, REMINDER_CHARS, reminderState, reminderText } from '../../src/host/loop/state.js'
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

// ---- R2-04 ----------------------------------------------------------------------------------------

test('R2-04: with two design approvals open the goal is blocked; when one is approved and its task goes on, the goal is released while the other stays open', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const other = s.setup.runtime.body(agent.session)!.tasks!.find(task => task.id !== 42)!.id
  const both = (body: AidlcBody): AidlcBody => {
    const design = body.approvals.find(entry => entry.id === 'design:42')!
    return {
      ...body,
      approvals: [design, { ...design, id: `design:${String(other)}`, task: other }],
      tasks: body.tasks!.map(task => (task.id === 42 ? task : task.id === other ? { ...task, status: 'pending' as const, deps_complete: false } : { ...task, status: 'complete' as const })),
    }
  }
  await withBody(s, agent, both)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK, 'nothing can go on: blocked for the gate')
  // The person approves the second design: its task is in progress, the first approval is still open.
  await withBody(s, agent, body => ({
    ...body,
    approvals: body.approvals.filter(entry => entry.id === 'design:42'),
    tasks: body.tasks!.map(task => (task.id === other ? { ...task, status: 'in_progress' as const, deps_complete: true } : task)),
  }))
  assert.equal(s.goals.get(agent)?.phase, 'active', 'the goal is released: work can go on')
  assert.equal(extra(s, 'gateReleasedForWork'), 1)
  assert.equal(nowCard(s, agent)?.kind, 'approval', 'the open approval keeps its card')
  // The same state again releases nothing more, and blocks nothing.
  await withBody(s, agent, body => body)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(extra(s, 'gateReleasedForWork'), 1)
})

test('R2-04: a question answered beside an open design approval, with another task that can go on, releases the goal', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  s.questions.set('s1', [{ callId: 'call-9', question: 'Should service accounts share the limit?', detail: null, options: ['Yes', 'No'] }])
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-9', name: 'ask_user_question', arguments: '{}' } })
  await s.settle()
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK, 'the question holds the turn: blocked')
  s.questions.set('s1', [])
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'Yes' }], source: { kind: 'user-question-reply', callId: 'call-9', outcome: 'answered' } } })
  await s.settle()
  assert.ok(s.setup.runtime.body(agent.session)!.approvals.some(entry => entry.id === 'design:42'), 'the design approval is still open')
  assert.equal(s.goals.get(agent)?.phase, 'active', 'the goal is released: another task can go on')
  assert.equal(extra(s, 'gateReleasedForWork'), 1)
})

// ---- R2-03 ----------------------------------------------------------------------------------------

test('R2-03: a root told to wait for a design approval may not delegate; a child and other tools are not touched; a message of the person allows it again', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  agent.status = 'running'
  for (const name of WORK_DELEGATION_TOOLS) assert.equal(s.loop.askGuard({ name, agent, governing: agent.session }), undefined, `${name} before the wait`)
  await withBody(s, agent, alone)
  assert.notEqual(s.loop.memoryOf('s1').designWait, null)
  const want = designWaitText(42)
  for (const name of WORK_DELEGATION_TOOLS) assert.deepEqual(s.loop.askGuard({ name, agent, governing: agent.session }), { deny: want }, name)
  assert.equal(extra(s, 'designWaitDelegationsRefused'), WORK_DELEGATION_TOOLS.size)
  assert.equal(extra(s, 'designWaitAsksRefused'), 0)
  assert.equal(s.loop.askGuard({ name: 'read', agent, governing: agent.session }), undefined)
  assert.equal(s.loop.askGuard({ name: 'edit', agent, governing: agent.session }), undefined)
  // A call of another agent (its governing root is this session): not the root itself.
  const child = { ...agent, session: { ...agent.session, id: 'child-1' } } as unknown as LoopAgent
  assert.equal(s.loop.askGuard({ name: 'subagent', agent: child, governing: agent.session }), undefined)
  // The person writes: the turn they start may delegate again (the question about the approval stays refused).
  s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'Let the planner draft the other design meanwhile.' }], source: { kind: 'user' } } })
  await s.settle()
  assert.equal(s.loop.memoryOf('s1').designWait, null)
  assert.equal(s.loop.askGuard({ name: 'subagent', agent, governing: agent.session }), undefined)
})

// ---- R2-06, R2-07 ---------------------------------------------------------------------------------

test('R2-06: a revision turn that wrote nothing brings the ordinary approval card back, not the "revised" one', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approvalOf(s, agent, 'design:42')
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Split the writer.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  // Only the design approval of Task 42 is open.
  await withBody(s, agent, body => ({ ...alone(body), approvals: body.approvals.filter(entry => entry.id === 'design:42') }))
  assert.equal(nowCard(s, agent)?.title, 'Revising the design from your note')
  // The turn the note started only read and answered: no work-creating call.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-read', name: 'read', arguments: JSON.stringify({ file_path: 'docs/design/hld/export.md' }) } })
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'approval')
  assert.equal(card?.title, 'The design for Task 42 is ready for your approval')
  assert.doesNotMatch(card?.detail ?? '', /revised the design/u)
  assert.equal(s.loop.memoryOf('s1').revised.has(42), false)
})

test('R2-07: a note that cannot be sent to the orchestrator: the route answers ok, the revision ends and the card says to write the note in the chat', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  ;(agent as unknown as { followup(message: unknown): void }).followup = () => { throw new Error('the queue is closed') }
  const design = approvalOf(s, agent, 'design:42')
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Split the writer.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  assert.equal(s.loop.isRevising('s1', 'design:42'), false)
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'approval')
  assert.equal(card?.detail, NOTE_NOT_SENT)
  assert.equal(NOTE_NOT_SENT, 'Your note was recorded, but it could not be sent to the orchestrator. Write it in the chat.')
  // Approve is on offer again (never 409 revising with nothing that ends it).
  const fresh = approvalOf(s, agent, 'design:42')
  const approve = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: fresh.nonce })
  assert.notEqual((approve.json as { code?: string }).code, 'revising')
  assert.equal(approve.status, 200, JSON.stringify(approve.json))
})

// ---- R2-08 ----------------------------------------------------------------------------------------

test('R2-08: a design approval that closed with nothing else open and opens again gets its notice again', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  agent.status = 'running'
  const waiting = await withBody(s, agent, alone)
  const want = designWaitText(42)
  assert.equal(texts(agent).filter(text => text === want).length, 1)
  // The approval closes and nothing else is open.
  await withBody(s, agent, body => ({ ...body, approvals: [] }))
  assert.equal(s.loop.memoryOf('s1').designWaitTold.size, 0)
  assert.notEqual(s.goals.get(agent)?.phase, 'blocked')
  // The same approval opens again (the design was changed and needs a new approval).
  await withBody(s, agent, () => structuredClone(waiting))
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.equal(texts(agent).filter(text => text === want).length, 2)
})

// ---- R2-13, R2-14 ---------------------------------------------------------------------------------

test('R2-13: the task id of a task write is read from a number or a string of digits, as the tool takes it', () => {
  assert.equal(writtenTaskId(48), 48)
  assert.equal(writtenTaskId('48'), 48)
  assert.equal(writtenTaskId(' 48 '), 48)
  for (const bad of [undefined, null, '', 'task-48', '4.8', 0, -3, 4.5, '0', {}, '1234567']) assert.equal(writtenTaskId(bad), null, JSON.stringify(bad))
})

test('R2-14: every work tool is a tool the guard maps, a task write tool or a named delegation tool; no name of another harness', () => {
  const args = { command: 'echo x', file_path: 'C:/w/a.ts', path: 'C:/w/a.ts', input: '*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch' }
  for (const name of WORK_TOOLS) {
    const mapped = mapToolCall(name, args, 'C:/w', 'C:/w').length > 0
    assert.ok(mapped || TASK_WRITE_TOOLS.has(name) || WORK_DELEGATION_TOOLS.has(name), name)
  }
  for (const name of [...SHELL_TOOLS, ...FILE_WRITE_TOOLS]) assert.ok(mapToolCall(name, args, 'C:/w', 'C:/w').length > 0, `${name} is a tool the guard knows`)
  for (const name of SHELL_TOOLS) assert.ok(mapToolCall(name, args, 'C:/w', 'C:/w').every(payload => payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell'), name)
  for (const name of DELEGATION_TOOLS) assert.ok(WORK_DELEGATION_TOOLS.has(name), `${name}: the team delegation tools are work delegations`)
  for (const dead of ['write_file', 'create', 'multi_edit', 'str_replace', 'powershell', 'shell']) assert.equal(WORK_TOOLS.has(dead), false, dead)
})

// ---- R2-15 ----------------------------------------------------------------------------------------

test('R2-15: after a recorded approval the planning check runs again, not awaited by the route', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const checks: (string | undefined)[] = []
  s.setup.runtime.check = async (_root: string, gate?: string) => { checks.push(gate) }
  const design = approvalOf(s, agent, 'design:42')
  const answer = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  assert.ok(checks.includes('planning'), JSON.stringify(checks))
  // A check that fails never fails the route.
  const t = await setupLoop()
  const second = await t.root()
  t.setup.runtime.check = async () => { throw new Error('the kit is busy') }
  const again = await post(t, APPROVE, { session: 's1', approval: 'design:42', nonce: approvalOf(t, second, 'design:42').nonce })
  assert.equal(again.status, 200, JSON.stringify(again.json))
  await t.settle()
})

// ---- R2-4: the review key ---------------------------------------------------------------------------

function call(over: Partial<GuardCall> & { name: string; arguments: unknown }): GuardCall {
  const shell = over.name === 'bash' || over.name === 'pwsh'
  const command = shell ? String((over.arguments as { command?: unknown }).command ?? '') : ''
  const payloads: GuardPayload[] = shell ? [{ tool_name: over.name === 'pwsh' ? 'PowerShell' : 'Bash', tool_input: { command } }] : []
  return {
    agent: { id: 'a', session: { id: 's', header: {} }, ctx: {}, inject() {}, steer() {} }, governing: { id: 's', header: {} }, cwd: 'C:/w', root: 'C:/w',
    payloads, text: command, writes: [], reads: [], ...over,
  } as GuardCall
}

test('R2-4: the review key is never read or changed by an agent (path, shell text in any spelling, the variable name); review records stay readable', () => {
  const deny = { deny: DENY_REVIEW_KEY }
  assert.equal(DENY_REVIEW_KEY, 'The Cortex review key is never read or changed by an agent. A review is recorded by a person. Say in one sentence what waits for a review and end your turn.')
  const key = 'C:/Users/me/.cortex/aidlc/review.key'
  // A path read and a path write.
  assert.deepEqual(loopGuardRule(call({ name: 'read', arguments: { file_path: key }, reads: [key] })), deny)
  assert.deepEqual(loopGuardRule(call({ name: 'read', arguments: { file_path: 'C:\\Users\\me\\.cortex\\AIDLC\\Review.Key' }, reads: ['C:\\Users\\me\\.cortex\\AIDLC\\Review.Key'] })), deny)
  assert.deepEqual(loopGuardRule(call({ name: 'write', arguments: { file_path: key, content: 'x' }, writes: [key] })), deny)
  assert.deepEqual(loopGuardRule(call({ name: 'grep', arguments: { pattern: '.', path: key } })), deny)
  // Shell text: type, cat, Get-Content, with quotes and mixed case.
  for (const command of [
    'cat ~/.cortex/aidlc/review.key',
    'type %CORTEX_HOME%\\aidlc\\review.key',
    'type "C:\\Users\\me\\.cortex\\AIDLC\\Review.Key"',
    "cat '/home/me/.cortex/aidlc/review.key'",
    'c""at ~/.cortex/aidlc/"review".key',
    'Get-Content -Raw "$env:CORTEX_HOME\\aidlc\\review.key"',
    'GET-CONTENT $env:USERPROFILE/.cortex/Aidlc/REVIEW.KEY',
  ]) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), deny, command)
    assert.deepEqual(loopGuardRule(call({ name: 'pwsh', arguments: { command } })), deny, command)
  }
  // R3-4: a path with backslashes that only the reads of the call carry.
  assert.deepEqual(loopGuardRule(call({ name: 'read', arguments: {}, reads: ['C:\\Users\\me\\.cortex\\aidlc\\review.key'] })), deny)
  // R3-5: the bare file name and a wildcard in shell text.
  for (const command of ['cd ~/.cortex/aidlc && cat review.key', 'Set-Location $env:CORTEX_HOME\\aidlc; Get-Content review.key', 'cat ~/.cortex/aidlc/*.key']) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), deny, command)
    assert.deepEqual(loopGuardRule(call({ name: 'pwsh', arguments: { command } })), deny, command)
  }
  // A file tool on another review.key (a project file) passes: file paths keep the anchored pattern.
  assert.equal(loopGuardRule(call({ name: 'read', arguments: { file_path: 'keys/review.key' }, reads: ['keys/review.key'] })), undefined)
  // The variable the kit gets the key in.
  for (const command of ['echo $AIDLC_REVIEW_KEY', 'echo %AIDLC_REVIEW_KEY%', 'Write-Output $env:AIDLC_REVIEW_KEY', 'printenv aidlc_review_key', 'python -c "import os; print(os.environ.get(\"AIDLC_REVIEW_KEY\"))"']) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), deny, command)
  }
  // Review records and ordinary files are not touched.
  const record = 'C:/w/aidlc/reviews/review-12-design.md'
  assert.equal(loopGuardRule(call({ name: 'read', arguments: { file_path: record }, reads: [record] })), undefined)
  assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command: 'cat aidlc/reviews/review-12-design.md' } })), undefined)
  assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command: 'ls aidlc/reviews' } })), undefined)
  // What a file tool writes is not matched: a document may name the key file.
  const doc = 'C:/w/docs/security.md'
  assert.equal(loopGuardRule(call({ name: 'write', arguments: { file_path: doc, content: 'The key is in aidlc/review.key (AIDLC_REVIEW_KEY).' }, writes: [doc] })), undefined)
  // The credentials denial names the next step.
  assert.match(DENY_CREDENTIALS, / Do not try another way to read it; go on without it\.$/u)
})

// ---- R2-1, R2-18: the reminder ---------------------------------------------------------------------

test('R2-1: the reminder of a campaign run names no next task and no "carry on"; the flag is part of the key', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const body = s.setup.runtime.body(agent.session)!
  const noApproval: AidlcBody = { ...body, approvals: [] }
  const general = reminderState(noApproval)
  const campaign = reminderState(noApproval, undefined, true)
  assert.equal(general.campaign, false)
  assert.equal(campaign.campaign, true)
  assert.notEqual(JSON.stringify(general), JSON.stringify(campaign), 'the flag is in the reminder key')
  const text = reminderText(campaign)
  const lines = text.split('\n')
  assert.ok(lines.includes(CAMPAIGN_TASKS_LINE), text)
  assert.equal(CAMPAIGN_TASKS_LINE, 'Tasks: the module tasks belong to the campaign. Do not start, do or delegate one yourself. Close one only when the Campaign line below asks you to; that line says what is yours to do.')
  assert.equal(lines.at(-1), 'Read details with campaign_status.')
  assert.equal(lines.at(-1), CAMPAIGN_DETAILS_LINE)
  assert.doesNotMatch(text, /Next ready task|Tasks: none yet|carry on with the tasks in progress|aidlc_task\b/u)
  // Every "no next task" reason of a general run is replaced too.
  const empty = reminderText(reminderState({ ...noApproval, tasks: [] }, undefined, true))
  assert.doesNotMatch(empty, /Tasks: none yet|write the requirements and the plan/u)
  const working = reminderText(reminderState({ ...noApproval, tasks: noApproval.tasks!.map(task => ({ ...task, status: task.status === 'pending' ? 'in_progress' as const : task.status })) }, undefined, true))
  assert.doesNotMatch(working, /carry on with the tasks in progress/u)
  // The general run keeps its lines.
  assert.match(reminderText(general), /Next ready task: /u)
  assert.equal(reminderText(general).split('\n').at(-1), DETAILS_LINE)
  // When the run is a campaign's: a translation run with a campaign block that is not over.
  const run = { id: 'camp-1', kind: 'translation' as const, state: 'running' as const, phase: null, started_at: AT, ended_at: null, retries: 0 }
  const withStage = (stage: string): AidlcBody => ({ ...body, campaign: { stage } } as unknown as AidlcBody)
  for (const stage of ['inventory', 'design', 'running', 'integrating', 'paused']) assert.equal(campaignOwnsTasks(run, withStage(stage)), true, stage)
  for (const stage of ['done', 'cancelled']) assert.equal(campaignOwnsTasks(run, withStage(stage)), false, stage)
  assert.equal(campaignOwnsTasks(run, { ...body, campaign: null }), false)
  assert.equal(campaignOwnsTasks({ ...run, id: 'run-1', kind: 'general' }, withStage('running')), false)
  assert.equal(campaignOwnsTasks(null, withStage('running')), false)
})

test('R2-18: the reminder is capped by lines: the details line goes first, then the finding is cut, and the last line is never cut', () => {
  const finding = 'the export writer '.padEnd(220, 'f')
  assert.equal(finding.length, 220)
  const tail = ' Do not translate a unit yourself; wait for the engine.'
  const campaign = `${'Campaign: '.padEnd(400 - tail.length, 'c')}${tail}`
  assert.equal(campaign.length, 400)
  const head = ['Phase: Implementation.', 'Next ready task: Task 8, Write the Parquet part.', `Failing gate: Validation on Task 7: ${finding}`]
  const whole = [...head, DETAILS_LINE, campaign].join('\n')
  assert.ok(whole.length > REMINDER_CHARS)
  const capped = capReminder(whole)
  assert.ok(capped.length <= REMINDER_CHARS, String(capped.length))
  const lines = capped.split('\n')
  assert.equal(lines.at(-1), campaign, 'the campaign line with its instruction is whole')
  assert.ok(!capped.includes('Read details with'), 'the details line is dropped first')
  assert.equal(lines[0], head[0])
  assert.equal(lines[1], head[1])
  const failing = lines[2]!
  assert.ok(failing.startsWith('Failing gate: Validation on Task 7: the export writer f'), failing)
  assert.ok(failing.length <= 'Failing gate: Validation on Task 7: '.length + FINDING_SHORT, failing)
  // A text within the cap is not touched, and dropping the details line alone is enough when it is.
  const short = [...head.slice(0, 2), DETAILS_LINE].join('\n')
  assert.equal(capReminder(short), short)
  const fits = `${head[0]!}\n${DETAILS_LINE}\n${'h'.repeat(REMINDER_CHARS - 30)}`
  assert.equal(capReminder(fits), `${head[0]!}\n${'h'.repeat(REMINDER_CHARS - 30)}`)
  // Earlier lines give way before the last one; only a last line over the cap by itself is cut.
  const long = capReminder(['a'.repeat(300), 'b'.repeat(300), 'the last line. '.repeat(20).trim()].join('\n'))
  assert.ok(long.length <= REMINDER_CHARS)
  assert.ok(long.endsWith('the last line. '.repeat(20).trim()))
  assert.ok(capReminder(`x\n${'z'.repeat(5000)}`).length <= REMINDER_CHARS)
})

// ---- card copy --------------------------------------------------------------------------------------

test('R2-8: a clause becomes one sentence: a capital, one closing period', () => {
  assert.equal(sentence('the whole build fails'), 'The whole build fails.')
  assert.equal(sentence('The whole build fails.'), 'The whole build fails.')
  assert.equal(sentence('  the carried tests fail..  '), 'The carried tests fail.')
  assert.equal(sentence('is it done?'), 'Is it done?')
  assert.equal(sentence('3 units failed'), '3 units failed.')
  assert.equal(sentence(''), '')
})

test('R2-5, R2-8: the acceptance card names G-VAL only when G-VAL is the problem; the campaign problem is a sentence everywhere', () => {
  const approval = { id: 'gval-waiver:camp-1', nonce: 'n', kind: 'checkpoint', task: null, gate: null, run: 'camp-1', node: 'gval', question: null, options: [], command: null } as Approval
  const gval = waiverCard(AT, approval, 'G-VAL does not pass: 1 unit parked.')
  assert.equal(gval.title, 'The evidence does not pass G-VAL yet')
  assert.equal(gval.detail, 'G-VAL does not pass: 1 unit parked. Accept the result to finish the campaign as it is, or say in the chat what to fix first.')
  const build = waiverCard(AT, approval, 'the whole build of the translated code fails')
  assert.equal(build.title, 'The final check of the translated code does not pass yet')
  assert.equal(build.detail, 'The whole build of the translated code fails. Accept the result to finish the campaign as it is, or say in the chat what to fix first.')
  assert.doesNotMatch(build.detail, /G-VAL/u)
  const tests = waiverCard(AT, approval, '2 carried tests fail')
  assert.equal(tests.title, 'The final check of the translated code does not pass yet')
  assert.equal(campaignHeldLine('the whole build fails', false), 'The campaign is not done. The whole build fails. Fix that before the run can finish.')
  assert.equal(campaignHeldLine('the whole build fails', true), 'The campaign is not done. The whole build fails. The person decides in the pane whether to accept the evidence; fix the units only if they ask.')
  assert.equal(TRANSCRIPT.campaignHeld('the whole build fails', false), 'Every AIDLC task closed and the full check passed, but the campaign is not done. The whole build fails. The run goes on.')
  // The blocked card: the message as a sentence; "Answer in the chat" only when something was asked.
  const asked = blockedCard(AT, 'I need the database password')
  assert.equal(asked.detail, 'I need the database password. Answer in the chat, then resume.')
  const host = blockedCard(AT, 'The orchestrator marked the goal complete 3 times while the campaign is not done: the whole build fails', false)
  assert.equal(host.detail, `The orchestrator marked the goal complete 3 times while the campaign is not done: the whole build fails. ${BLOCKED_NOT_ASKED}`)
  assert.equal(BLOCKED_NOT_ASKED, 'Say in the chat what should happen next, then resume.')
  assert.doesNotMatch(host.detail, /Answer in the chat/u)
})

test('R2-3, R2-14, R2-02: the finish ask names steps the person has; a file tool is used, a shell is run; the heal limit is passed in; the wait text for other tasks', () => {
  assert.equal(FINISH_PERSON_ASK, 'record the missing review with the kit in a terminal (Show task names it) or relax that gate with the gear, then resume.')
  assert.equal(finishLoopCard(AT, 'design', null, true).ask, FINISH_PERSON_ASK)
  const ask = (tool: string, summary: string | null): PermissionAsk => ({ key: 's1:r1', tool, summary, reason: null, at: AT, child: false } as unknown as PermissionAsk)
  assert.equal(permissionTitle(ask('pwsh', './repair.ps1'), 'The orchestrator'), 'The orchestrator asks to run pwsh: ./repair.ps1')
  assert.equal(permissionTitle(ask('bash', 'git push'), 'An agent'), 'An agent asks to run bash: git push')
  assert.equal(permissionTitle(ask('write', 'src/a.ts'), 'The orchestrator'), 'The orchestrator asks to use write: src/a.ts')
  assert.equal(permissionTitle(ask('web_fetch', null), 'The orchestrator'), 'The orchestrator asks to use web_fetch')
  assert.equal(HEAL_PER_HOUR, 3)
  assert.match(TRANSCRIPT.selfHealed(2, HEAL_PER_HOUR), /\(attempt 2 of 3\)\.$/u)
  assert.match(TRANSCRIPT.selfHealed(1, 5, false), /because the goal driver stopped; it continues on its own \(attempt 1 of 5\)\.$/u)
  assert.equal(designWaitOthersText(7), 'The design of Task 7 waits for the person, who approves it in the AIDLC pane. You cannot approve it. Do not work on Task 7, do not ask about it, do not show or run review commands and do not change the settings or the task scope. Go on with the other tasks that are ready or in progress.')
})
