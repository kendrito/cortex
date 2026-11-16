// Adversarial round 2, second fix list (A13): the session controller read through `ctx.get`, records
// read again from a timer, the oracle and the stage checked against the session's records at every
// load, a done check that goes back to the units as a running run, a re-check that could not run,
// a js->ts copy that is already TypeScript, a view refreshed from what changed only, a load whose
// agent was disposed meanwhile, and an in-place suite baseline that could not run at first.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HostTool } from '../../src/host/internal.js'
import { HostRegistries } from '../../src/host/registries.js'
import { storedEvents } from '../../src/host/internal.js'
import { apply as campaignApply } from '../../src/host/campaign/index.js'
import { CampaignRun, ORACLE_NOTE, SUITE_NOTE, approvalNote, oracleDigest, oracleNote, oracleOfNote, rootsHash, suiteNote, termsOfNote } from '../../src/host/campaign/engine.js'
import { CONSENT_RETRY_LIMIT, CampaignHost, RECORDS_UNREADABLE_TEXT, VIEW_REFRESH_MS, changedOutsideText, consentOf } from '../../src/host/campaign/host.js'
import { runnerConfigHash, textHash } from '../../src/host/campaign/integrity.js'
import { bareNote } from '../../src/host/campaign/marks.js'
import { STOP_TITLES } from '../../src/host/campaign/now.js'
import { TOOL_EXISTS, AT, FakeGoals, FakeSubagents, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, shopWorkspace, syntheticPlan, TEST_SIGN, sealed } from './helpers.js'
import type { FakeHost, Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})
const INFRA = { code: 1, stderr: 'ERROR: runner could not start the token\n' }

/** A second campaign host over the same fakes (a Cortex restart). */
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
const integrityPath = (run: CampaignRun): string => `.cortex/aidlc/campaigns/${run.id}/integrity.json`
const readJson = (r: Rig, rel: string): Record<string, unknown> => JSON.parse(r.files.get(rel)!) as Record<string, unknown>
// The notes without the host mark (R3-1: the mark follows the words the suites compare).
const runNotes = (r: Rig): string[] => (r.host.records('plugin:aidlc/run') as { note: string | null }[]).map(x => bareNote(x.note) ?? '')
const implementation = (r: Rig, run: CampaignRun): void => {
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'implementation', goal: null, note: null })
}

/** Let the old host's run go (its session is restarted): no more claims or writes from it. */
async function stopOld(r: Rig, run: CampaignRun): Promise<void> {
  run.detach()
  await run.flushed()
  r.campaigns.campaigns.delete('s1')
}

/**
 * A context like the wave 8 child: declared services are plain properties; reading any other name
 * throws as the vendored cordis proxy does; `get` resolves the session controller.
 */
function strictChild(declared: Record<string, unknown>, controller: unknown): unknown {
  const target: Record<string, unknown> = { ...declared, get: (name: string) => (name === 'sessionController' ? controller : undefined) }
  return new Proxy(target, {
    get(object, name) {
      if (typeof name !== 'string' || name in object) return Reflect.get(object, name)
      throw new Error(`cannot get property "${name}" without inject`)
    },
  })
}

const controllerOver = (host: FakeHost): { inspect(id: string): Promise<{ events: unknown[] }> } => ({
  inspect: async (id: string) => ({ events: [...host.agents.get(id)?.session.events ?? []] }),
})

// ---- fix 2: the session controller through ctx.get --------------------------------------------------------------

test('fix 2: the entry reads the session controller through ctx.get; a reload of an approved campaign stays approved and pumps', async () => {
  let child: unknown = null
  // H1-08: the entry reads the stored events through the shared helper of the host (internal.ts).
  const eventsPort = (ctx: unknown) => (sessionId: string) => storedEvents(ctx as never, sessionId)
  const r = rig({ events: host => { child = strictChild({}, controllerOver(host)); return eventsPort(child) } })
  // A plain read of the undeclared service throws, as in the wave 8 child.
  assert.throws(() => (child as Record<string, unknown>).sessionController, /without inject/u)
  assert.ok(Array.isArray(await eventsPort(child)('s1')), 'the events port reads the session log through get')
  // The entry itself registers everything on such a context.
  const regs = new HostRegistries(r.host.face, { mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined, providersChanged: () => undefined, logger: { warn: () => undefined } })
  const listeners: string[] = []
  campaignApply(strictChild({
    goals: new FakeGoals(), subagents: new FakeSubagents(), sandbox: { confine: async (argv: string[]) => ({ argv }) }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ROOT }) },
    subprocess: { spawn: () => { throw new Error('unused') } }, effect: (fn: () => () => void) => fn(), on: (name: string) => { listeners.push(name) },
  }, controllerOver(r.host)), regs)
  assert.equal(regs.tools.all.length, 4)
  assert.deepEqual(listeners, ['session/event', 'agent/disposed'])
  // An approved, running campaign is reloaded (the session reopens): approved from the records, units go on.
  const run = await restartedMidUnit(r)
  const started = r.subagents.specs.length
  await r.campaigns.agentCreated(r.root, { source: 'resume', governing: undefined })
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run)
  assert.equal(loaded.consentKnown, true)
  assert.equal(loaded.approved, true)
  await drain(loaded, 3000)
  assert.ok(r.subagents.specs.length > started, 'the engine claims again')
  assert.ok(loaded.allSettled())
})

// ---- fix 3: records read again from a timer ------------------------------------------------------------------------

test('fix 3: records readable only on the second timer tick, with no body change, end with the units running', async () => {
  let calls = 0
  const r = rig({ events: host => async id => (++calls <= 2 ? null : host.agents.get(id)?.session.events ?? null) })
  await restartedMidUnit(r)
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  const loaded = r.campaigns.campaigns.get('s1')!
  assert.equal(calls, 3, 'the load, then two timer ticks')
  assert.equal(loaded.consentKnown, true)
  assert.equal(loaded.approved, true)
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled(), 'the units ran without any body change')
})

test('fix 3: records that never become readable are tried a bounded number of times, then a card says so', async () => {
  let calls = 0
  const r = rig({ events: () => async () => { calls++; return null } })
  const run = await runningCampaign(r, syntheticPlan(1))
  implementation(r, run)
  await stopOld(r, run)
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.idle()
  assert.equal(calls, 1 + CONSENT_RETRY_LIMIT)
  assert.equal(r.host.cards.filter(c => c.text === RECORDS_UNREADABLE_TEXT).length, 1)
  assert.equal(r.campaigns.campaigns.get('s1')!.approved, false)
  assert.equal(r.subagents.specs.length, 0)
})

// ---- fix 4: the oracle, the baseline and the stage against the records ---------------------------------------------

test('fix 4a: an oracle written into integrity.json during the design stage is dropped at the next load, so the approval records it afresh', async () => {
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  await stopOld(r, run)
  const forged = { v: 1, golden: {}, tests: {}, inline: {}, targets: {}, baseline: {}, seen: {}, skeleton: {}, config: {}, suite: { passed: 0, failed: 0, at: AT } }
  r.files.set(integrityPath(run), JSON.stringify(forged))
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.approved, false)
  assert.deepEqual([loaded.integrity.tests, loaded.integrity.inline, loaded.integrity.config, loaded.integrity.suite], [null, null, null, null])
  const saved = readJson(r, integrityPath(run))
  assert.deepEqual([saved.tests, saved.inline, saved.config, saved.suite], [null, null, null, null], 'the dropped oracle is saved')
  await loaded.recordOracle()
  assert.ok(loaded.integrity.tests !== null && loaded.integrity.config !== null, 'recorded afresh, never skipped')
})

/** A running js->ts campaign whose translators hang, restarted after the old run stopped. */
async function restartedMidUnit(r: Rig): Promise<CampaignRun> {
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(2))
  implementation(r, run)
  await run.startUnits(r.root)
  await settle(30)
  assert.ok(runNotes(r).some(n => n.startsWith(ORACLE_NOTE)), 'the oracle digest is in the records')
  assert.ok(runNotes(r).some(n => n.startsWith(SUITE_NOTE)), 'the suite baseline is in the records')
  await stopOld(r, run)
  r.subagents.respond = defaultResponder
  return run
}

test('fix 4b: a clean restart of an approved campaign is not held; its units go on', async () => {
  const r = rig()
  const run = await restartedMidUnit(r)
  const h = host2(r)
  await h.agentCreated(r.root)
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, false)
  assert.equal(oracleDigest(loaded.integrity), oracleDigest(run.integrity))
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled())
})

test('fix 4b: an oracle changed on disk after the approval holds the campaign: a card, no claim, never recorded again; restored, it goes on', async () => {
  const r = rig()
  const run = await restartedMidUnit(r)
  const original = r.files.get(integrityPath(run))!
  const forged = JSON.parse(original) as { config: Record<string, string> }
  forged.config = { ...forged.config, 'package.json': 'forged' }
  r.files.set(integrityPath(run), JSON.stringify(forged))
  const specs = r.subagents.specs.length
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, true)
  assert.equal(loaded.hostFields.stop?.code, 'integrity')
  assert.ok(r.host.cards.some(c => c.text === changedOutsideText('the carried tests, inline tests or test runner configuration', `${loaded.relDir}/`, true)))
  loaded.pump()
  await settle(20)
  assert.equal(r.subagents.specs.length, specs, 'no unit is claimed while held')
  assert.match(await loaded.startUnits(r.root) ?? '', /approved checks/u)
  await loaded.recordOracle(true)
  assert.equal((readJson(r, integrityPath(run)).config as Record<string, string>)['package.json'], 'forged', 'never recorded again')
  const card = h.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, STOP_TITLES.integrity)
  // The person restores the file and checks again: the hold is lifted and the units go on.
  r.files.set(integrityPath(run), original)
  const again = await h.startByPerson(r.root)
  assert.equal(again.kind, 'success', again.text)
  assert.equal(loaded.held, false)
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled())
})

test('fix 4b: a suite baseline changed on disk after it was measured holds the campaign', async () => {
  const r = rig()
  const run = await restartedMidUnit(r)
  const forged = readJson(r, integrityPath(run)) as { suite: { passed: number } }
  forged.suite.passed = 0
  r.files.set(integrityPath(run), JSON.stringify(forged))
  const h = host2(r)
  await h.agentCreated(r.root)
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, true)
  assert.match(loaded.hostFields.stop?.message ?? '', /the carried test baseline/u)
})

test('fix 4c: a forged done or integrating stage goes back to what the ledger allows; a changed adapter is put back', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await stopOld(r, run)
  const forged = readJson(r, recordPath(run))
  forged.stage = 'done'
  forged.adapter = 'js->ts'
  r.files.set(recordPath(run), JSON.stringify(forged))
  const h = host2(r)
  await h.agentCreated(r.root)
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.stage, 'running', 'no finished record and units left: running')
  assert.equal(loaded.record.adapter, 'cpp->rust')
  assert.equal(loaded.adapter.id, 'cpp->rust')
  assert.ok(r.host.cards.some(c => c.text.includes('the approved terms') && c.text.includes('the stage (done)')))
  loaded.detach()
  // Integrating with units left goes back to running.
  loaded.record = { ...loaded.record, stage: 'integrating' }
  const base = loaded.appliedConsent!
  assert.equal((await loaded.applyConsent(base)).corrected, 'the stage (integrating)')
  assert.equal(loaded.stage, 'running')
  // Done with the finished record and a unit left: back to running, with or without the waiver
  // (N10: the waiver covers a failing G-VAL, never a unit still in work).
  assert.equal(loaded.allSettled(), false)
  loaded.record = { ...loaded.record, stage: 'done' }
  await loaded.applyConsent({ ...base, finished: true, waived: false })
  assert.equal(loaded.stage, 'running')
  loaded.record = { ...loaded.record, stage: 'done' }
  await loaded.applyConsent({ ...base, finished: true, waived: true })
  assert.equal(loaded.stage, 'running', 'the waiver does not cover a unit that is not settled')
  // Every unit settled (parked here): finished without the waiver and G-VAL failing is not done
  // (integration is what the ledger allows); finished with the waiver stays done.
  for (const id of [...loaded.fold!.units.keys()]) assert.equal(await loaded.park(id, 'Needs a person.', 'orchestrator'), true, id)
  assert.equal(loaded.allSettled(), true)
  assert.equal(loaded.gvalNow().pass, false)
  loaded.record = { ...loaded.record, stage: 'done' }
  await loaded.applyConsent({ ...base, finished: true, waived: false })
  assert.equal(loaded.stage, 'integrating', 'G-VAL fails and nothing waives it: not done')
  loaded.record = { ...loaded.record, stage: 'done' }
  await loaded.applyConsent({ ...base, finished: false, waived: true })
  assert.equal(loaded.stage, 'integrating', 'no finished record: not done')
  loaded.record = { ...loaded.record, stage: 'done' }
  await loaded.applyConsent({ ...base, finished: true, waived: true })
  assert.equal(loaded.stage, 'done')
})

// ---- fix 6: a re-check that could not run ---------------------------------------------------------------------------

test('fix 6: an infrastructure failure during the done re-check leaves the units integrated and done refused; a later check that runs closes it', async () => {
  let infra = false
  const r = rig({ toolchain: { tests: () => (infra ? INFRA : null) } })
  const regs = registries(r)
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  assert.equal(run.stage, 'integrating')
  assert.equal((JSON.parse(await tool(regs, 'campaign_build', r.root).execute({})) as { ok: boolean }).ok, true)
  assert.equal((JSON.parse(await tool(regs, 'campaign_run', r.root).execute({ command: 'test' })) as { ok: boolean }).ok, true)
  assert.match(await tool(regs, 'campaign_unit', r.root).execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /^1 unit integrated/u)
  r.files.set('src/mod0.ts', `${r.files.get('src/mod0.ts')}// cleanup\n`)
  infra = true
  assert.equal(await run.markDone(true), false)
  assert.equal(run.stateOf('src/mod0::f0'), 'integrated', 'a sandbox hiccup sends nothing back to translation')
  assert.equal(run.stage, 'integrating')
  infra = false
  assert.equal(await run.markDone(true), true)
  assert.equal(run.stage, 'done')
})

// ---- fix 7: a js->ts copy that is already TypeScript ---------------------------------------------------------------

test('fix 7: a js->ts unit whose .ts equals its .js reaches verified', async () => {
  const r = rig({ files: { ...shopWorkspace(), 'src/mod0.js': 'export const ONE = 1\n' } })
  r.subagents.writeTargets = spec => { if (spec.label === 'Translator: src/mod0::f0') r.files.set('src/mod0.ts', r.files.get('src/mod0.js')!) }
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', noteOf(run, 'src/mod0::f0'))
  assert.equal(r.files.get('src/mod0.ts'), r.files.get('src/mod0.js'))
})

// ---- fix 8: views read only what changed ----------------------------------------------------------------------------

test('fix 8: a view folds only the new ledger lines and reads only their evidence; nothing is read when nothing moved', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(3))
  implementation(r, run)
  const second = r.host.makeAgent('s5')
  for (const event of r.root.session.events) second.session.events.push(event)
  await r.campaigns.agentCreated(second)
  const view = r.campaigns.views.get('s5')!
  assert.equal(view.why, 'other-session')
  const viewRun = view.run
  await run.startUnits(r.root)
  await drain(run, 3000)
  for (let i = 0; i < 100 && run.stage !== 'integrating'; i++) await settle(2)
  await run.flushed()
  r.files.reads.length = 0
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  assert.equal(r.campaigns.views.get('s5')!.run, viewRun, 'folded in place, no full load')
  assert.equal(viewRun.counts().verified, run.counts().verified)
  const read = r.files.reads.map(p => p.split('/').slice(-2).join('/'))
  assert.ok(!read.some(p => p.endsWith('plan.json') || p.endsWith('units.jsonl') || p.endsWith('design.json')), read.join(', '))
  assert.ok(read.filter(p => p.startsWith('evidence/')).length <= run.plan!.units.length)
  r.files.reads.length = 0
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  assert.equal(r.files.reads.filter(p => p.includes('/evidence/') || p.endsWith('campaign.json')).length, 0, 'nothing moved, nothing read')
})

test('fix 8: a refreshed view applies the consent of its first load: a forged approval and stage are not shown', async () => {
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  const second = r.host.makeAgent('s5')
  for (const event of r.root.session.events) second.session.events.push(event)
  await r.campaigns.agentCreated(second)
  assert.equal(r.campaigns.views.get('s5')?.why, 'other-session')
  const forged = readJson(r, recordPath(run))
  forged.design = { ...(forged.design as object), approved: true, approvedAt: AT }
  forged.stage = 'running'
  r.files.set(recordPath(run), JSON.stringify(forged))
  r.clock.now += 10 * VIEW_REFRESH_MS
  await r.campaigns.refreshViews()
  const shown = r.campaigns.views.get('s5')!.run
  assert.equal(shown.approved, false)
  assert.equal(shown.stage, 'design')
  run.detach()
})

// ---- fix 9: a load whose agent was disposed meanwhile -----------------------------------------------------------------

test('fix 9: a root agent disposed while its load awaits installs nothing; the next agent of the session loads afresh', async () => {
  const r = rig()
  await restartedMidUnit(r)
  const h = host2(r)
  const first = h.agentCreated(r.root)
  // The agent is disposed and the session opens again with a new agent, before the load settled.
  const next = r.host.makeAgent('s1')
  for (const event of r.root.session.events) next.session.events.push(event)
  h.agentDisposed(r.root)
  const second = h.agentCreated(next)
  await Promise.all([first, second])
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.ok(loaded !== undefined, 'the next agent loaded the campaign')
  assert.equal(loaded.session, next.session)
  assert.equal(h.countLedgerWriters(), 1)
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled())
  // Disposed with no new agent: nothing is installed.
  const r2 = rig()
  const run2 = await runningCampaign(r2, syntheticPlan(1))
  implementation(r2, run2)
  await stopOld(r2, run2)
  const h2 = host2(r2)
  const pending = h2.agentCreated(r2.root)
  r2.host.agents.delete('s1')
  h2.agentDisposed(r2.root)
  await pending
  await h2.idle()
  assert.equal(h2.campaigns.size, 0)
  assert.equal(h2.views.size, 0)
})

// ---- fix 10: the in-place suite baseline ------------------------------------------------------------------------------

test('fix 10: an in-place baseline that fails on infrastructure claims nothing; measured on the retry, the units run with the floor applied', async () => {
  let runs = 0
  const r = rig({
    files: { ...shopWorkspace(), 'src/mod0.js': 'export function f0() {\n  return 1\n}\n' },
    toolchain: { tests: () => (++runs === 1 ? INFRA : runs === 2 ? { stdout: '# pass 3\n# fail 0\n' } : { stdout: '# pass 2\n# fail 0\n' }) },
  })
  const run = await runningCampaign(r, syntheticPlan(1), 'refactor:in-place')
  // Read through an accessor: the baseline changes behind the awaits, so nothing may be narrowed.
  const suite = (): { passed: number; failed: number } | null => run.integrity.suite
  await run.startUnits(r.root)
  assert.equal(runs, 1)
  assert.equal(suite(), null)
  assert.equal(r.subagents.specs.length, 0, 'no unit is claimed before the baseline is known')
  for (let i = 0; i < 200 && suite() === null; i++) await settle(2)
  const got = suite()
  assert.deepEqual(got && { passed: got.passed, failed: got.failed }, { passed: 3, failed: 0 })
  assert.ok(runNotes(r).includes(`${SUITE_NOTE} (passed 3, failed 0)`))
  await drain(run, 3000)
  assert.ok(r.subagents.specs.length > 0, 'the units ran')
  assert.match(noteOf(run, 'src/mod0::f0'), /only 2 tests passed; 3 passed on the untranslated code/u)
})

test('fix 10: a baseline that never runs stops the campaign with a Check again card; once it runs the units go on', async () => {
  let broken = true
  const r = rig({ files: { ...shopWorkspace(), 'src/mod0.js': 'export function f0() {\n  return 1\n}\n' }, toolchain: { tests: () => (broken ? INFRA : null) } })
  const run = await runningCampaign(r, syntheticPlan(1), 'refactor:in-place')
  await run.startUnits(r.root)
  for (let i = 0; i < 400 && run.hostFields.stop?.code !== 'baseline'; i++) await settle(2)
  assert.equal(run.hostFields.stop?.code, 'baseline')
  assert.equal(r.subagents.specs.length, 0)
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, STOP_TITLES.baseline)
  assert.deepEqual(card.card.actions.map(a => [a.id, a.label]), [['resume', 'Check again']])
  broken = false
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'implementation', goal: null, note: null })
  await r.campaigns.idle()
  assert.equal(run.hostFields.stop, null)
  await drain(run, 3000)
  assert.ok(run.allSettled())
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', noteOf(run, 'src/mod0::f0'))
})


// ---- a2-r3 round: digests that read back, and the crash windows of the oracle and the baseline --------------------

/** A run record event of a campaign as the session log stores it. */
const runEvent = (id: string, note: string, state = 'running'): unknown => ({ type: 'plugin:aidlc/run', time: Date.parse(AT), data: { id, kind: 'translation', state, phase: 'implementation', goal: null, note } })

/** Drop the run records whose note starts with `prefix` from the root session log (a record a crash never wrote). */
function dropRecords(r: Rig, prefix: string): void {
  const events = r.root.session.events
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i] as { type?: string; data?: { note?: unknown } }
    if (event.type === 'plugin:aidlc/run' && typeof event.data?.note === 'string' && event.data.note.startsWith(prefix)) events.splice(i, 1)
  }
}

test('round trip: the oracle digest, the approval terms, the long-roots hash and the consent read back from their notes', async () => {
  const integrity = { tests: { 'test/a.test.js': textHash('a') }, inline: null, config: { 'package.json': runnerConfigHash('package.json', '{"scripts":{"test":"node --test"}}') } }
  const digest = oracleDigest(integrity)!
  assert.match(digest, /^[0-9a-f]{32}$/u, 'bare hex, no sha256 prefix')
  assert.equal(oracleOfNote(oracleNote(digest)), digest)
  assert.equal(oracleOfNote(oracleNote(null)), null)
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  run.detach()
  await run.flushed()
  assert.equal(termsOfNote(approvalNote(run.record, digest))!.oracle, digest)
  // Roots too long for the note: the hash stands for them and reads back.
  const roots = Array.from({ length: 12 }, (_, i) => `src/a-rather-long-source-folder-name-number-${String(i)}`)
  const long = { ...run.record, roots }
  const note = approvalNote(long, digest)
  assert.ok(note.length <= 400, `${String(note.length)} characters`)
  const terms = termsOfNote(note)!
  assert.equal(terms.roots, undefined)
  assert.equal(terms.rootsHash, rootsHash(roots))
  assert.match(terms.rootsHash!, /^[0-9a-f]{32}$/u)
  assert.equal(terms.oracle, digest)
  // consentOf over the approval, a later checks record and the baseline.
  const jest = runnerConfigHash('jest.config.js', 'module.exports = {}')
  const later = oracleDigest({ ...integrity, config: { ...integrity.config, 'jest.config.js': jest } })!
  const consent = consentOf([runEvent(run.id, sealed(r, run.id, note)), runEvent(run.id, sealed(r, run.id, oracleNote(later))), runEvent(run.id, sealed(r, run.id, suiteNote({ passed: 3, failed: 0 })))], run.id, AT, TEST_SIGN)
  // R3-1: the same notes without the host mark are nobody's approval.
  assert.equal(consentOf([runEvent(run.id, note), runEvent(run.id, oracleNote(later))], run.id, AT, TEST_SIGN).approved, false)
  assert.deepEqual([consent.approved, consent.oracle, consent.oraclePrevious, consent.suite], [true, later, digest, { passed: 3, failed: 0 }])
  // applyConsent with the same long roots and the recorded oracle and baseline does not hold.
  run.record = long
  run.integrity = { ...run.integrity, ...integrity, config: { ...integrity.config, 'jest.config.js': jest }, suite: { passed: 3, failed: 0, at: AT } }
  const kept = await run.applyConsent(consent)
  assert.equal(kept.held, null)
  assert.equal(run.held, false)
  // Other roots on disk than the approved ones hold it.
  run.record = { ...long, roots: [...roots, 'src/extra'] }
  assert.match((await run.applyConsent(consent)).held ?? '', /the source folders/u)
})

test('crash point oracle (startUnits): the checks record written, integrity.json not: the next load finishes the write and goes on', async () => {
  const r = rig()
  const run = await restartedMidUnit(r)
  const recorded = runNotes(r).filter(n => n.startsWith(ORACLE_NOTE)).map(n => oracleOfNote(n)).at(-1)
  assert.equal(recorded, oracleDigest(run.integrity))
  // The write that never happened: integrity.json without the oracle.
  const disk = readJson(r, integrityPath(run))
  r.files.set(integrityPath(run), JSON.stringify({ ...disk, tests: null, inline: null, config: null }))
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, false)
  assert.equal(loaded.hostFields.stop, null)
  assert.equal(oracleDigest(loaded.integrity), recorded)
  await loaded.flushed()
  const saved = readJson(r, integrityPath(run)) as { tests: Record<string, string> | null; inline: Record<string, string[]> | null; config: Record<string, string> | null }
  assert.equal(oracleDigest({ tests: saved.tests, inline: saved.inline, config: saved.config }), recorded, 'the interrupted write is finished on disk')
  assert.ok(!r.host.cards.some(c => c.text.includes('approved checks')), 'no hold card')
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled())
})

test('crash point oracle (scaffold): added runner configuration recorded but not saved is finished; a different file holds', async () => {
  for (const honest of [true, false]) {
    const r = rig()
    const run = await restartedMidUnit(r)
    const before = oracleDigest(run.integrity)
    // The scaffold wrote jest.config.js and its checks record; the crash came before integrity.json.
    const text = 'module.exports = { testEnvironment: "node" }\n'
    r.files.set('jest.config.js', honest ? text : 'module.exports = {}\n')
    const after = oracleDigest({ ...run.integrity, config: { ...run.integrity.config, 'jest.config.js': runnerConfigHash('jest.config.js', text) } })!
    r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'implementation', goal: null, note: sealed(r, run.id, oracleNote(after)) })
    const onDisk = readJson(r, integrityPath(run)) as { tests: Record<string, string> | null; inline: Record<string, string[]> | null; config: Record<string, string> | null }
    assert.equal(oracleDigest({ tests: onDisk.tests, inline: onDisk.inline, config: onDisk.config }), before, 'the disk still holds the digest recorded before')
    const h = host2(r)
    await h.agentCreated(r.root)
    await h.idle()
    const loaded = h.campaigns.get('s1')!
    if (honest) {
      assert.equal(loaded.held, false)
      assert.equal(oracleDigest(loaded.integrity), after)
      await loaded.flushed()
      assert.equal(typeof (readJson(r, integrityPath(run)).config as Record<string, string>)['jest.config.js'], 'string', 'saved with the added file')
      await drain(loaded, 3000)
      assert.ok(loaded.allSettled())
    } else {
      assert.equal(loaded.held, true, 'the workspace does not give the recorded digest: changed outside Cortex')
      assert.equal(oracleDigest(loaded.integrity), before)
      loaded.detach()
    }
  }
})

test('crash point suite (js->ts): a baseline in integrity.json with no record is dropped and measured again, not held', async () => {
  const r = rig()
  const run = await restartedMidUnit(r)
  assert.ok(run.integrity.suite !== null)
  dropRecords(r, SUITE_NOTE)
  // The fake host keeps every appended record: the old baseline note is still there, so count from here.
  const suiteNotes = (): string[] => runNotes(r).filter(n => n.startsWith(SUITE_NOTE))
  const before = suiteNotes().length
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, false)
  assert.equal(loaded.hostFields.stop, null)
  // The measurement after the load is not a tracked job: wait on the product state, not on the notes.
  const suite = (): { passed: number; failed: number } | null => loaded.integrity.suite
  for (let i = 0; i < 400 && suite() === null; i++) await settle(2)
  const got = suite()
  assert.ok(got !== null, 'the dropped baseline is measured again')
  assert.equal(got.passed, 2)
  assert.equal(got.failed, 0)
  await loaded.flushed()
  // The record follows the save of integrity.json in the same job; the count below stays exact.
  for (let i = 0; i < 50 && suiteNotes().length === before; i++) await settle(2)
  await loaded.flushed()
  const expected = suiteNote({ passed: 2, failed: 0 })
  const after = suiteNotes()
  assert.equal(after.length, before + 1, 'exactly one new baseline record')
  assert.equal(after[after.length - 1], expected)
  const stored = r.root.session.events as { type?: string; data?: { note?: string | null } }[]
  assert.ok(stored.some(e => e.type === 'plugin:aidlc/run' && bareNote(e.data?.note) === expected), 'the record the next load reads is back in the session log')
  assert.equal((readJson(r, integrityPath(run)) as { suite: { passed: number } | null }).suite?.passed, 2, 'saved on disk')
  assert.equal(loaded.held, false)
  assert.equal(loaded.hostFields.stop, null)
  await drain(loaded, 3000)
  assert.ok(loaded.allSettled())
})

test('crash point suite (in-place, units touched): the dropped baseline stops the campaign with the baseline reason', async () => {
  const r = rig({ files: { ...shopWorkspace(), 'src/mod0.js': 'export function f0() {\n  return 1\n}\nexport function f1() {\n  return 2\n}\n' } })
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(2), 'refactor:in-place')
  implementation(r, run)
  await run.startUnits(r.root)
  await settle(30)
  assert.ok(runNotes(r).some(n => n.startsWith(SUITE_NOTE)), 'measured before the first unit')
  assert.ok([...run.fold!.units.values()].some(u => u.attempt > 0 || u.state !== 'queued'), 'a unit was touched')
  await stopOld(r, run)
  r.subagents.respond = defaultResponder
  dropRecords(r, SUITE_NOTE)
  const specs = r.subagents.specs.length
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.held, false)
  for (let i = 0; i < 400 && loaded.hostFields.stop?.code !== 'baseline'; i++) await settle(2)
  assert.equal(loaded.hostFields.stop?.code, 'baseline')
  assert.equal(r.subagents.specs.length, specs, 'nothing claimed without a baseline')
  loaded.detach()
})
