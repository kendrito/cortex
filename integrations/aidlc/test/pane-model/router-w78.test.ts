process.env.TZ = 'UTC'
/**
 * Requests router w78 (notes/A03.md round 18): gates off in the profile in the lane name, the gate
 * row name and the inline detail (requests/A08b.md items 9 to 11), and activity lines that keep
 * their first time when a source stamps them again (requests/A08c.md item 13). Round 19: task lines
 * keep their place among lines of the same time when other tasks gain or lose lines. Round 20: a
 * line on screen keeps its place when its task closes; the close line heads its own block.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, GateKey, Task } from '../../src/contract/index.js'
import { DETAIL, EMPTY_LOG_KEEP, LANES, deriveLog, derive, profileCounts, taskDetail } from '../../src/pane/model/index.js'
import type { LogEntry, LogKeep, TaskLaneView } from '../../src/pane/model/index.js'
import { Player, toSnapshot } from '../../src/pane/dev/index.js'
import { AT, generalSnapshot, gates, paneInput, task } from '../fixtures/contract/snapshots.js'
import { treeFor } from './tree.js'

const NOW = Date.parse(AT)
const iso = (ms: number) => new Date(ms).toISOString()
const LIGHT_OFF: readonly GateKey[] = ['design', 'validation', 'integration', 'deployment', 'audit']

/** A task with the given gates turned off in the profile (state off, status skip). */
function withOff(t: Task, off: readonly GateKey[]): Task {
  return { ...t, gates: t.gates.map(g => (off.includes(g.key) ? { ...g, state: 'off' as const, status: 'skip' as const, as_of: null } : g)) }
}

const ctx = (full: boolean) => ({ full, words: new Map<number, never>(), kitDown: false, stale: false, kitAsOf: null, checkAt: null, snapshotAt: null })

/* ------------------------------------------------------------------ lane name (item 9) */

test('lane name: counts only the gates in the profile and names the off ones', () => {
  assert.equal(LANES.laneAria(41, 'Export schema v2', 'Done', 3, 3, 5), 'Task 41, Export schema v2, done. 3 of 3 gates passed, 5 off in this profile.')
  assert.equal(LANES.laneAria(41, 'Export schema v2', 'Done', 8, 8, 0), 'Task 41, Export schema v2, done. 8 of 8 gates passed.', 'no off part when none is off')
  const t = withOff(task(41, { status: 'complete', gates: gates({ intake: 'pass', planning: 'pass', implementation: 'pass' }) }), LIGHT_OFF)
  assert.deepEqual(profileCounts(t), { on: 3, off: 5 })
  assert.deepEqual(profileCounts(task(42)), { on: 8, off: 0 })
})

test('lane name in the view: a Light task reads N of 3, the general harness keeps N of 8', () => {
  const s = generalSnapshot()
  const plain = derive({ ...paneInput(s, false), tree: treeFor(s) }, {}, NOW).view
  const l43 = plain.lanes.find(l => l.key === 't:43') as TaskLaneView
  assert.ok(l43.aria.endsWith('. 3 of 8 gates passed.'), l43.aria)
  const light: AidlcSnapshot = structuredClone(s)
  light.tasks![2] = withOff(light.tasks![2]!, LIGHT_OFF)
  const v = derive({ ...paneInput(light, false), tree: treeFor(light) }, {}, NOW).view
  const lane = v.lanes.find(l => l.key === 't:43') as TaskLaneView
  assert.ok(lane.aria.endsWith('. 2 of 3 gates passed, 5 off in this profile.'), lane.aria)
})

/* ------------------------------------------------------------------ gate row name (item 10) */

test('gate row name: an off gate has no hardness', () => {
  assert.equal(DETAIL.gateAria('G-DEP', 'Deploy readiness', 'off', 'Off in this profile', null), 'G-DEP Deploy readiness: Off in this profile')
  assert.equal(DETAIL.gateAria('G-DEP', 'Deploy readiness', 'soft', 'Passed', null), 'G-DEP Deploy readiness, soft gate: Passed')
  assert.equal(DETAIL.gateAria('G-IMP', 'Implementation', 'hard', 'Failed', 'x failed'), 'G-IMP Implementation, hard gate: Failed. x failed')
  const t = withOff(task(41, { gates: gates({ intake: 'pass', planning: 'pass', implementation: 'pass' }) }), LIGHT_OFF)
  const rows = taskDetail(t, ctx(true)).gates
  assert.equal(rows.length, 8, 'the inspector form lists all eight')
  const dep = rows.find(r => r.key === 'deployment')!
  assert.equal(dep.aria, 'G-DEP Deploy readiness: Off in this profile')
  const imp = rows.find(r => r.key === 'implementation')!
  assert.match(imp.aria, /^G-IMP Implementation, hard gate: Passed/u)
})

/* ------------------------------------------------------------------ inline rows (item 11) */

test('inline detail: a gate that failed and was then turned off is only named in the off line', () => {
  const base = task(43, {
    status: 'in_progress',
    gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'running' }, {
      deployment: { previous: [{ status: 'fail', message: 'no rollback plan', at: iso(NOW - 60000), attempt: 1 }] },
    }),
  })
  const t = withOff(base, ['deployment'])
  const inline = taskDetail(t, ctx(false))
  assert.ok(!inline.gates.some(r => r.key === 'deployment'), 'no inline row for the off gate')
  assert.equal(inline.offInProfile, 'Off in this profile: Deploy readiness')
  const full = taskDetail(t, ctx(true))
  const dep = full.gates.find(r => r.key === 'deployment')!
  assert.equal(dep.history.length, 1, 'the inspector keeps the attempt history')
  // A failed attempt on a gate still in the profile stays an inline row.
  const on = taskDetail(base, ctx(false))
  assert.ok(on.gates.some(r => r.key === 'deployment'))
})

/* ------------------------------------------------------------------ first time kept (item 13) */

test('activity list: a line stamped again keeps its first time and place', () => {
  const s = generalSnapshot()
  const a = deriveLog(s, [], EMPTY_LOG_KEEP)
  const key = 'gate:41:implementation:pass'
  const first = a.log.find(e => e.key === key)!
  assert.ok(first, 'the pass line is logged')
  // The same pass stamped again a minute later (a source that re-stamps an unchanged gate).
  const later = NOW + 60000
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.at = iso(later)
  s2.tasks![0]!.gates = s2.tasks![0]!.gates.map(g => (g.key === 'implementation' ? { ...g, as_of: iso(later) } : g))
  const b = deriveLog(s2, [], a.keep)
  assert.deepEqual(b.log.map(e => e.key), a.log.map(e => e.key), 'no line moves')
  const again = b.log.find(e => e.key === key)!
  assert.equal(again, first, 'the same line object: first time and words')
  assert.equal(again.at, NOW)
  // Idempotent.
  assert.deepEqual(deriveLog(structuredClone(s2), [], b.keep).log, b.log)
})

test('activity list: a running gate checked again adds one line on top and moves nothing else', () => {
  const s = generalSnapshot()
  const a = deriveLog(s, [], EMPTY_LOG_KEEP)
  const later = NOW + 60000
  const s2 = structuredClone(s)
  s2.rev += 1
  s2.at = iso(later)
  s2.tasks![2]!.gates = s2.tasks![2]!.gates.map(g => (g.key === 'implementation' ? { ...g, as_of: iso(later) } : g))
  const b = deriveLog(s2, [], a.keep)
  assert.equal(b.log.length, a.log.length + 1)
  assert.equal(b.log[0]!.at, later)
  assert.deepEqual(b.log.slice(1).map(e => e.key), a.log.map(e => e.key), 'the older lines keep their order')
  for (let i = 0; i < a.log.length; i++) assert.equal(b.log[i + 1], a.log[i], 'kept lines are the same objects')
})

/* ------------------------------------------------------------------ same-time places (item 13, round 19) */

/** A task with the given gate statuses, every listed gate checked at `at`. */
function taskAt(id: number, status: Task['status'], st: Partial<Record<GateKey, Task['gates'][number]['status']>>, at: number): Task {
  const t = task(id, { status, since: iso(at), gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', ...st }) })
  return { ...t, gates: t.gates.map(g => (st[g.key] !== undefined ? { ...g, as_of: iso(at), source: 'check' as const, attempt: 1 } : g)) }
}

function snapAt(base: AidlcSnapshot, at: number, tasks: Task[]): AidlcSnapshot {
  const s = structuredClone(base)
  s.rev += 1
  s.at = iso(at)
  s.tasks = tasks
  return s
}

test('activity list: a newer open task gaining a line moves none of the older same-time lines', () => {
  const T = NOW
  const s0 = generalSnapshot()
  // Tasks 42 and 43 both have lines at T; 42 is still checking Validation.
  const s1 = snapAt(s0, T, [
    s0.tasks![0]!,
    taskAt(42, 'review', { implementation: 'pass', validation: 'running' }, T),
    taskAt(43, 'review', { implementation: 'pass', validation: 'pass' }, T),
    task(44), task(45), task(46),
  ])
  const a = deriveLog(s1, [], EMPTY_LOG_KEEP)
  // A minute later 42 passes Validation: its check line is kept (no longer made) at T.
  const t42 = taskAt(42, 'review', { implementation: 'pass', validation: 'pass' }, T)
  t42.gates = t42.gates.map(g => (g.key === 'validation' ? { ...g, as_of: iso(T + 60000) } : g))
  const s2 = snapAt(s1, T + 60000, [s1.tasks![0]!, t42, s1.tasks![2]!, task(44), task(45), task(46)])
  const b = deriveLog(s2, [], a.keep)
  assert.ok(b.log.some(e => e.key.startsWith('gate:42:validation:run1@')), 'the check line is kept')
  assert.equal(b.log[0]!.key, 'gate:42:validation:pass')
  assert.deepEqual(b.log.slice(1).map(e => e.key), a.log.map(e => e.key), 'older lines keep their order after the result')
  // Two minutes later the newer open task 44 starts Implementation (pushed before 42 and 43 in the group).
  const t44 = taskAt(44, 'in_progress', { implementation: 'running' }, T + 120000)
  const s3 = snapAt(s2, T + 120000, [s2.tasks![0]!, s2.tasks![1]!, s2.tasks![2]!, t44, task(45), task(46)])
  const c = deriveLog(s3, [], b.keep)
  assert.equal(c.log.length, b.log.length + 1)
  assert.equal(c.log[0]!.key, `gate:44:implementation:run1@${iso(T + 120000)}`)
  assert.deepEqual(c.log.slice(1).map(e => e.key), b.log.map(e => e.key), 'every older line keeps its order')
  for (let i = 0; i < b.log.length; i++) assert.equal(c.log[i + 1], b.log[i], 'kept lines are the same objects')
  // The same-time lines of 42 read as the mockup logged them: the check above the Implementation result.
  const at42 = c.log.filter(e => e.at === T && e.key.startsWith('gate:42:')).map(e => e.key)
  assert.deepEqual(at42, [`gate:42:validation:run1@${iso(T)}`, 'gate:42:implementation:pass'])
  // Idempotent.
  assert.deepEqual(deriveLog(structuredClone(s3), [], c.keep).log, c.log)
})

/** The lines at `at` of tasks 42 and 43 (gate and close lines), asserting one block per task with its close line on top. */
function blocks(log: readonly LogEntry[], at: number, label: string): LogEntry[] {
  const own = log.filter(e => e.at === at && /^(gate|task):4[23](:|$)/u.test(e.key))
  const ids = own.map(e => e.key.split(':')[1]!)
  // one block per task: the task id changes at most once down the list
  let changes = 0
  for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]) changes++
  assert.ok(changes <= 1, `${label}: lines interleave: ${own.map(e => e.key).join(', ')}`)
  for (const id of ['42', '43']) {
    const close = own.findIndex(e => e.key === `task:${id}`)
    if (close < 0) continue
    const first = own.findIndex(e => e.key.startsWith(`gate:${id}:`))
    assert.ok(first >= 0 && close === first - 1, `${label}: the close line of ${id} sits directly above its gate lines`)
  }
  return own
}

/** `later` lists the lines of `earlier` in the same order (other lines may sit between them), as the same objects. */
function keptInOrder(earlier: readonly LogEntry[], later: readonly LogEntry[], label: string): void {
  const keys = new Set(earlier.map(e => e.key))
  const still = later.filter(e => keys.has(e.key))
  assert.deepEqual(still.map(e => e.key), earlier.map(e => e.key), `${label}: lines keep their order`)
  for (let i = 0; i < earlier.length; i++) assert.equal(still[i], earlier[i], `${label}: ${earlier[i]!.key} is the same object`)
}

test('activity list: two tasks closing in reverse plan order leave their same-time lines where they were', () => {
  const T = NOW
  const s0 = generalSnapshot()
  const all = { implementation: 'pass', validation: 'pass', integration: 'pass', deployment: 'pass' } as const
  const s1 = snapAt(s0, T, [s0.tasks![0]!, taskAt(42, 'review', all, T), taskAt(43, 'review', all, T), task(44), task(45), task(46)])
  const a = deriveLog(s1, [], EMPTY_LOG_KEEP)
  const one = blocks(a.log, T, 'both open')
  assert.equal(one.length, 8)
  assert.ok(one[0]!.key.startsWith('gate:42:'), 'open tasks: 42 above 43')
  // 43 (later in the plan) closes first, then 42; their gate times stay T, so the close lines are at T.
  const s2 = snapAt(s1, T + 60000, [s1.tasks![0]!, s1.tasks![1]!, { ...s1.tasks![2]!, status: 'complete' }, task(44), task(45), task(46)])
  const b = deriveLog(s2, [], a.keep)
  const two = blocks(b.log, T, '43 closed')
  assert.deepEqual(two.map(e => e.key), [...one.slice(0, 4).map(e => e.key), 'task:43', ...one.slice(4).map(e => e.key)], 'the close line of 43 heads its block, below 42')
  keptInOrder(one, two, '43 closed')
  const s3 = snapAt(s2, T + 120000, [s2.tasks![0]!, { ...s2.tasks![1]!, status: 'complete' }, s2.tasks![2]!, task(44), task(45), task(46)])
  const c = deriveLog(s3, [], b.keep)
  const three = blocks(c.log, T, 'both closed')
  assert.deepEqual(three.map(e => e.key), ['task:42', ...two.map(e => e.key)], '42 stays above 43, its close line on top')
  keptInOrder(two, three, 'both closed')
  // Every other line keeps its order too.
  keptInOrder(a.log, c.log, 'whole list')
  // Idempotent.
  assert.deepEqual(deriveLog(structuredClone(s3), [], c.keep).log, c.log)
  assert.deepEqual(deriveLog(s3, [], c.keep).log, c.log)
  // A first paint (nothing kept) still reads as one snapshot alone: closed tasks in plan order.
  const fresh = blocks(deriveLog(s3, [], EMPTY_LOG_KEEP).log, T, 'first paint')
  assert.equal(fresh[0]!.key, 'task:43')
  assert.equal(fresh[5]!.key, 'task:42')
})

test('activity list: a kept running line and the lines beside it stay put when its task passes and closes', () => {
  const T = NOW
  const s0 = generalSnapshot()
  // 42 checking Validation and 42 Implementation passed at T, with 43 lines at T.
  const s1 = snapAt(s0, T, [
    s0.tasks![0]!,
    taskAt(42, 'review', { implementation: 'pass', validation: 'running' }, T),
    taskAt(43, 'review', { implementation: 'pass', validation: 'pass' }, T),
    task(44), task(45), task(46),
  ])
  const a = deriveLog(s1, [], EMPTY_LOG_KEEP)
  const one = blocks(a.log, T, 'review')
  assert.deepEqual(one.map(e => e.key), [`gate:42:validation:run1@${iso(T)}`, 'gate:42:implementation:pass', 'gate:43:validation:pass', 'gate:43:implementation:pass'])
  // A minute later 42 passes Validation: the check line is kept only (no longer made).
  const t42 = taskAt(42, 'review', { implementation: 'pass', validation: 'pass' }, T)
  t42.gates = t42.gates.map(g => (g.key === 'validation' ? { ...g, as_of: iso(T + 60000) } : g))
  const s2 = snapAt(s1, T + 60000, [s1.tasks![0]!, t42, s1.tasks![2]!, task(44), task(45), task(46)])
  const b = deriveLog(s2, [], a.keep)
  assert.equal(b.log[0]!.key, 'gate:42:validation:pass')
  keptInOrder(one, blocks(b.log, T, 'passed'), 'passed')
  keptInOrder(a.log, b.log, 'passed, whole list')
  // Then 42 closes while 43 stays open: its close line is dated by the Validation result (T + 1 min).
  const s3 = snapAt(s2, T + 120000, [s2.tasks![0]!, { ...t42, status: 'complete' }, s2.tasks![2]!, task(44), task(45), task(46)])
  const c = deriveLog(s3, [], b.keep)
  const close = c.log.findIndex(e => e.key === 'task:42')
  assert.ok(close >= 0 && c.log[close]!.at === T + 60000, 'the close line is at the Validation result time')
  assert.equal(c.log[close + 1]!.key, 'gate:42:validation:pass', 'the close line heads the line it shares its time with')
  keptInOrder(one, blocks(c.log, T, '42 closed'), '42 closed')
  keptInOrder(b.log, c.log, '42 closed, whole list')
  // Idempotent.
  assert.deepEqual(deriveLog(structuredClone(s3), [], c.keep).log, c.log)
  assert.deepEqual(deriveLog(s3, [], c.keep).log, c.log)
})

/**
 * The general harness script, replayed on a host that stamps gates to the step (every gate line of a
 * step at the same time, so only the places order them): the step that puts 42 and 43 in review logs
 * "Task 42: checking Validation" above "Task 42: Implementation passed" and the 43 lines (mockup logE),
 * and that order stands on every step after it, through the step that closes 42 and 43, the step
 * after it and "Task 44 closed".
 */
test('activity list: a harness replay keeps the review step lines in the mockup order', () => {
  const STEP = 2400
  const coarse = (v: string): string => iso(Math.floor(Date.parse(v) / STEP) * STEP)
  const coarseSnap = (s: AidlcSnapshot): AidlcSnapshot => ({
    ...s,
    tasks: s.tasks?.map(t => ({ ...t, gates: t.gates.map(g => ({ ...g, as_of: g.as_of == null ? null : coarse(g.as_of), previous: g.previous.map(x => ({ ...x, at: coarse(x.at) })) })) })) ?? null,
  })
  const p = new Player()
  p.start('general')
  let keep: LogKeep = EMPTY_LOG_KEEP
  let rev = 1
  let wall = 0
  let log: LogEntry[] = []
  let reviewAt: number | null = null
  let mockOrder: string[] | null = null
  let checked = 0
  let closedBoth = false
  let done = false
  for (let guard = 0; guard < 500 && !p.atEnd && !done; guard++) {
    wall += 600
    p.setNow(wall)
    const out = p.applyStep()
    if (out.wait) p.approve()
    const run = p.run!
    const snap = toSnapshot(p, rev++)
    assert.ok(snap, 'a snapshot')
    const r = deriveLog(coarseSnap(snap), [], keep)
    keep = r.keep
    log = r.log
    if (reviewAt === null) {
      const line = run.log.find(e => e.text === 'Task 42: checking Validation')
      if (line) {
        const first: number = Math.floor(line.t / STEP) * STEP
        reviewAt = first
        mockOrder = run.log.filter(e => e.kind === 'gate' && e.text.startsWith('Task ') && Math.floor(e.t / STEP) * STEP === first).map(e => e.text)
      }
    }
    if (reviewAt !== null) {
      const at: number = reviewAt
      const ours: string[] = log.filter(e => e.kind === 'gate' && e.at === at).map(e => e.text)
      assert.deepEqual(ours, mockOrder, `step ${String(run.step)}: the review step lines keep the mockup order`)
      checked++
    }
    if (run.log.some(e => e.text.startsWith('Task 42 closed')) && run.log.some(e => e.text.startsWith('Task 43 closed'))) closedBoth = true
    done = run.log.some(e => e.text.startsWith('Task 44 closed'))
  }
  assert.ok(closedBoth, 'the replay closes 42 and 43')
  assert.ok(done, 'the replay reaches Task 44 closed')
  assert.deepEqual(mockOrder, ['Task 42: checking Validation', 'Task 42: Implementation passed', 'Task 43: Validation passed', 'Task 43: Implementation passed'])
  assert.ok(checked >= 8, 'checked on the review step and every step after it through Task 44 closed')
  assert.ok(['task:42', 'task:43', 'task:44'].every(k => log.some(e => e.key === k)), 'the close lines are listed')
})
