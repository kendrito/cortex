// Hand-off review round 3 (2026-11-15): the writer lock names its run (R3-01), a campaign stopped at
// the inventory goes on (R3-1), a stop while the inventory runs holds (R3-2), a unit the loop parked
// keeps no unproven twin (R3-3), the stop texts (R3-4, R3-5), the design lists the added files where
// they are written (R3-6), Python as the toolchain check found it and a missing program as one stop
// (R3-7), rules counted on code and not on comments (R3-9), failing carried tests named to the
// translator (R3-11), the shell rule (R3-12), an empty review rejection (R3-13), the refactor
// wording of the Now cards and the texts for the orchestrator model.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapterFor } from '../../src/campaign/index.js'
import type { Approval } from '../../src/contract/index.js'
import type { GuardCall } from '../../src/host/internal.js'
import { HostRegistries } from '../../src/host/registries.js'
import { CHECK_INPUTS, EMPTY_REVIEW_TRIES, checkedRuleLines, couldNotRun, failingTestLines, suiteFailsText, suiteFailureText, translatePrompt } from '../../src/host/campaign/engine.js'
import type { CampaignRun } from '../../src/host/campaign/engine.js'
import { CampaignStop, SUITE_SANDBOX_TEXT, TransientFailure } from '../../src/host/campaign/failures.js'
import { DESIGN_GATE_MESSAGE } from '../../src/host/campaign/goal.js'
import { CampaignHost, DESIGN_PENDING_DENY, DESIGN_PENDING_SHELL_DENY, OFFLINE_SHELL_DENY, shellBuildTools, undrivenDeny } from '../../src/host/campaign/host.js'
import { codeOf, staticFigures } from '../../src/host/campaign/integrity.js'
import { INTEGRATE_STEPS, campaignNow, reminderLine } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { nextStepOf, toolHarnessArgv } from '../../src/host/campaign/tools.js'
import { AT, ROOT, TEST_SIGN, TOOL_EXISTS, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, syntheticPlan, toolchainReport } from './helpers.js'
import type { Rig } from './helpers.js'

const PROMPT = 'Convert our whole JavaScript project to TypeScript with strict mode, every module, and keep the behaviour identical, verified by the existing tests.'
const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})

function newRegistries(r: Rig): HostRegistries {
  return new HostRegistries(r.host.face, {
    mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined,
    providersChanged: () => undefined, logger: { warn: () => undefined },
  })
}

/** A second campaign host over the same fakes (the next wave 8 child after a reload). */
function host2(r: Rig): CampaignHost {
  const host = new CampaignHost({
    sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 },
    events: sessionEvents(r.host),
  })
  r.host.listeners.length = 0
  r.host.listeners.push((session, event) => host.onEvent(session, event))
  return host
}

const lockPath = (run: CampaignRun): string => `.cortex/aidlc/campaigns/${run.id}/writer.lock`
const shellCall = (r: Rig, text: string): GuardCall => ({
  name: 'bash', arguments: { command: text }, agent: r.root, governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text, writes: [], reads: [],
}) as unknown as GuardCall

const say = async (r: Rig, text: string): Promise<void> => {
  r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  await r.campaigns.idle()
}

/** The pane's "Check again": the loop's resume route writes a running record of the run. */
const checkAgain = async (r: Rig, run: CampaignRun): Promise<void> => {
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'intake', goal: null, note: null })
  await r.campaigns.idle()
}

/** A plan of independent body units with no skeleton unit (as js->ts plans are). */
function flatPlan(n: number): ReturnType<typeof syntheticPlan> {
  const plan = syntheticPlan(n)
  const units = plan.units.filter(u => u.kind === 'body').map(u => ({ ...u, deps: [] }))
  const modules = plan.modules.map(m => ({ ...m, units: units.map(u => u.id) }))
  return { ...plan, units, modules } as typeof plan
}

const lastRun = (r: Rig): { state: string; note: string | null } => (r.host.records('plugin:aidlc/run') as { state: string; note: string | null }[]).at(-1)!

// ---- R3-01: the writer lock names the run that wrote it -------------------------------------------------------------------

test('R3-01: a retired run whose writes are still held does not remove the lock the next host took', async () => {
  const r = rig()
  const dispose = r.campaigns.register(newRegistries(r))
  const run = await runningCampaign(r, syntheticPlan(1))
  const mine = JSON.parse(r.files.get(lockPath(run))!) as { owner?: string }
  assert.equal(typeof mine.owner, 'string', 'the lock names its run')
  // A write of the old run is still in flight when its child is disposed.
  let release: () => void = () => undefined
  const held = new Promise<void>(resolve => { release = resolve })
  void (run as unknown as { enqueue(job: () => Promise<void>): Promise<void> }).enqueue(() => held)
  await settle(5)
  dispose()
  let retired = false
  const retirement = r.campaigns.retirement().then(() => { retired = true })
  await settle(10)
  assert.equal(retired, false, 'the retirement waits for the write in flight')

  // The next host loads the campaign meanwhile and takes the lock.
  const next = host2(r)
  await next.agentCreated(r.root, { source: 'resume', governing: undefined })
  await next.idle()
  const loaded = next.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run)
  assert.equal(loaded.readOnly, false)
  const theirs = JSON.parse(r.files.get(lockPath(run))!) as { owner?: string }
  assert.ok(typeof theirs.owner === 'string' && theirs.owner !== mine.owner, 'the second host wrote its own lock')

  // The old write ends: the old run removes only a lock that still names it.
  release()
  await retirement
  assert.equal(retired, true)
  assert.deepEqual(JSON.parse(r.files.get(lockPath(run)) ?? 'null'), theirs, 'the lock of the second host is still there')
  assert.equal(next.countLedgerWriters(), 1)
  // The second host gives its own lock back when it stops.
  await loaded.dropLock()
  assert.equal(r.files.get(lockPath(run)), undefined)
  loaded.detach()
})

// ---- R3-1: a campaign stopped at the inventory goes on ----------------------------------------------------------------------

/** Two Python modules whose Go packages clean to one name (pkg/a-b and pkg/ab), so their target files collide. */
const COLLIDING = { 'pkg/a-b.py': 'def f(x):\n    return x\n', 'pkg/ab.py': 'def g(x):\n    return x + 1\n' }

async function collided(): Promise<{ r: Rig; run: CampaignRun }> {
  const r = rig({ files: COLLIDING, answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'Python', to: 'Go' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'inventory')
  assert.equal(run.hostFields.stop?.code, 'tier')
  assert.match(run.hostFields.stop?.message ?? '', /would be written by more than one module/u)
  assert.equal(lastRun(r).state, 'paused')
  // The person renames one of the two files.
  r.files.files.delete(r.files.rel('pkg/ab.py'))
  r.files.set('pkg/cd.py', COLLIDING['pkg/ab.py'])
  return { r, run }
}

const designOpen = (r: Rig, run: CampaignRun): void => {
  assert.equal(run.hostFields.stop, null)
  assert.equal(run.stage, 'design')
  assert.equal(run.design?.collisions?.length ?? 0, 0)
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE, 'the design waits for the person')
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now?.card.kind, 'approval')
}

test('R3-1: a target collision stops at the inventory; after the rename Check again reads the code base again and opens the design approval', async () => {
  const { r, run } = await collided()
  await checkAgain(r, run)
  designOpen(r, run)
  assert.equal(lastRun(r).state, 'running')
  run.detach()
})

test('R3-1: Check again while the collision is still there stops again with the same card', async () => {
  const r = rig({ files: COLLIDING, answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'Python', to: 'Go' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  await checkAgain(r, run)
  assert.equal(run.stage, 'inventory')
  assert.equal(run.hostFields.stop?.code, 'tier')
  assert.equal(lastRun(r).state, 'paused')
  run.detach()
})

test('R3-1: "start campaign" on a campaign stopped at the inventory reads the code base again too', async () => {
  const { r, run } = await collided()
  await say(r, 'start campaign')
  designOpen(r, run)
  run.detach()
})

test('R3-1: a failed inventory recovers with Check again', async () => {
  const r = rig({ answer: versions })
  let broken = true
  const read = r.files.read.bind(r.files)
  r.files.read = async path => {
    if (broken && path.replace(/\\/gu, '/').endsWith('src/math.js')) throw new Error('the disk did not answer')
    return read(path)
  }
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.hostFields.stop?.code, 'tier')
  assert.match(run.hostFields.stop?.message ?? '', /^The inventory failed: .*the disk did not answer/u)
  broken = false
  await checkAgain(r, run)
  designOpen(r, run)
  run.detach()
})

// ---- R3-2: a stop while the inventory runs ---------------------------------------------------------------------------------

test('R3-2: "stop campaign" while the inventory reads stays a stop: no stop card, no design stage, no record after the stop record', async () => {
  const r = rig({ answer: versions })
  let release: () => void = () => undefined
  let waiting = true
  const gate = new Promise<void>(resolve => { release = resolve })
  const read = r.files.read.bind(r.files)
  r.files.read = async path => {
    if (waiting && path.replace(/\\/gu, '/').endsWith('src/math.js')) await gate
    return read(path)
  }
  r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: PROMPT }] } })
  await settle(60)
  const run = r.campaigns.campaigns.get('s1')!
  assert.ok(run !== undefined, 'the campaign started')
  assert.equal(run.stage, 'inventory')
  r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'stop campaign' }] } })
  await settle(60)
  assert.equal(run.stage, 'cancelled')
  const records = r.host.records('plugin:aidlc/run').length
  assert.equal(lastRun(r).state, 'cancelled')
  const phase = r.goals.get(r.root)!.phase

  // The read that was waiting comes back after the stop.
  waiting = false
  release()
  await r.campaigns.idle()
  await run.flushed().catch(() => undefined)
  assert.equal(run.stage, 'cancelled', 'the inventory did not put the campaign back to the design stage')
  assert.equal(run.hostFields.stop, null, 'the stop is no inventory failure')
  assert.equal(run.design, null)
  assert.equal(r.host.records('plugin:aidlc/run').length, records, 'no record after the stop record')
  assert.equal(lastRun(r).state, 'cancelled')
  assert.equal(r.goals.get(r.root)!.phase, phase, 'the goal is not held again')
  const disk = JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/campaign.json`)!) as { stage: string }
  assert.equal(disk.stage, 'cancelled')
  assert.notEqual(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)?.now?.card.kind, 'approval')

  // "start campaign" runs the inventory again, to the design approval.
  await say(r, 'start campaign')
  const back = r.campaigns.campaigns.get('s1')!
  assert.ok(back !== undefined)
  assert.equal(back.stage, 'design')
  assert.equal(back.hostFields.stop, null)
  back.detach()
})

// ---- R3-3: a unit the loop parked keeps no unproven twin --------------------------------------------------------------------

test('R3-3, R3-11: three failing runs of the carried tests park the unit, remove its unproven twin, and each retry names the failing test', async () => {
  let runs = 0
  const r = rig({ toolchain: { tests: () => (++runs === 1 ? null : { code: 1, stdout: '# pass 1\n# fail 1\nnot ok 2 - total adds the prices\n' }) } })
  const run = await runningCampaign(r, flatPlan(1))
  const unit = run.plan!.units[0]!
  const twin = run.targetsOf(unit)[0]!
  assert.match(twin, /\.ts$/u)
  await run.startUnits(r.root)
  await drain(run, 4000)
  assert.equal(run.stateOf(unit.id), 'parked')
  assert.equal(r.files.get(twin), undefined, 'no unproven twin stays beside the JavaScript')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/notes.json`) ?? '', /Parked, so the unit stays JavaScript: the unproven .* was removed\./u)
  const prompts = r.subagents.specs.filter(s => s.label.startsWith('Translator')).map(s => s.request.prompt[0]!.text)
  assert.ok(prompts.length >= 2, 'the unit was translated again')
  assert.match(prompts[1]!, /The last attempt was not equivalent: the carried test suite: expected every test passing, got 1 of 2 tests failing: not ok 2 - total adds the prices\./u)
  assert.doesNotMatch(prompts[1]!, /special-case/u)
  // The reviewer is never asked to look for code that singles out a check of the engine.
  assert.ok(r.subagents.specs.filter(s => s.label.startsWith('Idiom reviewer')).every(s => !/singles out/u.test(s.request.prompt[0]!.text)))
  run.detach()
})

test('R3-3: three review rejections park the unit and remove its unproven twin', async () => {
  const r = rig()
  r.subagents.respond = (spec, n) => (spec.label.startsWith('Idiom reviewer') ? { stopReason: 'completed', output: [], structured: { ok: false, findings: ['The cart total is typed any.'] } } : defaultResponder(spec, n))
  const run = await runningCampaign(r, flatPlan(1))
  const unit = run.plan!.units[0]!
  const twin = run.targetsOf(unit)[0]!
  await run.startUnits(r.root)
  await drain(run, 4000)
  assert.equal(run.stateOf(unit.id), 'parked')
  assert.match(run.fold!.units.get(unit.id)!.note ?? '', /Review/u)
  assert.equal(r.files.get(twin), undefined, 'no unproven twin stays beside the JavaScript')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/notes.json`) ?? '', /the unproven .* was removed/u)
  run.detach()
})

// ---- R3-13: a rejection that names no defect --------------------------------------------------------------------------------

test('R3-13: two review rejections with no defect, then an approval: the unit is verified with one translation', async () => {
  const r = rig()
  let reviews = 0
  r.subagents.respond = (spec, n) => {
    if (!spec.label.startsWith('Idiom reviewer')) return defaultResponder(spec, n)
    reviews++
    return { stopReason: 'completed', output: [], structured: reviews <= 2 ? { ok: false, findings: reviews === 1 ? [] : ['No finding.'] } : { ok: true, findings: [] } }
  }
  const run = await runningCampaign(r, flatPlan(1))
  const unit = run.plan!.units[0]!
  await run.startUnits(r.root)
  await drain(run, 4000)
  assert.equal(run.stateOf(unit.id), 'verified')
  assert.equal(reviews, 3, 'a new reviewer ran after each empty rejection')
  assert.equal(r.subagents.specs.filter(s => s.label.startsWith('Translator')).length, 1, 'no translation was spent on them')
  assert.equal(run.budgets.get(unit.id)?.rejects ?? 0, 0, 'and no review rejection')
  assert.ok(EMPTY_REVIEW_TRIES >= 3)
  run.detach()
})

// ---- R3-4, R3-5: the stop texts -----------------------------------------------------------------------------------------------

test('R3-4, R3-5: the sandbox stop names flags Node 22 accepts; the 0 of 0 stop says what to change', () => {
  assert.match(SUITE_SANDBOX_TEXT, /node --experimental-test-isolation=none --test; Jest: --runInBand; Vitest: --pool=threads/u)
  assert.doesNotMatch(SUITE_SANDBOX_TEXT, /--test --test-isolation=none/u)
  assert.ok(SUITE_SANDBOX_TEXT.length <= 400)
  const none = suiteFailsText({ passed: 0, failed: 0 })
  assert.equal(none, 'The carried tests ran, but no test result could be read from their output on the untranslated code. Cortex reads the summaries of node --test, Jest, Vitest, Mocha, AVA, Jasmine, pytest, cargo test and go test. No unit is translated before the count is known. Make the test command print one of those summaries, then check again.')
  assert.ok(none.length <= 400)
  assert.doesNotMatch(none, /Fix them/u)
  assert.match(suiteFailsText({ passed: 3, failed: 2 }), /already fail on the untranslated code \(2 of 5\)/u)
})

// ---- R3-6: the design lists the added files where the engine writes them -----------------------------------------------------

test('R3-6: the drafted design lists the added project files under the target folder', async () => {
  const r = rig({ files: { 'pkg/util.py': 'def f(x):\n    return x\n' }, answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'Python', to: 'Go' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  assert.equal(run.record.targetRoot, 'go')
  const added = (run.design?.scaffold ?? []).map(f => f.path)
  assert.ok(added.includes('go/go.mod'), added.join(', '))
  assert.ok(added.every(path => path.startsWith('go/')), added.join(', '))
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`) ?? '', /`go\/go\.mod`/u)
  run.detach()
})

// ---- R3-7: Python as it was found; a missing program stops the campaign -------------------------------------------------------

test('R3-7: with only python3 found, the harness runs of the engine and of campaign_run start python3 -B', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  run.record = { ...run.record, toolchain: toolchainReport({ present: [{ name: 'go', version: '1.23.0' }, { name: 'python3', version: '3.12.1' }] }) }
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  const harnessRuns = r.kit.spawner.requests.filter(req => inner(req.argv).some(a => /\/harness\/[^/]+\/(?:source|target)\.py$/u.test(a.replace(/\\/gu, '/'))))
  assert.ok(harnessRuns.length >= 2)
  for (const req of harnessRuns) {
    const argv = inner(req.argv)
    assert.ok(argv[0]!.replace(/\\/gu, '/').endsWith('/python3.exe'), argv.join(' '))
    assert.equal(argv[1], '-B')
  }
  const file = `${run.relDir}/harness/u1/source.py`
  assert.deepEqual(toolHarnessArgv(run, file, ['in.jsonl']), ['python3', '-B', file, 'in.jsonl'])
  run.record = { ...run.record, toolchain: toolchainReport({ present: [{ name: 'py', version: '3.12.1' }] }) }
  assert.deepEqual(toolHarnessArgv(run, file, []), ['py', '-3', '-B', file])
  run.detach()
})

test('R3-7: a program that is not on the computer stops the campaign with one card and parks nothing', async () => {
  assert.ok(couldNotRun('The build could not run', 'cargo was not found on this computer') instanceof CampaignStop)
  assert.equal(couldNotRun('The build could not run', 'cargo was not found on this computer').message, 'The build could not run: cargo was not found on this computer. Install it or put it on the PATH, then check again.')
  assert.ok(couldNotRun('The build could not run', 'The sandbox refused the command: busy') instanceof TransientFailure)

  const r = rig()
  const deps = (r.kit.runner as unknown as { deps: { resolveExecutable(name: string): Promise<string> } }).deps
  deps.resolveExecutable = async name => {
    if (name.startsWith('python')) throw new Error('not on the PATH')
    return `C:/bin/${name}.exe`
  }
  const run = await runningCampaign(r, syntheticPlan(2), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.hostFields.stop?.code, 'setup')
  assert.equal(run.hostFields.stop?.message, 'The source harness could not run: python was not found on this computer. Install it or put it on the PATH, then check again.')
  for (const unit of run.plan!.units) assert.notEqual(run.stateOf(unit.id), 'parked', unit.id)
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card
  assert.equal(card.kind, 'problem')
  assert.match(card.detail, /python was not found on this computer/u)
  // Nothing is claimed while the campaign is stopped: no retry for ever.
  const started = r.subagents.specs.length
  run.pump()
  await drain(run, 500)
  assert.equal(r.subagents.specs.length, started)
  run.detach()
})

// ---- R3-9: rules are counted on code -------------------------------------------------------------------------------------------

test('R3-9: a grep rule is not hit by a comment; a rule that lives in comments still is; a justification is read from the whole line', () => {
  assert.equal(codeOf('a /* b\nc */ d // e\nhttp://x // y'), 'a     \n     d \nhttp://x ')
  const rust = adapterFor('cpp->rust')
  const clean = staticFigures(rust, 'fn f() -> i32 {\n    1\n}\n')
  const talk = staticFigures(rust, '// never call panic!( here, and no .unwrap() either\n/* the old code did .unwrap()\n   and panic!("x") */\nfn f() -> i32 {\n    1\n}\n')
  assert.deepEqual(talk, clean, 'a Rust comment that mentions panic!( or .unwrap() is no hit')
  const real = staticFigures(rust, 'fn f(x: Option<i32>) -> i32 {\n    x.unwrap()\n}\n')
  assert.ok(Object.values(real.rules).some(n => n > 0), 'the call itself is a hit')

  const ts = adapterFor('js->ts')
  const base = staticFigures(ts, 'export const a: number = 1\n')
  // The budgeted rule of the mapping table, counted by this module (an adapter whose own scanner counts nothing).
  const rulesOnly = { mappingDefaults: ts.mappingDefaults, unsafeIn: () => ({ blocks: 0, justified: 0 }) }
  assert.deepEqual(staticFigures(rulesOnly, '// note: any value may come in here\n/* x: any */\nexport const a: number = 1\n'), staticFigures(rulesOnly, 'export const a: number = 1\n'), 'a TypeScript comment with ": any"')
  assert.deepEqual(staticFigures(rulesOnly, 'export const a = x as any // the parser returns an open shape here\n'), { ...staticFigures(rulesOnly, ''), blocks: 1, justified: 1 })
  assert.deepEqual(staticFigures(rulesOnly, 'export const a = x as any\n'), { ...staticFigures(rulesOnly, ''), blocks: 1, justified: 0 })
  const ignored = staticFigures(ts, '// @ts-ignore\nexport const a: number = 1\n')
  assert.ok(Object.entries(ignored.rules).some(([id, n]) => n > (base.rules[id] ?? 0)), '@ts-ignore lives in a comment and is still counted')
  const cast = staticFigures(ts, 'export const a = x as any // the parser returns an open shape here\n')
  assert.equal(cast.blocks - base.blocks, 1, 'the cast is one budgeted hit')
  assert.equal(cast.justified - base.justified, 1, 'and its comment justifies it')
  const bare = staticFigures(ts, 'export const a = x as any\n')
  assert.equal(bare.blocks - base.blocks, 1)
  assert.equal(bare.justified - base.justified, 0)

  const go = adapterFor('py->go')
  const plain = staticFigures(go, 'package p\n\nfunc F() int { return 1 }\n')
  assert.deepEqual(staticFigures(go, 'package p\n\n// F returns one for any input.\nfunc F() int { return 1 }\n'), plain, 'the word any in a Go comment')
})

// ---- R3-11: the failing tests are named ----------------------------------------------------------------------------------------

test('R3-11: failing test lines are read from the common runners; the checks of the engine are no case inputs', () => {
  assert.deepEqual(failingTestLines('ok 1 - a\nnot ok 2 - b\n  ---\n\u2716 c (1.2ms)\n\u00d7 d\nFAIL src/e.test.ts\n--- FAIL: TestF (0.00s)\n'), ['not ok 2 - b', '\u2716 c (1.2ms)', '\u00d7 d'])
  assert.deepEqual(failingTestLines('  1) cart adds\n  \u25cf cart \u203a adds\n'), ['1) cart adds', '\u25cf cart \u203a adds'])
  assert.deepEqual(failingTestLines('# pass 2\n# fail 0\n'), [])
  assert.equal(suiteFailureText('1 of 2 tests failing', { stdout: 'not ok 2 - b\n', stderr: '' }), '1 of 2 tests failing: not ok 2 - b')
  assert.equal(suiteFailureText('the test command exited 1', { stdout: '', stderr: '' }), 'the test command exited 1. Run campaign_run (command "test") to read which tests fail')
  for (const input of ['the static checks', 'the carried test suite', 'the target files', 'the target harness', 'the golden files', 'the golden cases']) assert.ok(CHECK_INPUTS.has(input), input)
  assert.equal(CHECK_INPUTS.has('[1, 2]'), false)
})

test('R3-11: a real case input keeps the sentence against special-casing; a check of the engine does not get it', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  const unit = run.plan!.units.find(u => u.kind === 'body')!
  const context = { attempt: 2, round: 1, escalated: false, diagnostics: [], findings: [] }
  const real = translatePrompt(run, unit, { ...context, mismatch: { mismatch: { input: '[1, 2]', expected: '3', got: '4' } } }, null)
  assert.match(real, /input \[1, 2\], expected 3, got 4\./u)
  assert.match(real, /Do not special-case this input/u)
  const files = translatePrompt(run, unit, { ...context, mismatch: { mismatch: { input: 'the target files', expected: 'written by the translator', got: 'go/mod0.go is missing.' } } }, null)
  assert.match(files, /The last attempt was not equivalent: the target files: expected written by the translator, got go\/mod0\.go is missing\./u)
  assert.doesNotMatch(files, /special-case/u)
  run.detach()
})

// ---- R3-12: the shell rule -----------------------------------------------------------------------------------------------------

test('R3-12: a quoted program path, an apostrophe in a word, more build tools, and the denial of a shell call', async () => {
  // (a) a quoted program at a command position is the program.
  assert.deepEqual(shellBuildTools('& "C:\\Program Files\\nodejs\\npm.cmd" install'), ['npm'])
  assert.deepEqual(shellBuildTools('"C:\\Program Files\\nodejs\\npm.cmd" ci'), ['npm'])
  assert.deepEqual(shellBuildTools('cd app && "/usr/local/bin/cargo" build'), ['cargo'])
  assert.deepEqual(shellBuildTools("sudo '/usr/bin/pip3' install x"), ['pip'])
  assert.deepEqual(shellBuildTools('"C:\\Program Files\\nodejs\\npm.cmd" --version'), [])
  assert.deepEqual(shellBuildTools('echo "C:\\Program Files\\nodejs\\npm.cmd" install'), [], 'a quoted argument is no command')
  assert.deepEqual(shellBuildTools('FOO="a b" cargo build'), ['cargo'], 'a quoted value of an assignment')
  // (b) an apostrophe inside a word opens no quote.
  assert.deepEqual(shellBuildTools("echo don't; cargo build; echo isn't"), ['cargo'])
  assert.deepEqual(shellBuildTools("echo it's fine && npm install && echo that's all"), ['npm'])
  assert.deepEqual(shellBuildTools("rg 'npm install' docs"), [], 'a real quote still is one')
  // (c) the other build and package tools.
  for (const tool of ['make', 'cmake', 'ninja', 'msbuild', 'g++', 'gcc', 'clang', 'clang++', 'cl', 'bun', 'deno', 'poetry', 'pipenv', 'rustup']) {
    assert.deepEqual(shellBuildTools(`${tool} build`), [tool], tool)
  }
  assert.deepEqual(shellBuildTools('C:\\VS\\MSBuild.exe app.sln'), ['msbuild'])
  assert.deepEqual(shellBuildTools('make --version'), [])

  // (d) before the approval a shell call gets the shell words, a write the write words.
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const open = r.campaigns.campaigns.get('s1')!
  assert.equal(open.approved, false)
  for (const text of ['& "C:\\Program Files\\nodejs\\npm.cmd" install', "echo don't; cargo build", 'make', 'bun install', 'cmake --build .']) {
    assert.deepEqual(r.campaigns.guard(shellCall(r, text)), { deny: DESIGN_PENDING_SHELL_DENY }, text)
  }
  assert.equal(DESIGN_PENDING_SHELL_DENY, 'The campaign design is not approved yet, so no build or package tool runs before the approval. The person approves the design in the AIDLC pane. Do not build, test or install anything yourself; end your turn.')
  assert.notEqual(DESIGN_PENDING_SHELL_DENY, DESIGN_PENDING_DENY)
  open.detach()

  // Offline only: the new package tools are refused, the compilers are not.
  const offline = rig()
  const narrowed = await runningCampaign(offline, syntheticPlan(1), 'js->ts', { design: { approved: true, approvedAt: AT, network: 'offline-only', file: null } })
  for (const text of ['bun install', 'deno cache main.ts', 'poetry install', 'pipenv install', 'rustup toolchain install stable']) assert.deepEqual(offline.campaigns.guard(shellCall(offline, text)), { deny: OFFLINE_SHELL_DENY }, text)
  for (const text of ['make', 'gcc -o a a.c', 'cmake --build .']) assert.equal(offline.campaigns.guard(shellCall(offline, text)), undefined, text)
  narrowed.detach()
})

// ---- R3-3 (Now cards): a refactor is never worded as a translation ----------------------------------------------------------------

test('R3-3: no Now card of a refactor campaign says translation', () => {
  const base: NowInput = {
    id: 'camp-r', stage: 'inventory', pair: { from: 'JavaScript', to: 'JavaScript' }, approved: false, designFile: null, unsafeBudget: 0, policy: 'exact',
    stop: null, missingTools: [], counts: { verified: 2, total: 6, inFlight: 1, parked: 1, working: 1 }, block: null, approval: null, refs: [],
    harness: 'test-suite', plannerLive: false, decision: null, runFinished: false, paused: false, at: AT, refactor: true, skeletons: false, network: 'allow-listed',
  }
  const approval = { id: 'campaign-design:camp-r' } as unknown as Approval
  const inputs: NowInput[] = [
    base,
    { ...base, stage: 'design' },
    { ...base, stage: 'design', plannerLive: true },
    { ...base, stage: 'design', approval },
    { ...base, stage: 'design', approved: true },
    { ...base, stage: 'running', approved: true },
    { ...base, stage: 'running', approved: true, counts: { verified: 5, total: 6, inFlight: 0, parked: 1, working: 0 } },
    { ...base, stage: 'integrating', approved: true },
    { ...base, stage: 'integrating', approved: true, doneProblem: 'the whole build fails' },
    { ...base, stage: 'done', approved: true },
    { ...base, stage: 'running', approved: true, viewOnly: 'other-session' },
    { ...base, stage: 'design', approved: true, stop: { code: 'toolchain', message: 'Install Node.js.' } },
  ]
  for (const input of inputs) {
    const card = campaignNow(input)!.card
    assert.doesNotMatch(`${card.title} ${card.detail} ${card.ask ?? ''}`, /ranslat/u, `${input.stage}: ${card.title}`)
  }
  assert.equal(campaignNow(base)!.card.title, 'Reading the code base before planning the refactor')
  assert.equal(campaignNow({ ...base, stage: 'design' })!.card.title, 'Designing the refactor')
  assert.equal(campaignNow({ ...base, stage: 'design', approval })!.card.detail, 'The refactor starts once you approve the change rules, the module layout and the exact-behaviour policy. Compiling may download from the listed registries, offline first.')
  assert.equal(campaignNow({ ...base, stage: 'integrating', approved: true })!.card.detail, 'The integrator runs a whole build and the carried tests on the refactored code.')
  // A translation keeps its words.
  assert.equal(campaignNow({ ...base, refactor: false })!.card.title, 'Reading the code base before planning the translation')
  assert.match(campaignNow({ ...base, refactor: false, stage: 'design', approval })!.card.detail, /^Translation starts once you approve the mapping rules, the module layout, the exact-behaviour policy and an unsafe budget of 0 blocks\./u)
})

test('R3-3: the host passes the refactor flag of the adapter to the cards', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'refactor:in-place')
  run.record = { ...run.record, stage: 'integrating' }
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card
  assert.doesNotMatch(`${card.title} ${card.detail}`, /ranslat/u)
  run.detach()
})

// ---- texts for the orchestrator model --------------------------------------------------------------------------------------------

test('R3-1, R3-4, R3-5, R3-6, R3-7, R3-9, R3-10, R3-15, R3-18: what the orchestrator and the person are told', async () => {
  const counts = { verified: 1, total: 3, inFlight: 1, parked: 0, working: 1 }
  const pair = { from: 'JavaScript', to: 'TypeScript' }
  // The reminder of a running campaign ends with what to do now.
  assert.ok(reminderLine({ stage: 'running', pair, counts, decision: null, stop: null, approved: true })!.endsWith('Do not translate, edit or build them yourself. If the person wrote, answer them; then end your turn.'))
  const decided = reminderLine({ stage: 'running', pair, counts, decision: 'Module cart finished: 2 of 2 units verified. Close its task now: tick its open acceptance criteria, then aidlc_task_write with op "close".', stop: null, approved: true })!
  assert.ok(decided.endsWith('Decision needed: Module cart finished: 2 of 2 units verified. Close its task now: tick its open acceptance criteria, then aidlc_task_write with op "close". Do that, then end your turn.'), decided)
  // A stopped campaign: the repair text of the person, then what the model does.
  const stopped = reminderLine({ stage: 'running', pair, counts, decision: null, stop: { code: 'setup', message: 'The target project does not build. Fix the project setup, then check again.' }, approved: true })!
  assert.equal(stopped, 'Campaign (JavaScript to TypeScript) is stopped: The target project does not build. Fix the project setup, then check again. The person fixes this in the AIDLC pane. Do not fix, install or work around it yourself; tell the person in one sentence and end your turn.')

  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  run.record = { ...run.record, stage: 'running' }
  ;(run as unknown as { setHost(patch: unknown): void }).setHost({ stop: { code: 'setup', message: 'The target project does not build' } })
  assert.equal(nextStepOf(run), 'The campaign is stopped: The target project does not build. The person fixes this. Tell the person in one sentence, do nothing else for the campaign and end your turn.')
  ;(run as unknown as { setHost(patch: unknown): void }).setHost({ stop: null })

  // Integration: only the orchestrator reports it, and the steps say so.
  assert.match(INTEGRATE_STEPS, /you yourself call campaign_unit with action "report", outcome "integrated" and the module id, once per module \(an agent cannot make this call\)/u)
  assert.doesNotMatch(INTEGRATE_STEPS, /integrator:/u)
  const regs = newRegistries(r)
  r.campaigns.register(regs)
  const helper = r.host.makeAgent('helper-9', { origin: 'subagent', parentSession: 's1' })
  const unitTool = regs.tools.all.find(t => t.name === 'campaign_unit')!
  await assert.rejects(
    (unitTool.define(helper) as { execute(input: unknown): Promise<string> }).execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }),
    (error: Error) => /Only the orchestrator reports integration\. Say in your report whether the whole build and the tests passed, and end\./u.test(error.message) || /No campaign runs in this session/u.test(error.message),
  )
  await assert.rejects(
    (unitTool.define(r.root) as { execute(input: unknown): Promise<string> }).execute({ action: 'park', unit: 'no/such::unit', note: 'x' }),
    (error: Error) => error.message === 'Not a unit of this campaign: no/such::unit. Leave unit out for your own unit; for a whole module give module, as campaign_status lists it.',
  )
  run.detach()

  // A campaign nobody drives: the model is told what to do, not how to lift the denial.
  const deny = undrivenDeny('camp-1')
  assert.equal(deny, 'Campaign camp-1 is open in this workspace and no session drives it now, so its target files and its folder are not edited. Do not write there another way and do not delete or move anything of that campaign. Tell the person in one sentence that campaign camp-1 must be continued or stopped by them, then go on with other work or end your turn.')
  assert.doesNotMatch(deny, /start campaign|\.cortex/u)

  // The rule lines read as rules.
  const lines = checkedRuleLines(adapterFor('cpp->rust'), 0)
  assert.ok(lines.slice(1, -1).length > 0)
  for (const line of lines.slice(1, -1)) {
    assert.match(line, /^- .+: use .+\. Checked: .+/u, line)
    assert.doesNotMatch(line, / becomes /u, line)
  }

  // Cards: the toolchain title with no tool named, and the not-done card asks nothing.
  const base: NowInput = {
    id: 'camp-x', stage: 'design', pair, approved: true, designFile: null, unsafeBudget: 0, policy: 'exact',
    stop: { code: 'toolchain', message: 'Install it.' }, missingTools: [], counts, block: null, approval: null, refs: [],
    harness: 'test-suite', plannerLive: false, decision: null, runFinished: false, paused: false, at: AT,
  }
  assert.equal(campaignNow(base)!.card.title, 'The target toolchain was not found')
  assert.equal(campaignNow({ ...base, missingTools: ['tsc'] })!.card.title, 'tsc was not found')
  assert.equal(campaignNow({ ...base, missingTools: ['node', 'tsc'] })!.card.title, 'node, tsc were not found')
  const notDone = campaignNow({ ...base, stop: null, stage: 'integrating', doneProblem: 'the whole build of the target fails' })!.card
  assert.equal(notDone.ask, null)
  assert.ok(notDone.detail.endsWith('The orchestrator fixes it.'))
})

test('R3-1, R3-7: the decision reasons name a step the orchestrator has', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  const goal = r.campaigns.goalOf('s1')
  const asked: string[] = []
  const request = goal.requestDecision.bind(goal)
  goal.requestDecision = (...args: Parameters<typeof request>) => { asked.push(args[1]); return request(...args) }
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(asked.length, 1, 'the finished module asked for one decision')
  assert.match(asked[0]!, /^Module mod0 finished: 1 of 1 unit verified\. Close its task now: tick its open acceptance criteria, then aidlc_task_write with op "close"\.$/u)
  run.detach()
})
