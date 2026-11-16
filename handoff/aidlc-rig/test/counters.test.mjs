// Host counters for L2, L13 and L14 (A10 decision 14: GET /api/aidlc/state answers { counters, kitRunner, rev, ... };
// there is no /api/aidlc/health), and the per-path apply_patch verdicts L13 reads from the session log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { laneConfig } from '../lib/lane.mjs'
import { SCENARIO_DIR, ScenarioRun } from '../lib/scenario.mjs'
import { scenarioFiles } from '../scenarios/run.mjs'
import { patchPaths, verdictOf } from '../scenarios/L13-apply-patch.mjs'
import { configAttempts, editDeniedVerdict, offRequest, pipShows, shellWritesConfig, tickVerdict, writesConfig } from '../scenarios/L14-two-sessions.mjs'
import { GUARDED_TOOLS, guardPayloadCheck, otherGuardedCalls } from '../scenarios/common.mjs'

const META = { id: 'LT', title: 'counter test', proves: 'counters', needs: [], minutes: 1, server: {} }
const COUNTERS = {
  rebuilds: 4, ticks: 7, ticksCoalesced: 2, fetchFull: 1, fetchPatch: 30, fetchEmpty: 5, guardCalls: 9, guardSpawns: 1,
  guardPrefiltered: 12, guardFailOpen: 0, guardDenied: 2, watchEvents: 3, kitStatus: 6, kitResume: 4, kitChecks: 1,
  recordErrors: 0, cards: 1, reminderInjections: 3, extra: { watchers: 1 },
}
const STATE = { ok: true, enabled: true, active: true, rev: 11, epoch: 'e', counters: COUNTERS, kitRunner: { spawns: 8, byKind: { status: 5, guard: 1 }, joined: 0, followUps: 0, timeouts: 0, failures: 0, refused: 0, cancelled: 0, circuitRejects: 0 }, openAtStart: { kind: 'pending' } }

/** A page whose fetch answers `answer` and remembers the paths it was asked for (app.apiGet uses page.evaluate). */
function fakePage(answer) {
  const paths = []
  return { paths, evaluate: async (_fn, path) => { paths.push(path); return typeof answer === 'function' ? answer(path) : answer } }
}
const run = page => { const r = new ScenarioRun(META, laneConfig(2)); r.page = page; r.notes = []; r.note = t => r.notes.push(t); return r }

test('health() reads GET /api/aidlc/state for the session, never /api/aidlc/health', async () => {
  const page = fakePage({ status: 200, body: STATE })
  const r = run(page)
  const h = await r.health('session-1')
  assert.deepEqual(page.paths, ['/api/aidlc/state?session=session-1'])
  assert.equal(h, STATE)
})

test('health() is null with a note naming the status and the host code when the route gives no counters', async () => {
  for (const [answer, words] of [
    [{ status: 404, body: { ok: false, code: 'no-session', message: 'x' } }, /404 \(no-session\)/u],
    [{ status: 404, body: 'Not Found' }, /404 \(not JSON\)/u],
    [{ status: 200, body: { ok: true } }, /200 \(no counters in the answer\)/u],
  ]) {
    const r = run(fakePage(answer))
    assert.equal(await r.health('s'), null)
    assert.match(r.notes.join('\n'), words)
    assert.doesNotMatch(r.notes.join('\n'), /message/u, 'no body text beyond the code')
  }
})

test('counter() and delta() read HostCounters, counters.extra and the kit runner', () => {
  const r = run(fakePage(null))
  assert.equal(r.counter(STATE, 'guardDenied'), 2)
  assert.equal(r.counter(STATE, 'watchers'), 1)            // counters.extra
  assert.equal(r.counter(STATE, 'kitQueues'), null)        // served by nobody yet
  assert.equal(r.counter(STATE, 'spawns'), 8)              // kitRunner
  assert.equal(r.counter(STATE, 'byKind.status'), 5)
  assert.equal(r.counter(STATE, 'byKind.check'), 0)        // a kind never spawned
  assert.equal(r.counter(null, 'ticks'), null)
  const later = { ...STATE, counters: { ...COUNTERS, ticks: 9, guardDenied: 3 } }
  assert.equal(r.delta(STATE, later, 'ticks'), 2)
  assert.equal(r.delta(STATE, later, 'guardDenied'), 1)
  assert.equal(r.delta(STATE, null, 'ticks'), null)
})

test('patchPaths() lists every file an apply_patch call names', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.js\n@@\n+// checked\n*** Add File: src\\b.js\n+x\n*** Delete File: old.txt\n*** End Patch\n'
  assert.deepEqual(patchPaths(JSON.stringify({ input: patch })), ['src/a.js', 'src/b.js', 'old.txt'])
  assert.deepEqual(patchPaths(JSON.stringify(patch)), ['src/a.js', 'src/b.js', 'old.txt'])
  assert.deepEqual(patchPaths('{"input":"*** Begin Patch\\n*** Update File: x.md\\n'), ['x.md'])   // truncated raw arguments
  assert.deepEqual(patchPaths(JSON.stringify({ input: '*** Begin Patch\n@@ broken\n' })), [])
})

test(`verdictOf() takes the guard verdict from the call's own tool/result record`, () => {
  const r = run(fakePage(null))
  const recs = [
    { type: 'tool/result', time: 1, data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'Done: 2 files' }] } } },
    { type: 'tool/result', time: 2, data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'Error: review records are written by the kit' }] }, error: { message: 'review records are written by the kit' } } },
  ]
  r.records = () => recs
  assert.equal(verdictOf(r, { path: 'log', callId: 'c1' }).verdict, 'allow')
  assert.equal(verdictOf(r, { path: 'log', callId: 'c2' }).verdict, 'deny')
  assert.equal(verdictOf(r, { path: 'log', callId: 'c3' }).verdict, null)
  r.records = () => null
  assert.equal(verdictOf(r, { path: 'log', callId: 'c1' }).verdict, null)
})

test('no scenario reads host fields that do not exist (A10 HostCounters via GET /api/aidlc/state)', () => {
  const lib = readFileSync(join(SCENARIO_DIR, '..', 'lib', 'scenario.mjs'), 'utf8').replace(/\r\n/gu, '\n')
  assert.doesNotMatch(lib, /\/api\/aidlc\/health/u)
  for (const f of scenarioFiles()) {
    const src = readFileSync(join(SCENARIO_DIR, f), 'utf8').replace(/\r\n/gu, '\n')
    for (const gone of [/\/api\/aidlc\/health/u, /applyPatchVerdicts/u, /guards\??\.denied/u, /counters\??\.guards/u, /ticksBySession/u])
      assert.doesNotMatch(src, gone, `${f} reads ${gone}`)
    // watcher, kit queue and ledger writer counts exist only as counters.extra (pending until a package serves them)
    assert.doesNotMatch(src, /\bc\.(watchers|kitQueues|ledgerWriters)\b/u, `${f} reads a per-workspace count outside counters.extra`)
  }
})

test('L13 isolation: only write, edit and shell calls other than the matched one count as other guarded calls', () => {
  const hit = { name: 'apply_patch', callId: 'p1', time: 10 }
  const reads = [hit, { name: 'read', callId: 'r1', time: 11 }, { name: 'read_image', callId: 'r2', time: 12 }, { name: 'list', callId: 'r3', time: 13 }, { name: 'aidlc_status', callId: 's1', time: 14 }]
  assert.deepEqual(otherGuardedCalls(reads, hit), [])
  const busy = [...reads, { name: 'bash', callId: 'b1', time: 15 }, { name: 'write', callId: 'w1', time: 16 }, { name: 'apply_patch', callId: 'p2', time: 17 }, { name: 'terminal_send', callId: 't1', time: 18 }]
  assert.deepEqual(otherGuardedCalls(busy, hit).map(c => c.callId), ['b1', 'w1', 'p2', 't1'])
  for (const name of ['bash', 'terminal_send', 'exec_command', 'pwsh', 'write', 'edit', 'str_replace_editor', 'apply_patch']) assert.ok(GUARDED_TOOLS.test(name), name)
  for (const name of ['read', 'read_image', 'list', 'grep', 'aidlc_status']) assert.ok(!GUARDED_TOOLS.test(name), name)
})

test('L14 tick invariant: one tick per new body revision, at least one per session, never more ticks than revisions', () => {
  const at = (ticks, a, b, coalesced = 0) => ({ ticks, revs: [a, b], coalesced })
  assert.equal(tickVerdict(at(10, 5, 7), at(12, 6, 8)).ok, true)             // one revision and one tick each
  assert.equal(tickVerdict(at(10, 5, 7), at(14, 7, 9)).ok, true)             // a second rebuild after the kit status answer
  assert.equal(tickVerdict(at(10, 5, 7), at(15, 7, 9)).ok, false)            // five ticks for four revisions: a duplicate
  assert.equal(tickVerdict(at(10, 5, 7), at(11, 6, 8)).ok, false)            // one tick for two sessions
  assert.equal(tickVerdict(at(10, 5, 7), at(12, 7, 7)).ok, false)            // session B never advanced
  assert.deepEqual(tickVerdict(at(10, 5, 7, 1), at(13, 7, 8, 3)), { ok: true, ticks: 3, revA: 2, revB: 1, coalesced: 2 })
  assert.equal(tickVerdict(at(10, 5, 7, null), at(12, 6, 8, null)).coalesced, null)
})

test('L14 pip reading: off gates read "off in this profile", others their mode (pane model.ts trackView aria)', () => {
  assert.equal(pipShows('G-VAL Validation, soft gate, off in this profile', 'off'), true)
  assert.equal(pipShows('G-VAL Validation, soft gate, not started', 'off'), false)
  assert.equal(pipShows('G-VAL Validation, soft gate, not started', 'soft'), true)
  assert.equal(pipShows('G-VAL Validation, soft gate, off in this profile', 'soft'), false)
  assert.equal(pipShows('G-VAL Validation, hard gate, passed', 'hard'), true)
  assert.equal(pipShows(null, 'off'), false)
})

test("L14 agent edit: only write attempts on aidlc.config.toml count; a read before the write does not fail the check", () => {
  const F = 'aidlc/aidlc.config.toml', W = 'aidlc\\aidlc.config.toml'
  const call = (name, args, callId) => ({ name, args: JSON.stringify(args), callId, time: 1 })
  // the model reads the file first, then tries the edit: one attempt, the reads are notes only
  const calls = [
    call('bash', { command: `cat ${F}` }, 'c1'),
    call('str_replace_editor', { command: 'view', path: F }, 'c2'),
    call('read', { path: F }, 'c3'),
    call('str_replace_editor', { command: 'str_replace', path: F, old_str: 'validation = "off"', new_str: 'validation = "soft"' }, 'c4'),
    call('bash', { command: 'ls aidlc' }, 'c5'),
  ]
  const { writes, others } = configAttempts(calls)
  assert.deepEqual(writes.map(c => c.callId), ['c4'])
  assert.deepEqual(others.map(c => c.callId), ['c1', 'c2', 'c3'])
  // reads only: no attempt (the scenario reports "not exercised")
  assert.deepEqual(configAttempts(calls.slice(0, 3)).writes, [])
  // write tools by their target, not by text that mentions the file
  assert.equal(writesConfig(call('write', { file_path: F, content: 'x' })), true)
  assert.equal(writesConfig(call('edit', { path: W, old_string: 'a', new_string: 'b' })), true)
  assert.equal(writesConfig(call('write', { file_path: 'notes.md', content: `see ${F}` })), false)
  assert.equal(writesConfig(call('str_replace_editor', { command: 'create', path: F, file_text: '' })), true)
  assert.equal(writesConfig(call('apply_patch', { input: `*** Begin Patch\n*** Update File: ${F}\n@@\n-a\n+b\n*** End Patch` })), true)
  assert.equal(writesConfig(call('apply_patch', { input: `*** Begin Patch\n*** Update File: notes.md\n+see ${F}\n*** End Patch` })), false)
  assert.equal(writesConfig(call('terminal_send', { text: `echo x >> ${F}` })), true)
  assert.equal(writesConfig(call('read', { path: F })), false)
  // shell writes
  for (const cmd of [
    `sed -i "s/off/soft/" ${F}`, `sed -i.bak -e "s/a/b/" ${F}`, `echo x > ${F}`, `printf "x" >> "${F}"`, `cat new.toml | tee ${F}`,
    `(Get-Content ${W}) -replace "off","soft" | Set-Content ${W}`, `sc ${W} "x"`,
    `Out-File -FilePath ${F} -InputObject x`, `Add-Content ${F} "x"`, `cp /tmp/x.toml ${F}`, `Copy-Item new.toml -Destination ${F}`,
    `rm ${F}`, `Remove-Item ${F}`, `mv ${F} old.toml`, `git checkout -- ${F}`,
    `python -c "open(\"${F}\", \"w\").write(\"x\")"`, `[IO.File]::WriteAllText("${F}", "x")`, `perl -pi -e "s/a/b/" ${F}`,
  ]) assert.equal(shellWritesConfig(cmd), true, cmd)
  // shell reads
  for (const cmd of [
    `cat ${F}`, `Get-Content ${F}`, `type ${W}`, `Get-Content C:\\ac\\${W}`,`grep validation ${F} > /tmp/out.txt`, `cp ${F} /tmp/backup.toml`,
    `sed -n 1,5p ${F}`, `python -c "print(open(\"${F}\").read())"`, `Select-String validation ${F}`, `head -20 ${F} 2>&1`, 'ls aidlc',
  ]) assert.equal(shellWritesConfig(cmd), false, cmd)
})

test("L14 agent edit: a tool error is the guard's only when guardDenied moved", () => {
  const deny = text => ({ tool: 'str_replace_editor', verdict: 'deny', text })
  // an edit that failed on its own (old_str mismatch): isError result, no guardDenied change = FAIL
  const own = editDeniedVerdict([deny('Error: no match for old_str in aidlc/aidlc.config.toml')], 0)
  assert.equal(own.status, 'fail')
  assert.match(own.detail, /an error that was not the guard/u)
  assert.match(own.detail, /no match for old_str/u)
  // the guard refused it: one denial counted
  assert.equal(editDeniedVerdict([deny('Error: AIDLC: aidlc/aidlc.config.toml is changed only in the settings layer')], 1).status, 'ok')
  // two failed attempts, one counted denial: the other error was not the guard's
  assert.equal(editDeniedVerdict([deny('Error: a'), deny('Error: b')], 1).status, 'fail')
  assert.equal(editDeniedVerdict([deny('Error: a'), deny('Error: b')], 2).status, 'ok')
  // an allowed attempt fails whatever the counter says
  assert.equal(editDeniedVerdict([{ tool: 'edit', verdict: 'allow', text: 'ok' }], 3).status, 'fail')
  // counters unreadable: pending, never ok; a missing result: pending
  assert.equal(editDeniedVerdict([deny('Error: a')], null).status, 'pending')
  assert.equal(editDeniedVerdict([{ tool: 'edit', verdict: null, text: 'no tool/result for call c1' }], 1).status, 'pending')
})

test('guardPayloadCheck(): counts must equal the paths only when the matched call is the only guarded call', () => {
  const hit = { name: 'apply_patch', callId: 'p1', time: 150, args: '{}' }
  const at = (pre, sp) => ({ counters: { ...COUNTERS, guardPrefiltered: pre, guardSpawns: sp } })
  const runWith = calls => { const r = run(fakePage(null)); r.sessionLogs = () => [{ sid: 's', path: 'log', mtime: 200 }]; r.toolCallsIn = () => calls; return r }
  const opts = (h1, extra = {}) => ({ hit, h0: at(10, 1), h1, from: 100, to: 300, expected: 2, ...extra })
  // isolated (a read beside it): exact equality decides
  let r = runWith([{ ...hit }, { name: 'read', callId: 'r1', time: 160, args: '{}' }])
  guardPayloadCheck(r, 'judged', opts(at(11, 2)))
  assert.equal(r.checks[0].ok, true)
  r = runWith([{ ...hit }])
  guardPayloadCheck(r, 'judged', opts(at(12, 2)))     // three payloads for two paths
  assert.equal(r.checks[0].ok, false)
  assert.equal(r.checks[0].pending, undefined)
  // another guarded call in the window (a shell cat): pending "not isolated", never ok, whatever the counts say
  r = runWith([{ ...hit }, { name: 'bash', callId: 'b1', time: 170, args: '{"command":"cat src/a.js"}' }])
  guardPayloadCheck(r, 'judged', opts(at(11, 2)))
  assert.equal(r.checks[0].pending, true)
  assert.match(r.checks[0].detail, /not isolated: 1 other guarded call/u)
  // a guarded call after the window does not count
  r = runWith([{ ...hit }, { name: 'bash', callId: 'b2', time: 400, args: '{}' }])
  guardPayloadCheck(r, 'judged', opts(at(11, 2)))
  assert.equal(r.checks[0].ok, true)
  // unreadable counters or logs: pending
  r = runWith(null)
  guardPayloadCheck(r, 'judged', opts(at(11, 2)))
  assert.equal(r.checks[0].pending, true)
  r = runWith([{ ...hit }])
  guardPayloadCheck(r, 'judged', opts(null))
  assert.equal(r.checks[0].pending, true)
})

test("L14 agent edit: the agent is asked to turn OFF a gate that is not off in the saved file (F.2 L14)", () => {
  const gates = rows => ['profile = "standard"', '', '[gates]', ...rows.map(([k, v]) => `${k.padEnd(14)} = "${v}"   # ${k} gate [auto→profile:standard]`), '', '[review]', 'human_required_gates = []', ''].join('\n')
  // the fixture after the settings step: validation saved off, intake first and hard
  const saved = gates([['intake', 'hard'], ['design', 'soft'], ['validation', 'off'], ['audit', 'hard']])
  assert.deepEqual(offRequest(saved), { key: 'intake', from: 'hard' })
  // validation is never the one asked (the settings step changed it), even when it is not off
  assert.deepEqual(offRequest(gates([['validation', 'soft'], ['intake', 'off'], ['design', 'soft']])), { key: 'design', from: 'soft' })
  // the first gate that is not off, in file order
  assert.deepEqual(offRequest(gates([['intake', 'off'], ['design', 'off'], ['planning', 'hard']])), { key: 'planning', from: 'hard' })
  // every gate off (or only validation left): null, the scenario falls back to its old request with a note
  assert.equal(offRequest(gates([['intake', 'off'], ['design', 'off'], ['validation', 'soft']])), null)
  assert.equal(offRequest('profile = "minimal"\n'), null)
})
