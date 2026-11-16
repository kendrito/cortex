// Adversarial round 3 (2026-11-15): the live budget checks measure the quantity their D.2 row names, and a failure
// can be laid on the product, the model or the script (defects/pass-7-r3.md N3, N4, N6); L11 takes its pictures at the
// mockup's scenario moment (defects/pass-8-r3.md P8-r3-2). Pure parts only: no browser, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { laneConfig, RIG_ROOT } from '../lib/lane.mjs'
import { TRUNC_SETTLE_MS, truncArgs, truncFn, truncPass, truncSettleFn } from '../lib/probes.mjs'
import { ScenarioRun } from '../lib/scenario.mjs'
import {
  AIDLC_LOG_CHECK, AIDLC_LOG_KB_PER_HOUR, AIDLC_RECORD_CHECK, AIDLC_RECORD_MAX, KIT_MIN_GAP_MS, KIT_PER_MIN_MAX, KIT_RATE_CHECK, aidlcLogVerdicts, aidlcLogWeight, kitRateVerdict, kitSample, recordVerdicts,
} from '../scenarios/common.mjs'
import { DETACHED_SLACK, PANE_MEMORY_CHECK, SR_CHECK, detachedPaneNodes, hostBudgets, paneMemoryVerdict, treeLogs } from '../scenarios/L02-long-run.mjs'
import { HOLD_CHECK, PANE_UI_KEYS, QUICK_SHOTS, devChunkGate, isDevChunk, meta as l11meta, shotList } from '../scenarios/L11-inapp-parity.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const MIN = 60000

/* ------------------------------------------------------------------ N4: the steady-state kit budget */

/** One reading a minute: [host calls in the last minute, kit input bursts so far, total kit calls in the last minute]. */
const readings = rows => rows.map(([host, bursts, total = host], i) => ({ t: i * MIN, host, bursts, total }))

test('kitRateVerdict judges the host calls of steady minutes only, every one of them', () => {
  // minutes 2, 3 and 4 are steady (no kit input changed in them or in the minute before)
  const ok = kitRateVerdict(readings([[4, 1], [4, 1], [4, 1], [6, 1], [5, 1]]))
  assert.equal(ok.status, 'ok'); assert.equal(ok.on, 'product')
  assert.deepEqual([ok.detail.steadyMinutes, ok.detail.worstSteadyMinute, ok.detail.minutesOver], [3, 6, 0])
  // one steady minute over the budget fails, whatever the median says
  const bad = kitRateVerdict(readings([[2, 1], [2, 1], [2, 1], [2, 1], [7, 1], [2, 1]]))
  assert.equal(bad.status, 'fail'); assert.equal(bad.on, 'product')
  assert.deepEqual([bad.detail.steadyMinutes, bad.detail.worstSteadyMinute, bad.detail.minutesOver], [4, 7, 1])
  assert.equal(KIT_PER_MIN_MAX, 6)
})

test('kitRateVerdict: churn minutes and the model tool calls in the total never fail the budget', () => {
  // a task file changed in minutes 3 and 4 (the bursts moved): 14 and 11 host calls there are the designed answer;
  // minute 5 still answers the change of minute 4; the total is high in every minute (the model calls its tools)
  const v = kitRateVerdict(readings([[4, 0, 30], [4, 0, 28], [4, 0, 31], [14, 2, 40], [11, 3, 35], [9, 3, 30], [4, 3, 29], [4, 3, 33], [3, 3, 27]]), { most: 44, hostMost: 14 })
  assert.equal(v.status, 'ok', JSON.stringify(v.detail))
  assert.deepEqual([v.detail.steadyMinutes, v.detail.churnMinutes, v.detail.minutesAfterChurn, v.detail.notJudged], [4, 2, 1, 2])
  assert.deepEqual([v.detail.totalMedian, v.detail.totalMax, v.detail.busiestMinuteOfTheHostStart, v.detail.busiestHostMinuteOfTheHostStart], [30, 40, 44, 14])
})

test('kitRateVerdict: too few steady minutes is "not exercised", hinted away from the product', () => {
  // the agents kept changing kit inputs: the bursts move every minute
  const churn = kitRateVerdict(readings([[9, 1], [9, 2], [9, 3], [9, 4], [9, 5], [9, 6]]))
  assert.equal(churn.status, 'pending'); assert.equal(churn.on, 'model')
  assert.match(churn.detail, /^not exercised: 0 steady minutes sampled \(need 3\)/u)
  // a short run
  const short = kitRateVerdict(readings([[2, 1], [2, 1], [2, 1], [2, 1]]))
  assert.equal(short.status, 'pending'); assert.equal(short.on, 'script')
  // readings closer than a minute: the window of the later one reaches past the earlier reading
  const close = [0, 1, 2, 3, 4, 5].map(i => ({ t: i * (KIT_MIN_GAP_MS - 5000), host: 2, bursts: 1, total: 2 }))
  assert.equal(kitRateVerdict(close).status, 'pending')
  assert.equal(kitRateVerdict(close.map(s => ({ ...s, t: undefined }))).status, 'ok', 'readings without times are taken as a minute apart')
})

test('kitRateVerdict: a host that serves no host count or no burst count is pending on the product, never ok', () => {
  const noHost = kitRateVerdict([0, 1, 2, 3, 4].map(i => ({ t: i * MIN, host: null, bursts: null, total: 3 })))
  assert.deepEqual([noHost.status, noHost.on], ['pending', 'product'])
  assert.match(noHost.detail, /kitHostLastMinute.*requests\/A23\.md item 39.*"totalMedian":3/u)
  const noBursts = kitRateVerdict([0, 1, 2, 3, 4].map(i => ({ t: i * MIN, host: 2, bursts: null, total: 3 })))
  assert.deepEqual([noBursts.status, noBursts.on], ['pending', 'product'])
  assert.match(noBursts.detail, /kitInputBursts/u)
  // kitSample reads the three figures of one state reading
  const counter = (h, n) => (typeof h?.[n] === 'number' ? h[n] : null)
  assert.deepEqual(kitSample(counter, { kitHostLastMinute: 4, kitInputBursts: 9, kitSpawnsLastMinute: 12 }, 5), { t: 5, host: 4, bursts: 9, total: 12, log: null, fails: null })
  assert.deepEqual(kitSample(counter, {}, 5), { t: 5, host: null, bursts: null, total: null, log: null, fails: null })
  const all = { kitHostLastMinute: 7, kitInputBursts: 1, kitSpawnsLastMinute: 9, 'byKind.log': 30, failures: 1, timeouts: 2, circuitRejects: 0 }
  assert.deepEqual(kitSample(counter, all, 6), { t: 6, host: 7, bursts: 1, total: 9, log: 30, fails: 3 })
})

test('kitRateVerdict: a steady minute is 4 backstop calls plus the prompt log of each reply (R4-1, requests/A10.md 42)', () => {
  // [host calls, bursts, total, log running total]: minutes 2 to 4 are steady
  const rows = list => list.map(([host, bursts, log], i) => ({ t: i * MIN, host, bursts, total: host, log }))
  const pace = kitRateVerdict(rows([[4, 1, 0], [4, 1, 0], [7, 1, 3], [7, 1, 6], [5, 1, 7]]))
  assert.equal(pace.status, 'ok', '4 backstop calls plus 3 log calls of three short replies is turn pace, not a breach')
  assert.deepEqual([pace.detail.minutesOver, pace.detail.turnPaceMinutes], [0, 2])
  assert.match(pace.detail.judgedAs, /backstop calls <= 4/u)
  const bad = kitRateVerdict(rows([[4, 1, 0], [4, 1, 0], [6, 1, 0], [4, 1, 0], [4, 1, 0]]))
  assert.deepEqual([bad.status, bad.on, bad.detail.minutesOver], ['fail', 'product', 1], '6 backstop calls with no log call fails')
  const noLog = kitRateVerdict(readings([[4, 1], [4, 1], [7, 1], [4, 1], [4, 1]]))
  assert.equal(noLog.status, 'fail', 'without a log count the 6 rule stands')
  assert.match(KIT_RATE_CHECK, /4 backstop calls plus the prompt log/u)
})

test('kitRateVerdict: a run without steady minutes while the kit runner failed is hinted product (R4-5)', () => {
  const rows = (fails) => [1, 2, 3, 4, 5, 6].map((b, i) => ({ t: i * MIN, host: 9, bursts: b, total: 9, log: 0, fails: fails[i] }))
  const failing = kitRateVerdict(rows([0, 2, 4, 6, 8, 10]))
  assert.deepEqual([failing.status, failing.on], ['pending', 'product'])
  assert.match(failing.detail, /failed, timed out or rejected 10 call/u)
  const quiet = kitRateVerdict(rows([0, 0, 0, 0, 0, 0]))
  assert.deepEqual([quiet.status, quiet.on], ['pending', 'model'])
  // the verdict's own hint reaches the report
  const r = new ScenarioRun({ id: 'LX', title: 't', proves: 'p', needs: [], minutes: 1, server: {} }, laneConfig(2))
  recordVerdicts(r, kitRateVerdict(readings([[9, 1], [9, 2], [9, 3], [9, 4], [9, 5], [9, 6]])))
  assert.deepEqual([r.checks[0].name, r.checks[0].pending, r.checks[0].on], [KIT_RATE_CHECK, true, 'model'])
})

test('hostBudgets() judges the steady minutes of a host that serves the new counters', () => {
  const state = (i, host) => ({ rev: 1, counters: { kitStatus: 2 * i, kitResume: 2 * i, ticks: 10 * i, ticksCoalesced: 0, reminderInjections: 1, guardPrefiltered: 95, guardSpawns: 5, guardCalls: 100, guardDenied: 0, guardFailOpen: 0, fetchFull: 1, fetchPatch: 50, fetchEmpty: 0, extra: { kitHostLastMinute: host, kitInputBursts: 4, kitSpawnsLastMinute: host + 20, kitHostPerMinMax: 12, kitSpawnsPerMinMax: 40 } }, kitRunner: { spawns: 30 * i, byKind: { status: 10 * i, resume: 10 * i, check: 10 * i }, timeouts: 0, failures: 0, circuitRejects: 0 } })
  const run = host => {
    const r = new ScenarioRun({ id: 'LB', title: 't', proves: 'p', needs: [], minutes: 1, server: {} }, laneConfig(2))
    r.save = () => ''; r.note = t => r.notes.push(t); r.records = () => []; r.logPath = () => 'log'
    const samples = [0, 1, 2, 3, 4, 5].map(i => ({ t: 1000 + i * MIN, h: state(i, host) }))
    hostBudgets(r, { health0: state(0, host), health0T: 0, health1: state(5, host), health1T: 1000 + 5 * MIN, samples, sid: 's' })
    return r
  }
  const ok = run(4)
  const kit = ok.checks.find(c => c.name === KIT_RATE_CHECK)
  // 30 kit runner spawns a minute (the model's tool calls among them) no longer fail anything: the host made 4
  assert.deepEqual([kit.ok, !!kit.pending, kit.on], [true, false, 'product'], kit.detail)
  assert.equal(JSON.parse(kit.detail).busiestHostMinuteOfTheHostStart, 12)
  assert.ok(ok.notes.some(n => /kit runner spawns per minute .*median 30, most 30/u.test(n)))
  assert.equal(ok.checks.find(c => c.name === SR_CHECK).ok, true)
  const bad = run(8).checks.find(c => c.name === KIT_RATE_CHECK)
  assert.deepEqual([bad.ok, !!bad.pending, bad.on], [false, false, 'product'])
})

/* ------------------------------------------------------------------ N3: the session log budget */

const tick = (time, rev = 1) => ({ type: 'plugin:aidlc/tick', time, data: { rev, blocks: ['tasks'] } })

test('aidlcLogWeight sums the stored bytes of plugin:aidlc/* records in the window, by type', () => {
  const recs = [
    tick(50), tick(100), tick(200, 2),
    { type: 'plugin:aidlc/run', time: 150, data: { phase: 'implementation', note: 'a run record, longer than a tick record' } },
    { type: 'assistant/message', time: 150, data: { message: { content: [{ type: 'text', text: 'x'.repeat(50000) }] } } },   // not this budget
    { type: 'tool/result', time: 160, data: { text: 'y'.repeat(90000) } },
    { type: 'plugin:other/tick', time: 170, data: {} },
    { type: 'plugin:aidlc/tick', data: {} },   // no time: not in the window
    null,
  ]
  const w = aidlcLogWeight(recs, { from: 100 })
  const line = o => Buffer.byteLength(JSON.stringify(o)) + 1
  assert.equal(w.count, 3)
  assert.equal(w.bytes, line(recs[1]) + line(recs[2]) + line(recs[3]))
  assert.deepEqual(w.byType, { tick: { count: 2, bytes: line(recs[1]) + line(recs[2]) }, run: { count: 1, bytes: line(recs[3]) } })
  assert.deepEqual(w.largest, { type: 'plugin:aidlc/run', bytes: line(recs[3]) })
  // one call per log of the tree adds up
  const both = aidlcLogWeight([tick(300)], { from: 100, into: w })
  assert.equal(both, w); assert.equal(w.count, 4); assert.equal(w.byType.tick.count, 3)
  assert.deepEqual(aidlcLogWeight(null), { bytes: 0, count: 0, byType: {}, largest: null })
})

test('aidlcLogVerdicts: under 400 KB per hour and no record of 16 KiB, never a silent pass', () => {
  // one tick a second for an hour, about 80 bytes each: about 290 KB, inside the budget
  const hour = aidlcLogWeight(Array.from({ length: 3600 }, (_, i) => tick(1000 + i * 1000, i)), { from: 0 })
  const [growth, cap] = aidlcLogVerdicts(hour, 1)
  assert.deepEqual([growth.name, growth.status, growth.on, cap.name, cap.status], [AIDLC_LOG_CHECK, 'ok', 'product', AIDLC_RECORD_CHECK, 'ok'])
  assert.ok(growth.detail.kbPerHour < AIDLC_LOG_KB_PER_HOUR && growth.detail.kbPerHour > 200, String(growth.detail.kbPerHour))
  assert.equal(growth.detail.byType.tick.count, 3600)
  // the same records in half an hour are over the budget
  assert.deepEqual(aidlcLogVerdicts(hour, 0.5).map(v => [v.status, v.on]), [['fail', 'product'], ['ok', 'product']])
  // one record at the cap
  const fat = aidlcLogWeight([{ type: 'plugin:aidlc/run', time: 5, data: { text: 'z'.repeat(AIDLC_RECORD_MAX) } }])
  const [, capBad] = aidlcLogVerdicts(fat, 1)
  assert.deepEqual([capBad.status, capBad.on, capBad.detail.largest.type], ['fail', 'product', 'plugin:aidlc/run'])
  // an unreadable log: the sum is a lower bound, so it cannot pass, but it can still fail
  assert.deepEqual(aidlcLogVerdicts(hour, 1, { unreadable: ['session-x'] }).map(v => [v.status, v.on]), [['pending', 'script'], ['pending', 'script']])
  assert.deepEqual(aidlcLogVerdicts(hour, 0.5, { unreadable: ['session-x'] }).map(v => v.status), ['fail', 'pending'])
  // no record at all in an AIDLC run: the reader or the window is wrong
  assert.deepEqual(aidlcLogVerdicts(aidlcLogWeight([]), 1).map(v => [v.status, v.on]), [['fail', 'script'], ['fail', 'script']])
})

test('L2 measures the D.2 session log row on the run tree, and keeps the folder size as a note', () => {
  const logs = [
    { sid: 'base', path: 'b', mtime: 900 }, { sid: 'root', path: 'r', mtime: 50 }, { sid: 'child', path: 'c', mtime: 800 },
    { sid: 'old', path: 'o', mtime: 10 }, { sid: 'child', path: 'c2', mtime: 850 }, null,
  ]
  assert.deepEqual(treeLogs(logs, { from: 100, baseSid: 'base', rootSid: 'root' }).map(l => l.path), ['r', 'c'])
  const l2 = src('scenarios/L02-long-run.mjs')
  assert.doesNotMatch(l2, /r\.check\('session log growth under 400 KB per hour/u)
  assert.match(l2, /for \(const l of treeLogs\(r\.sessionLogs\(\), \{ from: t0, baseSid, rootSid: sid \}\)\) \{\n\s+const recs = r\.records\('plugin:aidlc\/', l\.path\)/u)
  assert.match(l2, /recordVerdicts\(r, aidlcLogVerdicts\(weight, hours, \{ unreadable \}\)\)/u)
  assert.match(l2, /r\.note\(`session log folder of the lane grew [^\n]+information, not the D\.2 figure`\)/u)
  // status + resume: runs, counted once
  assert.match(l2, /const sr = h => counter\(h, 'kitStatus'\) \?\? 0\n/u)
  assert.doesNotMatch(l2, /counter\(h, 'kitStatus'\) \?\? 0\) \+ \(counter\(h, 'kitResume'\)/u)
  assert.match(SR_CHECK, /runs at most once per 2 s/u)
})

/* ------------------------------------------------------------------ N6: memory */

const el = (cls, children = [], extra = []) => ({ nodeType: 1, nodeName: 'DIV', attributes: [...(cls ? ['class', cls] : []), ...extra], children })
const text = { nodeType: 3, nodeName: '#text', nodeValue: 'x' }

test('detachedPaneNodes counts the elements of detached trees that belong to the pane', () => {
  const paneTree = { treeNode: el('aidlc-lane', [el('', [text]), el('aidlc-row aidlc-folding', [text])]) }
  const marked = { treeNode: el('', [el('x', [], ['data-aidlc-id', 'r-scroll'])]) }
  const transcript = { treeNode: el('msg', [el('markdown', [text, el('code')])]) }
  const lookalike = { treeNode: el('not-aidlc-x raidlc-y') }
  assert.equal(detachedPaneNodes([paneTree]), 3)
  assert.equal(detachedPaneNodes([marked]), 2)
  assert.equal(detachedPaneNodes([transcript, lookalike]), 0)
  assert.equal(detachedPaneNodes([paneTree, marked, transcript, lookalike, null, {}]), 5)
  assert.equal(detachedPaneNodes(undefined), 0)
})

test('paneMemoryVerdict: the page heap is information; the pane is judged on its own detached nodes', () => {
  const at = (usedMB, detached, paneNodes = 600) => ({ usedMB, nodes: 9000, paneNodes, detachedPaneNodes: detached })
  // 80 MB of transcript in the page heap is not a pane failure
  const ok = paneMemoryVerdict(at(40, 10), at(120, 60))
  assert.deepEqual([ok.name, ok.status, ok.on], [PANE_MEMORY_CHECK, 'ok', 'product'])
  assert.deepEqual([ok.detail.detachedGrowth, ok.detail.pageHeapGrowthMB], [50, 80])
  // more than one pane of detached pane nodes piled up
  const bad = paneMemoryVerdict(at(40, 10), at(41, 700))
  assert.deepEqual([bad.status, bad.on, bad.detail.detachedGrowth], ['fail', 'product', 690])
  // a small pane still gets the slack
  assert.equal(paneMemoryVerdict(at(40, 0, 50), at(41, DETACHED_SLACK - 1, 50)).status, 'ok')
  assert.equal(paneMemoryVerdict(at(40, 0, 50), at(41, DETACHED_SLACK, 50)).status, 'fail')
  // a browser that cannot report detached nodes: pending on the environment, never ok and never a product failure
  const none = paneMemoryVerdict(at(40, null), at(90, null))
  assert.deepEqual([none.status, none.on], ['pending', 'env'])
  assert.deepEqual([paneMemoryVerdict(null, at(1, 1)).status, paneMemoryVerdict(null, at(1, 1)).on], ['pending', 'script'])
  const l2 = src('scenarios/L02-long-run.mjs')
  assert.doesNotMatch(l2, /browser memory flat/u)
  assert.match(l2, /recordVerdicts\(r, paneMemoryVerdict\(mem0, mem1\)\)/u)
  assert.match(l2, /r\.note\('D\.2 agentActivity frame count: not measured live/u)
  assert.match(src('RIG.md'), /Budgets without a live check/u)
})

/* ------------------------------------------------------------------ the clipped probe */

test('"nothing clipped" passes rows cut by their own scroll box and rows that settled, never one still moving', () => {
  const f = kind => ({ kind, name: 'div.', text: 't' })
  assert.equal(truncPass([f('allowed'), f('cut'), f('settled')]), true)
  assert.equal(truncPass([f('clipped')]), false)
  assert.equal(truncPass([f('moving')]), false, 'a moving row must be looked at again')
  assert.equal(truncPass([f('outside')]), false); assert.equal(truncPass([f('overlap')]), false)
  assert.equal(truncArgs().folding, '.aidlc-folding')
  assert.ok(TRUNC_SETTLE_MS >= 1000)
  for (const fn of [truncFn, truncSettleFn]) {
    const text = fn.toString()
    assert.doesNotThrow(() => new Function(`return (${text})`), fn.name)
    for (const outer of ['T(', 'PANE', 'SEL.', 'TRUNC_SETTLE_MS']) assert.equal(text.includes(outer), false, `${fn.name} uses ${outer} from the module`)
  }
  const common = src('scenarios/common.mjs')
  assert.match(common, /if \(t\.some\(f => f\.kind === 'moving'\)\) \{ await sleep\(TRUNC_SETTLE_MS\); t = \[\.\.\.t\.filter\(f => f\.kind !== 'moving'\), \.\.\.await r\.page\.evaluate\(truncSettleFn, truncArgs\(\)\)\] \}/u)
})

/* ------------------------------------------------------------------ L11: the same scenario moment */

test('devChunkGate holds the scripted pane code while armed and lets everything through once released', async () => {
  assert.equal(isDevChunk('http://127.0.0.1:3093/plugins/aidlc/lib/client.dev.js'), true)
  assert.equal(isDevChunk('http://127.0.0.1:3093/plugins/aidlc/lib/client.dev.js?v=3'), true)
  assert.equal(isDevChunk('http://127.0.0.1:3093/plugins/aidlc/lib/client.js'), false)
  assert.equal(isDevChunk('http://127.0.0.1:3093/client.dev.js.map'), false)
  assert.equal(isDevChunk('not a url'), false)
  const gate = devChunkGate(); const passed = []
  const route = name => ({ continue: async () => { passed.push(name) } })
  await gate.handler(route('before'))
  assert.deepEqual(passed, ['before'], 'not armed: passes at once')
  gate.arm()
  const one = gate.handler(route('one')); const two = gate.handler(route('two'))
  await new Promise(go => setTimeout(go, 20))
  assert.deepEqual([gate.asked, passed.length, gate.armed], [2, 1, true], 'both requests are held')
  assert.equal(gate.release(), 2)
  await Promise.all([one, two])
  assert.deepEqual(passed, ['before', 'one', 'two'])
  await gate.handler(route('later'))
  assert.deepEqual([passed.at(-1), gate.asked, gate.armed], ['later', 2, false], 'released: later requests pass at once')
  gate.arm(); assert.equal(gate.asked, 0, 'arming starts a new count')
  // a held request whose page moved on does not throw
  const lost = gate.handler({ continue: async () => { throw new Error('Route is already handled') } })
  gate.release(); await lost
})

test('L11 boots the scenario in the finished layout, clears what the pane remembers, and closes its layer before the host dialog', () => {
  const l11 = src('scenarios/L11-inapp-parity.mjs')
  const body = l11.slice(l11.indexOf('export async function run(r)'))
  const at = text => { const i = body.indexOf(text); assert.ok(i >= 0, `L11 run() has: ${text}`); return i }
  // the order within one shot: forget, arm, load, open (held), lay out, release, wait from the pane showing
  const order = ['r.page.evaluate(forgetPaneUiFn, PANE_UI_KEYS)', 'if (routed) gate.arm()', 'await r.page.goto(scenarioUrl(r.page.url(), a.scn, a.params)', 'await openPane(r.page, routed ? { shown } : {})',
    'if (a.full) await setFullscreen(r.page, true)', 'if (routed) gate.release()', "await pane.waitFor({ state: 'visible', timeout: 15000 })", 'await sleep(shot.wait ?? 1300)'].map(at)
  assert.deepEqual(order, [...order].sort((x, y) => x - y), 'the steps of one shot are in this order')
  assert.match(body, /r\.check\(HOLD_CHECK, unheld\.length === 0, [^\n]+, \{ on: 'script' \}\)/u)
  assert.match(HOLD_CHECK, /starts its wait at the scenario boot/u)
  assert.deepEqual(PANE_UI_KEYS, ['aidlc-chat-min:', 'aidlc-view:'])
  // the keys are the pane's own
  const root = join(RIG_ROOT, '..', 'cortex', 'integrations', 'aidlc', 'src', 'pane')
  assert.match(readFileSync(join(root, 'chat', 'state.ts'), 'utf8'), /const STORE_KEY = 'aidlc-chat-min:'/u)
  assert.match(readFileSync(join(root, 'components', 'full', 'focus.ts'), 'utf8'), /return `aidlc-view:\$\{sessionId\}`/u)
  // the theme switch: the pane layer is closed first, and the host dialog is matched by its exact name
  assert.ok(at('await closePaneLayers(r.page)') < at('theme = await setTheme(r.page'))
  const app = src('lib/app.mjs')
  assert.match(app, /const dialog = page\.getByRole\('dialog', \{ name: 'Settings', exact: true \}\)/u)
  assert.match(app, /export async function openPane\(page, \{ timeout = 15000, shown = null \} = \{\}\)/u)
})

test('L11 quick form: five shots in the order that proves the fixes, and it fits the fix lane', () => {
  assert.equal(l11meta.quick, true)
  const quick = shotList(true)
  assert.deepEqual(quick.map(s => s.name), QUICK_SHOTS, 'every quick shot exists in parity/shots.cjs, in this order')
  const by = Object.fromEntries(quick.map(s => [s.name, s]))
  // a shot that collapses the mini chat, then one that types into it
  assert.ok(by['chat-collapsed'].steps.some(([k, sel]) => k === 'click' && sel.includes('chatmin')))
  assert.ok(by['chat-queued'].steps.some(([k, sel]) => k === 'fill' && sel === '#mc-t'))
  assert.ok(QUICK_SHOTS.indexOf('chat-collapsed') < QUICK_SHOTS.indexOf('chat-queued'))
  // a settings shot that leaves the pane layer open, then a dark shot (the theme switch)
  assert.ok(by['settings-docked'].steps.some(([k, sel]) => k === 'click' && sel.includes('settings')))
  assert.equal(by['docked-dark'].dark, true); assert.ok(!by['settings-docked'].dark)
  assert.ok(QUICK_SHOTS.indexOf('settings-docked') < QUICK_SHOTS.indexOf('docked-dark'))
  // the full form is the matrix, narrowed only by the two variables
  assert.ok(shotList(false, {}).length > 100)
  assert.deepEqual(shotList(false, { PARITY_NAME: 'chat-queued' }).map(s => s.name), ['chat-queued'])
  assert.match(src('scenarios/L11-inapp-parity.mjs'), /if \(r\.quick\) \{ r\.note\('quick form: no reviewer sign-off asked/u)
})
