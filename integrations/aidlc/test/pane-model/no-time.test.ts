process.env.TZ = 'UTC'
/**
 * requests/A23.md item 28 (A03): with no as-of time (the kit never answered, or an out-of-date
 * check without a time) the pane never draws a time slot with no time: no "as of" without a
 * clock, no line that starts with its comma.
 *
 * L4 v1 (A03): the kit-down words follow the reason the Now card names. A kit that was not found
 * and a missing or too old Python say so in the Facts rows, the facts bar and Health alike;
 * "not responding" and "before the kit stopped" are the timeout words only.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot } from '../../src/contract/index.js'
import { KIT_DOWN, derive, fmtClock, kitDownReason } from '../../src/pane/model/index.js'
import type { KitDownReason, PaneView } from '../../src/pane/model/index.js'
import { AT, EARLIER, PANE_STATES, generalSnapshot, paneInput } from '../fixtures/contract/snapshots.js'

const NOW = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }

/** The e2e kit-problem check (apps/web/tests/aidlc-pane.e2e.ts blankTimes) on the whole view, plus the new kit-down phrases. */
function blankTimes(v: PaneView): string[] {
  const text = JSON.stringify(v)
  const patterns = [
    /\bas of(?!\s*\d\d:\d\d)/gu,
    /(?:^|[\s:"])\s*,\s*(?:before the kit stopped|kit not responding|out of date|kit not found|Python not found|Python too old)\b/gmu,
  ]
  return patterns.flatMap(p => [...text.matchAll(p)].map(m => text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 10)))
}

/** No gate has a result or a time, and the kit check never ran. */
function noTimes(from: AidlcSnapshot): AidlcSnapshot {
  const s = structuredClone(from)
  for (const t of s.tasks ?? []) t.gates = t.gates.map(g => ({ ...g, status: 'pending' as const, as_of: null, previous: [] }))
  s.health.check = { ...s.health.check, result: 'never', as_of: null, gates: {} }
  return s
}

type Why = KitDownReason | 'none'

/** The kit block the host sends for each problem (src/host/runtime.ts kitBlock, src/kit/locate.ts, src/kit/python.ts). */
function kitDownAs(from: AidlcSnapshot, why: Why): AidlcSnapshot {
  const s = structuredClone(from)
  const asOf = s.kit.as_of
  if (why === 'stopped') s.kit = { ok: false, version: '0.2.0', source: 'bundled', python: 'python 3.12.4', warning: { code: 'kit-timeout', message: 'The kit did not answer within 30 s (status).' }, as_of: asOf }
  else if (why === 'notFound') s.kit = { ok: false, version: null, source: 'setting', python: null, warning: { code: 'kit-missing', message: 'No AIDLC kit at /kits/empty (The AIDLC kit folder): aidlc/cli/__main__.py is missing.' }, as_of: asOf }
  else if (why === 'none') s.kit = { ok: false, version: null, source: 'none', python: null, warning: { code: 'kit-not-found', message: 'No AIDLC kit was found.' }, as_of: asOf }
  else if (why === 'refused') s.kit = { ok: false, version: '0.2.0', source: 'bundled', python: 'python 3.12.4', warning: { code: 'kit-git-unsafe', message: 'The repository config runs a program on git commands.' }, as_of: asOf }
  else if (why === 'python') s.kit = { ok: false, version: '0.2.0', source: 'bundled', python: null, warning: { code: 'python-missing', message: 'Python 3.11 or newer was not found.' }, as_of: asOf }
  else s.kit = { ok: false, version: '0.2.0', source: 'bundled', python: null, warning: { code: 'python-too-old', message: 'Python 3.9.1 was found, but the AIDLC kit needs Python 3.11 or newer.' }, as_of: asOf }
  return s
}

/** The kit never answered and no gate has a time; the default reason is the timeout. */
function kitNeverAnswered(why: Why = 'stopped'): AidlcSnapshot {
  const s = kitDownAs(noTimes(PANE_STATES.kitProblem()), why)
  s.kit = { ...s.kit, as_of: null }
  return s
}

function taskDetail(v: PaneView) {
  const sel = v.inspector.selection
  assert.ok(sel && sel.kind === 'task', 'a task is selected')
  return sel.detail
}

/** The runner refused a Python it found inside the workspace (src/kit/runner.ts python-inside-workspace; the scheduler stores it as state.reason). */
const PY_INSIDE = {
  ok: false, version: '0.2.0', source: 'bundled', python: 'python 3.12.4',
  warning: { code: 'python-inside-workspace', message: 'The Python found sits inside the workspace.' }, as_of: null,
} as const satisfies AidlcSnapshot['kit']

test('kitDownReason: the reason the host card names, in the host order', () => {
  const ok = generalSnapshot()
  assert.equal(kitDownReason(ok.kit), null)
  assert.equal(kitDownReason(kitDownAs(ok, 'stopped').kit), 'stopped')
  assert.equal(kitDownReason(kitDownAs(ok, 'notFound').kit), 'notFound')
  assert.equal(kitDownReason(kitDownAs(ok, 'none').kit), 'notFound')
  assert.equal(kitDownReason(kitDownAs(ok, 'python').kit), 'python')
  assert.equal(kitDownReason(kitDownAs(ok, 'pythonOld').kit), 'pythonOld')
  // Every locate reason is "not found" (the host card title for each is "The AIDLC kit was not found").
  for (const code of ['kit-missing', 'kit-not-found', 'kit-path-relative', 'kit-inside-workspace']) {
    assert.equal(kitDownReason({ ...ok.kit, ok: false, version: null, source: 'setting', warning: { code, message: 'x' } }), 'notFound', code)
  }
  // kit.source none wins over any other warning; spawn and output failures are the kit stopping.
  assert.equal(kitDownReason({ ...ok.kit, ok: false, source: 'none', warning: { code: 'python-missing', message: 'x' } }), 'notFound')
  for (const code of ['kit-spawn', 'kit-output', 'kit-bad-output']) {
    assert.equal(kitDownReason({ ...ok.kit, ok: false, warning: { code, message: 'x' } }), 'stopped', code)
  }
  assert.equal(kitDownReason({ ...ok.kit, ok: false, warning: null }), 'stopped')
  // Python by exact code only: a Python found inside the workspace is a runner refusal (H6-13), the
  // host card "The AIDLC kit cannot run in this workspace", like the other refusals.
  assert.equal(kitDownReason(PY_INSIDE), 'refused')
  assert.equal(kitDownReason(kitDownAs(ok, 'refused').kit), 'refused')
  for (const code of ['kit-git-unsafe', 'kit-path-unsafe', 'python-inside-workspace', 'kit-review-key', 'kit-args']) {
    assert.equal(kitDownReason({ ...ok.kit, ok: false, warning: { code, message: 'x' } }), 'refused', code)
  }
  for (const code of ['python-other', 'python-']) {
    assert.equal(kitDownReason({ ...ok.kit, ok: false, warning: { code, message: 'x' } }), 'stopped', code)
  }
})

test('Python inside the workspace, no gate time: the kit cannot run words, never stopped or Python not found', () => {
  const s = noTimes(PANE_STATES.kitProblem())
  s.kit = { ...PY_INSIDE }
  assert.equal(kitDownReason(s.kit), 'refused')
  const v = derive(paneInput(s), { open: 't:43' }, NOW).view
  assert.ok(v.flags.kitDown)
  assert.deepEqual(blankTimes(v), [])
  assert.deepEqual(v.factsBar!.check, { dot: 'bad', lead: '', text: 'No gate check, kit cannot run' })
  assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, 'never, the kit cannot run here')
  assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, 'cannot run here')
  assert.equal(v.plan.health.lastCheck, 'Last gate check never, kit cannot run')
  assert.equal(v.plan.health.kit, 'Kit 0.2.0, cannot run here')
  const text = JSON.stringify(v)
  assert.ok(!/Python not found|Python was not found|Python too old|kit not found|not responding|kit stopped/u.test(text), text.slice(0, 200))
})

test('a runner refusal with a gate time: the time stays, the words say the kit cannot run (H6-13)', () => {
  const v = derive(paneInput(kitDownAs(PANE_STATES.kitProblem(), 'refused'), true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.match(v.facts.rows.find(r => r.key === 'check')!.value, /^\d\d:\d\d, kit cannot run now$/u)
  assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, 'cannot run here')
  assert.match(v.plan.health.lastCheck, /^Last gate check \d\d:\d\d, kit cannot run$/u)
  assert.ok(!/not responding|kit stopped/u.test(JSON.stringify({ facts: v.facts, bar: v.factsBar, health: v.plan.health })))
})

test('kit never answered (timeout), docked: no blank time anywhere, the timeout words', () => {
  const s = kitNeverAnswered()
  const v = derive(paneInput(s), { open: 't:43' }, NOW).view
  assert.ok(v.flags.kitDown)
  assert.deepEqual(blankTimes(v), [])
  assert.ok(!v.header.meta.includes('as of'), v.header.meta)
  assert.ok(!v.header.meta.endsWith(','), v.header.meta)
  assert.deepEqual(v.factsBar!.check, { dot: 'bad', lead: '', text: 'No gate check, kit not responding' })
  assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, 'never, the kit stopped')
  assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, 'not responding')
  assert.equal(v.plan.health.lastCheck, 'Last gate check never, kit not responding')
  assert.equal(v.plan.health.kit, 'Kit 0.2.0, assisted mode')
  assert.equal(v.asOf, null)
})

test('kit not found, no gate time: every block says the kit was not found (L4 v1)', () => {
  for (const why of ['notFound', 'none'] as const) {
    const s = kitNeverAnswered(why)
    const v = derive(paneInput(s), { open: 't:43' }, NOW).view
    assert.ok(v.flags.kitDown, why)
    assert.deepEqual(blankTimes(v), [], why)
    assert.deepEqual(v.factsBar!.check, { dot: 'bad', lead: '', text: 'No gate check, kit not found' }, why)
    assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, 'never, the kit was not found', why)
    assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, 'not found', why)
    assert.equal(v.plan.health.lastCheck, 'Last gate check never, kit not found', why)
    assert.equal(v.plan.health.kit, 'Kit not found', why)
    // The timeout words never show for a kit that was not found.
    const text = JSON.stringify(v)
    assert.ok(!/not responding|kit stopped|Not checked yet/u.test(text), why)
  }
})

test('Python missing or too old, no gate time: every block names Python (L4 v1)', () => {
  const cases = [
    { why: 'python' as const, what: 'Python not found', never: 'never, Python was not found' },
    { why: 'pythonOld' as const, what: 'Python too old', never: 'never, the Python found is too old' },
  ]
  for (const k of cases) {
    const s = kitNeverAnswered(k.why)
    const v = derive(paneInput(s), { open: 't:43' }, NOW).view
    assert.ok(v.flags.kitDown, k.why)
    assert.deepEqual(blankTimes(v), [], k.why)
    assert.deepEqual(v.factsBar!.check, { dot: 'bad', lead: '', text: `No gate check, ${k.what}` }, k.why)
    assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, k.never, k.why)
    assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, k.what, k.why)
    assert.equal(v.plan.health.lastCheck, `Last gate check never, ${k.what}`, k.why)
    assert.equal(v.plan.health.kit, `Kit 0.2.0, ${k.what}`, k.why)
    const text = JSON.stringify(v)
    assert.ok(!/not responding|kit stopped|Not checked yet/u.test(text), k.why)
  }
})

test('kit never answered, full screen: no legend time, the task detail says no gate results yet', () => {
  const s = kitNeverAnswered()
  const v = derive(paneInput(s, true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.ok(v.flags.kitDown)
  assert.deepEqual(blankTimes(v), [])
  assert.equal(v.map!.legend.asOf, null)
  assert.equal(taskDetail(v).asOf, 'No gate results yet')
})

test('no gate time with the kit up: never the snapshot time; the last check time when there is one', () => {
  // mockup.html 1791 fell back to r.clock; the snapshot build time is no gate result time (A03 a1-r1 item 8).
  const s = noTimes(generalSnapshot())
  const v = derive(paneInput(s, true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.equal(taskDetail(v).asOf, 'No gate results yet')
  assert.deepEqual(blankTimes(v), [])
  // A kit check ran (no result for this task yet): the results are as of that check.
  const c = structuredClone(s)
  c.health.check = { ...c.health.check, result: 'passed', as_of: EARLIER }
  const w = derive(paneInput(c, true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.equal(taskDetail(w).asOf, `Gate results as of ${fmtClock(EARLIER)}`)
  assert.equal(taskDetail(w).asOf, 'Gate results as of 13:40')
  assert.deepEqual(blankTimes(w), [])
})

test('kit never answered but a gate has an earlier attempt: the task detail shows that time', () => {
  const s = kitNeverAnswered()
  const t = s.tasks!.find(x => x.id === 43)!
  t.gates = t.gates.map(g => ({ ...g, attempt: 2, previous: [{ status: 'fail' as const, message: 'expected 2, got 1', at: EARLIER, attempt: 1 }] }))
  const v = derive(paneInput(s, true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.ok(v.flags.kitDown)
  assert.equal(taskDetail(v).asOf, 'Gate results as of 13:40')
  assert.deepEqual(blankTimes(v), [])
})

test('an out-of-date check without a time: no blank clock in the header, bar, facts or Health', () => {
  const s = structuredClone(PANE_STATES.stale())
  s.health.check = { ...s.health.check, result: 'stale', as_of: null }
  const v = derive(paneInput(s), {}, NOW).view
  assert.ok(v.flags.stale)
  assert.ok(!v.header.meta.includes('as of'), v.header.meta)
  assert.deepEqual(v.factsBar!.check, { dot: 'wait', lead: '', text: 'Out of date' })
  assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, 'out of date')
  assert.equal(v.plan.health.lastCheck, 'Last gate check out of date')
  assert.deepEqual(blankTimes(v), [])
})

test('with a time the timeout words are unchanged (kit stopped and out of date)', () => {
  const k = derive(paneInput(kitDownAs(PANE_STATES.kitProblem(), 'stopped'), true), { ...FULL, sel: 'task:43' }, NOW).view
  assert.deepEqual(k.factsBar!.check, { dot: 'bad', lead: 'Gate results ', text: 'as of 14:02' })
  assert.equal(k.map!.legend.asOf, 'Gate results as of 14:02')
  assert.match(k.header.meta, /, as of \d\d:\d\d$/u)
  assert.match(k.facts.rows.find(r => r.key === 'check')!.value, /^\d\d:\d\d, before the kit stopped$/u)
  assert.equal(k.facts.rows.find(r => r.key === 'kit')!.value, 'not responding')
  assert.match(k.plan.health.lastCheck, /^Last gate check \d\d:\d\d, kit not responding$/u)
  assert.match(taskDetail(k).asOf, /^Gate results as of \d\d:\d\d$/u)
  assert.deepEqual(blankTimes(k), [])
  const st = derive(paneInput(PANE_STATES.stale()), {}, NOW).view
  assert.deepEqual(st.factsBar!.check, { dot: 'wait', lead: 'Checked ', text: '13:40, out of date' })
  assert.ok(st.header.meta.endsWith(', as of 13:40'))
})

test('with a time, kit not found and Python name the reason, never the timeout words', () => {
  const cases = [
    { why: 'notFound' as const, kit: 'not found', what: 'kit not found', healthKit: 'Kit not found' },
    { why: 'python' as const, kit: 'Python not found', what: 'Python not found', healthKit: 'Kit 0.2.0, Python not found' },
    { why: 'pythonOld' as const, kit: 'Python too old', what: 'Python too old', healthKit: 'Kit 0.2.0, Python too old' },
  ]
  for (const k of cases) {
    const v = derive(paneInput(kitDownAs(PANE_STATES.kitProblem(), k.why), true), { ...FULL, sel: 'task:43' }, NOW).view
    assert.deepEqual(v.factsBar!.check, { dot: 'bad', lead: 'Gate results ', text: 'as of 14:02' }, k.why)
    assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, `14:02, ${k.what} now`, k.why)
    assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, k.kit, k.why)
    assert.equal(v.plan.health.lastCheck, `Last gate check 14:02, ${k.what}`, k.why)
    assert.equal(v.plan.health.kit, k.healthKit, k.why)
    assert.deepEqual(blankTimes(v), [], k.why)
    assert.ok(!/not responding|kit stopped/u.test(JSON.stringify(v)), k.why)
  }
})

test('KIT_DOWN copy: one phrase per reason, no blank clock, timeout words only for the timeout', () => {
  assert.deepEqual(KIT_DOWN.what, { notFound: 'kit not found', python: 'Python not found', pythonOld: 'Python too old', refused: 'kit cannot run', stopped: 'kit not responding' })
  assert.equal(KIT_DOWN.lastCheck('refused', ''), 'never, the kit cannot run here')
  assert.equal(KIT_DOWN.barNoCheck('refused'), 'No gate check, kit cannot run')
  assert.equal(KIT_DOWN.lastCheck('notFound', ''), 'never, the kit was not found')
  assert.equal(KIT_DOWN.lastCheck('python', ''), 'never, Python was not found')
  assert.equal(KIT_DOWN.lastCheck('stopped', ''), 'never, the kit stopped')
  assert.equal(KIT_DOWN.lastCheck('stopped', '14:02'), '14:02, before the kit stopped')
  assert.equal(KIT_DOWN.lastCheck('notFound', '14:02'), '14:02, kit not found now')
  assert.equal(KIT_DOWN.barNoCheck('notFound'), 'No gate check, kit not found')
  assert.equal(KIT_DOWN.barNoCheck('stopped'), 'No gate check, kit not responding')
  assert.equal(KIT_DOWN.health('notFound', ''), 'never, kit not found')
  assert.equal(KIT_DOWN.health('stopped', ''), 'never, kit not responding')
  assert.equal(KIT_DOWN.health('stopped', '14:02'), '14:02, kit not responding')
  assert.equal(KIT_DOWN.kit('stopped'), 'not responding')
  assert.equal(KIT_DOWN.kit('notFound'), 'not found')
  assert.equal(KIT_DOWN.healthKit('stopped', '0.2.0', 'assisted'), 'Kit 0.2.0, assisted mode')
  assert.equal(KIT_DOWN.healthKit('python', null, 'assisted'), 'Kit version unknown, Python not found')
})
