process.env.TZ = 'UTC'
/**
 * A03 adversarial round 3 (a3-r1): N9 the campaign block labels its line count ("lines to
 * translate") so it never reads as a second size of the same files beside the detection strip;
 * R3-11 unit rows drawn from the unit string never show a step passed whose check did not run;
 * line totals below 10,000 are exact counts, never "0.1k".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, Campaign, StepStatus } from '../../src/contract/index.js'
import { ALL_RAN, CAMPAIGN, DETECT, campaignView, derive, fmtK1, moduleStateRows, parkedReason, parkedStep, stateUnitRow, stepStates, stepsRan, suitePair } from '../../src/pane/model/index.js'
import { AT, campaignBlock, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'

const NOW = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }
const PARKED = 168 // simplify::douglas_peucker_rec in the fixture block
const VERIFIED = 0 // geom unit 1

const unitSteps = (c: Campaign, index: number): StepStatus[] => {
  const snap: AidlcSnapshot = translationSnapshot()
  snap.campaign = c
  const sel = derive(paneInput(snap, true), { ...FULL, sel: `unit:${String(index)}` }, NOW).view.inspector.selection
  assert.ok(sel && sel.kind === 'unit', 'a unit is selected')
  return sel.steps
}
const moduleRow = (c: Campaign, moduleId: string, index: number) => {
  const m = c.modules.find(x => x.id === moduleId)!
  const base = moduleStateRows(c, m, c.pair.to)
  return base.rows[base.indexes.indexOf(index)]!
}

test('N9: the campaign block labels its line count, so it does not contradict the detection strip', () => {
  // Labelled (the detection counted other lines).
  assert.equal(CAMPAIGN.pairLine(606, 3, 12, false, true), '606 lines to translate in 3 files, 12 units')
  assert.equal(CAMPAIGN.pairLine(606, 3, null, false, true), '606 lines to translate in 3 files')
  assert.equal(CAMPAIGN.pairLine(48_210, 312, 214, false, true), '48.2k lines to translate in 312 files, 214 units')
  assert.equal(CAMPAIGN.pairLine(1, 1, 1, false, true), '1 line to translate in 1 file, 1 unit')
  assert.equal(CAMPAIGN.pairLine(606, 3, 12, true, true), '606 lines to refactor in 3 files, 12 units')
  // The mockup line (requests/A04.md 31: it keeps the mockup rows).
  assert.equal(CAMPAIGN.pairLine(48_210, 312, 214), '48.2k lines in 312 files, 214 units')
  assert.equal(CAMPAIGN.pairLine(48_210, 312, null, true), '48.2k lines in 312 files')
  assert.equal(CAMPAIGN.pairLine(1, 1, 1), '1 line in 1 file, 1 unit')
  // One frame: the strip keeps the physical lines, the block names what its number counts.
  const snap = translationSnapshot()
  snap.detect!.lines = 1301
  snap.detect!.files = 3
  snap.campaign!.files = 3
  snap.campaign!.loc = { total: 606, verified: 0 }
  const v = derive(paneInput(snap), {}, NOW).view
  assert.equal(DETECT.body(snap.detect!.pair, snap.detect!.lines, snap.detect!.files), 'C++ to Rust, 1,301 lines in 3 files.')
  if (v.detect?.mode === 'detected') assert.equal(v.detect.text, 'C++ to Rust, 1,301 lines in 3 files.')
  assert.equal(v.campaign!.pairLine, '606 lines to translate in 3 files, 214 units')
  assert.equal(v.campaign!.big!.lines, '0 of 606 lines')
  // An in-place refactor translates nothing.
  const refactor = campaignBlock()
  refactor.pair = { from: 'current code', to: 'refactored code' }
  assert.ok(campaignView(refactor, { qualify: true }).pairLine.startsWith('48.2k lines to refactor in 312 files'))
  assert.ok(campaignView(refactor).pairLine.startsWith('48.2k lines in 312 files'))
  // The same count as the detection (the mockup data, every harness scenario): the mockup line.
  const same = translationSnapshot()
  assert.equal(same.detect!.lines, same.campaign!.loc.total)
  assert.equal(derive(paneInput(same), {}, NOW).view.campaign!.pairLine, '48.2k lines in 312 files, 214 units')
  for (const stage of ['inventory', 'design'] as const) {
    const s2 = translationSnapshot()
    s2.campaign = { ...s2.campaign!, stage }
    const v2 = derive(paneInput(s2), {}, NOW).view
    assert.ok(v2.campaign!.pairLine.startsWith('48.2k lines in 312 files'), stage)
    s2.detect!.lines = 52_000
    assert.ok(derive(paneInput(s2), {}, NOW).view.campaign!.pairLine.startsWith('48.2k lines to translate in 312 files'), stage + ' with another count')
  }
  // No size counted by the detection (files 0): nothing to contradict.
  const unsized = translationSnapshot()
  unsized.detect!.files = 0
  unsized.detect!.lines = 0
  assert.equal(derive(paneInput(unsized), {}, NOW).view.campaign!.pairLine, '48.2k lines in 312 files, 214 units')
})

test('line totals below 10,000 are exact counts, never "0.1k" beside "143 lines"', () => {
  assert.equal(fmtK1(143), '143')
  assert.equal(fmtK1(606), '606')
  assert.equal(fmtK1(9_999), '9,999')
  assert.equal(fmtK1(10_000), '10.0k')
  assert.equal(CAMPAIGN.lines(0, 143), '0 of 143 lines')
  assert.equal(CAMPAIGN.lines(120, 606), '120 of 606 lines')
  assert.equal(CAMPAIGN.lines(999, 999), '999 of 999 lines')
  assert.equal(CAMPAIGN.lines(4_100, 9_569), '4,100 of 9,569 lines')
  assert.equal(CAMPAIGN.lines(21_440, 48_210), '21.4k of 48.2k lines')
  const small = campaignBlock()
  small.loc = { total: 143, verified: 0 }
  const view = campaignView(small)
  assert.equal(view.big!.lines, '0 of 143 lines')
  assert.ok(!JSON.stringify(view).includes('0.1k'))
})

test('R3-11 stepsRan: which checks ran, read from the campaign figures', () => {
  const c = campaignBlock()
  assert.equal(stepsRan(c), ALL_RAN, 'golden pairs captured and compared: the mockup track')
  assert.equal(suitePair({ from: 'JavaScript', to: 'TypeScript' }), true)
  assert.equal(suitePair({ from: ' current code ', to: 'Refactored code' }), true)
  assert.equal(suitePair({ from: 'C++', to: 'Rust' }), false)
  assert.equal(suitePair({ from: 'Python', to: 'Go' }), false)
  // A test-suite pair: nothing is captured; the carried suite is the equivalence check.
  const js = campaignBlock()
  js.pair = { from: 'JavaScript', to: 'TypeScript' }
  js.evidence.golden = { matched: 0, total: 0 }
  assert.deepEqual(stepsRan(js), { captured: false, equivalent: true })
  js.evidence.golden = { matched: 5, total: 5 }
  assert.equal(stepsRan(js).captured, false, 'a test-suite pair never reads captured')
  // The static path: golden 0 of 0 and no carried suite.
  const st = campaignBlock()
  st.evidence.golden = { matched: 0, total: 0 }
  st.evidence.tests_carried = 0
  assert.deepEqual(stepsRan(st), { captured: false, equivalent: false })
  assert.equal(stepsRan(st), stepsRan(st), 'a shared object, compared by identity')
})

test('R3-11 stepStates: a check that did not run is never drawn passed', () => {
  const noCapture = { captured: false, equivalent: true }
  const none = { captured: false, equivalent: false }
  assert.deepEqual(stepStates('verified'), ['pass', 'pass', 'pass', 'pass', 'pending'], 'the mockup track by default')
  assert.deepEqual(stepStates('parked'), ['pass', 'pass', 'waiting', 'pending', 'pending'], 'the mockup parked track by default')
  assert.deepEqual(stepStates('verified', false, noCapture), ['pending', 'pass', 'pass', 'pass', 'pending'])
  assert.deepEqual(stepStates('integrated', false, noCapture), ['pending', 'pass', 'pass', 'pass', 'pass'])
  assert.deepEqual(stepStates('verified', false, none), ['pending', 'pass', 'pending', 'pass', 'pending'])
  assert.deepEqual(stepStates('integrated', false, none), ['pending', 'pass', 'pending', 'pass', 'pass'])
  assert.deepEqual(stepStates('failed', false, none), ['pending', 'pass', 'fail', 'pending', 'pending'], 'a failed step stays failed')
  assert.deepEqual(stepStates('queued', true, none), ['running', 'pending', 'pending', 'pending', 'pending'])
  // A parked unit waits on the step it parked on; nothing after it, and nothing it never reached, passes.
  assert.deepEqual(stepStates('parked', false, ALL_RAN, 1), ['pass', 'waiting', 'pending', 'pending', 'pending'])
  assert.deepEqual(stepStates('parked', false, ALL_RAN, 2), ['pass', 'pass', 'waiting', 'pending', 'pending'])
  assert.deepEqual(stepStates('parked', false, ALL_RAN, 3), ['pass', 'pass', 'pass', 'waiting', 'pending'])
  assert.deepEqual(stepStates('parked', false, noCapture, 1), ['pending', 'waiting', 'pending', 'pending', 'pending'])
  assert.deepEqual(stepStates('parked', false, none, 3), ['pending', 'pass', 'pending', 'waiting', 'pending'])
})

test('R3-11 parkedStep: the step named by the recorded reason', () => {
  assert.equal(parkedStep('Did not compile after 6 repair rounds and an escalation: mismatched types'), 1)
  assert.equal(parkedStep('did not compile after 6 repair rounds: the build failed'), 1)
  assert.equal(parkedStep('Needs a package that is not available offline'), 1)
  assert.equal(parkedStep('Needs a package that could not be downloaded from the listed registries'), 1)
  assert.equal(parkedStep('Project setup: src/a.ts is not in the compiled program'), 1)
  assert.equal(parkedStep('project setup: the build configuration is missing'), 1)
  assert.equal(parkedStep('Review: unsafe block without a justification (3 rejections)'), 3)
  assert.equal(parkedStep('Not equivalent: input 3, expected 1, got 2 (3 attempts)'), 2)
  assert.equal(parkedStep('Recursion depth differs on 3 inputs'), 2, 'the mockup reason keeps the mockup track')
  assert.equal(parkedStep(''), 2)
  assert.equal(parkedStep(null), 2)
})

test('R3-11 rows from the unit string: module list and unit detail agree and claim nothing that did not run', () => {
  // The fixture (C++ to Rust with golden pairs) keeps the mockup tracks.
  const c = campaignBlock()
  assert.deepEqual(moduleRow(c, 'geom', VERIFIED).steps, ['pass', 'pass', 'pass', 'pass', 'pending'])
  assert.deepEqual(moduleRow(c, 'simplify', PARKED).steps, ['pass', 'pass', 'waiting', 'pending', 'pending'])
  assert.deepEqual(unitSteps(c, PARKED), ['pass', 'pass', 'waiting', 'pending', 'pending'])

  // A verified unit of a test-suite pair: Captured is "Not yet", never "Passed".
  const js = campaignBlock()
  js.pair = { from: 'JavaScript', to: 'TypeScript' }
  js.evidence.golden = { matched: 0, total: 0 }
  const jsRow = moduleRow(js, 'geom', VERIFIED)
  assert.deepEqual(jsRow.steps, ['pending', 'pass', 'pass', 'pass', 'pending'])
  assert.ok(/^Captured: not yet,/u.test(jsRow.trackAria), jsRow.trackAria)
  assert.deepEqual(unitSteps(js, VERIFIED), jsRow.steps)

  // A unit verified on the static path (0 of 0, no suite): neither Captured nor Equivalent passed.
  const st = campaignBlock()
  st.evidence.golden = { matched: 0, total: 0 }
  st.evidence.tests_carried = 0
  assert.deepEqual(moduleRow(st, 'geom', VERIFIED).steps, ['pending', 'pass', 'pending', 'pass', 'pending'])
  assert.deepEqual(unitSteps(st, VERIFIED), ['pending', 'pass', 'pending', 'pass', 'pending'])

  // Parked as "Did not compile": Compiles waits, it never reads passed.
  const pk = campaignBlock()
  pk.parked[0]!.reason = 'Did not compile after 6 repair rounds: mismatched types'
  const pkRow = moduleRow(pk, 'simplify', PARKED)
  assert.deepEqual(pkRow.steps, ['pass', 'waiting', 'pending', 'pending', 'pending'])
  assert.deepEqual(unitSteps(pk, PARKED), pkRow.steps)
  // The same on a test-suite pair: nothing passed at all.
  pk.pair = { from: 'current code', to: 'refactored code' }
  assert.deepEqual(moduleRow(pk, 'simplify', PARKED).steps, ['pending', 'waiting', 'pending', 'pending', 'pending'])
  // Parked on the project setup (the build never ran clean): Compiles waits beside the reason text.
  const su = campaignBlock()
  su.parked[0]!.reason = 'Project setup: src/a.ts is not in the compiled program'
  const suRow = moduleRow(su, 'simplify', PARKED)
  assert.deepEqual(suRow.steps, ['pass', 'waiting', 'pending', 'pending', 'pending'])
  assert.deepEqual(unitSteps(su, PARKED), suRow.steps)
  // Parked by the reviewer: Equivalent did pass.
  const rv = campaignBlock()
  rv.parked[0]!.reason = 'Review: unsafe block without a justification (3 rejections)'
  assert.deepEqual(moduleRow(rv, 'simplify', PARKED).steps, ['pass', 'pass', 'pass', 'waiting', 'pending'])

  // stateUnitRow alone keeps the mockup track unless told otherwise.
  assert.deepEqual(stateUnitRow(3, 'verified', 'geom').steps, ['pass', 'pass', 'pass', 'pass', 'pending'])
})

test('R3-11 row reuse (D.1): rows are kept while the checks ran are the same and redrawn when they change', () => {
  const a = campaignBlock()
  const m = a.modules.find(x => x.id === 'geom')!
  const first = moduleStateRows(a, m, 'Rust')
  const b = campaignBlock()
  const same = moduleStateRows(b, b.modules.find(x => x.id === 'geom')!, 'Rust', first)
  assert.equal(same.rows[0], first.rows[0], 'an unchanged unit keeps its row object')
  const c = campaignBlock()
  c.evidence.golden = { matched: 0, total: 0 }
  c.evidence.tests_carried = 0
  const redrawn = moduleStateRows(c, c.modules.find(x => x.id === 'geom')!, 'Rust', first)
  assert.notEqual(redrawn.rows[0], first.rows[0])
  assert.deepEqual(redrawn.rows[0]!.steps, ['pending', 'pass', 'pending', 'pass', 'pending'])
})

test('parkedReason: what is needed is said once, also when the engine reason already says it', () => {
  const phrase = /needs a person or a stronger model/giu
  const own = parkedReason('Needs a person or a stronger model: the agent stopped without a result')
  assert.equal(own, 'Needs a person or a stronger model: the agent stopped without a result.')
  assert.equal(own.match(phrase)?.length, 1)
  assert.ok(own.endsWith('.') && !own.endsWith('..'))
  assert.equal(parkedReason('needs a person or a stronger model: timed out...'), 'needs a person or a stronger model: timed out.')
  assert.equal(parkedReason('Needs a person or a stronger model.'), CAMPAIGN.needsPerson)
  // Every other reason is unchanged.
  assert.equal(parkedReason('Recursion depth differs on 3 inputs'), 'Recursion depth differs on 3 inputs. Needs a person or a stronger model.')
  assert.equal(parkedReason('Needs a person: it reads a global configuration.'), 'Needs a person: it reads a global configuration. Needs a person or a stronger model.')
  assert.equal(parkedReason('  '), CAMPAIGN.needsPerson)
  // The parked list draws the same sentence.
  const c = campaignBlock()
  c.parked[0]!.reason = 'Needs a person or a stronger model: the agent stopped without a result'
  const snap: AidlcSnapshot = translationSnapshot()
  snap.campaign = c
  const rows = derive(paneInput(snap, true), FULL, NOW).view.parked!.rows
  assert.equal(rows[0]!.reason, 'Needs a person or a stronger model: the agent stopped without a result.')
})
