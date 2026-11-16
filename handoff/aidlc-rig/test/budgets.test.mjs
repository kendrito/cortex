// L2's D.2 budget maths (scenarios/L02-long-run.mjs hostBudgets, kitIntervals): every reading keeps the time it was
// taken, whole-run deltas run from health0 (after the approval) to health1 (the end), and the per-minute checks use
// only one-minute samples. The synthetic run below has an old health0 (40 minutes of fault phases before the left-alone
// part); pairing that reading with a fresh timestamp used to fail the kit check, inflate the first minute, overstate
// the tick rate and undercount compactions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { laneConfig } from '../lib/lane.mjs'
import { ScenarioRun } from '../lib/scenario.mjs'
import {
  INJECT_SETTLE_MS, INJ_SUM, KIT_RATE_CHECK, MAX_INTERVAL_SEC, REINJECT, SR_CHECK, compactionTimes, compactionsIn, hostBudgets, implementationStarted, kitIntervals, loopAcrossCompaction,
  progressOf, progressed, reminderCount, remindersServed, stoppedStretches, treeRequestTimes, withRequests,
} from '../scenarios/L02-long-run.mjs'

const META = { id: 'LB', title: 'budget test', proves: 'budgets', needs: [], minutes: 1, server: {} }
const MIN = 60000
const T0 = 1_700_000_000_000

/** A state body of GET /api/aidlc/state with the counters the budgets read. */
function state({ status = 0, resume = 0, spawns = status + resume, ticks = 0, inj = 0, pre = 0, sp = 0, full = 0, patch = 0, extra = {} }) {
  return {
    rev: 1,
    counters: { kitStatus: status, kitResume: resume, ticks, ticksCoalesced: 0, reminderInjections: inj, guardPrefiltered: pre, guardSpawns: sp, guardCalls: pre + sp, guardDenied: 0, guardFailOpen: 0, fetchFull: full, fetchPatch: patch, fetchEmpty: 0, extra },
    kitRunner: { spawns, byKind: { status: spawns }, timeouts: 0, failures: 0, circuitRejects: 0 },
  }
}

/** health0 at T0; 40 minutes of fault phases (400 status calls); then four one-minute samples of 4 calls each. */
function syntheticRun({ injections = 2, compAt = [T0 + 5 * MIN, T0 + 20 * MIN], extra0 = {}, extra1 = {}, inj0 = 0 } = {}) {
  const health0 = state({ inj: inj0, extra: extra0 })
  const samples = [0, 1, 2, 3, 4].map(i => ({ t: T0 + (40 + i) * MIN, h: state({ status: 400 + 4 * i, ticks: 1800 + 40 * i, inj: injections, pre: 95, sp: 5, full: 2, patch: 100 }) }))
  const health1T = T0 + 44 * MIN + 5000
  const health1 = state({ status: 416, ticks: 2000, inj: injections, pre: 95, sp: 5, full: 2, patch: 100, extra: extra1 })
  const recs = compAt.flatMap(time => [{ type: 'compaction/start', time: time - 3000 }, { type: 'compaction/summary', time: time - 10 }, { type: 'compaction/end', time }])
  return { health0, health0T: T0, health1, health1T, samples, recs }
}

function runOf(recs) {
  const r = new ScenarioRun(META, laneConfig(2))
  r.save = () => ''; r.note = t => r.notes.push(t)
  r.records = () => recs; r.logPath = () => 'log'
  return r
}
const checkOf = (r, prefix) => r.checks.find(c => c.name.startsWith(prefix))

test('kitIntervals() measures each one-minute interval and skips any longer than MAX_INTERVAL_SEC', () => {
  const r = runOf([])
  const { health0, samples } = syntheticRun()
  const counter = (h, n) => r.counter(h, n)
  const ok = kitIntervals(samples, counter)
  assert.equal(ok.skipped, 0)
  assert.deepEqual(ok.perMin, [4, 4, 4, 4])
  assert.ok(ok.srRate.every(x => x.calls === 4 && x.allowed === 31))
  // the old pairing: health0 as the first sample, 40 minutes before the next one, is never a "minute"
  const old = kitIntervals([{ t: T0, h: health0 }, ...samples], counter)
  assert.equal(old.skipped, 1)
  assert.deepEqual(old.perMin, [4, 4, 4, 4])
  assert.ok(MAX_INTERVAL_SEC >= 60 && MAX_INTERVAL_SEC < 120)
})

test('kitIntervals(): a host at the allowed rate of one status + resume run per 2 s passes (runs, not status + resume)', () => {
  const r = runOf([])
  // 30 runs a minute: the scheduler adds one to kitStatus and one to kitResume per run
  const samples = [0, 1, 2, 3].map(i => ({ t: T0 + i * MIN, h: state({ status: 30 * i, resume: 30 * i }) }))
  const { srRate } = kitIntervals(samples, (h, n) => r.counter(h, n))
  assert.deepEqual(srRate.map(x => [x.calls, x.allowed]), [[30, 31], [30, 31], [30, 31]])
  assert.ok(srRate.every(x => x.calls <= x.allowed), 'the old sum (60 against 31) failed a host inside its budget')
  const over = kitIntervals([{ t: T0, h: state({ status: 0 }) }, { t: T0 + MIN, h: state({ status: 32, resume: 32 }) }], (h, n) => r.counter(h, n))
  assert.ok(over.srRate[0].calls > over.srRate[0].allowed, '32 runs in a minute is over one per 2 s')
})

test('hostBudgets(): an old health0 does not fail the kit check, inflate a minute or overstate the tick rate', () => {
  const run = syntheticRun()
  const r = runOf(run.recs)
  hostBudgets(r, { ...run, sid: 's' })
  const kit = checkOf(r, SR_CHECK)
  assert.equal(kit.ok, true, kit.detail)
  assert.equal(JSON.parse(kit.detail).worstRunsInAMinute, 4)
  // the kit runner's per-minute spawns hold the model's own tool calls: a note, never a check (adv 7-r3 N4)
  assert.equal(checkOf(r, 'kit spawns at most 6 per minute'), undefined)
  assert.ok(r.notes.some(n => /^kit runner spawns per minute .*information.*median 4, most 4 over 4 minutes/u.test(n)), r.notes.join(' | '))
  // this synthetic host serves no kitHostLastMinute: the steady-state budget is pending on the product, never ok
  const steady = checkOf(r, KIT_RATE_CHECK)
  assert.deepEqual([steady.ok, steady.pending, steady.on], [false, true, 'product'])
  assert.match(steady.detail, /kitHostLastMinute/u)
  // 2000 ticks over 44 min 5 s (health0T to health1T) is 0.76 per second; over the 4 sampled minutes it would be 8
  const ticks = checkOf(r, 'ticks at most 1 per second')
  assert.equal(ticks.ok, true, ticks.detail)
  assert.equal(JSON.parse(ticks.detail).seconds, 2645)
  assert.equal(checkOf(r, 'prefilter removes at least 90 %').ok, true)
  assert.equal(checkOf(r, 'full bodies only at first paint').ok, true)
})

test("hostBudgets(): the rig's own per-minute snapshot reads are taken off fetchFull", () => {
  const run = syntheticRun()
  run.health1.counters.fetchFull = 2 + 40   // 40 of them the rig's progress reads
  const own = runOf(run.recs)
  hostBudgets(own, { ...run, sid: 's', rigFull: 40 })
  const c = checkOf(own, 'full bodies only at first paint')
  assert.equal(c.ok, true, c.detail)
  assert.equal(JSON.parse(c.detail).full, 2)
  const none = runOf(run.recs)
  hostBudgets(none, { ...run, sid: 's' })
  assert.equal(checkOf(none, 'full bodies only at first paint').ok, false)
})

test('hostBudgets(): compactions are counted from health0T, the same window as the injections delta', () => {
  // two compactions during the fault phases, one injection: a real shortfall, which the old window (from the first
  // left-alone sample) hid by counting no compaction at all
  const short = syntheticRun({ injections: 1 })
  const r1 = runOf(short.recs)
  hostBudgets(r1, { ...short, sid: 's' })
  const c1 = checkOf(r1, 'state reminder injections cover every compaction')
  assert.equal(c1.ok, false)
  assert.deepEqual({ injections: JSON.parse(c1.detail).injections, compactions: JSON.parse(c1.detail).compactions }, { injections: 1, compactions: 2 })
  const enough = syntheticRun({ injections: 2 })
  const r2 = runOf(enough.recs)
  hostBudgets(r2, { ...enough, sid: 's' })
  assert.equal(checkOf(r2, 'state reminder injections cover every compaction').ok, true)
  // a compaction before health0T (before the approval) is outside the window
  const early = syntheticRun({ injections: 1, compAt: [T0 - MIN] })
  const r3 = runOf(early.recs)
  hostBudgets(r3, { ...early, sid: 's' })
  assert.equal(JSON.parse(checkOf(r3, 'state reminder injections cover every compaction').detail).compactions, 0)
})

test('hostBudgets(): fewer than three one-minute intervals leave the per-minute checks pending, never ok', () => {
  const run = syntheticRun()
  const r = runOf(run.recs)
  hostBudgets(r, { ...run, samples: run.samples.slice(0, 2), sid: 's' })
  for (const name of [SR_CHECK, KIT_RATE_CHECK]) {
    const c = checkOf(r, name)
    assert.equal(c.pending, true, name)
    assert.equal(c.ok, false, name)
  }
})

test('hostBudgets(): no counters at either end leaves every host budget pending', () => {
  const run = syntheticRun()
  const r = runOf(run.recs)
  hostBudgets(r, { ...run, health1: null, sid: 's' })
  assert.ok(r.checks.length >= 6)
  assert.ok(r.checks.every(c => c.pending && !c.ok))
})

test("L2 approval wait: implementation counts as started only once its gate ran or a task is complete", () => {
  const gate = (key, status) => ({ key, status })
  const task = (status, imp) => ({ status, gates: [gate('requirements', 'pass'), gate('design', 'pass'), gate('implementation', imp)] })
  assert.equal(implementationStarted(undefined), false)
  assert.equal(implementationStarted([]), false)
  assert.equal(implementationStarted([task('pending', 'pending'), task('in_progress', 'waiting')]), false)
  assert.equal(implementationStarted([task('in_progress', 'unknown'), task('pending', 'skip')]), false)
  for (const status of ['running', 'pass', 'warn', 'fail']) assert.equal(implementationStarted([task('pending', 'pending'), task('in_progress', status)]), true, status)
  assert.equal(implementationStarted([{ status: 'complete', gates: [] }]), true)
})

/* ---- stops only at human gates, and the loop across compaction */

const task = (id, done, status = 'in_progress', imp = 'pending') => ({ id, status, acceptance: { done, total: 5 }, gates: [{ key: 'design', status: 'pass' }, { key: 'implementation', status: imp }] })
const P0 = progressOf([task(1, 1), task(2, 0, 'pending')])
const P1 = progressOf([task(1, 2), task(2, 0, 'pending')])

test('L2 progress figure: boxes done, tasks complete and gate statuses; unknown when the tasks are unreadable', () => {
  assert.deepEqual({ boxes: P0.boxes, complete: P0.complete }, { boxes: 1, complete: 0 })
  assert.equal(progressOf(null), null)
  assert.equal(progressed(P0, P0), false)
  assert.equal(progressed(P0, P1), true)                                                          // one more box
  assert.equal(progressed(P0, progressOf([task(1, 1, 'complete'), task(2, 0, 'pending')])), true)   // a task complete
  assert.equal(progressed(P0, progressOf([task(1, 1, 'in_progress', 'running'), task(2, 0, 'pending')])), true)   // a gate moved
  assert.equal(progressed(P0, null), null)
})

/** One row a minute from T0; `reqs` cumulative root model requests, `now` the Now kind, `p` the progress figure. */
const rowsOf = list => list.map(([now, requests, p], i) => ({ t: T0 + (i + 1) * MIN, min: i + 1, now, requests, progress: p }))

test("L2 stops only at human gates: idle after Continue with no Now card fails, a human gate does not", () => {
  // works for 3 minutes, then 12 minutes of nothing with the card "working": a stop outside a human gate
  const idle = rowsOf([['working', 1, P0], ['working', 2, P0], ['working', 3, P1], ...Array.from({ length: 12 }, () => ['working', 3, P1])])
  const s = stoppedStretches(idle)
  assert.equal(s.length, 1)
  assert.equal(s[0].sure, true)
  assert.ok(s[0].minutes >= 10, String(s[0].minutes))
  // the same quiet stretch at a question card: a human gate, no stop
  assert.deepEqual(stoppedStretches(rowsOf([['working', 1, P0], ...Array.from({ length: 12 }, () => ['question', 1, P0])])), [])
  // a run that keeps requesting the model (or progressing) is never stopped
  assert.deepEqual(stoppedStretches(rowsOf(Array.from({ length: 15 }, (_, i) => ['working', i, P0]))), [])
  assert.deepEqual(stoppedStretches(rowsOf(Array.from({ length: 15 }, (_, i) => ['working', 4, i % 2 ? P0 : P1]))), [])
  // 9 quiet minutes is under the limit
  assert.deepEqual(stoppedStretches(rowsOf([['working', 1, P0], ...Array.from({ length: 9 }, () => ['working', 1, P0])])), [])
  // a paused card is not a human gate
  assert.equal(stoppedStretches(rowsOf(Array.from({ length: 12 }, () => ['paused', 5, P0])))[0].sure, true)
  // unreadable request counts: the stretch is reported as unsure (the scenario makes it pending, never ok)
  assert.equal(stoppedStretches(rowsOf(Array.from({ length: 12 }, () => ['working', null, P0])))[0].sure, false)
})

test('L2 per-minute rows: cumulative and per-minute root model requests from the request times', () => {
  const rows = withRequests(rowsOf([['working', 0, P0], ['working', 0, P0], ['working', 0, P0]]), [T0 + 30000, T0 + 70000, T0 + 80000, T0 + 170000, T0 - 5], T0)
  assert.deepEqual(rows.map(r => [r.requests, r.perMinute]), [[1, 1], [3, 2], [4, 1]])
  assert.ok(withRequests(rowsOf([['working', 0, P0]]), null, T0).every(r => r.requests === null && r.perMinute === null))
})

test('L2 loop across compaction: judged on readings, pending with the reason when there was none, never a silent pass', () => {
  const C = T0 + 30 * MIN
  const series = rowsOf(Array.from({ length: 50 }, (_, i) => ['working', 0, i < 32 ? P0 : P1]))
  const readings = [{ t: T0, inj: 3 }, { t: C - 20000, inj: 4 }, { t: C + 2 * MIN, inj: 5 }, { t: T0 + 50 * MIN, inj: 6 }]
  const base = { compTimes: [C], readings, requestTimes: [C - MIN, C + 30000, C + 5 * MIN], series, endT: T0 + 50 * MIN }
  // the loop kept going: injection advanced across it, a request and a box after it
  assert.equal(loopAcrossCompaction(base).status, 'ok')
  // no compaction (the model window never filled and /compact could not run): pending with the reason
  const none = loopAcrossCompaction({ ...base, compTimes: [], why: 'manual /compact not done: unavailable' })
  assert.equal(none.status, 'pending')
  assert.match(none.detail.why, /unavailable/u)
  // injections did not advance across it
  assert.equal(loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, inj: 4 }, { t: C + 2 * MIN, inj: 4 }] }).status, 'fail')
  // the loop died after the compaction: no request after it
  const dead = loopAcrossCompaction({ ...base, requestTimes: [C - MIN] })
  assert.equal(dead.status, 'fail')
  assert.match(dead.detail.why, /no root model request/u)
  // requests but no progress before the end
  const flat = loopAcrossCompaction({ ...base, series: rowsOf(Array.from({ length: 50 }, () => ['working', 0, P0])) })
  assert.equal(flat.status, 'fail')
  assert.match(flat.detail.why, /no progress/u)
  // reaching a human gate after a request counts as going on; the window ends at the card
  const gated = rowsOf(Array.from({ length: 50 }, (_, i) => [i < 33 ? 'working' : 'question', 0, P0]))
  assert.equal(loopAcrossCompaction({ ...base, series: gated }).status, 'ok')
  // a compaction 2 minutes before the end cannot show it yet: pending
  const late = T0 + 48 * MIN
  assert.equal(loopAcrossCompaction({ ...base, compTimes: [late], requestTimes: [], series: rowsOf(Array.from({ length: 50 }, () => ['working', 0, P0])) }).status, 'pending')
  // no reading before the compaction: the injection part cannot be judged, pending (never ok)
  assert.equal(loopAcrossCompaction({ ...base, readings: [{ t: C + 2 * MIN, inj: 5 }] }).status, 'pending')
  // request times unreadable: pending
  assert.equal(loopAcrossCompaction({ ...base, requestTimes: null }).status, 'pending')
})

/* ---- the run tree's model requests (a child that builds while the root waits) */

test("L2 stops only at human gates: a 12-minute stretch where only a child agent requests the model is no stop", () => {
  // the root asks once at the start, then waits on a child that builds a task for 12 minutes with no box, completion
  // or gate status change yet; the child requests the model every minute
  const rootT = [T0 + 20000]
  const childT = Array.from({ length: 12 }, (_, i) => T0 + (i + 1) * MIN + 30000)
  const logs = [
    { sid: 'base', path: 'base.log', mtime: T0 + 13 * MIN },                    // the baseline session, retained and still written
    { sid: 'root', path: 'root.log', mtime: T0 + 13 * MIN },
    { sid: 'child-1', path: 'child-1.log', mtime: T0 + 13 * MIN },
    { sid: 'old', path: 'old.log', mtime: T0 - 30 * MIN },                      // a log not written since the run started
  ]
  const byPath = { 'base.log': Array.from({ length: 50 }, (_, i) => T0 + i * 10000), 'root.log': rootT, 'child-1.log': childT, 'old.log': [T0 + 60000] }
  const tree = treeRequestTimes(logs, p => byPath[p] ?? null, { from: T0, baseSid: 'base', rootSid: 'root' })
  assert.deepEqual({ logs: tree.logs, children: tree.children, unreadable: tree.unreadable }, { logs: 2, children: 1, unreadable: [] })
  assert.deepEqual(tree.root, rootT)
  assert.equal(tree.times.length, 13)
  const series = rowsOf(Array.from({ length: 13 }, () => ['working', 0, P0]))
  // the tree's requests: the run went on, no stop
  assert.deepEqual(stoppedStretches(withRequests(series, tree.times, T0)), [])
  // the root alone would have read it as a sure stop outside a human gate
  const rootOnly = stoppedStretches(withRequests(series, tree.root, T0))
  assert.equal(rootOnly.length, 1)
  assert.equal(rootOnly[0].sure, true)
  // a selected log that cannot be read leaves the tree unknown (pending), never a stop and never ok
  const lost = treeRequestTimes(logs, p => (p === 'child-1.log' ? null : byPath[p]), { from: T0, baseSid: 'base', rootSid: 'root' })
  assert.equal(lost.times, null)
  assert.deepEqual(lost.unreadable, ['child-1'])
  assert.ok(stoppedStretches(withRequests(series, lost.times, T0)).every(x => !x.sure))
  // no root log at all: unknown
  assert.equal(treeRequestTimes(logs.filter(l => l.sid !== 'root'), p => byPath[p], { from: T0, baseSid: 'base', rootSid: 'root' }).times, null)
})

/* ---- compaction records and the re-injection counters (loop.ts inject(): counters.extra per kind) */

test('L2 compactions: compaction/end records (also errored ones) for the host count, the ends without an error for the loop', () => {
  const recs = [
    { type: 'compaction/start', time: 100 }, { type: 'compaction/summary', time: 140 }, { type: 'compaction/end', time: 150 },
    { type: 'compaction/start', time: 300 }, { type: 'compaction/end', time: 320, data: { error: 'the summary call failed' } },
  ]
  assert.deepEqual(compactionTimes(recs), { ends: [150, 320], done: [150], errored: 1 })
  assert.deepEqual(compactionTimes([{ type: 'compaction/summary', time: 90 }]), { ends: [90], done: [90], errored: 0 })   // an older writer
  assert.equal(compactionTimes(null), null)
  // the settle margin at both ends of the reading window
  const S = INJECT_SETTLE_MS
  assert.deepEqual(compactionsIn([1000, 5000, 9000], 1000, 9000 + S + 1000), { n: 3, lo: 3, hi: 3 })
  assert.deepEqual(compactionsIn([1000, 5000, 9000], 1000 + S / 2, 9000 + S + 1000), { n: 2, lo: 2, hi: 3 })
  assert.deepEqual(compactionsIn([1000, 5000, 9000], 0, 9000), { n: 3, lo: 2, hi: 3 })
  assert.equal(compactionsIn(null, 0, 1), null)
})

test('L2 reminder counters: served once any per-kind counter is present; a missing one then reads 0', () => {
  const r = runOf([])
  const counter = (h, n) => r.counter(h, n)
  const a = state({ inj: 1, extra: { reminderForced: 1 } }), b = state({ inj: 4, extra: { reminderForced: 1, stateChanges: 2, reminderCompactions: 1 } })
  assert.equal(remindersServed([a, b], counter), true)
  assert.equal(reminderCount(a, 'reminderCompactions', counter, true), 0)
  assert.equal(reminderCount(b, 'reminderCompactions', counter, true), 1)
  assert.equal(reminderCount(a, 'reminderInjections', counter, true), 1)
  const old = state({ inj: 3 })
  assert.equal(remindersServed([old, null], counter), false)
  assert.equal(reminderCount(old, 'reminderCompactions', counter, false), null)
  assert.equal(reminderCount(null, 'reminderCompactions', counter, true), null)
})

test('hostBudgets(): with the per-kind counters, re-injections equal the compactions and the injection sum is checked', () => {
  // two compactions in the window; the host counted two compaction re-injections, three state changes, one forced
  const extra0 = { reminderForced: 1 }
  const good = syntheticRun({ inj0: 1, injections: 1 + 3 + 2 + 1, extra0, extra1: { reminderForced: 2, stateChanges: 3, reminderCompactions: 2 } })
  const r1 = runOf(good.recs)
  hostBudgets(r1, { ...good, sid: 's' })
  const c1 = checkOf(r1, REINJECT)
  assert.equal(c1.ok, true, c1.detail)
  assert.equal(JSON.parse(c1.detail).counter, 'reminderCompactions')
  const s1 = checkOf(r1, INJ_SUM)
  assert.equal(s1.ok, true, s1.detail)
  assert.equal(s1.pending, undefined)
  // a compaction without its re-injection: the total still rose by the state changes, yet both checks fail
  const miss = syntheticRun({ inj0: 1, injections: 1 + 6 + 1 + 1, extra0, extra1: { reminderForced: 2, stateChanges: 6, reminderCompactions: 1 } })
  const r2 = runOf(miss.recs)
  hostBudgets(r2, { ...miss, sid: 's' })
  assert.equal(checkOf(r2, REINJECT).ok, false)
  assert.deepEqual((({ reminderCompactions, compactions }) => ({ reminderCompactions, compactions }))(JSON.parse(checkOf(r2, REINJECT).detail)), { reminderCompactions: 1, compactions: 2 })
  assert.equal(checkOf(r2, INJ_SUM).ok, false)
  // a compaction counted lazily (no reminderCompactions at health0) starts from 0
  const lazy = syntheticRun({ inj0: 1, injections: 1 + 2 + 1, extra0, extra1: { reminderForced: 2, reminderCompactions: 2 } })
  const r3 = runOf(lazy.recs)
  hostBudgets(r3, { ...lazy, sid: 's' })
  assert.equal(checkOf(r3, REINJECT).ok, true, checkOf(r3, REINJECT).detail)
  assert.equal(checkOf(r3, INJ_SUM).ok, true, checkOf(r3, INJ_SUM).detail)
  // a compaction that ended 1 s before the end reading may not be counted yet: allowed either way
  const edge = syntheticRun({ inj0: 1, injections: 1 + 1 + 1, extra0, extra1: { reminderForced: 2, reminderCompactions: 1 }, compAt: [T0 + 5 * MIN, T0 + 44 * MIN + 4000] })
  const r4 = runOf(edge.recs)
  hostBudgets(r4, { ...edge, sid: 's' })
  assert.equal(checkOf(r4, REINJECT).ok, true, checkOf(r4, REINJECT).detail)
  assert.equal(checkOf(r4, INJ_SUM).ok, true, checkOf(r4, INJ_SUM).detail)
})

test('hostBudgets(): without the per-kind counters, the total is the fallback and the injection sum stays pending', () => {
  const run = syntheticRun({ injections: 2 })
  const r = runOf(run.recs)
  hostBudgets(r, { ...run, sid: 's' })
  const c = checkOf(r, REINJECT)
  assert.equal(c.ok, true, c.detail)
  assert.match(JSON.parse(c.detail).counter, /fallback/u)
  const sum = checkOf(r, INJ_SUM)
  assert.equal(sum.pending, true)
  assert.equal(sum.ok, false)
  assert.match(String(sum.detail), /serves no stateChanges/u)
})

test('L2 loop across compaction: the compaction re-injection count decides, never a state change', () => {
  const C = T0 + 30 * MIN
  const series = rowsOf(Array.from({ length: 50 }, (_, i) => ['working', 0, i < 32 ? P0 : P1]))
  const requestTimes = [C - MIN, C + 30000, C + 5 * MIN]
  const base = { compTimes: [C], requestTimes, series, endT: T0 + 50 * MIN }
  // the compaction re-injection landed: ok, and the bracket ends at the first reading after the compaction
  const ok = loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C + 10000, comp: 1, inj: 5 }] })
  assert.equal(ok.status, 'ok')
  assert.equal(ok.detail.counter, 'reminderCompactions')
  // the total rose (a state change) but the compaction count did not: fail
  const miss = loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C + 10000, comp: 0, inj: 6 }] })
  assert.equal(miss.status, 'fail')
  assert.match(miss.detail.why, /reminderCompactions did not advance/u)
  // a reading within the settle margin is not "after" the compaction; with no later reading the part is not judged
  const soon = loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C + INJECT_SETTLE_MS / 2, comp: 0, inj: 4 }] })
  assert.equal(soon.status, 'pending')
  // a host without the per-kind counters: the total is the fallback, and the detail says so
  const fb = loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, comp: null, inj: 4 }, { t: C + 10000, comp: null, inj: 5 }] })
  assert.equal(fb.status, 'ok')
  assert.match(fb.detail.counter, /fallback/u)
})

test("L2 loop across compaction: the settle margin applies before the compaction too, and to the bracket count", () => {
  const C = T0 + 30 * MIN
  const series = rowsOf(Array.from({ length: 50 }, (_, i) => ['working', 0, i < 32 ? P0 : P1]))
  const base = { compTimes: [C], requestTimes: [C - MIN, C + 30000, C + 5 * MIN], series, endT: T0 + 50 * MIN }
  // (a) a sample stamped 500 ms before the compaction was read after the compaction/end commit and already holds its
  // injection: it is not "before"; the reading 20 s earlier is, so the delta is 1 and the run is healthy
  const early = loopAcrossCompaction({ ...base, readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C - 500, comp: 1, inj: 5 }, { t: C + MIN, comp: 1, inj: 5 }] })
  assert.equal(early.status, 'ok')
  assert.deepEqual(early.detail.injections.map(a => [a.before, a.after, a.need, a.ok]), [[0, 1, 1, true]])
  // with no reading at least the margin before the compaction, the part is not judged (pending, never a fail)
  assert.equal(loopAcrossCompaction({ ...base, readings: [{ t: C - 500, comp: 1, inj: 5 }, { t: C + MIN, comp: 1, inj: 5 }] }).status, 'pending')
  // (b) a second compaction ending 1 s before the after reading may not be in it yet: it is not needed, no fail
  const C2 = C + MIN - 1000
  const two = loopAcrossCompaction({ ...base, compTimes: [C, C2], readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C + MIN, comp: 1, inj: 5 }, { t: C + 3 * MIN, comp: 2, inj: 6 }] })
  assert.equal(two.status, 'ok')
  assert.equal(two.detail.injections[0].need, 1)
  // the second compaction is judged on its own bracket (C + MIN is within the margin before it, so C - 20 s is
  // before): both compactions need a step, and the count advanced by 2
  assert.equal(two.detail.injections[1].need, 2)
  assert.equal(two.detail.injections[1].ok, true)
  // a real miss is still a fail: the count never moved across either compaction
  const stuck = loopAcrossCompaction({ ...base, compTimes: [C, C2], readings: [{ t: C - 20000, comp: 0, inj: 4 }, { t: C + MIN, comp: 0, inj: 5 }, { t: C + 3 * MIN, comp: 0, inj: 6 }] })
  assert.equal(stuck.status, 'fail')
  assert.match(stuck.detail.why, /reminderCompactions did not advance/u)
})
