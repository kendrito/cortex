process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_ANNOUNCER, MERGE_MS, MIN_GAP_MS, announce, baseName, cap, etaText, flush, fmtClock, fmtDue, fmtDur, fmtK, fmtK1, fmtMin, nf, pathSegments, pct, plural, toMs, unitSegments } from '../../src/pane/model/index.js'

test('numbers: separators, compact thousands, plurals that agree (5.2 r2, r3)', () => {
  assert.equal(nf(2624), '2,624')
  assert.equal(nf(48210), '48,210')
  assert.equal(fmtK(9569), '9,569')
  assert.equal(fmtK(37100), '37.1k')
  assert.equal(fmtK(48000), '48k')
  // Line totals: exact below 10,000 like fmtK (never "0.1k" for 143 lines), then one decimal of thousands, then millions.
  assert.equal(fmtK1(0), '0')
  assert.equal(fmtK1(143), '143')
  assert.equal(fmtK1(606), '606')
  assert.equal(fmtK1(9569), '9,569')
  assert.equal(fmtK1(10000), '10.0k')
  assert.equal(fmtK1(48000), '48.0k')
  assert.equal(fmtK1(1554400), '1.6M')
  assert.equal(plural(1, 'agent'), '1 agent')
  assert.equal(plural(3, 'agent'), '3 agents')
  assert.equal(plural(2624, 'file'), '2,624 files')
  assert.equal(plural(2, 'open mismatch', 'open mismatches'), '2 open mismatches')
  assert.equal(cap('working'), 'Working')
  assert.equal(pct(31, 41), 76)
  assert.equal(pct(3, 0), 0)
})

test('nf groups exactly like toLocaleString("en-US"), for every kind of number (D.1 fast path)', () => {
  for (const n of [0, 7, 999, 1000, 12345, 999_999, 1_000_000, 123_456_789, -1, -1234, -1_234_567, Number.MAX_SAFE_INTEGER, 1.5, 1234.5678, -0, 0.0001, 1e21, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(nf(n), n.toLocaleString('en-US'), String(n))
  }
  assert.equal(fmtK(1234), '1,234')
})

test('times: clock, elapsed, run length, due dates', () => {
  assert.equal(fmtClock('2026-11-13T14:02:00.000Z'), '14:02')
  assert.equal(fmtClock(Date.UTC(2026, 10, 13, 9, 5)), '09:05')
  assert.equal(fmtClock(null), '')
  assert.equal(fmtClock('2026-11-13T14:02:59.900Z'), '14:02', 'the same minute reads the same, from the table or not')
  assert.equal(fmtClock(Date.UTC(2026, 10, 13, 14, 3)), '14:03')
  assert.equal(toMs('2026-11-13T14:02:00.000Z'), Date.UTC(2026, 10, 13, 14, 2))
  assert.equal(toMs('2026-11-13T14:02:00.000Z'), Date.UTC(2026, 10, 13, 14, 2), 'a parsed string from the table')
  assert.equal(toMs('not a date'), null)
  assert.equal(fmtDur(42_000), '42s')
  assert.equal(fmtDur(68_000), '1m 08s')
  assert.equal(fmtDur(2 * 3600_000 + 5 * 60_000), '2h 5m')
  assert.equal(fmtDur(-5), '0s')
  assert.equal(fmtMin(22 * 60_000), '22 min')
  assert.equal(fmtMin(65 * 60_000), '1 h 5 min')
  assert.equal(fmtDue('2026-11-20'), 'Nov 20')
  assert.equal(fmtDue('2026-11-12T14:20:00Z'), 'Nov 12, 14:20')
  assert.equal(fmtDue(null), '')
})

test('ETA: rounded to 5 minutes, in hours above 90 (5.2 r2)', () => {
  assert.equal(etaText(40), 'about 40 min left')
  assert.equal(etaText(2), 'about 5 min left')
  assert.equal(etaText(90), 'about 90 min left')
  assert.equal(etaText(335), 'about 5 h 35 min left')
  assert.equal(etaText(120), 'about 2 h left')
  assert.equal(etaText(null), '')
})

test('paths wrap only at "/" and unit names after "::" and "_" (r3)', () => {
  assert.deepEqual(pathSegments('docs/design/hld/export-pipeline.md'), ['docs/', 'design/', 'hld/', 'export-pipeline.md'])
  assert.equal(pathSegments('docs/a/b.md').join(''), 'docs/a/b.md')
  assert.deepEqual(unitSegments('simplify::douglas_peucker_rec'), ['simplify::', 'douglas_', 'peucker_', 'rec'])
  assert.equal(baseName('aidlc/plans/plan-export-v2.md'), 'plan-export-v2.md')
})

test('announcements: events within 1.2 s merge into one sentence', () => {
  let s = announce(EMPTY_ANNOUNCER, ['Tester started'], 1000)
  s = announce(s, ['Python developer started'], 1500)
  assert.equal(flush(s, 1000 + MERGE_MS - 1).text, null)
  const out = flush(s, 1000 + MERGE_MS)
  assert.equal(out.text, 'Tester started. Python developer started')
  assert.equal(out.state.queue.length, 0)
})

test('announcements: at most one every 5 s, duplicates dropped, the same text never twice in a row', () => {
  let s = flush(announce(EMPTY_ANNOUNCER, ['Task 41 complete'], 0), MERGE_MS).state
  s = announce(s, ['Tester failed. 2 failed', 'Tester failed. 2 failed'], MERGE_MS + 10)
  assert.equal(s.queue.length, 1)
  assert.equal(s.dueAt, MERGE_MS + MIN_GAP_MS)
  assert.equal(flush(s, MERGE_MS + 3000).text, null)
  const spoken = flush(s, MERGE_MS + MIN_GAP_MS)
  assert.equal(spoken.text, 'Tester failed. 2 failed')
  const again = flush(announce(spoken.state, ['Tester failed. 2 failed'], 20_000), 30_000)
  assert.equal(again.text, null, 'same text is not repeated')
})

test('announcements: a newer Now card title replaces an older queued one', () => {
  let s = announce(EMPTY_ANNOUNCER, [], 0, 'Drafting the design')
  s = announce(s, [], 300, 'The design is ready for your approval')
  assert.equal(flush(s, 2000).text, 'The design is ready for your approval')
  assert.equal(announce(EMPTY_ANNOUNCER, [], 0), EMPTY_ANNOUNCER, 'nothing queued keeps the state')
})
