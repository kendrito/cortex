// The adversarial round 1 fixes of the loop (build/defects pass-1 to pass-7, A11 rows): approvals
// and settings changes outside the pane, approval traces, forks, new runs in an AIDLC session,
// nonces across sessions, disarm causes, the main chat's goal controls, the finish (a completion
// during its check, its bound, a check with no result, the done card), the restart with a complete
// goal, the stop guard (only when it can block, the hold ends with its reason) and the memory of a
// disposed agent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, GateKey } from '../../src/contract/index.js'
import { generalResumeJson, rooted } from '../fixtures/workspaces/general.js'
import { AT, failed, generalAnswer, ok } from '../host/helpers.js'
import { CONFIG_FILE } from '../../src/host/config.js'
import type { RepoConfig } from '../../src/host/config.js'
import { STATUS_MIN_INTERVAL_MS } from '../../src/host/scheduler.js'
import type { Answer } from '../host/helpers.js'
import { CLEARED_NOTE, FORK_NOTE } from '../../src/host/loop/cards.js'
import { FINISH_NO_RESULT, HEAL_BACKOFF_MS, outsideApprovals, sealKey, STEER_BACKOFF_MS } from '../../src/host/loop/loop.js'
import { sourcedNote } from '../../src/host/loop/ports.js'
import { RUN_OBJECTIVE } from '../../src/host/loop/goal.js'
import { asLoopAgent, cards, configKit, flush, forget, post, runRecords, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const kitCalls = (s: LoopSetup, kind: string) => s.setup.runner.calls.filter(entry => entry.call.kind === kind)

async function reopen(s: LoopSetup, agent: LoopAgent): Promise<LoopAgent> {
  const again = asLoopAgent(s.setup.fake.makeAgent(agent.session.id))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  return again
}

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

const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const
const later = (minutes: number): string => new Date(Date.parse(AT) + minutes * 60_000).toISOString()

/** Every task closed with passing gates, the plan file closed, and a full check of the given verdict (as of the body time unless given). */
function closedPlan(body: AidlcBody, check: Partial<AidlcBody['health']['check']>): AidlcBody {
  return {
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS }, ...check } },
  }
}

/** A session switched on without a run record (an older build's `/aidlc on`): its log holds only the activation. */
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

const say = (s: LoopSetup, agent: LoopAgent, text: string) => s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
const FEATURE = 'Build a CSV export feature with a backend API, database migrations and tests, step by step.'

// ---- P1-2 and P1-4: traces --------------------------------------------------------------------------

test('an approval made outside the pane (a sealed human design record nobody clicked) leaves a card, a run record and a Now card (P1-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => ({
    ...body,
    tasks: body.tasks!.map(task => (task.id !== 44 ? task : { ...task, reviews: [...task.reviews.filter(review => review.gate !== 'design'), { gate: 'design' as GateKey, state: 'approve' as const, verdict: 'APPROVE', sealed_at: later(5), mode: 'human' as const }] })),
  }))
  assert.ok(cards(agent).some(text => /^Design for Task 44 was approved outside the pane, \d\d:\d\d\. No click in the AIDLC pane recorded it\./u.test(text)), cards(agent).join(' | '))
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Design for Task 44 approved outside the pane'))
  const card = nowCard(s, agent)
  assert.equal(card?.title, 'Design for Task 44 was approved outside the pane')
  assert.equal(card?.kind, 'problem')
  // The same record seen again is not flagged twice; the person speaking clears the Now card.
  const before = cards(agent).length
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(cards(agent).length, before)
  say(s, agent, 'I saw that.')
  await s.settle()
  assert.notEqual(nowCard(s, agent)?.title, 'Design for Task 44 was approved outside the pane')
  restoreBody(s)
})

test('a design approved from the pane is never reported as outside the pane (P1-2)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === 'design:42')!
  const answer = await post(s, '/api/aidlc/approve', { session: 's1', approval: design.id, nonce: design.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  await withBody(s, agent, body => ({
    ...body,
    tasks: body.tasks!.map(task => (task.id !== 42 ? task : { ...task, reviews: [...task.reviews.filter(review => review.gate !== 'design'), { gate: 'design' as GateKey, state: 'approve' as const, verdict: 'APPROVE', sealed_at: later(5), mode: 'human' as const }] })),
  }))
  assert.ok(!cards(agent).some(text => text.includes('outside the pane')), cards(agent).join(' | '))
  restoreBody(s)
})

const CONFIG_PATH = Object.keys(rooted({ [CONFIG_FILE]: '' }))[0]!
const outsideCards = (agent: LoopAgent): string[] => cards(agent).filter(text => text.includes('outside the pane'))

/** A script the agent wrote turns the validation gate off in the repo settings file. */
async function scriptTurnsValidationOff(s: LoopSetup): Promise<void> {
  const text = await s.setup.fs.readText(CONFIG_PATH)
  assert.ok(text !== null && text.includes('validation     = "soft"'), 'fixture: the standard profile')
  s.setup.fs.write(CONFIG_PATH, text.replace('validation     = "soft"', 'validation     = "off"'))
}

/** What the watcher starts after a kit record or a settings file changed: one kit status re-read (past the 2 s spacing on the fake clock). */
async function statusReread(s: LoopSetup, agent: LoopAgent): Promise<void> {
  s.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
  await s.setup.runtime.hubs.get(s.setup.runtime.rootOf(agent.session))!.scheduler.refreshStatus()
  await s.settle()
}

function assertSettingsFlagged(s: LoopSetup, agent: LoopAgent): void {
  assert.ok(cards(agent).some(text => text.startsWith('The AIDLC settings of invoices changed outside the pane')), cards(agent).join(' | '))
  assert.equal(outsideCards(agent).length, 1, 'flagged once')
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Settings changed outside the pane'))
  assert.equal(nowCard(s, agent)?.title, 'AIDLC settings changed outside the pane')
}

test('the repo settings file changed outside a pane save is flagged once the kit status shows it: a card, a run record and a Now card (P1-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  // The kit status reports the gates the file holds now, as the real kit does.
  s.setup.runner.answer = configKit(s, quiet)
  const agent = await s.root()
  await scriptTurnsValidationOff(s)
  // The watcher re-reads the files; the body does not change yet (its gate modes come from the kit status).
  await s.setup.runtime.refresh(agent.session)
  await s.settle()
  // Then the kit status is read again: the body changes and the loop judges it.
  await statusReread(s, agent)
  assert.equal(s.setup.runtime.body(agent.session)!.config!.gates.find(gate => gate.key === 'validation')?.state, 'off', 'fixture: the body shows the edit')
  assertSettingsFlagged(s, agent)
  // The same settings seen again (another status read, a turn end) are not flagged twice.
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.settle()
  await statusReread(s, agent)
  assert.equal(outsideCards(agent).length, 1)
})

test('a settings file changed by a script is flagged at the end of the turn that ran it, before the kit status is read again (P1-2)', async () => {
  // The plain fake kit status: the body never shows the edit, only the file does.
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await scriptTurnsValidationOff(s)
  await s.setup.runtime.refresh(agent.session)
  await s.settle()
  assert.equal(outsideCards(agent).length, 0, 'nothing judged inside the turn')
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.settle()
  assertSettingsFlagged(s, agent)
})

test('a settings save from the pane (POST /api/aidlc/config) is never flagged as outside the pane, at the turn end or after the kit status read (P1-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  s.setup.runner.answer = configKit(s, quiet)
  const agent = await s.root()
  const read = await s.setup.fake.get('/api/aidlc/config', { session: 's1' })
  assert.equal(read.status, 200, read.text)
  const config = read.json as RepoConfig
  const target = config.values.gates.validation === 'off' ? 'hard' : 'off'
  const saved = await post(s, '/api/aidlc/config', { session: 's1', nonce: config.nonce, hash: config.hash, values: { ...config.values, gates: { ...config.values.gates, validation: target } } })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  await s.settle()
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.settle()
  await statusReread(s, agent)
  assert.equal(s.setup.runtime.body(agent.session)!.config!.gates.find(gate => gate.key === 'validation')?.state, target, 'fixture: the body shows the save')
  assert.deepEqual(outsideCards(agent), [])
  assert.ok(!runRecords(s, 's1').some(record => record.note === 'Settings changed outside the pane'))
  assert.notEqual(nowCard(s, agent)?.title, 'AIDLC settings changed outside the pane')
})

test('outsideApprovals judges only a known earlier task list and only a new seal; a task first seen with its approval is new (P1-2 negatives, adv 1 r2 R2-4)', () => {
  const sealed = '2026-11-13T15:00:00.000Z'
  const base = (state: 'approve' | 'stale' | null): AidlcBody => ({
    at: AT, tasks: [{ id: 44, status: 'in_progress', reviews: state === null ? [] : [{ gate: 'design', state, verdict: 'APPROVE', sealed_at: sealed, mode: 'human' }] }],
    approvals: [], kit: { ok: false },
  }) as unknown as AidlcBody
  const approved = base('approve')
  // The task list was briefly unreadable (a file half written), then back: nothing new.
  assert.deepEqual(outsideApprovals({ ...approved, tasks: null } as unknown as AidlcBody, approved, null), [])
  // The task was missing from the earlier body (a task file written together with its approval): new,
  // unless this session has seen that seal on an approval (a task that left the list and came back).
  assert.deepEqual(outsideApprovals({ ...approved, tasks: [] } as unknown as AidlcBody, approved, null).map(found => found.what), ['Design for Task 44'])
  assert.deepEqual(outsideApprovals({ ...approved, tasks: [] } as unknown as AidlcBody, approved, null, new Set([sealKey(44, sealed)])), [])
  // Stale (the design doc was edited), then approve again with the same seal: nobody sealed anything,
  // when the session saw that seal on a valid approval; a record first seen stale is new (adv 1 r2 R2-3).
  assert.deepEqual(outsideApprovals(base('stale'), approved, null, new Set([sealKey(44, sealed)])), [])
  assert.deepEqual(outsideApprovals(base('stale'), approved, null).map(found => found.what), ['Design for Task 44'])
  // A seal the session has seen is never new, even when the record was missing in between.
  assert.deepEqual(outsideApprovals(base(null), approved, null, new Set([sealKey(44, sealed)])), [])
  // Control: a record that appeared with a seal nobody has seen.
  assert.deepEqual(outsideApprovals(base(null), approved, null).map(found => found.what), ['Design for Task 44'])
})

test('no outside-the-pane card when the task list is briefly unavailable, or a design record goes stale and comes back with the same seal (P1-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  // A body whose task 44 already holds a human design approval: the first body a session sees is its baseline.
  const sealed = later(5)
  const withRecord = (state: 'approve' | 'stale'): AidlcBody => {
    const body = structuredClone(s.setup.runtime.body(agent.session)!)
    return { ...body, tasks: body.tasks!.map(task => (task.id !== 44 ? task : { ...task, reviews: [...task.reviews.filter(review => review.gate !== 'design'), { gate: 'design' as GateKey, state, verdict: 'APPROVE', sealed_at: sealed, mode: 'human' as const }] })) }
  }
  const approved = withRecord('approve')
  const stale = withRecord('stale')
  forget(s, 's1')
  s.setup.runtime.body = () => approved
  s.loop.reconcileNow(agent.session)
  await s.settle()
  // The task list is unavailable for a moment (mid-write), then back.
  await withBody(s, agent, body => ({ ...body, tasks: null }))
  s.setup.runtime.body = () => approved
  s.loop.reconcileNow(agent.session)
  await s.settle()
  // Task 44 is missing for a moment, then back.
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.filter(task => task.id !== 44) }))
  s.setup.runtime.body = () => approved
  s.loop.reconcileNow(agent.session)
  await s.settle()
  // The design doc was edited (the record goes stale), then the record approves again with the same seal.
  s.setup.runtime.body = () => stale
  s.loop.reconcileNow(agent.session)
  await s.settle()
  s.setup.runtime.body = () => approved
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.deepEqual(outsideCards(agent), [])
  assert.ok(!runRecords(s, 's1').some(record => String(record.note).endsWith('approved outside the pane')))
  restoreBody(s)
})

test('a kit run question answered in chat says so and leaves a run record; an approval with no run record yet starts the run first (P1-4)', async () => {
  // Only the kit run question is open (no design approval shown before it).
  const questionOnly: Answer = (workspace, call, signal) => {
    if (call.kind !== 'resume') return generalAnswer(workspace, call, signal)
    const resume = structuredClone(generalResumeJson()) as { tasks: { blocking: unknown }[] }
    for (const task of resume.tasks) task.blocking = null
    return ok('resume', JSON.stringify(resume), resume)
  }
  const s = await setupLoop({ answer: questionOnly })
  const agent = await s.root()
  assert.equal(s.setup.runtime.body(agent.session)!.approvals[0]?.kind, 'question')
  say(s, agent, 'Parquet')
  await s.settle()
  assert.deepEqual(kitCalls(s, 'run-answer').at(-1)?.call, { kind: 'run-answer', run: 'run-7', node: 'pick-format', choice: 'Parquet' })
  assert.ok(cards(agent).some(text => /^Question pick-format of run run-7 answered in chat, \d\d:\d\d\.$/u.test(text)), cards(agent).join(' | '))
  assert.ok(!cards(agent).some(text => text.includes('answered from the pane')))
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Question pick-format answered in chat'))
  // A session with no run record (switched on by an older build) approves a design: the run starts, then the trace.
  const t = await setupLoop()
  const legacy = await legacyOn(t, 's7')
  assert.equal(runRecords(t, 's7').length, 0)
  // Approvals come from the kit's resume, which the hub reads with its status: wait for that read.
  await statusReread(t, legacy)
  const approvals = t.setup.runtime.body(legacy.session)!.approvals
  const design = approvals.find(entry => entry.id === 'design:42')
  assert.ok(design !== undefined, `design:42 is open; approvals: ${approvals.map(entry => entry.id).join(', ')}`)
  const answer = await post(t, '/api/aidlc/approve', { session: 's7', approval: design.id, nonce: design.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  const records = runRecords(t, 's7')
  assert.ok(records.length >= 2, JSON.stringify(records))
  assert.ok(records.some(record => record.note === 'Design for Task 42 approved from the pane' && record.id === records[0]!.id))
})

// ---- S2-9: nonces across sessions ----------------------------------------------------------------

test('a failed approve in one session leaves the other session on the workspace with a nonce that works (S2-9)', async () => {
  let failOnce = true
  const flaky: Answer = (workspace, call, signal) => {
    if (call.kind === 'review-approve' && failOnce) { failOnce = false; return failed('review-approve', 'timeout', 'the kit timed out') }
    return generalAnswer(workspace, call, signal)
  }
  const s = await setupLoop({ answer: flaky })
  const one = await s.root('s1')
  const two = await s.root('s2')
  const mine = s.setup.runtime.body(one.session)!.approvals.find(entry => entry.id === 'design:42')!
  const refused = await post(s, '/api/aidlc/approve', { session: 's1', approval: mine.id, nonce: mine.nonce })
  assert.equal(refused.status, 502, JSON.stringify(refused.json))
  await s.settle()
  const theirs = s.setup.runtime.body(two.session)!.approvals.find(entry => entry.id === 'design:42')!
  assert.equal(theirs.nonce, s.setup.runtime.nonces.of('design:42', s.setup.runtime.rootOf(two.session)), 'the other body carries the current nonce')
  const clicked = await post(s, '/api/aidlc/approve', { session: 's2', approval: theirs.id, nonce: theirs.nonce })
  assert.equal(clicked.status, 200, JSON.stringify(clicked.json))
})

// ---- S2-2: forks ---------------------------------------------------------------------------------

test('a fork of a running run pauses with its own card and no goal call; its Resume is refused while the original drives the run (S2-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const original = await s.root('s1')
  assert.equal(lastRun(s)?.state, 'running')
  const fork = asLoopAgent(s.setup.fake.makeAgent('s2'))
  for (const event of original.session.events) fork.session.events.push({ ...event })
  fork.session.seq = original.session.seq
  ;(fork.session.header as Record<string, unknown>).isSeeded = true
  s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
  await s.setup.runtime.agentCreated(fork, 'fork')
  await s.settle()
  assert.equal(s.goals.calls.filter(call => call.session === 's2').length, 0, 'no goal call in the fork')
  assert.equal(s.goals.get(fork)?.activation, 'disarmed')
  assert.equal(lastRun(s, 's2')?.state, 'paused')
  assert.equal(lastRun(s, 's2')?.note, FORK_NOTE)
  assert.equal(nowCard(s, fork)?.title, 'Paused in this fork')
  assert.equal(lastRun(s, 's1')?.state, 'running', 'the original keeps its driver')
  const refused = await post(s, '/api/aidlc/run/resume', { session: 's2', continue: false, raiseLimit: false, continuation: null })
  assert.equal(refused.status, 409)
  assert.equal((refused.json as { code: string }).code, 'other-driver')
  assert.equal(s.goals.get(fork)?.activation, 'disarmed')
  // The original pauses: the fork may carry the run on.
  s.actions.pause(original)
  await s.settle()
  const resumed = await post(s, '/api/aidlc/run/resume', { session: 's2', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(s.goals.get(fork)?.activation, 'armed')
  // Now the original cannot resume while the fork drives.
  const back = await post(s, '/api/aidlc/run/resume', { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(back.status, 409)
})

// ---- S2-5: new runs in an AIDLC session ------------------------------------------------------------

test('an AIDLC session whose run finished starts a new run on a feature request, not on thanks (S2-5)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => closedPlan(body, {}))
  assert.equal(lastRun(s)?.state, 'finished')
  const first = lastRun(s)!.id
  say(s, agent, 'thanks')
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished', 'thanks starts nothing')
  say(s, agent, FEATURE)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.notEqual(lastRun(s)?.id, first, 'a new run id')
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.objective, RUN_OBJECTIVE)
  restoreBody(s)
})

test('a session switched on by an older build (no run record) and a session whose campaign finished both start a general run on a request (S2-5)', async () => {
  const s = await setupLoop({ answer: quiet })
  const legacy = await legacyOn(s, 's8')
  assert.equal(runRecords(s, 's8').length, 0, 'nothing starts on reopen')
  say(s, legacy, FEATURE)
  await s.settle()
  assert.equal(lastRun(s, 's8')?.state, 'running')
  const t = await setupLoop({ answer: quiet })
  const campaign = await legacyOn(t, 's9', [{ type: 'plugin:aidlc/run', data: { id: 'camp-1', kind: 'translation', state: 'finished', phase: null, goal: null, note: null } }])
  assert.equal(t.setup.runtime.liveOf(campaign.session).campaign, 'translation', 'fixture: the fold keeps the campaign mark')
  say(t, campaign, FEATURE)
  await t.settle()
  const run = lastRun(t, 's9')
  assert.equal(run?.state, 'running')
  assert.notEqual(run?.id, 'camp-1')
})

// ---- P3-2: the main chat's goal controls -----------------------------------------------------------

test('the main chat resumes a paused run: adopted as a person resume; /goal clear pauses the run and a restart creates no goal; a paused run at the cap is not raised (P3-2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.actions.pause(agent)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  // "Resume goal" in the goal bar: the goal service resume, not the loop.
  s.goals.resume(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, 'Resumed from the chat')
  assert.notEqual(nowCard(s, agent)?.kind, 'paused')
  // /goal clear: a person stop.
  const view = s.goals.get(agent)!
  s.goals.views.delete('s1')
  s.commit(agent.session, { type: 'goal/change', data: { kind: 'goal/change', version: 1, operation: 'clear', cleared: { id: view.id, revision: view.revision + 1 } } })
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, CLEARED_NOTE)
  assert.equal(nowCard(s, agent)?.detail, CLEARED_NOTE)
  forget(s, 's1')
  const again = await reopen(s, agent)
  assert.equal(s.goals.get(again), undefined, 'no goal brought back')
  assert.equal(nowCard(s, again)?.detail, CLEARED_NOTE)
  // A paused run whose goal reaches the cap (the goal moved without the loop): never raised.
  const t = await setupLoop({ answer: quiet, settings: { maxRounds: 600 } })
  const other = await t.root()
  t.actions.pause(other)
  await t.settle()
  t.goals.put(other, { phase: 'active', activation: 'armed', roundsStarted: 64, maxGoalRounds: 64 })
  t.goals.block(other, t.goals.get(other)!, { code: 'round-limit', message: 'cap' })
  await t.settle()
  assert.equal(t.goals.get(other)?.maxGoalRounds, 64)
  assert.equal(t.goals.get(other)?.phase, 'blocked')
})

// ---- P3-3, P3-5, the finish check, the done card, P3-11 -------------------------------------------

test('a completion by the model while the finish check is in flight is kept: the failing check pauses the run (P3-3)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  // Every check call is held until release(); later calls resolve at once (no promise is left pending).
  const held: (() => void)[] = []
  let holding = true
  s.setup.runtime.check = () => (holding ? new Promise<void>(resolve => { held.push(resolve) }) : Promise.resolve())
  const release = (): void => { holding = false; for (const resolve of held.splice(0)) resolve() }
  // The last task closes: the finish check starts and stays in flight (no settle here: it would wait for it).
  const closed = closedPlan(structuredClone(s.setup.runtime.body(agent.session)!), { result: 'failed', failing_hard: ['validation'], gates: { ...ALL_PASS, validation: 'FAIL' } })
  s.setup.runtime.body = () => closed
  s.loop.reconcileNow(agent.session)
  await flush()
  assert.equal(held.length, 1, 'one full check: the finish covers the close-out check')
  // The model marks the goal complete in the same turn.
  s.goals.complete(agent, s.goals.get(agent)!)
  await flush()
  release()
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.match(String(lastRun(s)?.note), /^Orchestrator blocker: The orchestrator marked the goal complete, but Validation in the full check does not pass\.$/u)
  assert.equal(nowCard(s, agent)?.title, 'The orchestrator stopped and needs you')
  restoreBody(s)
})

test('the change that closes the last task and finishes the plan runs one full check (the finish), a task close-out alone runs its own (MASTER-PLAN D)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  // One task closes, others stay open: the close-out check.
  const firstOpen = s.setup.runtime.body(agent.session)!.tasks!.find(task => task.status !== 'complete')!.id
  await withBody(s, agent, body => ({ ...body, tasks: body.tasks!.map(task => (task.id !== firstOpen ? task : { ...task, status: 'complete' as const })) }))
  assert.equal(checks, 1, 'the close-out check')
  // The rest close and the plan finishes: only the finish check runs.
  await withBody(s, agent, body => closedPlan(body, {}))
  assert.equal(checks, 2, 'one full check at the finish, not two')
  assert.equal(lastRun(s)?.state, 'finished')
  restoreBody(s)
})

test('a finished plan whose full check keeps failing pauses after three rounds; a gate only a person can pass pauses at once (P3-5)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => closedPlan(body, { result: 'failed', failing_hard: ['audit'], gates: { ...ALL_PASS, audit: 'FAIL' } }))
  assert.notEqual(lastRun(s)?.state, 'finished')
  for (let round = 1; round <= 3; round++) {
    assert.notEqual(lastRun(s)?.state, 'paused', `not paused before round ${String(round)} ended`)
    s.commit(agent.session, { type: 'turn/end', data: { turn: round, reason: { kind: 'completed' } } })
    await s.settle()
  }
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, 'Audit failed 3 times in the full check')
  assert.equal(s.goals.get(agent)?.phase, 'paused', 'no more rounds')
  assert.equal(nowCard(s, agent)?.title, 'Audit failed 3 times in the full check')
  restoreBody(s)
  // Design approval by record, failing in the full check: a person must review it.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  t.setup.runtime.check = async () => undefined
  await withBody(t, other, body => ({ ...closedPlan(body, { result: 'failed', failing_hard: ['design'], gates: { ...ALL_PASS, design: 'FAIL' } }), config: { ...body.config!, design_approval: 'record' as const } }))
  assert.equal(lastRun(t)?.state, 'paused')
  assert.equal(lastRun(t)?.note, 'Design needs a review by a person in the full check')
  restoreBody(t)
})

test('a finish check that gave no result never finishes the run; a completion by the model then pauses with Resume (pass 4 item 1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  // Old passing results from before this finish (the kit timed out at the finish check).
  await withBody(s, agent, body => closedPlan(body, { as_of: '2020-01-01T00:00:00.000Z' }))
  assert.notEqual(lastRun(s)?.state, 'finished')
  assert.notEqual(s.goals.get(agent)?.phase, 'complete')
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, sourcedNote('error', FINISH_NO_RESULT))
  restoreBody(s)
})

test('the done card is rebuilt after a reopen, names what is left, and gives way to a dated line when a later check fails a hard gate (pass 4 items 2, 11, 15)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, body => closedPlan(body, { gates: { ...ALL_PASS, deployment: 'SKIP' } }))
  assert.equal(lastRun(s)?.state, 'finished')
  forget(s, 's1')
  const again = await reopen(s, agent)
  const done = nowCard(s, again)
  assert.equal(done?.kind, 'done')
  assert.equal(done?.title, 'Every hard gate passed. The plan is complete.')
  assert.match(done!.detail, /Off in this profile: Deploy readiness\./u)
  await withBody(s, again, body => ({ ...body, health: { ...body.health, check: { ...body.health.check, result: 'failed', failing_hard: ['audit'], as_of: later(240), gates: { ...ALL_PASS, audit: 'FAIL' } } } }))
  const after = nowCard(s, again)
  assert.equal(after?.kind, 'done')
  assert.match(after!.title, /^The plan completed at \d\d:\d\d; Audit fails since \d\d:\d\d$/u)
  restoreBody(s)
})

test('a restart with the run goal complete and the plan finished runs the finish, never a new goal (P3-11)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  // The check failed when the plan closed; the goal was completed; the host stopped before the finish.
  await withBody(s, agent, body => closedPlan(body, { result: 'failed', failing_hard: ['audit'], gates: { ...ALL_PASS, audit: 'FAIL' } }))
  s.goals.put(agent, { phase: 'complete', activation: 'disarmed' })
  const passing = closedPlan(structuredClone(s.setup.runtime.body(agent.session)!), {})
  s.setup.runtime.body = () => passing
  forget(s, 's1')
  const creates = s.goals.calls.filter(call => call.op === 'create').length
  await reopen(s, agent)
  assert.equal(s.goals.calls.filter(call => call.op === 'create').length, creates, 'no new goal')
  assert.equal(lastRun(s)?.state, 'finished')
  restoreBody(s)
})

// ---- the stop guard (pass 7 item 4, P3-9) ------------------------------------------------------------

test('the stop guard is spawned only when it can block: never with no hard reviewable gate, never twice in a turn (D.2 turn path)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => ({ ...body, config: { ...body.config!, gates: body.config!.gates.map(gate => ({ ...gate, state: gate.state === 'hard' ? 'soft' as const : gate.state })) } }))
  const before = kitCalls(s, 'guard').length
  for (let turn = 1; turn <= 10; turn++) await s.loop.onTurnStopping(agent, turn, undefined)
  assert.equal(kitCalls(s, 'guard').length, before, 'no hard reviewable gate: zero spawns in 10 turn stops')
  restoreBody(s)
})

test('held ends when the stop guard stops blocking, not ten minutes later (P3-9)', async () => {
  let blocking = true
  const reason = 'Task 43 is marked in review but no review record is sealed.'
  const guard: Answer = (workspace, call, signal) =>
    call.kind === 'guard' && call.which === 'stop-guard' ? ok('guard', blocking ? JSON.stringify({ decision: 'block', reason }) : '') : quiet(workspace, call, signal)
  const s = await setupLoop({ answer: guard })
  const agent = await s.root()
  await s.loop.onTurnStopping(agent, 1, undefined)
  const spawns = kitCalls(s, 'guard').length
  await s.loop.onTurnStopping(agent, 1, undefined)
  assert.equal(kitCalls(s, 'guard').length, spawns, 'the turn it steered: no second spawn')
  await s.loop.onTurnStopping(agent, 2, undefined)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'held')
  blocking = false
  s.setup.clock.advance(1000)
  await s.loop.onTurnStopping(agent, 3, undefined)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.notEqual(nowCard(s, agent)?.kind, 'held')
  assert.ok(s.setup.clock.now() - Date.parse(AT) < STEER_BACKOFF_MS)
})

// ---- P3-10: memory of a disposed agent ---------------------------------------------------------------

test('a disposed agent takes its memory and its heal timer with it (P3-10)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.goals.disarm(agent)
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'The provider answered 503.' } } } })
  s.loop.onActivation('s1', 'disarmed')
  await s.settle()
  assert.equal(s.setup.runtime.counters.extra.selfHealScheduled, 1)
  const memories = (s.loop as unknown as { memory: Map<string, { prevBody: unknown }> }).memory
  assert.ok(memories.get('s1')?.prevBody !== null)
  s.setup.fake.agents.delete('s1')
  s.loop.onAgentDisposed(agent)
  assert.equal(memories.has('s1'), false)
  s.setup.clock.advance(HEAL_BACKOFF_MS[0]!)
  await s.settle()
  assert.equal(s.setup.runtime.counters.extra.selfHeals ?? 0, 0, 'the heal timer was stopped')
})

// ---- hand-off H2-10: a fork that drives its general run -----------------------------------------------

test('a fork whose general run the person resumed there is not paused as a fork again when the plugin starts again (H2-10)', async () => {
  const s = await setupLoop({ answer: quiet })
  const original = await s.root('s1')
  const fork = asLoopAgent(s.setup.fake.makeAgent('s2'))
  for (const event of original.session.events) fork.session.events.push({ ...event })
  fork.session.seq = original.session.seq
  ;(fork.session.header as Record<string, unknown>).isSeeded = true
  ;(fork.session as unknown as { inheritedEventCount: number }).inheritedEventCount = fork.session.events.length
  s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
  await s.setup.runtime.agentCreated(fork, 'fork')
  await s.settle()
  assert.equal(lastRun(s, 's2')?.note, FORK_NOTE)
  // The original pauses and the person resumes the run in the fork: the fork drives it now.
  s.actions.pause(original)
  await s.settle()
  const resumed = await post(s, '/api/aidlc/run/resume', { session: 's2', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(lastRun(s, 's2')?.state, 'running')
  const forkPauses = runRecords(s, 's2').filter(record => record.note === FORK_NOTE).length
  // The plugin starts again (or a wave 8 child starts): a new loop memory, a new agent for the same session.
  forget(s, 's2')
  const again = asLoopAgent(s.setup.fake.makeAgent('s2'))
  ;(again as unknown as { session: unknown }).session = fork.session
  await s.setup.runtime.agentCreated(again, 'plugin-start')
  await s.settle()
  assert.equal(runRecords(s, 's2').filter(record => record.note === FORK_NOTE).length, forkPauses, 'no second fork pause')
  assert.notEqual(s.loop.memoryOf('s2').paused?.reason, 'fork')
  assert.notEqual(lastRun(s, 's2')?.state, 'paused')
})
