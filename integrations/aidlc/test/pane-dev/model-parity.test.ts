/**
 * The dev source through A03's real model (read-only imports of `src/pane/model`), with the linger mode
 * the harness asks for (`DEMO_LINGER`, non-finite: the source folds). For the pictures A09 compares, the
 * agent rows the model shows and every task's "n done" must equal what the mock (the mockup's run model)
 * draws and counts: rows = the agents the mock has not folded, "n done" = the mock's `t.finished`.
 * Timing follows the shots (`parity/shots.cjs`): the page boots, then the picture is taken 1.3 s later.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PaneInput } from '../../src/contract/index.js'
import { collectAgents } from '../../src/pane/model/agents.js'
import type { AgentInfo } from '../../src/pane/model/agents.js'
import { derive, LOG_CAP } from '../../src/pane/model/index.js'
import type { ModelMemo, PaneUi, PaneView } from '../../src/pane/model/index.js'
import { DEMO_LINGER, DevSource, parseParams } from '../../src/pane/dev/index.js'
import type { MockRun } from '../../src/pane/dev/index.js'
import { FakeTimers } from './helpers.js'

/** The model's fold windows as the pane gets them from `dev.linger` (requests/A04.md item 10). */
const FOLDS = { lingerMs: DEMO_LINGER.doneMs, failedLingerMs: DEMO_LINGER.failedMs } satisfies Partial<PaneUi>

interface Seen { rows: string[]; visible: AgentInfo[]; done: Map<number, number>; lanes: Map<string, string[]> }

/** What the model shows for one input: the visible agents (collectAgents) and, from the docked view, each task's "n done" and each lane's rows. */
function seen(input: PaneInput, now: number): Seen {
  const snap = input.snapshot
  const complete = new Set((snap?.tasks ?? []).filter(t => t.status === 'complete').map(t => t.id))
  const ar = collectAgents({
    input, now, tick: Math.floor(now / 1000) * 1000, paused: snap?.run?.state === 'paused', taskComplete: id => complete.has(id),
    forcedFold: new Set(), shown: new Map(), stationSeen: new Map(), handoffSeen: new Map(), firstRun: true,
    lingerMs: FOLDS.lingerMs, failedLingerMs: FOLDS.failedLingerMs,
  })
  const visible = ar.agents.filter(a => a.visible)
  const { view } = derive(input, { ...FOLDS, completeAll: true }, now)
  const done = new Map<number, number>(); const lanes = new Map<string, string[]>()
  for (const l of [...view.lanes, ...view.upNext.rows, ...view.complete.rows]) {
    if (l.kind === 'task') done.set(l.id, l.folded)
    lanes.set(l.key, l.agents.map(a => a.id))
  }
  return { rows: visible.map(a => a.id).sort(), visible, done, lanes }
}

const mockRows = (r: MockRun): string[] => r.agents.filter(a => a.gone !== true).map(a => a.id).sort()

function boot(query: string, waitMs = 1300) {
  const timers = new FakeTimers()
  const src = new DevSource({ params: parseParams(query), timers })
  timers.advance(waitMs)
  return { timers, src, look: () => seen(src.get(), src.clock()), run: () => src.player.run! }
}

/** Rows and every task's "n done" equal the mock's; every lane row is a visible agent. */
function parity(b: ReturnType<typeof boot>, label: string): Seen {
  const s = b.look(); const r = b.run()
  assert.deepEqual(s.rows, mockRows(r), `${label}: the agent rows the mockup draws`)
  for (const t of r.tasks) assert.equal(s.done.get(t.id) ?? 0, t.finished, `${label}: Task ${String(t.id)} "n done"`)
  for (const [key, ids] of s.lanes) for (const id of ids) assert.ok(s.rows.includes(id), `${label}: lane ${key} row ${id} is a visible agent`)
  return s
}

test('general at=24: t1 lingers through the boot pause and folds into "1 done" on 42 exactly when the mock folds it', () => {
  const b = boot('scn=general&at=24', 0)
  let s = parity(b, 'at 24, boot')
  assert.ok(s.rows.includes('t1')); assert.equal(s.done.get(42), 0)
  b.timers.advance(6000)
  s = parity(b, 'at 24, +6000 ms')
  assert.ok(s.rows.includes('t1'), 'still a row 1 ms before the fold'); assert.equal(s.done.get(42), 0)
  b.timers.advance(1)
  s = parity(b, 'at 24, +6001 ms')
  assert.ok(!s.rows.includes('t1'), 'the row goes with the mock fold'); assert.equal(s.done.get(42), 1)
})

test('general-27: the Python developer and the Test author linger as rows, no "1 done"', () => {
  const s = parity(boot('scn=general&at=27&speed=0.5'), 'general-27')
  assert.ok(s.rows.includes('t1') && s.rows.includes('d1'))
  assert.ok(s.lanes.get('t:42')!.includes('t1') && s.lanes.get('t:41')!.includes('d1'))
  assert.deepEqual([s.done.get(41), s.done.get(42)], [0, 0])
})

test('general-29: 42 reads "1 done" (t1 folded during the picture wait), d1 still lingers on 41', () => {
  const s = parity(boot('scn=general&at=29&speed=0.5'), 'general-29')
  assert.ok(!s.rows.includes('t1') && s.rows.includes('d1'))
  assert.deepEqual([s.done.get(41), s.done.get(42)], [0, 1])
})

test('general-31: 41 and 42 read "1 done"; the failure classifier lingers on 43', () => {
  const s = parity(boot('scn=general&at=31&speed=0.5'), 'general-31')
  assert.ok(!s.rows.includes('t1') && !s.rows.includes('d1') && s.rows.includes('c1'))
  assert.deepEqual([s.done.get(41), s.done.get(42), s.done.get(43)], [1, 1, 0])
})

test('an approval wait: the planner row goes when the mock folds it, while the run clock stands still', () => {
  const b = boot('scn=general&at=10', 0)
  const clock = b.src.clock()
  assert.equal(b.src.player.waiting, true)
  assert.ok(parity(b, 'approval, boot').rows.includes('p1'))
  b.timers.advance(5400)
  assert.ok(parity(b, 'approval, +5400 ms').rows.includes('p1'), 'lingers until the mock folds it')
  b.timers.advance(1)
  assert.ok(!parity(b, 'approval, +5401 ms').rows.includes('p1'), 'folded at the mock fold')
  assert.equal(b.src.clock(), clock, 'the clock never moved'); assert.equal(b.src.player.waiting, true)
})

test('held: "1 done" on 42 (t1) and 43 (c1), no agent rows; the stopped agents neither linger nor count', () => {
  const s = parity(boot('scn=held'), 'held')
  assert.deepEqual(s.rows, [])
  assert.deepEqual([s.done.get(42), s.done.get(43)], [1, 1])
})

test('paused: 42 reads "1 done"; the stopped agents stay as Paused rows', () => {
  const b = boot('scn=paused')
  const s = parity(b, 'paused')
  assert.equal(s.done.get(42), 1)
  assert.ok(s.visible.some(a => a.status === 'paused'))
})

test('finished: no agent rows; every closed task counts what the mockup counted', () => {
  const b = boot('scn=finished')
  const s = parity(b, 'finished')
  assert.deepEqual(s.rows, [])
  assert.ok(b.run().tasks.every(t => t.status === 'complete') && [...s.done.values()].some(n => n > 0))
})

test('kit: the failure classifier still lingers on 43, as in the mockup', () => {
  const s = parity(boot('scn=kit'), 'kit')
  assert.ok(s.rows.includes('c1')); assert.equal(s.done.get(43), 0)
})

test('translation-60: the six finished agents at simplify and cli still show', () => {
  const s = parity(boot('scn=translation&at=60&speed=0.5'), 'translation-60')
  const finished = s.visible.filter(a => a.status === 'done' && (a.station === 'module:simplify' || a.station === 'module:cli')).map(a => a.name).sort()
  assert.deepEqual(finished, ['Equivalence verifier', 'Idiom reviewer', 'Test author', 'Translator', 'Translator', 'Translator'])
})

/**
 * The pane's first paint as A08a draws it with `dev.replay` (requests/A04.md item 14): every replay frame
 * derived in order with the memo carried, then the current input at the source clock.
 */
function firstPaint(src: DevSource): PaneView {
  const ui: Partial<PaneUi> = { ...FOLDS, completeAll: true }
  let memo: ModelMemo | null = null
  for (const f of src.replay().frames) memo = derive(f.input, ui, f.clock, memo).memo
  return derive(src.get(), ui, src.clock(), memo).view
}
const lines = (view: PaneView): string[] => view.log.map(e => e.text)

/** The pictures whose first paint folds a replay, as the shots take them (boot, then 1.3 s). */
const REPLAY_CASES: readonly (readonly [string, string])[] = [
  ['general-12', 'scn=general&at=12&speed=0.5'],
  ['general-27', 'scn=general&at=27&speed=0.5'],
  ['tasks14', 'scn=general&at=27&speed=0.5&tasks=14'],
  ['finished', 'scn=finished'],
  ['question', 'scn=question'],
  ['held', 'scn=held'],
  ['translation-9', 'scn=translation&at=9&speed=0.5'],
  ['translation-60', 'scn=translation&at=60&speed=0.5'],
]
/** DEVIATIONS.md entry 13 (a): the contract has no per-unit count of differing golden pairs, so the pane never words these lines. */
const NO_CONTRACT_LINE = /: \d+ of \d+ golden pairs differ$/u
/** DEVIATIONS.md entry 13 (b): a gate closed with its task reads as an ordinary pass line ("Task 46: Deploy readiness passed"). */
const EXTRA_PASS_LINE = /^Task \d+: .+ passed$/u

test('replay: the activity list keeps the lines only a skipped step proves, as the mockup event log does', () => {
  const firstLines = (q: string): string[] => lines(firstPaint(boot(q).src))
  const has = (got: string[], want: readonly string[], label: string): void => { for (const l of want) assert.ok(got.includes(l), `${label}: ${l}`) }
  // general-27 and tasks14 / rm: the validation check of Task 41 (passed two steps later)
  has(firstLines('scn=general&at=27&speed=0.5'), ['Task 41: checking Validation'], 'general-27')
  has(firstLines('scn=general&at=27&speed=0.5&tasks=14'), ['Task 41: checking Validation'], 'tasks14')
  // general-12: the approval asked for and given during the fast-forward
  has(firstLines('scn=general&at=12&speed=0.5'), ['Design approval requested', 'Design approved by you'], 'general-12')
  // finished: the deploy readiness check of Task 46
  has(firstLines('scn=finished'), ['Task 46: checking Deploy readiness'], 'finished')
  // question: the validation check of Task 42 the prepared run passed through
  has(firstLines('scn=question'), ['Task 42: checking Validation'], 'question')
  // held: the implementation check of Task 44 and the start lines of the agents the held turn stopped (their segments left the history)
  has(firstLines('scn=held'), ['Task 44: checking Implementation', 'Test reviewer started on Task 43', 'Correctness reviewer started on Task 42', 'Python developer started on Task 45', 'Python developer started on Task 44'], 'held')
  // translation-9: the campaign design approval asked for and given during the fast-forward
  has(firstLines('scn=translation&at=9&speed=0.5'), ['Campaign design approval requested', 'Design approved by you'], 'translation-9')
  // translation-60: the unit parked while the run played
  assert.ok(firstLines('scn=translation&at=60&speed=0.5').some(l => l.endsWith('parked and bridged through FFI')), 'translation-60')
})

/** One divergence between the activity list and the mockup event log (collected over every replay case, asserted once). */
interface LogMismatch {
  readonly label: string
  /** 1-based index in the mockup log (newest first) where the walk stood. */
  readonly mockLine: number
  /** 1-based index in the activity list (newest first) of the offending line, 0 when the line is missing. */
  readonly viewLine: number
  readonly expected: string
  readonly actual: string
  readonly problem: string
  readonly view: readonly string[]
  readonly mock: readonly string[]
}
/** At most this many divergences per case are listed (the walk resyncs, but a broken case can cascade). */
const MISMATCHES_PER_CASE = 10

test('replay: every line of the mockup event log is in the activity list, in the mockup order, once (DEVIATIONS 13 aside)', () => {
  const out: LogMismatch[] = []
  for (const [label, q] of REPLAY_CASES) {
    const b = boot(q)
    const view = lines(firstPaint(b.src))
    // the mock log (the mockup run.log: newest first, at most 60), without the lines no contract field can give (13 a)
    const mock = b.run().log.map(e => e.text).filter(t => !NO_CONTRACT_LINE.test(t))
    const mockTexts = new Set(mock)
    let found = 0; let dropped = 0
    const note = (mockLine: number, viewLine: number, expected: string, actual: string, problem: string): void => {
      if (found++ >= MISMATCHES_PER_CASE) { dropped++; return }
      out.push({ label, mockLine, viewLine, expected, actual, problem, view: view.slice(0, 6), mock: mock.slice(0, 6) })
    }
    if (mock.length === 0) { note(0, 0, '(any line)', '(none)', 'the mock logged nothing'); continue }
    // walk the view newest first: a line the mock has must be the next mock line (order kept, nothing doubled);
    // any other line may only be a pass line of a gate closed with its task (13 b)
    let i = 0
    const extra: string[] = []
    for (let v = 0; v < view.length && i < mock.length; v++) {
      const t = view[v]!
      if (!mockTexts.has(t)) {
        extra.push(t)
        if (!EXTRA_PASS_LINE.test(t)) note(i + 1, v + 1, '(a mockup line or a 13 (b) pass line)', t, 'not a mockup line and not a DEVIATIONS 13 (b) pass line')
        continue
      }
      if (t === mock[i]) { i++; continue }
      // out of order: resync on the next mock copy of this text, so later divergences are still reported
      const j = mock.indexOf(t, i + 1)
      if (j > i) {
        note(i + 1, v + 1, mock[i]!, t, `out of order: mockup lines ${String(i + 1)} to ${String(j)} are not above it`)
        i = j + 1
      } else {
        note(i + 1, v + 1, mock[i]!, t, 'doubled or out of order: the mockup has this line only further up')
      }
    }
    // every mockup line is there, unless the 60-line cap pushed the oldest ones out to make room for 13 (b) lines
    if (i < mock.length) {
      if (view.length !== LOG_CAP) note(i + 1, 0, mock[i]!, '(missing)', `missing with ${String(mock.length - i - 1)} older while the list is not full (${String(view.length)} of ${String(LOG_CAP)})`)
      else if (mock.length - i > extra.length) note(i + 1, 0, mock[i]!, '(missing)', `more mockup lines missing (${String(mock.length - i)}) than 13 (b) lines took (${String(extra.length)})`)
    }
    if (dropped > 0) out.push({ label, mockLine: 0, viewLine: 0, expected: '', actual: '', problem: `${String(dropped)} more divergences not listed`, view: [], mock: [] })
  }
  assert.equal(out.length, 0, `activity list against the mockup event log, every replay case:\n${JSON.stringify(out, null, 2)}`)
})

/**
 * The first general `at=` boot (speed 0.5, picture taken 1.3 s later) whose mock satisfies `pred`: the
 * script step that first makes a log fact true, found without hard-coding step numbers.
 */
function firstGeneralBoot(pred: (r: MockRun) => boolean, label: string): ReturnType<typeof boot> {
  for (let at = 1; at <= 90; at++) {
    const b = boot(`scn=general&at=${String(at)}&speed=0.5`)
    if (pred(b.run())) return b
  }
  assert.fail(`${label}: no general at= boot reaches it`)
}
const mockCount = (r: MockRun, text: string): number => r.log.filter(e => e.text === text).length
const viewCount = (got: readonly string[], text: string): number => got.filter(t => t === text).length

/** The mockup failure line of the database developer (mockup failA logs the role and the failure text). */
const D2_FAILED = 'Database developer failed: 2 failed: test_cursor_resume, test_resume_after_crash'

test('log keep: a failed agent keeps its failure detail after its retry starts (requests/A04.md item 18)', () => {
  const retried = (r: MockRun): boolean => { const a = r.agents.find(x => x.id === 'd2'); return a !== undefined && a.attempt >= 2 }
  const cases: [string, ReturnType<typeof boot>][] = [
    ['general, first boot after the retry spawn', firstGeneralBoot(retried, 'retry spawn')],
    ['finished', boot('scn=finished')], ['question', boot('scn=question')], ['held', boot('scn=held')],
  ]
  for (const [label, b] of cases) {
    assert.ok(retried(b.run()), `${label}: the database developer was retried`)
    assert.equal(mockCount(b.run(), D2_FAILED), 1, `${label}: the mock logged the failure once, with its detail`)
    const got = lines(firstPaint(b.src))
    assert.equal(viewCount(got, D2_FAILED), 1, `${label}: the activity list keeps the failure line with its detail`)
    assert.equal(viewCount(got, 'Database developer failed'), 0, `${label}: no failure line without its detail`)
  }
})

test('log keep: handoff lines keep both names after the agents left the tree and the history (held, requests/A04.md item 18)', () => {
  const b = boot('scn=held')
  const mock = new Set(b.run().log.map(e => e.text))
  const got = lines(firstPaint(b.src))
  for (const want of ['Failure classifier handed off to Database developer', 'Database developer handed off to Failure classifier', 'Test author handed off to Python developer']) {
    assert.ok(mock.has(want), `held: the mock logged "${want}"`)
    assert.ok(got.includes(want), `held: the activity list keeps "${want}"`)
  }
  for (const t of got) if (t.includes(' handed off to ')) assert.ok(mock.has(t), `held: "${t}" is a mockup handoff line (no agent id in place of a name)`)
})

/** The line tGate logs each time Task 43 implementation runs again after its failure (mockup steps at lines 965 and 968). */
const T43_RETRY = 'Task 43: retrying Implementation, attempt 2'

test('log keep: a gate checked again is a line of its own, as often as the mockup logs it (requests/A04.md item 19)', () => {
  const rechecked = (r: MockRun): boolean => mockCount(r, T43_RETRY) >= 2
  const cases: [string, ReturnType<typeof boot>][] = [
    ['general, first boot after the re-check', firstGeneralBoot(rechecked, 're-check')],
    ['question', boot('scn=question')], ['held', boot('scn=held')],
  ]
  for (const [label, b] of cases) {
    const want = mockCount(b.run(), T43_RETRY)
    assert.equal(want, 2, `${label}: the mock logged the retry line twice`)
    assert.equal(viewCount(lines(firstPaint(b.src)), T43_RETRY), want, `${label}: the activity list has the retry line as often as the mock`)
  }
})

test('replay: the first paint after the replay still shows the rows and "n done" the mockup shows', () => {
  for (const q of ['scn=general&at=27&speed=0.5', 'scn=general&at=31&speed=0.5', 'scn=held', 'scn=paused', 'scn=finished']) {
    const b = boot(q); const view = firstPaint(b.src); const r = b.run()
    const live = new Set(r.agents.filter(a => a.gone !== true).map(a => a.id))
    for (const l of [...view.lanes, ...view.upNext.rows, ...view.complete.rows]) {
      for (const a of l.agents) assert.ok(live.has(a.id), `${q}: lane ${l.key} row ${a.id} is an agent the mockup draws`)
      if (l.kind === 'task') assert.equal(l.folded, r.tasks.find(t => t.id === l.id)?.finished ?? 0, `${q}: Task ${String(l.id)} "n done"`)
    }
  }
})
