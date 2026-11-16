// Hand-off review round 2 (2026-11-15): the host's disposal (R2-02), the waiver read by its code
// (R2-12), carried tests the sandbox or the project fails before any unit (N1), a detected pair
// with no adapter (N3), the files a unit created kept across a restart (N4), the checked rules in
// the role prompts (N5), the shell rule of the guard (N9), the null check on the unit route (N11),
// the unsafe meter and the repair round limit of the block (R2-1), closing periods (R2-9) and the
// texts for the orchestrator model (R2-10).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapterFor } from '../../src/campaign/index.js'
import type { AdapterId } from '../../src/campaign/index.js'
import type { GuardCall, HostTool } from '../../src/host/internal.js'
import { HostRegistries } from '../../src/host/registries.js'
import { RUN_CODE } from '../../src/host/loop/ports.js'
import { SPAWN_EPERM, SUITE_SANDBOX_TEXT, checkedRuleLines, oracleHeldText, reviewPrompt, startRefusedText, suiteFailsText, suiteSandboxProblem, translatePrompt } from '../../src/host/campaign/engine.js'
import type { CampaignRun } from '../../src/host/campaign/engine.js'
import { CARRIED_TESTS_DENY, CampaignHost, DESIGN_PENDING_SHELL_DENY, NO_ADAPTER_WHY, WAIVER_NOTE, isWaiver, shellBuildTools } from '../../src/host/campaign/host.js'
import { INTEGRATE_STEPS, STOP_TITLES, SUITE_SANDBOX_TITLE, campaignNow, reminderLine } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { noEndPeriod } from '../../src/host/campaign/ports.js'
import { HELD_SUFFIX, PAUSED_NEXT, SPAWN_EPERM_PROBLEM, nextStepOf, spawnProblem } from '../../src/host/campaign/tools.js'
import { AT, ROOT, TEST_SIGN, TOOL_EXISTS, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, syntheticPlan } from './helpers.js'
import type { Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})
const EPERM_OUT = { code: 1, stdout: '', stderr: 'node:internal/child_process:420\n    throw new ErrnoException(err, "spawn");\nError: spawn EPERM\n    at ChildProcess.spawn (node:internal/child_process:420:11)\n' }

function newRegistries(r: Rig): HostRegistries {
  return new HostRegistries(r.host.face, {
    mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined,
    providersChanged: () => undefined, logger: { warn: () => undefined },
  })
}

function tool(regs: HostRegistries, name: string, agent: Parameters<HostTool['define']>[0]): { execute(input: unknown): Promise<string> } {
  return regs.tools.all.find(t => t.name === name)!.define(agent) as { execute(input: unknown): Promise<string> }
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
const ledgerPath = (run: CampaignRun): string => `.cortex/aidlc/campaigns/${run.id}/units.jsonl`
const shellCall = (r: Rig, text: string): GuardCall => ({
  name: 'bash', arguments: { command: text }, agent: r.root, governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text, writes: [], reads: [],
}) as unknown as GuardCall

/** A plan of independent body units with no skeleton unit (as js->ts plans are). */
function flatPlan(n: number): ReturnType<typeof syntheticPlan> {
  const plan = syntheticPlan(n)
  const units = plan.units.filter(u => u.kind === 'body').map(u => ({ ...u, deps: [] }))
  const modules = plan.modules.map(m => ({ ...m, units: units.map(u => u.id) }))
  return { ...plan, units, modules } as typeof plan
}

// ---- R2-02: the registration's disposer retires the host ---------------------------------------------------------------

test('R2-02: the disposer retires every run: the unit signal is aborted, no timer waits, the lock is gone and a second host loads as the writer', async () => {
  const waiting: (() => void)[] = []
  const r = rig({ setTimer: fn => { waiting.push(fn); return { id: waiting.length } } })
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const dispose = r.campaigns.register(newRegistries(r))
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await settle(30)
  assert.ok(run.inFlight > 0, 'units are in flight')
  assert.ok(r.files.get(lockPath(run)) !== undefined, 'the run holds the writer lock')
  const signal = (run as unknown as { abort: AbortController }).abort.signal
  // A coalesced rebuild waits on the host's timer.
  ;(r.campaigns as unknown as { changed(session: unknown): void }).changed(r.root.session)
  assert.equal(r.campaigns.timersPending, 1)
  const rebuilds = r.host.rebuilds.length
  const appended = r.host.appended.length

  dispose()
  await r.campaigns.idle()
  assert.equal(r.campaigns.isDisposed, true)
  assert.equal(signal.aborted, true, 'the units in flight are cancelled')
  assert.equal(run.readOnly, true)
  assert.equal(r.campaigns.timersPending, 0, 'no timer of the host waits')
  assert.equal(r.campaigns.campaigns.size, 0)
  assert.equal(r.files.get(lockPath(run)), undefined, 'the writer lock was given back')
  // A timer that had already been handed to the scheduler does nothing when it fires late.
  for (const fire of waiting) fire()
  assert.equal(r.host.rebuilds.length, rebuilds, 'no rebuild after the disposal')
  // Nothing reaches the old host any more.
  const ledger = r.files.get(ledgerPath(run))
  r.campaigns.onEvent(r.root.session, { type: 'user/message', data: { source: { kind: 'goal' }, content: [] } })
  r.campaigns.turnEnded(r.root.session, r.root)
  await r.campaigns.agentCreated(r.root)
  await r.campaigns.refreshViews()
  r.campaigns.agentDisposed(r.root)
  run.pump()
  await settle(10)
  assert.equal(r.campaigns.campaigns.size, 0, 'the disposed host loads nothing')
  assert.equal(r.files.get(ledgerPath(run)), ledger, 'the old run writes nothing more')
  assert.equal(r.host.appended.length, appended, 'no record from the disposed host')
  dispose()

  // The next child's host loads the same campaign and is its one writer.
  r.subagents.respond = defaultResponder
  const next = host2(r)
  await next.agentCreated(r.root, { source: 'resume', governing: undefined })
  await next.idle()
  const loaded = next.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run, 'loaded afresh')
  assert.equal(loaded.readOnly, false, 'the second host is the writer')
  assert.ok(r.files.get(lockPath(run)) !== undefined, 'and holds the lock')
  assert.equal(next.countLedgerWriters(), 1)
  await drain(loaded, 2000)
  loaded.detach()
})

// ---- R2-12: the waiver is read by its code ----------------------------------------------------------------------------

test('R2-12: a finished record is the waiver by its code; a record without a code is read by its note', () => {
  assert.equal(isWaiver({ code: RUN_CODE.waiver, note: 'Reworded later' }), true, 'the code decides, whatever the note says')
  assert.equal(isWaiver({ code: RUN_CODE.trace, note: WAIVER_NOTE }), false, 'another code is no waiver, whatever the note says')
  assert.equal(isWaiver({ note: WAIVER_NOTE }), true, 'an older record with no code is read by its note')
  assert.equal(isWaiver({ note: ` ${WAIVER_NOTE} ` }), true)
  assert.equal(isWaiver({ note: 'The evidence was accepted through a waiver' }), false)
  assert.equal(isWaiver({ note: null }), false)
  assert.equal(isWaiver(null), false)
})

test('R2-12: the finished record of the waiver waives the campaign by its code alone, and no other code does', async () => {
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
  const finished = (note: string, code?: string): void => {
    r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'finished', phase: 'validation', goal: null, note, ...code === undefined ? {} : { code } })
  }
  // The note's words with another code waive nothing.
  finished(WAIVER_NOTE, RUN_CODE.trace)
  await r.campaigns.idle()
  assert.equal(run.waived, false)
  assert.equal(run.stage, 'integrating')
  // The code waives, whatever the note says.
  finished('Closed with the evidence as it is', RUN_CODE.waiver)
  await r.campaigns.idle()
  assert.equal(run.waived, true)
  assert.equal(run.stage, 'done')
})

// ---- N1: carried tests that cannot verify anything stop the campaign before any unit ----------------------------------------

test('N1: suiteSandboxProblem reads a refused child start only when no test passed', () => {
  assert.equal(suiteSandboxProblem({ ok: false, counts: { passed: 0 }, stdout: '', stderr: 'Error: spawn EPERM\n' }), SUITE_SANDBOX_TEXT)
  assert.equal(suiteSandboxProblem({ ok: false, counts: { passed: 0 }, stdout: 'Error: spawn C:\\Program Files\\nodejs\\node.exe EPERM', stderr: '' }), SUITE_SANDBOX_TEXT)
  assert.equal(suiteSandboxProblem({ ok: false, counts: { passed: 0 }, stdout: '', stderr: 'Error: spawnSync node EPERM' }), SUITE_SANDBOX_TEXT)
  assert.equal(suiteSandboxProblem({ ok: false, counts: { passed: 3 }, stdout: '', stderr: 'Error: spawn EPERM' }), null, 'one test that spawns a child is that test')
  assert.equal(suiteSandboxProblem({ ok: true, counts: { passed: 0 }, stdout: '', stderr: 'Error: spawn EPERM' }), null)
  assert.equal(suiteSandboxProblem({ ok: false, counts: { passed: 0 }, stdout: '', stderr: 'respawn EPERMISSION' }), null)
  assert.ok(SUITE_SANDBOX_TEXT.length <= 400, 'fits a stop message')
  assert.match(SUITE_SANDBOX_TEXT, /No test ran, so no unit is translated, checked or parked for it\./u)
  assert.equal(SPAWN_EPERM.test('Error: spawn EPERM'), true)
  assert.equal(spawnProblem('Error: spawn EPERM\n'), SPAWN_EPERM_PROBLEM, 'the message with no program in it')
  assert.equal(spawnProblem('', 'Error: spawn C:\\Users\\Jane Doe\\node.exe EPERM'), SPAWN_EPERM_PROBLEM)
  assert.equal(spawnProblem('all good'), null)
})

test('N1: a baseline the sandbox refused is not stored: no role agent starts, nothing parks; Check again after a passing run claims the units', async () => {
  let refused = true
  const r = rig({ toolchain: { tests: () => (refused ? EPERM_OUT : null) } })
  const run = await runningCampaign(r, flatPlan(2))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.hostFields.stop?.code, 'baseline')
  assert.equal(run.hostFields.stop?.message, SUITE_SANDBOX_TEXT)
  assert.equal(run.needsBaseline(), true, 'the baseline was not stored')
  assert.equal(r.subagents.specs.length, 0, 'no role agent started')
  for (const unit of run.plan!.units) assert.equal(run.stateOf(unit.id), 'queued', `${unit.id} is neither claimed nor parked`)
  // The card: the reason, under its own title.
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(shown.now!.card.kind, 'problem')
  assert.equal(shown.now!.card.title, SUITE_SANDBOX_TITLE)
  // Another pump does not measure again by itself.
  run.pump()
  await drain(run, 500)
  assert.equal(r.subagents.specs.length, 0)

  // The person fixed the test command: Check again measures, then the units are claimed.
  refused = false
  assert.equal(await run.retryBaseline(), null)
  await drain(run, 3000)
  assert.equal(run.needsBaseline(), false)
  assert.equal(run.hostFields.stop, null)
  assert.ok(r.subagents.specs.some(s => s.label.startsWith('Translator')), 'units are claimed')
  for (const unit of run.plan!.units) assert.equal(run.stateOf(unit.id), 'verified')
  run.detach()
})

test('N1: carried tests that fail on the untranslated code stop the campaign with the count; no unit is claimed', async () => {
  let failing = true
  const r = rig({ toolchain: { tests: () => (failing ? { code: 1, stdout: '# pass 5\n# fail 2\n' } : null) } })
  const run = await runningCampaign(r, flatPlan(1))
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.hostFields.stop?.code, 'baseline')
  assert.equal(run.hostFields.stop?.message, 'The carried tests already fail on the untranslated code (2 of 7). No unit can be verified until they pass, so no unit is translated. Fix them, then check again.')
  assert.equal(run.hostFields.stop?.message, suiteFailsText({ passed: 5, failed: 2 }))
  assert.equal(run.needsBaseline(), true)
  assert.equal(r.subagents.specs.length, 0)
  assert.ok(!r.host.cards.some(c => c.text.includes('already fail on the untranslated code')), 'the stop card replaces the transcript card')
  // Still failing: Check again says so and claims nothing.
  assert.equal(await run.retryBaseline(), suiteFailsText({ passed: 5, failed: 2 }))
  assert.equal(r.subagents.specs.length, 0)
  failing = false
  assert.equal(await run.retryBaseline(), null)
  await drain(run, 3000)
  assert.equal(run.stateOf(run.plan!.units[0]!.id), 'verified')
  run.detach()
})

test('N1: a unit check the sandbox refused stops the campaign (no attempt, no park), and campaign_run "test" returns the same problem', async () => {
  let runs = 0
  const r = rig({ toolchain: { tests: () => (++runs === 1 ? null : EPERM_OUT) } })
  const regs = newRegistries(r)
  r.campaigns.register(regs)
  const run = await runningCampaign(r, flatPlan(1))
  const unit = run.plan!.units[0]!
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.needsBaseline(), false, 'the baseline passed')
  assert.equal(run.hostFields.stop?.code, 'setup')
  assert.equal(run.hostFields.stop?.message, SUITE_SANDBOX_TEXT)
  assert.notEqual(run.stateOf(unit.id), 'parked')
  assert.equal(run.budgets.get(unit.id)?.eqFailures ?? 0, 0, 'no equivalence attempt was spent')
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(shown.now!.card.title, SUITE_SANDBOX_TITLE)
  assert.notEqual(shown.now!.card.title, STOP_TITLES.setup)
  // The tool: the same problem, and what to do about it.
  const answer = JSON.parse(await tool(regs, 'campaign_run', r.root).execute({ command: 'test' })) as { ok: boolean; problem: string; setup?: string }
  assert.equal(answer.ok, false)
  assert.equal(answer.problem, SUITE_SANDBOX_TEXT)
  assert.match(answer.setup ?? '', /not your code/u)
  run.detach()
})

// ---- N3: a detected pair with no adapter ---------------------------------------------------------------------------------

test('N3: a detected pair with no adapter draws one card, records the detection as stopped and starts the ordinary run', async () => {
  const started: string[] = []
  const r = rig({ ordinary: async (agent, why) => { started.push(why); r.host.face.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'planning', goal: null, note: why }); return true } })
  const detect = detectFor({ from: 'Java', to: 'Kotlin' })
  assert.equal(await r.campaigns.startFromDetect(r.root, detect, false), null)
  await r.campaigns.idle()
  const cards = r.host.cards.filter(c => c.text.startsWith('No campaign adapter covers'))
  assert.equal(cards.length, 1)
  assert.equal(cards[0]!.text, 'No campaign adapter covers Java to Kotlin yet; the work runs as ordinary tasks.')
  const detects = r.host.appended.filter(a => a.type === 'plugin:aidlc/detect').map(a => a.data as { stopped: boolean; pair: unknown })
  assert.equal(detects.length, 1)
  assert.equal(detects[0]!.stopped, true, 'the loop never reads it as a campaign about to start')
  assert.deepEqual(started, [NO_ADAPTER_WHY])
  const runs = r.host.appended.filter(a => a.type === 'plugin:aidlc/run').map(a => a.data as { kind: string; state: string })
  assert.deepEqual(runs.map(x => `${x.kind}:${x.state}`), ['general:running'])
  assert.equal(r.campaigns.campaigns.size, 0)

  // A detection somebody else already wrote unstopped is stopped too.
  const other = rig({ ordinary: async () => true })
  assert.equal(await other.campaigns.startFromDetect(other.root, detect, true), null)
  await other.campaigns.idle()
  const written = other.host.appended.filter(a => a.type === 'plugin:aidlc/detect').map(a => a.data as { stopped: boolean })
  assert.deepEqual(written.map(d => d.stopped), [true])
  assert.equal(other.host.cards.filter(c => c.text.startsWith('No campaign adapter covers')).length, 1)
})

// ---- N4: the files a unit created are known after a restart ---------------------------------------------------------------

test('N4: after a restart mid-unit a parked js->ts unit still has its unproven twin removed; a file the person had is never removed', async () => {
  const r = rig()
  r.subagents.respond = spec => (spec.label.startsWith('Translator: ') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  const plan = syntheticPlan(1, 2)
  const units = plan.units.filter(u => u.kind === 'body').map(u => ({ ...u, deps: [] }))
  const modules = plan.modules.map(m => ({ ...m, units: units.filter(u => u.module === m.id).map(u => u.id) }))
  const run = await runningCampaign(r, { ...plan, units, modules } as typeof plan)
  const [first, second] = run.plan!.units as [typeof units[number], typeof units[number]]
  const made = run.targetsOf(first)[0]!
  const had = run.targetsOf(second)[0]!
  assert.match(made, /\.ts$/u)
  // The person already had the second unit's TypeScript file.
  r.files.set(had, 'export const mine = 1\n')
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  await settle(60)
  assert.ok(r.files.get(made) !== undefined, 'the translator wrote the twin')
  const stored = JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/integrity.json`)!) as { created?: Record<string, string[]> }
  assert.deepEqual(stored.created?.[first.id], [made], 'the created file is on disk with the baseline')
  assert.deepEqual(stored.created?.[second.id], [], 'a file that was there is not listed')

  // The process restarts mid-unit: the twin is already there when the campaign is loaded again.
  run.detach()
  await run.flushed()
  r.campaigns.campaigns.delete('s1')
  r.files.files.delete(r.files.rel(lockPath(run)))
  const next = host2(r)
  await next.agentCreated(r.root, { source: 'resume', governing: undefined })
  await next.idle()
  const loaded = next.campaigns.get('s1')!
  assert.ok(loaded !== undefined && loaded !== run)
  loaded.pause()
  await settle(20)
  assert.equal(await loaded.park(first.id, 'Needs a person: the unit reads a global.', 'orchestrator'), true)
  assert.equal(r.files.get(made), undefined, 'no unproven twin stays beside the JavaScript')
  assert.equal(await loaded.park(second.id, 'Needs a person: the unit reads a global.', 'orchestrator'), true)
  assert.ok(r.files.get(had) !== undefined, 'the file the person had is still there')
  loaded.detach()
})

// ---- N5: the role prompts name the rules the static check fails a unit on -------------------------------------------------

test('N5: the translator and reviewer prompts of each pair name every grep rule, the unsafe rule and the design file', async () => {
  for (const id of ['cpp->rust', 'js->ts', 'py->go'] as AdapterId[]) {
    const r = rig()
    const run = await runningCampaign(r, syntheticPlan(1), id as 'js->ts')
    run.record = { ...run.record, design: { ...run.record.design, file: `${run.relDir}/design.md` } }
    const unit = run.plan!.units.find(u => u.kind === 'body')!
    const adapter = adapterFor(id)
    const rules = adapter.mappingDefaults.filter(rule => rule.check.kind === 'grep' && rule.check.pattern !== null)
    assert.ok(rules.length > 0, `${id} has grep rules`)
    const translate = translatePrompt(run, unit, { attempt: 1, round: 1, escalated: false, diagnostics: [], mismatch: null, findings: [] }, null)
    const review = reviewPrompt(run, unit)
    for (const prompt of [translate, review]) {
      assert.ok(prompt.includes('Rules the engine checks in your target files; a new hit fails the unit:'), id)
      for (const rule of rules) assert.ok(prompt.includes(`- ${rule.source}: use ${rule.target}. Checked: ${rule.check.description}`), `${id}: ${rule.id}`)
      assert.ok(prompt.includes(adapter.unsafeRule), `${id}: the unsafe rule`)
      assert.ok(prompt.includes(`Design: ${run.relDir}/design.md`), `${id}: the design file`)
    }
    assert.deepEqual(checkedRuleLines(adapter, 2).at(-1), `- At most 2 unsafe blocks per unit. ${adapter.unsafeRule}`)
    // N10 g: nothing forwards.
    const skeleton = run.plan!.units.find(u => u.kind === 'skeleton')!
    const fill = translatePrompt(run, skeleton, { attempt: 1, round: 1, escalated: false, diagnostics: [], mismatch: null, findings: [] }, null)
    assert.match(fill, /bodies left as stubs that fail when called/u)
    assert.doesNotMatch(`${fill} ${translate} ${review}`, /forwarding/u)
    run.detach()
  }
})

// ---- N9: the shell rule ---------------------------------------------------------------------------------------------------

test('N9: a search for a tool name or a quoted message starts no tool; a tool behind a shell wrapper or a flag does', async () => {
  for (const text of [
    'grep -rn "cargo" .', 'Select-String "tsc" package.json', 'git commit -m "go live"', "rg 'npm install' docs", 'echo "pip install x"', 'findstr /s "cargo build" *.md',
    'cargo --version', 'go version', 'go env', 'go env GOPATH', 'npm -v', 'rustc -V', 'tsc --help', 'cargo help build', 'npm help install', 'python -m pip --version', 'bash -c "git status"', 'cmd /c dir',
  ]) assert.deepEqual(shellBuildTools(text), [], text)
  const starts: [string, string[]][] = [
    ['cmd /c npm install', ['npm']], ['cmd.exe /d /c npm install', ['npm']], ['pwsh -Command npm install', ['npm']], ['powershell -NoProfile -ExecutionPolicy Bypass -Command npm install', ['npm']],
    ['bash -lc cargo build', ['cargo']], ['bash -c "cargo build"', ['cargo']], ['bash -lc "cd rust && cargo test"', ['cargo']], ['cmd /c "npm install"', ['npm']], ['cmd /k "pnpm i"', ['pnpm']],
    ['powershell -Command "& { npm install }"', ['npm']], ['sh -c \'pip install x\'', ['pip']], ['zsh -c "go build ./..."', ['go']],
    ['cargo -v build', ['cargo']], ['pip -v install x', ['pip']], ['npm -v install', ['npm']], ['cargo build --help', ['cargo']], ['go version && go build', ['go']],
    ['grep -rn "cargo" . && cargo build', ['cargo']], ['powershell "npm install"', ['npm']], ['iex "pip install x"', ['pip']], ['Start-Process npm -ArgumentList install', ['npm']], ['wsl cargo build', ['cargo']], ['bash -c "grep \'cargo\' x; npm ci"', ['npm']],
  ]
  for (const [text, tools] of starts) assert.deepEqual(shellBuildTools(text), tools, text)

  // Through the guard, before the design approval.
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const open = r.campaigns.campaigns.get('s1')!
  assert.equal(open.approved, false)
  for (const text of ['grep -rn "cargo" .', 'Select-String "tsc" package.json', 'git commit -m "go live"']) assert.equal(r.campaigns.guard(shellCall(r, text)), undefined, text)
  for (const text of ['cmd /c npm install', 'pwsh -Command npm install', 'bash -lc cargo build', 'cargo -v build', 'pip -v install x']) assert.deepEqual(r.campaigns.guard(shellCall(r, text)), { deny: DESIGN_PENDING_SHELL_DENY }, text)
  open.detach()
})

// ---- N11: the null check on the unit route ---------------------------------------------------------------------------------

test('N11: the unit route answers with the null check the engine stored', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await run.startUnits(r.root)
  await drain(run, 3000)
  const unit = run.plan!.units.find(u => u.kind === 'body')!
  assert.equal(run.stateOf(unit.id), 'verified')
  assert.equal(run.evidence.get(unit.id)?.nullCheck, 'ran')
  const answer = r.campaigns.unitRoute({ request: new Request('http://x'), url: new URL(`http://127.0.0.1/api/aidlc/campaign/unit?session=s1&id=${unit.id}`), method: 'GET', agent: r.root, body: {} })
  const body = await answer.json() as { null_check?: string; id?: string }
  assert.equal(body.null_check, 'ran')
  run.detach()
})

// ---- R2-1: the unsafe meter and the repair round limit ----------------------------------------------------------------------

test('R2-1: the block carries the worst done unit, the units over the limit and the repair round limit; null while nothing was measured', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'cpp->rust', { unsafeBudget: 2 })
  const before = run.campaignBlock()!
  assert.equal(before.unsafe.used, null)
  assert.equal(before.unsafe.worst, null, 'not measured yet')
  assert.equal(before.unsafe.over, null)
  assert.equal(before.repair_rounds, 6)
  run.detach()

  const m = rig()
  const measured = await runningCampaign(m, syntheticPlan(2), 'cpp->rust', { unsafeBudget: 2 })
  const target = measured.targetsOf(measured.unit('src/mod0::f0')!)[0]!
  const write = m.subagents.writeTargets!
  m.subagents.writeTargets = (spec, n) => {
    write(spec, n)
    if (spec.label === 'Translator: src/mod0::f1') m.files.set(target, `${m.files.get(target) ?? ''}\n// SAFETY: the pointer is checked above.\nunsafe { core::hint::unreachable_unchecked() }\n`)
  }
  await measured.startUnits(m.root)
  await drain(measured, 4000)
  assert.equal(measured.stateOf('src/mod0::f1'), 'verified')
  const block = measured.campaignBlock()!
  assert.equal(block.unsafe.budget, 2)
  assert.equal(block.unsafe.worst, 1, 'the highest count of one done unit')
  assert.equal(block.unsafe.over, 0)
  assert.equal(block.repair_rounds, 6)
  measured.detach()
})

// ---- R2-9, R2-10: periods and the texts for the model ------------------------------------------------------------------------

test('R2-9: a message that ends in a period is embedded without a doubled period', () => {
  assert.equal(noEndPeriod('The build failed.'), 'The build failed')
  assert.equal(noEndPeriod('The build failed. \n'), 'The build failed')
  assert.equal(noEndPeriod('no period'), 'no period')
  assert.equal(noEndPeriod(''), '')
  for (const text of [
    startRefusedText('Translator', 'UNSUPPORTED_SCHEMA', 'The schema is not supported.'),
    oracleHeldText('test/a.test.js changed.'),
    reminderLine({ stage: 'integrating', pair: { from: 'C++', to: 'Rust' }, counts: { verified: 1, total: 1, inFlight: 0, parked: 0, working: 0 }, decision: null, stop: null, approved: true, doneProblem: 'the whole build of the target fails.' })!,
  ]) assert.doesNotMatch(text, /\.\.|\. \./u, text)
})

test('R2-10: the texts for the orchestrator name the tools, say what a paused or held campaign needs and never ask it to wait for the engine', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  run.record = { ...run.record, stage: 'running' }
  run.pause()
  assert.equal(run.stage === 'paused' || run.isPaused, true)
  if (run.stage === 'paused') assert.equal(nextStepOf(run), PAUSED_NEXT)
  assert.equal(PAUSED_NEXT, 'The campaign is paused; the person resumes it. Do nothing for it and end your turn.')
  run.record = { ...run.record, stage: 'integrating' }
  const next = nextStepOf(run)
  assert.ok(next.endsWith(INTEGRATE_STEPS), next)
  for (const word of ['An agent you start may run these two', 'you yourself call campaign_unit', '(an agent cannot make this call)', 'campaign_build', 'campaign_run', 'campaign_unit', 'outcome "integrated"', 'close the module tasks and the plan']) assert.ok(INTEGRATE_STEPS.includes(word), word)
  const line = reminderLine({ stage: 'integrating', pair: { from: 'JavaScript', to: 'TypeScript' }, counts: { verified: 1, total: 1, inFlight: 0, parked: 0, working: 0 }, decision: null, stop: null, approved: true })!
  assert.ok(line.endsWith(INTEGRATE_STEPS), line)
  assert.equal(HELD_SUFFIX, ' Do not retry and do not work around it; tell the person in one sentence and end your turn.')
  assert.match(CARRIED_TESTS_DENY, /Do not change them and do not ask the person/u)
  run.detach()

  // A held campaign refuses a build with the reason and what the model does about it.
  const held = rig()
  const regs = newRegistries(held)
  held.campaigns.register(regs)
  const stopped = await runningCampaign(held, syntheticPlan(1))
  stopped.record = { ...stopped.record, stage: 'running' }
  ;(stopped as unknown as { setHost(patch: unknown): void }).setHost({ stop: { code: 'integrity', message: 'The approved checks changed.' } })
  assert.equal(stopped.held, true)
  await assert.rejects(tool(regs, 'campaign_build', held.root).execute({}), (error: Error) => error.message === `The approved checks changed.${HELD_SUFFIX}`)
  await assert.rejects(tool(regs, 'campaign_run', held.root).execute({ command: 'test' }), (error: Error) => error.message.endsWith(HELD_SUFFIX))
  const unitTool = regs.tools.all.find(t => t.name === 'campaign_unit')!.define(held.root) as { description: string }
  assert.match(unitTool.description, /it is not translated: it stays as it is and is listed with its reason/u)
  assert.doesNotMatch(unitTool.description, /bridge/u)
  stopped.detach()
})

test('N1 card input: the sandbox stop keeps its own title under either stop code', () => {
  const base: NowInput = {
    id: 'camp-1', stage: 'running', pair: { from: 'JavaScript', to: 'TypeScript' }, approved: true, designFile: null, unsafeBudget: 0, policy: 'exact',
    stop: null, missingTools: [], counts: { verified: 0, total: 2, inFlight: 0, parked: 0, working: 0 }, block: null, approval: null, refs: [],
    harness: 'test-suite', plannerLive: false, decision: null, runFinished: false, paused: false, at: AT,
  }
  for (const code of ['baseline', 'setup'] as const) {
    const card = campaignNow({ ...base, stop: { code, message: SUITE_SANDBOX_TEXT } })!.card
    assert.equal(card.kind, 'problem')
    assert.equal(card.title, SUITE_SANDBOX_TITLE)
    assert.equal(card.detail, SUITE_SANDBOX_TEXT)
  }
})
