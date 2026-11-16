// Hand-off review round 1 (2026-11-15): the harness environment (H3-2), the role deadline (H3-3),
// host faults that are no unit's failed work (H3-5), the shell rule of the campaign guard (H3-6),
// the bridge and waived wording of the cards (H3-7, H5-3, H5-4, H6-5, H6-6), temp files and copies
// that never go through a planted link (H4-4), the resolver's environment (H4-13), the digest of
// the approval terms (H3-13, H4-7) and the null check in the unit evidence (H3-14).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HARNESS_BASE_ENV, nodeFs } from '../../src/campaign/index.js'
import type { GuardCall } from '../../src/host/internal.js'
import { campaignApprovalId } from '../../src/host/campaign/approval.js'
import { HOST_FAULT_LIMIT, ROLE_DEADLINE_MS, termsDigest } from '../../src/host/campaign/engine.js'
import type { CampaignRun } from '../../src/host/campaign/engine.js'
import { BUSY_RETRIES, copyInside, nodeCampaignFiles, retryBusy, writeInside } from '../../src/host/campaign/files.js'
import type { CampaignFiles } from '../../src/host/campaign/files.js'
import { CAMPAIGN_FOLDER_DENY, CARRIED_TESTS_DENY, DESIGN_PENDING_DENY, DESIGN_PENDING_SHELL_DENY, ENGINE_OWNED_DENY, OFFLINE_SHELL_DENY, RUNNER_CONFIG_DENY, SOURCE_FROZEN_DENY, shellBuildTools } from '../../src/host/campaign/host.js'
import { HOST_FAULT_TITLE, SLOT_STARVED_DETAIL, STOP_TITLES, campaignNow } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { SUBAGENT_POOL } from '../../src/host/campaign/failures.js'
import { ConfinedRunner } from '../../src/host/campaign/spawn.js'
import { toolHarnessArgv, harnessEnv } from '../../src/host/campaign/tools.js'
import { AT, MemoryFiles, ROOT, defaultResponder, detectFor, drain, fakeSpawner, inner, rig, runningCampaign, settle, syntheticPlan } from './helpers.js'
import type { Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})
const BASE_NAMES = ['NO_COLOR', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONUTF8'] as const

/** One decision round of the round driver, when one is due (a park asks for one before the engine claims again). */
async function turn(r: Rig, run: CampaignRun): Promise<void> {
  await drain(run, 3000)
  r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
  await drain(run, 3000)
}

const shellCall = (r: Rig, text: string, agentId = 's1'): GuardCall => ({
  name: 'bash', arguments: { command: text }, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text, writes: [], reads: [],
}) as unknown as GuardCall

// ---- H3-2: the harness environment -----------------------------------------------------------------------------------------

test('H3-2: every harness run of the engine and of campaign_run has the UTF-8 and no-bytecode environment, and Python runs with -B', async () => {
  assert.deepEqual({ ...HARNESS_BASE_ENV }, { NO_COLOR: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  const harnessRuns = r.kit.spawner.requests.filter(req => inner(req.argv).some(a => /\/harness\/[^/]+\/(?:source|target)\.py$/u.test(a.replace(/\\/gu, '/'))))
  assert.ok(harnessRuns.length >= 2, 'the engine ran the source and the target harness')
  for (const req of harnessRuns) {
    for (const name of BASE_NAMES) assert.equal(req.env[name], HARNESS_BASE_ENV[name], `${name} in the engine run`)
    const argv = inner(req.argv)
    assert.ok(argv[0]!.replace(/\\/gu, '/').endsWith('python.exe'), argv.join(' '))
    assert.equal(argv[1], '-B')
  }
  // campaign_run "harness": the same environment and the same interpreter rule.
  const file = `${run.relDir}/harness/u1/source.py`
  const env = harnessEnv(run, file)
  for (const name of BASE_NAMES) assert.equal(env[name], HARNESS_BASE_ENV[name], `${name} in the campaign_run environment`)
  assert.ok(typeof env.CORTEX_HARNESS_OUT === 'string' && env.CORTEX_HARNESS_OUT !== '', 'the output folder of the unit is still there')
  assert.deepEqual(toolHarnessArgv(run, file, ['in.jsonl']), ['python', '-B', file, 'in.jsonl'])
  assert.deepEqual(toolHarnessArgv(run, `${run.relDir}/harness/u1/source.mjs`, []), ['node', `${run.relDir}/harness/u1/source.mjs`])
  run.detach()
})

test('H3-2: a Python harness that prints a character outside the Basic Multilingual Plane writes it with the harness environment', t => {
  const probe = spawnSync('python', ['-B', '-c', 'print(1)'], { encoding: 'utf8', timeout: 20_000 })
  if (probe.error !== undefined || probe.status !== 0) { t.skip('no python on this computer'); return }
  // The console code page stands for the live failure (cp1252 on Windows); the harness environment overrides it.
  const env = { ...process.env, PYTHONIOENCODING: 'cp1252', PYTHONUTF8: '0', ...HARNESS_BASE_ENV }
  const out = spawnSync('python', ['-B', '-c', 'import json; print(json.dumps("\\U0001d11e", ensure_ascii=False))'], { env, timeout: 20_000 })
  assert.equal(out.status, 0, out.stderr.toString('utf8'))
  assert.equal(JSON.parse(out.stdout.toString('utf8')), '\u{1d11e}')
})

// ---- H3-3: the role deadline -----------------------------------------------------------------------------------------------

test('H3-3: a role agent that never finishes is disposed at its deadline; the attempt counts and the third parks the unit, other units go on', async () => {
  assert.equal(ROLE_DEADLINE_MS['campaign-test-author'], 20 * 60_000)
  assert.equal(ROLE_DEADLINE_MS['campaign-translator'], 20 * 60_000)
  assert.equal(ROLE_DEADLINE_MS['campaign-verifier'], 10 * 60_000)
  assert.equal(ROLE_DEADLINE_MS['campaign-reviewer'], 10 * 60_000)
  const pending: { fn: () => void; ms: number; live: boolean }[] = []
  const deadline = (fn: () => void, ms: number): (() => void) => {
    const entry = { fn, ms, live: true }
    pending.push(entry)
    return () => { entry.live = false }
  }
  const r = rig({ respond: (spec, n) => (spec.label === 'Translator: src/mod0::f0' ? new Promise<never>(() => undefined) : defaultResponder(spec, n)) })
  // Two modules with one unit each: the units share no target file, so the second never waits for the first.
  const run = await runningCampaign(r, syntheticPlan(1, 2), 'js->ts', {}, { deadline })
  await run.startUnits(r.root)
  const translators = (): number => r.subagents.specs.filter(s => s.label === 'Translator: src/mod0::f0').length
  for (let attempt = 1; attempt <= 3; attempt++) {
    // The round driver admits a decision round that is due (a settled module asks for one), so the engine claims again.
    for (let i = 0; i < 2000 && translators() < attempt; i++) {
      await settle(2)
      r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
    }
    assert.equal(translators(), attempt, `translator ${String(attempt)} started: ${run.stateOf('src/mod0::f0')} (${run.fold!.units.get('src/mod0::f0')?.note ?? ''})`)
    await settle(20)
    // The newest live translator deadline is the one of the agent that hangs.
    const entry = pending.filter(p => p.live && p.ms === ROLE_DEADLINE_MS['campaign-translator']).at(-1)
    assert.ok(entry !== undefined, 'the hanging translator has a deadline')
    entry.live = false
    entry.fn()
    await settle(20)
  }
  for (let i = 0; i < 10 && run.stateOf('src/mod0::f0') !== 'parked'; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(run.fold!.units.get('src/mod0::f0')!.note ?? '', /Translator did not finish within 20 minutes/u)
  for (let i = 0; i < 10 && run.stateOf('src/mod1::f0') !== 'verified'; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod1::f0'), 'verified', 'the other unit went on')
  assert.equal(r.subagents.disposed.length, 3, 'each overdue agent was disposed')
  const ends = (r.host.records('plugin:aidlc/agent') as { op: string; outcome?: string }[]).filter(x => x.op === 'end' && x.outcome === 'failed')
  assert.equal(ends.length, 3, 'each overdue agent has its end record')
  assert.equal(run.workers.size, 0)
  assert.ok(pending.every(p => !p.live), 'a finished role agent cancels its deadline')
  run.detach()
})

// ---- H3-5: host faults ----------------------------------------------------------------------------------------------------

test('H3-5: a busy file is waited out by the file helpers; another error is thrown on at once', async () => {
  const busy = (code: string): Error => Object.assign(new Error(`${code}: resource busy or locked`), { code })
  const waits: number[] = []
  const wait = async (ms: number): Promise<void> => { waits.push(ms) }
  let calls = 0
  assert.equal(await retryBusy(async () => { if (++calls <= 2) throw busy(calls === 1 ? 'EBUSY' : 'ENOTEMPTY'); return 'done' }, wait), 'done')
  assert.deepEqual(waits, [100, 200])
  calls = 0
  await assert.rejects(retryBusy(async () => { calls++; throw busy('EPERM') }, wait), /EPERM/u)
  assert.equal(calls, BUSY_RETRIES + 1, 'the first try and every retry')
  calls = 0
  await assert.rejects(retryBusy(async () => { calls++; throw busy('ENOSPC') }, wait), /ENOSPC/u)
  assert.equal(calls, 1, 'not a busy file: no retry')
  // Through the helpers: a copy and a rename that are busy once work at the second try.
  const files = new MemoryFiles({ 'src/a.js': 'a' })
  let copies = 0
  const copy = files.copy.bind(files)
  files.copy = async (from, to) => { if (++copies === 1) throw busy('EBUSY'); await copy(from, to) }
  await copyInside(files, ROOT, join(ROOT, 'src/a.js'), join(ROOT, '.cortex/aidlc/cache/js-ts/tree/src/a.js'))
  assert.equal(files.get('.cortex/aidlc/cache/js-ts/tree/src/a.js'), 'a')
  let renames = 0
  const rename = files.fs.rename.bind(files.fs)
  ;(files.fs as { rename: typeof rename }).rename = async (from, to) => { if (++renames === 1) throw busy('EPERM'); await rename(from, to) }
  await writeInside(files, ROOT, 'out/x.txt', 'ok')
  assert.equal(files.get('out/x.txt'), 'ok')
  assert.equal(renames, 2)
})

test('H3-5: a host file error that stays is no failed work: the campaign stops with one card, nothing is parked and no test author is told', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  // The inputs file of every harness run cannot be written (not a busy file, so no retry waits).
  const rename = r.files.fs.rename.bind(r.files.fs)
  let broken = true
  ;(r.files.fs as { rename: typeof rename }).rename = async (from, to) => {
    if (broken && to.replace(/\\/gu, '/').includes('/.cortex/aidlc/cache/harness/')) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' })
    await rename(from, to)
  }
  await run.startUnits(r.root)
  for (let i = 0; i < 40 && run.hostFields.stop === null; i++) await turn(r, run)
  assert.equal(run.hostFields.stop?.code, 'setup')
  assert.match(run.hostFields.stop?.message ?? '', /^Cortex could not finish a step for src\/mod0::f0: .*EIO.*No unit is parked for it\. Check again once the cause is gone\.$/u)
  assert.notEqual(run.stateOf('src/mod0::f0'), 'parked')
  assert.equal(run.counts().parked, 0)
  // The card names the fault as what it is, with Check again; it never says the target project does not build.
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card
  assert.equal(card.kind, 'problem')
  assert.equal(card.title, HOST_FAULT_TITLE)
  assert.notEqual(card.title, STOP_TITLES.setup)
  assert.deepEqual(card.actions.map(a => a.label), ['Check again'])
  assert.equal(run.captureRefusals.size, 0, 'the fault is never quoted to a test author')
  assert.equal(r.subagents.specs.filter(s => s.label === 'Test author: src/mod0::f0').length, HOST_FAULT_LIMIT, 'two faults are waited out, the third stops')
  const prompts = r.subagents.specs.map(s => s.request.prompt[0]!.text).join('\n')
  assert.doesNotMatch(prompts, /EIO/u)
  // Check again once the cause is gone: the unit is translated.
  broken = false
  assert.equal(await run.retryStop(), true)
  for (let i = 0; i < 20 && run.stateOf('src/mod0::f0') !== 'verified'; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  run.detach()
})

// ---- H3-6: the shell rule ---------------------------------------------------------------------------------------------------

test('H3-6: the build and package tools a shell text starts are found as command words; a question about the tool is none', () => {
  assert.deepEqual(shellBuildTools('cargo build --release'), ['cargo'])
  assert.deepEqual(shellBuildTools('cd rust && cargo test; npm install'), ['cargo', 'npm'])
  assert.deepEqual(shellBuildTools('ls | npx tsc -p .'), ['npx'])
  assert.deepEqual(shellBuildTools('CARGO_HOME=x RUSTFLAGS=-D cargo check'), ['cargo'])
  assert.deepEqual(shellBuildTools('C:\\tools\\go\\bin\\go.exe build ./...'), ['go'])
  assert.deepEqual(shellBuildTools('python -m pip install requests'), ['pip'])
  assert.deepEqual(shellBuildTools('bash -c "pnpm install --frozen-lockfile"'), ['pnpm'])
  assert.deepEqual(shellBuildTools('corepack yarn add left-pad'), ['yarn'])
  assert.deepEqual(shellBuildTools('uv pip install x\ntsc --noEmit'), ['uv', 'tsc'])
  for (const text of ['git status', 'cargo --version', 'go version', 'go env', 'npm -v', 'rustc -V', 'tsc --help', 'echo cargo build', 'ls cargo', 'grep -r npm .', 'cat go.mod', 'node scripts/gopher.js']) {
    assert.deepEqual(shellBuildTools(text), [], text)
  }
})

test('H3-6: before the design approval no build or package tool starts in a shell; after an allow-listed approval it may; offline only refuses the package tools', async () => {
  const r = rig({ answer: versions })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const open = r.campaigns.campaigns.get('s1')!
  assert.equal(open.stage, 'design')
  assert.equal(open.approved, false)
  // The root agent and a general helper of it, before the approval.
  // R3-12 (d): a shell call is no write, so the denial speaks of builds and installs.
  assert.deepEqual(r.campaigns.guard(shellCall(r, 'cargo build')), { deny: DESIGN_PENDING_SHELL_DENY })
  assert.deepEqual(r.campaigns.guard(shellCall(r, 'cd app && npm install', 'helper-1')), { deny: DESIGN_PENDING_SHELL_DENY })
  assert.deepEqual(r.campaigns.guard(shellCall(r, 'npx tsc -p .')), { deny: DESIGN_PENDING_SHELL_DENY })
  assert.match(DESIGN_PENDING_SHELL_DENY, /no build or package tool runs before the approval/u)
  assert.match(DESIGN_PENDING_SHELL_DENY, /Do not build, test or install anything yourself; end your turn\.$/u)
  assert.doesNotMatch(DESIGN_PENDING_SHELL_DENY, /written/u)
  for (const text of ['git status', 'cargo --version', 'ls -la', 'cat package.json']) assert.equal(r.campaigns.guard(shellCall(r, text)), undefined, text)
  open.detach()

  // Approved with the listed registries: the shell is not this rule's business.
  const listed = rig()
  const allowed = await runningCampaign(listed, syntheticPlan(1), 'cpp->rust')
  assert.equal(allowed.approved, true)
  assert.equal(listed.campaigns.guard(shellCall(listed, 'cargo build')), undefined)
  assert.equal(listed.campaigns.guard(shellCall(listed, 'npm install')), undefined)
  allowed.detach()

  // Approved with offline only: the tools that can download are refused, with the campaign tools named.
  const offline = rig()
  const narrowed = await runningCampaign(offline, syntheticPlan(1), 'js->ts', { design: { approved: true, approvedAt: AT, network: 'offline-only', file: null } })
  assert.equal(narrowed.record.design.network, 'offline-only')
  assert.deepEqual(offline.campaigns.guard(shellCall(offline, 'npm install')), { deny: OFFLINE_SHELL_DENY })
  assert.deepEqual(offline.campaigns.guard(shellCall(offline, 'cargo build', 'helper-2')), { deny: OFFLINE_SHELL_DENY })
  assert.match(OFFLINE_SHELL_DENY, /campaign_build and campaign_run/u)
  assert.equal(offline.campaigns.guard(shellCall(offline, 'tsc --noEmit')), undefined, 'a compiler that downloads nothing')
  for (const text of ['git status', 'cargo --version', 'npm --version']) assert.equal(offline.campaigns.guard(shellCall(offline, text)), undefined, text)
  narrowed.detach()
})

test('H6-12: the campaign denials tell the model what to do and never to ask the person to stop the campaign', () => {
  for (const deny of [CAMPAIGN_FOLDER_DENY, RUNNER_CONFIG_DENY]) {
    assert.ok(deny.endsWith('Do not change it and do not ask the person to stop the campaign for it. If it looks wrong, say so in your report (campaign_unit, action report) and go on with your own work.'), deny)
  }
  // R2-10: the carried tests are many: "them".
  assert.ok(CARRIED_TESTS_DENY.endsWith('Do not change them and do not ask the person to stop the campaign for it. If it looks wrong, say so in your report (campaign_unit, action report) and go on with your own work.'), CARRIED_TESTS_DENY)
  for (const deny of [CAMPAIGN_FOLDER_DENY, CARRIED_TESTS_DENY, RUNNER_CONFIG_DENY, ENGINE_OWNED_DENY, SOURCE_FROZEN_DENY, DESIGN_PENDING_DENY, DESIGN_PENDING_SHELL_DENY, OFFLINE_SHELL_DENY]) {
    assert.doesNotMatch(deny, /Say "stop campaign"/u, deny)
  }
})

// ---- H3-7, H5-3, H5-4, H6-5, H6-6: the words of the cards --------------------------------------------------------------------

const baseInput: NowInput = {
  id: 'camp-x', stage: 'running', pair: { from: 'JavaScript', to: 'TypeScript' }, approved: true, designFile: null, unsafeBudget: 0, policy: 'exact',
  stop: null, missingTools: [], counts: { verified: 3, total: 6, inFlight: 1, parked: 1, working: 1 }, block: null, approval: null, refs: [],
  harness: 'test-suite', plannerLive: false, decision: null, runFinished: false, paused: false, at: AT,
}

test('H3-7: the working and done cards say FFI only for a real FFI bridge', async () => {
  const text = (input: NowInput): string => { const card = campaignNow(input)!.card; return `${card.title} ${card.detail} ${card.stats.map(s => s.label).join(' ')}` }
  for (const stage of ['running', 'done'] as const) {
    assert.doesNotMatch(text({ ...baseInput, stage, bridge: 'Stays JavaScript' }), /FFI|bridged/u, `js->ts, ${stage}`)
    assert.doesNotMatch(text({ ...baseInput, stage, bridge: 'Subprocess shim' }), /FFI|bridged/u, `py->go, ${stage}`)
    assert.doesNotMatch(text({ ...baseInput, stage, bridge: null }), /FFI|bridge/u, `refactor in place, ${stage}`)
    assert.doesNotMatch(text({ ...baseInput, stage }), /FFI|bridge/u, `no label, ${stage}`)
    assert.match(text({ ...baseInput, stage, pair: { from: 'C++', to: 'Rust' }, harness: 'golden', bridge: 'FFI stub' }), /FFI bridge/u, `cpp->rust, ${stage}`)
  }
  assert.match(text({ ...baseInput, bridge: 'Stays JavaScript' }), /1 parked/u)
  // Through the host: a js->ts campaign with a parked unit.
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'js->ts')
  run.record = { ...run.record, stage: 'running' }
  assert.equal(run.adapter.bridge, 'Stays JavaScript')
  assert.equal(await run.park('src/mod0::f0', 'Not equivalent', 'orchestrator'), true)
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.match(shown.now!.card.detail, /parked/u)
  assert.doesNotMatch(`${shown.now!.card.title} ${shown.now!.card.detail}`, /FFI/u)
  run.detach()
})

test('H5-4, H6-5: a campaign done through the accepted evidence is never drawn as verified', async () => {
  const done = campaignNow({ ...baseInput, stage: 'done', waived: true })!.card
  assert.doesNotMatch(done.title, /verified\./u)
  assert.match(done.title, /^Translation accepted as it is\./u)
  assert.match(campaignNow({ ...baseInput, stage: 'done' })!.card.title, /^Translation verified\./u)
  // Through the host: the engine's flag reaches the card.
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'js->ts')
  run.record = { ...run.record, stage: 'done' }
  run.waived = true
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(shown.now?.card.kind, 'done')
  assert.doesNotMatch(shown.now!.card.title, /verified\./u)
  run.waived = false
  assert.match(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card.title, /^Translation verified\./u)
  run.detach()
})

test('H3-15: the cards speak to the person, and the slot card names the size of the pool', () => {
  assert.ok(SLOT_STARVED_DETAIL.includes(`all ${String(SUBAGENT_POOL)} agent slots`))
  const stop = campaignNow({ ...baseInput, stop: { code: 'setup', message: 'The target project does not build.' } })!.card
  assert.equal(stop.ask, 'fix the cause and check again, or stop the campaign.')
  assert.deepEqual(stop.actions.map(a => a.label), ['Check again'])
})

// ---- H4-4: temp files and copies -------------------------------------------------------------------------------------------

test('H4-4: the temp file of a write has a random name and is created new; a copy never overwrites what is there', async () => {
  // The names: never the same twice, each created new (A07's `writeTemp`, N10 f); a name that is taken is stepped over.
  const temps: string[] = []
  const files = new MemoryFiles({})
  ;(files.fs as { writeNew?: (path: string, data: string) => Promise<void> }).writeNew = async (path, data) => {
    if (files.files.has(files.key(path))) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
    temps.push(path)
    files.files.set(files.key(path), data)
  }
  await writeInside(files, ROOT, 'rust/src/a.rs', 'one')
  await writeInside(files, ROOT, 'rust/src/a.rs', 'two')
  assert.equal(files.get('rust/src/a.rs'), 'two')
  assert.equal(temps.length, 2, 'the text goes through the exclusive create')
  assert.notEqual(temps[0], temps[1])
  for (const temp of temps) assert.match(temp, /\.tmp-\d+-\d+$/u)
  // A planted entry at the next temp name is neither written through nor removed; the write takes another name.
  const next = `${temps[1]!.replace(/\d+$/u, '')}${String(Number(/(\d+)$/u.exec(temps[1]!)![1]) + 1)}`
  files.files.set(files.key(next), 'planted')
  await writeInside(files, ROOT, 'rust/src/a.rs', 'three')
  assert.equal(files.get('rust/src/a.rs'), 'three')
  assert.equal(files.files.get(files.key(next)), 'planted', 'the planted entry is left as it was')
  assert.notEqual(temps[2], next)
  files.files.delete(files.key(next))
  assert.ok([...files.files.keys()].every(k => !k.includes('.tmp-')), 'no temp file left')

  // The real file system.
  const root = await mkdtemp(join(tmpdir(), 'cortex-a13-h44-'))
  try {
    const ws = join(root, 'ws')
    const outside = join(root, 'outside')
    await mkdir(join(ws, 'src'), { recursive: true })
    await mkdir(join(ws, 'tree'), { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'victim.txt'), 'outside')
    await writeFile(join(ws, 'src', 'a.js'), 'export const a = 1\n')
    const disk: CampaignFiles = nodeCampaignFiles()
    // A copy never replaces an existing entry.
    await writeFile(join(ws, 'tree', 'a.js'), 'already there')
    await assert.rejects(copyInside(disk, ws, 'src/a.js', 'tree/a.js'), /EEXIST|exists/u)
    assert.equal(await readFile(join(ws, 'tree', 'a.js'), 'utf8'), 'already there')
    await copyInside(disk, ws, 'src/a.js', 'tree/b.js')
    assert.equal(await readFile(join(ws, 'tree', 'b.js'), 'utf8'), 'export const a = 1\n')
    await writeInside(disk, ws, 'tree/c.txt', 'written')
    assert.equal(await readFile(join(ws, 'tree', 'c.txt'), 'utf8'), 'written')
    // A file link at a temp name or at a copy target is never written through (where a file link can be made).
    const link = join(ws, 'tree', 'planted')
    let linked = true
    try { await symlink(join(outside, 'victim.txt'), link, 'file') } catch { linked = false }
    if (linked) {
      await assert.rejects(nodeFs.writeNew!(link, 'through the link'), /EEXIST|exists/u)
      await assert.rejects(copyInside(disk, ws, 'src/a.js', 'tree/planted'))
      assert.equal(await readFile(join(outside, 'victim.txt'), 'utf8'), 'outside', 'nothing outside the workspace changed')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- H4-13: the resolver gets the environment --------------------------------------------------------------------------------

test('H4-13: the program is looked up with the environment of the command, not with its folder', async () => {
  const seen: { name: string; env: unknown }[] = []
  const spawner = fakeSpawner()
  const runner = new ConfinedRunner({
    sandbox: { confine: async argv => ({ argv: [...argv] }) },
    policy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ROOT }) },
    spawner,
    resolveExecutable: async (name, env) => { seen.push({ name, env }); return `C:/bin/${name}.exe` },
  })
  const env = { CARGO_HOME: join(ROOT, '.cortex/aidlc/cache/cargo'), PATH: 'C:/toolchains/rust/bin' }
  const out = await runner.run({ argv: ['cargo', 'build'], cwd: ROOT, env, session: { id: 'c1', header: { id: 'c1' } } })
  assert.equal(out.infrastructure, null)
  assert.deepEqual(seen, [{ name: 'cargo', env }])
  assert.equal(typeof seen[0]!.env, 'object')
  assert.deepEqual(spawner.requests[0]!.argv, ['C:/bin/cargo.exe', 'build'])
})

// ---- H3-13, H4-7: the digest of the approval terms; H3-14: the null check in the evidence --------------------------------------

test('H3-13, H4-7: the digest of the terms changes with every term the approval covers and is answered per session and approval', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'js->ts')
  const digest = termsDigest(run)
  assert.match(digest, /^[0-9a-f]{32}$/u)
  assert.equal(termsDigest(run), digest, 'stable while nothing changes')
  const changed = (record: CampaignRun['record']): string => termsDigest({ record })
  assert.notEqual(changed({ ...run.record, unsafeBudget: run.record.unsafeBudget + 1 }), digest)
  assert.notEqual(changed({ ...run.record, policy: run.record.policy === 'exact' ? 'intent' : 'exact' }), digest)
  assert.notEqual(changed({ ...run.record, targetRoot: `${run.record.targetRoot}-other` }), digest)
  assert.notEqual(changed({ ...run.record, roots: [...run.record.roots, 'extra'] }), digest)
  assert.notEqual(changed({ ...run.record, design: { ...run.record.design, network: 'offline-only' } }), digest)
  assert.notEqual(changed({ ...run.record, thresholds: { ...run.record.thresholds, share: 0.5 } }), digest)
  assert.equal(r.campaigns.termsDigestOf(r.root.session, campaignApprovalId(run.id)), digest)
  assert.equal(r.campaigns.termsDigestOf(r.root.session, campaignApprovalId('camp-other')), null)
  assert.equal(r.campaigns.termsDigestOf({ id: 'elsewhere', header: { id: 'elsewhere' } }, campaignApprovalId(run.id)), null)
  run.detach()
})

test('H3-14: the outcome of the null check is stored in the unit evidence', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.hostFields.nullChecks['src/mod0::f0'], 'ran')
  const stored = [...r.files.files.entries()].filter(([path]) => path.includes(`/${run.id}/evidence/`)).map(([, text]) => JSON.parse(text) as { unit?: string; nullCheck?: string })
  assert.equal(stored.find(e => e.unit === 'src/mod0::f0')?.nullCheck, 'ran')
  run.detach()
})
