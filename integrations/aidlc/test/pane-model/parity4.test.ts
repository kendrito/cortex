process.env.TZ = 'UTC'
/**
 * A09 parity round 4 fixes (notes/A03.md round 13): the order of "Design approved by you", kept
 * activity lines that keep their words, a gate checked again as a line of its own, status words
 * shown at once, the Doing cell of the map table, the wall clock for the activity throttle and the
 * announcements, a replayed step, and handoff pulses that wait for a frame that paints.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { ACTIVITY_THROTTLE_MS, LOG, MERGE_MS, PULSE_KEEP_MS, derive } from '../../src/pane/model/index.js'
import type { DeriveResult, ModelMemo, PaneUi, PaneView, TaskLaneView } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, generalSnapshot, paneInput } from '../fixtures/contract/snapshots.js'
import { treeFor } from './tree.js'

const NOW = Date.parse(AT)
const W = 5_000_000   // a wall clock on another base than the scripted pane clock
const FULL = (w = 1440, h = 900): Partial<PaneUi> => ({ paneWidth: w, mapBox: { w: w - 656, h: h - 121 } })
const iso = (ms: number) => new Date(ms).toISOString()

function input(snap: AidlcSnapshot | null, opts: { full?: boolean; tree?: PaneInput['tree'] } = {}): PaneInput {
  const p = paneInput(snap, opts.full ?? false)
  return { ...p, tree: opts.tree === undefined ? (snap ? treeFor(snap) : null) : opts.tree }
}
const laneOf = (v: PaneView, k: string) => v.lanes.find(l => l.key === k) as TaskLaneView | undefined
const texts = (v: PaneView) => v.log.map(e => e.text)

/* ------------------------------------------------------------------ the approved line */

test('activity list: "Design approved by you" sits below the lines of the step that moved the phase', () => {
  const ap = PANE_STATES.approval()
  const t0 = Date.parse(ap.now!.at)
  const planning = (from: AidlcSnapshot, rev: number) => {
    const n = structuredClone(from)
    n.rev = rev
    n.at = iso(t0 + 1001)
    n.approvals = []
    n.now = { ...n.now!, key: 'working:plan', kind: 'working', title: 'Writing the plan', actions: [], ask: null, at: iso(t0 + 1001) }
    n.run = { ...n.run!, state: 'running', phase: 'planning' }
    n.team.history.push({ agentId: 'p2', role: 'planner', display: 'Planner', station: null, from: iso(t0 + 1000), to: null, outcome: 'running', parent: 'root', retryOf: null })
    return n
  }
  const expectOrder = (v: PaneView, label: string) => {
    const keys = v.log.map(e => e.key)
    assert.equal(keys[0], 'start:p2', `${label}: the planner started first (newest)`)
    assert.ok(keys[1]!.startsWith('approved:'), `${label}: then the approval`)
    assert.ok(keys[2]!.startsWith('appr:'), `${label}: then the request`)
    assert.deepEqual(texts(v), [LOG.started('Planner', ''), 'Design approved by you', 'Design approval requested'], label)
    assert.equal(v.log[1]!.at, t0, `${label}: dated before the step that moved the phase`)
  }
  // Two snapshots: the approval, then planning with the planner started in the same step.
  let r = derive(input(ap), {}, NOW)
  r = derive(input(planning(ap, ap.rev + 1)), {}, NOW + 1001, r.memo)
  expectOrder(r.view, 'two snapshots')
  // Idempotent.
  expectOrder(derive(input(planning(ap, ap.rev + 1)), {}, NOW + 1100, r.memo).view, 'again')
  // A carry frame between them: phase approval, approvals empty, and a line the host logged after the
  // approval closed but before the phase moved (an agent started at t0 + 400). The approved line is
  // dated by the first snapshot that showed the approval closed (LogKeep.approvalAt = t0), not by the
  // newest line kept before the snapshot that moved the phase (that would be t0 + 400).
  let c = derive(input(ap), {}, NOW)
  const lag = structuredClone(ap)
  lag.rev += 1
  lag.at = iso(t0 + 500)
  lag.approvals = []
  lag.now = { ...lag.now!, key: 'working:approval', kind: 'working', title: 'Working', actions: [], ask: null, at: iso(t0 + 500) }
  lag.run = { ...lag.run!, state: 'running', phase: 'approval' }
  lag.team.history.push({ agentId: 'q9', role: 'design-reviewer', display: 'Design reviewer', station: null, from: iso(t0 + 400), to: null, outcome: 'running', parent: 'root', retryOf: null })
  c = derive(input(lag), {}, NOW + 500, c.memo)
  assert.ok(!texts(c.view).includes('Design approved by you'), 'not approved while the phase lags')
  assert.equal(c.view.log[0]!.key, 'start:q9', 'the carry frame logs its own line')
  assert.equal(c.memo.logKeep.approvalAt, t0, 'the carry frame records when the approval closed')
  const kind = (key: string) => (key.startsWith('approved:') ? 'approved' : key.startsWith('appr:') ? 'appr' : key)
  const expectCarry = (v: PaneView, label: string) => {
    assert.deepEqual(v.log.map(e => kind(e.key)), ['start:p2', 'start:q9', 'approved', 'appr'], label)
    assert.deepEqual(texts(v), [LOG.started('Planner', ''), LOG.started('Design reviewer', ''), 'Design approved by you', 'Design approval requested'], label)
    assert.deepEqual(v.log.map(e => e.at), [t0 + 1000, t0 + 400, t0, t0], `${label}: the approval is dated t0, below the t0 + 400 line`)
  }
  const moved = planning(lag, lag.rev + 1)
  c = derive(input(moved), {}, NOW + 1001, c.memo)
  expectCarry(c.view, 'with a carry frame')
  // Idempotent: the same snapshot again (a copy, and the same object) gives the same list.
  expectCarry(derive(input(structuredClone(moved)), {}, NOW + 1100, c.memo).view, 'carry, again (copy)')
  expectCarry(derive(input(moved), {}, NOW + 1200, c.memo).view, 'carry, again (same)')
})

/* ------------------------------------------------------------------ kept words */

const D2_FAIL_1 = Date.parse('2026-11-13T13:56:00.000Z')

test('activity list: a failed agent keeps its failure detail after its retry starts (requests/A04.md item 18)', () => {
  // (i) Snapshot 1: d2's newest segment failed, d2 failed with its error. Snapshot 2: the retry runs.
  const s1 = generalSnapshot()
  s1.team.history = s1.team.history.filter(h => !(h.agentId === 'd2' && h.to == null))
  const t1 = treeFor(s1, { d2: { status: 'failed', endedAt: D2_FAIL_1, lastError: '2 failed: a, b' } })
  const a = derive(input(s1, { tree: t1 }), {}, NOW)
  assert.ok(texts(a.view).includes('Database developer failed: 2 failed: a, b'))
  const s2 = generalSnapshot()
  s2.rev = s1.rev + 1
  const b = derive(input(s2), {}, NOW + 500, a.memo)
  const tb = texts(b.view)
  assert.ok(tb.includes('Database developer failed: 2 failed: a, b'), 'the detail stays')
  assert.ok(tb.includes(LOG.startedAttempt('Database developer', 2)))
  assert.ok(!tb.includes('Database developer failed'), 'no bare failure line')
  // (ii) A first paint after the retry: no detail, never another attempt's error.
  const alone = texts(derive(input(s2), {}, NOW).view)
  assert.ok(alone.includes('Database developer failed'))
  assert.ok(!alone.some(x => x.startsWith('Database developer failed:')))
  // (iii) Attempt 2 fails with its own error: the attempt-1 line keeps its words.
  const s3 = structuredClone(s2)
  s3.rev += 1
  s3.at = iso(NOW + 60000)
  const seg = s3.team.history.find(h => h.agentId === 'd2' && h.to == null)!
  seg.to = iso(NOW + 30000)
  seg.outcome = 'failed'
  const t3 = treeFor(s3, { d2: { status: 'failed', endedAt: NOW + 30000, lastError: '1 failed: c' } })
  const c = derive(input(s3, { tree: t3 }), {}, NOW + 60000, b.memo)
  const tc = texts(c.view)
  assert.ok(tc.includes('Database developer failed: 2 failed: a, b'), 'attempt 1 keeps its error')
  assert.ok(tc.includes('Database developer failed: 1 failed: c'), 'attempt 2 has its own')
  assert.equal(tc.filter(x => x.startsWith('Database developer failed')).length, 2)
  // Idempotent: the same snapshot again gives the same list.
  assert.deepEqual(texts(derive(input(structuredClone(s3), { tree: t3 }), {}, NOW + 60100, c.memo).view), tc)
})

test('activity list: a handoff line keeps both names after the agents left the tree and the history', () => {
  // (iv) c1 hands off to d2 while both are known (d2 drawn, c1 in the history), then neither is.
  const s4 = generalSnapshot()
  s4.team.history.push({ agentId: 'c1', role: 'failure-classifier', display: 'Failure classifier', station: 'task:43', from: '2026-11-13T13:57:00.000Z', to: '2026-11-13T13:58:00.000Z', outcome: 'done', parent: 'root', retryOf: null })
  const a = derive(input(s4), {}, NOW)
  const line = 'Failure classifier handed off to Database developer'
  assert.ok(texts(a.view).includes(line))
  const s5 = structuredClone(s4)
  s5.rev += 1
  s5.team.live = s5.team.live.filter(t => t.agentId !== 'd2')
  s5.team.history = s5.team.history.filter(h => h.agentId !== 'd2' && h.agentId !== 'c1')
  const b = derive(input(s5), {}, NOW + 500, a.memo)
  assert.ok(texts(b.view).includes(line), 'the kept line keeps its names')
  assert.ok(!texts(b.view).some(x => /handed off/u.test(x) && x !== line && /D2|C1/u.test(x)), 'no line names an id')
})

/* ------------------------------------------------------------------ a gate checked again */

test('activity list: a gate checked again is a line of its own (requests/A04.md item 19)', () => {
  const retry = 'Task 43: retrying Implementation, attempt 2'
  const s = generalSnapshot()      // Task 43 Implementation: failed at EARLIER, running (attempt 2) as of AT
  let r = derive(input(s), {}, NOW)
  assert.equal(texts(r.view).filter(x => x === retry).length, 1)
  // The same running gate again with the same as_of: still one line.
  r = derive(input(structuredClone(s)), {}, NOW + 100, r.memo)
  assert.equal(texts(r.view).filter(x => x === retry).length, 1, 'one check, one line')
  // Checked again: a new as_of while it still runs.
  const t3 = NOW + 60000
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.at = iso(t3)
  s2.tasks![2]!.gates = s2.tasks![2]!.gates.map(g => (g.key === 'implementation' ? { ...g, as_of: iso(t3) } : g))
  r = derive(input(s2), {}, t3, r.memo)
  const lines = r.view.log.filter(e => e.text === retry)
  assert.deepEqual(lines.map(e => e.at), [t3, NOW], 'two retry lines, newest first')
  const failAt = r.view.log.findIndex(e => e.text === LOG.gateFailedAttempt(43, 'Implementation'))
  assert.ok(failAt > r.view.log.indexOf(lines[1]!), 'the failure below both')
  // Idempotent.
  assert.equal(texts(derive(input(structuredClone(s2)), {}, t3 + 100, r.memo).view).filter(x => x === retry).length, 2)
  // Kit down later: the newest kept check stands, no "no result" line.
  const down = structuredClone(s2)
  down.rev += 1
  down.kit = { ...down.kit, ok: false }
  down.tasks![2]!.gates = down.tasks![2]!.gates.map(g => (g.key === 'implementation' ? { ...g, status: 'unknown' as const, as_of: iso(t3 + 5000) } : g))
  const d = derive(input(down), {}, t3 + 5000, r.memo)
  assert.equal(texts(d.view).filter(x => x === retry).length, 2)
  assert.ok(!d.view.log.some(e => e.key === 'gate:43:implementation:unknown'), 'no result line')
})

/* ------------------------------------------------------------------ status words and the map table */

test('a paused agent reads Paused at once on a frozen clock and leaves the throttle as it was', () => {
  const s = generalSnapshot()
  const RERUN = 'Re-running tests/backfill (attempt 2)'
  const say = (snap: AidlcSnapshot, text: string) => treeFor(snap, { d2: { activity: { tool: 'shell', text, since: NOW - 1000 } } })
  const p = PANE_STATES.paused()
  p.rev = s.rev + 1
  const pausedTree = say(p, RERUN)
  const back = structuredClone(s)
  back.rev = p.rev + 1
  // Once with one clock (no options: the throttle runs on the pane clock), once with a wall clock
  // while the pane clock stands still.
  for (const mode of ['one clock', 'wall clock'] as const) {
    const B = mode === 'one clock' ? NOW + 1000 : W
    const run = (snap: AidlcSnapshot, tree: PaneInput['tree'], off: number, memo: ModelMemo | null): DeriveResult =>
      mode === 'one clock' ? derive(input(snap, { tree }), {}, B + off, memo) : derive(input(snap, { tree }), {}, NOW, memo, { wall: B + off })
    const wakeOf = (r: DeriveResult) => (mode === 'one clock' ? r.view.wakeAt : r.view.wallWakeAt)
    const act = (r: DeriveResult) => laneOf(r.view, 't:43')!.agents[0]!.activity
    // (1) A first paint with d2 on one sentence.
    const a = run(s, say(s, 'Text A'), -1000, null)
    assert.equal(act(a), 'Text A', mode)
    // (2) A later frame with a new sentence at B: the 250 ms throttle starts at B.
    const b = run(s, say(s, RERUN), 0, a.memo)
    assert.equal(act(b), RERUN, mode)
    assert.deepEqual(b.memo.shown.get('d2'), { text: RERUN, at: B }, `${mode}: the throttle started at B`)
    // (3) Paused 10 ms later (the old code held the sentence here until B + 250).
    const c = run(p, pausedTree, 10, b.memo)
    assert.equal(act(c), 'Paused', `${mode}: Paused at once`)
    assert.notEqual(c.view.wakeAt, B + ACTIVITY_THROTTLE_MS, `${mode}: no throttle wake on the pane clock`)
    assert.notEqual(c.view.wallWakeAt, B + ACTIVITY_THROTTLE_MS, `${mode}: no throttle wake on the wall clock`)
    assert.deepEqual(c.memo.shown.get('d2'), { text: RERUN, at: B }, `${mode}: the shown entry is unchanged`)
    // (4) Resumed 20 ms after B with a new sentence: still held until B + 250, as before the pause.
    const d = run(back, say(back, 'Text B'), 20, c.memo)
    assert.equal(act(d), RERUN, `${mode}: held by the throttle that started at B`)
    const due = wakeOf(d)
    if (mode === 'wall clock') assert.equal(due, B + ACTIVITY_THROTTLE_MS, `${mode}: due at B + 250`)
    else assert.ok(due != null && due <= B + ACTIVITY_THROTTLE_MS, `${mode}: a wake by B + 250`)
    const e = run(back, say(back, 'Text B'), ACTIVITY_THROTTLE_MS - 1, d.memo)
    assert.equal(act(e), RERUN, `${mode}: still held 1 ms before B + 250`)
    assert.equal(act(run(back, say(back, 'Text B'), ACTIVITY_THROTTLE_MS, e.memo)), 'Text B', `${mode}: shown at B + 250`)
  }
})

test('status words and the map table: Starting at once, the Doing cell keeps what a paused agent does', () => {
  const s = generalSnapshot()
  const a = derive(input(s), {}, NOW)
  // Provisioning without a sentence reads Starting at once.
  const prov = treeFor(s, { d1: { status: 'provisioning', activity: null, recent: [] } })
  const d = derive(input(s, { tree: prov }), {}, NOW, a.memo)
  assert.equal(laneOf(d.view, 't:42')!.agents[0]!.activity, 'Starting')
  // Full screen: the screen-reader table says Paused in Status and the activity in Doing (mockup updateMapTable).
  const p = PANE_STATES.paused()
  const pausedTree = treeFor(p, { d2: { activity: { tool: 'shell', text: 'Re-running tests/backfill (attempt 2)', since: NOW - 1000 } } })
  const f = derive(input(p, { full: true, tree: pausedTree }), FULL(), NOW).view
  const row = f.map!.table.rows.find(x => x[0] === 'Database developer')!
  assert.equal(row[3], 'Paused')
  assert.equal(row[4], 'Re-running tests/backfill (attempt 2)')
})

/* ------------------------------------------------------------------ the wall clock */


test('announcements and the activity throttle run on the wall clock while the pane clock stands still', () => {
  const s = generalSnapshot()
  const a = derive(input(s), {}, NOW, null, { wall: W })
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.tasks![0] = { ...s2.tasks![0]!, status: 'complete' }
  s2.team.live.push({ agentId: 'x1', role: 'integrator', display: 'Integrator', glyph: 'integrate', station: 'task:46', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  const b = derive(input(s2), {}, NOW, a.memo, { wall: W + 100 })
  assert.equal(b.view.announce, null, 'merged for 1.2 s')
  assert.equal(b.view.wallWakeAt, W + 100 + MERGE_MS, 'due on the wall clock')
  assert.equal(b.view.wakeAt, null, 'nothing due on the frozen pane clock')
  const c = derive(input(s2), {}, NOW, b.memo, { wall: W + 100 + MERGE_MS })
  assert.equal(c.view.announce, 'Integrator started. Task 41 complete')
  assert.equal(c.view.wallWakeAt, null)
  // One clock (no wall given): the due time joins wakeAt.
  const one = derive(input(s2), {}, NOW + 100, derive(input(s), {}, NOW).memo)
  assert.equal(one.view.wakeAt, NOW + 100 + MERGE_MS)
  assert.equal(one.view.wallWakeAt, null)
  // The throttle: 250 ms of wall time, the pane clock frozen.
  let m: ModelMemo = derive(input(s), {}, NOW, null, { wall: W }).memo
  const say = (text: string, wall: number): DeriveResult => {
    const t = treeFor(s, { d1: { activity: { tool: 'shell', text, since: NOW } } })
    const out = derive(input(s, { tree: t }), {}, NOW, m, { wall })
    m = out.memo
    return out
  }
  const act = (r: DeriveResult) => laneOf(r.view, 't:42')!.agents[0]!.activity
  assert.equal(act(say('Running pytest', W + 1000)), 'Running pytest')
  const held = say('Reading conftest.py', W + 1100)
  assert.equal(act(held), 'Running pytest')
  assert.equal(held.view.wallWakeAt, W + 1000 + ACTIVITY_THROTTLE_MS)
  assert.equal(held.view.wakeAt, null)
  assert.equal(act(say('Reading conftest.py', W + 1000 + ACTIVITY_THROTTLE_MS)), 'Reading conftest.py')
  // A wall clock that went back by more than the merge window (another time base): what is queued
  // is due one merge window from the new time.
  const q = derive(input(s2), {}, NOW, a.memo, { wall: W + 100 })
  const back = derive(input(s2), {}, NOW, q.memo, { wall: 1000 })
  assert.equal(back.view.wallWakeAt, 1000 + MERGE_MS)
  assert.equal(derive(input(s2), {}, NOW, back.memo, { wall: 1000 + MERGE_MS }).view.announce, 'Integrator started. Task 41 complete')
})

test('a replayed step queues nothing for the screen reader and shows activity at once (mockup instant)', () => {
  const s = generalSnapshot()
  const a = derive(input(s), {}, NOW, null, { wall: W })
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.team.live.push({ agentId: 'x1', role: 'integrator', display: 'Integrator', glyph: 'integrate', station: 'task:46', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  const t1 = treeFor(s2, { d1: { activity: { tool: 'shell', text: 'Step one', since: NOW } } })
  const t2 = treeFor(s2, { d1: { activity: { tool: 'shell', text: 'Step two', since: NOW } } })
  const r1 = derive(input(s2, { tree: t1 }), {}, NOW + 1000, a.memo, { wall: W + 1, replay: true })
  assert.equal(r1.memo.announcer.dueAt, null)
  assert.equal(r1.memo.announcer.queue.length, 0)
  const r2 = derive(input(s2, { tree: t2 }), {}, NOW + 2000, r1.memo, { wall: W + 1, replay: true })
  assert.equal(laneOf(r2.view, 't:42')!.agents[0]!.activity, 'Step two', 'no throttle inside a replay')
  // The painted frame after the replay: the newest text at once, nothing announced for the replayed steps.
  const paint = derive(input(s2, { tree: t2 }), {}, NOW + 2000, r2.memo, { wall: W + 1 })
  assert.equal(laneOf(paint.view, 't:42')!.agents[0]!.activity, 'Step two')
  assert.equal(paint.view.announce, null)
  assert.equal(paint.memo.announcer.dueAt, null, 'the replayed agent counts as seen')
  // The first live change after the replay is not held back either (mockup shownAt stays 0).
  const t3 = treeFor(s2, { d1: { activity: { tool: 'shell', text: 'Step three', since: NOW } } })
  assert.equal(laneOf(derive(input(s2, { tree: t3 }), {}, NOW + 2000, paint.memo, { wall: W + 2 }).view, 't:42')!.agents[0]!.activity, 'Step three')
})

/* ------------------------------------------------------------------ handoff pulses */

const pulseKeys = (r: DeriveResult) => (r.view.map?.pulses ?? []).map(p => p.key)

test('handoff pulses: the newest step pulses on the first paint, older steps never (mockup renderMap after a fast-forward)', () => {
  const s = generalSnapshot()
  s.team.edges.push({ from: 'd2', to: 'r1', kind: 'handoff', at: '2026-11-13T13:55:00.000Z' })
  s.team.edges.push({ from: 'd1', to: 'r1', kind: 'handoff', at: AT })
  const first = derive(input(s, { full: true }), FULL(), NOW)
  assert.deepEqual(pulseKeys(first), [`d1>r1@${AT}`])
  // Listed while its window lasts (a derive whose view does not paint cannot lose it), then gone for good.
  assert.deepEqual(pulseKeys(derive(input(s, { full: true }), FULL(), NOW + 100, first.memo)), [`d1>r1@${AT}`])
  const gone = derive(input(s, { full: true }), FULL(), NOW + PULSE_KEEP_MS, first.memo)
  assert.deepEqual(pulseKeys(gone), [])
  assert.deepEqual(pulseKeys(derive(input(s, { full: true }), FULL(), NOW + PULSE_KEEP_MS + 100, gone.memo)), [])
})

test('handoff pulses: a pulse from a derive that did not paint is drawn by the next one', () => {
  const s = generalSnapshot()
  const a = derive(input(s, { full: true }), FULL(), NOW)
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.team.edges.push({ from: 'd1', to: 'r1', kind: 'handoff', at: iso(NOW + 500) })
  const key = `d1>r1@${iso(NOW + 500)}`
  const lost = derive(input(s2, { full: true }), FULL(), NOW + 500, a.memo)
  assert.deepEqual(pulseKeys(lost), [key])
  assert.deepEqual(pulseKeys(derive(input(s2, { full: true }), FULL(), NOW + 516, lost.memo)), [key], 'the next frame still lists it')
  // Seen while docked (no map): it waits for the map within the next revision.
  const d = derive(input(s2), {}, NOW + 500, a.memo)
  assert.equal(d.view.map, null)
  assert.deepEqual(pulseKeys(derive(input(s2, { full: true }), FULL(), NOW + 3000, d.memo)), [key])
  const s3 = structuredClone(s2)
  s3.rev += 2
  assert.deepEqual(pulseKeys(derive(input(s3, { full: true }), FULL(), NOW + 3000, d.memo)), [], 'two revisions later it has gone')
})

test('handoff pulses: the handoff of a replayed step pulses on the first painted frame after the replay', () => {
  const s = generalSnapshot()
  const a = derive(input(s, { full: true }), FULL(), NOW, null, { wall: W })
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.team.edges.push({ from: 'd1', to: 'r1', kind: 'handoff', at: iso(NOW + 500) })
  const key = `d1>r1@${iso(NOW + 500)}`
  const s3 = structuredClone(s2)
  s3.rev += 1
  s3.at = iso(NOW + 9000)
  const r1 = derive(input(s2, { full: true }), FULL(), NOW + 500, a.memo, { wall: W + 1, replay: true })
  const r2 = derive(input(s3, { full: true }), FULL(), NOW + 9000, r1.memo, { wall: W + 1, replay: true })
  // Hours of wall time may pass before the paint: the window starts when it is drawn on a painted frame.
  const paint = derive(input(s3, { full: true }), FULL(), NOW + 9000, r2.memo, { wall: W + 5000 })
  assert.deepEqual(pulseKeys(paint), [key])
  assert.deepEqual(pulseKeys(derive(input(s3, { full: true }), FULL(), NOW + 9000, paint.memo, { wall: W + 5000 + PULSE_KEEP_MS })), [])
  // A handoff two steps before the newest does not pulse (mockup r.step - h.step <= 1).
  const s4 = structuredClone(s3)
  s4.rev += 1
  const r3 = derive(input(s4, { full: true }), FULL(), NOW + 9000, r2.memo, { wall: W + 1, replay: true })
  assert.deepEqual(pulseKeys(derive(input(s4, { full: true }), FULL(), NOW + 9000, r3.memo, { wall: W + 2 })), [])
})
