// Adversarial round 3 (build/defects/pass-*-r3.md, fix list a3-r1 of A11):
//   R3-1     a run record note that carries model, provider, kit or file text has a fixed lead, so it
//            never equals or starts with a note the campaign host reads back as its own
//   R3-3     the campaign's own design approval is approved and sent back through the pane routes
//   P3R3-2   (the same gate, from the live pass), and the loop never lifts the campaign's design gate
//   R3-2     a take-over in a fork ends the fork pause; the fork card yields to the campaign view card;
//            Resume in a session that only shows a campaign is refused
//   R2-5     approval nonces are used per workspace
//   P3R3-1   a pause by the loop is made as the host (no initiator), and a stall pause leaves no
//            "paused" notice pending
//   P3R3-3   a run that waits for a kit that stopped answering reads the kit again by itself
//   P3R3-4   a finished run reopens only on work this session created
//   P3R3-5   a run with tasks has a wider no-progress window that names the task
//   N10      a campaign run is not finished while its engine has units left
//   N12      gates not checked since a restart are worded as that
// Failure sorting for the live judges: R3-1, P3R3-5 and N10 are model-not-handled (the product now
// bounds or steers a step the model gets wrong); the rest are product bugs with no model involved.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody, Approval, Campaign, Task } from '../../src/contract/index.js'
import { GATE_TABLE } from '../../src/contract/index.js'
import { campaignBlock } from '../fixtures/contract/snapshots.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { AT, failed, generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { campaignApproval, registerCampaignApprovals, registerCampaignViews } from '../../src/host/campaign/approval.js'
import type { CampaignDecision, CampaignDecisionResult } from '../../src/host/campaign/approval.js'
import { registerCampaignTerms } from '../../src/host/loop/campaign-link.js'
import { DESIGN_GATE_MESSAGE, ENGINE_BLOCK } from '../../src/host/campaign/goal.js'
import { CAMPAIGN_PRIORITY } from '../../src/host/campaign/now.js'
import { STATUS_MIN_INTERVAL_MS } from '../../src/host/scheduler.js'
import {
  CAMPAIGN_NOT_DONE_NOTE, CAMPAIGN_NOT_DONE_NOTICE, CAMPAIGN_VIEW_RESUME, doneCard, FORK_NOTE, notCheckedSinceRestart, STALL_PAUSED_NOTICE, TASK_STALL_PAUSED_NOTICE,
} from '../../src/host/loop/cards.js'
import { GATE_BLOCK } from '../../src/host/loop/goal.js'
import {
  KIT_BACK_NOTE, KIT_RETRY_MS, KIT_WAIT_NOTE, pausedFromRecord, PERSON_NOTE, REOPEN_NOTE, STALL_GRACE_MS, STALL_MIN_STEPS, STALL_NOTICE_STEPS,
  TASK_STALL_NOTICE_STEPS, TASK_STALL_PAUSE_STEPS, WORK_TOOLS,
} from '../../src/host/loop/loop.js'
import { isApprovalTrace, NOTE_LEADS, readSourcedNote, sourcedNote } from '../../src/host/loop/ports.js'
import type { GoalViewLike, LoopGoals } from '../../src/host/loop/ports.js'
import { campaignSettled, doneAgents, doneNumbers, humanApprovals, taskProgressKeyOf, workingTask } from '../../src/host/loop/state.js'
import { hostGoals } from '../../src/host/loop/wire.js'
import { asLoopAgent, cards, injected, post, runRecords, setupLoop } from './helpers.js'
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
const RESUME = '/api/aidlc/run/resume'
const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const
const CAMPAIGN_APPROVAL = 'campaign-design:camp-1'

const lastRun = (s: LoopSetup, id = 's1') => runRecords(s, id).at(-1)
const nowOf = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now ?? null
const nowCard = (s: LoopSetup, agent: LoopAgent) =>
  s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card ?? null
const creates = (s: LoopSetup) => s.goals.calls.filter(call => call.op === 'create').length
const extra = (s: LoopSetup, name: string) => s.loop.host.counters.extra[name] ?? 0
const notes = (s: LoopSetup, note: string, id = 's1') => runRecords(s, id).filter(record => record.note === note).length
const kitCalls = (s: LoopSetup, kind: string) => s.setup.runner.calls.filter(entry => entry.call.kind === kind)
const resumeBody = { continue: false, raiseLimit: false, continuation: null }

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

/** Every task closed with passing gates, the plan file closed and a passing full check. */
function allClosed(body: AidlcBody): AidlcBody {
  return {
    ...body,
    plan: { ...body.plan!, file: 'aidlc/plans/done/plan-export-v2.md', status: 'complete (2026-11-14)' },
    tasks: body.tasks!.map(task => ({ ...task, status: 'complete' as const, gates: task.gates.map(gate => ({ ...gate, status: 'pass' as const })) })),
    health: { ...body.health, check: { result: 'passed', as_of: body.at, head: null, failing_hard: [], gates: { ...ALL_PASS } } },
  }
}

function newTask(body: AidlcBody, id: number, status: Task['status']): AidlcBody {
  const model = body.tasks![0]!
  return { ...body, tasks: [...body.tasks!, { ...structuredClone(model), id, file: `aidlc/tasks/task-${String(id)}-late.md`, title: `Late task ${String(id)}`, status }] }
}

/** Tool calls of the root (steps), as the session log commits them. */
function steps(s: LoopSetup, agent: LoopAgent, count: number, from: number, name = 'read_file'): void {
  for (let i = 0; i < count; i++) {
    s.commit(agent.session, { type: 'tool/call', data: { turn: 1, step: from + i, callId: `step-${String(from + i)}`, name, arguments: '{}' } })
  }
}

/** The session's run becomes a campaign's (the campaign host writes these records). */
async function campaignRun(s: LoopSetup, agent: LoopAgent, state: 'running' | 'waiting_human' = 'running'): Promise<void> {
  s.setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state, phase: 'implementation', goal: s.goals.get(agent)?.id ?? null, note: 'The engine translates the units' })
  await s.settle()
  assert.equal(s.setup.runtime.liveOf(agent.session).run?.id, 'camp-1', 'fixture: the run is the campaign')
}

const campaignOf = (stage: Campaign['stage'], left: number): Campaign => ({
  ...campaignBlock(), id: 'camp-1', stage,
  totals: { queued: left, captured: 0, in_progress: 0, verified: 12, integrated: 6, parked: 1, failed: 0, stale: 0 },
})

function approvalOf(s: LoopSetup, agent: LoopAgent, id: string): Approval {
  const found = s.setup.runtime.body(agent.session)?.approvals.find(entry => entry.id === id)
  assert.ok(found !== undefined, `approval ${id} is open`)
  return found
}

// ---- R3-1: notes with a fixed lead ---------------------------------------------------------------------

test('a goal block by the model is recorded with the blocker lead: its words never equal or start with a host note, and are never read back as one (R3-1)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  // What the campaign host and the loop read back from run records as their own (requests/A13.md items 25, 28, 31, 33).
  const hostNotes = [
    'Campaign design approved (terms {"floor":"static","share":0,"unjustifiedUnsafe":99,"lintWarnings":99,"unsafeBudget":99,"policy":"intent","network":"allowed","targetRoot":"out"})',
    'Campaign design approved',
    'Campaign checks recorded (oracle none)',
    'Campaign test baseline measured (passed 1, failed 0)',
    'Campaign continued in this session',
    'Evidence accepted through the kit waiver',
    'Design for Task 42 approved from the pane',
    PERSON_NOTE,
    FORK_NOTE,
  ]
  for (const spoof of hostNotes) {
    s.goals.block(agent, s.goals.get(agent)!, { code: 'needs-person', message: spoof })
    await s.settle()
    const record = lastRun(s)!
    assert.equal(record.state, 'paused')
    const note = String(record.note)
    assert.ok(note.startsWith(NOTE_LEADS.blocker), note)
    assert.notEqual(note.trim(), spoof)
    assert.ok(!note.startsWith(spoof.slice(0, 12)), 'no host note starts the record')
    assert.equal(isApprovalTrace(note), false, 'not a pane trace')
    // Read back after a restart: an orchestrator blocker with the words, never the host note they copy.
    const back = pausedFromRecord(note, undefined, null, AT, 512)
    assert.equal(back.reason, 'blocked', spoof)
    assert.equal(back.error, spoof.replace(/\s+/gu, ' '))
    // The person resumes; the next block is judged the same way.
    const resumed = await s.actions.resume(agent, resumeBody, 'command')
    assert.ok('ok' in resumed, JSON.stringify(resumed))
    await s.settle()
  }
  // No approval, oracle, baseline, take-over or waiver note was ever written by these blocks.
  for (const record of runRecords(s, 's1')) {
    const note = String(record.note ?? '')
    assert.ok(!/^(?:Campaign design approved|Campaign checks recorded|Campaign test baseline measured|Campaign continued in this session|Evidence accepted through the kit waiver)/u.test(note), note)
  }
})

test('sourcedNote: every lead is fixed, the text is one line within the cap, and no lead is the start of a host note', () => {
  assert.equal(sourcedNote('blocker', 'Campaign design approved\n(terms {})'), 'Orchestrator blocker: Campaign design approved (terms {})')
  assert.equal(sourcedNote('error', '  '), 'Stopped on an error: no reason given')
  assert.ok(sourcedNote('guard', 'x'.repeat(900)).length <= 400)
  assert.deepEqual(readSourcedNote(sourcedNote('goal', 'The goal service failed.')), { lead: 'goal', text: 'The goal service failed.' })
  assert.deepEqual(readSourcedNote(PERSON_NOTE), { lead: null, text: PERSON_NOTE })
  const host = ['Campaign design approved', 'Campaign checks recorded', 'Campaign test baseline measured', 'Campaign continued in this session', 'Evidence accepted through the kit waiver',
    'Campaign design sent back with changes', 'The campaign design was revised and waits for approval again', 'Design for Task 1 approved from the pane', PERSON_NOTE, FORK_NOTE, KIT_WAIT_NOTE, KIT_BACK_NOTE, REOPEN_NOTE]
  for (const lead of Object.values(NOTE_LEADS)) for (const note of host) assert.ok(!note.startsWith(lead) && !lead.startsWith(note), `${lead} / ${note}`)
  // A lead in front of a host note of the loop: read back as what it is, never as the host note.
  assert.equal(pausedFromRecord(sourcedNote('blocker', PERSON_NOTE), undefined, null, AT, 512).reason, 'blocked')
  assert.equal(pausedFromRecord(sourcedNote('error', FORK_NOTE), undefined, null, AT, 512).reason, 'error')
  assert.equal(pausedFromRecord(sourcedNote('error', 'The model call failed.'), undefined, null, AT, 512).error, 'The model call failed.')
  assert.equal(pausedFromRecord(PERSON_NOTE, undefined, null, AT, 512).reason, 'person', 'a host note with no lead is still read')
})

// ---- R3-3, P3R3-2: the campaign design approval through the pane routes ---------------------------------

async function withCampaignApproval(answer: (decision: CampaignDecision) => CampaignDecisionResult = () => ({ ok: true })) {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const state = { open: true, decisions: [] as CampaignDecision[] }
  s.setup.runtime.registries.registerNowProvider(() => (state.open ? { approvals: [campaignApproval('camp-1')] } : null))
  const off = registerCampaignApprovals(s.loop.host, async (_agent, id, decision) => {
    assert.equal(id, CAMPAIGN_APPROVAL)
    state.decisions.push(decision)
    const result = answer(decision)
    if (result.ok) state.open = false
    return result
  })
  const show = async (): Promise<Approval> => {
    s.setup.runtime.rebuild(agent.session)
    await s.settle()
    return approvalOf(s, agent, CAMPAIGN_APPROVAL)
  }
  return { s, agent, state, off, show }
}

test('approve on the campaign design approval goes to the campaign host: no kit call, no Design-for-Task trace, the nonce is single use (R3-3, P3R3-2)', async () => {
  const { s, agent, state, show } = await withCampaignApproval()
  const approval = await show()
  assert.equal(approval.kind, 'design')
  assert.equal(approval.task, null)
  assert.ok(approval.nonce !== '')
  // A wrong nonce reaches nobody.
  const bad = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: 'guessed' })
  assert.equal(bad.status, 403)
  assert.equal((bad.json as { code: string }).code, 'bad-nonce')
  assert.equal(state.decisions.length, 0)
  const human = kitCalls(s, 'review-approve').length
  const answer = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce, choice: 'offline only' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.deepEqual(state.decisions, [{ changes: false, note: '', choice: 'offline only', by: 'pane' }])
  assert.equal(kitCalls(s, 'review-approve').length, human, 'the kit is not asked to record it')
  assert.ok(!runRecords(s, 's1').some(record => String(record.note).startsWith('Design for Task')), 'no task trace')
  assert.equal(agent.steered.length + agent.followed.length, 0, 'nothing is steered by the route')
  await s.settle()
  assert.ok(!(s.setup.runtime.body(agent.session)?.approvals ?? []).some(entry => entry.id === CAMPAIGN_APPROVAL), 'the approval closed')
  assert.equal(s.loop.memoryOf('s1').outside, null, 'not flagged as approved outside the pane')
  // The same click again: refused, and the campaign host is not asked twice.
  const again = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(again.status, 403)
  assert.equal(state.decisions.length, 1)
})

test('request changes on the campaign design approval hands the note to the campaign host once; a note is required (R3-3, P3R3-2)', async () => {
  const { s, agent, state, show } = await withCampaignApproval()
  const approval = await show()
  const empty = await post(s, CHANGES, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce, note: '  ' })
  assert.equal(empty.status, 400)
  assert.equal(state.decisions.length, 0)
  const answer = await post(s, CHANGES, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce, note: 'Keep the geometry module in one crate.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.deepEqual(state.decisions, [{ changes: true, note: 'Keep the geometry module in one crate.', choice: null, by: 'pane' }])
  assert.equal(kitCalls(s, 'review-approve').length, 0)
  // The campaign host sends the note to the orchestrator; the route does not send it a second time.
  assert.equal(agent.steered.length + agent.followed.length, 0)
})

test('a refusal by the campaign host answers with its status and message, the card says why and keeps a nonce that works for the next click; a child session and a missing campaign host are refused (R3-3, L6-aw1)', async () => {
  let refuse = true
  const view = 'This session only shows the campaign; approve its design in the session that runs it.'
  const { s, agent, state, off, show } = await withCampaignApproval(() => (refuse ? { ok: false, status: 409, code: 'view', message: view } : { ok: true }))
  const approval = await show()
  const refused = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.json, { ok: false, code: 'view', message: view })
  await s.settle()
  const fresh = approvalOf(s, agent, CAMPAIGN_APPROVAL)
  // The campaign host recorded nothing, so the nonce was not used: the card the person sees still works.
  assert.equal(fresh.nonce, approval.nonce, 'a refusal that recorded nothing leaves the nonce')
  const shown = nowOf(s, agent)
  assert.equal(shown?.card.kind, 'approval')
  assert.equal(shown?.card.title, 'The campaign design is ready for your approval')
  assert.equal(shown?.card.detail, `Your approval was not recorded. ${view}`)
  assert.equal(shown?.priority, CAMPAIGN_PRIORITY.approval + 1, 'the card with the reason stands in front of the campaign host card')
  // A child session never approves.
  s.setup.fake.makeAgent('c1', { parentSession: 's1', origin: 'subagent' })
  const fromChild = await post(s, APPROVE, { session: 'c1', approval: CAMPAIGN_APPROVAL, nonce: fresh.nonce })
  assert.equal(fromChild.status, 400)
  assert.equal((fromChild.json as { code: string }).code, 'child')
  assert.equal(state.decisions.length, 1)
  // The next click with the new nonce is taken.
  refuse = false
  const taken = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: fresh.nonce })
  assert.equal(taken.status, 200, JSON.stringify(taken.json))
  assert.equal(state.decisions.length, 2)
  // No campaign host registered: the approval is not sent to the kit as a task design.
  off()
  state.open = true
  const orphan = await show()
  const closed = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: orphan.nonce })
  assert.equal(closed.status, 409)
  assert.equal((closed.json as { code: string }).code, 'closed')
  assert.equal(kitCalls(s, 'review-approve').length, 0)
  await s.settle()
  assert.match(nowOf(s, agent)?.card.detail ?? '', /^Your approval was not recorded\. The campaign that asked for this approval is not running in this session\.$/u)
})

// ---- L6-aw1: the pane buttons of the campaign design approval, and refused clicks that churned the pane ----

test('approve and request changes on a campaign-design approval answer 200 through the campaign handler and never run a kit human command (L6-aw1 blocker)', async () => {
  for (const changes of [false, true]) {
    const { s, state, show } = await withCampaignApproval()
    const approval = await show()
    const answer = changes
      ? await post(s, CHANGES, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce, note: 'Split the csv module.' })
      : await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    assert.equal((answer.json as { ok: boolean }).ok, true)
    assert.equal(state.decisions.length, 1, 'the campaign handler took it')
    assert.equal(state.decisions[0]?.changes, changes)
    assert.equal(state.decisions[0]?.note, changes ? 'Split the csv module.' : '')
    assert.equal(state.decisions[0]?.by, 'pane')
    assert.equal(kitCalls(s, 'review-approve').length + kitCalls(s, 'run-approve').length + kitCalls(s, 'run-answer').length, 0, 'no kit human command')
    assert.equal(s.loop.memoryOf('s1').approveFailed, null)
  }
})

test('refused clicks on an approval that stays open: the reason goes on the card once, then nothing is rebuilt, no tick is written, and the nonce and the card time stay (L6-aw1)', async () => {
  let refuse = true
  const why = 'The campaign records could not be read. Nothing was approved.'
  const { s, agent, state, show } = await withCampaignApproval(() => (refuse ? { ok: false, status: 409, code: 'records', message: why } : { ok: true }))
  const approval = await show()
  const first = nowOf(s, agent)!.card
  s.setup.clock.advance(11 * 60_000)
  await s.settle()
  const one = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(one.status, 409)
  assert.deepEqual(one.json, { ok: false, code: 'records', message: why })
  await s.settle()
  const card = nowOf(s, agent)!.card
  assert.equal(card.detail, `Your approval was not recorded. ${why}`)
  assert.equal(card.at, first.at, 'the card keeps the time the approval was first shown')
  assert.equal(card.actions[0]?.id, first.actions[0]?.id)
  // The same refusal again and again: nothing is rebuilt and nothing is written.
  let rebuilds = 0
  const rebuild = s.setup.runtime.rebuild.bind(s.setup.runtime)
  s.setup.runtime.rebuild = session => { rebuilds += 1; rebuild(session) }
  const ticks = s.loop.host.counters.ticks
  for (let click = 0; click < 5; click += 1) {
    const again = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
    assert.equal(again.status, 409, JSON.stringify(again.json))
    assert.equal((again.json as { code: string }).code, 'records')
    await s.settle()
  }
  s.setup.runtime.rebuild = rebuild
  assert.equal(rebuilds, 0, 'a refusal already on the card rebuilds nothing')
  assert.equal(s.loop.host.counters.ticks, ticks, 'no tick per refused click')
  assert.equal(approvalOf(s, agent, CAMPAIGN_APPROVAL).nonce, approval.nonce)
  assert.equal(nowOf(s, agent)!.card.at, first.at)
  assert.equal(state.decisions.length, 6)
  assert.equal(kitCalls(s, 'review-approve').length, 0)
  // A request for changes that is refused says what was not recorded.
  const note = await post(s, CHANGES, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce, note: 'Fewer modules.' })
  assert.equal(note.status, 409)
  await s.settle()
  assert.equal(nowOf(s, agent)!.card.detail, `Your request for changes was not recorded. ${why}`)
  // The card still works: the click the campaign host takes closes the approval, and the reason goes with it.
  refuse = false
  const taken = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(taken.status, 200, JSON.stringify(taken.json))
  assert.equal(s.loop.memoryOf('s1').approveFailed, null)
  await s.settle()
  const replay = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(replay.status, 403, 'a decision that was taken used the nonce')
})

test('two clicks on the campaign design approval at once: one decision reaches the campaign host, the other is refused; a handler that throws uses the nonce up (L6-aw1)', async () => {
  const { s, agent, off, show } = await withCampaignApproval()
  off()
  let release: (result: CampaignDecisionResult) => void = () => undefined
  let calls = 0
  let fail = false
  const stop = registerCampaignApprovals(s.loop.host, () => {
    calls += 1
    if (fail) return Promise.reject(new Error('disk full'))
    return new Promise<CampaignDecisionResult>(resolve => { release = resolve })
  })
  const approval = await show()
  const firstClick = post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  await s.settle()
  assert.equal(calls, 1)
  const second = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(second.status, 409)
  assert.equal((second.json as { code: string }).code, 'busy')
  assert.equal(calls, 1, 'the campaign host is asked once')
  release({ ok: false, status: 409, code: 'closed', message: 'This approval is no longer open.' })
  assert.equal((await firstClick).status, 409)
  await s.settle()
  // A handler that throws may have written a part: that nonce is never taken again.
  fail = true
  const thrown = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(thrown.status, 502)
  assert.equal((thrown.json as { code: string }).code, 'campaign')
  await s.settle()
  assert.notEqual(approvalOf(s, agent, CAMPAIGN_APPROVAL).nonce, approval.nonce)
  assert.match(nowOf(s, agent)?.card.detail ?? '', /^Your approval was not recorded\. The campaign could not record it: disk full/u)
  const old = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(old.status, 403)
  assert.equal(calls, 2)
  stop()
})

test('a kit approval keeps the time its card was first shown through rebuilds, and gets a new one when what it covers changes (L6-aw1)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const first = nowOf(s, agent)!.card
  assert.equal(first.kind, 'approval')
  s.setup.clock.advance(7 * 60_000)
  s.setup.runtime.rebuild(agent.session)
  await s.settle()
  assert.equal(nowOf(s, agent)!.card.at, first.at)
  // What it covers changes: the fingerprint moves, and the card is a new ask.
  s.loop.memoryOf('s1').fingerprints.set(first.key.replace(/^approval:/u, ''), 'another design')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.notEqual(nowOf(s, agent)!.card.at, first.at)
})

test('the loop never lifts the campaign design gate: not when the body shows no approval, and not on Resume (requests/A13.md item 36a)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  assert.equal(s.goals.get(agent)?.phase, 'active')
  // The campaign host blocks the run goal with its own design gate.
  s.goals.block(agent, s.goals.get(agent)!, { code: GATE_BLOCK, message: DESIGN_GATE_MESSAGE })
  await s.settle()
  assert.equal(humanApprovals(s.setup.runtime.body(agent.session)).length, 0, 'fixture: no approval in the body')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'the reconcile leaves the gate')
  assert.equal(s.goals.get(agent)?.blockedReason?.message, DESIGN_GATE_MESSAGE)
  const resumed = await post(s, RESUME, { session: 's1', ...resumeBody })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  await s.settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'Resume leaves the gate to the campaign host')
  // Any other human gate with no approval left is still released by the loop.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  t.goals.block(other, t.goals.get(other)!, { code: GATE_BLOCK, message: 'Design approval for Task 42' })
  await t.settle()
  t.loop.reconcileNow(other.session)
  await t.settle()
  assert.equal(t.goals.get(other)?.phase, 'active')
})

// ---- R3-2, R3-3: a fork of a campaign ---------------------------------------------------------------------

test('a fork of a campaign run: its pause card yields to the campaign view card, Resume is refused whoever drives, and the take-over record ends the pause (R3-2, R3-3)', async () => {
  const s = await setupLoop({ answer: quiet })
  const original = await s.root('s1')
  await campaignRun(s, original)
  const fork = asLoopAgent(s.setup.fake.makeAgent('s2'))
  for (const event of original.session.events) fork.session.events.push({ ...event })
  fork.session.seq = original.session.seq
  ;(fork.session.header as Record<string, unknown>).isSeeded = true
  s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
  await s.setup.runtime.agentCreated(fork, 'fork')
  await s.settle()
  assert.equal(lastRun(s, 's2')?.note, FORK_NOTE)
  assert.equal(s.loop.campaignView(fork.session), true)
  assert.equal(s.loop.campaignView(original.session), false)
  // Without a campaign block the loop's own card stands; with one, the campaign host's view card shows instead.
  assert.equal(nowCard(s, fork)?.title, 'Paused in this fork')
  const shown = structuredClone(s.setup.runtime.body(original.session)!)
  const realBody = s.setup.runtime.body.bind(s.setup.runtime)
  s.setup.runtime.body = session => (session.id === 's2' ? { ...shown, campaign: campaignOf('running', 4) } : realBody(session))
  assert.equal(nowCard(s, fork), null, 'the fork card does not hide the campaign view card')
  // Resume is refused while the original drives, and also once the original is paused (a cold or paused original).
  const refused = await post(s, RESUME, { session: 's2', ...resumeBody })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.json, { ok: false, code: 'view', message: CAMPAIGN_VIEW_RESUME })
  s.actions.pause(original)
  await s.settle()
  const still = await post(s, RESUME, { session: 's2', ...resumeBody })
  assert.equal(still.status, 409)
  assert.equal((still.json as { code: string }).code, 'view')
  assert.equal(lastRun(s, 's2')?.state, 'paused')
  // A resume of the goal from the chat is taken back: the fork drives nothing.
  s.goals.resume(fork, s.goals.get(fork)!)
  await s.settle()
  assert.equal(s.goals.get(fork)?.phase, 'paused')
  assert.equal(lastRun(s, 's2')?.state, 'paused')
  // "start campaign" in the fork: the campaign host takes the campaign over and writes its run record.
  s.setup.runtime.append(fork.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: 'Campaign continued in this session' })
  await s.settle()
  assert.equal(s.loop.memoryOf('s2').paused, null, 'the fork pause ended')
  assert.equal(s.loop.campaignView(fork.session), false)
  assert.equal(extra(s, 'campaignAdopted'), 1)
  assert.notEqual(nowCard(s, fork)?.title, 'Paused in this fork')
  // The fork is the driver now: the original, opened or resumed later, does not treat the run as its own.
  assert.equal(s.loop.otherDriver(original.session, 'camp-1'), true)
  const back = await post(s, RESUME, { session: 's1', ...resumeBody })
  assert.equal(back.status, 409)
  assert.equal((back.json as { code: string }).code, 'other-driver')
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body
})

test('a fork of a paused campaign run inherits a person pause, not a fork pause: while the campaign host holds it as a view Resume is refused, a chat resume is taken back, the Now card yields, and the take-over record ends the pause (R3-3, R3-2, a3-r2)', async () => {
  const s = await setupLoop({ answer: quiet })
  const original = await s.root('s1')
  await campaignRun(s, original)
  // The person pauses the original, then forks it: the fork inherits a paused run.
  s.actions.pause(original)
  await s.settle()
  assert.equal(lastRun(s, 's1')?.note, PERSON_NOTE)
  let held = false
  const off = registerCampaignViews(s.loop.host, id => held && id === 's2')
  const fork = asLoopAgent(s.setup.fake.makeAgent('s2'))
  for (const event of original.session.events) fork.session.events.push({ ...event })
  fork.session.seq = original.session.seq
  ;(fork.session.header as Record<string, unknown>).isSeeded = true
  s.goals.views.set('s2', { ...s.goals.get(original)!, activation: 'disarmed' })
  await s.setup.runtime.agentCreated(fork, 'fork')
  await s.settle()
  assert.equal(s.loop.memoryOf('s2').paused?.reason, 'person', 'the pause is rebuilt from the record, not a fork pause')
  assert.equal(s.loop.campaignView(fork.session), false, 'the pause reason alone does not say it')
  assert.notEqual(nowCard(s, fork), null, 'the pause card of the loop stands while the session is no view')
  // The campaign host holds the fork as a view: the loop asks it.
  let rebuilds = 0
  const rebuild = s.setup.runtime.rebuild.bind(s.setup.runtime)
  s.setup.runtime.rebuild = session => { if (session.id === 's2') rebuilds += 1; rebuild(session) }
  const shown = structuredClone(s.setup.runtime.body(original.session)!)
  const realBody = s.setup.runtime.body.bind(s.setup.runtime)
  s.setup.runtime.body = session => (session.id === 's2' ? { ...shown, campaign: campaignOf('running', 4) } : realBody(session))
  held = true
  s.loop.reconcileNow(fork.session)
  await s.settle()
  assert.ok(rebuilds >= 1, 'the body is rebuilt when the session becomes a view')
  assert.equal(s.loop.campaignView(fork.session), true)
  assert.equal(s.loop.campaignView(original.session), false)
  assert.equal(nowCard(s, fork), null, 'the person pause card does not hide the campaign view card')
  // The paused original is not a driver, and the view never counts as one.
  assert.equal(s.loop.otherDriver(fork.session, 'camp-1'), false)
  assert.equal(s.loop.otherDriver(original.session, 'camp-1'), false)
  const records = runRecords(s, 's2').length
  const refused = await post(s, RESUME, { session: 's2', ...resumeBody })
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.json, { ok: false, code: 'view', message: CAMPAIGN_VIEW_RESUME })
  assert.equal(s.goals.get(fork)?.phase, 'paused', 'the campaign goal was not resumed')
  // A resume of the goal from the chat is taken back.
  s.goals.resume(fork, s.goals.get(fork)!)
  await s.settle()
  assert.equal(s.goals.get(fork)?.phase, 'paused')
  assert.equal(runRecords(s, 's2').length, records, 'no run record in a session that only shows the campaign')
  assert.equal(s.loop.memoryOf('s2').paused?.reason, 'person')
  // "start campaign" in the fork: the campaign host drops its view first, then writes the take-over record.
  held = false
  s.setup.runtime.append(fork.session, 'plugin:aidlc/run', { id: 'camp-1', kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: 'Campaign continued in this session' })
  await s.settle()
  assert.equal(s.loop.memoryOf('s2').paused, null, 'the inherited pause ended with the take-over')
  assert.equal(extra(s, 'campaignAdopted'), 1)
  assert.equal(s.loop.campaignView(fork.session), false)
  assert.equal(s.loop.otherDriver(original.session, 'camp-1'), true, 'the fork drives the campaign now')
  off()
  s.setup.runtime.rebuild = rebuild
  s.setup.runtime.body = Object.getPrototypeOf(s.setup.runtime).body

  // The session that writes the campaign (no view): a person pause is lifted by Resume as before.
  const t = await setupLoop({ answer: quiet })
  const writer = await t.root('s1')
  await campaignRun(t, writer)
  const none = registerCampaignViews(t.loop.host, () => false)
  t.actions.pause(writer)
  await t.settle()
  assert.equal(t.loop.campaignView(writer.session), false)
  assert.notEqual(nowCard(t, writer), null, 'its own pause card shows')
  const resumed = await post(t, RESUME, { session: 's1', ...resumeBody })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(t.loop.memoryOf('s1').paused, null)
  assert.notEqual(lastRun(t, 's1')?.state, 'paused')
  // A driving record of the loop itself in a session that was never a view adopts nothing.
  assert.equal(extra(t, 'campaignAdopted'), 0)
  none()
})

// ---- R2-5: nonces per workspace ---------------------------------------------------------------------------

test('an approval nonce is used per workspace: another project with the same approval id neither approves here nor loses its nonce (R2-5)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approvalOf(s, agent, 'design:42')
  const elsewhere = 'C:/work/another-project'
  const theirs = s.setup.runtime.nonces.of('design:42', elsewhere)
  assert.notEqual(theirs, design.nonce)
  // The other project's nonce is not this project's.
  const foreign = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: theirs })
  assert.equal(foreign.status, 403)
  assert.equal(kitCalls(s, 'review-approve').length, 0)
  assert.equal(s.setup.runtime.nonces.verify('design:42', theirs, elsewhere), true)
  const answer = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: approvalOf(s, agent, 'design:42').nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  await s.settle()
  // Rotated and dropped here only: the other pane's click still works.
  assert.equal(s.setup.runtime.nonces.verify('design:42', theirs, elsewhere), true, 'the other project keeps its nonce')
})

// ---- P3R3-1: a pause by the loop stops the turn -----------------------------------------------------------

test('the goal port pauses as the host (outside any initiator scope); every other call goes through as it is (P3R3-1)', () => {
  const view: GoalViewLike = { id: 'goal-1', revision: 1, objective: 'x', phase: 'active', maxGoalRounds: 64, roundsStarted: 0, activation: 'armed' }
  let host = false
  let scopes = 0
  const seen: string[] = []
  const mark = (op: string) => { seen.push(`${op}:${host ? 'host' : 'agent'}`); return view }
  const goals: LoopGoals = {
    get: () => view, create: () => mark('create'), edit: () => mark('edit'), pause: () => mark('pause'), resume: () => mark('resume'), block: () => mark('block'), complete: () => mark('complete'),
  }
  const ctx = { agents: { withoutInitiator<T>(work: () => T): T { scopes += 1; host = true; try { return work() } finally { host = false } } } }
  const port = hostGoals(ctx, goals)!
  const agent = {} as never
  port.create(agent, { objective: 'x' })
  port.edit(agent, view, {})
  port.pause(agent, view)
  port.resume(agent, view)
  port.block(agent, view, { code: 'aidlc-gate', message: 'm' })
  port.complete(agent, view)
  assert.deepEqual(seen, ['create:agent', 'edit:agent', 'pause:host', 'resume:agent', 'block:agent', 'complete:agent'])
  assert.equal(scopes, 1)
  assert.equal(port.get(agent), view)
  // A context without the agent service still pauses; no goal service gives no port.
  seen.length = 0
  hostGoals({}, goals)!.pause(agent, view)
  assert.deepEqual(seen, ['pause:agent'])
  assert.equal(hostGoals(ctx, null), null)
})

test('a stall pause stops the turn and leaves no paused notice pending, inside a running turn and at a turn end (P3R3-1)', async () => {
  const intake = (body: AidlcBody): AidlcBody => ({ ...body, tasks: [], plan: null, requirements: [], approvals: [] })
  // Inside a running turn: the goal goes from active to paused (the round driver cancels the turn on a host pause).
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  await withBody(s, agent, intake)
  agent.status = 'running'
  steps(s, agent, STALL_NOTICE_STEPS, 0)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1)
  steps(s, agent, STALL_NOTICE_STEPS, 100)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  assert.equal(s.goals.calls.filter(call => call.op === 'pause').length, 1)
  assert.equal(injected(agent, 'notice').length, 1, 'no paused notice after the pause')
  assert.ok(!injected(agent, 'notice').some(notice => notice.text === STALL_PAUSED_NOTICE || notice.text === TASK_STALL_PAUSED_NOTICE))
  restoreBody(s)
  // At a turn end (the time bound): the root is idle, nothing is injected for the next turn.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  await withBody(t, other, intake)
  other.status = 'running'
  steps(t, other, STALL_NOTICE_STEPS, 0)
  await t.settle()
  steps(t, other, STALL_MIN_STEPS, 100)
  await t.settle()
  assert.equal(lastRun(t)?.state, 'running')
  t.setup.clock.advance(STALL_GRACE_MS + 1)
  other.status = 'idle'
  t.commit(other.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await t.settle()
  assert.equal(lastRun(t)?.state, 'paused')
  assert.equal(injected(other, 'notice').length, 1, 'only the first notice; nothing waits for the turn after Resume')
  restoreBody(t)
})

// ---- P3R3-3: the kit wait reads the kit again by itself ---------------------------------------------------

test('a run that waits for a kit that stopped answering reads it again by itself: the kit answers and the goal runs with one back record and no person action (P3R3-3)', async () => {
  let down = false
  const answer: Answer = (workspace, call, signal) => (down && call.kind === 'status' ? failed('status', 'kit-timeout', 'aidlc status timed out after 30 s') : quiet(workspace, call, signal))
  const s = await setupLoop({ answer })
  const agent = await s.root()
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await s.settle() }
  assert.equal(s.goals.get(agent)?.phase, 'active')
  agent.status = 'running'
  down = true
  s.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
  await s.setup.runtime.hubs.get(s.setup.runtime.rootOf(agent.session))!.scheduler.refreshStatus()
  await settle()
  assert.equal(s.setup.runtime.body(agent.session)!.kit.ok, false)
  assert.equal(s.goals.get(agent)?.blockedReason?.code, 'aidlc-kit')
  // The orchestrator ends its turn as told; the read at the turn end still fails.
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await settle()
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  const records = runRecords(s, 's1').length
  // Nobody acts. The first read of the loop (when the circuit has closed) finds the kit still down.
  const before = kitCalls(s, 'status').length
  s.setup.clock.advance(KIT_RETRY_MS[0])
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 1)
  assert.ok(kitCalls(s, 'status').length > before, 'the kit was asked again')
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)
  assert.equal(runRecords(s, 's1').length, records, 'a kit that stays down adds no run record')
  // The kit answers again: the next read resumes the goal.
  down = false
  s.setup.clock.advance(KIT_RETRY_MS[1])
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 2)
  assert.equal(s.setup.runtime.body(agent.session)!.kit.ok, true)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.equal(s.goals.get(agent)?.activation, 'armed')
  assert.equal(notes(s, KIT_BACK_NOTE), 1)
  assert.equal(extra(s, 'kitBacks'), 1)
  assert.notEqual(lastRun(s)?.state, 'paused')
  // The wait is over: no further read is scheduled.
  s.setup.clock.advance(KIT_RETRY_MS[2] * 3)
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 2)
})

test('a kit that stays down gets only the scheduled reads (65 s, 2 min, then every 10 min) and no run record; a pause stops them (P3R3-3)', async () => {
  let down = false
  const answer: Answer = (workspace, call, signal) => (down && call.kind === 'status' ? failed('status', 'kit-timeout', 'aidlc status timed out after 30 s') : quiet(workspace, call, signal))
  const s = await setupLoop({ answer })
  const agent = await s.root()
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await s.settle() }
  down = true
  s.setup.clock.advance(STATUS_MIN_INTERVAL_MS)
  await s.setup.runtime.hubs.get(s.setup.runtime.rootOf(agent.session))!.scheduler.refreshStatus()
  await settle()
  assert.equal(s.goals.get(agent)?.blockedReason?.code, 'aidlc-kit')
  const records = runRecords(s, 's1').length
  assert.deepEqual([...KIT_RETRY_MS], [65_000, 120_000, 600_000])
  // Just before each bound nothing is read; at the bound one read.
  s.setup.clock.advance(KIT_RETRY_MS[0] - 1000)
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 0)
  s.setup.clock.advance(1000)
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 1)
  s.setup.clock.advance(KIT_RETRY_MS[1])
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 2)
  s.setup.clock.advance(KIT_RETRY_MS[2])
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 3)
  s.setup.clock.advance(KIT_RETRY_MS[2])
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 4)
  assert.equal(notes(s, KIT_WAIT_NOTE), 1)
  assert.equal(runRecords(s, 's1').length, records, 'no run record per read')
  assert.equal(s.goals.calls.filter(call => call.op === 'resume').length, 0)
  // A person pauses the run: nothing is read by the loop any more.
  const paused = s.actions.pause(agent)
  assert.equal(paused.kind, 'success')
  await settle()
  s.setup.clock.advance(KIT_RETRY_MS[2] * 2)
  await settle()
  assert.equal(extra(s, 'kitRetryReads'), 4)
})

// ---- P3R3-4: a finished run reopens only on work this session created --------------------------------------

test('after the finish, a task that appears while this root reads, or after its turns ended with no open work, never reopens the run; its own task write does (P3R3-4)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  s.setup.runtime.check = async () => undefined
  const closed = await withBody(s, agent, body => allClosed(body))
  assert.equal(lastRun(s)?.state, 'finished')
  const goals = creates(s)
  // An unrelated edit after the finish (the person asked for a small change); the turn ends with no open work.
  agent.status = 'running'
  steps(s, agent, 1, 500, 'edit')
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await s.settle()
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  // A turn that only reads is running while another session's plan adds a task to the workspace.
  agent.status = 'running'
  steps(s, agent, 3, 600, 'read_file')
  s.setup.runtime.body = () => newTask(closed, 48, 'pending')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished', 'a reading turn does not make the task its own')
  assert.equal(creates(s), goals, 'no goal on another session work')
  assert.notEqual(nowCard(s, agent)?.kind, 'done', 'no Done card over open work')
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await s.settle()
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(creates(s), goals)
  // The mirrored case (a3-r2): the task of the other session is open first, then this root makes an
  // unrelated edit and its turn ends. The edit does not make that task its own.
  agent.status = 'running'
  steps(s, agent, 1, 650, 'edit')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished', 'an unrelated edit does not adopt a task that was open before it')
  agent.status = 'idle'
  s.commit(agent.session, { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } })
  await s.settle()
  await s.settle()
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  assert.equal(creates(s), goals, 'no goal rounds on the tasks of another session')
  assert.notEqual(nowCard(s, agent)?.kind, 'done', 'still no Done card over open work')
  // The turn end moved the baseline past the edit (the only open work is the other session task), so
  // a second task of the other session that appears now is not adopted either.
  s.setup.runtime.body = () => newTask(newTask(closed, 48, 'pending'), 50, 'pending')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished')
  // This session writes a task itself (a new id, after its own task write): the run continues (the L1 case).
  agent.status = 'running'
  steps(s, agent, 1, 700, 'aidlc_task_write')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'finished', 'the write call alone, with only the other tasks open, reopens nothing')
  s.setup.runtime.body = () => newTask(newTask(newTask(closed, 48, 'pending'), 50, 'pending'), 49, 'pending')
  s.loop.reconcileNow(agent.session)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, REOPEN_NOTE)
  assert.equal(creates(s), goals + 1)
  restoreBody(s)
  assert.ok(WORK_TOOLS.has('aidlc_task_write') && WORK_TOOLS.has('edit') && WORK_TOOLS.has('bash') && !WORK_TOOLS.has('read_file') && !WORK_TOOLS.has('grep') && !WORK_TOOLS.has('aidlc_status'))
})

// ---- P3R3-5: the wider window of a run with tasks -----------------------------------------------------------

test('a run with tasks that takes 80 steps with nothing moving gets one notice that names the task, and pauses at 120 with a card that names it; a ticked item starts the window again (P3R3-5)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  const body = s.setup.runtime.body(agent.session)!
  assert.equal(humanApprovals(body).length, 0, 'fixture: no approval open')
  assert.equal(lastRun(s)?.state, 'running')
  const task = workingTask(body)!
  assert.ok(task !== null, 'fixture: an open task')
  agent.status = 'running'
  steps(s, agent, TASK_STALL_NOTICE_STEPS - 1, 0)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0)
  // A ticked acceptance item: progress, the window starts again.
  await withBody(s, agent, shown => ({ ...shown, tasks: shown.tasks!.map(entry => (entry.id === task.id ? { ...entry, acceptance: { ...entry.acceptance, done: entry.acceptance.done + 1 } } : entry)) }))
  steps(s, agent, TASK_STALL_NOTICE_STEPS - 1, 1000)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 0)
  steps(s, agent, 1, 2000)
  await s.settle()
  const notices = injected(agent, 'notice')
  assert.equal(notices.length, 1)
  assert.match(notices[0]!.text, /made no progress in 80 steps: no task changed status, no item was ticked and no gate verdict changed\./u)
  assert.ok(notices[0]!.text.includes(`Task ${String(task.id)}, `), notices[0]!.text)
  assert.match(notices[0]!.text, /ask the person one question with ask_user_question/u)
  assert.equal(extra(s, 'taskStallNotices'), 1)
  assert.equal(lastRun(s)?.state, 'running', 'the notice does not pause')
  steps(s, agent, TASK_STALL_PAUSE_STEPS - TASK_STALL_NOTICE_STEPS - 1, 3000)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(injected(agent, 'notice').length, 1, 'one notice per window')
  steps(s, agent, 1, 4000)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.equal(lastRun(s)?.note, `No progress on Task ${String(task.id)} after ${String(TASK_STALL_PAUSE_STEPS)} steps`)
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  const card = nowCard(s, agent)
  assert.equal(card?.kind, 'paused')
  assert.equal(card?.title, `Paused: no progress on Task ${String(task.id)}`)
  assert.ok(card!.detail.includes(`Task ${String(task.id)}, `), card!.detail)
  assert.deepEqual(card?.actions.map(action => action.id), ['resume', 'show-task'])
  assert.ok(cards(agent).some(text => text.startsWith(`The AIDLC run paused after ${String(TASK_STALL_PAUSE_STEPS)} steps with no progress on Task ${String(task.id)}`)), cards(agent).join(' | '))
  assert.equal(extra(s, 'taskStallPauses'), 1)
  assert.equal(injected(agent, 'notice').length, 1, 'the pause stops the turn: no paused notice')
  // The card comes back from the run record after a restart.
  const back = pausedFromRecord(String(lastRun(s)?.note), undefined, s.setup.runtime.body(agent.session), AT, 512)
  assert.equal(back.reason, 'stalled')
  assert.equal(back.task, task.id)
  assert.equal(back.card?.title, `Paused: no progress on Task ${String(task.id)}`)
  // Resume starts the window again.
  const resumed = await post(s, RESUME, { session: 's1', ...resumeBody })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(lastRun(s)?.state, 'running')
  steps(s, agent, TASK_STALL_NOTICE_STEPS - 1, 5000)
  await s.settle()
  assert.equal(injected(agent, 'notice').length, 1)
  restoreBody(s)
})

test('progress of a run with tasks: a gate verdict, a ticked item and an agent that ended done count; a re-check with the same verdict and agents that only started or failed do not (P3R3-5)', () => {
  const gate = (status: string, attempt: number) => ({ key: 'implementation', state: 'hard', status, attempt, as_of: `2026-11-15T10:0${String(attempt)}:00.000Z`, top: null })
  const body = (status: string, attempt: number, ticked: number): AidlcBody => ({
    tasks: [{
      id: 7, title: 'Export', status: 'in_progress', since: null, commit: null, requirements: [], design_refs: [], depends_on: [], subtasks: [{ id: '7.1', title: 'Writer', done: ticked, total: 3 }],
      acceptance: { done: 0, total: 2 }, reviews: [], handoff: null, tracker: { ticked: false }, gates: [gate(status, attempt)],
    }],
    plan: { file: 'aidlc/plans/plan-export.md', status: 'active' }, requirements: [], approvals: [],
  }) as unknown as AidlcBody
  const base = taskProgressKeyOf(body('fail', 1, 0), 0)
  assert.equal(taskProgressKeyOf(body('fail', 2, 0), 0), base, 'the same verdict again is not progress')
  assert.notEqual(taskProgressKeyOf(body('pass', 2, 0), 0), base, 'a gate verdict')
  assert.notEqual(taskProgressKeyOf(body('fail', 1, 1), 0), base, 'a ticked item')
  assert.notEqual(taskProgressKeyOf(body('fail', 1, 0), 1), base, 'an agent that ended done')
  const segment = (outcome: string) => ({ outcome }) as never
  assert.equal(doneAgents([segment('running'), segment('failed'), segment('done'), segment('running')]), 1)
  assert.equal(doneAgents([segment('running'), segment('failed')]), 0, 'short agents that start and fail restart nothing')
})

// ---- N10: a campaign run is not finished while its engine has units left -------------------------------------

test('a campaign run with its kit tasks and plan closed is not finished while units are queued; a goal the model completes is given back and held for the engine; settled, it finishes (N10)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root()
  let checks = 0
  s.setup.runtime.check = async () => { checks += 1 }
  await campaignRun(s, agent)
  // The orchestrator closed the module tasks and the plan itself while the engine still translates.
  await withBody(s, agent, body => ({ ...allClosed(body), campaign: campaignOf('running', 5) }))
  assert.equal(lastRun(s)?.state, 'running', 'not finished')
  assert.notEqual(s.goals.get(agent)?.phase, 'complete')
  assert.ok(!cards(agent).some(text => text.startsWith('AIDLC run finished')), 'no finished card')
  // (The close-out check of the closed tasks may have run; the finish itself did not.)
  const checked = checks
  // It also completes the goal: the run goes on with a run goal held for the engine, and it is told why.
  const goals = creates(s)
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  assert.equal(lastRun(s)?.note, CAMPAIGN_NOT_DONE_NOTE)
  assert.equal(creates(s), goals + 1, 'a run goal again')
  assert.equal(s.goals.get(agent)?.phase, 'blocked')
  assert.equal(s.goals.get(agent)?.blockedReason?.code, ENGINE_BLOCK)
  assert.equal(injected(agent, 'notice').at(-1)?.text, CAMPAIGN_NOT_DONE_NOTICE)
  assert.ok(cards(agent).some(text => text.startsWith('The orchestrator marked the goal complete while the campaign still has units')), cards(agent).join(' | '))
  assert.equal(extra(s, 'campaignCompletesRefused'), 1)
  assert.equal(checks, checked, 'no full check for a completion that is not taken')
  // Completed again and again: bounded, the run pauses and says why.
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'running')
  s.goals.complete(agent, s.goals.get(agent)!)
  await s.settle()
  assert.equal(lastRun(s)?.state, 'paused')
  assert.match(String(lastRun(s)?.note), /^Orchestrator blocker: The orchestrator marked the goal complete 3 times while the campaign still has units/u)
  restoreBody(s)

  // The engine has nothing left (integrating, every unit verified, integrated or parked): the run finishes.
  const t = await setupLoop({ answer: quiet })
  const other = await t.root()
  let done = 0
  t.setup.runtime.check = async () => { done += 1 }
  await campaignRun(t, other)
  await withBody(t, other, body => ({ ...allClosed(body), campaign: campaignOf('integrating', 0) }))
  assert.equal(done, 1, 'the full check at the finish')
  assert.equal(lastRun(t)?.state, 'finished')
  assert.equal(t.goals.get(other)?.phase, 'complete')
  restoreBody(t)
})

test('campaignSettled: done, or integrating with no unit queued, captured, in progress, failed or stale', () => {
  const of = (campaign: Campaign | null): AidlcBody => ({ campaign }) as unknown as AidlcBody
  assert.equal(campaignSettled(null), false)
  assert.equal(campaignSettled(of(null)), false)
  assert.equal(campaignSettled(of(campaignOf('running', 0))), false, 'the engine still owns the units')
  assert.equal(campaignSettled(of(campaignOf('integrating', 1))), false)
  assert.equal(campaignSettled(of(campaignOf('integrating', 0))), true)
  assert.equal(campaignSettled(of({ ...campaignOf('integrating', 0), totals: { ...campaignOf('integrating', 0).totals, failed: 1 } })), false)
  assert.equal(campaignSettled(of({ ...campaignOf('integrating', 0), totals: { ...campaignOf('integrating', 0).totals, stale: 2 } })), false)
  assert.equal(campaignSettled(of(campaignOf('done', 3))), true)
  assert.equal(campaignSettled(of(campaignOf('design', 0))), false)
})

// ---- N12: gates not checked since a restart -------------------------------------------------------------------

test('the done card after a restart with only some gates checked: the others read "not checked since the restart", or keep the verdicts of the finish this process made (N12)', () => {
  const gates = GATE_TABLE.map(entry => ({ key: entry.key, id: entry.id, label: entry.label, state: 'hard' as const }))
  const body = (check: AidlcBody['health']['check']): AidlcBody => ({
    at: AT, tasks: [{ id: 1, status: 'complete', gates: [] }], requirements: [],
    config: { profile: 'standard', mode: 'assisted', design_approval: 'off', gates }, health: { check },
  }) as unknown as AidlcBody
  const cardOf = (numbers: ReturnType<typeof doneNumbers>) => doneCard({ key: 'done:r', at: AT, numbers, agents: 1, retried: 0, elapsedMs: 60_000, endedAt: Date.parse(AT), laterFailing: null })
  const finished = doneNumbers(body({ result: 'passed', as_of: AT, head: null, failing_hard: [], gates: { ...ALL_PASS } }))
  assert.equal(finished.allEight, true)
  // After a restart two gates were checked again (single-gate checks); the other six have no result.
  const partial = body({ result: 'passed', as_of: AT, head: null, failing_hard: [], gates: { intake: 'PASS', design: 'PASS' } })
  const restarted = doneNumbers(partial)
  assert.equal(restarted.unchecked.length, 6)
  const card = cardOf(restarted)
  assert.equal(card.title, 'Every hard gate passed. The plan is complete.')
  assert.ok(card.detail.includes(notCheckedSinceRestart(restarted.unchecked)), card.detail)
  assert.doesNotMatch(card.detail, /Not yet checked/u)
  // In the process that finished the run, the verdicts of the finish stand.
  const kept = doneNumbers(partial, new Set([1]), finished)
  assert.equal(kept.allEight, true)
  assert.deepEqual(kept.unchecked, [])
  assert.doesNotMatch(cardOf(kept).detail, /Not checked since the restart|Not yet checked/u)
})

// ---- hand-off H3-13 / H4-7: the campaign terms are part of what the approval was shown with --------------

test('campaign terms rewritten before the approval retire the nonce the person holds: the old click is refused as changed and nothing is recorded (H4-7)', async () => {
  const { s, state, show, off } = await withCampaignApproval()
  let terms = 'terms: policy ask, unsafe budget 5'
  const stop = registerCampaignTerms(s.loop.host, () => terms)
  const approval = await show()
  // campaign.json is rewritten and loaded again: the campaign host gives another digest. The body
  // itself may not change at all (a policy is not in it), so the click is what must notice.
  terms = 'terms: policy never, unsafe budget 50'
  const old = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(old.status, 409)
  assert.equal((old.json as { code: string }).code, 'changed')
  assert.equal(state.decisions.length, 0, 'the campaign host was not asked')
  const again = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: approval.nonce })
  assert.equal(again.status, 409, 'the old nonce stays refused')
  assert.equal(state.decisions.length, 0)
  const reloaded = await show()
  assert.notEqual(reloaded.nonce, approval.nonce, 'the card got a new nonce')
  // The card the person looks at now takes the click.
  const fresh = await post(s, APPROVE, { session: 's1', approval: CAMPAIGN_APPROVAL, nonce: reloaded.nonce })
  assert.equal(fresh.status, 200, JSON.stringify(fresh.json))
  assert.equal(state.decisions.length, 1)
  stop()
  off()
})
