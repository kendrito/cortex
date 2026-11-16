// Adversarial round 3 (A13): only records the host marked count for the consent; a narrowed network
// choice is a host record; a stopped campaign is continued, never replaced; an open campaign nobody
// drives keeps its target closed; campaigns collide by folder overlap; the unit budgets are the
// ledger's; done is the engine's own check; a setup failure, missing file tools and a changed oracle
// stop the campaign instead of costing units their attempts; the one harness contract.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { LedgerEvent } from '../../src/campaign/index.js'
import type { AgentLike, GuardCall } from '../../src/host/internal.js'
import {
  AGENT_TOOLS_TEXT, APPROVED_NOTE, NETWORK_NOTE, ORACLE_PARTIAL_TEXT, approvalNote, campaignsCollide, countBudget, oracleDigest, oracleNote, pathHolds, suiteNote,
} from '../../src/host/campaign/engine.js'
import type { CampaignFiles } from '../../src/host/campaign/files.js'
import { roleToolExists } from '../../src/host/campaign/index.js'
import type { CampaignRun, UnitBudget } from '../../src/host/campaign/engine.js'
import { ENGINE_OWNED_DENY, consentOf, tookOver, TAKEOVER_NOTE, undrivenDeny } from '../../src/host/campaign/host.js'
import { isCampaignView } from '../../src/host/campaign/approval.js'
import { inRunnerOutput, inTestFolder, namesFile, readIntegrity, textHash } from '../../src/host/campaign/integrity.js'
import { MARK_ROOM, bareNote, markNote, readMark, signerFor } from '../../src/host/campaign/marks.js'
import { NOT_DONE_TITLE, campaignNow, reminderLine } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { DENIED_TOOLS, roleToolFilter, unitDirOf } from '../../src/host/campaign/roles.js'
import { AT, ROOT, TEST_SIGN, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sealed, settle, shopWorkspace, syntheticPlan, writeCapture } from './helpers.js'
import type { Rig } from './helpers.js'

const runEvent = (id: string, note: string, state = 'running'): unknown => ({ type: 'plugin:aidlc/run', time: Date.parse(AT), data: { id, kind: 'translation', state, phase: 'implementation', goal: null, note } })
const runNotes = (r: Rig): string[] => (r.host.records('plugin:aidlc/run') as { note: string | null }[]).map(x => bareNote(x.note) ?? '')
const noteOf = (run: CampaignRun, unit: string): string => run.fold!.units.get(unit)!.note ?? ''
const writeCall = (r: Rig, agentId: string, ...paths: string[]): GuardCall => ({
  name: 'write', arguments: {}, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [],
}) as unknown as GuardCall

/** The old run of a session lets go (its session restarts): no more claims or writes from it. */
async function letGo(r: Rig, run: CampaignRun): Promise<void> {
  run.detach()
  await run.flushed()
  r.campaigns.campaigns.delete('s1')
}

/** Remove the run records of the session log whose note starts with a prefix (the fake host keeps `appended` apart). */
function dropRunRecords(r: Rig, prefix: string): void {
  const events = r.root.session.events as { type?: string; data?: { note?: unknown } }[]
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type === 'plugin:aidlc/run' && typeof event.data?.note === 'string' && event.data.note.startsWith(prefix)) events.splice(i, 1)
  }
}

// ---- R3-1: host marks ------------------------------------------------------------------------------------

test('R3-1: a host mark is bound to the campaign, the time and the words; nothing reads without the key', () => {
  const marked = markNote(TEST_SIGN, 'camp-a', APPROVED_NOTE, 1_000)!
  assert.ok(marked.startsWith(APPROVED_NOTE) && marked.length - APPROVED_NOTE.length <= MARK_ROOM)
  assert.deepEqual(readMark(TEST_SIGN, 'camp-a', marked), { text: APPROVED_NOTE, at: 1_000 })
  assert.equal(bareNote(marked), APPROVED_NOTE)
  assert.equal(bareNote('a plain note'), 'a plain note')
  assert.equal(readMark(TEST_SIGN, 'camp-b', marked), null, 'another campaign')
  assert.equal(readMark(TEST_SIGN, 'camp-a', APPROVED_NOTE), null, 'no mark')
  assert.equal(readMark(TEST_SIGN, 'camp-a', marked.replace(APPROVED_NOTE, `${APPROVED_NOTE} too`)), null, 'other words under the same mark')
  assert.equal(readMark(signerFor(() => 'another key'), 'camp-a', marked), null, 'another key')
  assert.equal(readMark(undefined, 'camp-a', marked), null)
  assert.equal(markNote(signerFor(() => null), 'camp-a', APPROVED_NOTE, 1), null, 'no key, no mark')
  assert.equal(markNote(undefined, 'camp-a', APPROVED_NOTE, 1), null)
})

test('R3-1: the approval, the oracle digest, the baseline and the narrowed network count only with the host mark of this campaign', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  await letGo(r, run)
  const id = run.id
  const approval = approvalNote(run.record, null)
  assert.ok(approval.length + MARK_ROOM <= 400, 'the marked approval note fits a run record')
  const digest = 'a'.repeat(32)
  const kinds = [approval, oracleNote(digest), suiteNote({ passed: 9, failed: 0 }), NETWORK_NOTE]
  // Each kind as another writer could put it into a run record of this campaign: the words alone.
  for (const note of kinds) {
    const forged = consentOf([runEvent(id, note)], id, AT, TEST_SIGN)
    assert.deepEqual([forged.approved, forged.terms, forged.oracle, forged.suite, forged.offline], [false, null, undefined, undefined, undefined], note.slice(0, 40))
  }
  // Marked for another campaign: still nothing.
  const elsewhere = consentOf(kinds.map(note => runEvent(id, markNote(TEST_SIGN, 'camp-other', note, 5)!)), id, AT, TEST_SIGN)
  assert.equal(elsewhere.approved, false)
  assert.equal(elsewhere.oracle, undefined)
  // Marked by the host for this campaign: all of them count.
  const real = kinds.map((note, i) => runEvent(id, markNote(TEST_SIGN, id, note, 10 + i)!))
  const all = consentOf(real, id, AT, TEST_SIGN)
  assert.deepEqual([all.approved, all.oracle, all.suite, all.offline], [true, digest, { passed: 9, failed: 0 }, true])
  assert.equal(all.terms?.targetRoot, run.record.targetRoot)
  // An older marked record copied after newer ones is not the newest word.
  const copied = runEvent(id, markNote(TEST_SIGN, id, oracleNote('b'.repeat(32)), 5)!)
  assert.equal(consentOf([...real, copied], id, AT, TEST_SIGN).oracle, digest)
  // Without the signer nothing is read.
  assert.equal(consentOf(real, id, AT).approved, false)
  // The take-over record is the host's too.
  assert.equal(tookOver([runEvent(id, TAKEOVER_NOTE)], id, TEST_SIGN), false)
  assert.equal(tookOver([runEvent(id, markNote(TEST_SIGN, id, TAKEOVER_NOTE, 20)!)], id, TEST_SIGN), true)
})

test('R3-1: after a reload an unmarked approval note in the session log approves nothing: no agent, no build, the design waits', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  await letGo(r, run)
  // The host's own approval record is gone; what is left reads like one (a note another writer chose).
  dropRunRecords(r, APPROVED_NOTE)
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'implementation', goal: null, note: run.approvalNote() })
  await r.campaigns.idle()
  const spawns = r.kit.spawner.requests.length
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run)
  assert.equal(loaded.consentKnown, true)
  assert.equal(loaded.approved, false)
  assert.equal(loaded.record.design.approved, false)
  assert.equal(loaded.stage, 'design')
  assert.equal(r.subagents.specs.length, 0, 'no role agent')
  assert.equal(r.kit.spawner.requests.length, spawns, 'no install, build or test')
  // The same note with the host mark is an approval.
  await letGo(r, loaded)
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'planning', goal: null, note: sealed(r, run.id, run.approvalNote()) })
  await r.campaigns.idle()
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  assert.equal(r.campaigns.campaigns.get('s1')!.approved, true)
})

// ---- R3-4: the narrowed network choice is a host record --------------------------------------------------------

test('R3-4: offline only chosen after the approval is recorded by the host; a record on disk widened again is put back at the next load', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  assert.equal(run.record.design.network, 'allow-listed')
  assert.equal((await run.setNetwork('offline-only')).ok, true)
  assert.ok(runNotes(r).includes(NETWORK_NOTE), 'the narrowing is in the session records')
  assert.equal((await run.setNetwork('allow-listed')).ok, false, 'it never widens again')
  await letGo(r, run)
  const path = `.cortex/aidlc/campaigns/${run.id}/campaign.json`
  const disk = JSON.parse(r.files.get(path)!) as { design: { network: string } }
  assert.equal(disk.design.network, 'offline-only')
  // A script in the workspace writes "allow listed" back.
  disk.design.network = 'allow-listed'
  r.files.set(path, JSON.stringify(disk))
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.equal(loaded.approved, true)
  assert.equal(loaded.record.design.network, 'offline-only')
  assert.equal(loaded.networkPolicy().choice, 'offline-only')
  assert.ok(r.host.cards.some(c => /changed outside Cortex \(the approved terms\)/u.test(c.text)), 'the person is told')
  await loaded.flushed()
  assert.equal((JSON.parse(r.files.get(path)!) as { design: { network: string } }).design.network, 'offline-only', 'and the record is corrected on disk')
})

// ---- R3-1: a stopped campaign is continued ---------------------------------------------------------------------------

test('R3-1: after a stop and a reopen "start campaign" continues the same campaign with its evidence; no second campaign is made', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  assert.ok(run.allSettled())
  assert.equal((await r.campaigns.stop(r.root)).kind, 'success')
  assert.equal(run.stage, 'cancelled')
  // The session is reopened: its agent is disposed and a load skips the cancelled run.
  r.campaigns.agentDisposed(r.root)
  await r.campaigns.idle()
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  assert.equal(r.campaigns.campaigns.get('s1'), undefined)
  const folders = async (): Promise<string[]> => r.files.fs.readdir(join(ROOT, '.cortex/aidlc/campaigns'))
  assert.deepEqual(await folders(), [run.id])
  const answer = await r.campaigns.startByPerson(r.root)
  assert.equal(answer.kind, 'success', answer.text)
  const back = r.campaigns.campaigns.get('s1')!
  assert.ok(back !== undefined && back !== run)
  assert.equal(back.id, run.id, 'the same campaign id')
  assert.deepEqual(await folders(), [run.id], 'no second campaign folder')
  assert.equal(back.approved, true, 'the approval is read back from the records')
  assert.ok(back.allSettled(), 'the ledger and the evidence are kept')
  assert.equal(back.stateOf('src/mod0::f0'), 'verified')
  assert.ok(back.evidence.get('src/mod0::f0') !== undefined)
  assert.equal(back.stage, 'integrating')
  assert.equal((r.host.records('plugin:aidlc/run') as { state: string }[]).at(-1)!.state, 'running')
  await back.flushed()
  assert.ok(r.files.get(`.cortex/aidlc/campaigns/${run.id}/writer.lock`) !== undefined, 'it is the writer again')
})

// ---- R3-3: an open campaign nobody drives ------------------------------------------------------------------------------

test('R3-3: with its writer gone an open campaign keeps its target files and its folder closed to every agent of the workspace', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  run.record = { ...run.record, stage: 'running' }
  await run.persist()
  await letGo(r, run)
  const other = r.host.makeAgent('s2')
  r.host.activate(other)
  assert.equal(isCampaignView(r.host.face, other.session), false)
  // Before the open campaigns were read nothing is known; the first look reads them off the write path.
  r.campaigns.scanUndriven(other.session, ROOT)
  await r.campaigns.idle()
  assert.equal(r.campaigns.guard(writeCall(r, 's2', 'go/mod0.go'))?.deny, undrivenDeny(run.id))
  assert.equal(r.campaigns.guard(writeCall(r, 's2', `${run.relDir}/units.jsonl`))?.deny, undrivenDeny(run.id))
  assert.equal(r.campaigns.guard(writeCall(r, 's2', 'README.md')), undefined)
  // With a live writer again the writer's own rules answer.
  r.campaigns.campaigns.set('s1', run)
  assert.equal(r.campaigns.guard(writeCall(r, 's2', 'go/mod0.go'))?.deny, ENGINE_OWNED_DENY)
  // A stopped campaign closes nothing.
  r.campaigns.campaigns.delete('s1')
  const record = `.cortex/aidlc/campaigns/${run.id}/campaign.json`
  r.files.set(record, JSON.stringify({ ...JSON.parse(r.files.get(record)!) as object, stage: 'cancelled' }))
  r.clock.now += 60_000
  r.campaigns.scanUndriven(other.session, ROOT)
  await r.campaigns.idle()
  assert.equal(r.campaigns.guard(writeCall(r, 's2', 'go/mod0.go')), undefined)
})

// ---- R3-4: campaigns collide by folder overlap ----------------------------------------------------------------------------

test('R3-4: an in-place campaign collides with an open campaign into a separate folder; two separate folders do not', () => {
  assert.equal(pathHolds('.', 'rust'), true)
  assert.equal(pathHolds('rust', 'rust/src'), true)
  assert.equal(pathHolds('rust', 'rusty'), false)
  assert.equal(pathHolds('rust', '.'), false)
  const cpp = { targetRoot: 'rust', roots: ['.'] }
  const go = { targetRoot: 'go', roots: ['.'] }
  const inPlace = { targetRoot: '.', roots: ['.'] }
  assert.equal(campaignsCollide(inPlace, cpp), true, 'target "." rewrites the sources the other campaign hashed')
  assert.equal(campaignsCollide(cpp, inPlace), true)
  assert.equal(campaignsCollide(inPlace, inPlace), true)
  assert.equal(campaignsCollide(cpp, cpp), true)
  assert.equal(campaignsCollide(cpp, { targetRoot: 'rust/core', roots: ['.'] }), true, 'a folder inside the other target')
  assert.equal(campaignsCollide(cpp, go), false)
  assert.equal(campaignsCollide(cpp, { targetRoot: 'go', roots: ['rust/legacy'] }), true, 'the other campaign reads its sources from this target folder')
})

test('R3-4: a js->ts campaign is refused beside an open C++ to Rust campaign of the same workspace', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await run.persist()
  await letGo(r, run)
  const other = r.host.makeAgent('s2')
  r.host.activate(other)
  const started = await r.campaigns.startFromDetect(other, { ...detectFor({ from: 'JavaScript', to: 'TypeScript' }), at: '2026-11-15T00:00:00.000Z' }, false)
  assert.equal(started, null)
  assert.ok(r.host.cards.some(c => c.session === 's2' && c.text.includes(run.id)), 'the card names the open campaign')
  assert.equal(r.campaigns.campaigns.get('s2'), undefined)
})

// ---- P3R3-6: the unit budgets are the ledger's -------------------------------------------------------------------------------

test('P3R3-6: the budgets are counted from the ledger events and start afresh only at a capture, a stale mark or a re-queue', () => {
  const budgets = new Map<string, UnitBudget>()
  const event = (from: LedgerEvent['from'], to: LedgerEvent['to'], note: string | null, unit = 'u'): LedgerEvent => ({ ts: AT, unit, from, to, actor: 'engine', attempt: 1, note, evidenceRef: null })
  countBudget(budgets, event('equivalence', 'failed', 'Not equivalent: input 1, expected 2, got 3'))
  countBudget(budgets, event('reviewing', 'translating', 'Review: use an iterator'))
  countBudget(budgets, event('compiling', 'compiling', 'Escalated: a fresh attempt after the repair rounds ran out'))
  countBudget(budgets, event('compiling', 'compiling', 'Repair round 2 of 6: mismatched types'))
  // The engine returning a unit to its durable state is no failure of the work.
  countBudget(budgets, event('equivalence', 'failed', 'Interrupted: the provider failed'))
  countBudget(budgets, event('equivalence', 'captured', 'Returned after a restart: no worker was running it'))
  assert.deepEqual(budgets.get('u'), { eqFailures: 1, rejects: 1, escalated: 1 })
  countBudget(budgets, event('equivalence', 'failed', 'Not equivalent', 'v'))
  countBudget(budgets, event('queued', 'captured', 'Behaviour captured: 2 golden pairs'))
  assert.equal(budgets.get('u'), undefined, 'a new capture starts afresh')
  assert.deepEqual(budgets.get('v'), { eqFailures: 1, rejects: 0, escalated: 0 })
  countBudget(budgets, event('failed', 'stale', 'The source changed', 'v'))
  assert.equal(budgets.get('v'), undefined)
})

test('P3R3-6: two equivalence failures, a restart, then one more failure parks the unit (the budget is not handed back)', async () => {
  // The target harness always prints a wrong value: the unit can never pass.
  const r = rig({ toolchain: { target: (_dir, cases) => cases.map(() => 99) } })
  const unit = 'src/mod0::f0'
  let translations = 0
  r.subagents.respond = spec => {
    if (spec.label === `Translator: ${unit}` && ++translations > 2) return new Promise<never>(() => undefined)
    return defaultResponder(spec, 0)
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 2000 && (run.budgets.get(unit)?.eqFailures ?? 0) < 2; i++) await settle(2)
  assert.equal(run.budgets.get(unit)?.eqFailures, 2)
  assert.notEqual(run.stateOf(unit), 'parked')
  // The session restarts mid-unit.
  await letGo(r, run)
  r.subagents.respond = defaultResponder
  const before = r.subagents.specs.filter(spec => spec.label === `Translator: ${unit}`).length
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run)
  assert.ok((loaded.budgets.get(unit)?.eqFailures ?? 0) >= 2, 'the two failures are read back from the ledger')
  await drain(loaded, 3000)
  assert.equal(loaded.stateOf(unit), 'parked')
  assert.match(noteOf(loaded, unit), /Not equivalent[\s\S]*\(3 attempts\)/u)
  assert.equal(r.subagents.specs.filter(spec => spec.label === `Translator: ${unit}`).length - before, 1, 'one more translation, not three')
})

// ---- N10, N11, R3-5: done is the engine's own check ---------------------------------------------------------------------------

test('N10: a run closed with a unit still queued is not done, with or without the waiver; the Now card never reads as verified', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  run.record = { ...run.record, stage: 'running' }
  assert.equal(await run.markDone(), false)
  assert.equal(await run.markDone(true), false, 'the waiver accepts weak evidence, never units still in work')
  assert.notEqual(run.stage, 'done')
  assert.match(run.doneProblem ?? '', /neither verified nor parked yet/u)
  const base: NowInput = {
    id: run.id, stage: 'integrating', pair: { from: 'JavaScript', to: 'TypeScript' }, approved: true, designFile: null, unsafeBudget: 0, policy: 'exact',
    stop: null, missingTools: [], counts: { verified: 19, total: 20, inFlight: 0, parked: 0, working: 0 }, block: null, approval: null, refs: [],
    harness: 'test-suite', plannerLive: false, decision: null, runFinished: true, paused: false, at: AT,
  }
  // A finished run record alone is no done card.
  assert.equal(campaignNow(base)!.card.kind, 'working')
  const refused = campaignNow({ ...base, doneProblem: '1 unit is neither verified nor parked yet' })!
  assert.equal(refused.card.kind, 'problem')
  assert.equal(refused.card.title, NOT_DONE_TITLE)
  assert.match(refused.card.detail, /1 unit is neither verified nor parked yet/u)
  assert.equal(campaignNow({ ...base, stage: 'done' })!.card.kind, 'done')
  assert.match(reminderLine({ stage: 'integrating', pair: base.pair, counts: base.counts, decision: null, stop: null, approved: true, doneProblem: 'the whole build of the target fails: x' }) ?? '', /not done: the whole build of the target fails/u)
  // R3-7: no stub wording for a plan without skeleton units.
  assert.equal(campaignNow({ ...base, runFinished: false, skeletons: false })!.card.detail, 'The integrator runs a whole build and the carried tests on the translated code.')
})

test('R3-5: done needs a passing whole build of the final target; a failing one keeps the campaign in integration and says why', async () => {
  // The whole-project compiler check (tsc --noEmit) reports an error in the verified unit's own file while `broken`.
  let broken = false
  const r = rig({ answer: req => (broken && inner(req.argv).includes('--noEmit') ? { code: 2, stdout: 'src/mod0.ts(1,1): error TS2304: Cannot find name x.\n' } : {}) })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  assert.equal(run.stage, 'integrating')
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  broken = true
  // The run was closed (a new finished record): the engine checks the final tree itself.
  assert.equal(await run.markDone(undefined, true), false)
  assert.equal(run.stage, 'integrating')
  assert.match(run.doneProblem ?? '', /the whole build of the target fails/u)
  assert.equal(run.hostFields.lastWholeBuild?.ok, false)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', 'a whole-program failure sends no unit back by guesswork')
  assert.ok(runNotes(r).some(n => n.startsWith('Checked before done: the whole build of the target fails')), 'the run is opened again with the reason')
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, NOT_DONE_TITLE)
  // Fixed: the next close passes the whole build and the carried tests, and the campaign is done.
  broken = false
  const seen = r.kit.spawner.requests.length
  const done = await run.markDone(undefined, true)
  assert.equal(done, true, run.doneProblem ?? 'done')
  assert.ok(r.kit.spawner.requests.length > seen, 'the engine ran its own check of the final tree')
  assert.equal(run.stage, 'done')
  assert.equal(run.doneProblem, null)
  assert.equal(run.stateOf('src/mod0::f0'), 'integrated', 'the engine ran what integration asks for')
  assert.equal(run.hostFields.lastWholeBuild?.ok, true)
  assert.equal(run.hostFields.lastWholeTest?.ok, true)
})

// ---- R3-8: a setup failure is the campaign's stop --------------------------------------------------------------------------------

test('R3-8: a first build that fails with no error in a unit file stops the campaign with a card; no repair round, nothing parked; Check again goes on', async () => {
  let missing = true
  const r = rig({ answer: req => (missing && inner(req.argv).includes('build') ? { code: 1, stderr: 'go: go.mod file not found in current directory or any parent directory\n' } : {}) })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  const stop = run.hostFields.stop
  assert.ok(stop !== null, `the campaign did not stop; unit states: ${[...run.fold!.units.entries()].map(([id, u]) => `${id}=${u.state} (${u.note ?? ''})`).join(', ')}`)
  assert.equal(stop.code, 'setup')
  assert.match(stop.message, /go\.mod file not found/u)
  assert.equal([...run.fold!.units.values()].filter(u => u.state === 'parked').length, 0, 'no unit is parked for it')
  assert.ok(!runNotes(r).some(n => /Repair round/u.test(n)))
  assert.ok(![...run.fold!.units.values()].some(u => /Repair round/u.test(u.note ?? '')), 'no repair round was spent')
  assert.equal(run.isClaiming, false)
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.kind, 'problem')
  assert.equal(card.card.title, 'The target project does not build')
  assert.ok(runNotes(r).some(n => n.startsWith('Campaign stopped: ')), 'the run record has the fixed lead')
  // The person fixed the project: Check again lifts the stop and the units go on.
  missing = false
  assert.equal(await run.retryStop(), true)
  assert.equal(run.hostFields.stop, null)
  await drain(run, 3000)
  assert.ok(run.allSettled())
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
})

// ---- R3-9: role agents get an allow list, or do not start ---------------------------------------------------------------------------

test('R3-9: the tool filter of a role is an allow list of file tools; when the tools cannot be confirmed no agent starts and the campaign says so', async () => {
  const all = (name: string): boolean => ['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'apply_patch', 'bash', 'subagent', 'mcp__files__write', 'schedule_create'].includes(name)
  assert.deepEqual(roleToolFilter('campaign-translator', all), { allow: ['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'apply_patch'] })
  assert.deepEqual(roleToolFilter('campaign-reviewer', all), { allow: ['read', 'read_image', 'glob', 'grep'] })
  assert.deepEqual(roleToolFilter('campaign-verifier', all), { allow: ['read', 'read_image', 'glob', 'grep'] })
  for (const role of ['campaign-translator', 'campaign-test-author', 'campaign-reviewer'] as const) {
    assert.ok(!roleToolFilter(role, all)!.allow.some(name => (DENIED_TOOLS as readonly string[]).includes(name) || name.startsWith('mcp__') || name.startsWith('schedule_')), role)
  }
  // Nothing can be confirmed: no listing, a lookup that always says no (or throws), no read tool, no write tool for a writer.
  assert.equal(roleToolFilter('campaign-translator', undefined), null)
  assert.equal(roleToolFilter('campaign-translator', () => false), null)
  assert.equal(roleToolFilter('campaign-translator', () => { throw new Error('no tools') }), null)
  assert.equal(roleToolFilter('campaign-translator', name => name === 'read'), null)
  assert.deepEqual(roleToolFilter('campaign-reviewer', name => name === 'read'), { allow: ['read'] })
  // In the engine: the campaign stops with the agents card instead of starting an agent with a shell.
  const r = rig()
  r.root.ctx.tools.get = () => undefined
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(r.subagents.specs.length, 0, 'no role agent was started')
  assert.equal(run.hostFields.stop?.code, 'agents')
  assert.equal(run.hostFields.stop?.message, AGENT_TOOLS_TEXT)
  assert.equal([...run.fold!.units.values()].filter(u => u.state === 'parked').length, 0)
})

// ---- R3-2, R3-6, R3-12 c: the one harness contract ---------------------------------------------------------------------------------

test('R3-2: a golden cases file with a line that is not a case fails the capture; the line is never dropped', async () => {
  const r = rig()
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    const golden = /(\S+\/golden\/[^/\s]+)\/cases\.jsonl/u.exec(spec.request.prompt[0]!.text)?.[1]
    if (spec.label.startsWith('Test author') && golden !== undefined) r.files.set(`${golden}/cases.jsonl`, '{"input": [1, 2], "expected": 3}\nthis line is not JSON\n{"input": [0, 0], "expected": 0}\n')
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /has problems: line 2: not JSON/u)
  assert.equal(run.evidence.get('src/mod0::f0')?.golden.total ?? 0, 0, 'no pairs were counted from a file with a bad line')
})

test('R3-6: a harness that names neither the source nor the target file of its unit fails the capture', async () => {
  assert.equal(namesFile('import json\nfrom src import mod0\n', ['src/mod0.py']), true, 'the module name as a word')
  assert.equal(namesFile('run("src/mod0.py")', ['src/mod0.py']), true)
  assert.equal(namesFile('def add(a, b): return a + b\n', ['src/mod0.py']), false, 'its own copy of the logic')
  assert.equal(namesFile('import mod01\n', ['src/mod0.py']), false, 'another module whose name starts alike')
  const r = rig()
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    const harness = /(\S+\/harness\/[^/\s]+)\/source\.py/u.exec(spec.request.prompt[0]!.text)?.[1]
    if (spec.label.startsWith('Test author') && harness !== undefined) r.files.set(`${harness}/source.py`, 'import json, sys\ndef add(a, b):\n    return a + b\n')
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /source harness[\s\S]*does not name a source file of the unit/u)
})

test('R3-12 c: cases whose expected values are all defaults are not refused by the check before the translation; the unit notes say the check could not tell', async () => {
  // The untranslated stub prints 0 for every case, and every expected value is 0.
  const r = rig({ toolchain: { target: (_dir, cases) => cases.map(() => 0) } })
  r.subagents.onStart = spec => writeCapture(r.files, spec, { cases: [{ input: [0, 0], expected: 0 }, { input: [1, -1], expected: 0 }] })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.ok((run.notes.get('src/mod0::f0') ?? []).some(n => /could not tell/u.test(n.note)))
})

// ---- R3-4 of pass 5: test folders are the oracle ----------------------------------------------------------------------------------

test('R3-4 (pass 5): fixtures, snapshots and mocks under test folders are hashed with the carried tests and closed to tool writes', async () => {
  assert.equal(inTestFolder('test/fixtures/order.json'), true)
  assert.equal(inTestFolder('src/__mocks__/db.js'), true)
  assert.equal(inTestFolder('pkg/tests/__snapshots__/a.snap'), true)
  assert.equal(inTestFolder('src/cart.js'), false)
  assert.equal(inTestFolder('node_modules/x/test/a.js'), false)
  assert.equal(inTestFolder('.cortex/aidlc/campaigns/c/golden/u/cases.jsonl'), false)
  assert.equal(inRunnerOutput('pkg/tests/__snapshots__/a.snap'), true)
  assert.equal(inRunnerOutput('test/fixtures/order.json'), false)
  const r = rig({ files: { ...shopWorkspace(), 'test/cart.test.js': 'assert(true)\n', 'test/fixtures/order.json': '{"total": 3}\n', 'test/__snapshots__/cart.snap': 'exports[`total`] = `3`\n' } })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.recordOracle()
  const tests = run.integrity.tests!
  assert.equal(tests['test/fixtures/order.json'], textHash('{"total": 3}\n'))
  assert.ok(tests['test/__snapshots__/cart.snap'] !== undefined && tests['test/cart.test.js'] !== undefined)
  assert.equal(await run.oracleProblem(), null)
  // Expected-output data changed: the oracle changed.
  r.files.set('test/fixtures/order.json', '{"total": 4}\n')
  assert.match(await run.oracleProblem() ?? '', /test\/fixtures\/order\.json changed after the design approval/u)
  r.files.set('test/fixtures/order.json', '{"total": 3}\n')
  // A mock added later changes what the tests check; a snapshot the runner writes itself does not.
  r.files.set('test/__snapshots__/new.snap', 'x\n')
  assert.equal(await run.oracleProblem(), null)
  r.clock.now += 10_000
  r.files.set('test/__mocks__/db.js', 'module.exports = {}\n')
  r.clock.now += 10_000
  assert.match(await run.oracleProblem() ?? '', /test\/__mocks__\/db\.js was added after the design approval/u)
})

// ---- pass 5 R3-1: a shared target file written while the unit is reviewed ----------------------------------------

/**
 * A py->go campaign of one body unit whose Idiom reviewer run stands for a sibling: the first review
 * appends a line to the unit's target file before the reviewer answers (the fakes run a responder
 * before the role answers, which is the hook a two-worker interleaving needs). `breaks`: from that
 * write until the unit's next translation the target harness prints wrong values.
 */
function sharedFileRig(breaks: boolean): { r: Rig; unit: string; target: () => string; targetRuns: () => number; atReview: () => number; translations: () => number } {
  const unit = 'src/mod0::f0'
  const dir = unitDirOf(unit)
  const seen = { target: '', reviews: 0, translations: 0, broken: false, atReview: -1 }
  const r: Rig = rig({
    toolchain: { target: (unitDir, cases) => (seen.broken && unitDir === dir ? cases.map(() => 'wrong') : null) },
    respond: (spec, n) => {
      if (spec.label === `Translator: ${unit}`) {
        seen.translations++
        seen.broken = false
        seen.target = /Target files \(yours to write only as the translator\): (.+)\.$/mu.exec(spec.request.prompt[0]!.text)?.[1]?.split(', ')[0] ?? ''
      }
      if (spec.label === `Idiom reviewer: ${unit}` && ++seen.reviews === 1) {
        seen.atReview = targetRuns()
        r.files.set(seen.target, `${r.files.get(seen.target) ?? ''}// a unit sharing this file wrote here during the review\n`)
        seen.broken = breaks
      }
      return defaultResponder(spec, n)
    },
  })
  const targetRuns = (): number => r.kit.spawner.requests.map(req => inner(req.argv)).filter(argv => argv.some(a => a.replace(/\\/gu, '/').endsWith(`/harness/${dir}/target.py`))).length
  return { r, unit, target: () => seen.target, targetRuns, atReview: () => seen.atReview, translations: () => seen.translations }
}

test('pass 5 R3-1: a shared target file written during the review: the check runs again before the unit is verified, and the verified hashes are those of that passing check', async () => {
  const s = sharedFileRig(false)
  const run = await runningCampaign(s.r, syntheticPlan(1), 'py->go')
  await run.startUnits(s.r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf(s.unit), 'verified')
  assert.ok(s.target() !== '' && s.atReview() >= 1, 'the review ran after a target harness run')
  // (a) one more target harness run after the reviewer said ok, before verified.
  assert.equal(s.targetRuns(), s.atReview() + 1, 'the engine checked the unit again on the file as the sibling left it')
  assert.equal(s.translations(), 1, 'a passing re-run needs no new translation')
  // (b) the hashes kept at verified are those of the file the passing check ran on (with the sibling line).
  const text = s.r.files.get(s.target())!
  assert.ok(text.includes('a unit sharing this file wrote here'))
  assert.deepEqual(run.integrity.targets[s.unit], { [s.target()]: textHash(text) })
  assert.equal(run.budgets.get(s.unit)?.eqFailures ?? 0, 0)
  assert.equal(run.budgets.get(s.unit)?.rejects ?? 0, 0)
})

test('pass 5 R3-1: when the re-run before verified finds a mismatch the unit is translated again and no attempt of its budgets is counted', async () => {
  const s = sharedFileRig(true)
  const run = await runningCampaign(s.r, syntheticPlan(1), 'py->go')
  await run.startUnits(s.r.root)
  await drain(run, 3000)
  // (c) the sibling broke it: not verified on the first review, translated again, then verified.
  assert.equal(s.translations(), 2, 'translated again')
  assert.equal(run.stateOf(s.unit), 'verified')
  assert.equal(run.hostFields.stop, null)
  const ledger = s.r.files.get(`${run.relDir}/units.jsonl`)!.trim().split('\n').map(line => JSON.parse(line) as LedgerEvent).filter(e => e.unit === s.unit)
  const back = ledger.find(e => e.from === 'reviewing' && e.to !== 'verified')
  assert.ok(back !== undefined, 'the unit left the review without being verified')
  assert.match(back.note ?? '', /A unit that shares .* changed it after this unit was checked/u)
  assert.ok(!ledger.some(e => e.to === 'failed' || e.to === 'parked'), 'no equivalence failure and no park is recorded for it')
  assert.ok(!ledger.some(e => (e.note ?? '').startsWith('Not equivalent') || (e.note ?? '').startsWith('Review:')), 'nothing the budgets count')
  assert.equal(run.budgets.get(s.unit)?.eqFailures ?? 0, 0, 'no equivalence attempt counted')
  assert.equal(run.budgets.get(s.unit)?.rejects ?? 0, 0, 'no review rejection counted')
  assert.deepEqual(run.integrity.targets[s.unit], { [s.target()]: textHash(s.r.files.get(s.target())!) })
})

// ---- round a3-r2: the tool lookup, a capped oracle list, oracle reads, the mark time --------------------------------

test('R3-9: the host asks the tool registry with the agent as the scope; a lookup of the global view alone starts no role agent', async () => {
  const calls: { name: string; scope: unknown }[] = []
  // The desktop bundle: the file tools are mounted by the agent preset, so they exist for the agent and not globally.
  const agent: AgentLike = {
    id: 'a1', session: { id: 'a1', header: { id: 'a1' } },
    ctx: { tools: { get: (name: string, scope?: unknown) => { calls.push({ name, scope }); return scope === agent && ['read', 'write', 'bash'].includes(name) ? {} : undefined } } },
  } as unknown as AgentLike
  assert.equal(roleToolExists(agent, 'read'), true)
  assert.equal(roleToolExists(agent, 'glob'), false)
  assert.ok(calls.length === 2 && calls.every(call => call.scope === agent), 'every lookup names the agent as the scope')
  assert.deepEqual(roleToolFilter('campaign-translator', name => roleToolExists(agent, name)), { allow: ['read', 'write'] })
  assert.deepEqual(roleToolFilter('campaign-reviewer', name => roleToolExists(agent, name)), { allow: ['read'] })
  // A lookup that throws, a context with no registry: "not there".
  assert.equal(roleToolExists({ id: 'a2', ctx: { tools: { get: () => { throw new Error('no registry') } } } } as unknown as AgentLike, 'read'), false)
  assert.equal(roleToolExists({ id: 'a3', ctx: {} } as unknown as AgentLike, 'read'), false)
  // The suites run the same lookup against a registry that answers only in the agent scope.
  const r = rig()
  assert.equal(r.root.ctx.tools.get('read'), undefined, 'nothing in the global view')
  assert.ok(r.root.ctx.tools.get('read', r.root) !== undefined)
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.hostFields.stop, null, 'no agents stop')
  assert.ok(r.subagents.specs.length > 0, 'role agents started')
  assert.ok(run.allSettled())
})

const TEST_TREE = {
  'test/cart.test.js': 'assert(true)\n', 'test/fixtures/a.json': '{"n": 1}\n', 'test/fixtures/b.json': '{"n": 2}\n',
  'test/__mocks__/db.js': 'module.exports = {}\n', 'test/__mocks__/net.js': 'module.exports = {}\n', 'test/__mocks__/clock.js': 'module.exports = {}\n',
}

test('a test-folder list cut at the cap or by a short listing is marked partial: no added-file hold that Check again could never lift; recorded files are still checked; said once', async () => {
  const r = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const run = await runningCampaign(r, syntheticPlan(1))
  run.testFileCap = 2
  await run.recordOracle()
  const tests = run.integrity.tests!
  const left = Object.keys(TEST_TREE).filter(file => tests[file] === undefined)
  assert.equal(Object.keys(tests).length, 2)
  assert.ok(left.some(file => file.startsWith('test/__mocks__/')), 'a mock the list never reached')
  assert.equal(run.integrity.partial, true)
  assert.equal(r.host.cards.filter(c => c.text === ORACLE_PARTIAL_TEXT).length, 1, 'said once')
  // Neither the quick check nor the full one reports the files the list never reached as added.
  assert.equal(await run.oracleProblem(), null)
  assert.equal(await run.oracleProblem(true), null)
  assert.equal(await run.oracleHold(true), null)
  assert.equal(run.hostFields.stop, null)
  // A recorded file that changes is still seen.
  const recorded = Object.keys(tests)[0]!
  const before = r.files.get(recorded)!
  r.files.set(recorded, `${before}// changed\n`)
  assert.match(await run.oracleProblem() ?? '', /changed after the design approval/u)
  r.files.set(recorded, before)
  assert.equal(await run.oracleProblem(), null)
  // The mark is part of the recorded digest and survives the integrity file.
  const plain = { ...run.integrity }
  delete plain.partial
  assert.notEqual(oracleDigest(run.integrity), oracleDigest(plain))
  assert.equal(readIntegrity(JSON.parse(JSON.stringify(run.integrity))).partial, true)
  assert.equal(readIntegrity(JSON.parse(JSON.stringify(plain))).partial, undefined)

  // A listing that was cut short when the list was taken: the same mark, with every listed file recorded.
  const short = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const files: CampaignFiles = short.files
  files.listed = async workspace => ({ paths: await short.files.list(workspace), truncated: true })
  const cut = await runningCampaign(short, syntheticPlan(1))
  await cut.recordOracle()
  assert.equal(cut.integrity.partial, true)
  short.clock.now += 10_000
  short.files.set('test/__mocks__/late.js', 'module.exports = {}\n')
  assert.equal(await cut.oracleProblem(true), null)

  // The whole list (the default cap, a whole listing): no mark, and an added mock holds as before.
  const whole = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const all = await runningCampaign(whole, syntheticPlan(1))
  await all.recordOracle()
  assert.equal(all.integrity.partial, undefined)
  assert.equal(whole.host.cards.filter(c => c.text === ORACLE_PARTIAL_TEXT).length, 0)
  whole.clock.now += 10_000
  whole.files.set('test/__mocks__/late.js', 'module.exports = {}\n')
  assert.match(await all.oracleProblem(true) ?? '', /test\/__mocks__\/late\.js was added after the design approval/u)

  // The runner configuration files come from the same listing (js->ts is a test-suite campaign): a
  // listing cut short at the approval that never reached tsconfig.json, then a whole listing that does.
  const configRig = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const configFiles: CampaignFiles = configRig.files
  let cutShort = true
  configFiles.listed = async workspace => {
    const paths = await configRig.files.list(workspace)
    return cutShort ? { paths: paths.filter(p => !/(?:^|[\/])tsconfig\.json$/u.test(p)), truncated: true } : { paths, truncated: false }
  }
  const suite = await runningCampaign(configRig, syntheticPlan(1))
  await suite.recordOracle()
  assert.equal(suite.integrity.partial, true)
  assert.ok(suite.integrity.config !== null && suite.integrity.config['package.json'] !== undefined, 'the listed configuration is recorded')
  assert.equal(suite.integrity.config?.['tsconfig.json'], undefined, 'the list never reached it')
  cutShort = false
  configRig.clock.now += 10_000
  assert.equal(await suite.oracleProblem(true), null, 'a configuration file the cut list never reached is not reported as added')
  assert.equal(await suite.oracleHold(true), null)
  assert.equal(suite.hostFields.stop, null)
  // A recorded configuration file that changes is still seen.
  const pkg = configRig.files.get('package.json')!
  configRig.files.set('package.json', JSON.stringify({ name: 'shop', scripts: { test: 'node -e 0' } }))
  assert.match(await suite.oracleProblem(true) ?? '', /test runner configuration package\.json changed after the design approval/u)
  configRig.files.set('package.json', pkg)
  assert.equal(await suite.oracleProblem(true), null)
  // With a whole listing at the approval the same added file still holds.
  const wholeConfig = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const listedAll = await runningCampaign(wholeConfig, syntheticPlan(1))
  await listedAll.recordOracle()
  assert.equal(listedAll.integrity.partial, undefined)
  assert.equal(await listedAll.oracleProblem(true), null)
  wholeConfig.clock.now += 10_000
  wholeConfig.files.set('jest.config.js', 'module.exports = {}\n')
  assert.match(await listedAll.oracleProblem(true) ?? '', /test runner configuration jest\.config\.js was added after the design approval/u)
})

test('the oracle check of two equivalences with nothing changed reads no carried file twice; a file whose stat moved is read again; the full check reads all', async () => {
  const r = rig({ files: { ...shopWorkspace(), ...TEST_TREE } })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.recordOracle()
  const carried = run.testFiles()
  assert.ok(carried.length >= Object.keys(TEST_TREE).length)
  const keys = new Set(carried.map(file => r.files.rel(file)))
  let reads = 0
  const read = r.files.read.bind(r.files)
  r.files.read = async path => { if (keys.has(r.files.key(path))) reads++; return read(path) }
  // What every unit equivalence calls. The first check after the approval reads each file once.
  assert.equal(await run.oracleHold(), null)
  assert.equal(reads, carried.length)
  // Two more equivalences, nothing changed: nothing is read or hashed again.
  assert.equal(await run.oracleHold(), null)
  assert.equal(await run.oracleHold(), null)
  assert.equal(reads, carried.length)
  // One file changes: it alone is read, and the change is seen; put back, it alone is read again.
  const file = 'test/fixtures/a.json'
  r.files.set(file, '{"n": 9}\n')
  assert.match(await run.oracleProblem() ?? '', /test\/fixtures\/a\.json changed after the design approval/u)
  r.files.set(file, TEST_TREE[file])
  assert.equal(await run.oracleProblem(), null)
  assert.ok(reads > carried.length && reads <= carried.length * 2 + 2, `only what moved is read again: ${reads}`)
  // The entry into integration and the done check read and hash every file.
  const at = reads
  assert.equal(await run.oracleProblem(true), null)
  assert.equal(reads, at + carried.length)
})

test('R3-1: the mark time of a campaign never goes back: records the host marks after the clock was set back still count, also after a reload', async () => {
  const r = rig()
  const id = 'camp-clock'
  const older = 'a'.repeat(32)
  const newer = 'b'.repeat(32)
  const first = r.campaigns.seal(id, oracleNote(older))!
  // The system clock steps back an hour (a manual change, a resume from sleep, a time sync).
  r.clock.now -= 3_600_000
  const second = r.campaigns.seal(id, oracleNote(newer))!
  const a = readMark(TEST_SIGN, id, first)!
  const b = readMark(TEST_SIGN, id, second)!
  assert.ok(b.at > a.at, 'the later mark is later, whatever the clock says')
  const consent = consentOf([runEvent(id, first), runEvent(id, second)], id, AT, TEST_SIGN)
  assert.equal(consent.oracle, newer, 'the record marked after the step back counts')
  assert.equal(consent.oraclePrevious, older)
  assert.equal(consent.markAt, b.at)
  // Another campaign is not moved by it: its mark is the clock.
  assert.ok(readMark(TEST_SIGN, 'camp-other', r.campaigns.seal('camp-other', 'x')!)!.at < a.at)

  // A reload: the newest mark of the stored records is the floor of the next one.
  const run = await runningCampaign(r, syntheticPlan(1))
  await letGo(r, run)
  const stored = (r.root.session.events as { type?: string; data?: { id?: string; note?: string | null } }[])
    .filter(e => e.type === 'plugin:aidlc/run' && e.data?.id === run.id)
    .map(e => readMark(TEST_SIGN, run.id, e.data?.note)?.at ?? -1)
  const newest = Math.max(...stored)
  assert.ok(newest > 0, 'the session log holds marked records of the campaign')
  r.clock.now -= 24 * 3_600_000
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.equal(loaded.approved, true)
  assert.equal(loaded.held, false)
  const next = readMark(TEST_SIGN, run.id, r.campaigns.seal(run.id, oracleNote(newer))!)!
  assert.ok(next.at > newest, 'a record marked after the reload is newer than every stored one')
  await letGo(r, loaded)
})
