// Translation soundness (MASTER-PLAN F.3 item 5) and one ledger writer (L14): the engine measures
// the evidence itself, the oracle and the golden files are hashed, verified units are checked again,
// unsafe code and lint are measured, G-VAL gates done, failures are sorted by their cause, and a
// fork or a second session never writes a campaign another session drives.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { evidenceLevel } from '../../src/campaign/index.js'
import type { PlanDraft } from '../../src/campaign/index.js'
import type { GuardCall } from '../../src/host/internal.js'
import { CampaignRun, Halted, LOCK_STALE_MS, lockHolderOf } from '../../src/host/campaign/engine.js'
import { CAMPAIGN_FOLDER_DENY, CARRIED_TESTS_DENY, CampaignHost, SECOND_WRITER_TEXT, WAIVER_NOTE, isWaiverNote } from '../../src/host/campaign/host.js'
import { textHash } from '../../src/host/campaign/integrity.js'
import { judgeRoleWrite, unitDirOf } from '../../src/host/campaign/roles.js'
import { TOOL_EXISTS, AT, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, shopWorkspace, syntheticPlan, writeCapture, TEST_SIGN } from './helpers.js'
import type { Rig } from './helpers.js'

const ledgerOf = (r: Rig, run: CampaignRun): { unit: string; from: string; to: string; note: string | null }[] =>
  (r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`) ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { unit: string; from: string; to: string; note: string | null })

const noteOf = (run: CampaignRun, unit: string): string => run.fold!.units.get(unit)!.note ?? ''

/** Play the round driver while the units drain (a finished module asks for a decision round). */
async function driveRounds(r: Rig, run: CampaignRun, rounds = 600): Promise<void> {
  for (let i = 0; i < rounds && !run.allSettled(); i++) {
    await settle(3)
    r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
    r.campaigns.turnEnded(r.root.session, r.root)
  }
  await drain(run, 2000)
}

const writeCall = (r: Rig, agentId: string, ...paths: string[]): GuardCall => ({
  name: 'write', arguments: {}, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [],
}) as unknown as GuardCall

// ---- S1-1: the carried suite runs the translated TypeScript ---------------------------------------------

test('S1-1 js->ts: the carried suite runs on JavaScript emitted from the translated TypeScript; a wrong .ts fails while the original .js would pass', async () => {
  const files = { ...shopWorkspace(), 'src/mod0.js': 'export const f0 = () => 1\n', 'test/mod0.test.js': "import { f0 } from '../src/mod0.js'\n" }
  const loaded: { cwd: string; text: string | undefined }[] = []
  const tests = (cwd: string, mem: Rig['files']): { code?: number; stdout: string } => {
    const text = mem.files.get(mem.key(join(cwd, 'src/mod0.js')))
    loaded.push({ cwd, text })
    return text !== undefined && text.includes('WRONG') ? { code: 1, stdout: '# pass 1\n# fail 1\n' } : { stdout: '# pass 2\n# fail 0\n' }
  }
  const make = async (ts: string): Promise<{ r: Rig; run: CampaignRun }> => {
    const r = rig({ files, toolchain: { tests } })
    r.subagents.onStart = spec => { if (spec.label === 'Translator: src/mod0::f0') r.files.set('src/mod0.ts', ts) }
    const run = await runningCampaign(r, syntheticPlan(1))
    await run.startUnits(r.root)
    await drain(run, 2000)
    return { r, run }
  }
  const wrong = await make('export const f0 = (): number => 2 // WRONG\n')
  assert.equal(wrong.run.stateOf('src/mod0::f0'), 'parked', 'a translation that returns the wrong value is never verified')
  assert.match(noteOf(wrong.run, 'src/mod0::f0'), /failing/u)
  assert.ok(loaded.some(l => l.text?.includes('WRONG') === true), 'the suite loaded the JavaScript emitted from the .ts')
  for (const l of loaded) assert.notEqual(wrong.r.files.key(l.cwd), wrong.r.files.key(ROOT), 'the suite never runs where the original .js would be loaded')
  // The emit ran before the tests (the project compiler, from the test plan), and the test tree is gone after the run.
  const emits = wrong.r.kit.spawner.requests.filter(req => inner(req.argv).some(a => a.replace(/\\/gu, '/').endsWith('tsconfig.emit.json')))
  assert.ok(emits.length >= 1)
  assert.ok(![...wrong.r.files.files.keys()].some(k => k.includes('/.cortex/aidlc/cache/js-ts/')), 'the test tree is removed after each run')
  assert.equal(wrong.r.files.get('src/mod0.js'), 'export const f0 = () => 1\n', 'the original JavaScript is untouched')
  // The same unit with a correct translation is verified on the same suite.
  const right = await make('export const f0 = (): number => 1\n')
  assert.equal(right.run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(evidenceLevel(right.run.evidence.get('src/mod0::f0')!, 'verified'), 'tests-only')
})

// ---- S2-1: golden files and carried tests are hashed ------------------------------------------------------

test('S2-1: a target harness that rewrites its golden file fails the unit; nothing it prints is believed', async () => {
  const r = rig({
    toolchain: {
      target: (dir, cases, mem) => {
        const key = [...mem.files.keys()].find(k => k.endsWith(`/golden/${dir}/cases.jsonl`))!
        mem.files.set(key, `${cases.map(c => JSON.stringify({ input: c.input, expected: 99 })).join('\n')}\n`)
        return cases.map(() => 99)
      },
    },
  })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /golden or harness files/u)
  assert.equal(run.evidence.get('src/mod0::f0')?.golden.matched ?? 0, 0)
})

test('S2-1, R3-3: a carried test changed after the design approval holds the campaign; no unit is failed or parked for it', async () => {
  const r = rig({ files: { ...shopWorkspace(), 'test/shop.test.js': 'assert(total([]) === 0)\n' } })
  const run = await runningCampaign(r, syntheticPlan(1))
  run.integrity = { ...run.integrity, tests: { 'test/shop.test.js': textHash('assert(total([]) === 0)\n') } }
  r.subagents.onStart = spec => { if (spec.label === 'Translator: src/mod0::f0') r.files.set('test/shop.test.js', 'assert(true)\n') }
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.notEqual(run.stateOf('src/mod0::f0'), 'parked', 'a changed oracle is the stop of the campaign, not a failure of the unit')
  assert.notEqual(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.held, true)
  assert.equal(run.hostFields.stop?.code, 'integrity')
  assert.match(run.hostFields.stop?.message ?? '', /carried test test\/shop\.test\.js changed after the design approval/u)
  assert.equal(run.budgets.get('src/mod0::f0')?.eqFailures ?? 0, 0, 'no equivalence attempt was counted')
  assert.ok(r.host.cards.some(c => /changed after the design approval/u.test(c.text)), 'one card says what changed')
})

// ---- S2-2: the guard rule ---------------------------------------------------------------------------------

test('S2-2: while a campaign runs no agent writes the campaign folder or the carried tests; the test author writes its own folders', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  run.record = { ...run.record, stage: 'running' }
  run.integrity = { ...run.integrity, tests: { 'test/units.test.js': textHash('x') } }
  assert.equal(r.campaigns.guard(writeCall(r, 's1', `${run.relDir}/units.jsonl`))?.deny, CAMPAIGN_FOLDER_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', `${run.relDir}/evidence/src_mod0_f0.json`))?.deny, CAMPAIGN_FOLDER_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'test/units.test.js'))?.deny, CARRIED_TESTS_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 'g1', 'test/units.test.js'))?.deny, CARRIED_TESTS_DENY, 'a general subagent too')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'src/other.py')), undefined, 'other files are not this rule')
  run.workers.set('a1', { agentId: 'a1', role: 'campaign-test-author', unit: 'src/mod0::f0', module: 'src/mod0', startedAt: 0, runs: [] })
  assert.equal(r.campaigns.guard(writeCall(r, 'a1', `${run.relDir}/golden/${unitDirOf('src/mod0::f0')}/cases.jsonl`)), undefined)
  assert.equal(r.campaigns.guard(writeCall(r, 'a1', `${run.relDir}/units.jsonl`))?.deny, CAMPAIGN_FOLDER_DENY)
  await run.stop()
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'test/units.test.js')), undefined, 'a stopped campaign leaves the tests to the person')
})

// ---- S2-3: verified units are checked again --------------------------------------------------------------

test('S2-3: a source edit after verification marks the unit stale (once), not the units of other files', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  await run.markApproved(AT)
  assert.equal(await run.startUnits(r.root), null)
  await driveRounds(r, run)
  const math = run.plan!.units.filter(u => u.kind === 'body' && u.files.includes('src/math.js'))
  const cart = run.plan!.units.filter(u => u.kind === 'body' && u.files.includes('src/cart.js'))
  assert.ok(math.length > 0 && cart.length > 0)
  for (const u of [...math, ...cart]) assert.ok(['verified', 'integrated'].includes(run.stateOf(u.id)), `${u.id} verified first`)
  r.files.set('src/math.js', 'export function add(a, b) {\n  return a - b\n}\n\nexport function twice(a) {\n  return add(a, a)\n}\n')
  const marked = await run.checkSources()
  assert.ok(marked >= 1)
  const add = math.find(u => run.index!.definitions.some(d => u.defs.includes(d.id) && d.name === 'add'))!
  assert.equal(run.stateOf(add.id), 'stale')
  assert.match(noteOf(run, add.id), /source changed/u)
  for (const u of cart) assert.ok(['verified', 'integrated'].includes(run.stateOf(u.id)), `${u.id} untouched`)
  assert.equal(await run.checkSources(), 0, 'the same edit marks nothing twice')
})

test('S2-3: a later unit that rewrites a shared target file makes the engine check the verified sibling again', async () => {
  let broken = false
  const r = rig({
    settings: { campaignWorkers: 1 },
    toolchain: { target: (dir, cases, mem) => (dir === unitDirOf('src/mod0::f0') && (mem.get('rust/src/src_mod0.rs') ?? '').includes('BROKEN') ? cases.map(() => -1) : null) },
  })
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    if (spec.label === 'Translator: src/mod0::f1' && !broken) { broken = true; r.files.set('rust/src/src_mod0.rs', `${r.files.get('rust/src/src_mod0.rs') ?? ''}\n// BROKEN\n`) }
    if (spec.label === 'Translator: src/mod0::f0' && broken) r.files.set('rust/src/src_mod0.rs', (r.files.get('rust/src/src_mod0.rs') ?? '').replace('// BROKEN', ''))
  }
  const run = await runningCampaign(r, syntheticPlan(2), 'cpp->rust')
  // N2: a module named by its path keeps every part of it in the file stem.
  assert.deepEqual(run.targetsOf(run.unit('src/mod0::f0')!), ['rust/src/src_mod0.rs'])
  await run.startUnits(r.root)
  await drain(run, 3000)
  const events = ledgerOf(r, run)
  const rechecked = events.find(e => e.unit === 'src/mod0::f0' && e.from === 'verified' && e.to === 'failed')
  assert.ok(rechecked !== undefined, 'f0 was checked again after f1 rewrote the shared file')
  assert.match(rechecked!.note ?? '', /A later edit of rust\/src\/src_mod0\.rs/u)
  assert.ok(run.allSettled())
  assert.equal(run.stateOf('src/mod0::f0'), 'verified', 'translated again and verified on the fixed file')
})

// ---- S2-4: unsafe blocks and lint are measured -------------------------------------------------------------

test('S2-4: an unsafe block over the budget is never verified; the figure is measured', async () => {
  const r = rig()
  r.subagents.onStart = spec => {
    writeCapture(r.files, spec)
    if (spec.label === 'Translator: src/mod0::f0') r.files.set('rust/src/src_mod0.rs', 'pub fn f0() -> u8 {\n    unsafe { *std::ptr::null::<u8>() }\n}\n')
  }
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /unsafe block added, over the budget of 0/u)
  assert.deepEqual(run.evidence.get('src/mod0::f0')!.unsafe, { blocks: 1, justified: 0 })
  assert.equal(run.hostFields.measured.unsafe, true)
})

test('S2-4: lint runs once the module settled; its warnings land on the unit that owns the file', async () => {
  const r = rig({ toolchain: { lint: () => ({ code: 2, stdout: 'src/mod0.ts(1,17): error TS7006: Parameter x implicitly has an any type.\n' }) } })
  const run = await runningCampaign(r, syntheticPlan(1))
  assert.equal(run.hostFields.measured.lint, false, 'not measured before a lint ran')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  await settle(20)
  await run.flushed()
  assert.equal(run.evidence.get('src/mod0::f0')!.lint.warnings, 1)
  assert.equal(run.campaignBlock()!.evidence.lint.warnings, 1)
  assert.equal(run.hostFields.measured.lint, true)
})

// ---- S2-5, S2-6: test figures, checks that ran nothing ------------------------------------------------------

test('S2-5: an untested unit stays static; the carried tests tile is the suite size, counted once', async () => {
  const plan: PlanDraft = syntheticPlan(3)
  const untested = { ...plan, units: plan.units.map(u => (u.id === 'src/mod0::f2' ? { ...u, tested: false } : u)) }
  const r = rig({ toolchain: { tests: () => ({ stdout: '# pass 7\n# fail 0\n' }) } })
  const run = await runningCampaign(r, untested)
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.ok(run.allSettled())
  assert.equal(run.campaignBlock()!.evidence.tests_carried, 7, 'the suite, not the suite times the units')
  assert.equal(run.evidence.get('src/mod0::f2')!.tests.carried, 0)
  assert.equal(evidenceLevel(run.evidence.get('src/mod0::f2')!, 'verified'), 'static')
  assert.equal(evidenceLevel(run.evidence.get('src/mod0::f0')!, 'verified'), 'tests-only')
})

test('S2-6: a test run that printed no test result never verifies a unit', async () => {
  const r = rig({ toolchain: { tests: () => ({ code: 0, stdout: 'nothing to see\n' }) } })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 2000)
  // N1: the suite prints no result on the untranslated code already, so the campaign stops before
  // any unit is claimed (no agent, no attempt, no park); nothing is verified.
  assert.equal(run.stateOf('src/mod0::f0'), 'queued')
  assert.equal(run.hostFields.stop?.code, 'baseline')
  assert.match(run.hostFields.stop?.message ?? '', /no test result could be read from their output/u)
  assert.equal(r.subagents.specs.length, 0, 'no role agent started')
})

test('S2-6: a test run that prints no test result after a measured baseline never verifies a unit', async () => {
  let runs = 0
  const r = rig({ toolchain: { tests: () => (++runs === 1 ? null : { code: 0, stdout: 'nothing to see\n' }) } })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /printed no test result/u)
})

// ---- S1-3: G-VAL at integration and before done -------------------------------------------------------------

test('S1-3: a campaign of static and parked units does not pass G-VAL: findings, report, JUnit failure and skip, no done', async () => {
  const plan = syntheticPlan(2)
  const weak = { ...plan, units: plan.units.map(u => (u.id === 'src/mod0::f0' ? { ...u, tested: false } : u)) }
  const r = rig()
  const run = await runningCampaign(r, weak)
  assert.equal(await run.park('src/mod0::f1', 'Needs a person: it reads a global configuration.', 'orchestrator'), true)
  await run.startUnits(r.root)
  await drain(run, 2000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  await run.flushed()
  assert.equal(run.stage, 'integrating')
  const gval = run.hostFields.gval!
  assert.equal(gval.pass, false)
  assert.match(gval.findings.join(' '), /0 of 2 units have tests-only evidence or better/u)
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/report.md`)!, /G-VAL: does not pass/u)
  const junit = [...r.files.files.entries()].find(([k]) => k.includes(`/campaigns/${run.id}/junit/`))![1]
  assert.match(junit, /name="src\/mod0::f0"[\s\S]*?<skipped /u, 'the static unit is skipped, never a pass')
  assert.match(junit, /name="src\/mod0::f1"[\s\S]*?<failure type="parked" message="parked: Needs a person/u, 'the parked unit counts against the module')
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, 'The evidence does not pass G-VAL yet')
  assert.equal(await run.markDone(), false, 'the run cannot report done while G-VAL fails')
  assert.equal(run.stage, 'integrating')
  assert.equal(await run.markDone(true), true, 'the kit waiver path accepts it')
  assert.equal(run.stage, 'done')
})

// ---- S3-1, S3-3: role scopes and inline tests ------------------------------------------------------------------

test('S3-1: the integrator of an in-place target writes the planned targets only, never the campaign folder or the carried tests', () => {
  const context = {
    workspace: ROOT, campaignDir: '.cortex/aidlc/campaigns/camp-1', targetRoot: '.', sourceRoots: ['.'], sourceFiles: ['src/mod0.js'],
    unitTargets: [], allTargets: ['src/mod0.ts'], unit: null, inPlace: false, testFiles: ['test/mod0.test.js'],
  }
  const at = (rel: string): string => join(ROOT, rel)
  assert.equal(judgeRoleWrite('campaign-integrator', context, [at('src/mod0.ts')]), undefined)
  for (const rel of ['test/mod0.test.js', '.cortex/aidlc/campaigns/camp-1/units.jsonl', '.cortex/aidlc/campaigns/camp-1/golden/x/cases.jsonl', 'README.md']) {
    assert.match(judgeRoleWrite('campaign-integrator', context, [at(rel)])?.deny ?? '', /may write only/u, rel)
  }
  const rust = { ...context, targetRoot: 'rust', allTargets: ['rust/src/mod0.rs'], testFiles: ['rust/tests/mod0.rs'] }
  assert.equal(judgeRoleWrite('campaign-integrator', rust, [at('rust/src/lib.rs')]), undefined)
  assert.match(judgeRoleWrite('campaign-integrator', rust, [at('rust/tests/mod0.rs')])?.deny ?? '', /may write only/u, 'a carried test inside the target folder')
  assert.match(judgeRoleWrite('campaign-translator', { ...context, unitTargets: ['test/mod0.test.js'] }, [at('test/mod0.test.js')])?.deny ?? '', /may write only/u)
})

test('S3-3, R3-3: an in-place refactor whose translator edits a test inside its own unit file holds the campaign', async () => {
  const testText = 'function test_f0() {\n  assert(f0() === 1)\n}'
  const r = rig({ files: { ...shopWorkspace(), 'src/mod0.js': `export function f0() {\n  return 1\n}\n\n${testText}\n` } })
  const run = await runningCampaign(r, syntheticPlan(1), 'refactor:in-place')
  assert.equal(run.adapter.id, 'refactor:in-place')
  run.integrity = { ...run.integrity, tests: {}, inline: { 'src/mod0.js': [testText] } }
  r.subagents.onStart = spec => { if (spec.label === 'Translator: src/mod0::f0') r.files.set('src/mod0.js', 'export function f0() {\n  return 1\n}\n\nfunction test_f0() {}\n') }
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.notEqual(run.stateOf('src/mod0::f0'), 'verified')
  assert.notEqual(run.stateOf('src/mod0::f0'), 'parked')
  assert.equal(run.held, true)
  assert.match(run.hostFields.stop?.message ?? '', /a test inside src\/mod0\.js changed after the design approval/u)
})

// ---- P3-6: failures by cause ---------------------------------------------------------------------------------------

test('P3-6: provider errors never park a unit; three across units pause the campaign with a Retry card, and Retry goes on', async () => {
  let outage = true
  const r = rig({
    settings: { campaignWorkers: 4 },
    respond: (spec, n) => (outage && spec.label.startsWith('Translator: src/mod0::f') ? { stopReason: 'error', output: [], diagnostic: '429 Too Many Requests' } : defaultResponder(spec, n)),
  })
  const run = await runningCampaign(r, syntheticPlan(3))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.hostFields.stop?.code, 'provider')
  assert.equal(run.isClaiming, false)
  for (const id of ['src/mod0::f0', 'src/mod0::f1', 'src/mod0::f2']) assert.notEqual(run.stateOf(id), 'parked', `${id} is not parked for an outage`)
  const runs = r.host.records('plugin:aidlc/run') as { state: string; note: string | null }[]
  assert.equal(runs.at(-1)!.state, 'paused')
  assert.match(runs.at(-1)!.note ?? '', /model provider failed/u)
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.card.title, 'The model provider is failing')
  assert.deepEqual(card.card.actions.map(a => [a.id, a.label]), [['resume', 'Retry']])
  // The person retries once the provider answers again (the loop writes the running record).
  outage = false
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await r.campaigns.idle()
  await drain(run, 3000)
  assert.equal(run.hostFields.stop, null)
  assert.ok(run.allSettled())
  for (const id of ['src/mod0::f0', 'src/mod0::f1', 'src/mod0::f2']) assert.equal(run.stateOf(id), 'verified')
})

test('P3-6: a full agent pool is waited out, never counted toward parking', async () => {
  const r = rig()
  r.subagents.refuse = (_spec, attempt) => (attempt <= 4 ? Object.assign(new Error('subagent limit reached (active child limit: 8)'), { code: 'ACTIVATION_LIMIT_REACHED' }) : null)
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.ok(run.allSettled())
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.stateOf('src/mod0::(skeleton)'), 'verified')
  assert.ok(ledgerOf(r, run).some(e => /Waiting for a free agent slot/u.test(e.note ?? '')), 'the unit waited for a slot')
  assert.ok(!ledgerOf(r, run).some(e => e.to === 'parked'))
})

test('P3-6: a role agent that returns no structured result counts; the unit parks at the limit after waiting between tries', async () => {
  const r = rig({ respond: (spec, n) => (spec.label === 'Idiom reviewer: src/mod0::f0' ? { stopReason: 'completed', output: [{ type: 'text', text: 'Looks fine.' }] } : defaultResponder(spec, n)) })
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(noteOf(run, 'src/mod0::f0'), /Needs a person or a stronger model: Idiom reviewer returned no structured result/u)
})

// ---- S2-1 (state): one ledger writer --------------------------------------------------------------------------------

test('S2-1: a fork made mid-unit only shows the campaign: no ledger append, one writer, the original units keep their state', async () => {
  const r = rig()
  r.subagents.respond = spec => (spec.label.startsWith('Translator: src/mod0::f') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(3))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await settle(30)
  const inFlight = syntheticPlan(3).units.filter(u => ['translating', 'compiling'].includes(run.stateOf(u.id))).map(u => u.id)
  assert.ok(inFlight.length > 0)
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)
  // The fork: a new root session seeded with the original's records.
  const fork = r.host.makeAgent('s2', { isSeeded: true })
  for (const event of r.root.session.events) fork.session.events.push(event)
  await r.campaigns.agentCreated(fork, { source: 'fork', governing: undefined })
  assert.equal(r.campaigns.campaigns.has('s2'), false)
  assert.equal(r.campaigns.views.get('s2')?.why, 'fork')
  assert.equal(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`), ledger, 'no recovery events appended by the fork')
  assert.equal(r.campaigns.countLedgerWriters(), 1)
  for (const id of inFlight) assert.ok(['translating', 'compiling'].includes(run.stateOf(id)), `${id} keeps its state`)
  const card = r.campaigns.contribution(fork.session, r.host.live(fork.session), null)!
  assert.equal(card.now?.card.title, 'This campaign runs in the session it was forked from')
  assert.ok(card.campaign !== null, 'the fork still shows the campaign')
  // The fork cannot take it over while the original drives it.
  assert.equal((await r.campaigns.startByPerson(fork)).text, SECOND_WRITER_TEXT)
  await run.stop()
})

test('S2-1: a second session on the workspace asking for a translation gets a card and no second campaign folder', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  run.record = { ...run.record, stage: 'running' }
  const second = r.host.makeAgent('s3')
  r.host.activate(second)
  const started = await r.campaigns.startFromDetect(second, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  assert.equal(started, null)
  assert.ok(r.host.cards.some(c => c.session === 's3' && c.text === SECOND_WRITER_TEXT))
  const folders = new Set([...r.files.files.keys()].filter(k => k.includes('/.cortex/aidlc/campaigns/')).map(k => k.split('/.cortex/aidlc/campaigns/')[1]!.split('/')[0]))
  assert.deepEqual([...folders], [run.id])
  assert.equal(r.campaigns.campaigns.has('s3'), false)
})

test('S2-1: a writer lock held by another live Cortex process makes the campaign read-only here, with no recovery append', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.recordEvent({ ts: AT, unit: 'src/mod0::(skeleton)', from: 'queued', to: 'captured', actor: 'engine', attempt: 0, note: null, evidenceRef: null })
  await run.recordEvent({ ts: AT, unit: 'src/mod0::(skeleton)', from: 'captured', to: 'translating', actor: 'child-1', attempt: 1, note: null, evidenceRef: null })
  // A fresh lock (its writer refreshes it every minute) of another live process.
  await run.store.writeJson('writer.lock', { v: 1, pid: process.ppid, epoch: 'another', session: 'elsewhere', at: new Date(r.clock.now).toISOString() })
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)
  const host2 = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  await host2.agentCreated(r.root)
  assert.equal(host2.views.get('s1')?.why, 'other-window')
  assert.equal(host2.campaigns.has('s1'), false)
  assert.equal(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`), ledger, 'nothing appended')
  assert.equal(host2.contribution(r.root.session, r.host.live(r.root.session), null)!.now?.card.title, 'Another Cortex window on this computer runs this campaign')
})

test('S2-1: a writer lock with a live foreign pid but an old heartbeat is stale: the campaign loads writable here', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  run.detach()
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  // After a crash the old pid may belong to an unrelated live process (Windows reuses pids): the
  // lock was last refreshed ten minutes ago, so it holds nothing.
  const old = new Date(r.clock.now - 10 * 60_000).toISOString()
  await run.store.writeJson('writer.lock', { v: 1, pid: process.ppid, epoch: 'crashed', session: 'elsewhere', at: old })
  assert.equal(lockHolderOf({ pid: process.ppid, session: 'x', epoch: null, at: old }, r.clock.now), null, 'an old heartbeat is stale whatever the pid')
  assert.equal(lockHolderOf({ pid: process.ppid, session: 'x', epoch: null }, r.clock.now), null, 'a lock with no heartbeat is stale')
  assert.equal(lockHolderOf({ pid: process.ppid, session: 'x', epoch: null, at: new Date(r.clock.now - LOCK_STALE_MS + 30_000).toISOString() }, r.clock.now)?.pid, process.ppid, 'a recent heartbeat of a live process holds')
  const host2 = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  await host2.agentCreated(r.root)
  assert.equal(host2.views.has('s1'), false, 'not a read-only view')
  const taken = host2.campaigns.get('s1')
  assert.ok(taken !== undefined && !taken.readOnly, 'this session writes the campaign')
  taken.detach()
  await taken.flushed()
  const lock = JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/writer.lock`)!) as { pid: number; session: string }
  assert.equal(lock.pid, process.pid, 'the stale lock was taken over')
  assert.equal(lock.session, 's1')
})

test('S2-1: the writer refreshes its lock while it writes; a lock another live window took is left alone', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  const path = `.cortex/aidlc/campaigns/${run.id}/writer.lock`
  const first = (JSON.parse(r.files.get(path)!) as { at: string }).at
  r.clock.now += 5 * 60_000
  await run.beat()
  const second = JSON.parse(r.files.get(path)!) as { at: string; pid: number }
  assert.equal(second.pid, process.pid)
  assert.ok(Date.parse(second.at) > Date.parse(first) + 4 * 60_000, 'the heartbeat moved the lock forward')
  assert.equal(await run.lockHolder(), null, 'this process is never its own holder')
  // Another window took the lock (it found this one stale): the heartbeat does not write over it.
  const foreign = { v: 1, pid: process.ppid, epoch: 'other', session: 'elsewhere', at: new Date(r.clock.now).toISOString() }
  await run.store.writeJson('writer.lock', foreign)
  await run.beat()
  assert.deepEqual(JSON.parse(r.files.get(path)!), foreign)
  assert.equal(run.readOnly, true, 'this run stopped writing')
  await run.beat()
  assert.deepEqual(JSON.parse(r.files.get(path)!), foreign, 'the heartbeat stopped')
  run.detach()
})

test('S2-1: a writer whose lock another live window took stops writing in the same step and becomes a view', async () => {
  const r = rig()
  // Translators never answer, so units stay in flight when the lock goes.
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const run = await runningCampaign(r, syntheticPlan(2))
  run.detach()
  r.campaigns.campaigns.delete('s1')
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  const host2 = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  await host2.agentCreated(r.root)
  const taken = host2.campaigns.get('s1')
  assert.ok(taken !== undefined && !taken.readOnly, 'this window writes the campaign')
  assert.equal(await taken.startUnits(r.root), null)
  await settle(30)
  await taken.flushed()
  assert.ok(taken.inFlight > 0, 'units are in flight')
  assert.equal(host2.countLedgerWriters(), 1)
  const folder = `/campaigns/${run.id}/`
  const snapshot = (): string => JSON.stringify([...r.files.files].filter(([k]) => k.includes(folder) && !k.endsWith('writer.lock')).sort(([a], [b]) => a.localeCompare(b)))
  // Another window found this one stale (missed heartbeats) and took the lock.
  const foreign = { v: 1, pid: process.ppid, epoch: 'other', session: 'elsewhere', at: new Date(r.clock.now).toISOString() }
  await taken.store.writeJson('writer.lock', foreign)
  const before = snapshot()
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)
  // A ledger event queued right behind the heartbeat step is dropped when its turn comes.
  const unit = syntheticPlan(2).units.find(u => u.kind === 'body')!.id
  const beating = taken.beat()
  const late = taken.recordEvent({ ts: AT, unit, from: taken.stateOf(unit), to: 'parked', actor: 'engine', attempt: 0, note: 'late', evidenceRef: null })
  await beating
  await assert.rejects(late, (error: unknown) => error instanceof Halted)
  assert.equal(taken.readOnly, true)
  assert.equal(host2.campaigns.has('s1'), false, 'no longer a campaign this session writes')
  assert.equal(host2.views.get('s1')?.why, 'other-window')
  assert.equal(host2.views.get('s1')?.run, taken)
  assert.equal(host2.countLedgerWriters(), 0)
  assert.equal(host2.contribution(r.root.session, r.host.live(r.root.session), null)!.now?.card.title, 'Another Cortex window on this computer runs this campaign')
  // Later events, claims and saves write nothing: the ledger, evidence, summary and record stay as they were.
  await taken.recordEvent({ ts: AT, unit, from: taken.stateOf(unit), to: 'parked', actor: 'engine', attempt: 0, note: 'later', evidenceRef: null })
  taken.restart(r.root, true)
  taken.pump()
  await settle(30)
  await taken.flushed()
  assert.equal(taken.isClaiming, false)
  assert.equal(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`), ledger, 'nothing appended to units.jsonl')
  assert.equal(snapshot(), before, 'no campaign file changed after the lock was lost')
  assert.deepEqual(JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/writer.lock`)!), foreign, 'the other window keeps its lock')
})

// ---- S1-2: parallel captures keep every golden hash -----------------------------------------------------------

test('S1-2: units of one module that capture at once all keep their golden hash, in whatever order the test authors answer', async () => {
  const units = ['src/mod0::f0', 'src/mod0::f1', 'src/mod0::f2']
  for (const delays of [[0, 0, 0], [6, 0, 0], [0, 6, 2], [3, 1, 0], [1, 3, 5], [8, 4, 0]]) {
    const r = rig({
      respond: async (spec, n) => {
        const m = /^Test author: src\/mod0::f(\d+)$/u.exec(spec.label)
        if (m !== null) await settle(delays[Number(m[1])] ?? 0)
        return defaultResponder(spec, n)
      },
    })
    const run = await runningCampaign(r, syntheticPlan(3), 'py->go')
    await run.startUnits(r.root)
    await drain(run, 2000)
    const label = `answer delays ${delays.join(',')}`
    assert.ok(run.allSettled(), label)
    for (const id of units) {
      assert.equal(typeof run.integrity.golden[id], 'string', `${id}: its golden hash was kept (${label})`)
      assert.ok(['verified', 'integrated'].includes(run.stateOf(id)), `${id} is ${run.stateOf(id)} (${label}): ${noteOf(run, id)}`)
      assert.deepEqual(run.evidence.get(id)!.golden, { matched: 2, total: 2 }, `${id}: measured by the engine (${label})`)
      // keepTargets merges every verified unit's target hashes; none overwrites another's.
      assert.ok(run.integrity.targets[id] !== undefined, `${id}: target hashes kept (${label})`)
    }
    run.detach()
  }
})

// ---- S1-3: the waiver marker is one exact note ----------------------------------------------------------------

test('S1-3: only the exact waiver note waives G-VAL; a finished note naming a waiver in other words does not', async () => {
  assert.equal(isWaiverNote(WAIVER_NOTE), true)
  assert.equal(isWaiverNote(`  ${WAIVER_NOTE}\n`), true)
  for (const note of ['Finished; no waiver given', 'waiver', 'The person waived G-VAL', `${WAIVER_NOTE}? No.`, null]) assert.equal(isWaiverNote(note), false, String(note))
  const plan = syntheticPlan(2)
  const weak = { ...plan, units: plan.units.map(u => (u.id === 'src/mod0::f0' ? { ...u, tested: false } : u)) }
  const r = rig()
  const run = await runningCampaign(r, weak)
  assert.equal(await run.park('src/mod0::f1', 'Needs a person: it reads a global configuration.', 'orchestrator'), true)
  await run.startUnits(r.root)
  await drain(run, 2000)
  for (let i = 0; i < 50 && run.stage !== 'integrating'; i++) await settle(2)
  await run.flushed()
  assert.equal(run.stage, 'integrating')
  assert.equal(run.hostFields.gval!.pass, false)
  const finished = (note: string): void => { r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'finished', phase: 'validation', goal: null, note }) }
  for (const note of ['Finished; no waiver given', 'The person waived G-VAL', 'waiver']) {
    finished(note)
    await r.campaigns.idle()
    assert.equal(run.waived, false, note)
    assert.equal(run.stage, 'integrating', `${note}: not done while G-VAL fails`)
  }
  finished(WAIVER_NOTE)
  await r.campaigns.idle()
  assert.equal(run.waived, true)
  assert.equal(run.stage, 'done')
})
