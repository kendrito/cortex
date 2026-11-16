// Round r5-r1 (2026-11-15): the live blockers and the open fix list of OPEN-FIXES-1115b. Role output
// schemas inside the enforced subset, a start refused by the host stops the campaign (no park), no
// integration when nothing was verified, detection counts from the inventory, a person's stop that
// continues as an ordinary plan (the stopped card, Planning, no stale object), the loop's fork pause
// in the writer, the kit approval card time, the done check the loop asks, the returns budget, links
// inside the workspace, the network choice before the approval and the frozen source.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertObjectJsonSchema } from '@cortex/tools'
import type { LedgerEvent } from '../../src/campaign/index.js'
import type { AidlcBody, Approval, Task } from '../../src/contract/index.js'
import type { GuardCall } from '../../src/host/internal.js'
import { FORK_NOTE } from '../../src/host/loop/cards.js'
import {
  NETWORK_NOTE, NOTHING_VERIFIED_LEAD, RETURN_LIMIT, RETURN_PARK_LEAD, SOURCE_CHANGED_LEAD, countBudget, countedDetection, literalHits,
} from '../../src/host/campaign/engine.js'
import type { CampaignRun, UnitBudget } from '../../src/host/campaign/engine.js'
import { campaignApprovalId } from '../../src/host/campaign/approval.js'
import { copyInside, nodeCampaignFiles, removeInside, writeInside } from '../../src/host/campaign/files.js'
import { DRIVES_NOTE, ORDINARY_WHY, SOURCE_FROZEN_DENY, STOPPED_CODE, STOPPED_IDLE_TEXT, doneReviewOf, stoppedCampaignOf } from '../../src/host/campaign/host.js'
import { bareNote } from '../../src/host/campaign/marks.js'
import { CAMPAIGN_PRIORITY, GVAL_WAIT_DETAIL, NOT_DONE_TITLE, STOPPED_IDLE_DETAIL, STOPPED_IDLE_TITLE, STOP_TITLES, campaignNow } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { SCHEMAS } from '../../src/host/campaign/roles.js'
import { AT, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, settle, syntheticPlan, writeCapture } from './helpers.js'
import type { Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})
const task = (id: number, title: string, designRefs: string[] = []): Task => ({ id, title, reviews: [], design_refs: designRefs } as unknown as Task)
const body = (tasks: Task[], approvals: Approval[] = []): AidlcBody => ({ rev: 3, tasks, approvals } as unknown as AidlcBody)
const runs = (r: Rig): { id: string; state: string; phase: string | null; note: string | null }[] => r.host.records('plugin:aidlc/run') as { id: string; state: string; phase: string | null; note: string | null }[]
const writeCall = (r: Rig, agentId: string, ...paths: string[]): GuardCall => ({
  name: 'write', arguments: {}, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [],
}) as unknown as GuardCall

async function designStage(r: Rig): Promise<CampaignRun> {
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  return run
}

/**
 * One drain, then the round driver's part: a decision round that is due (a park asks for one) is
 * admitted, so the engine, which waits for it before it claims the next unit, goes on.
 */
async function turn(r: Rig, run: CampaignRun): Promise<void> {
  await drain(run, 3000)
  r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
  await drain(run, 3000)
}

const parked = (run: CampaignRun): string[] => [...run.fold!.units.entries()].filter(([, u]) => u.state === 'parked').map(([id]) => id)

// ---- L5-aw1 P2, P3R4-1, pass 4/5 R4-1: the role output schemas ---------------------------------------------------------

test('L5-aw1: every campaign role output schema passes the schema check the subagent service runs at start', () => {
  for (const [name, schema] of Object.entries(SCHEMAS)) assert.doesNotThrow(() => assertObjectJsonSchema(schema), name)
  // The same check refuses a range keyword, so this suite fails the moment one comes back.
  assert.throws(() => assertObjectJsonSchema({ type: 'object', properties: { n: { type: 'integer', minimum: 0 } } }), /minimum/u)
})

test('L5-aw1, R4-2: a role agent the host refuses at its start stops the campaign with one card; nothing is attempted or parked; Check again goes on', async () => {
  const r = rig()
  r.subagents.refuse = () => Object.assign(new Error('unsupported JSON schema: $.properties.pairs.minimum is not a supported keyword'), { code: 'UNSUPPORTED_SCHEMA' })
  const run = await runningCampaign(r, syntheticPlan(2))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(r.subagents.specs.length, 0, 'no role agent ran')
  assert.equal(run.hostFields.stop?.code, 'agents')
  assert.match(run.hostFields.stop?.message ?? '', /UNSUPPORTED_SCHEMA/u)
  assert.doesNotMatch(run.hostFields.stop?.message ?? '', /stronger model/u, 'a host fault is never worded as the model needing help')
  assert.deepEqual(parked(run), [])
  assert.equal(run.stage, 'running', 'no integration')
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, STOP_TITLES.agents)
  assert.deepEqual(card.card.actions.map(a => a.label), ['Check again'])
  // Fixed (Cortex updated): Check again translates the units.
  r.subagents.refuse = null
  assert.equal(await run.retryStop(), true)
  await drain(run, 4000)
  const stage = (): string => run.stage
  for (let i = 0; i < 50 && stage() !== 'integrating'; i++) await settle(2)
  assert.ok(run.allSettled())
  assert.equal(parked(run).length, 0)
  run.detach()
})

test('L5-aw1: when every unit is parked by the engine or the unit loop and none was verified, integration does not start; Check again queues them', async () => {
  let failing = true
  const r = rig({ respond: (spec, n) => (failing && spec.label.startsWith('Translator') ? { stopReason: 'completed', output: [] } : defaultResponder(spec, n)) })
  const run = await runningCampaign(r, syntheticPlan(1, 2))
  const stage = (): string => run.stage
  await run.startUnits(r.root)
  for (let i = 0; i < 60 && run.hostFields.stop === null && stage() === 'running'; i++) await turn(r, run)
  const all = run.plan!.units.map(u => u.id)
  const states = (): string => all.map(id => `${id}=${run.stateOf(id)} (${run.fold!.units.get(id)?.note ?? ''})`).join('; ')
  // The stop first, so another stop (for example the project setup one) shows up as itself.
  assert.equal(run.hostFields.stop?.code, 'agents', `${run.hostFields.stop?.message ?? 'no stop'}; ${states()}`)
  assert.ok((run.hostFields.stop?.message ?? '').startsWith(NOTHING_VERIFIED_LEAD), run.hostFields.stop?.message)
  assert.equal(stage(), 'running', 'never "integration starts" with nothing verified')
  // The translator fails for the skeletons too, so every plan unit is parked (by the loop or the engine, whatever its note).
  assert.deepEqual(parked(run).sort(), [...all].sort(), states())
  assert.deepEqual(run.hostFields.chosenParks, [], 'no park was chosen through campaign_unit')
  failing = false
  assert.equal(await run.retryStop(), true)
  for (let i = 0; i < 60 && !all.every(id => run.stateOf(id) === 'verified' || run.stateOf(id) === 'integrated'); i++) await turn(r, run)
  assert.ok(all.every(id => run.stateOf(id) === 'verified' || run.stateOf(id) === 'integrated'), states())
  run.detach()
})

test('r5 review 1: a unit parked through campaign_unit is a decision, not "nothing verified"', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  assert.equal(await run.park('src/mod0::f0', 'Left for later', 'orchestrator'), true)
  assert.deepEqual(run.hostFields.chosenParks, ['src/mod0::f0'])
  assert.equal(run.nothingVerified(), null)
  run.detach()
})

// ---- pass 5 R4-4: missing expected values are filled from the engine's own source run -----------------------------------

test('pass 5 R4-4: cases written without expected values are filled from the source run before the golden hash, and the capture passes', async () => {
  const sum = (input: unknown): number => (input as number[]).reduce((a, b) => a + b, 0)
  // The source harness computes from the input (it is never given the expected values).
  const r = rig({ toolchain: { source: (_dir, cases) => cases.map(c => sum(c.input)) } })
  let golden: string | undefined
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec, { cases: [{ input: [1, 2] }, { input: [0, 0], expected: 0 }, { input: [4, 5] }] })
    if (spec.label.startsWith('Test author')) golden = /(\S+\/golden\/[^/\s]+)\/cases\.jsonl/u.exec(spec.request.prompt[0]!.text)?.[1]
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 20 && run.stateOf('src/mod0::f0') !== 'verified'; i++) await drain(run, 3000)
  const note = run.fold!.units.get('src/mod0::f0')?.note ?? ''
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', note)
  assert.equal(r.subagents.specs.filter(s => s.label === 'Test author: src/mod0::f0').length, 1, 'the first capture passed: no refusal for the missing values')
  const stored = (r.files.get(`${golden!}/cases.jsonl`) ?? '').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as { input: unknown; expected?: unknown })
  assert.deepEqual(stored.map(c => c.expected), [3, 0, 9], 'the stored cases carry the filled values')
  assert.deepEqual(stored.map(c => c.input), [[1, 2], [0, 0], [4, 5]])
  run.detach()
})

// ---- L5-aw1 P3: detection counts ----------------------------------------------------------------------------------------

test('L5-aw1: a detection announced with no counts takes the inventory counts before the strip is shown', async () => {
  const zero = { ...detectFor({ from: 'JavaScript', to: 'TypeScript' }), lines: 0, files: 0 }
  assert.deepEqual(countedDetection(zero, { files: 3, lines: 1301 }), { ...zero, files: 3, lines: 1301 })
  const counted = { ...zero, lines: 900, files: 4 }
  assert.equal(countedDetection(counted, { files: 3, lines: 1301 }), counted, 'counts the scan found are kept')
  assert.equal(countedDetection(zero, { files: 0, lines: 0 }), zero)
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, zero, false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  const detect = r.host.live(r.root.session).detect!
  assert.ok(detect.files > 0 && detect.lines > 0, JSON.stringify(detect))
  assert.equal(detect.files, run.record.index.summary!.files)
  assert.equal(run.record.detection?.files, detect.files, 'campaign.json says the same')
  run.detach()
})

// ---- L7-aw1, pass 2 R4-1, R4-2: the stop ---------------------------------------------------------------------------------

test('L7-aw1, H1-01: a campaign stopped at the design stage with no ordinary run shows a true paused card; no stale object stays', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  const answer = await r.campaigns.stop(r.root)
  assert.equal(answer.kind, 'success')
  assert.equal(answer.text, STOPPED_IDLE_TEXT)
  const live = r.host.live(r.root.session)
  // The stop record carries the phase the campaign really was in, and the machine-read code.
  assert.equal(live.run?.phase, 'design')
  assert.equal(live.run?.state, 'cancelled')
  assert.equal((runs(r).at(-1) as { code?: string }).code, STOPPED_CODE)
  const shown = r.campaigns.contribution(r.root.session, live, null)!
  assert.equal(shown.now?.card.key, `campaign:${run.id}:stopped-idle`)
  assert.equal(shown.now?.card.kind, 'paused')
  assert.equal(shown.now?.card.title, STOPPED_IDLE_TITLE)
  assert.equal(shown.now?.card.detail, STOPPED_IDLE_DETAIL)
  assert.doesNotMatch(`${shown.now!.card.title} ${shown.now!.card.detail}`, /ordinary task\b|planning/iu, 'no ordinary-task card when nothing runs')
  assert.equal(shown.campaign, null)
  const at = shown.now!.card.at
  r.clock.now += 5 * 60_000
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card.at, at, 'the stop time, never the rebuild time')
  assert.equal(r.campaigns.campaigns.get('s1'), undefined)
  assert.equal(run.readOnly, true)
  // Nothing drives it here (no ordinary run path): the goal is paused, so no round runs.
  assert.equal(r.goals.get(r.root)!.phase, 'paused')
  // After a restart the card comes back from the log.
  ;(r.campaigns as unknown as { personStops: Map<string, unknown> }).personStops.clear()
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)?.now?.card.key, `campaign:${run.id}:stopped-idle`)
})

test('H1-01: an ordinary run that does not start (the loop answers false) gives no ordinary-task card and pauses the goal', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  let asked = 0
  ;(r.campaigns as unknown as { deps: { ordinary: unknown } }).deps.ordinary = async () => { asked++; return false }
  const answer = await r.campaigns.stop(r.root)
  assert.equal(asked, 1)
  assert.equal(answer.text, STOPPED_IDLE_TEXT)
  assert.equal(r.goals.get(r.root)!.phase, 'paused')
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(shown.now?.card.kind, 'paused')
  assert.notEqual(shown.now?.card.key, 'stopped')
  assert.doesNotMatch(shown.now!.card.title, /ordinary/iu)
  assert.equal(stoppedCampaignOf(r.root.session.events)?.byPerson, true, 'read from the code of the stop record')
  // A record written before the code existed is still read by its words; another code is not a person stop.
  const old = [{ type: 'plugin:aidlc/run', data: { id: run.id, state: 'cancelled', note: 'Campaign stopped by the person' } }]
  assert.equal(stoppedCampaignOf(old)?.byPerson, true)
  assert.equal(stoppedCampaignOf([{ type: 'plugin:aidlc/run', data: { id: run.id, state: 'cancelled', note: 'Campaign stopped by the person', code: 'other' } }])?.byPerson, false)
})

test('L7-aw1, R4-2: with the ordinary run the goal goes on and the run supersedes the stopped card; "start campaign" still continues the same campaign', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  const asked: string[] = []
  ;(r.campaigns as unknown as { deps: { ordinary: unknown } }).deps.ordinary = async (agent: { session: { id: string } }, why: string) => {
    asked.push(why)
    r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: 'run-general', kind: 'general', state: 'running', phase: 'planning', goal: r.goals.get(r.root)?.id ?? null, note: 'Run started' })
    return agent.session.id === 's1'
  }
  await r.campaigns.stop(r.root)
  await r.campaigns.idle()
  assert.deepEqual(asked, [ORDINARY_WHY])
  assert.notEqual(r.goals.get(r.root)!.phase, 'paused', 'the goal drives the ordinary plan')
  assert.notEqual(r.goals.get(r.root)!.blockedReason?.code, 'aidlc-gate', 'the design gate went with the campaign')
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)
  assert.equal(shown?.now, undefined, 'the ordinary run supersedes the stopped card')
  assert.equal(runs(r).find(x => x.state === 'cancelled')?.phase, 'design', 'the stop record names the phase the campaign was in; the ordinary run names its own')
  assert.deepEqual(stoppedCampaignOf(r.root.session.events)?.id, run.id, 'the newest campaign record of the log is the stopped one')
  const answer = await r.campaigns.startByPerson(r.root)
  await r.campaigns.idle()
  assert.equal(answer.kind, 'success', answer.text)
  const back = r.campaigns.campaigns.get('s1')!
  assert.equal(back.id, run.id, 'the same campaign, never a new one from zero')
  assert.notEqual(back, run)
  assert.equal(back.stage, 'design')
  back.detach()
})

// ---- pass 2 R4-3: the loop's fork pause in the writer ----------------------------------------------------------------------

test('R4-3: the loop pausing the writer as a fork is no person pause: a driving record ends it and the engine goes on', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  run.record = { ...run.record, stage: 'running' }
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'paused', phase: 'implementation', goal: null, note: FORK_NOTE })
  await r.campaigns.idle()
  assert.equal(run.isPaused, false)
  const last = runs(r).at(-1)!
  assert.equal(last.state, 'running')
  assert.equal(bareNote(last.note), DRIVES_NOTE)
  run.detach()
})

// ---- lw-L6-1 r2: the kit design approval card keeps its time ------------------------------------------------------------

test('L6: a kit design approval of the campaign design task keeps the time it was first shown; a new ask gets a new time that holds', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  const file = run.record.design.file!
  const approval: Approval = { id: 'design:1', nonce: '', kind: 'design', task: 1, gate: 'design', run: null, node: null, question: null, options: [], command: null }
  const withAsk = body([task(1, 'Design the shop port', [file])], [approval])
  const build = (b: AidlcBody) => r.campaigns.contribution(r.root.session, r.host.live(r.root.session), b)!.now!
  const first = build(withAsk)
  assert.equal(first.priority, CAMPAIGN_PRIORITY.approval)
  assert.equal(first.card.actions[0]!.approval, 'design:1')
  r.clock.now += 11 * 60_000
  const second = build(withAsk)
  assert.equal(second.card.at, first.card.at)
  assert.equal(second.card.key, first.card.key)
  // Closed (changes requested), then asked again: a new time, which then holds.
  build(body([task(1, 'Design the shop port', [file])]))
  r.clock.now += 60_000
  const third = build(withAsk)
  assert.ok(Date.parse(third.card.at) > Date.parse(first.card.at))
  r.clock.now += 11 * 60_000
  assert.equal(build(withAsk).card.at, third.card.at)
  run.detach()
})

// ---- P3R4-2, N14 to N19: done ------------------------------------------------------------------------------------------

test('P3R4-2: returns from verified are counted from the ledger and reset by a capture; the third parks the unit', async () => {
  const ev = (from: string, to: string, unit = 'u'): LedgerEvent => ({ ts: AT, unit, from, to, actor: 'engine', attempt: 1, note: 'x', evidenceRef: null } as unknown as LedgerEvent)
  const budgets = new Map<string, UnitBudget>()
  const returns = new Map<string, number>()
  countBudget(budgets, ev('verified', 'failed'), returns)
  countBudget(budgets, ev('integrated', 'failed'), returns)
  countBudget(budgets, ev('equivalence', 'failed'), returns)
  assert.equal(returns.get('u'), 2)
  countBudget(budgets, ev('queued', 'captured'), returns)
  assert.equal(returns.get('u'), undefined)
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  const unit = run.plan!.units.find(u => u.kind === 'body')!
  const engine = run as unknown as { failVerified(u: unknown, note: string): Promise<void>; backToUnits(ids: string[]): Promise<void> }
  for (let i = 1; i <= RETURN_LIMIT; i++) {
    for (let k = 0; k < 20 && run.stateOf(unit.id) !== 'verified' && run.stateOf(unit.id) !== 'integrated'; k++) await drain(run, 3000)
    assert.ok(['verified', 'integrated'].includes(run.stateOf(unit.id)), `round ${String(i)}: ${run.stateOf(unit.id)}`)
    await engine.failVerified(unit, 'The check of the final target found this unit different')
    if (run.stateOf(unit.id) !== 'parked') await engine.backToUnits([unit.id])
  }
  assert.equal(run.stateOf(unit.id), 'parked')
  assert.ok((run.fold!.units.get(unit.id)!.note ?? '').startsWith(RETURN_PARK_LEAD))
  run.detach()
})

test('P3R4-2: a goal the engine opens again keeps only the rounds the completed one had left', () => {
  const r = rig()
  const goal = r.campaigns.goalOf(r.root.id)
  r.goals.create(r.root, { objective: 'run', maxGoalRounds: 64 })
  const g = r.goals.goals.get(r.root.id)!
  g.roundsStarted = 60
  g.phase = 'complete'
  const out = goal.ensure(r.root, 0, true)
  assert.ok(out.ok)
  if (out.ok) assert.equal(out.view.maxGoalRounds, 4)
  const again = r.goals.goals.get(r.root.id)!
  again.roundsStarted = 4
  again.phase = 'complete'
  const none = goal.ensure(r.root, 0, true)
  assert.equal(none.ok, false, 'no rounds left: no new goal')
  // A new run (not carried) starts with the whole budget.
  const fresh = goal.ensure(r.root)
  assert.ok(fresh.ok && fresh.view.maxGoalRounds > 4)
})

test('N15 to N19: the G-VAL card offers the waiver only with its approval; the not-done card only while integrating; the done card says what ran', async () => {
  const base: NowInput = {
    id: 'camp-x', stage: 'integrating', pair: { from: 'JavaScript', to: 'TypeScript' }, approved: true, designFile: null, unsafeBudget: 0, policy: 'exact',
    stop: null, missingTools: [], counts: { verified: 5, total: 6, inFlight: 0, parked: 1, working: 0 }, block: null, approval: null, refs: [],
    harness: 'test-suite', plannerLive: false, decision: null, runFinished: false, paused: false, at: AT,
  }
  const gval = { pass: false, findings: ['5 of 6 units at the floor or better (83 %, needed 95 %)'] }
  const waiver = campaignNow({ ...base, gval, waiver: 'gval-waiver:camp-x' })!
  assert.deepEqual(waiver.card.actions.map(a => [a.id, a.label, a.approval]), [['approve', 'Accept the evidence', 'gval-waiver:camp-x']])
  assert.deepEqual(campaignNow({ ...base, gval })!.card.actions, [], 'no waiver offered without its approval')
  assert.doesNotMatch(campaignNow({ ...base, gval })!.card.ask ?? '', /waiver/u)
  // H6-10: without the acceptance nothing is asked of the person; the detail says who is at work.
  assert.equal(campaignNow({ ...base, gval })!.card.ask, null)
  assert.ok(campaignNow({ ...base, gval })!.card.detail.endsWith(GVAL_WAIT_DETAIL))
  assert.doesNotMatch(waiver.card.detail, /orchestrator is integrating/u)
  // R3-9: nothing is asked of the person, so the card has no "Needed from you" line.
  assert.equal(campaignNow({ ...base, doneProblem: 'the whole build of the target fails' })!.card.ask, null)
  assert.equal(campaignNow({ ...base, doneProblem: 'the whole build of the target fails.' })!.card.detail, 'The run was closed, but the campaign is not done: the whole build of the target fails. The orchestrator fixes it.')
  // N16: the engine took the units back: the working cards say what goes on.
  assert.notEqual(campaignNow({ ...base, stage: 'running', doneProblem: '1 unit must be translated again' })!.card.title, NOT_DONE_TITLE)
  assert.equal(campaignNow({ ...base, doneProblem: 'the whole build of the target fails' })!.card.title, NOT_DONE_TITLE)
  // N18: a profile with the Integration and Audit gates off does not claim the normal review flow.
  const off = { integration: { mode: 'off' as const, status: 'skip' as const }, audit: { mode: 'off' as const, status: 'skip' as const } }
  const done = campaignNow({ ...base, stage: 'done', review: off })!
  assert.doesNotMatch(done.card.detail, /Merge and audit followed the normal review flow/u)
  // N19: a test-suite pair shows its carried tests, not differential cases.
  assert.ok(done.card.stats.some(s => s.label === 'carried tests passed'))
  assert.ok(!done.card.stats.some(s => s.label === 'differential cases'))
  assert.ok(campaignNow({ ...base, stage: 'done', harness: 'golden' })!.card.stats.some(s => s.label === 'differential cases'))
  // The gates from the body.
  const b = { config: { gates: [{ key: 'integration', state: 'hard' }, { key: 'audit', state: 'off' }] }, health: { check: { gates: { integration: 'PASS' } } } } as unknown as AidlcBody
  assert.deepEqual(doneReviewOf(b), { integration: { mode: 'hard', status: 'pass' }, audit: { mode: 'off', status: 'unknown' } })
  assert.equal(doneReviewOf(null), null)
  // The loop's question before it finishes: units still in work are no done, and no waiver.
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  run.record = { ...run.record, stage: 'running' }
  const verdict = await r.campaigns.doneVerdict(r.root.session, run.id)
  assert.equal(verdict.done, false)
  if (!verdict.done) {
    assert.match(verdict.problem, /neither verified nor parked/u)
    assert.equal(verdict.waivable, false)
  }
  assert.deepEqual(await r.campaigns.doneVerdict(r.root.session, 'camp-other'), { done: true }, 'not this host to judge')
  run.detach()
})

// ---- pass 1 R4-2: links inside the workspace ---------------------------------------------------------------------------

async function removeLink(path: string): Promise<void> {
  try { await unlink(path) } catch { await rmdir(path).catch(() => undefined) }
}

test('pass 1 R4-2: the host never writes, copies or removes through a link or junction planted inside the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cortex-a13-links-'))
  const ws = join(root, 'ws')
  const outside = join(root, 'outside')
  const links = [join(ws, '.cortex', 'aidlc', 'cache'), join(ws, 'linked')]
  try {
    await mkdir(join(ws, '.cortex', 'aidlc'), { recursive: true })
    await mkdir(join(outside, 'js-ts'), { recursive: true })
    await writeFile(join(outside, 'js-ts', 'keep.txt'), 'outside')
    await writeFile(join(ws, 'a.js'), 'export const a = 1\n')
    await symlink(outside, links[0]!, 'junction')
    await symlink(join(outside, 'js-ts'), links[1]!, 'junction')
    const files = nodeCampaignFiles()
    await assert.rejects(removeInside(files, ws, '.cortex/aidlc/cache/js-ts'), /through a link/u)
    await assert.rejects(writeInside(files, ws, '.cortex/aidlc/cache/js-ts/tree/a.ts', 'x'), /through a link/u)
    await assert.rejects(copyInside(files, ws, 'a.js', '.cortex/aidlc/cache/js-ts/tree/a.js'), /through a link/u)
    await assert.rejects(copyInside(files, ws, 'linked/keep.txt', 'copied/keep.txt'), /through a link/u, 'a link as the copy source')
    assert.deepEqual(await readdir(join(outside, 'js-ts')), ['keep.txt'], 'nothing outside was written or removed')
    // Without links the same operations work.
    await writeInside(files, ws, 'plain/x.txt', 'ok')
    assert.equal(await readFile(join(ws, 'plain', 'x.txt'), 'utf8'), 'ok')
    await copyInside(files, ws, 'a.js', 'plain/a.js')
    assert.equal(await readFile(join(ws, 'plain', 'a.js'), 'utf8'), 'export const a = 1\n')
  } finally {
    for (const link of links) await removeLink(link)
    await rm(root, { recursive: true, force: true })
  }
})

// ---- pass 1 R4-3: the network choice before the approval ----------------------------------------------------------------

test('pass 1 R4-3: a network choice before the approval is in the session records; the approval takes the narrowest', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  assert.equal((await run.setNetwork('offline-only')).ok, true)
  assert.ok(runs(r).some(x => bareNote(x.note) === NETWORK_NOTE), 'recorded before the approval')
  // A script rewrites the record to "allow listed"; the card says what the record says.
  run.record = { ...run.record, design: { ...run.record.design, network: 'allow-listed' } }
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([]))!.now!
  assert.match(card.card.detail, /may download from the listed registries/u)
  assert.doesNotMatch(card.card.detail, /Build/u, 'no banned word on the card')
  assert.deepEqual(await r.campaigns.designDecision(r.root, campaignApprovalId(run.id), { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.equal(run.record.design.network, 'offline-only', 'the person chose offline: the rewritten record is not approved')
  assert.ok(runs(r).some(x => /"network":"offline-only"/u.test(x.note ?? '')), 'the approval record carries offline only')
  run.detach()
})

// ---- pass 5 R4-6: the source stays as approved -------------------------------------------------------------------------

test('pass 5 R4-6: after the approval no agent tool writes a planned source file; a changed source is said on a card and in report.md', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/math.js'))?.deny !== SOURCE_FROZEN_DENY, true, 'before the approval the design rule answers')
  await run.markApproved(AT)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/math.js'))?.deny, SOURCE_FROZEN_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 'helper', 'src/math.js'))?.deny, SOURCE_FROZEN_DENY, 'a helper agent of the orchestrator too')
  assert.equal(await run.startUnits(r.root), null)
  for (let i = 0; i < 400 && !run.allSettled(); i++) {
    await settle(3)
    r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
    r.campaigns.turnEnded(r.root.session, r.root)
  }
  await drain(run)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/math.js'))?.deny, SOURCE_FROZEN_DENY, 'while the engine translates')
  // The person (or a shell the guard cannot see) changes it anyway: one card, and report.md counts it.
  r.files.set('src/math.js', 'export function add(a, b) {\n  return a - b\n}\n\nexport function twice(a) {\n  return add(a, a)\n}\n')
  assert.ok(await run.checkSources() >= 1)
  assert.equal(r.host.cards.filter(c => c.text.startsWith(SOURCE_CHANGED_LEAD)).length, 1)
  await run.checkGval()
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/report.md`) ?? '', /Units whose source changed after the approval: [1-9]/u)
  run.record = { ...run.record, stage: 'done' }
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/math.js')), undefined, 'done: the source is free again')
  run.detach()
})

// ---- pass 5 R4-8: the campaign folder is read-only for confined runs -----------------------------------------------------

test('pass 5 R4-8: every confined build, test and harness run of a campaign has the campaign folder read-only', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  const builds = r.kit.confined.filter(c => !inner(c.argv).includes('--version'))
  assert.ok(builds.length > 0)
  for (const c of builds) assert.ok((c.policy.readOnlyPaths ?? []).includes(join(ROOT, '.cortex', 'aidlc', 'campaigns')), inner(c.argv).join(' '))
  run.detach()
})

// ---- pass 5 R4-10: a parked dependency parks its callers at once ---------------------------------------------------------

test('pass 5 R4-10: in a shared-file pair a unit whose dependency is parked is parked at once, and queued again with it', async () => {
  let failing = true
  const r = rig({ respond: (spec, n) => (failing && spec.label === 'Translator: src/mod0::f0' ? { stopReason: 'completed', output: [] } : defaultResponder(spec, n)) })
  const plan = syntheticPlan(2)
  const units = plan.units.map(u => (u.id === 'src/mod0::f1' ? { ...u, deps: [...u.deps, 'src/mod0::f0'] } : u))
  const run = await runningCampaign(r, { ...plan, units } as typeof plan, 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 20 && run.hostFields.stop === null; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.equal(run.stateOf('src/mod0::f1'), 'parked')
  assert.equal(run.fold!.units.get('src/mod0::f1')!.note, 'Waits for src/mod0::f0, which is parked')
  assert.equal(r.subagents.specs.filter(s => s.label === 'Translator: src/mod0::f1').length, 0, 'no agent and no attempt for the caller')
  assert.ok((run.hostFields.stop?.message ?? '').startsWith(NOTHING_VERIFIED_LEAD), `no integration with nothing verified: ${run.hostFields.stop?.message ?? 'no stop'}, stage ${run.stage}`)
  failing = false
  assert.equal(await run.retryStop(), true)
  for (let i = 0; i < 20 && run.stateOf('src/mod0::f1') !== 'verified'; i++) await turn(r, run)
  const notes = (): string => ['src/mod0::f0', 'src/mod0::f1'].map(id => `${id}=${run.stateOf(id)} (${run.fold!.units.get(id)?.note ?? ''})`).join('; ') + `; stop ${run.hostFields.stop?.message ?? 'none'}`
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', notes())
  assert.equal(run.stateOf('src/mod0::f1'), 'verified', `queued again with its dependency: ${notes()}`)
  run.detach()
})

// ---- A23 item 34b: a parked in-place unit stays JavaScript ---------------------------------------------------------------

test('A23 34b: a parked js->ts unit has the TypeScript file its translator wrote removed, with a note', async () => {
  const r = rig({ respond: (spec, n) => (spec.label.startsWith('Translator') ? { stopReason: 'completed', output: [] } : defaultResponder(spec, n)) })
  const plan = syntheticPlan(1)
  const units = plan.units.filter(u => u.kind === 'body').map(u => ({ ...u, deps: [] }))
  const modules = plan.modules.map(m => ({ ...m, units: units.map(u => u.id) }))
  const run = await runningCampaign(r, { ...plan, units, modules } as typeof plan)
  const unit = run.plan!.units[0]!
  const target = run.targetsOf(unit)[0]!
  await run.startUnits(r.root)
  for (let i = 0; i < 20 && run.stateOf(unit.id) !== 'parked'; i++) await drain(run, 3000)
  assert.equal(run.stateOf(unit.id), 'parked')
  assert.ok(r.subagents.specs.some(s => s.label.startsWith('Translator')), 'a translator wrote the twin')
  assert.equal(r.files.get(target), undefined, 'no unproven TypeScript twin beside the JavaScript')
  assert.ok((run.notes.get(unit.id) ?? []).some(n => n.note.includes(`the unproven ${target} was removed`)))
  run.detach()
})

// ---- pass 5 R4-3, R4-7: a refused capture is said; a special-cased input is refused -------------------------------------

test('pass 5 R4-3: the next capture prompt carries the reason the last one was refused', async () => {
  const r = rig()
  let authors = 0
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    const golden = /(\S+\/golden\/[^/\s]+)\/cases\.jsonl/u.exec(spec.request.prompt[0]!.text)?.[1]
    if (spec.label.startsWith('Test author') && golden !== undefined && ++authors === 1) r.files.set(`${golden}/cases.jsonl`, '{"input": [1, 2], "expected": 3}\nthis line is not JSON\n')
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 20 && run.stateOf('src/mod0::f0') !== 'verified'; i++) await drain(run, 3000)
  const prompts = r.subagents.specs.filter(s => s.label.startsWith('Test author')).map(s => s.request.prompt[0]!.text)
  assert.ok(prompts.length >= 2)
  assert.doesNotMatch(prompts[0]!, /The last capture was refused/u)
  assert.match(prompts[1]!, /The last capture was refused: .*has problems: line 2: not JSON/u)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.captureRefusals.has('src/mod0::f0'), false, 'cleared by the capture that passed')
  run.detach()
})

test('pass 5 R4-7: the engine finds an earlier failing input or its expected value held as a literal by the target', () => {
  const seen = [{ input: '[7, "carrot"]', expected: '"carrot cake"' }]
  assert.equal(literalHits('return "carrot cake"', 'return a + " cake"', seen).length, 1, 'the expected value as a constant')
  assert.equal(literalHits('return a + " cake"', 'return a + " cake"', seen).length, 0, 'computed: nothing found')
  assert.equal(literalHits('const t = "carrot cake"', 'const t = "carrot cake"', seen).length, 0, 'a literal the source has too is no finding')
  assert.equal(literalHits('if (x === 7) return 3', 'return a + b', [{ input: '7', expected: '3' }]).length, 0, 'values too short to tell')
  const branch = literalHits('if (name === "carrotland") return 0', 'return lookup(name)', [{ input: '"carrotland"', expected: '0' }])
  assert.equal(branch.length, 1, 'a branch on the failing input')
  assert.match(branch[0]!, /no branch may single out a test input/u)
})

// ---- pass 5 R4-5: the null check runs for every unit not yet translated ---------------------------------------------------

test('pass 5 R4-5: the null check runs for a unit captured after a sibling wrote the shared file; report.md counts it', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 20 && !run.allSettled(); i++) await drain(run, 3000)
  const checks = run.hostFields.nullChecks
  assert.equal(checks['src/mod0::f0'], 'ran')
  assert.equal(checks['src/mod0::f1'], 'ran', 'not skipped for the second unit of the shared target file')
  await run.checkGval()
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/report.md`) ?? '', /null check\): ran for 2, could not tell for 0, did not run for 0 of 2 captured units/u)
  run.detach()
})
