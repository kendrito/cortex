// Round r5-r1 of A11 (build/resume/OPEN-FIXES-1115b.md section A11, live judges L9-aw1, L12-aw1, L2-aw1,
// adversarial round 4 pass 2, 3 and 4, requests A06 item 3, A13 items 25, 37 and 38):
//   L9-aw1   an open question of the orchestrator comes before the Done card of a finished run
//   L12-aw1  a run that waits for a request starts only on a request, never on a question or a status check
//   L2-aw1   a permission card survives the self-heal turn change; queued reminders of an earlier turn are replaced
//   R4-3     a fork that took a campaign over is not paused as a fork again on a plugin start
//   P3R4-2   (with N14) the campaign host judges its campaign before the loop writes the finished record
//   N15      the G-VAL waiver: a person-only "Accept the evidence" that writes WAIVER_NOTE
//   P3R4-4   a goal round that ends with words only counts as steps of the no-progress window
//   P3R4-5   a campaign stage the root drives has a no-progress window
//   P3R4-6   only an improving gate verdict is progress; a kit wait that a running turn ignores is bounded
//   A06 3, A13 37, A13 38: a summary that learned nothing is not kept; one borderline call per message;
//            module task design approvals of an approved campaign hold nothing
// Failure sorting for the live judges: L9, L12, L2, R4-3, P3R4-2, N14, N15 and the A06/A13 items are
// product bugs; P3R4-4, P3R4-5 and P3R4-6 are model-not-handled (the product now bounds a model that
// loops in words, in a campaign stage, or past a kit wait).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, Approval, Campaign, RunInfo } from '../../src/contract/index.js'
import { campaignBlock } from '../fixtures/contract/snapshots.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { AT, failed, generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { WAIVER_NOTE as CAMPAIGN_WAIVER_NOTE } from '../../src/host/campaign/host.js'
import { STATUS_MIN_INTERVAL_MS } from '../../src/host/scheduler.js'
import { registerCampaignDoneCheck, WAIVER_NOTE, waiverApprovalId } from '../../src/host/loop/campaign-link.js'
import type { CampaignDoneVerdict } from '../../src/host/loop/campaign-link.js'
import { FORK_NOTE } from '../../src/host/loop/cards.js'
import { askBorderline, AutoStart } from '../../src/host/loop/detect.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import { CAMPAIGN_HELD_NOTE, heldApprovals, KIT_WAIT_STEPS, pausedFromRecord, PERMISSION_SHOW_MS, TASK_STALL_NOTICE_STEPS, TASK_STALL_PAUSE_STEPS, WORDS_ONLY_STEPS } from '../../src/host/loop/loop.js'
import { workingTask } from '../../src/host/loop/state.js'
import type { GoalViewLike, LoopGoals } from '../../src/host/loop/ports.js'
import { hostGoals, supersedeQueuedReminder } from '../../src/host/loop/wire.js'
import { asLoopAgent, cards, forget, injected, post, runRecords, setupLoop } from './helpers.js'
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
const CHANGES = '/api/aidlc/request-changes'
const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const
const FEATURE = 'Build a CSV export feature with a backend API, database migrations and tests, step by step.'
const STATUS_QUESTION = 'Call the aidlc_status tool once, then answer: is the AIDLC lifecycle installed and what is its current phase?'

const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const extra = (s: LoopSetup, name: string) => s.loop.host.counters.extra[name] ?? 0
const notes = (s: LoopSetup, note: string, id = 's1') => runRecords(s, id).filter(record => record.note === note).length
const creates = (s: LoopSetup, id = 's1') => s.goals.calls.filter(call => call.op === 'create' && call.session === id).length
const say = (s: LoopSetup, agent: LoopAgent, text: string) => s.commit(agent.session, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })

async function withBody(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<AidlcBody> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  s.setup.runtime.body = () => next
  s.loop.reconcileNow(agent.session)
  await s.settle()
  return next
}

/** A crafted body that also carries the approvals the loop contributes (with their nonces), as the core merges them. */
async function withLoopApprovals(s: LoopSetup, agent: LoopAgent, edit: (body: AidlcBody) => AidlcBody): Promise<void> {
  const next = edit(structuredClone(s.setup.runtime.body(agent.session)!))
  const root = s.loop.host.rootOf(agent.session)
  s.setup.runtime.body = session => {
    const own = s.loop.contribution({ session, live: s.setup.runtime.liveOf(session), body: next, kitOk: true })?.approvals ?? []
    return { ...next, approvals: [...next.approvals, ...own.filter(entry => entry.id.startsWith('gval-waiver:')).map(entry => ({ ...entry, nonce: s.loop.host.nonces.of(entry.id, root) }))] }
  }
  s.loop.reconcileNow(agent.session)
  await s.settle()
  s.loop.reconcileNow(agent.session)
  await s.settle()
}

function restoreBody(s: LoopSetup): void {
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
}

function allClosed(body: AidlcBody): AidlcBody {
  return {
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS } } },
  }
}

function steps(s: LoopSetup, agent: LoopAgent, count: number, from: number): void {
  for (let i = 0; i < count; i++) {
    s.commit(agent.session, { type: 'tool/call', data: { turn: 1, step: from + i, callId: `step-${String(from + i)}`, name: 'read_file', arguments: '{}' } })
  }
}

async function campaignRun(s: LoopSetup, agent: LoopAgent): Promise<void> {
  s.setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'running', phase: 'implementation', goal: s.goals.get(agent)?.id ?? null, note: 'The engine translates the units' })
  await s.settle()
  assert.equal(s.setup.runtime.liveOf(agent.session).run?.id, 'camp-1', 'fixture: the run is the campaign')
}

const campaignOf = (stage: Campaign['stage'], left: number): Campaign => ({
  ...campaignBlock(), id: 'camp-1', stage,
  totals: { queued: left, captured: 0, in_progress: 0, verified: 12, integrated: 6, parked: 1, failed: 0, stale: 0 },
})

const askQuestion = (s: LoopSetup, agent: LoopAgent, callId: string, question: string) =>
  s.commit(agent.session, { type: 'tool/call', data: { turn: 3, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'q1', question, options: [{ label: 'Yes' }, { label: 'No' }] }] }) } })

/** A session switched on by the person with nothing in its log but the activation record. */
async function switchedOn(s: LoopSetup, id: string): Promise<LoopAgent> {
  const agent = asLoopAgent(s.setup.fake.makeAgent(id))
  agent.session.events.push({ type: 'plugin:aidlc/activate', data: { on: true, by: 'user', reason: 'AIDLC was turned on' }, ignorable: true, seq: 1, time: Date.parse(AT) + 1000 })
  agent.session.seq = 1
  await s.setup.runtime.agentCreated(agent, 'resume')
  await s.settle()
  await s.setup.runtime.refresh(agent.session)
  await s.settle()
  assert.ok(s.setup.runtime.isActive(agent.session), 'fixture: the activation record folds')
  return agent
}

// ---- L9-aw1: a question comes before the Done card ----------------------------------------------------------------

test('a finished general run with an open question of the orchestrator shows the question, Answer in chat; the Done card comes back once it is answered (L9-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, allClosed)
  assert.equal(lastRun(s)?.state, 'finished', 'fixture: the run finished')
  assert.equal(nowCard(s, agent)?.kind, 'done')
  askQuestion(s, agent, 'call-q9', 'Which output folder should the export use?')
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'question')
  assert.equal(card?.title, 'Which output folder should the export use?')
  assert.deepEqual(card?.actions.map(action => [action.id, action.label]), [['answer', 'Answer in chat']])
  assert.equal(lastRun(s)?.state, 'finished', 'the run record stays finished')
  // Answered: the Done card again.
  s.commit(agent.session, { type: 'tool/result', data: { message: { toolCallId: 'call-q9' } } })
  await s.settle()
  assert.equal(nowCard(s, agent)?.kind, 'done')
  restoreBody(s)
})

test('a finished general run with a tool permission request open shows the request, not Done (L9-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await withBody(s, agent, allClosed)
  assert.equal(lastRun(s)?.state, 'finished')
  s.commit(agent.session, { type: 'tool/call', data: { turn: 3, step: 1, callId: 'call-p', name: 'bash', arguments: JSON.stringify({ command: 'git push' }) } })
  s.commit(agent.session, { type: 'approval/asked', data: { id: 'ap-f', toolName: 'bash', callId: 'call-p' } })
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  assert.equal(nowCard(s, agent)?.kind, 'question')
  assert.equal(nowCard(s, agent)?.title, 'The orchestrator asks to run bash: git push')
  s.commit(agent.session, { type: 'approval/decided', data: { id: 'ap-f', outcome: 'rejected' } })
  await s.settle()
  assert.equal(nowCard(s, agent)?.kind, 'done')
  restoreBody(s)
})

// ---- L12-aw1: a waiting run starts only on a request ----------------------------------------------------------------

test('a run waiting for a request: a status question gets its ordinary turn and the run keeps waiting; a feature request starts the goal (L12-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await switchedOn(s, 's4')
  await withBody(s, agent, allClosed)
  await s.loop.start(agent, 'AIDLC was turned on')
  await s.settle()
  assert.equal(lastRun(s, 's4')?.note, 'Waiting for a request', 'fixture: the run waits for a request')
  assert.equal(s.loop.memoryOf('s4').waitingForRequest, true)
  for (const text of [STATUS_QUESTION, 'thanks', 'what is the current phase?']) {
    say(s, agent, text)
    await s.settle()
  }
  assert.equal(creates(s, 's4'), 0, 'no goal for words that ask for nothing')
  assert.ok(!runRecords(s, 's4').some(record => String(record.note).startsWith('Run started')), 'no Run started record')
  assert.equal(s.loop.memoryOf('s4').waitingForRequest, true, 'the run keeps waiting')
  assert.ok(extra(s, 'requestWaitKept') >= 1)
  // A request that needs a plan starts the goal.
  say(s, agent, FEATURE)
  await s.settle()
  assert.equal(creates(s, 's4'), 1)
  assert.equal(lastRun(s, 's4')?.note, 'Run started: the request arrived')
  assert.equal(s.loop.memoryOf('s4').waitingForRequest, false)
  restoreBody(s)
})

// ---- L2-aw1: the permission card over a self-heal turn change; queued reminders of an earlier turn ----------------

test('a permission request in one turn and another after the self-heal turn change each show a Needs you card; each decision or turn end clears it (L2-aw1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const ask = (id: string, callId: string, turn: number): void => {
    s.commit(agent.session, { type: 'tool/call', data: { turn, step: 1, callId, name: 'pwsh', arguments: JSON.stringify({ command: 'git commit -m "feat"' }) } })
    s.commit(agent.session, { type: 'approval/asked', data: { id, toolName: 'pwsh', callId, reason: 'escalate sandbox to danger-full-access' } })
  }
  // seq 222 of L2-aw1: asked in turn 2, open past the show delay.
  ask('ap-222', 'call-222', 2)
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  assert.equal(nowCard(s, agent)?.kind, 'question')
  assert.equal(lastRun(s)?.state, 'waiting_human')
  // The turn ends in a provider error; the self-heal starts turn 3 ("attempt 1 of 3").
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'provider 502' } } } })
  await s.settle()
  assert.notEqual(nowCard(s, agent)?.kind, 'question', 'the request of the ended turn is over')
  // seq 283: the same ask again in turn 3.
  ask('ap-283', 'call-283', 3)
  await s.settle()
  s.setup.clock.advance(PERMISSION_SHOW_MS)
  await s.settle()
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'question')
  assert.equal(card?.title, 'The orchestrator asks to run pwsh: git commit -m "feat"')
  assert.equal(lastRun(s)?.state, 'waiting_human')
  s.commit(agent.session, { type: 'approval/decided', data: { id: 'ap-283', outcome: 'allowed-once' } })
  await s.settle()
  assert.notEqual(nowCard(s, agent)?.kind, 'question')
  assert.equal(lastRun(s)?.state, 'running')
})

test('supersedeQueuedReminder also replaces a reminder left in the next-turn list by a blocked or failed turn: one reminder per turn (L2-aw1)', () => {
  type Queued = { id: string; source: unknown }
  const snapshot = (id: string): Queued => ({ id, source: { kind: 'aidlc', form: 'snapshot', sections: [{ name: 'aidlc:resume', text: id }] } })
  const person: Queued = { id: 'u1', source: { kind: 'user' } }
  const turn: Queued[] = [snapshot('implementation'), person, snapshot('planning')]
  const step: Queued[] = []
  const lists = [turn, step]
  const find = (id: unknown): [Queued[], number] | null => { for (const list of lists) { const at = list.findIndex(entry => entry.id === id); if (at >= 0) return [list, at] } return null }
  const inbox = {
    get nextTurn() { return turn },
    get nextStep() { return step },
    remove(id: unknown) { const hit = find(id); if (hit === null) return false; hit[0].splice(hit[1], 1); return true },
    replace(id: unknown, message: unknown) { const hit = find(id); if (hit === null) return false; hit[0].splice(hit[1], 1, message as Queued); return true },
  }
  assert.equal(supersedeQueuedReminder({ inbox } as never, snapshot('implementation-2')), true)
  assert.deepEqual([...turn, ...step].map(entry => entry.id), ['u1', 'implementation-2'])
})

// ---- R4-3: a fork that took a campaign over ----------------------------------------------------------------

test('a fork that took a campaign over is not paused as a fork again when the plugin starts again; a fork that never took it over is (R4-3)', async () => {
  for (const tookOver of [true, false]) {
    const s = await setupLoop({ answer: quiet })
    const original = await s.root('s1')
    await campaignRun(s, original)
    const fork = asLoopAgent(s.setup.fake.makeAgent('s2'))
    for (const event of original.session.events) fork.session.events.push({ ...event })
    fork.session.seq = original.session.seq
    ;(fork.session.header as Record<string, unknown>).isSeeded = true
    ;(fork.session as unknown as { inheritedEventCount: number }).inheritedEventCount = fork.session.events.length
    s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
    await s.setup.runtime.agentCreated(fork, 'fork')
    await s.settle()
    assert.equal(lastRun(s, 's2')?.note, FORK_NOTE)
    s.actions.pause(original)
    await s.settle()
    if (tookOver) {
      s.setup.runtime.append(fork.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: 'Campaign continued in this session' })
      await s.settle()
      assert.equal(s.loop.memoryOf('s2').paused, null, 'fixture: the take-over ended the fork pause')
    }
    // The plugin starts again: a new process, a new agent for the same session.
    forget(s, 's2')
    const again = asLoopAgent(s.setup.fake.makeAgent('s2'))
    ;(again as unknown as { session: unknown }).session = fork.session
    await s.setup.runtime.agentCreated(again, 'plugin-start')
    await s.settle()
    if (tookOver) {
      assert.equal(notes(s, FORK_NOTE, 's2'), 1, 'no second fork pause')
      assert.notEqual(s.loop.memoryOf('s2').paused?.reason, 'fork')
      assert.equal(s.loop.campaignView(fork.session), false)
    } else {
      assert.equal(s.loop.memoryOf('s2').paused?.reason ?? 'fork', 'fork')
    }
  }
})

// ---- P3R4-2, N14, N15: the campaign judges the finish; the G-VAL waiver ----------------------------------------------

test('a campaign run with a campaign check: not done means no finished record, no completion, a held note, a card and the reason in the reminder; done finishes it (P3R4-2, N14)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  let verdict: CampaignDoneVerdict = { done: false, problem: 'The whole-program build of the target failed.', waivable: false }
  let asked = 0
  const off = registerCampaignDoneCheck(s.loop.host, (_session, runId) => { asked += 1; assert.equal(runId, 'camp-1'); return verdict })
  await campaignRun(s, agent)
  await withBody(s, agent, body => ({ ...allClosed(body), campaign: campaignOf('integrating', 0) }))
  assert.ok(asked >= 1, 'the campaign host was asked')
  assert.ok(!runRecords(s, 's1').some(record => record.state === 'finished'), 'no finished record')
  assert.notEqual(s.goals.get(agent)?.phase, 'complete')
  assert.equal(notes(s, CAMPAIGN_HELD_NOTE), 1)
  assert.ok(!cards(agent).some(text => text.startsWith('AIDLC run finished')))
  assert.ok(cards(agent).some(text => text.includes('the campaign is not done. The whole-program build of the target failed.')), cards(agent).join(' | '))
  assert.match(s.loop.reminderPart(agent.session) ?? '', /The campaign is not done\. The whole-program build of the target failed\. Fix that before the run can finish\./u)
  // The same body again: nothing more is written.
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(notes(s, CAMPAIGN_HELD_NOTE), 1)
  // The campaign is done now (its evidence moved): the run finishes with the finished line.
  verdict = { done: true }
  await withBody(s, agent, body => ({ ...body, campaign: { ...body.campaign!, evidence: { ...body.campaign!.evidence, golden: { ...body.campaign!.evidence.golden, matched: body.campaign!.evidence.golden.matched + 1 } } } }))
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC run finished')))
  off()
  restoreBody(s)
})

test('a campaign run with no campaign check registered closes with the words of a closed run that waits for the campaign, never AIDLC run finished (N14)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  await campaignRun(s, agent)
  await withBody(s, agent, body => ({ ...allClosed(body), campaign: campaignOf('integrating', 0) }))
  assert.equal(lastRun(s)?.state, 'finished')
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC run closed: ') && text.endsWith('The campaign checks its own result next.')), cards(agent).join(' | '))
  assert.ok(!cards(agent).some(text => text.startsWith('AIDLC run finished')))
  restoreBody(s)
})

test('the G-VAL waiver: only the person accepts the evidence from the pane, with a nonce; the finished record carries exactly WAIVER_NOTE; a model completion never writes it (N15, requests/A13.md item 25)', async () => {
  assert.equal(WAIVER_NOTE, CAMPAIGN_WAIVER_NOTE, 'the marker the campaign host reads')
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  const off = registerCampaignDoneCheck(s.loop.host, () => ({ done: false, problem: 'G-VAL does not pass: 1 unit parked, 2 weakly checked.', waivable: true }))
  await campaignRun(s, agent)
  await withLoopApprovals(s, agent, body => ({ ...allClosed(body), campaign: campaignOf('integrating', 0) }))
  const id = waiverApprovalId('camp-1')
  const approval = s.setup.runtime.body(agent.session)?.approvals.find(entry => entry.id === id)
  assert.ok(approval !== undefined, 'the waiver approval is open')
  assert.equal(approval.kind, 'checkpoint')
  const card = nowCard(s, agent)
  assert.equal(card?.title, 'The evidence does not pass G-VAL yet')
  assert.match(card?.detail ?? '', /^G-VAL does not pass: 1 unit parked, 2 weakly checked\. Accept the result to finish the campaign as it is, or say in the chat what to fix first\.$/u)
  assert.deepEqual(card?.actions.map(action => [action.id, action.label, action.approval]), [['approve', 'Accept the evidence', id]])
  assert.equal(lastRun(s)?.state, 'waiting_human')
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, GATE_BLOCK)
  assert.match(s.loop.reminderPart(agent.session) ?? '', /The person decides in the pane whether to accept the evidence/u)
  // The model completes the goal: it is given back, and no record says the evidence was accepted.
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(notes(s, WAIVER_NOTE), 0)
  assert.ok(!runRecords(s, 's1').some(record => record.state === 'finished'))
  // A wrong nonce and Request changes record nothing.
  const bad = await post(s, APPROVE, { session: 's1', approval: id, nonce: 'guessed' })
  assert.equal(bad.status, 403)
  const current = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.id === id)!
  const changes = await post(s, CHANGES, { session: 's1', approval: id, nonce: current.nonce, note: 'Fix the parked unit.' })
  assert.equal(changes.status, 400)
  assert.equal(notes(s, WAIVER_NOTE), 0)
  // The person accepts the evidence.
  const accepted = await post(s, APPROVE, { session: 's1', approval: id, nonce: current.nonce })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json))
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(lastRun(s)?.note, WAIVER_NOTE)
  assert.equal(s.goals.get(agent)?.phase, 'complete')
  assert.ok(cards(agent).some(text => text.startsWith('Evidence accepted from the pane as it is')), cards(agent).join(' | '))
  // The same click again is refused: the nonce is used.
  const again = await post(s, APPROVE, { session: 's1', approval: id, nonce: current.nonce })
  assert.notEqual(again.status, 200)
  assert.equal(notes(s, WAIVER_NOTE), 1)
  off()
  restoreBody(s)
})

// ---- P3R4-4, P3R4-5, P3R4-6: the no-progress windows ----------------------------------------------------------------

test('goal rounds that end with words only count as steps: five of them reach the notice of the window before a plan exists (P3R4-4)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, body => ({ ...body, tasks: [], plan: null, requirements: [], approvals: [] }))
  assert.equal(s.goals.get(agent)?.phase, 'active')
  const words = Math.ceil(40 / WORDS_ONLY_STEPS)
  for (let turn = 1; turn < words; turn++) {
    s.commit(agent.session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
    await s.settle()
  }
  assert.equal(injected(agent, 'notice').length, 0)
  s.commit(agent.session, { type: 'turn/end', data: { turn: words, reason: { kind: 'completed' } } })
  await s.settle()
  const notice = injected(agent, 'notice')
  assert.equal(notice.length, 1)
  assert.match(notice[0]!.text, /A round that ends with words only, without a tool call, counts as several steps\./u)
  assert.equal(extra(s, 'wordsOnlyRounds'), words)
  restoreBody(s)
})

test('a campaign stage the root drives has the wide window: a notice that names the stage at 80 steps and a pause at 120 (P3R4-5)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await campaignRun(s, agent)
  await withBody(s, agent, body => ({ ...body, approvals: [], campaign: campaignOf('design', 10) }))
  agent.status = 'running'
  steps(s, agent, TASK_STALL_NOTICE_STEPS, 0)
  await s.settle()
  const notice = injected(agent, 'notice')
  assert.equal(notice.length, 1)
  assert.match(notice[0]!.text, /^This campaign made no progress in 80 steps of the design stage/u)
  steps(s, agent, TASK_STALL_PAUSE_STEPS - TASK_STALL_NOTICE_STEPS, 1000)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(nowCard(s, agent)?.title, 'Paused: no progress on the campaign')
  // Its own run record note, code and transcript line (H2-14): after a restart the same card comes back, not the task card.
  assert.equal(lastRun(s)?.note, 'No campaign progress in the design stage after 120 steps')
  assert.equal((lastRun(s) as { code?: string }).code, 'campaign-stalled:design:120')
  assert.ok(cards(agent).some(text => /^The AIDLC run paused after 120 steps with no progress on the campaign in the design stage, \d\d:\d\d\./u.test(text)), cards(agent).join(' | '))
  assert.ok(!cards(agent).some(text => /with no progress, \d\d:\d\d|with no progress on Task/u.test(text)))
  assert.equal(pausedFromRecord(lastRun(s)!.note as string, undefined, null, AT, 512).card?.title, 'Paused: no progress on the campaign')
  restoreBody(s)
  // The stage the engine drives has no window of the loop.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  await campaignRun(t, other)
  await withBody(t, other, body => ({ ...body, approvals: [], campaign: campaignOf('running', 10) }))
  other.status = 'running'
  steps(t, other, TASK_STALL_PAUSE_STEPS, 0)
  await t.settle()
  assert.equal(injected(other, 'notice').filter(entry => entry.text.startsWith('This campaign made no progress')).length, 0)
  restoreBody(t)
})

test('a gate that regresses or flaps does not start the window of a run with tasks again; only a verdict that improves does, once (P3R4-6)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const task = workingTask(s.setup.runtime.body(agent.session))!
  const gate = (status: 'pass' | 'fail') => (body: AidlcBody): AidlcBody => ({
    ...body, tasks: body.tasks!.map(entry => (entry.id !== task.id ? entry : { ...entry, gates: entry.gates.map(g => (g.key === 'implementation' ? { ...g, status } : g)) })),
  })
  await withBody(s, agent, gate('pass'))
  agent.status = 'running'
  steps(s, agent, TASK_STALL_NOTICE_STEPS - 1, 0)
  await s.settle()
  // Regression, then back to pass: neither is progress any more.
  await withBody(s, agent, gate('fail'))
  await withBody(s, agent, gate('pass'))
  assert.equal(injected(agent, 'notice').length, 0)
  steps(s, agent, 1, 500)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1, 'the window was not started again by the flap')
  restoreBody(s)
})

test('a kit wait that begins inside a running turn: after KIT_WAIT_STEPS more steps the host stops the turn, and its end is not a person stop (P3R4-6)', async () => {
  let down = false
  const answer: Answer = (workspace, call, signal) => (down && call.kind === 'status' ? failed('status', 'kit-timeout', 'aidlc status timed out after 30 s') : quiet(workspace, call, signal))
  const s = await setupLoop({ answer })
  const agent = await s.root()
  const cancels: unknown[] = []
  ;(agent as unknown as { cancel(reason: unknown): void }).cancel = reason => { cancels.push(reason) }
  agent.status = 'running'
  down = true
  s.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
  await s.setup.runtime.hubs.get(s.setup.runtime.rootOf(agent.session))!.scheduler.refreshStatus()
  for (let i = 0; i < 4; i++) await s.settle()
  assert.equal(s.goals.get(agent)?.blockedReason?.code, 'aidlc-kit', 'fixture: the run waits for the kit')
  steps(s, agent, KIT_WAIT_STEPS - 1, 0)
  await s.settle()
  assert.equal(cancels.length, 0)
  steps(s, agent, 1, 100)
  await s.settle()
  assert.equal(cancels.length, 1, 'the host stopped the turn')
  assert.equal(extra(s, 'kitWaitStops'), 1)
  steps(s, agent, 5, 200)
  await s.settle()
  assert.equal(cancels.length, 1, 'once per wait')
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await s.settle()
  assert.equal(s.loop.memoryOf('s1').lastEnd?.kind, 'aborted:host')
  assert.notEqual(s.loop.memoryOf('s1').paused?.reason, 'person')
})

// ---- requests: A06 item 3, A13 item 37, A13 item 38 ------------------------------------------------------------------

test('a workspace summary that learned nothing is not kept: the next message scans again (requests/A06.md item 3)', async () => {
  let scans = 0
  let empty = true
  const summary = () => ({ source: 'walk', paths: empty ? 0 : 12, truncated: empty, languages: [], code: { files: 0, lines: 0, estimated: false }, projects: [] })
  const start = new AutoStart({ host: {} as never, ask: null, now: () => 0, summarize: async () => { scans += 1; return summary() as never } })
  await start.summaryFor('/w')
  await new Promise(resolve => setImmediate(resolve))
  await start.summaryFor('/w')
  assert.equal(scans, 2, 'an empty scan is dropped')
  empty = false
  await new Promise(resolve => setImmediate(resolve))
  await start.summaryFor('/w')
  await new Promise(resolve => setImmediate(resolve))
  await start.summaryFor('/w')
  assert.equal(scans, 3, 'a real summary is kept for its minute')
})

test('one borderline call per agent and message: the campaign host and the loop share it; another message or a failed call asks again (requests/A13.md item 37)', async () => {
  let calls = 0
  let answer: string | null = '{"needs_plan": true}'
  const ask = async () => { calls += 1; return answer }
  const agent = { id: 'a1' } as never
  const request = { system: 'sys', user: 'Port the parser to Rust.', maxOutputTokens: 64 } as never
  const [first, second] = await Promise.all([askBorderline(ask, agent, request), askBorderline(ask, agent, request)])
  assert.equal(calls, 1)
  assert.equal(first, second)
  await askBorderline(ask, agent, request)
  assert.equal(calls, 1, 'the answer is kept')
  await askBorderline(ask, agent, { system: 'sys', user: 'Something else.', maxOutputTokens: 64 } as never)
  assert.equal(calls, 2)
  answer = null
  const other = { id: 'a2' } as never
  await askBorderline(ask, other, request)
  await new Promise(resolve => setImmediate(resolve))
  await askBorderline(ask, other, request)
  assert.equal(calls, 4, 'a failed call is not kept')
})

test('module task design approvals of a campaign whose design is approved hold nothing; the campaign design approval and general runs still do (requests/A13.md item 38)', () => {
  const design = (task: number): Approval => ({ id: `design:${String(task)}`, nonce: '', kind: 'design', task, gate: 'design', run: null, node: null, question: null, options: [], command: null })
  const campaignDesign: Approval = { id: 'campaign-design:camp-1', nonce: '', kind: 'design', task: null, gate: 'design', run: 'camp-1', node: null, question: null, options: [], command: null }
  const body = (stage: Campaign['stage']): AidlcBody => ({
    approvals: [design(7), design(8), campaignDesign],
    tasks: [{ id: 7, module: 'parser' }, { id: 8, module: null }],
    campaign: { stage },
  }) as unknown as AidlcBody
  const run = (kind: string, id: string): RunInfo => ({ id, kind, state: 'waiting_human' }) as unknown as RunInfo
  assert.deepEqual(heldApprovals(run('translation', 'camp-1'), body('running')).map(entry => entry.id), ['design:8', 'campaign-design:camp-1'])
  assert.deepEqual(heldApprovals(run('translation', 'camp-1'), body('integrating')).map(entry => entry.id), ['design:8', 'campaign-design:camp-1'])
  assert.deepEqual(heldApprovals(run('translation', 'camp-1'), body('design')).map(entry => entry.id), ['design:7', 'design:8', 'campaign-design:camp-1'], 'before the campaign design is approved')
  assert.deepEqual(heldApprovals(run('general', 'run-1'), body('running')).map(entry => entry.id), ['design:7', 'design:8', 'campaign-design:camp-1'], 'a general run is unchanged')
})

// ---- r5-r2: the goal port never throws at construction -------------------------------------------------------------

test('the goal port of a goals service without complete is built, works for every method it has and pauses as the host (r5-r2, campaign-host FakeGoals)', () => {
  const view: GoalViewLike = { id: 'goal-1', revision: 1, objective: 'x', phase: 'active', maxGoalRounds: 64, roundsStarted: 0, activation: 'armed' }
  const seen: string[] = []
  let host = false
  // A class instance: the methods live on the prototype and read `this`, as a real service does.
  class Partial {
    readonly view = view
    get(): GoalViewLike { seen.push('get'); return this.view }
    create(): GoalViewLike { seen.push('create'); return this.view }
    edit(): GoalViewLike { seen.push('edit'); return this.view }
    pause(): GoalViewLike { seen.push(`pause:${host ? 'host' : 'agent'}`); return this.view }
    resume(): GoalViewLike { seen.push('resume'); return this.view }
    block(): GoalViewLike { seen.push('block'); return this.view }
  }
  const goals = new Partial() as unknown as LoopGoals
  const ctx = { agents: { withoutInitiator<T>(work: () => T): T { host = true; try { return work() } finally { host = false } } } }
  const port = hostGoals(ctx, goals)
  assert.ok(port !== null, 'built without throwing')
  const agent = {} as never
  assert.equal(port.get(agent), view)
  port.create(agent, { objective: 'x' })
  port.edit(agent, view, {})
  port.pause(agent, view)
  port.resume(agent, view)
  port.block(agent, view, { code: 'aidlc-gate', message: 'm' })
  assert.deepEqual(seen, ['get', 'create', 'edit', 'pause:host', 'resume', 'block'])
  // The missing method fails only when it is called, as the raw service would.
  assert.throws(() => port.complete(agent, view), TypeError)
  // A method added to the service later is found when it is called.
  ;(goals as unknown as { complete(): GoalViewLike }).complete = () => { seen.push('complete'); return view }
  assert.equal(port.complete(agent, view), view)
  assert.equal(seen.at(-1), 'complete')
})
