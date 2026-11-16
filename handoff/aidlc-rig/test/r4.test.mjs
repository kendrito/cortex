// Round r4 (2026-11-15): lane 4 and the lane locks (wait for a live holder, take over a gone one), the run caps
// (L2's 120 minutes, the fix lane's 20), the report's failure triage and model trace, the network probe's refused
// places, and the pure parts of the scenario fixes from the wave 9 live runs (L1, L3, L4, L5, L6, L7, L8, L13).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RIGHT, SUBMIT_NAMES, neutralText, redact } from '../lib/app.mjs'
import { laneConfig, laneTable, RIG_ROOT } from '../lib/lane.mjs'
import { LOCK_POLL_MS, LOCK_WAIT_MS, NO_PID_GRACE_MS, NO_PID_MAX_MS, acquireLock, createLock, holderState, lockText, parseLock, readLock, releaseLock } from '../lib/lock.mjs'
import { APP_PATHS, refusedPlaces, requestPlace } from '../lib/probes.mjs'
import { CAUSES, FIX_LANE_MAX_MINUTES, ScenarioRun, laneAccepts, runCapMinutes, traceOf, triageLines } from '../lib/scenario.mjs'
import {
  FETCH_CHECK, FETCH_MS_MAX, KIT_PER_MIN_MAX, KIT_RATE_CHECK, PATCH_CHECK, PATCH_MEDIAN_MAX, atRest, bodyFetchVerdicts, kitRateVerdict, noticesIn, nowWholeFn, recordText, recordVerdicts,
} from '../scenarios/common.mjs'
import { implementationPassed, runFacts } from '../scenarios/L01-blank-feature.mjs'
import { L2_OVERHEAD_MIN, l2Budget, meta as l2meta } from '../scenarios/L02-long-run.mjs'
import { PLAN as L3_PLAN } from '../scenarios/L03-restart.mjs'
import { FIXTURE_TASK, meta as l4meta, tier1Shown, timeLabels } from '../scenarios/L04-kit-broken.mjs'
import { REQUEST as L5_REQUEST, detectsCppToRust } from '../scenarios/L05-cpp-to-rust.mjs'
import { REQUEST as L6_REQUEST, detectsJsToTs } from '../scenarios/L06-js-to-ts.mjs'
import { BORDERLINE, CLEAR, QUIET, SUGGEST, startFacts } from '../scenarios/L07-detection.mjs'
import { QUIET_GAP_MS, quietRun } from '../scenarios/L08-rapid-updates.mjs'
import { boardPhrase } from '../scenarios/L13-apply-patch.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')

/* ------------------------------------------------------------------ lane 4 */

test('lane 4 is the short-check lane: its own ports, folders and lock, role "fix"', () => {
  const t = laneTable()
  const four = laneConfig(4)
  assert.deepEqual([four.port, four.cdp, four.proxy], [3093, 9336, 4094])
  assert.equal(four.root, join(RIG_ROOT, 'lanes', '4'))
  assert.equal(four.home, join(RIG_ROOT, 'lanes', '4', 'home'))
  assert.equal(four.lockFile, join(t.buildDir, 'RIG-4.lock'))
  assert.equal(four.role, 'fix')
  for (const n of [1, 2, 3]) assert.equal(laneConfig(n).role, 'scenario', `lane ${n} belongs to the scenario queue`)
  const all = [1, 2, 3, 4].map(n => laneConfig(n))
  for (const k of ['port', 'cdp', 'proxy', 'home', 'profile', 'workspaces', 'scratch', 'logs', 'pidFile', 'lockFile', 'laneState']) assert.equal(new Set(all.map(c => c[k])).size, 4, `${k} differs per lane`)
  assert.throws(() => laneConfig(5), /unknown lane/u)
})

test('lane workspaces and scratch folders are outside the rig and the Cortex checkout', () => {
  const t = laneTable()
  const norm = p => p.replace(/\\/gu, '/').toLowerCase()
  for (const n of [1, 2, 3, 4]) {
    const c = laneConfig(n)
    for (const dir of [c.workspaces, c.scratch]) {
      assert.ok(!norm(dir).startsWith(norm(RIG_ROOT)), `${dir} is not under the rig`)
      assert.ok(!norm(dir).startsWith(norm(t.cortex)), `${dir} is not under the Cortex checkout`)
      // no rig or checkout file is reachable by walking up from a workspace: none of its parents holds them
      assert.ok(!norm(RIG_ROOT).startsWith(norm(join(dir, '..', '..'))), `the rig is not under a parent of ${dir}`)
    }
  }
  // L4's empty kit sits in the lane's scratch folder
  const server = l4meta.server(laneConfig(4))
  assert.equal(norm(server.kitPath), norm(join(laneConfig(4).scratch, 'empty-kit')))
  assert.ok(existsSync(server.kitPath))
  // PowerShell resolves the same folder (lane.ps1 applies the same rule: RIG_WORKSPACES, the table, the temp folder)
  assert.match(src('lane.ps1'), /\$workspaces "lane\$Lane\\workspaces"/u)
})

test('a fix lane takes only short checks and stops every run at 20 minutes; L2 is capped at 125', () => {
  const fix = laneConfig(4), queue = laneConfig(2)
  assert.equal(laneAccepts({ id: 'L2', minutes: 120 }, fix).ok, false)
  assert.match(laneAccepts({ id: 'L2', minutes: 120 }, fix).why, /short-check lane/u)
  assert.equal(laneAccepts({ id: 'L10', minutes: 45 }, fix, { quick: true }).ok, true, 'a quick form fits')
  assert.equal(laneAccepts({ id: 'L4', minutes: 15 }, fix).ok, true)
  assert.equal(laneAccepts({ id: 'L2', minutes: 120 }, queue).ok, true, 'lanes 1 to 3 take full scenarios')
  assert.equal(runCapMinutes({ minutes: 15 }, fix), FIX_LANE_MAX_MINUTES)
  assert.equal(runCapMinutes({ minutes: 15, maxMinutes: 10 }, fix), 10)
  assert.equal(runCapMinutes({ minutes: 15, maxMinutes: 60 }, fix), FIX_LANE_MAX_MINUTES)
  // R2-12: a scenario that names no cap is stopped at one and a half times its length, so none can hold a lane
  assert.equal(runCapMinutes({ minutes: 15 }, queue), 23, 'no cap named: 1.5 times meta.minutes, rounded up')
  assert.equal(runCapMinutes({ minutes: 90 }, queue), 135)
  assert.equal(runCapMinutes({ minutes: 15, maxMinutes: 10 }, queue), 10, 'the cap a scenario names wins')
  assert.equal(runCapMinutes({}, queue), null, 'neither number: no cap (the scenario test refuses such a module)')
  assert.equal(runCapMinutes(l2meta, queue), 125)
  assert.equal(FIX_LANE_MAX_MINUTES, 20)
  // run.mjs refuses before it takes the lock or starts anything
  const run = src('scenarios/run.mjs')
  assert.ok(run.indexOf('laneAccepts(mod.meta, cfg, { quick })') < run.indexOf('await runScenario('))
})

/* ------------------------------------------------------------------ lane locks */

function tempLane() {
  const dir = mkdtempSync(join(tmpdir(), 'rig-lock-'))
  return { dir, cfg: { lane: 9, port: 3999, lockFile: join(dir, 'RIG-9.lock'), pidFile: join(dir, 'cortex-rig.pid') } }
}

test('lock text round trip; a lock taken by hand has no pid', () => {
  const l = parseLock(lockText({ label: 'A24 L5\nx', lane: 2, port: 3091, pid: 4242, now: Date.UTC(2026, 10, 15, 6, 0, 0) }))
  assert.deepEqual(l, { label: 'A24 L5 x', lane: 2, port: 3091, taken: Date.UTC(2026, 10, 15, 6, 0, 0), pid: 4242 })
  assert.equal(parseLock('label=x\nlane=1\nport=3090\ntaken=2026-11-14T19:00:00.0000000Z\n').pid, null, 'the old lock.ps1 format')
  assert.equal(parseLock('\uFEFFlabel=x\r\nlane=1\r\n').label, 'x')
  assert.equal(parseLock('').taken, null)
})

test('holderState: a live pid holds, a dead pid is gone, a lock without a pid is judged by the lane and its age', () => {
  const now = 1_800_000_000_000
  const at = ms => ({ label: 'x', lane: 1, port: 1, taken: now - ms, pid: null })
  assert.equal(holderState({ ...at(0), pid: 7 }, { alive: () => true, now }), 'live')
  assert.equal(holderState({ ...at(0), pid: 7 }, { alive: () => false, now }), 'gone')
  assert.equal(holderState({ ...at(10 * 3600000), pid: 7 }, { alive: () => true, now }), 'live', 'a live process holds however long')
  assert.equal(holderState(at(60000), { now }), 'live', 'just taken by hand: its holder may still be starting the lane')
  assert.equal(holderState(at(NO_PID_GRACE_MS + 1000), { now }), 'gone', 'no pid, no server, older than the grace')
  assert.equal(holderState(at(NO_PID_GRACE_MS + 1000), { now, laneBusy: true }), 'live', 'the lane server runs')
  assert.equal(holderState(at(NO_PID_MAX_MS + 1000), { now, laneBusy: true }), 'gone', 'never trusted past the maximum')
  assert.equal(holderState({ ...at(0), taken: null }, { now }), 'gone', 'no time at all')
  assert.equal(LOCK_POLL_MS, 2 * 60000); assert.equal(LOCK_WAIT_MS, 40 * 60000)
})

test('acquireLock: free lane, exclusive create, release only by the holder', async () => {
  const { dir, cfg } = tempLane()
  try {
    assert.equal(readLock(cfg), null)
    const a = await acquireLock(cfg, 'first', { pid: process.pid })
    assert.deepEqual({ ok: a.ok, tookOver: a.tookOver }, { ok: true, tookOver: null })
    assert.equal(parseLock(readFileSync(cfg.lockFile, 'utf8')).pid, process.pid)
    assert.equal(createLock(cfg, 'second', 1), false, 'the file exists: no second winner')
    assert.equal(releaseLock(cfg, { pid: process.pid + 1 }), false, 'not ours: left alone')
    assert.ok(existsSync(cfg.lockFile))
    assert.equal(releaseLock(cfg, { pid: process.pid }), true)
    assert.equal(existsSync(cfg.lockFile), false)
    assert.equal(releaseLock(cfg), false, 'nothing to release')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('acquireLock waits for a live holder (every 2 minutes) and gives up only after the wait', async () => {
  const { dir, cfg } = tempLane()
  try {
    createLock(cfg, 'a fix runner', 111)
    let clock = 0; const sleeps = []; const said = []
    const opts = { pid: 222, alive: p => p === 111, now: () => clock, log: t => said.push(t), sleep: async ms => { sleeps.push(ms); clock += ms } }
    // the holder stays: LANE BUSY after the whole wait, never at once
    const busy = await acquireLock(cfg, 'L9', { ...opts, waitMs: 6 * 60000 })
    assert.equal(busy.ok, false)
    assert.match(busy.holder, /a fix runner, pid 111/u)
    assert.deepEqual(sleeps, [120000, 120000, 120000], 'looked every 2 minutes for 6 minutes')
    assert.equal(busy.waitedMs, 6 * 60000)
    assert.equal(said.length, 1, 'the wait is announced once')
    assert.equal(parseLock(readFileSync(cfg.lockFile, 'utf8')).pid, 111, 'the holder lock is untouched')
    // the holder releases during the wait: the lane is taken on the next look
    clock = 0; sleeps.length = 0
    const got = await acquireLock(cfg, 'L9', { ...opts, sleep: async ms => { sleeps.push(ms); clock += ms; if (sleeps.length === 2) rmSync(cfg.lockFile) } })
    assert.deepEqual({ ok: got.ok, waitedMs: got.waitedMs, tookOver: got.tookOver }, { ok: true, waitedMs: 240000, tookOver: null })
    assert.equal(parseLock(readFileSync(cfg.lockFile, 'utf8')).pid, 222)
    // no wait asked (the lane proof): busy at once
    clock = 0; sleeps.length = 0
    const now0 = await acquireLock(cfg, 'proof', { ...opts, pid: 333, alive: p => p === 222, waitMs: 0 })
    assert.equal(now0.ok, false); assert.equal(sleeps.length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('acquireLock takes over a lock whose holder process is gone', async () => {
  const { dir, cfg } = tempLane()
  try {
    createLock(cfg, 'killed by the pause', 111)
    const said = []
    const got = await acquireLock(cfg, 'L13', { pid: 222, alive: () => false, log: t => said.push(t), sleep: async () => { throw new Error('must not wait for a gone holder') } })
    assert.equal(got.ok, true)
    assert.match(got.tookOver, /killed by the pause, pid 111/u)
    assert.equal(parseLock(readFileSync(cfg.lockFile, 'utf8')).label, 'L13')
    assert.match(said[0], /holder is gone/u)
    // a lock by hand with no pid, old, and no lane server: taken over too
    writeFileSync(cfg.lockFile, 'label=by hand\nlane=9\nport=3999\ntaken=2020-01-01T00:00:00.000Z\n')
    const again = await acquireLock(cfg, 'L13 again', { pid: 333 })
    assert.equal(again.ok, true); assert.match(again.tookOver, /by hand, no pid/u)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('run.mjs and lock.ps1 follow the same lock rules', () => {
  const scen = src('lib/scenario.mjs')
  assert.match(scen, /await acquireLock\(cfg, label \?\? `scenario \$\{mod\.meta\.id\}`/u)
  assert.doesNotMatch(scen, /lock\.ps1/u, 'the scenario runner takes the lock itself (with its own pid)')
  assert.match(scen, /if \(got\.tookOver\) \{[\s\S]{0,600}await shutdown\(cfg\)[\s\S]{0,200}r\.stopServer\(\)/u, 'what a gone holder left running on the lane is stopped first')
  assert.match(scen, /if \(!skipLock && !releaseLock\(cfg\)\)/u)
  const ps = src('lock.ps1')
  for (const want of ['[int]$HolderPid', '[int]$Wait', 'pid=$HolderPid', "'gone'", '$ageMin -le 360', '$ageMin -lt 15', 'FileMode]::CreateNew']) assert.ok(ps.includes(want), `lock.ps1 has ${want}`)
  assert.match(src('scenarios/parallel.mjs'), /'--lock-wait', '0'/u, 'the lane proof never waits for a lane')
  assert.match(src('scenarios/run.mjs'), /lockWaitMs: waitMin \* 60000/u)
})

/* ------------------------------------------------------------------ L2: 120 minutes in total */

test('l2Budget: 120 minutes in total, baseline included', () => {
  assert.deepEqual(l2Budget(), { total: 120, run: 60, baseline: 50, shortened: false })
  assert.ok(60 + 50 + L2_OVERHEAD_MIN <= 120)
  // the old lengths (75 + 75) no longer fit: the baseline gives way first, then the run
  assert.deepEqual(l2Budget({ run: 75, baseline: 75 }), { total: 120, run: 75, baseline: 35, shortened: true })
  assert.deepEqual(l2Budget({ run: 105, baseline: 75 }), { total: 120, run: 100, baseline: 10, shortened: true })
  for (const b of [l2Budget({ run: 300, baseline: 300 }), l2Budget({ total: 90 }), l2Budget({ total: '120', run: '60', baseline: '50' })]) assert.ok(b.run + b.baseline + L2_OVERHEAD_MIN <= b.total, JSON.stringify(b))
  assert.deepEqual(l2Budget({ total: undefined, run: 'x', baseline: -1 }), l2Budget(), 'bad values fall back to the defaults')
  assert.equal(l2meta.minutes, 120); assert.equal(l2meta.maxMinutes, 125)
  const l02 = src('scenarios/L02-long-run.mjs')
  assert.match(l02, /const hardEnd = r\.t0 \+ \(BUDGET\.total - 4\) \* 60000/u)
  assert.match(l02, /while \(\(Date\.now\(\) - t0 - lost\) \/ 60000 < MIN && Date\.now\(\) < hardEnd\)/u, 'failed waits are given back, never past hardEnd')
  assert.doesNotMatch(l02, /timeout: 40 \* 60000|sleep\(10 \* 60000\)|timeout: 1800000 \}/u, 'no wait of the old lengths is left uncut')
  // a baseline turn the window cuts is not an early end
  assert.match(l02, /if \(s < 0 && used\(\) < BASE_MIN\) rec\.ended = /u)
})

/* ------------------------------------------------------------------ D.2 budgets the host measures */

test('bodyFetchVerdicts: median patch under 4 KB and answers under 5 ms, never a silent pass', () => {
  const counter = (h, n) => (typeof h?.[n] === 'number' ? h[n] : null)
  const names = v => v.map(x => x.name)
  const ok = bodyFetchVerdicts(counter, { patchBytesMedian: 812, patchBytesMax: 3000, fetchMsMedian: 0.4, fetchMsMax: 2 }, { patches: 40 })
  assert.deepEqual(names(ok), [PATCH_CHECK, FETCH_CHECK]); assert.deepEqual(ok.map(x => x.status), ['ok', 'ok'])
  assert.deepEqual(bodyFetchVerdicts(counter, { patchBytesMedian: PATCH_MEDIAN_MAX, fetchMsMedian: FETCH_MS_MAX }, { patches: 40 }).map(x => x.status), ['fail', 'fail'], 'the limits are "under"')
  assert.deepEqual(bodyFetchVerdicts(counter, {}, { patches: 40 }).map(x => x.status), ['pending', 'pending'], 'a host that serves neither')
  assert.deepEqual(bodyFetchVerdicts(counter, { patchBytesMedian: 0, fetchMsMedian: 0 }, { patches: 0 }).map(x => x.status), ['fail', 'fail'], 'no patch answer: not exercised')
  assert.deepEqual(bodyFetchVerdicts(counter, { patchBytesMedian: 0, fetchMsMedian: 0 }, { patches: 0, need: false }).map(x => x.status), ['pending', 'pending'])
})

test('kitRateVerdict: the host calls of every steady minute, six at most (details in test/a3.test.mjs)', () => {
  const steady = host => [0, 1, 2, 3, 4].map(i => ({ t: i * 60000, host, bursts: 7, total: host + 9 }))
  assert.equal(kitRateVerdict(steady(KIT_PER_MIN_MAX)).status, 'ok')
  assert.equal(kitRateVerdict(steady(KIT_PER_MIN_MAX + 1)).status, 'fail')
  assert.equal(kitRateVerdict([]).status, 'pending', 'no reading')
  assert.equal(kitRateVerdict(steady(2), { most: 14 }).detail.busiestMinuteOfTheHostStart, 14)
  assert.equal(kitRateVerdict([]).name, KIT_RATE_CHECK)
  const r = new ScenarioRun({ id: 'LX', title: 't', proves: 'p', needs: [], minutes: 1, server: {} }, laneConfig(2))
  recordVerdicts(r, [kitRateVerdict(steady(7)), kitRateVerdict([{ t: 0, total: 3 }, { t: 60000, total: 4 }])], 'campaign')
  assert.deepEqual(r.checks.map(c => [c.name.startsWith('campaign: host kit calls'), c.ok, !!c.pending, c.on ?? null]), [[true, false, false, 'product'], [true, false, true, 'product']], 'a figure the host does not serve is the host to act on, too')
  // L2 no longer leaves the two body-fetch figures pending, and L6 asserts the kit rate
  assert.doesNotMatch(src('scenarios/L02-long-run.mjs'), /the host counts no patch bytes or answer times/u)
  assert.match(src('scenarios/L06-js-to-ts.mjs'), /recordVerdicts\(r, kitRateVerdict\(kit, \{ most, hostMost \}\), 'campaign'\)/u)
})

/* ------------------------------------------------------------------ the report: who has to act on a failure */

test('checks carry a hint, and the report sorts failures for the judge', () => {
  const r = new ScenarioRun({ id: 'LX', title: 't', proves: 'p', needs: [], minutes: 1, server: {} }, laneConfig(2))
  r.check('a', true, '')
  r.check('the model answered', false, 'no', { on: 'model' })
  r.check('the pane shows it', false, 'no', { on: 'product' })
  r.pending('a selector', 'missing', { on: 'script' })
  r.check('no hint', false, 'x')
  assert.deepEqual(r.checks.map(c => c.on ?? null), [null, 'model', 'product', 'script', null])
  assert.deepEqual(CAUSES, ['product', 'model', 'script', 'env'])
  const lines = triageLines(r.checks, ['C:/x/model-trace.json'])
  const text = lines.join('\n')
  assert.match(text, /## Failure triage/u)
  assert.match(text, /model mistake the product did not handle/u)
  assert.match(text, /one-off model flake/u)
  assert.match(text, /\| the model answered \| FAIL \| model \|/u)
  assert.match(text, /\| a selector \| pending \| script \|/u)
  assert.match(text, /\| no hint \| FAIL \| unsorted \|/u)
  assert.match(text, /model-trace\.json/u)
  assert.doesNotMatch(text, /\| a \|/u, 'a passed check is not listed')
  assert.deepEqual(triageLines([{ name: 'a', ok: true }]), [], 'no section when everything passed')
})

test('traceOf: what the model did, with errors and neutral texts', () => {
  const calls = [
    { name: 'read', args: '{"path":"src/a.js"}', callId: 'c1', time: 10 },
    { name: 'apply_patch', args: '{"input":"*** Begin Patch"}', callId: 'c2', time: 20 },
    { name: 'bash', args: 'curl -H "Authorization: Bearer abcdefghijklmnop" https://x', callId: 'c3', time: 30 },
  ]
  const results = [
    { time: 21, data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'Error: denied by the guard' }] } } },
    { time: 31, data: { message: { toolCallId: 'c3', content: 'ok' } } },
    { time: 1, data: { message: { toolCallId: 'c0', isError: true, content: 'before the run' } } },
  ]
  const said = [{ time: 5, data: { message: { content: [{ type: 'text', text: 'old' }] } } }, { time: 40, data: { message: { content: [{ type: 'text', text: 'The tool refused.' }, { type: 'tool_use' }] } } }]
  const t = traceOf('session-1', calls, results, said, { since: 8 })
  assert.equal(t.toolCalls, 3); assert.deepEqual(t.byName, { read: 1, apply_patch: 1, bash: 1 })
  assert.equal(t.toolErrors, 1); assert.deepEqual(t.lastErrors[0], { time: 21, tool: 'apply_patch', text: 'Error: denied by the guard' })
  assert.equal(t.requests, 1); assert.equal(t.lastText, 'The tool refused.')
  assert.doesNotMatch(JSON.stringify(t), /abcdefghijklmnop/u, 'a token in a tool argument never reaches the trace')
  assert.deepEqual(traceOf('s', null, null, null), { sid: 's', requests: null, toolCalls: null, byName: {}, lastCalls: [], toolErrors: 0, lastErrors: [], lastText: null })
  // the end of the model text is redacted too (it was written as it came), and nothing else of it is changed or cut
  const leak = [{ time: 50, data: { message: { content: [{ type: 'text', text: 'I ran it with\nAuthorization: Bearer zyxwvutsrqponmlk and the key sk-abcdefgh12345678,\nthen opened http://127.0.0.1:3091/?token=SECRETVALUE1.' }] } } }]
  const lt = traceOf('s', [], [], leak, { since: 0 }).lastText
  assert.doesNotMatch(lt, /zyxwvutsrqponmlk|sk-abcdefgh12345678|SECRETVALUE1/u, 'a key or token the model wrote never reaches model-trace.json')
  assert.match(lt, /^I ran it with\nAuthorization: Bearer \[redacted\] and the key \[redacted\],\nthen opened http:\/\/127\.0\.0\.1:3091\/\?token=\[redacted\]$/u, 'only the secrets are replaced: line breaks and the rest stay')
  const long = traceOf('s', [], [], [{ time: 1, data: { message: { content: [{ type: 'text', text: `${'word '.repeat(400)}end` }] } } }]).lastText
  assert.equal(long.length, 1200, 'the last 1,200 characters, not cut to the 300 of a report text'); assert.ok(long.endsWith('end'))
  assert.equal(redact(null), null); assert.equal(neutralText('a   b\n token=abc12345 '), 'a b token=[redacted]')
  // the trace is saved when a run is not PASS, after the server stopped
  const scen = src('lib/scenario.mjs')
  assert.ok(scen.indexOf('r.stopServer()') < scen.lastIndexOf('r.modelTrace()'))
})

test('rig PowerShell scripts never run under a pipe (start.ps1 hung spawnSync until its timeout)', () => {
  const scen = src('lib/scenario.mjs')
  const ps = scen.slice(scen.indexOf('const ps = (args, what) => {'), scen.indexOf('export const CAUSES'))
  assert.match(ps, /stdio: \['ignore', fd, fd\]/u)
  assert.doesNotMatch(ps, /encoding: 'utf8', timeout/u)
})

/* ------------------------------------------------------------------ the foreground pane and the composer */

test('the foreground right sidebar never matches a root inside a hidden session container', () => {
  assert.equal(RIGHT, '[data-sidebar-right-session]:not([hidden]):not([hidden] *)')
  const app = src('lib/app.mjs')
  assert.match(app, /const pane = page\.locator\(SEL\.pane\)\.filter\(\{ visible: true \}\)\.first\(\)/u, 'openPane waits for the visible root')
})

test('send() accepts the composer button under both of its names', () => {
  assert.ok(SUBMIT_NAMES.test('Send message')); assert.ok(SUBMIT_NAMES.test('Queue message'))
  assert.ok(!SUBMIT_NAMES.test('Stop generating')); assert.ok(!SUBMIT_NAMES.test('Send message now'))
  const app = src('lib/app.mjs')
  const fn = app.slice(app.indexOf('export async function send('), app.indexOf('export async function slashCommand('))
  assert.match(fn, /getByRole\('button', \{ name: SUBMIT_NAMES \}\)/u)
  assert.match(fn, /return how\n\}/u)
  assert.match(fn, /throw new Error\(`the composer shows no enabled/u, 'a missing button is named, never a 30 s click timeout')
})

/* ------------------------------------------------------------------ the network probe */

test('refused requests are listed by place, every distinct one, with no query', () => {
  assert.equal(requestPlace('http://127.0.0.1:3091/?token=SECRET'), '127.0.0.1:3091/')
  assert.equal(requestPlace('nope'), 'not a URL')
  const bad = [
    { url: 'https://example.com/a?x=1', reason: 'other host example.com' },
    { url: 'https://example.com/a?x=2', reason: 'other host example.com' },
    { url: 'http://127.0.0.1:3091/odd', reason: 'same-origin /odd is neither an AIDLC route nor the control stream' },
  ]
  assert.deepEqual(refusedPlaces(bad).map(p => [p.place, p.count]), [['example.com/a', 2], ['127.0.0.1:3091/odd', 1]])
  assert.ok(APP_PATHS.includes('/api') && APP_PATHS.includes('/plugins') && !APP_PATHS.includes('/'), 'the root path is never a control path (it would allow everything)')
  const common = src('scenarios/common.mjs')
  assert.match(common, /const from = real \? Math\.max\(since, r\.paneSince \?\? 0\) : since/u, 'real mode judges from the moment the pane was shown')
  assert.match(common, /r\.paneSince \?\?= Date\.now\(\)\n\s+const how = await openPane\(r\.page\)/u)
  assert.match(src('lib/scenario.mjs'), /this\.paneSince = null/u, 'a new page resets the mark')
})

test('classifyRequests: app shell traffic passes as control traffic, another host is refused and listed', { skip: !existsSync(join(laneTable().cortex, 'integrations', 'aidlc', '.cache', 'dev', 'probe-network.mjs')) && 'probe-network.mjs is not built' }, async () => {
  const { classifyRequests } = await import('../lib/probes.mjs')
  const page = 'http://127.0.0.1:3091/'
  const rows = ['/?token=x', '/', '/plugins/??a.client.js', '/assets/index.js', '/api/session/prompt', '/api/aidlc/snapshot?session=s&since=3', '/api/remote.mux'].map(p => ({ url: `http://127.0.0.1:3091${p}` }))
  // without the app's own paths every shell request was refused (the wave 9 false FAIL of every live scenario)
  const before = await classifyRequests(rows, page, 'real')
  assert.ok(before.refused >= 4)
  // GET / belongs to the page load, which the probe leaves out by time; the rest passes
  const after = await classifyRequests(rows.slice(2), page, 'real', APP_PATHS)
  assert.deepEqual({ refused: after.refused, aidlc: after.aidlc }, { refused: 0, aidlc: 1 })
  const leak = await classifyRequests([...rows.slice(2), { url: 'https://telemetry.example.com/v1?id=1' }, { url: 'https://telemetry.example.com/v1?id=2' }], page, 'real', APP_PATHS)
  assert.equal(leak.refused, 2); assert.deepEqual(leak.places.map(p => [p.place, p.count]), [['telemetry.example.com/v1', 2]])
  const scripted = await classifyRequests(rows, page, 'scripted')
  assert.equal(scripted.refused, 1, 'on the scripted source an AIDLC route request is the refused one')
})

/* ------------------------------------------------------------------ transcript cards */

test('noticesIn: AIDLC cards are counted from the session log', () => {
  const recs = [
    { time: 5, data: { source: { kind: 'aidlc', form: 'notice', summary: 'AIDLC could plan this request' }, message: { content: [{ type: 'text', text: 'This looks like work that needs a plan.' }] } } },
    { time: 6, data: { source: { kind: 'user' }, message: { content: 'This looks like work that needs a plan.' } } },
    { time: 7, data: { source: { kind: 'aidlc', form: 'reminder', summary: 'x' }, message: { content: 'state' } } },
    { time: 1, data: { source: { kind: 'aidlc', form: 'notice', summary: 'old' }, message: { content: 'before' } } },
  ]
  assert.deepEqual(noticesIn(recs, 2), [{ time: 5, summary: 'AIDLC could plan this request', text: 'This looks like work that needs a plan.' }])
  assert.deepEqual(noticesIn(null), [])
  assert.equal(recordText({ data: { message: { content: ['a', { text: 'b' }, {}] } } }), 'a b')
})

/* ------------------------------------------------------------------ scenario facts */

test('L1 runFacts: agents from the agent records, a passed implementation gate from a task or the Done card', () => {
  const task = (status, imp) => ({ status, gates: [{ key: 'design', status: 'pass' }, { key: 'implementation', status: imp }] })
  const full = {
    tasks: [task('complete', 'pass'), task('in_progress', 'running'), task('pending', 'pending')],
    health: { check: { gates: { implementation: 'PASS' } }, activity: { events: 9, agents: 3, tokens: 0 } }, now: { kind: 'working' },
  }
  const tag = (seq, agentId, role) => ({ seq, type: 'plugin:aidlc/agent', data: { op: 'tag', agentId, tag: { agentId, role, display: role } } })
  const end = (seq, agentId) => ({ seq, type: 'plugin:aidlc/agent', data: { op: 'end', agentId, outcome: 'done' } })
  const recs = [tag(1, 'root', 'orchestrator'), tag(2, 'a1', 'developer'), end(3, 'a1'), tag(4, 'a2', 'test-author'), tag(5, 'a1', 'developer')]
  assert.deepEqual(runFacts(full, recs), { tasks: 3, complete: 1, impPassedTasks: 1, checkImplementation: 'PASS', subagents: 2, live: 2, activityAgents: 3, nowKind: 'working' })
  assert.equal(runFacts(full, null).live, 3, 'without readable records the snapshot activity count stands in')
  assert.equal(implementationPassed(runFacts(full, recs)), true)
  assert.equal(implementationPassed(runFacts({ tasks: [task('in_progress', 'running')], health: { check: { gates: { implementation: 'FAIL' } } } })), false)
  assert.equal(implementationPassed(runFacts({ tasks: [], health: { check: { gates: { implementation: 'PASS' } } }, now: { kind: 'working' } })), false,
    'the project check alone is PASS at Intake with zero tasks (L1-aw1): not a passed gate')
  assert.equal(implementationPassed(runFacts({ tasks: [task('complete', 'skip')], now: { kind: 'done' } })), true, 'the Done card with a task under Complete')
  assert.equal(implementationPassed(runFacts({ tasks: [], now: { kind: 'done' } })), false, 'a Done card with no task complete is not a passed gate')
  assert.deepEqual(runFacts(null), { tasks: 0, complete: 0, impPassedTasks: 0, checkImplementation: null, subagents: 0, live: 0, activityAgents: null, nowKind: null })
  const l1 = src('scenarios/L01-blank-feature.mjs')
  assert.doesNotMatch(l1, /IMP_PASSED/u, 'no wait on a pane sentence a finished run never shows')
  assert.ok(l1.indexOf('await promptNoWait(r, FEATURE)') < l1.indexOf('if (!(await setUp(r))) return'), 'the request is not waited for before the setup click')
  assert.match(l1, /r\.pending\('design approval by click', 'OPEN BLOCKER/u, 'no card under Light is an open blocker, never a pass')
})

test('L4: tier 1 data and the time labels are read from the real pane text', () => {
  const broken = `seeded, standard profile, 0 of 1 tasks complete Now The kit is not answering Retry the kit Show kit path 2 ${FIXTURE_TASK} Last gate check never, the kit stopped No gate results yet`
  assert.deepEqual(tier1Shown(broken), { title: true, count: true })
  assert.deepEqual(tier1Shown('Task 2 task-2'), { title: false, count: false }, 'the old "Task N" match never held on the real row')
  assert.equal(timeLabels(broken, { hasResult: false }).ok, true, 'the decided no-time wording')
  assert.equal(timeLabels('header, as of Gate results as of', { hasResult: false }).ok, false, '"as of" with no clock')
  assert.equal(timeLabels('Last gate check , before the kit stopped', { hasResult: false }).ok, false, 'a time line that starts with its comma')
  assert.equal(timeLabels('Gate results as of 14:05 Last gate check 14:05, before the kit stopped', { hasResult: true }).ok, true)
  assert.equal(timeLabels('Last gate check never, the kit stopped', { hasResult: true }).ok, false, 'a result exists but no "as of HH:MM"')
  assert.equal(timeLabels('nothing about gates', { hasResult: false }).ok, false)
})

test('L5 and L6 read detection from the detect record', () => {
  assert.equal(detectsCppToRust({ data: { kind: 'translation', pair: { from: 'C++', to: 'Rust' }, stopped: false } }), true)
  assert.equal(detectsCppToRust({ data: { kind: 'translation', pair: { from: 'C++', to: 'Rust' }, stopped: true } }), false)
  assert.equal(detectsCppToRust({ data: { kind: 'general', pair: null } }), false)
  assert.equal(detectsJsToTs({ data: { kind: 'translation', pair: { from: 'JavaScript', to: 'TypeScript' }, stopped: false } }), true)
  assert.equal(detectsJsToTs({ data: { kind: 'translation', pair: { from: 'C++', to: 'Rust' } } }), false)
  // the "off" screen's own example text can no longer pass the detection check
  assert.doesNotMatch(src('scenarios/L05-cpp-to-rust.mjs'), /waitPane\(r, 'detection[^\n]*s\.text/u)
  assert.doesNotMatch(src('scenarios/L06-js-to-ts.mjs'), /waitPane\(r, 'detection[^\n]*s\.text/u)
})

test('L7 startFacts: what one request did, from the session log', () => {
  const notice = (summary, text) => ({ summary, text })
  const started = startFacts({ activate: [{ data: { on: true, by: 'auto', reason: 'The request needs a plan (checked with the session model)' } }], detect: [], notices: [] })
  assert.deepEqual(started, { activated: true, byModel: true, detected: false, cards: 0, mentions: 0, stopped: 0 })
  const byScore = startFacts({ activate: [{ data: { on: true, by: 'auto', reason: 'You asked to build a feature.' } }] })
  assert.deepEqual([byScore.activated, byScore.byModel], [true, false])
  const mention = startFacts({ activate: [{ data: { on: false } }], notices: [notice('AIDLC could plan this request', 'This looks like work that needs a plan. Say "/aidlc on" ...')] })
  assert.deepEqual([mention.activated, mention.mentions], [false, 1])
  const camp = startFacts({ detect: [{ data: { kind: 'translation', stopped: false } }], notices: [notice('Translation campaign detected: JavaScript to TypeScript, 263 lines in 9 files.', 'Translation campaign detected: ...'), notice('Campaign stopped.', 'Campaign stopped. Nothing was deleted.')] })
  assert.deepEqual([camp.detected, camp.cards, camp.stopped], [true, 1, 1])
  assert.equal(startFacts({ detect: [{ data: { kind: 'translation', stopped: true } }] }).detected, false)
  assert.deepEqual(BORDERLINE.map(b => b.start), [true, false], 'one yes and one no')
  // the suppression check cannot pass when no campaign existed first
  assert.match(src('scenarios/L07-detection.mjs'), /if \(!hadCampaign\) r\.check\(SUPPRESS, false, 'not exercised/u)
})

test('L8 quietRun: a long frame gap with no long task is the machine, not the pane', () => {
  assert.equal(quietRun({ maxdt: 3313 }, { count: 0, over50: 0 }).quiet, false)
  assert.equal(quietRun({ maxdt: 3313 }, { count: 2, over50: 2 }).quiet, true, 'a long task explains the gap: the pane is judged')
  assert.equal(quietRun({ maxdt: QUIET_GAP_MS }, { count: 0, over50: 0 }).quiet, true)
  assert.equal(quietRun(null, null).quiet, true)
  const l8 = src('scenarios/L08-rapid-updates.mjs')
  assert.ok(l8.indexOf('await nowWhole(r, `${label} final`)') < l8.indexOf('await r.shot(`final-${label}`'), 'the final picture waits for the pane to rest')
})

test('nowWholeFn: a Now card cut by a clipping ancestor is reported', () => {
  const rect = (top, bottom) => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top })
  const el = (o = {}) => ({ childNodes: o.text ? [{ nodeType: 3, textContent: o.text }] : [], textContent: o.text ?? '', className: o.cls ?? '', tagName: 'DIV', dataset: o.dataset ?? {}, parentElement: o.parent ?? null, getBoundingClientRect: () => o.rect, _style: o.style ?? { overflowX: 'visible', overflowY: 'visible' }, querySelectorAll: () => o.kids ?? [], contains: () => true })
  const clip = el({ cls: 'nowbox', rect: rect(0, 60), style: { overflowX: 'visible', overflowY: 'hidden' } })
  const line = el({ text: 'Nothing needed from you.', rect: rect(50, 70), parent: null })
  const now = el({ rect: rect(0, 70), parent: clip, kids: [line], dataset: { kind: 'done' } })
  line.parentElement = now
  let layoutMoving = false
  const root = { querySelector: () => now, contains: () => true, hasAttribute: n => n === 'data-aidlc-moving' && layoutMoving }
  const g = globalThis; const saved = { document: g.document, getComputedStyle: g.getComputedStyle, window: g.window }
  g.document = { querySelector: () => root, getAnimations: () => [] }; g.getComputedStyle = e => e._style; g.window = { innerHeight: 900 }
  try {
    const cut = nowWholeFn({ pane: 'p', now: 'n' })
    assert.equal(cut.present, true); assert.equal(cut.moving, 0); assert.equal(cut.kind, 'done')
    assert.ok(cut.cut.some(c => c.text === 'Nothing needed from you.' && c.by === 'nowbox'), JSON.stringify(cut.cut))
    clip.getBoundingClientRect = () => rect(0, 80)
    assert.deepEqual(nowWholeFn({ pane: 'p', now: 'n' }).cut, [], 'whole once the container is tall enough')
    g.document.getAnimations = () => [{ playState: 'running', effect: { target: now, getComputedTiming: () => ({ iterations: 1 }) } }, { playState: 'running', effect: { target: now, getComputedTiming: () => ({ iterations: Infinity }) } }]
    assert.equal(nowWholeFn({ pane: 'p', now: 'n' }).moving, 1, 'a looping spinner is not movement')
    // the pane's layout motion runs on its own frame clock (no Web Animation): the root's data-aidlc-moving says so
    g.document.getAnimations = () => []
    const still = nowWholeFn({ pane: 'p', now: 'n' })
    assert.deepEqual([still.moving, still.layoutMoving], [0, false])
    assert.equal(atRest(still, nowWholeFn({ pane: 'p', now: 'n' })), true, 'attribute absent on both reads, same place: settled')
    layoutMoving = true
    const folding = nowWholeFn({ pane: 'p', now: 'n' })
    assert.deepEqual([folding.moving, folding.layoutMoving], [1, true], 'blocks still fold although no animation runs')
    assert.deepEqual(folding.rect, still.rect, 'the Now card itself does not move meanwhile')
    assert.equal(atRest(still, folding), false, 'attribute present on the second read: not settled')
    assert.equal(atRest(folding, still), false, 'attribute present on the first read: not settled')
    layoutMoving = false
    assert.equal(atRest(still, { ...still, rect: [still.rect[0] + 4, still.rect[1]] }), false, 'the rect comparison is kept')
    assert.equal(atRest(null, still), false, 'one read alone never settles')
    assert.equal(atRest({ present: false, moving: 0, rect: null }, { present: false, moving: 0, rect: null }), false)
    const common = src('scenarios/common.mjs')
    assert.match(common, /const still = atRest\(prev, last\)\n\s+prev = last\n/u, 'settledNow compares two whole reads')
  } finally { g.document = saved.document; g.getComputedStyle = saved.getComputedStyle; g.window = saved.window }
})

test('L13 boardPhrase: the progress board phrase of an apply_patch call (A14)', () => {
  const two = JSON.stringify({ input: '*** Begin Patch\n*** Update File: src/a.js\n@@\n+// checked\n*** Update File: src/b.js\n@@\n+// checked\n*** End Patch' })
  assert.equal(boardPhrase(two), 'Patching 2 files')
  assert.equal(boardPhrase(JSON.stringify({ input: '*** Begin Patch\n*** Add File: docs/new.md\n+x\n*** End Patch' })), 'Creating new.md')
  assert.equal(boardPhrase(JSON.stringify({ input: '*** Begin Patch\n*** Delete File: src\\old.js\n*** End Patch' })), 'Deleting old.js')
  assert.equal(boardPhrase(JSON.stringify({ input: '*** Begin Patch\n@@ broken\n' })), 'Patching files')
  assert.equal(boardPhrase('not json *** Update File: x.js\\n'), 'Patching files', 'a header must start its line')
  // the rig phrase agrees with A14's own builder, when the progress board is built
  const built = join(laneTable().cortex, 'integrations', 'progress-board', 'lib', 'board.js')
  if (existsSync(built)) return import(pathToFileURL(built).href).then(m => { for (const a of [two, JSON.stringify({ input: '*** Begin Patch\n*** Add File: docs/new.md\n+x\n*** End Patch' }), JSON.stringify({ input: '*** Begin Patch\n@@ broken\n' })]) assert.equal(boardPhrase(a), m.describeTool('apply_patch', JSON.parse(a))) })
})

/* ------------------------------------------------------------------ the prompts score where the scenarios need them */

const DETECT = join(laneTable().cortex, 'integrations', 'aidlc', 'lib', 'detect', 'index.js')
test('scenario prompts score in the band their scenario needs (offline, the built detector)', { skip: !existsSync(DETECT) && 'integrations/aidlc/lib is not built' }, async () => {
  const d = await import(pathToFileURL(DETECT).href)
  const summary = dir => {
    if (!dir) return d.summarizeEntries([])
    const out = []
    const walk = p => { for (const e of readdirSync(p, { withFileTypes: true })) { const f = join(p, e.name); if (e.isDirectory()) { if (!/^(node_modules|\.git|target)$/u.test(e.name)) walk(f) } else out.push({ path: relative(dir, f), lines: readFileSync(f, 'utf8').split('\n').length }) } }
    walk(dir); return d.summarizeEntries(out)
  }
  const js = summary(join(RIG_ROOT, 'fixtures', 'js-units')), none = summary(null)
  const cpp = summary(join(laneTable().cortex, 'integrations', 'aidlc', 'test', 'fixtures', 'corpus', 'cpp', 'json11'))
  const general = (p, s) => d.scoreGeneral(p, s, {}).score, campaign = (p, s) => d.scoreIntent(p, s).score
  const ENTER = d.ENTER_POINTS / 100, BORDER = d.BORDERLINE_POINTS / 100
  // L3: the plan auto-starts (the old one held "tiny" and scored 0.40)
  assert.ok(general(L3_PLAN, none) >= ENTER, `L3 plan ${general(L3_PLAN, none)}`)
  assert.doesNotMatch(L3_PLAN, /\b(tiny|quick|just|minor)\b/iu)
  // L5 and L6: the campaign request enters by its score
  assert.ok(campaign(L5_REQUEST, cpp) >= ENTER, `L5 ${campaign(L5_REQUEST, cpp)}`)
  assert.ok(campaign(L6_REQUEST, js) >= ENTER, `L6 ${campaign(L6_REQUEST, js)}`)
  // L7: quiet prompts stay under the borderline on both tracks; the clear request enters; the borderline pair is
  // inside the band on the general track and silent on the campaign track; both suggest prompts could draw a mention
  for (const p of QUIET) assert.ok(general(p, js) < BORDER && campaign(p, js) < BORDER, `quiet "${p}": ${general(p, js)} / ${campaign(p, js)}`)
  assert.ok(campaign(CLEAR, js) >= ENTER, `L7 clear ${campaign(CLEAR, js)}`)
  for (const b of BORDERLINE) {
    assert.ok(general(b.text, js) >= BORDER && general(b.text, js) < ENTER, `borderline "${b.text.slice(0, 30)}": ${general(b.text, js)}`)
    assert.ok(campaign(b.text, js) < BORDER, 'no campaign reading of a borderline general prompt')
  }
  for (const p of SUGGEST) assert.ok(general(p, none) >= BORDER, `suggest "${p.slice(0, 30)}": ${general(p, none)}`)
})
