process.env.TZ = 'UTC'
/**
 * A03 adversarial round 4 (a4-r1):
 * N14 a run closed while its campaign is not done never reads Done or complete (chip, end line of
 * the activity list, announcement); N17 the detection strip never writes "0 lines in 0 files";
 * N18 the done translation card words its review sentence from the gate modes and results;
 * R4-9 a unit parked after its agents kept failing shows no step passed; P8-r4-4 the task word
 * names the gate checked last, never a stale running gate behind it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, Campaign, CampaignStage, GateStatus, StepStatus, Task } from '../../src/contract/index.js'
import {
  DETECT, NOW_CARDS, buildLog, checkingGate, derive, doneReviewText, moduleStateRows, parkedStep, runComplete, stepStates, taskStatusWord,
} from '../../src/pane/model/index.js'
import type { DoneReview } from '../../src/pane/model/index.js'
import { AT, EARLIER, PANE_STATES, campaignBlock, gates, generalSnapshot, paneInput, task, translationSnapshot } from '../fixtures/contract/snapshots.js'

const NOW = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }

// ---- N14 ----------------------------------------------------------------------------------------

/** A translation run the loop closed, with its campaign at `stage`. */
const closed = (stage: CampaignStage): AidlcSnapshot => {
  const s = translationSnapshot()
  s.run = { ...s.run!, state: 'finished', ended_at: AT }
  s.campaign = { ...s.campaign!, stage, active: [] }
  s.team = { ...s.team, live: [] }
  return s
}
const END_LINES = ['Campaign complete', 'Run complete', 'Run complete, every hard gate passed']
const endLines = (s: AidlcSnapshot): string[] => buildLog(s, []).map(e => e.text).filter(t => END_LINES.includes(t))

test('N14 runComplete: a finished run with a live campaign is complete only at stage done', () => {
  assert.equal(runComplete(null), false)
  assert.equal(runComplete(translationSnapshot()), false, 'a running run')
  assert.equal(runComplete(PANE_STATES.finished()), true, 'a general run follows the run state')
  for (const stage of ['inventory', 'design', 'running', 'integrating', 'paused'] as const) assert.equal(runComplete(closed(stage)), false, stage)
  assert.equal(runComplete(closed('done')), true)
  assert.equal(runComplete(closed('cancelled')), true, 'a cancelled campaign no longer speaks for the run')
  const stopped = closed('integrating')
  stopped.detect = { ...stopped.detect!, stopped: true }
  assert.equal(runComplete(stopped), true, 'a campaign the person stopped runs as an ordinary task')
  const noBlock = closed('integrating')
  noBlock.campaign = null
  assert.equal(runComplete(noBlock), true, 'no campaign block: the run state alone')
})

test('N14 chip: no "Done" beside a campaign that is not done', () => {
  const chip = (s: AidlcSnapshot) => derive(paneInput(s), {}, NOW).view.chip
  const open = chip(closed('integrating'))
  assert.notEqual(open.text, 'Done')
  assert.notEqual(open.dot, 'ok')
  assert.ok(!open.aria.includes('Done'), open.aria)
  assert.deepEqual(chip(closed('done')), { dot: 'ok', text: 'Done', aria: 'AIDLC, Done' })
  assert.deepEqual(chip(PANE_STATES.finished()), { dot: 'ok', text: 'Done', aria: 'AIDLC, Done' })
})

test('N14 activity list: "Campaign complete" is logged when the campaign is done, not when the run closes', () => {
  assert.deepEqual(endLines(closed('integrating')), [])
  assert.deepEqual(endLines(closed('running')), [])
  assert.deepEqual(endLines(closed('done')), ['Campaign complete'])
  assert.equal(endLines(PANE_STATES.finished()).length, 1, 'a general run keeps its end line')
  // Through derive: the line comes with the done stage and is not there before it.
  const a = derive(paneInput(closed('integrating')), {}, NOW)
  assert.ok(!a.view.log.some(e => END_LINES.includes(e.text)))
  const b = derive(paneInput(closed('done')), {}, NOW + 5000, a.memo)
  assert.ok(b.view.log.some(e => e.text === 'Campaign complete'))
})

test('N14 announcement: "Translation campaign complete" is said once, when the campaign is done', () => {
  const said = (r: ReturnType<typeof derive>) => r.view.announce ?? ''
  const a = derive(paneInput(translationSnapshot()), {}, NOW)
  // The run closes; the evidence does not pass yet.
  const b = derive(paneInput(closed('integrating')), {}, NOW + 100, a.memo)
  const b2 = derive(paneInput(closed('integrating')), {}, NOW + 2000, b.memo)
  assert.ok(!said(b).includes('campaign complete') && !said(b2).includes('campaign complete'), said(b2))
  assert.equal(b2.memo.seenFinished, false, 'the completion is still to be announced')
  // The campaign is done.
  const c = derive(paneInput(closed('done')), {}, NOW + 3000, b2.memo)
  const c2 = derive(paneInput(closed('done')), {}, NOW + 5000, c.memo)
  assert.ok((said(c) + said(c2)).includes('Translation campaign complete'), said(c) + '|' + said(c2))
  const c3 = derive(paneInput(closed('done')), {}, NOW + 9000, c2.memo)
  assert.ok(!said(c3).includes('campaign complete'), 'said once')
})

// ---- N17 ----------------------------------------------------------------------------------------

test('N17 detection strip: the size clause is left out when no file was counted', () => {
  const pair = { from: 'C++', to: 'Rust' }
  assert.equal(DETECT.body(pair, 0, 0), 'C++ to Rust.')
  assert.equal(DETECT.body(pair, 120, 0), 'C++ to Rust.', 'lines without files are not a size')
  assert.equal(DETECT.body(pair, Number.NaN, Number.NaN), 'C++ to Rust.')
  assert.equal(DETECT.body(pair, 48_210, 312), 'C++ to Rust, 48,210 lines in 312 files.')
  assert.equal(DETECT.body(pair, 1, 1), 'C++ to Rust, 1 line in 1 file.')
  assert.equal(DETECT.body(pair, 0, 2), 'C++ to Rust, 0 lines in 2 files.', 'counted files with no lines is a measured size')
  assert.equal(DETECT.body(null, 606, 3), '606 lines in 3 files.')
  assert.equal(DETECT.body(null, 0, 0), 'The size is not counted yet.')
  for (const text of [DETECT.body(pair, 0, 0), DETECT.body(null, 0, 0)]) assert.ok(!/\d/u.test(text), text)
  // The L5 picture: an unknown size beside a campaign block that has its inventory.
  const s = translationSnapshot()
  s.detect = { ...s.detect!, lines: 0, files: 0 }
  s.campaign = { ...s.campaign!, stage: 'design', active: [] }
  const strip = derive(paneInput(s), {}, NOW).view.detect
  assert.ok(strip && strip.mode === 'detected', 'the strip is shown')
  assert.equal(`${strip.lead} ${strip.text}`, 'Translation campaign detected: C++ to Rust.')
})

// ---- N18 ----------------------------------------------------------------------------------------

const FLOW = 'Merge and audit followed the normal review flow.'
const review = (im: DoneReview['integration']['mode'], is: GateStatus, am: DoneReview['audit']['mode'], as: GateStatus): DoneReview =>
  ({ integration: { mode: im, status: is }, audit: { mode: am, status: as } })

test('N18 done translation card: the review sentence follows the gate modes and results', () => {
  assert.equal(doneReviewText(review('hard', 'pass', 'hard', 'pass')), FLOW)
  assert.equal(doneReviewText(review('soft', 'pass', 'hard', 'pass')), FLOW, 'a soft gate that passed is a pass')
  // The Light preset (the kit minimal profile): Integration off, Audit soft.
  assert.equal(doneReviewText(review('off', 'skip', 'soft', 'pass')), 'The Integration gate is off in this profile. Audit passed.')
  assert.equal(doneReviewText(review('off', 'skip', 'soft', 'warn')), 'The Integration gate is off in this profile. Audit passed with warnings.')
  assert.equal(doneReviewText(review('off', 'pass', 'soft', 'pass')), 'The Integration gate is off in this profile. Audit passed.', 'the mode wins over a left-over result')
  assert.equal(doneReviewText(review('hard', 'pass', 'soft', 'warn')), 'Integration passed. Audit passed with warnings.')
  assert.equal(doneReviewText(review('hard', 'pass', 'soft', 'fail')), 'Integration passed. Audit did not pass (a soft gate in this profile).')
  assert.equal(doneReviewText(review('hard', 'pass', 'hard', 'unknown')), 'Integration passed. Audit has no result yet.')
  assert.equal(doneReviewText(review('hard', 'pass', 'hard', 'pending')), 'Integration passed. Audit has no result yet.')
  assert.equal(doneReviewText(review('hard', 'skip', 'hard', 'pass')), 'Integration was skipped. Audit passed.')
  assert.equal(doneReviewText(review('off', 'skip', 'off', 'skip')), 'The Integration and Audit gates are off in this profile.')
  for (const st of ['warn', 'fail', 'pending', 'running', 'waiting', 'skip', 'unknown'] as const) {
    assert.ok(!doneReviewText(review('hard', st, 'hard', 'pass')).includes('followed'), st)
    assert.ok(!doneReviewText(review('hard', 'pass', 'soft', st)).includes('followed'), st)
  }

  const base = { key: 'd', at: AT, verified: 13, total: 14, target: 'Rust', parked: 1, linesVerified: 600, cases: 90, unsafeUsed: 0, unsafeBudget: 8, bridge: 'FFI stub' }
  const light = NOW_CARDS.doneTranslation({ ...base, review: review('off', 'skip', 'soft', 'pass') })
  assert.ok(!light.detail.includes('Merge and audit followed'), light.detail)
  assert.equal(light.detail, 'One unit stays in the source language behind an FFI bridge with its reason recorded. The Integration gate is off in this profile. Audit passed.')
  assert.equal(NOW_CARDS.doneTranslation({ ...base, parked: 0, review: review('off', 'skip', 'soft', 'warn') }).detail, 'The Integration gate is off in this profile. Audit passed with warnings.')
  // Both gates on and passed, and a host that sends no gates: the mockup sentence.
  assert.equal(NOW_CARDS.doneTranslation({ ...base, parked: 0, review: review('hard', 'pass', 'hard', 'pass') }).detail, FLOW)
  assert.equal(NOW_CARDS.doneTranslation({ ...base, parked: 0 }).detail, FLOW)
  assert.equal(NOW_CARDS.doneTranslation({ ...base, parked: 0, review: null }).detail, FLOW)
})

// ---- R4-9 ---------------------------------------------------------------------------------------

const PARKED = 168 // simplify::douglas_peucker_rec in the fixture block
const AGENT_PARK = 'Needs a person or a stronger model: Test author could not start: unsupported JSON schema'

test('R4-9 a unit parked after its agents kept failing shows no step passed', () => {
  assert.equal(parkedStep(AGENT_PARK), 0)
  assert.equal(parkedStep('needs a person or a stronger model'), 0)
  assert.equal(parkedStep('Needs a person: it reads a global configuration.'), 2, 'a different, shorter opening keeps the mockup track')
  assert.equal(parkedStep('Not equivalent: input 3, expected 1, got 2 (3 attempts)'), 2)
  assert.equal(parkedStep('Recursion depth differs on 3 inputs'), 2, 'the mockup reason keeps the mockup track')
  assert.equal(parkedStep('Did not compile after 6 repair rounds: mismatched types'), 1)
  assert.equal(parkedStep('Review: changes requested (3 rejections)'), 3)

  const none: StepStatus[] = ['waiting', 'pending', 'pending', 'pending', 'pending']
  assert.deepEqual(stepStates('parked', false, undefined, 0), none)
  assert.deepEqual(stepStates('parked'), ['pass', 'pass', 'waiting', 'pending', 'pending'], 'the default is the mockup track')

  // The module list and the unit detail agree, also once other units have golden cases.
  const c: Campaign = campaignBlock()
  c.parked[0]!.reason = AGENT_PARK
  const m = c.modules.find(x => x.id === 'simplify')!
  const rows = moduleStateRows(c, m, c.pair.to)
  const row = rows.rows[rows.indexes.indexOf(PARKED)]!
  assert.deepEqual(row.steps, none)
  assert.ok(!/passed/iu.test(row.trackAria), row.trackAria)
  const snap = translationSnapshot()
  snap.campaign = c
  const sel = derive(paneInput(snap, true), { ...FULL, sel: `unit:${String(PARKED)}` }, NOW).view.inspector.selection
  assert.ok(sel && sel.kind === 'unit', 'a unit is selected')
  assert.deepEqual(sel.steps, none)
})

// ---- P8-r4-4 ------------------------------------------------------------------------------------

const LATER = '2026-11-13T13:50:00.000Z' // after EARLIER, before the snapshot time
const word = (t: Task, paused = false, pausedWord?: string) => taskStatusWord(t, { paused, pausedWord, retryAttempt: null }).word

test('P8-r4-4 the task word names the gate checked last, never a stale running gate behind it', () => {
  // One running gate: that gate (the mockup rule).
  const one = task(1, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'running' }) })
  assert.equal(checkingGate(one)?.key, 'planning')
  assert.equal(word(one), 'Checking Planning')
  assert.equal(checkingGate(task(1, { gates: gates({ planning: 'pass' }) })), null)

  // The L1 picture: Planning still reads running from an older check, Implementation is checked now.
  const l1 = task(1, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'running', implementation: 'running' }, { planning: { as_of: EARLIER }, implementation: { as_of: LATER } }) })
  assert.equal(word(l1), 'Checking Implementation')
  // The newer check wins whatever the table order.
  const back = task(1, { status: 'in_progress', gates: gates({ planning: 'running', implementation: 'running' }, { planning: { as_of: LATER }, implementation: { as_of: EARLIER } }) })
  assert.equal(word(back), 'Checking Planning')
  // The same time, or no time: the earlier gate in lifecycle order (the mockup statusWord rule).
  assert.equal(word(task(1, { status: 'in_progress', gates: gates({ planning: 'running', implementation: 'running' }) })), 'Checking Planning')
  assert.equal(word(task(1, { status: 'in_progress', gates: gates({ planning: 'running', implementation: 'running' }, { planning: { as_of: null }, implementation: { as_of: null } }) })), 'Checking Planning')
  // A time beats no time, on either gate.
  assert.equal(word(task(1, { status: 'in_progress', gates: gates({ planning: 'running', implementation: 'running' }, { implementation: { as_of: null } }) })), 'Checking Planning')
  assert.equal(word(task(1, { status: 'in_progress', gates: gates({ planning: 'running', implementation: 'running' }, { planning: { as_of: null } }) })), 'Checking Implementation')

  // Paused: a kept "Checking Planning" gives way once a newer check runs on another gate ...
  assert.equal(word(l1, true, 'Checking Planning'), 'Checking Implementation')
  // ... and is kept while Planning is the gate checked last.
  assert.equal(word(back, true, 'Checking Planning'), 'Checking Planning')
  assert.equal(word(one, true, 'Checking Planning'), 'Checking Planning')
})

test('P8-r4-4 through derive: the row and Recent agree on the gate being checked while paused', () => {
  const snap = (implementation: boolean, paused: boolean) => {
    const s = generalSnapshot()
    const i = s.tasks!.findIndex(t => t.id === 42)
    s.tasks![i] = {
      ...s.tasks![i]!,
      gates: gates(implementation ? { intake: 'pass', design: 'pass', planning: 'running', implementation: 'running' } : { intake: 'pass', design: 'pass', planning: 'running' },
        { planning: { as_of: EARLIER }, implementation: { as_of: LATER } }),
    }
    if (paused) s.run = { ...s.run!, state: 'paused' }
    return s
  }
  const word42 = (v: ReturnType<typeof derive>['view']) => {
    const lane = v.lanes.find(l => l.key === 't:42')
    return lane && lane.kind === 'task' ? lane.word : null
  }
  const first = derive(paneInput(snap(false, false)), {}, NOW)
  assert.equal(word42(first.view), 'Checking Planning')
  const second = derive(paneInput(snap(false, true)), {}, NOW + 1000, first.memo)
  assert.equal(word42(second.view), 'Checking Planning')
  // The kit moves on to Implementation and leaves Planning reading running.
  const third = derive(paneInput(snap(true, true)), {}, NOW + 2000, second.memo)
  assert.equal(word42(third.view), 'Checking Implementation')
  assert.ok(third.view.log.some(e => e.text.includes('checking Implementation')), third.view.log.map(e => e.text).join(' | '))
  const fourth = derive(paneInput(snap(true, false)), {}, NOW + 3000, third.memo)
  assert.equal(word42(fourth.view), 'Checking Implementation')
})
