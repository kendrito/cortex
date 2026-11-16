// Adversarial round 2 (A13): the approval read back from the session's own records, read-only views
// (phantom tags, refresh, the fork marker), writer claims, open campaigns on disk, a disposed root
// agent, a full agent pool, attempts that never ran, and the translation soundness fixes of pass 5
// round 2 (missing targets, inputs-only harnesses, the G-VAL floor, the runner configuration and
// suite baseline, integration bound to the files, every harness file hashed, golden pairs
// integrating without carried tests).
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { GuardCall, HostTool } from '../../src/host/internal.js'
import { HostRegistries } from '../../src/host/registries.js'
import { CampaignRun, SLOT_WAIT_CARD_MS } from '../../src/host/campaign/engine.js'
import { CampaignHost, RUNNER_CONFIG_DENY, VIEW_REFRESH_MS, changedOutsideText, openElsewhereText } from '../../src/host/campaign/host.js'
import { ENGINE_BLOCK } from '../../src/host/campaign/goal.js'
import { SLOT_STARVED_TITLE } from '../../src/host/campaign/now.js'
import { unitDirOf } from '../../src/host/campaign/roles.js'
import { TOOL_EXISTS, AT, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, syntheticPlan, writeCapture, TEST_SIGN } from './helpers.js'
import type { Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})

/** A second campaign host over the same fakes (a Cortex restart, or another window of this process). */
function host2(r: Rig, events: ((id: string) => Promise<readonly unknown[] | null>) | null = sessionEvents(r.host)): CampaignHost {
  const host = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 },
    ...events === null ? {} : { events },
  })
  r.host.listeners.length = 0
  r.host.listeners.push((session, event) => host.onEvent(session, event))
  return host
}

function registries(r: Rig, host: CampaignHost = r.campaigns): HostRegistries {
  const regs = new HostRegistries(r.host.face, {
    mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined,
    providersChanged: () => undefined, logger: { warn: () => undefined },
  })
  host.register(regs)
  return regs
}

function tool(regs: HostRegistries, name: string, agent: Parameters<HostTool['define']>[0]): { execute(input: unknown): Promise<string> } {
  return regs.tools.all.find(t => t.name === name)!.define(agent) as { execute(input: unknown): Promise<string> }
}

const noteOf = (run: CampaignRun, unit: string): string => run.fold!.units.get(unit)!.note ?? ''
const recordPath = (run: CampaignRun): string => `.cortex/aidlc/campaigns/${run.id}/campaign.json`
const readRecord = (r: Rig, run: CampaignRun): Record<string, unknown> => JSON.parse(r.files.get(recordPath(run))!) as Record<string, unknown>

const writeCall = (r: Rig, agentId: string, ...paths: string[]): GuardCall => ({
  name: 'write', arguments: {}, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [],
}) as unknown as GuardCall

/** A campaign in its design stage, drafted and never approved by the person (js->ts over the shop). */
async function designStage(r: Rig): Promise<CampaignRun> {
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  assert.equal(run.approved, false)
  return run
}

/** Let the old host's run go (its session is restarted): no more claims or writes from it. */
async function stopOld(r: Rig, run: CampaignRun): Promise<void> {
  run.detach()
  await run.flushed()
  r.campaigns.campaigns.delete('s1')
}

// ---- R2-1: approval and consent from the records ---------------------------------------------------------------

test('R2-1: an approval and a pane trace forged into campaign.json do not survive a restart: not approved, nothing built or fetched, a card', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  await stopOld(r, run)
  const spawned = r.kit.spawner.requests.length
  // A script the agent wrote changes the record: approved, running, with a pane trace of task 1.
  const forged = readRecord(r, run)
  forged.design = { ...(forged.design as object), approved: true, approvedAt: AT }
  forged.stage = 'running'
  forged.host = { ...(forged.host as object), paneApprovals: [{ task: 1, at: '2099-01-01T00:00:00.000Z' }] }
  r.files.set(recordPath(run), JSON.stringify(forged))
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.ok(loaded !== undefined, 'the session writes its campaign again')
  assert.equal(loaded.approved, false, 'the session never approved the design')
  assert.equal(loaded.stage, 'design', 'the stage goes back to design')
  assert.deepEqual(loaded.hostFields.paneApprovals, [], 'only recorded pane traces count')
  assert.equal(loaded.paneApproved(1, 0), false)
  const card = r.host.cards.find(c => c.text.startsWith('The campaign record'))
  assert.ok(card !== undefined, 'the person is told')
  assert.equal(card!.text, changedOutsideText('the design approval, the stage (running), the pane approvals', `${loaded.relDir}/campaign.json`))
  const saved = readRecord(r, loaded) as { design: { approved: boolean }; stage: string }
  assert.equal(saved.design.approved, false, 'the corrected record is saved')
  assert.equal(saved.stage, 'design')
  assert.match(await loaded.startUnits(r.root) ?? '', /before the campaign design is approved/u)
  assert.equal(r.kit.spawner.requests.length, spawned, 'no install, build or fetch ran')
  assert.equal(r.subagents.specs.length, 0)
})

test('R2-1: a take-over forced with a forged writer lock reads the approval from the records too', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  await stopOld(r, run)
  const forged = readRecord(r, run)
  forged.design = { ...(forged.design as object), approved: true, approvedAt: AT }
  forged.stage = 'running'
  r.files.set(recordPath(run), JSON.stringify(forged))
  // A fresh lock of another live process: the session only shows the campaign...
  await run.store.writeJson('writer.lock', { v: 1, pid: process.ppid, epoch: 'forged', session: 'elsewhere', at: new Date(r.clock.now).toISOString() })
  const h = host2(r)
  await h.agentCreated(r.root)
  assert.equal(h.views.get('s1')?.why, 'other-window')
  // ...until the lock goes and the person says "start campaign": the take-over loads the record again.
  r.files.files.delete(r.files.rel(`.cortex/aidlc/campaigns/${run.id}/writer.lock`))
  const spawned = r.kit.spawner.requests.length
  await h.startByPerson(r.root)
  await h.idle()
  const taken = h.campaigns.get('s1')!
  assert.ok(taken !== undefined)
  assert.equal(taken.approved, false)
  assert.equal(taken.stage, 'design')
  assert.ok(r.host.cards.some(c => c.text.startsWith('The campaign record')))
  assert.equal(r.kit.spawner.requests.length, spawned, 'nothing ran')
  assert.equal(r.subagents.specs.length, 0)
})

test('R2-1: approved terms changed on disk are put back from the approval record; a restart without readable records approves nothing until they are read', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  const terms = { budget: run.record.unsafeBudget, share: run.record.thresholds.share, floor: run.record.thresholds.floor }
  await stopOld(r, run)
  const forged = readRecord(r, run) as { unsafeBudget: number; thresholds: { share: number; floor: string }; policy: string }
  forged.unsafeBudget = 50
  forged.thresholds = { ...forged.thresholds, share: 0.1, floor: 'static' }
  forged.policy = 'intent'
  r.files.set(recordPath(run), JSON.stringify(forged))
  // The records cannot be read yet: nothing is approved, nothing runs.
  let readable = false
  const events = async (id: string): Promise<readonly unknown[] | null> => (readable ? r.host.agents.get(id)?.session.events ?? null : null)
  const h = host2(r, events)
  await h.agentCreated(r.root)
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.consentKnown, false)
  assert.equal(loaded.approved, false)
  loaded.pump()
  await settle(10)
  assert.equal(r.subagents.specs.length, 0, 'no unit runs before the approval is confirmed')
  // The records can be read again: the approved terms are put back over the changed record.
  readable = true
  r.clock.now += 60_000
  await h.bodyChanged(r.root.session, { rev: 1, tasks: [], approvals: [] } as never)
  assert.equal(loaded.consentKnown, true)
  assert.equal(loaded.approved, true)
  assert.equal(loaded.record.unsafeBudget, terms.budget)
  assert.equal(loaded.record.thresholds.share, terms.share)
  assert.equal(loaded.record.thresholds.floor, terms.floor)
  assert.equal(loaded.record.policy, 'exact')
  assert.ok(r.host.cards.some(c => c.text.includes('the approved terms')))
  loaded.detach()
})

// ---- R2-2, R2-8, R2-9: views ------------------------------------------------------------------------------------

/** A running campaign whose translators hang (units in flight), and a fork of its session. */
async function forkMidUnit(r: Rig): Promise<{ run: CampaignRun; fork: ReturnType<Rig['host']['makeAgent']> }> {
  r.subagents.respond = spec => (spec.label.startsWith('Translator: src/mod0::f') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(3))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await settle(30)
  const fork = r.host.makeAgent('s2', { isSeeded: true })
  for (const event of r.root.session.events) fork.session.events.push(event)
  return { run, fork }
}

const campaignTags = (r: Rig, session: { id: string }): string[] =>
  r.host.live(r.host.agents.get(session.id)!.session).team.live.filter(tag => tag.role.startsWith('campaign-')).map(tag => tag.agentId)

test('R2-2: a fork ends the campaign worker tags it inherited; the original keeps its own', async () => {
  const r = rig()
  const { run, fork } = await forkMidUnit(r)
  const inherited = campaignTags(r, fork.session)
  assert.ok(inherited.length > 0, 'the fork inherited live campaign tags')
  await r.campaigns.agentCreated(fork, { source: 'fork', governing: undefined })
  assert.equal(r.campaigns.views.get('s2')?.why, 'fork')
  assert.deepEqual(campaignTags(r, fork.session), [], 'no live campaign tag in the fork')
  // H1-03, H3-12: the inherited agents work on in the original: in the fork they moved, they did not fail.
  const ends = (r.host.records('plugin:aidlc/agent', 's2') as { op: string; agentId: string; outcome?: string }[]).filter(x => x.op === 'end')
  assert.deepEqual(ends.map(e => e.agentId).sort(), [...inherited].sort())
  assert.ok(ends.every(e => e.outcome === 'moved'), JSON.stringify(ends))
  assert.deepEqual(campaignTags(r, r.root.session), inherited, 'the original keeps its tags')
  const card = r.campaigns.contribution(fork.session, r.host.live(fork.session), null)!.now!
  assert.equal(card.card.title, 'This campaign runs in the session it was forked from')
  await run.stop()
})

test('R2-9: a reopened fork stays a fork; it drives the campaign only after the person takes it over, and then across reopens', async () => {
  const r = rig()
  const { run, fork } = await forkMidUnit(r)
  await r.campaigns.agentCreated(fork, { source: 'fork', governing: undefined })
  assert.equal(r.campaigns.views.get('s2')?.why, 'fork')
  // The fork is closed and opened again (source "resume"): still a fork.
  r.campaigns.agentDisposed(fork)
  assert.equal(r.campaigns.views.has('s2'), false)
  await r.campaigns.agentCreated(fork, { source: 'resume', governing: undefined })
  assert.equal(r.campaigns.views.get('s2')?.why, 'fork', 'a reopened fork does not become the writer')
  assert.equal(r.campaigns.campaigns.has('s2'), false)
  // The original stops; the person continues the campaign in the fork.
  await r.campaigns.stop(r.root)
  assert.equal(run.stage, 'cancelled')
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  assert.equal(r.campaigns.views.get('s2')?.free, false, 'a stopped campaign is not free to continue as running work')
  const taken = await r.campaigns.startByPerson(fork)
  await r.campaigns.idle()
  assert.equal(taken.kind, 'success', taken.text)
  assert.equal(r.campaigns.campaigns.has('s2'), true)
  // Reopened after the take-over: it writes the campaign.
  const writer = r.campaigns.campaigns.get('s2')!
  r.campaigns.agentDisposed(fork)
  await r.campaigns.idle()
  assert.equal(writer.readOnly, true, 'the disposed agent writes nothing more')
  const live = r.host.live(fork.session).run
  if (live !== null && live.state !== 'running') r.host.face.append(fork.session, 'plugin:aidlc/run', { id: writer.id, kind: 'translation', state: 'running', phase: 'design', goal: null, note: null })
  await r.campaigns.agentCreated(fork, { source: 'resume', governing: undefined })
  assert.equal(r.campaigns.views.has('s2'), false)
  assert.ok(r.campaigns.campaigns.has('s2'), 'the fork that took the campaign over writes it after a reopen')
  r.campaigns.campaigns.get('s2')!.detach()
})

test('R2-8: a view is read again from disk: counts move with the writer, and once nothing drives the campaign the card offers to continue it', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  const second = r.host.makeAgent('s5')
  for (const event of r.root.session.events) second.session.events.push(event)
  await r.campaigns.agentCreated(second)
  assert.equal(r.campaigns.views.get('s5')?.why, 'other-session')
  const before = r.campaigns.views.get('s5')!.run.counts().verified
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.ok(run.allSettled())
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  const view = r.campaigns.views.get('s5')!
  assert.ok(view.run.counts().verified > before, 'the view shows the units verified since it was opened')
  assert.equal(view.free, false)
  // The writer session goes away (its lock with it): nothing drives the campaign any more.
  r.campaigns.agentDisposed(r.root)
  r.host.agents.delete('s1')
  await r.campaigns.idle()
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  assert.equal(r.campaigns.views.get('s5')!.free, true)
  const card = r.campaigns.contribution(second.session, r.host.live(second.session), null)!.now!
  assert.equal(card.card.title, 'No session drives this campaign now')
  assert.match(card.card.detail, /start campaign/u)
})

// ---- R2-3, R2-4: one writer per target folder --------------------------------------------------------------------

test('R2-3: an open campaign on disk whose session is not live blocks a second campaign into the same folder; a cancelled one does not', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  run.record = { ...run.record, stage: 'running' }
  await (run as unknown as { save(): Promise<void> }).save()
  // The session is cold: not loaded in this host, its lock given back.
  await run.dropLock()
  await stopOld(r, run)
  const other = r.host.makeAgent('s3')
  r.host.activate(other)
  const refused = await r.campaigns.startFromDetect(other, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  assert.equal(refused, null)
  assert.ok(r.host.cards.some(c => c.session === 's3' && c.text === openElsewhereText(run.id, run.record.pair, '.')))
  const folders = (): Set<string> => new Set([...r.files.files.keys()].filter(k => k.includes('/.cortex/aidlc/campaigns/')).map(k => k.split('/.cortex/aidlc/campaigns/')[1]!.split('/')[0]!))
  assert.deepEqual([...folders()], [run.id], 'no second campaign folder')
  // Stopped where it ran: the folder is free.
  run.readOnly = false
  run.record = { ...run.record, stage: 'cancelled' }
  await (run as unknown as { save(): Promise<void> }).save()
  const started = await r.campaigns.startFromDetect(other, { ...detectFor({ from: 'JavaScript', to: 'TypeScript' }), at: '2026-11-14T00:00:00.000Z' }, false)
  assert.ok(started !== null)
  assert.equal(folders().size, 2)
  started!.detach()
})

test('R2-4: two sessions loading the same campaign at the same moment give one writer and one view', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.dropLock()
  await stopOld(r, run)
  const twin = r.host.makeAgent('s4')
  for (const event of r.root.session.events) twin.session.events.push(event)
  const h = host2(r)
  await Promise.all([h.agentCreated(r.root), h.agentCreated(twin)])
  await h.idle()
  assert.equal(h.campaigns.size, 1, 'one writer')
  assert.equal(h.views.size, 1, 'the other session shows it')
  assert.equal([...h.views.values()][0]!.why, 'other-session')
  assert.equal(h.countLedgerWriters(), 1)
  for (const loaded of h.campaigns.values()) loaded.detach()
})

// ---- R2-11: a disposed root agent ---------------------------------------------------------------------------------

test('R2-11: a disposed root agent gives its campaign back: no more writes, the lock is dropped, the next agent loads it afresh', async () => {
  const r = rig()
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await settle(30)
  assert.ok(run.inFlight > 0)
  r.campaigns.agentDisposed(r.root)
  await r.campaigns.idle()
  assert.equal(r.campaigns.campaigns.has('s1'), false)
  assert.equal(run.readOnly, true)
  assert.equal(r.files.get(`.cortex/aidlc/campaigns/${run.id}/writer.lock`), undefined, 'the writer lock was given back')
  assert.equal(r.campaigns.countLedgerWriters(), 0)
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)
  run.pump()
  await settle(10)
  assert.equal(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`), ledger, 'the old run writes nothing more')
  r.subagents.respond = defaultResponder
  await r.campaigns.agentCreated(r.root, { source: 'resume', governing: undefined })
  const again = r.campaigns.campaigns.get('s1')!
  assert.ok(again !== undefined && again !== run, 'loaded afresh')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)!, /Returned after a restart/u)
  await drain(again, 2000)
  assert.ok(again.allSettled())
})

// ---- P3R2-5, P3R2-6: slots and attempts -------------------------------------------------------------------------

test('P3R2-5: with the pool full of the root agents nothing is claimed and nothing is written; a card after minutes; an end frees a slot', async () => {
  const r = rig()
  for (let i = 0; i < 8; i++) {
    r.host.face.append(r.root.session, 'plugin:aidlc/agent', { op: 'tag', agentId: `dev-${i}`, tag: { agentId: `dev-${i}`, role: 'developer', display: 'Developer', glyph: 'code', station: null, gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null } })
  }
  const run = await runningCampaign(r, syntheticPlan(2))
  assert.equal(run.capacity(), 0)
  await run.startUnits(r.root)
  await drain(run, 200)
  assert.equal(r.subagents.specs.length, 0, 'no role agent started')
  assert.equal((r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`) ?? '').trim(), '', 'no ledger record while waiting for a slot')
  r.clock.now += SLOT_WAIT_CARD_MS + 1000
  assert.equal(run.slotStarved(), true)
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, SLOT_STARVED_TITLE)
  assert.equal(card.card.kind, 'problem')
  // One of the root agents ends: the engine claims at once.
  r.host.face.append(r.root.session, 'plugin:aidlc/agent', { op: 'end', agentId: 'dev-0', outcome: 'done' })
  await drain(run, 2000)
  assert.ok(run.allSettled())
  assert.equal(run.slotStarved(), false)
  assert.ok(r.subagents.maxLive <= 1)
})

test('P3R2-6: provider failures at the translator never count as attempts', async () => {
  let outage = true
  const r = rig({ respond: (spec, n) => (outage && spec.label === 'Translator: src/mod0::f0' ? { stopReason: 'error', output: [], diagnostic: '503 Service Unavailable' } : defaultResponder(spec, n)) })
  const run = await runningCampaign(r, syntheticPlan(1))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.hostFields.stop?.code, 'provider', 'three provider failures opened the circuit')
  assert.equal(run.fold!.units.get('src/mod0::f0')!.attempt, 0, 'no attempt while the provider failed')
  outage = false
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await r.campaigns.idle()
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  const events = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)!.trim().split('\n').map(line => JSON.parse(line) as { unit: string; to: string; attempt: number })
  const translating = events.filter(e => e.unit === 'src/mod0::f0' && e.to === 'translating')
  assert.ok(translating.length >= 4, 'tried four times')
  assert.ok(translating.every(e => e.attempt === 1), `every try is attempt 1: ${translating.map(e => e.attempt).join(',')}`)
  assert.equal(run.fold!.units.get('src/mod0::f0')!.attempt, 1)
  const tags = (r.host.records('plugin:aidlc/agent') as { op: string; tag?: { unit: string; role: string; attempt: number } }[]).filter(t => t.op === 'tag' && t.tag!.unit === 'src/mod0::f0' && t.tag!.role === 'campaign-translator')
  assert.ok(tags.every(t => t.tag!.attempt === 1))
})

// ---- pass 5 R2-1: targets that were never written --------------------------------------------------------------

test('pass 5 R2-1: a translator that writes nothing never reaches verified (js->ts and cpp->rust)', async () => {
  for (const adapter of ['js->ts', 'cpp->rust'] as const) {
    const r = rig()
    r.subagents.writeTargets = null
    const run = await runningCampaign(r, syntheticPlan(1), adapter)
    await run.startUnits(r.root)
    await drain(run, 3000)
    assert.equal(run.stateOf('src/mod0::f0'), 'parked', adapter)
    assert.match(noteOf(run, 'src/mod0::f0'), /did not write|still the module skeleton/u, adapter)
    run.detach()
  }
})

test('pass 5 R2-1: the carried suite emits the unit under check; a ready target that is missing fails as not emitted', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.ok(run.allSettled())
  // Both units verified: their file is ready and emitted from the TypeScript.
  r.files.files.delete(r.files.rel('src/mod0.ts'))
  const suite = await run.runSuite(r.root.session, new AbortController().signal)
  assert.equal(suite.ok, false)
  assert.match(suite.problem ?? '', /Not emitted: src\/mod0\.ts/u)
})

// ---- pass 5 R2-2: the harness gets the inputs only ---------------------------------------------------------------

/**
 * A py->go rig whose test author writes the given harness texts after the default capture. `{targets}`
 * in a text stands for the unit's target files, taken from the prompt as `writeCapture` takes them.
 */
function harnessRig(texts: { source?: string; target?: string; extra?: Record<string, string> }, toolchain: Parameters<typeof rig>[0] = {}): Rig {
  const r = rig(toolchain)
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    if (!spec.label.startsWith('Test author')) return
    const harness = /(\S+\/harness\/[^/\s]+)\/source\.py/u.exec(spec.request.prompt[0]!.text)![1]!
    const targets = /^Target files \(yours to write only as the translator\): (.+)\.$/mu.exec(spec.request.prompt[0]!.text)?.[1] ?? 'the target'
    const filled = (text: string): string => text.replace('{targets}', targets)
    if (texts.source !== undefined) r.files.set(`${harness}/source.py`, filled(texts.source))
    if (texts.target !== undefined) r.files.set(`${harness}/target.py`, filled(texts.target))
    for (const [name, text] of Object.entries(texts.extra ?? {})) r.files.set(`${harness}/${name}`, text)
  }
  return r
}

test('pass 5 R2-2: a harness never sees the expected values: an echo harness fails the capture', async () => {
  // Both texts name their files (R3-6), so the echo rule is the one that fails the capture.
  const r = harnessRig({ source: 'import json, sys\n# runs src/mod0.js; ECHO the expected field\n', target: 'import json, sys\n# runs {targets}; ECHO the expected field\n' })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /do not hold what the source produces/u)
  const inputs = r.files.get(`.cortex/aidlc/cache/harness/${unitDirOf('src/mod0::f0')}/source.inputs.jsonl`)!
  assert.ok(inputs.trim().split('\n').length === 2 && !inputs.includes('expected'), inputs)
  const runs = r.kit.spawner.requests.map(req => inner(req.argv)).filter(argv => argv.some(a => a.endsWith('/source.py')))
  assert.ok(runs.length > 0 && runs.every(argv => argv.at(-1)!.endsWith('source.inputs.jsonl')), 'the source harness is given the inputs file')
})

test('pass 5 R2-2: a harness that names the cases file, or a compiled module in the harness folder, is refused', async () => {
  const named = harnessRig({ target: 'import json, sys\nrows = open(sys.argv[1].replace("inputs", "cases.jsonl"))\n' })
  const run = await runningCampaign(named, syntheticPlan(1), 'py->go')
  await run.startUnits(named.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /names the golden cases/u)
  const compiled = harnessRig({ extra: { 'helper.pyd': 'MZ binary' } })
  const run2 = await runningCampaign(compiled, syntheticPlan(1), 'py->go')
  await run2.startUnits(compiled.root)
  await drain(run2, 3000)
  assert.equal(run2.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run2, 'src/mod0::f0'), /compiled module \(helper\.pyd\)/u)
})

test('pass 5 R2-2: a target harness that already matches before the unit is translated (it runs the source) fails the capture', async () => {
  const r = rig({ toolchain: { target: (_dir, cases) => cases.map(c => c.expected) } })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /matches every case before .* is translated/u)
  assert.equal(r.subagents.specs.filter(spec => spec.label === 'Translator: src/mod0::f0').length, 0, 'nothing is translated on such a capture')
})

// ---- pass 5 R2-6: every harness file is hashed --------------------------------------------------------------------

test('pass 5 R2-6: a harness file of any extension changed after the capture fails the unit', async () => {
  const r = harnessRig({ extra: { 'helper.sh': 'echo one\n' } })
  const inner2 = r.subagents.onStart!
  r.subagents.onStart = (spec, n) => {
    inner2(spec, n)
    if (spec.label === 'Translator: src/mod0::f0') {
      const key = [...r.files.files.keys()].find(k => k.endsWith(`/harness/${unitDirOf('src/mod0::f0')}/helper.sh`))!
      r.files.files.set(key, 'echo two\n')
    }
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /golden or harness files changed after the capture/u)
})

// ---- pass 5 R2-3: the G-VAL floor stays ---------------------------------------------------------------------------

test('pass 5 R2-3: a cpp->rust campaign with no source toolchain is static only: G-VAL fails, JUnit skips, done only through the waiver', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'cpp->rust')
  run.record = { ...run.record, toolchain: { ...run.record.toolchain!, source: false } }
  assert.equal(run.noSourceToolchain(), true)
  assert.equal(run.gvalFloor(), 'differential')
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  await run.flushed()
  assert.equal(run.stage, 'integrating')
  assert.equal(run.hostFields.gval!.pass, false)
  const junit = [...r.files.files.entries()].find(([k]) => k.includes(`/campaigns/${run.id}/junit/`))![1]
  assert.match(junit, /<skipped /u)
  assert.equal(await run.markDone(), false)
  assert.equal(await run.markDone(true), true)
})

// ---- pass 5 R2-4: the runner configuration and the suite baseline --------------------------------------------------

test('pass 5 R2-4, R3-3: a changed test script holds the campaign; the guard keeps the runner configuration', async () => {
  const r = rig()
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    if (spec.label === 'Translator: src/mod0::f0') r.files.set('package.json', JSON.stringify({ name: 'shop', scripts: { test: 'node --test test/one.test.js' }, devDependencies: { typescript: '5.9.3' } }))
  }
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  assert.ok(run.integrity.config !== null && run.integrity.config['package.json'] !== undefined, 'recorded at the approval')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'package.json'))?.deny, RUNNER_CONFIG_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'jest.config.js'))?.deny, RUNNER_CONFIG_DENY, 'a new runner configuration file too')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/other.ts')), undefined)
  await drain(run, 3000)
  assert.notEqual(run.stateOf('src/mod0::f0'), 'parked')
  assert.notEqual(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.held, true)
  assert.match(run.hostFields.stop?.message ?? '', /test runner configuration package\.json changed after the design approval/u)
  // Keys the tests do not read may change freely.
  const r2 = rig()
  r2.subagents.onStart = spec => {
    writeCapture(r2.files, spec)
    if (spec.label === 'Translator: src/mod0::f0') r2.files.set('package.json', JSON.stringify({ name: 'shop', description: 'now typed', scripts: { test: 'node --test' }, devDependencies: { typescript: '5.9.3' } }))
  }
  const run2 = await runningCampaign(r2, syntheticPlan(1))
  await run2.startUnits(r2.root)
  await drain(run2, 3000)
  assert.equal(run2.stateOf('src/mod0::f0'), 'verified', noteOf(run2, 'src/mod0::f0'))
})

test('pass 5 R2-4, R2-7: a suite run with fewer passing tests than the untranslated code fails', async () => {
  let runs = 0
  const r = rig({ toolchain: { tests: () => (++runs === 1 ? { stdout: '# pass 7\n# fail 0\n' } : { stdout: '# pass 1\n# fail 0\n' }) } })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  assert.deepEqual(run.integrity.suite && { passed: run.integrity.suite.passed, failed: run.integrity.suite.failed }, { passed: 7, failed: 0 }, 'the baseline on the untranslated code')
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /only 1 tests passed; 7 passed on the untranslated code/u)
})

// ---- pass 5 R2-5, R2-10: integration bound to the files -------------------------------------------------------------

test('pass 5 R2-5: an edit after the passing test refuses integration; an edit after integration blocks done until checked again', async () => {
  const r = rig({ toolchain: { tests: (cwd, mem) => ((mem.files.get(mem.key(join(cwd, 'src/mod0.js'))) ?? '').includes('BROKEN') ? { code: 1, stdout: '# pass 1\n# fail 1\n' } : null) } })
  const regs = registries(r)
  // A translation after the break removes it (the second translation of the unit is a good one).
  const capture = r.subagents.onStart!
  r.subagents.onStart = (spec, n) => {
    capture(spec, n)
    if (spec.label === 'Translator: src/mod0::f0') r.files.set('src/mod0.ts', (r.files.get('src/mod0.ts') ?? '').replace('// BROKEN\n', ''))
  }
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  assert.equal(run.stage, 'integrating')
  const unitTool = tool(regs, 'campaign_unit', r.root)
  assert.equal((JSON.parse(await tool(regs, 'campaign_build', r.root).execute({})) as { ok: boolean }).ok, true)
  assert.equal((JSON.parse(await tool(regs, 'campaign_run', r.root).execute({ command: 'test' })) as { ok: boolean }).ok, true)
  // One more edit after the tests: the build and the tests saw other files.
  r.files.set('src/mod0.ts', `${r.files.get('src/mod0.ts')}// cleanup\n`)
  await assert.rejects(unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /changed after the last whole build/u)
  assert.equal((JSON.parse(await tool(regs, 'campaign_build', r.root).execute({})) as { ok: boolean }).ok, true)
  await assert.rejects(unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /carried tests/u, 'the tests ran on the files before the edit')
  assert.equal((JSON.parse(await tool(regs, 'campaign_run', r.root).execute({ command: 'test' })) as { ok: boolean }).ok, true)
  assert.match(await unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /^1 unit integrated/u)
  // A later edit breaks the integrated unit: done is refused and the unit is translated again.
  r.files.set('src/mod0.ts', `${r.files.get('src/mod0.ts')}// BROKEN\n`)
  assert.equal(await run.markDone(true), false)
  assert.notEqual(run.stateOf('src/mod0::f0'), 'integrated')
  assert.equal(run.stage, 'running')
  // Fix 5: the run is running again (a reopen loads it) and the engine holds the goal while the unit is in flight.
  const live = r.host.live(r.root.session).run!
  assert.equal(live.state, 'running')
  assert.equal(live.phase, 'implementation')
  const back = (r.host.records('plugin:aidlc/run') as { state: string; note: string | null }[]).at(-1)!
  assert.match(back.note ?? '', /src\/mod0::f0 must be translated or checked again/u)
  assert.equal(r.goals.get(r.root)!.phase, 'blocked')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)
  // Translated and verified again: integration comes back with one released round.
  await drain(run, 3000)
  for (let i = 0; i < 100 && run.stage !== 'integrating'; i++) await settle(2)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.stage, 'integrating')
  assert.equal(r.goals.get(r.root)!.phase, 'active', 'the integration round is released')
  assert.equal(r.goals.tick(r.root), true, 'one round is admitted')
  run.detach()
})

test('pass 5 R2-10: a golden pair integrates after a passing whole build and the engine harness runs, with no carried tests on the target side', async () => {
  const r = rig({ toolchain: { tests: () => ({ stdout: 'running 0 tests\ntest result: ok. 0 passed; 0 failed\n' }) } })
  const regs = registries(r)
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  assert.equal(run.stage, 'integrating')
  assert.equal((JSON.parse(await tool(regs, 'campaign_build', r.root).execute({})) as { ok: boolean }).ok, true)
  assert.match(await tool(regs, 'campaign_unit', r.root).execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /^1 unit integrated/u)
  assert.equal(run.hostFields.lastWholeDifferential?.ok, true)
})
