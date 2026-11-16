// Round r5-r1 (2026-11-15): the script and product-check fixes from the re-judged wave 9 live runs (reports/L1-aw1
// to L12-aw1), adversarial round 4 (pass-7-r4 R4-1, R4-5; pass-8-r4 P8-r4-2) and the rig asks of the package
// owners (requests/A03, A08a, A11, A12, A20, A22). Pure parts and source checks only: no browser, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT } from '../lib/lane.mjs'
import { counterpartFile, newestRound } from '../lib/matrix.mjs'
import { CONTENT_SEL, T, checksArgs, chipText, consistFn, dockChipFn, dockChipVerdict, jumpStartFn, truncArgs, truncFn, truncSettleFn } from '../lib/probes.mjs'
import { consoleVerdictEntries } from '../lib/scenario.mjs'
import { settingsCoverFn } from '../lib/app.mjs'
import {
  MOTION_QUIET_MS, agentSegments, contextRowsOf, devHaltFn, devSourceFn, endedAfter, firstTurnTextOf, motionFn, motionStep, rejectToolApprovalFn, runningAgents, toolApprovalFn,
} from '../scenarios/common.mjs'
import { domAgents, shellGitCalls, taskCommits } from '../scenarios/L01-blank-feature.mjs'
import { GATE_ROWS_MIN, HUMAN_GATES, IDLE_REQUESTS_MIN, IDLE_ROWS, cacheCompareVerdict, shareAfterRound } from '../scenarios/L02-long-run.mjs'
import { seatsVerdict } from '../scenarios/L03-restart.mjs'
import { kitDownWords, kitHealthy, timeLabels } from '../scenarios/L04-kit-broken.mjs'
import { borderlineCount, stoppedPaneVerdict } from '../scenarios/L07-detection.mjs'
import { DONE_STATS, missingStats } from '../scenarios/L08-rapid-updates.mjs'
import { COLUMN_HEIGHT, MC_STEP_MS, STEP_MS, fitHeight, squeezedChat, stepTimeout } from '../scenarios/L11-inapp-parity.mjs'
import { APP_ROOTS, bundledKit } from '../scenarios/L19-packed-app.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const tag = (seq, agentId, role) => ({ seq, type: 'plugin:aidlc/agent', data: { op: 'tag', agentId, tag: { agentId, role, display: role } } })
const end = (seq, agentId, outcome = 'failed') => ({ seq, type: 'plugin:aidlc/agent', data: { op: 'end', agentId, outcome } })

/* ------------------------------------------------------------------ agents from the session log (L3-aw1, L1-aw1) */

test('agent segments come from the plugin:aidlc/agent records, never from a snapshot team block', () => {
  const recs = [tag(10, 'root', 'orchestrator'), tag(12, 'd1', 'developer'), tag(14, 't1', 'test-author'), end(20, 't1', 'done'), { seq: 21, type: 'plugin:aidlc/agent', data: { op: 'move', agentId: 'd1' } }]
  const segs = agentSegments(recs)
  assert.deepEqual(segs.map(s => [s.agentId, s.from, s.to, s.outcome]), [['root', 10, null, 'running'], ['d1', 12, null, 'running'], ['t1', 14, 20, 'done']])
  assert.deepEqual(runningAgents(recs).map(a => a.agentId), ['d1'], 'the orchestrator is not a task agent; a move keeps the agent running')
  assert.deepEqual(runningAgents(recs, { orchestrator: true }).map(a => a.agentId), ['root', 'd1'])
  // a restart ends the interrupted children at the resume: the same segment (agent and start) is closed afterwards
  const before = runningAgents(recs)
  assert.deepEqual(endedAfter([...recs, end(30, 'd1')], before), [{ agentId: 'd1', display: 'developer', found: true, ended: true, outcome: 'failed' }])
  assert.deepEqual(endedAfter(recs, before)[0].ended, false)
  // a second tag of the same agent closes its open segment as moved
  assert.deepEqual(agentSegments([tag(1, 'a', 'developer'), tag(5, 'a', 'developer')]).map(s => s.outcome), ['moved', 'running'])
  assert.deepEqual(runningAgents(null), [])
  const common = src('scenarios/common.mjs')
  assert.doesNotMatch(common, /team\?\.history/u, 'no helper reads the snapshot team block the route never has')
  for (const f of ['L03-restart.mjs', 'L09-fullscreen-chat.mjs', 'L02-long-run.mjs']) assert.match(src(`scenarios/${f}`), /runningAgents\(agentRecords\(r, sid\)\)/u, f)
})

/* ------------------------------------------------------------------ L3 */

test('L3: seats compare the stations of the settled plan; stepAside leaves full screen; approvals are rejected', () => {
  assert.equal(seatsVerdict(['s:1@604,513'], ['s:1@604,513', 's:2@583,690']).ok, true, 'a station added after the restart is listed, not failed')
  assert.match(seatsVerdict(['s:1@604,513'], ['s:1@604,513', 's:2@583,690']).detail, /added after the restart: s:2/u)
  assert.equal(seatsVerdict(['s:1@604,513'], ['s:1@583,335']).ok, false)
  assert.equal(seatsVerdict([], ['s:1@1,1']).ok, false)
  const l3 = src('scenarios/L03-restart.mjs')
  assert.ok(l3.indexOf("name: 'Exit fullscreen'") < l3.indexOf("name: 'New session'"), 'Exit fullscreen before New session')
  assert.match(l3, /await rejectToolApproval\(r\)/u)
  assert.match(l3, /PAST_PLANNING\.has\(last\.phase\) && counts\.length === STABLE_POLLS/u)
  assert.match(l3, /expectUnopened\(r, sid, tR1\)/u)
})

test('tool permission requests: found by their Reject and Allow buttons, answered with a DOM click on Reject only', () => {
  for (const fn of [toolApprovalFn, rejectToolApprovalFn]) {
    const text = fn.toString()
    assert.doesNotThrow(() => new Function(`return (${text})`), fn.name)
    assert.doesNotMatch(text, /\.click\(\)[^;]*Allow|Allow[^\n]*\.click\(\)/u, `${fn.name} never clicks an Allow button`)
  }
  assert.match(rejectToolApprovalFn.toString(), /x\.textContent\.trim\(\) !== 'Reject'/u)
})

test('console errors the scenario caused itself are not counted, others are', () => {
  const ex = [{ re: /^GET \S*\/api\/aidlc\/state\?session=s1$/u, from: 1000, to: 5000, used: 0 }]
  const e = [
    { t: 2000, type: 'http404', text: 'GET http://127.0.0.1:3092/api/aidlc/state?session=s1' },
    { t: 2100, type: 'error', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)' },
    { t: 2200, type: 'error', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)' },
    { t: 9000, type: 'http404', text: 'GET http://127.0.0.1:3092/api/aidlc/state?session=s1' },
  ]
  const left = consoleVerdictEntries(e, ex)
  assert.deepEqual(left.map(x => x.t), [2200, 9000], 'one Chrome line per covered HTTP error, and only inside the window')
  assert.equal(ex[0].used, 1)
  const lib = src('lib/scenario.mjs')
  assert.match(lib, /this\.ownProbe\(path, s\.status, t\)/u, 'the state and snapshot probes register their own errors')
  assert.match(lib, /consoleVerdictEntries\(r\.consoleErrors\(\), r\.consoleExempt\)/u)
  assert.match(lib, /preflight: the dev probe is built/u, 'a missing probe-network.mjs is a preflight miss: NOTRUN before the lane is taken')
  assert.doesNotMatch(lib, /dev probe built before the run/u, 'no second, FAIL-ending check of the same file')
})

/* ------------------------------------------------------------------ banned words, clipped labels, overlaps */

test('the banned-words scan reads the pane copy only; request and model text are left out', () => {
  assert.equal(checksArgs().content, T(CONTENT_SEL), 'translated to the pane names')
  for (const s of ['.title', '.who', '.prow .t', '#r-chat']) assert.ok(CONTENT_SEL.includes(s), s)
  assert.ok(!CONTENT_SEL.includes('.nc-title') && !CONTENT_SEL.includes('.nc-detail'), 'the Now card copy stays scanned')
})

test('a map station label clamps only while the whole title shows elsewhere; overlaps get a second look', () => {
  const a = truncArgs()
  assert.equal(a.station, T('.n-st .lbl .who'))
  assert.match(truncFn.toString(), /a\.station && el\.matches\(a\.station\) && whole\(el\)/u)
  assert.match(truncFn.toString(), /out\.push\(\{ kind: 'moving', name: 'map label \(overlap\)'/u, 'an overlap is looked at again, not reported at once')
  assert.match(truncSettleFn.toString(), /still overlapping once the nodes landed/u)
})

test('self-agreement counts the map chip "+N more working" with the drawn agent nodes (L11-aw1, P8-r4-2)', () => {
  const body = consistFn.toString()
  assert.match(body, /\\\+\(\\d\+\) more working/u)
  assert.match(body, /const working = drawn \+ \(more \? \+more\[1\] : 0\)/u)
})

test('the dock tab chip verdict', () => {
  assert.equal(dockChipVerdict({ present: false }), null)
  assert.equal(dockChipVerdict({ present: true, shown: false }), null)
  const chip = (o = {}) => ({ present: true, shown: true, clipped: false, room: 60, text: 'AIDLC 0/6', suffix: '0/6', ...o })
  assert.equal(dockChipVerdict(chip({ room: 34, text: 'AIDLC Needs you', suffix: 'Needs you' })).ok, true)
  // L10 lane 4 (r5 review item 7): room 60, not clipped, the chip parts joined with a space: a pass
  assert.deepEqual(dockChipVerdict(chip()), { ok: true, failed: [], detail: '"AIDLC 0/6": not clipped, last text ends 60 px before the title edge (need 30)' })
  // the old textContent read ("AIDLC0/6") is not what the chip says: the verdict names the text, not the room
  const glued = dockChipVerdict(chip({ text: 'AIDLC0/6' }))
  assert.deepEqual(glued.failed, ['text']); assert.equal(glued.detail, 'failed on text: the chip reads "AIDLC0/6", expected "AIDLC 0/6"')
  const tight = dockChipVerdict(chip({ room: 12, text: 'AIDLC Kit problem', suffix: 'Kit problem' }))
  assert.deepEqual(tight.failed, ['room'], 'the close fade would cover it'); assert.match(tight.detail, /^failed on room: the last text ends 12 px/u)
  assert.deepEqual(dockChipVerdict(chip({ clipped: true, room: 40, text: 'AIDLC 122/214', suffix: '122/214' })).failed, ['clipped'])
  assert.deepEqual(dockChipVerdict(chip({ clipped: true, room: null })).failed, ['clipped', 'room'])
  // no suffix: "AIDLC" alone; a suffix the caller expects is compared
  assert.equal(dockChipVerdict(chip({ text: 'AIDLC', suffix: '' })).ok, true)
  assert.deepEqual(dockChipVerdict(chip(), { expect: 'Needs you' }).failed, ['text'])
  assert.equal(chipText('Implementation'), 'AIDLC Implementation')
  // the page function joins the chip text nodes with a space and reads the live part as the suffix
  assert.match(dockChipFn.toString(), /parts\.join\(' '\)/u); assert.doesNotMatch(dockChipFn.toString(), /text: \(chip\.textContent/u)
  assert.doesNotThrow(() => new Function(`return (${dockChipFn.toString()})`))
  assert.match(src('scenarios/common.mjs'), /dockChipVerdict\(await r\.page\.evaluate\(dockChipFn, \{ right: RIGHT \}\)/u)
})

/* ------------------------------------------------------------------ L4 */

test('L4: recovery needs the kit rows to agree; the kit-down rows name the reason', () => {
  assert.equal(kitHealthy('Kit 1.4.0, bundled with Cortex Last gate check 14:05', 'AIDLC').ok, true)
  assert.equal(kitHealthy('Kit 1.4.0, bundled with Cortex', 'AIDLC Kit problem').ok, false, 'the tab still says Kit problem')
  assert.equal(kitHealthy('Approve design Kit not found No gate check, kit not found', 'AIDLC Needs you').ok, false, 'an approval card over a kit still not found')
  assert.equal(kitHealthy('Kit version unknown, bundled with Cortex', 'AIDLC').ok, false, 'a version is required')
  assert.deepEqual(kitDownWords('Facts Last gate check: never, the kit was not found Kit: not found', 'notFound').ok, true)
  assert.deepEqual(kitDownWords('Kit 1.4.0, Python was not found', 'python').ok, true)
  assert.deepEqual(kitDownWords('The kit is not answering', 'notFound').ok, false)
  assert.equal(timeLabels('Last gate check , kit not found', { hasResult: false }).ok, false, 'the comma pattern has the new phrases (requests/A03.md 26)')
  const l4 = src('scenarios/L04-kit-broken.mjs')
  assert.match(l4, /clickIfShown\(r, 'Retry the kit'\)/u)
  assert.doesNotMatch(l4, /await click\(r, 'Retry the kit'\)/u)
  assert.match(l4, /snapshotBack\(r, sid, 'restart without Python'\)/u)
  assert.ok(src('../cortex/apps/web/tests/aidlc-pane.e2e.ts').includes('out of date|kit not found|Python not found|Python too old)'), 'the e2e blankTimes pattern too')
})

/* ------------------------------------------------------------------ L7 */

test('L7: exactly one borderline request per message; the pane after "stop campaign"', () => {
  const sys = 'SYS'
  const c = n => Array.from({ length: n }, () => ({ texts: [sys, 'u'], roles: ['system', 'user'], tools: 0 }))
  assert.deepEqual([borderlineCount(c(1), sys).ok, borderlineCount(c(2), sys).ok, borderlineCount(c(0), sys).ok], [true, false, false])
  assert.match(borderlineCount(c(2), sys).detail, /2 borderline requests for one message/u)
  assert.equal(borderlineCount(null, sys).ok, null)
  const good = { now: { kind: 'working', text: 'Planning 14:05 Running the port as an ordinary task The campaign was stopped.' }, phases: ['Intake', 'Design', 'Planning', 'Implementation', 'Audit'], current: 2 }
  assert.equal(stoppedPaneVerdict(good).ok, true)
  assert.equal(stoppedPaneVerdict({ ...good, now: null }).ok, false, 'no Now card')
  assert.equal(stoppedPaneVerdict({ ...good, current: 4 }).ok, false, 'a track at Audit')
  assert.equal(stoppedPaneVerdict({ ...good, now: { kind: 'working', text: 'Implementation Translating units' } }).ok, false)
})

/* ------------------------------------------------------------------ L8 */

test('L8: t0 after the host read; the source halted at Done; the Done card shows its four stats', () => {
  const l8 = src('scenarios/L08-rapid-updates.mjs')
  assert.ok(l8.indexOf('const h0 = sid ? await r.health(sid) : null') < l8.indexOf('const t0 = Date.now()'), 'the rig read is outside the scripted network window')
  assert.match(l8, /devHaltFn, PANE/u)
  assert.deepEqual(missingStats('translation', 'Done 14:21 213k lines verified 9.2k differential cases 3 of 8 unsafe blocks 1 parked, bridged'), [])
  assert.deepEqual(missingStats('general', 'Done 7 tasks closed 7 of 8 requirements covered'), ['agents used', 'elapsed'])
  assert.equal(DONE_STATS.general.length, 4)
  for (const fn of [devSourceFn, devHaltFn]) assert.doesNotThrow(() => new Function(`return (${fn.toString()})`), fn.name)
  assert.match(devHaltFn.toString(), /for \(const slot of \['loop', 'step', 'auto'\]\)/u)
  assert.match(jumpStartFn.toString(), /kind: \(a\.now && pane\.querySelector\(a\.now\)\?\.dataset\.kind\) \|\| null, runs: W\.__rigDevSrc\?\.stats\?\.runs/u, 'each jump keeps its time, the Now kind and the loop count')
})

/* ------------------------------------------------------------------ L10 */

test('L10: the motion of a resize settles before the picture and the probes, and a timeout is a failed check', () => {
  const st0 = motionStep({}, { present: true, moving: 0, sw: 800 }, 0)
  assert.equal(st0.settled, false)
  assert.equal(motionStep(st0, { present: true, moving: 0, sw: 800 }, MOTION_QUIET_MS).settled, true)
  assert.equal(motionStep(st0, { present: true, moving: 0, sw: 900 }, MOTION_QUIET_MS).settled, false, 'the map width changed')
  assert.equal(motionStep(st0, { present: true, moving: 2, sw: 800 }, MOTION_QUIET_MS).settled, false, 'something still moves')
  assert.doesNotThrow(() => new Function(`return (${motionFn.toString()})`))
  const l10 = src('scenarios/L10-themes-widths.mjs')
  assert.match(l10, /await r\.page\.setViewportSize\(\{ width: w, height: h \}\)\n\s+await motionSettled\(r, /u)
  assert.doesNotMatch(l10, /sleep\(700\)/u)
  assert.match(src('scenarios/common.mjs'), /r\.check\(`\$\{label\}: motion settled`, false/u)
})

/* ------------------------------------------------------------------ L9, L12 */

test('L9: git identity, no 25 min design wait under Light, working from the root log, question while it works', () => {
  const l9 = src('scenarios/L09-fullscreen-chat.mjs')
  assert.match(l9, /openWorkspaceSession\(r, 'l9-lib', undefined, \{ prepare: dir => r\.note\(`workspace git identity: \$\{gitIdentity\(dir\)\}`\) \}\)/u)
  assert.match(l9, /const working = await rootWorking\(r, sid\)/u)
  assert.ok(l9.indexOf('// ---- question answered in the main chat') < l9.indexOf('// ---- A21 item 11 step 3'), 'the question is asked before the main-composer steps')
  assert.match(l9, /async function setMain\(r, text\) \{\n  await clearCard\(r\)/u)
})

test('L12: the installed reply is judged on the first turn only', () => {
  const m = (time, text, turn) => ({ time, type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text }] } } })
  const t = (time, type, turn) => ({ time, type, data: { turn } })
  const msgs = [m(5, 'before', 0), m(10, 'Yes, AIDLC is installed, phase Intake.', 1), m(30, 'I made no config changes.', 4)]
  const turns = [t(9, 'turn/start', 1), t(12, 'turn/end', 1), t(25, 'turn/start', 4), t(40, 'turn/end', 4)]
  assert.equal(firstTurnTextOf(msgs, turns, 8), 'Yes, AIDLC is installed, phase Intake.')
  assert.equal(firstTurnTextOf(msgs, [], 8), 'Yes, AIDLC is installed, phase Intake.', 'records that carry their turn: that turn only, ended or not')
  const plain = [m(10, 'one'), m(30, 'two')].map(x => ({ ...x, data: { message: x.data.message } }))
  assert.equal(firstTurnTextOf(plain, [t(20, 'turn/end')], 8), 'one', 'without turn fields: up to the first turn/end')
  assert.equal(firstTurnTextOf(plain, [], 8), 'one\ntwo', 'a turn that has not ended: everything after since')
  assert.match(src('scenarios/L12-backport-smoke.mjs'), /installedReply, \{ since: s6, sid: sid6, untilTurnEnd: true \}/u)
})

/* ------------------------------------------------------------------ L1 */

test('L1: pictures from the pane DOM; host commits of a closed task; no shell git', () => {
  assert.deepEqual(domAgents({ lanes: 2, map: 0, text: 'Implementation 3 agents working' }), { lanes: 2, map: 0, working: 3 })
  assert.equal(taskCommits(['Task 1: close out', 'Task 1: add CSV parser', 'Task 1: start work', 'Initial commit']).ok, true)
  assert.equal(taskCommits(['Task 1: add CSV parser', 'Task 1: start work']).ok, false, 'no close out')
  assert.equal(taskCommits(null).ok, null)
  assert.equal(shellGitCalls([{ name: 'pwsh', args: '{"command":"git -C . commit -m x"}' }, { name: 'read', args: 'git commit' }]).length, 1)
  const l1 = src('scenarios/L01-blank-feature.mjs')
  assert.match(l1, /const BLOCK = 'no tool permission request and no question card held the run/u)
  assert.doesNotMatch(l1, /'Allow once'/u)
})

/* ------------------------------------------------------------------ L2 */

test('L2: cache share after the third round, idle budget rows pending, permission minutes are stops', () => {
  const msg = (time, inputTokens, cacheReadTokens) => ({ time, type: 'assistant/message', data: { usage: { inputTokens, cacheReadTokens } } })
  const ts = times => times.map(time => ({ time, type: 'turn/start' }))
  assert.deepEqual(shareAfterRound([msg(1, 100, 0), msg(30, 10, 90)], ts([0, 10, 20])), { share: 0.9, requests: 1, rounds: 3 })
  assert.deepEqual(shareAfterRound([msg(1, 100, 0)], ts([0, 10])).share, null)
  assert.equal(cacheCompareVerdict({ share: 0.91, requests: 23, rounds: 2 }, { share: 0.99, requests: 401, rounds: 9 }).verdict, 'pending', 'the L2-aw1 comparison')
  assert.equal(cacheCompareVerdict({ share: 0.97, requests: 250, rounds: 6 }, { share: 0.99, requests: 401, rounds: 9 }).verdict, 'ok')
  assert.equal(cacheCompareVerdict({ share: 0.90, requests: 250, rounds: 6 }, { share: 0.99, requests: 401, rounds: 9 }).verdict, 'fail')
  assert.ok(HUMAN_GATES.has('permission')); assert.equal(GATE_ROWS_MIN, 30); assert.equal(IDLE_REQUESTS_MIN, 20)
  for (const n of ['host kit calls at most 6', 'kit status + resume runs', 'prefilter removes at least 90 %', 'median patch under 4 KB', 'ticks at most 1 per second']) assert.ok(IDLE_ROWS.test(n), n)
  assert.deepEqual(contextRowsOf([{ text: 'Injected context AIDLC lifecycle' }, { text: 'Injected context' }, { text: 'Translation campaign detected' }]).stable.length, 1)
  const l2 = src('scenarios/L02-long-run.mjs')
  assert.match(l2, /if \(!\(await untilActive\(10 \* 60000\)\)\) r\.pending\(SELF/u, 'no fault is armed on a root that makes no request')
  assert.match(l2, /while \(\(Date\.now\(\) - t0 - lost\) \/ 60000 < MIN/u, 'failed waits do not eat the left-alone part')
})

/* ------------------------------------------------------------------ L11, L19, the settings layer */

test('L11: counterparts from the newest parity round; the squeezed column; longer mini chat steps', () => {
  assert.equal(newestRound(['round-6', 'round-10', 'README.md'], { root: '/p', env: '' }), join('/p', 'round-10'))
  assert.equal(newestRound([], { root: '/p', env: '' }), null)
  assert.equal(newestRound([], { root: '/p', env: 'round-3' }), join('/p', 'round-3'))
  const f = counterpartFile({ name: 'chat-squeezed-1440x700' }, { round: '/p/round-7', exists: () => true })
  assert.deepEqual([f.against, f.file], ['mockup', join('/p/round-7', 'chat-squeezed-1440x700.1-mockup.png')])
  assert.equal(counterpartFile({ name: 'settings-docked', only: 'harness' }, { round: '/p/round-7', exists: () => true }).file, join('/p/round-7', 'settings-docked.2-harness.png'))
  assert.equal(counterpartFile({ name: 'x' }, { round: '/p/round-7', exists: () => false }).file, null)
  assert.equal(fitHeight(700, 582, 515), 633)
  assert.equal(COLUMN_HEIGHT['chat-squeezed-1440x700'], 515)
  assert.equal(squeezedChat({ chat: 46, expanded: 'false' }), true); assert.equal(squeezedChat({ chat: 150, expanded: 'true' }), false)
  assert.equal(stepTimeout('#mc-t'), MC_STEP_MS); assert.equal(stepTimeout('#r-now .btn'), STEP_MS)
  const l11 = src('scenarios/L11-inapp-parity.mjs')
  assert.doesNotMatch(l11, /'out', against/u)
  assert.match(l11, /await r\.page\.mouse\.move\(0, 0\)\n\s+const file = join\(dir/u)
})

test('L19: the package build folder is searched; the host kit is the bundled one', () => {
  assert.ok(APP_ROOTS.includes(join('.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts')))
  const exe = 'C:\\app\\win-unpacked\\Cortex.exe'
  const ans = body => ({ status: 200, body })
  assert.equal(bundledKit(ans({ ok: true, source: 'bundled', root: 'C:\\app\\win-unpacked\\resources\\app.asar.unpacked\\node_modules\\@cortex\\aidlc\\kit' }), exe).ok, true)
  assert.equal(bundledKit(ans({ ok: true, source: 'env', root: 'C:\\kit' }), exe).ok, false)
  assert.equal(bundledKit(ans({ ok: true, source: 'bundled', root: 'C:\\elsewhere\\kit' }), exe).retry, false)
  assert.equal(bundledKit({ status: 404, body: null }, exe).retry, true)
  assert.match(src('scenarios/L19-packed-app.mjs'), /\(\{ AIDLC_KIT: _kit, ELECTRON_RUN_AS_NODE: _node, \.\.\.rest \}\)/u)
})

test('the settings layer: settles before it is returned, and covers what lies under it', () => {
  assert.doesNotThrow(() => new Function(`return (${settingsCoverFn.toString()})`))
  const app = src('lib/app.mjs')
  assert.match(app, /getComputedStyle\(el\)\.transform === 'none' && \[\.\.\.el\.children\]\.every\(c => getComputedStyle\(c\)\.opacity === '1'\)/u)
  assert.match(src('scenarios/L01-blank-feature.mjs'), /const cover = await settingsCover\(r\.page\)/u)
})

/* ------------------------------------------------------------------ r6-r1: A20 item 36, second half (L3) */

test('L3: after an interrupted root turn the orchestrator reads Paused, paused ring, no caret', async () => {
  const { orchPausedVerdict, orchRowFn } = await import('../scenarios/L03-restart.mjs')
  const row = (o = {}) => ({ present: true, aria: 'Orchestrator, paused: Paused', ring: 'aidlc-s-paused', carets: 0, ...o })
  assert.deepEqual(orchPausedVerdict(row(), 'interrupted'), { judged: true, ok: true, detail: 'Orchestrator, paused: Paused; paused ring; no caret' })
  // L3-av1: the row kept "Working" with the run ring and the mini chat a live caret for 17 minutes
  const av1 = orchPausedVerdict(row({ aria: 'Orchestrator, running: Working', ring: 'aidlc-s-running', carets: 1 }), 'interrupted')
  assert.equal(av1.ok, false)
  assert.equal(av1.detail, 'the row reads "Orchestrator, running: Working"; its ring is aidlc-s-running; 1 live caret(s) in the mini chat')
  assert.equal(orchPausedVerdict(row({ aria: 'Orchestrator, idle: Idle', ring: 'aidlc-s-done' }), 'interrupted').ok, false, 'idle is not Paused')
  assert.equal(orchPausedVerdict(null, 'interrupted').detail, 'no orchestrator row in the pane')
  // a root that was not cut mid-turn is another case: pending, never a pass or a fail
  for (const root of ['completed', 'running', 'idle', null]) assert.equal(orchPausedVerdict(row(), root).judged, false, String(root))
  assert.doesNotThrow(() => new Function(`return (${orchRowFn.toString()})`))
  const l03 = src('scenarios/L03-restart.mjs')
  assert.match(l03, /orchPausedVerdict\(await r\.page\.evaluate\(orchRowFn, \[PANE, r\.probes\.T\('#lane-orch'\), r\.probes\.T\('\.caret'\)\]\)\.catch\(\(\) => null\), activityAt\(rootTurns\)\)/u)
  assert.match(l03, /if \(ov\.judged\) r\.check\(ORCH, ov\.ok, ov\.detail, \{ on: 'product' \}\)\n  else r\.pending\(ORCH, ov\.detail, \{ on: 'script' \}\)/u)
})
