// Hand-off review round 2 (2026-11-15, R2-01 to R2-15 and handoff-3-r2 N1): a stale lane state never wins over the
// lane table, every run has a time cap, a missing dev probe is a preflight miss, the removed composer chip is gone
// from the rig, the L6 fixture runs its tests in one process, L6 keeps the campaign ledger and cuts the unit that
// parks, L7 covers a pair with no campaign adapter, and the messages a new team reads name what to do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RIG_ROOT, laneConfig, laneStateProblem, laneTable, pidAlive, readLaneState } from '../lib/lane.mjs'
import { SEL } from '../lib/app.mjs'
import {
  PARK_EXPECTED, SUITE_SCRIPT, UNIT_IN_FLIGHT, isParkUnit, keepCampaign, ledgerFacts, newestCampaign, provenVerdict, readLedger, restartMoment, suitePasses,
} from '../lib/installed.mjs'
import { FIX_LANE_MAX_MINUTES, PYTHON, RUN_CAP_FACTOR, runCapMinutes, runEndCause } from '../lib/scenario.mjs'
import { PANE_CLIENT_ROUTE, needPaneClient } from '../scenarios/common.mjs'
import { PARK_FLIGHT_WAIT_MS, TWIN_GONE, meta as l6 } from '../scenarios/L06-js-to-ts.mjs'
import { NO_ADAPTER, NO_ADAPTER_RUN_MS, meta as l7, noAdapterFacts } from '../scenarios/L07-detection.mjs'
import { listLine, scenarioFiles } from '../scenarios/run.mjs'
import { SCENARIO_DIR } from '../lib/scenario.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')

/* ------------------------------------------------------------------ R2-01 the lane state file */

test('a lane state whose server is gone is not read; one whose server runs is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-state-'))
  try {
    const cfg = { laneState: join(dir, 'lane.json') }
    assert.equal(readLaneState(cfg), null, 'no file')
    const write = state => writeFileSync(cfg.laneState, '\uFEFF' + JSON.stringify(state))
    write({ lane: 2, port: 3291, home: 'D:/other/machine/home', pid: 0 })
    assert.equal(readLaneState(cfg), null, 'no server process')
    write({ lane: 2, port: 3291, home: 'D:/other/machine/home', pid: 4194300 })
    assert.equal(readLaneState(cfg, { alive: () => false }), null, 'the server of that start is gone')
    write({ lane: 2, port: 3291, home: 'D:/other/machine/home', pid: process.pid })
    // "runs" means: the process behind the pid is still that lane server (R3-03), read through the process reader
    const asServer = pid => ({ pid, name: 'node.exe', commandLine: 'node "C:\\x\\cortex\\apps\\cli\\lib\\bin.js" --profile web --host 127.0.0.1 --port 3291 --no-open', started: 1 })
    assert.equal(readLaneState(cfg, { readProc: asServer })?.port, 3291, 'a live server: its port and home are read (with a byte order mark too)')
    assert.equal(readLaneState(cfg, { readProc: pid => ({ pid, name: 'notepad.exe', commandLine: 'notepad.exe', started: 1 }) }), null, 'the number belongs to another program now')
    assert.equal(readLaneState(cfg, { readProc: pid => ({ ...asServer(pid), commandLine: asServer(pid).commandLine.replace('3291', '3091') }) }), null, 'a server on another port is not the one this state names')
    assert.equal(readLaneState(cfg), null, 'the real reader: this test process is no lane server')
    writeFileSync(cfg.laneState, 'not json')
    assert.equal(readLaneState(cfg, { alive: () => true }), null)
    assert.equal(pidAlive(process.pid), true); assert.equal(pidAlive(0), false); assert.equal(pidAlive(Number.NaN), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the state of the server a run just started must name the home and port the run reads', () => {
  const cfg = laneConfig(2)
  assert.equal(laneStateProblem(cfg, null), null, 'nothing to compare')
  assert.equal(laneStateProblem(cfg, { port: cfg.port, home: cfg.home }), null)
  assert.equal(laneStateProblem(cfg, { port: String(cfg.port), home: cfg.home.replaceAll('\\', '/').toUpperCase() + '/' }), null, 'case and slash direction are not a difference')
  const home = laneStateProblem(cfg, { port: cfg.port, home: 'D:/other/machine/home' })
  assert.match(home, /^lane state differs: the server of lane 2 was started with home D:\/other\/machine\/home \(the run reads /u)
  assert.match(home, /stop\.ps1 -Lane 2/u)
  const both = laneStateProblem(cfg, { port: 3999, home: 'D:/x' })
  assert.match(both, /home D:\/x .* and port 3999 \(the run uses 3091\)/u)
  assert.equal(runEndCause(new Error(home)), 'env', 'sorted env: the machine, not Cortex and not the script')
  // ScenarioRun.startServer hands the run's own port and home to start.ps1 and compares after a real start only
  const sc = src('lib/scenario.mjs')
  assert.match(sc, /const opts = \{ port: this\.cfg\.port, home: this\.cfg\.home, \.\.\.this\.baseServer\(\), \.\.\.this\.opts\.server, \.\.\.o \}/u)
  assert.match(sc, /if \(!opts\.renderOnly\) \{\s+const problem = laneStateProblem\(this\.cfg, readLaneState\(this\.cfg, \{ alive: \(\) => true \}\)\)\s+if \(problem\) throw/u)
})

test('the rig ships no lane state and no old run log', () => {
  for (const dir of ['logs', 'lanes/2/logs', 'lanes/3/logs', 'lanes/4/logs']) {
    const state = join(RIG_ROOT, dir, 'lane.json')
    // a file here is fine only while its server runs (a lane in use on this machine)
    if (existsSync(state)) assert.notEqual(readLaneState({ laneState: state }), null, `${dir}/lane.json is a leftover of a server that is gone: delete it`)
  }
})

/* ------------------------------------------------------------------ R2-12 every run has a cap */

test('every scenario is stopped at a cap on every lane: its own, else one and a half times its length', async () => {
  const queue = laneConfig(2), fix = laneConfig(4)
  assert.equal(RUN_CAP_FACTOR, 1.5)
  for (const f of scenarioFiles()) {
    const { meta } = await import(pathToFileURL(join(SCENARIO_DIR, f)).href)
    const cap = runCapMinutes(meta, queue)
    assert.ok(Number.isFinite(cap) && cap > 0, `${meta.id} has a cap on a scenario lane`)
    assert.equal(cap, meta.maxMinutes ?? Math.ceil(meta.minutes * 1.5), meta.id)
    assert.ok(cap >= meta.minutes, `${meta.id}: the cap is not under its length`)
    assert.ok(runCapMinutes(meta, fix) <= FIX_LANE_MAX_MINUTES, `${meta.id} on the fix lane`)
  }
  assert.equal(runCapMinutes(l6, queue), 150); assert.equal(runCapMinutes(l7, queue), 53)
  // the list names the cap, and a scenario that needs no AIDLC package says so
  assert.equal(listLine({ id: 'L12', title: 'Backport smoke', needs: [], minutes: 20 }, queue), 'L12  Backport smoke  [needs the base build; about 20 min, stopped at 30 min]')
  assert.match(listLine(l6, queue), /\[needs A07, .*; about 100 min, stopped at 150 min\]$/u)
  assert.match(src('scenarios/run.mjs'), /3 PENDING \(a step could not be judged or was not exercised\)/u)
  assert.match(src('RIG.md'), /\*\*Every run has a time cap, on every lane\.\*\*/u)
})

/* ------------------------------------------------------------------ R2-11 the removed composer chip */

test('nothing of the removed composer chip is left; needPaneClient has one rule', async () => {
  for (const k of ['legacyChip', 'legacyConsent', 'legacyApply']) assert.equal(SEL[k], undefined, `SEL.${k}`)
  for (const f of ['lib/app.mjs', 'drive.mjs', 'scenarios/common.mjs', 'scenarios/L12-backport-smoke.mjs', 'RIG.md']) {
    assert.doesNotMatch(src(f).replace('then the legacy `<cortex>', ''), /legacy|aidlc-chip|aidlc-consent|aidlc-apply/iu, f)
  }
  // one rule: the host's facts route answers 404 (the integration is not loaded, so no pane tab can exist)
  const run = async answer => {
    const r = { checks: [], probes: [], page: { evaluate: async (_fn, path) => { assert.equal(path, PANE_CLIENT_ROUTE); if (answer instanceof Error) throw answer; return answer } }, pending(name, why, hint) { this.checks.push({ name, why, hint }) }, ownProbe(path, status) { this.probes.push([path, status]) } }
    return { ok: await needPaneClient(r), r }
  }
  const there = await run({ status: 200, body: { enabled: true } })
  assert.equal(there.ok, true); assert.deepEqual(there.r.checks, [])
  const missing = await run({ status: 404, body: 'Not found' })
  assert.equal(missing.ok, false)
  assert.equal(missing.r.checks.length, 1); assert.deepEqual(missing.r.checks[0].hint, { on: 'env' })
  assert.match(missing.r.checks[0].why, /^no pane tab: the AIDLC integration is not loaded/u)
  assert.deepEqual(missing.r.probes, [[PANE_CLIENT_ROUTE, 404]], "the rig's own request is not a console error of the product")
  // any other answer, or none, lets the scenario go on: its own steps name what is wrong
  assert.equal((await run({ status: 500, body: '' })).ok, true)
  assert.equal((await run(new Error('page closed'))).ok, true)
})

/* ------------------------------------------------------------------ N1 the L6 fixture runs its tests in one process */

test('the L6 fixture runs its tests in one process, in the fixture and in the overlay, and the script passes unconfined', () => {
  assert.equal(SUITE_SCRIPT, 'node --experimental-test-isolation=none --test "test/*.test.js"')
  for (const f of ['fixtures/js-units/package.json', 'fixtures/js-units-ts-ready/package.json']) assert.equal(JSON.parse(src(f)).scripts.test, SUITE_SCRIPT, f)
  // the flag must stand in the script: Node refuses it in NODE_OPTIONS, so nothing outside can add it
  const flags = SUITE_SCRIPT.split(' ').filter(a => a.startsWith('--'))
  assert.deepEqual(flags, ['--experimental-test-isolation=none', '--test'])
  assert.match(src('lib/installed.mjs'), /spawnSync\(process\.execPath, \['--experimental-test-isolation=none', '--test', '--test-reporter=tap', 'test\/\*\.test\.js'\]/u, 'suitePasses runs the same command')
  const out = suitePasses(join(RIG_ROOT, 'fixtures', 'js-units'))
  assert.equal(out.ok, true, out.detail)
  assert.ok(out.pass >= 2 && out.fail === 0, out.detail)
})

/* ------------------------------------------------------------------ L6: the ledger, the restart moment, the kept files */

const row = (unit, from, to, note = null) => JSON.stringify({ ts: '2026-11-15T10:00:00.000Z', unit, from, to, actor: 'engine', attempt: 1, note, evidenceRef: null })

test('L6 ledger facts: the last state of every unit, the proven ones, the unit made to park', () => {
  assert.deepEqual(PARK_EXPECTED, ['signature'])
  assert.equal(isParkUnit('signature::signature.js'), true); assert.equal(isParkUnit('signature::sign'), true)
  assert.equal(isParkUnit('src/signature::(skeleton)'), true); assert.equal(isParkUnit('util::signature.js'), true)
  assert.equal(isParkUnit('slug::slug.js'), false); assert.equal(isParkUnit('signatures::all'), false); assert.equal(isParkUnit(null), false)
  const text = [
    row('slug::slug.js', 'queued', 'captured'), row('slug::slug.js', 'captured', 'translating'), row('slug::slug.js', 'translating', 'compiling'),
    row('slug::slug.js', 'compiling', 'equivalence'), row('slug::slug.js', 'equivalence', 'reviewing'), row('slug::slug.js', 'reviewing', 'verified'),
    row('money::money.js', 'queued', 'parked', 'Not equivalent:   input 3'),
    row('signature::signature.js', 'queued', 'captured'), row('signature::signature.js', 'captured', 'translating'),
    '{"ts":"2026-11-15T10:00:01.000Z","unit":"csv::csv.js","from":"que',
  ].join('\n')
  const f = ledgerFacts(text)
  assert.deepEqual([f.rows, f.units], [9, 3], 'a line still being written is skipped')
  assert.deepEqual(f.proven, ['slug::slug.js'])
  assert.deepEqual(f.parked, [{ unit: 'money::money.js', note: 'Not equivalent: input 3' }])
  assert.deepEqual(f.park, [{ unit: 'signature::signature.js', state: 'translating' }])
  assert.deepEqual(f.states, { verified: 1, parked: 1, translating: 1 })
  assert.deepEqual(ledgerFacts('').park, []); assert.equal(ledgerFacts(null).rows, 0)
  // the verdict of test plan item 1
  assert.deepEqual(provenVerdict(f), { ok: true, detail: '1 of 3 units verified or integrated (verified 1, parked 1, translating 1)' })
  const none = provenVerdict(ledgerFacts([row('money::money.js', 'queued', 'parked', 'Not equivalent: input 3')].join('\n')))
  assert.equal(none.ok, false); assert.match(none.detail, /^0 of 1 units verified or integrated \(parked 1\); parked: money::money\.js: Not equivalent: input 3$/u)
  assert.deepEqual(provenVerdict(ledgerFacts('')), { ok: false, detail: 'units.jsonl holds no transition: no unit was claimed' })
})

test('L6 restart moment: the unit made to park is in translation and its twin is on disk', () => {
  const at = state => ({ park: [{ unit: 'signature::signature.js', state }] })
  for (const s of UNIT_IN_FLIGHT) assert.equal(restartMoment(at(s), ['src/signature.ts']), 'now', s)
  assert.equal(restartMoment(at('translating'), []), null, 'no twin on disk yet: a restart now would prove nothing')
  assert.equal(restartMoment(at('queued'), ['src/signature.ts']), null)
  assert.equal(restartMoment(at('captured'), []), null)
  assert.equal(restartMoment(at('parked'), []), 'late'); assert.equal(restartMoment(at('parked'), ['src/signature.ts']), 'late')
  assert.equal(restartMoment({ park: [] }, ['src/signature.ts']), null, 'the unit is not in the ledger yet')
  assert.equal(restartMoment(null), null)
  // the scenario waits for that moment, never fails the product for a moment that passed, and checks the twin at the park
  const l06 = src('scenarios/L06-js-to-ts.mjs')
  assert.equal(PARK_FLIGHT_WAIT_MS, 20 * 60000)
  assert.match(l06, /const moment = \(\) => restartMoment\(ledgerFacts\(readLedger\(ws\)\), parkedTwins\(ws\)\)/u)
  assert.match(l06, /stopWhen: gaveUp \}\)/u)
  assert.ok(l06.indexOf('stopWhen: gaveUp') < l06.indexOf('await r.restartServer()'), 'the wait comes before the restart')
  assert.match(l06, /if \(cut\) r\.check\(TWIN_GONE, twins\.length === 0,/u)
  assert.match(l06, /else r\.pending\(TWIN_GONE, 'not exercised:/u)
  assert.match(TWIN_GONE, /src\/signature\.ts removed/u)
  assert.match(l06, /finally \{\s+shadow\.close\(\)\s+try \{ keepAndJudge\(r, ws\) \}/u, 'the ledger is kept and judged whatever ended the campaign part')
})

test('L6 keeps the campaign ledger and evidence with the run', () => {
  const ws = mkdtempSync(join(tmpdir(), 'rig-camp-'))
  try {
    assert.equal(newestCampaign(ws), null); assert.equal(readLedger(ws), ''); assert.deepEqual(keepCampaign(null, join(ws, 'kept')), [])
    const camp = join(ws, '.cortex', 'aidlc', 'campaigns', 'camp-1')
    mkdirSync(join(camp, 'evidence'), { recursive: true })
    writeFileSync(join(camp, 'campaign.json'), '{"id":"camp-1"}')
    writeFileSync(join(camp, 'units.jsonl'), row('slug::slug.js', 'reviewing', 'verified') + '\n')
    writeFileSync(join(camp, 'evidence', 'slug.json'), '{"unit":"slug::slug.js"}')
    mkdirSync(join(ws, '.cortex', 'aidlc', 'campaigns', 'not-a-campaign'))
    assert.equal(newestCampaign(ws), camp)
    assert.equal(ledgerFacts(readLedger(ws)).proven.length, 1)
    const to = join(ws, 'kept')
    assert.deepEqual(keepCampaign(camp, to), ['units.jsonl', 'campaign.json', 'evidence'])
    assert.ok(existsSync(join(to, 'units.jsonl')) && existsSync(join(to, 'evidence', 'slug.json')))
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

/* ------------------------------------------------------------------ L7: a pair no campaign adapter covers */

test('L7 noAdapterFacts: one card, the detection recorded as stopped, an ordinary run', () => {
  const card = { summary: 'No campaign adapter covers Java to Kotlin yet; the work runs as ordinary tasks.', text: '' }
  const good = noAdapterFacts({
    notices: [card], detect: [{ data: { kind: 'translation', pair: { from: 'Java', to: 'Kotlin' }, stopped: true } }],
    runs: [{ data: { id: 'r1', kind: 'general', state: 'running' } }],
  })
  assert.deepEqual(good, { cards: 1, campaignCards: 0, detects: 1, open: 0, ordinary: true, campaignRun: false })
  // the defect of handoff-3-r2 N3: the detection left open, no run, and the card again on the next message
  const bad = noAdapterFacts({ notices: [card, card], detect: [{ data: { detect: { kind: 'translation', stopped: false } } }], runs: [] })
  assert.deepEqual([bad.cards, bad.open, bad.ordinary], [2, 1, false])
  const camp = noAdapterFacts({ notices: [{ summary: 'Translation campaign detected: Java to Kotlin', text: '' }], runs: [{ data: { kind: 'translation', state: 'running' } }, { data: { kind: 'general', state: 'paused' } }] })
  assert.deepEqual([camp.campaignCards, camp.campaignRun, camp.ordinary], [1, true, false])
  assert.deepEqual(noAdapterFacts({}), { cards: 0, campaignCards: 0, detects: 0, open: 0, ordinary: false, campaignRun: false })
  const l07 = src('scenarios/L07-detection.mjs')
  assert.match(l07, /await openWorkspaceSession\(r, 'l7-no-adapter', r\.fixture\('java-service'\)\)/u)
  assert.match(l07, /if \(!\(await noAdapterPair\(r\)\)\) return/u)
  assert.equal(NO_ADAPTER_RUN_MS, 180000)
  assert.ok(l7.needs.includes('A13'))
  assert.ok(readdirSync(join(RIG_ROOT, 'fixtures', 'java-service'), { recursive: true }).map(String).filter(f => f.endsWith('.java')).length >= 3, 'the fixture holds real Java sources')
})

const DETECT = join(laneTable().cortex, 'integrations', 'aidlc', 'lib', 'detect', 'index.js')
test('the no-adapter request enters by its score on the Java fixture (offline, the built detector); the short form would not', { skip: !existsSync(DETECT) && 'integrations/aidlc/lib is not built' }, async () => {
  const d = await import(pathToFileURL(DETECT).href)
  const dir = join(RIG_ROOT, 'fixtures', 'java-service'); const entries = []
  const walk = p => { for (const e of readdirSync(p, { withFileTypes: true })) { const f = join(p, e.name); if (e.isDirectory()) walk(f); else entries.push({ path: relative(dir, f), lines: readFileSync(f, 'utf8').split('\n').length }) } }
  walk(dir)
  const java = d.summarizeEntries(entries)
  const hit = d.scoreIntent(NO_ADAPTER, java)
  assert.ok(hit.score >= d.ENTER_POINTS / 100, `score ${hit.score}`)
  assert.deepEqual([hit.kind, hit.pair?.from, hit.pair?.to], ['translation', 'Java', 'Kotlin'])
  assert.ok(d.scoreIntent('Port this Java service to Kotlin.', java).score < d.ENTER_POINTS / 100, 'the short request stays under the enter line')
  assert.ok(d.scoreGeneral(NO_ADAPTER, java, {}).score < d.ENTER_POINTS / 100, 'the general track does not start it first')
})

/* ------------------------------------------------------------------ R2-13, R2-15 messages */

test('start.ps1 refuses -ProfileName without -RenderOnly before anything else', { skip: process.platform !== 'win32' }, () => {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(RIG_ROOT, 'start.ps1'), '-Lane', '4', '-ProfileName', 'desktop'], { encoding: 'utf8', timeout: 60000, windowsHide: true })
  assert.notEqual(r.status, 0)
  assert.match(`${r.stdout}${r.stderr}`, /-ProfileName is for -RenderOnly \(the lane server always runs profile web\)\./u)
  const ps = src('start.ps1')
  assert.ok(ps.indexOf("if ($ProfileName -ne 'web' -and -not $RenderOnly)") < ps.indexOf('. (Join-Path $rig'), 'checked before the lane is resolved, the key asked or a folder made')
})

const hasZstd = spawnSync(PYTHON, ['-c', 'import zstandard'], { timeout: 30000, windowsHide: true }).status === 0
test('sessionlog.py on a home with no session log says so and exits 1', { skip: !hasZstd && `${PYTHON} has no zstandard` }, () => {
  const home = mkdtempSync(join(tmpdir(), 'rig-nolog-'))
  try {
    const r = spawnSync(PYTHON, [join(RIG_ROOT, 'sessionlog.py'), '--home', home], { encoding: 'utf8', timeout: 60000, windowsHide: true })
    assert.equal(r.status, 1)
    assert.ok(r.stderr.startsWith(`no session log under ${home}`), r.stderr)
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, /Traceback|max\(\)/u)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('L19 without a packed app names the build command', () => {
  const l19 = src('scenarios/L19-packed-app.mjs')
  assert.match(l19, /build it there with "pnpm run package:win:x64:dir --unsigned", or set L19_APP to the full path/u)
  assert.doesNotMatch(l19, /A22's runner/u)
})

/* ------------------------------------------------------------------ R2-10 RIG.md */

test('RIG.md: the leftovers of the first machine are gone', () => {
  const md = src('RIG.md')
  assert.match(md, /\*\*Windows 10 or 11, x64, with Windows PowerShell 5\.1\*\*/u)
  assert.doesNotMatch(md, /no packed build existed|needs \. |legacy client|a package not built yet|max-old-space-size=4096|harness shell|Shell quirks/iu)
  assert.match(md, /needs the base build only/u)
  assert.equal((md.match(/Workspaces stay outside the rig and the checkout/gu) ?? []).length, 0, 'the duplicate paragraph is gone')
  // the numbered list of problems counts without a gap
  const block = md.slice(md.indexOf('### Problems hit and fixes'))
  const nums = [...block.matchAll(/^(\d+)\. /gmu)].map(m => Number(m[1]))
  assert.deepEqual(nums, nums.map((_, i) => i + 1))
  assert.match(src('drive.mjs'), /usage: node drive\.mjs \[--lane 1\|2\|3\|4\]/u)
})

/* ------------------------------------------------------------------ hand-off round 3: R3-04 the home, R3-10 the caps */

test('start.ps1 -Fresh wipes only a home the rig made, and never uses a real Cortex home (R3-04)', { skip: process.platform !== 'win32' }, () => {
  // a copy of the scripts in a temp folder: "the rig folder" is then that folder, so a home beside it is outside the rig
  const base = mkdtempSync(join(tmpdir(), 'rig-home-'))
  try {
    const rig = join(base, 'rig'); mkdirSync(join(rig, 'config'), { recursive: true })
    for (const f of ['lane.ps1', 'start.ps1', 'lanes.json']) copyFileSync(join(RIG_ROOT, f), join(rig, f))
    cpSync(join(RIG_ROOT, 'config'), join(rig, 'config'), { recursive: true })
    const home = join(base, 'a-real-home'); mkdirSync(join(home, 'sessions'), { recursive: true })
    const kept = join(home, 'sessions', 'months-of-work.txt'); writeFileSync(kept, 'keep me')
    const start = (args, env = {}) => {
      const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(rig, 'start.ps1'), '-Lane', '4', '-RenderOnly', '-NoModel', ...args],
        { encoding: 'utf8', timeout: 120000, windowsHide: true, env: { ...process.env, RIG_LOCK_DIR: '', RIG_CORTEX: '', CORTEX_HOME: '', RIG_WORKSPACES: join(base, 'ws'), ...env } })
      return { status: r.status, out: `${r.stdout}${r.stderr}`.replace(/\s+/gu, ' ') }
    }
    // a folder with files that the rig did not make: refused, with and without -Fresh, and nothing is deleted
    const wipe = start(['-HomeDir', home, '-Fresh'])
    assert.notEqual(wipe.status, 0)
    assert.match(wipe.out, /Refusing to wipe .*a-real-home: it was not made by the rig/u)
    assert.equal(readFileSync(kept, 'utf8'), 'keep me')
    const write = start(['-HomeDir', home])
    assert.notEqual(write.status, 0)
    assert.match(write.out, /Refusing to write a profile into .*a-real-home: it was not made by the rig/u)
    assert.equal(existsSync(join(home, 'profiles')), false, 'no profile was written into it')
    assert.equal(runEndCause(new Error(`start.ps1 lane 4 failed (exit 1): ${wipe.out}`)), 'env', 'the machine, not Cortex')
    // the caller's own CORTEX_HOME is refused even when it is empty or marked
    const own = join(base, 'my-cortex-home'); mkdirSync(own)
    const real = start(['-HomeDir', own, '-Fresh'], { CORTEX_HOME: own })
    assert.notEqual(real.status, 0); assert.match(real.out, /that is a real home, not a throwaway one/u)
    // a new folder is made and marked; with the marker a later -Fresh wipes it
    const fresh = join(base, 'throwaway')
    const first = start(['-HomeDir', fresh])
    assert.equal(first.status, 0, first.out)
    assert.ok(existsSync(join(fresh, 'rig-home.txt')), 'the marker is written into the home the rig made')
    assert.ok(existsSync(join(fresh, 'profiles', 'web', 'cordis.patch.yml')))
    writeFileSync(join(fresh, 'left-by-a-run.txt'), 'x')
    const again = start(['-HomeDir', fresh, '-Fresh'])
    assert.equal(again.status, 0, again.out)
    assert.equal(existsSync(join(fresh, 'left-by-a-run.txt')), false, 'wiped')
    assert.ok(existsSync(join(fresh, 'rig-home.txt')), 'and marked again')
    // the lane's own home (inside the rig folder) needs no marker
    const laneHome = join(rig, 'lanes', '4', 'home'); mkdirSync(laneHome, { recursive: true }); writeFileSync(join(laneHome, 'old.txt'), 'x')
    const lane = start(['-Fresh'])
    assert.equal(lane.status, 0, lane.out)
    assert.equal(existsSync(join(laneHome, 'old.txt')), false)
  } finally { rmSync(base, { recursive: true, force: true }) }
  const ps = src('start.ps1')
  assert.doesNotMatch(ps, /cortex-local-home/u, 'no folder name of one machine')
  assert.ok(ps.indexOf('Refusing to wipe') < ps.indexOf('Remove-Item -LiteralPath $L.Home -Recurse -Force'), 'refused before anything is deleted')
})

test('the caps of L1 and L2 follow their length variables, so a longer run asked for is not cut (R3-10)', async () => {
  let n = 0
  const metaWith = async (file, env) => {
    const saved = {}
    for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k] }
    try { return (await import(`${pathToFileURL(join(SCENARIO_DIR, file)).href}?caps=${++n}`)).meta }
    finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] } }
  }
  const queue = laneConfig(2)
  const l2 = 'L02-long-run.mjs', l1 = 'L01-blank-feature.mjs'
  const none = { L2_TOTAL_MINUTES: undefined, L2_MINUTES: undefined, L2_BASELINE_MINUTES: undefined, L1_MINUTES: undefined }
  // as shipped
  const l2d = await metaWith(l2, none)
  assert.deepEqual([l2d.minutes, l2d.maxMinutes], [120, 125])
  assert.equal((await metaWith(l1, none)).maxMinutes, 60)
  // MASTER-PLAN F.2: the 90-minute run needs 150 minutes in total; the old constant cap of 125 cut it
  const l2long = await metaWith(l2, { ...none, L2_TOTAL_MINUTES: '150', L2_MINUTES: '90' })
  assert.deepEqual([l2long.minutes, l2long.maxMinutes], [150, 155])
  assert.equal(runCapMinutes(l2long, queue), 155)
  assert.equal((await metaWith(l2, { ...none, L2_TOTAL_MINUTES: 'x' })).maxMinutes, 125, 'a bad value falls back to 120')
  // L1 watched for 60 minutes or more: the cap moves with it; a shorter watch keeps 60
  const l1long = await metaWith(l1, { ...none, L1_MINUTES: '60' })
  assert.equal(l1long.maxMinutes, 80); assert.equal(runCapMinutes(l1long, queue), 80)
  assert.equal((await metaWith(l1, { ...none, L1_MINUTES: '90' })).maxMinutes, 110)
  assert.equal((await metaWith(l1, { ...none, L1_MINUTES: '20' })).maxMinutes, 60)
  assert.equal((await metaWith(l1, { ...none, L1_MINUTES: 'soon' })).maxMinutes, 60, 'a bad value falls back to 40 minutes')
  assert.match(src('scenarios/L02-long-run.mjs'), /minutes: BUDGET\.total, maxMinutes: BUDGET\.total \+ 5,/u)
  assert.match(src('scenarios/L01-blank-feature.mjs'), /maxMinutes: Math\.max\(60, WATCH_MIN \+ 20\),/u)
  assert.match(src('RIG.md'), /the caps of L1 and L2 follow their length variables/u)
})

test('RIG.md and the rig code: the words of the first machine and of the build are gone (R3-11, R3-12)', () => {
  const md = src('RIG.md')
  assert.doesNotMatch(md, /\bas before\b|fix runner|integrator|the owner|first rig|no longer reports|"A24 L5"|desktop app's config|src\\host\.ts|Node 22\.8 or newer|stays red until/u)
  assert.match(md, /\*\*Node `\^22\.19\.0 \|\| >=24`\*\*/u)
  assert.match(md, /\| `fixtures\\java-service\\` \|/u)
  assert.match(md, /\$env:CORTEX_SNAPSHOT = 'refresh'/u)
  assert.match(md, /are the plan's package ids \(MASTER-PLAN E\.2\)/u)
  assert.match(md, /Refusing to wipe <dir>: it was not made by the rig/u)
  assert.match(md, /stale pid file, removed/u)
  // the reserved port: one wording on both sides, no owner anywhere in the rig's scripts
  const wording = 'Port 3080 is reserved for a Cortex a person runs on this machine beside the rig; the rig never uses it.'
  assert.ok(src('lane.ps1').includes(wording)); assert.ok(src('lib/lane.mjs').includes(wording.replace('3080', '${RESERVED_PORT}')))
  for (const f of ['lanes.json', 'lane.ps1', 'lock.ps1', 'start.ps1', 'stop.ps1', 'lib/lane.mjs', 'lib/browser.mjs', 'lib/lock.mjs', 'lib/proc.mjs', 'scenarios/run.mjs']) {
    assert.doesNotMatch(src(f), /owner|OWNER_PORT|older recipes|fix runner|"A24 L5"|"A11 fix"/u, f)
  }
  assert.match(src('lib/scenario.mjs'), /\/\*\* A check that could not be judged or was not exercised in this run; recorded with the reason, never silently passed\. \*\//u)
  // the evidence of scratch scenarios that no longer exist is not shipped in lane 2
  for (const dir of ['lanes/2/reports', 'lanes/2/shots']) {
    if (existsSync(join(RIG_ROOT, dir))) assert.deepEqual(readdirSync(join(RIG_ROOT, dir)).filter(f => /^(L98|L5d|L5e)-/u.test(f)), [], dir)
  }
})
