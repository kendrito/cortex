process.env.TZ = 'UTC'
/**
 * A03 hand-off review round 1 (h1-r1): words that were true only for C++ to Rust or only for the
 * mockup data.
 * - parked units: "FFI" only for the adapter label "FFI stub" (cards, log line, parked list);
 * - the done card after a G-VAL waiver never reads "Translation verified.";
 * - no "0 of 0": a task with no sub-tasks, an unsafe limit of 0, evidence with nothing to compare;
 * - the unsafe budget is a limit per unit, never "used of budget";
 * - a click in flight disables every button of the Now card;
 * - the fine print names what an approve click really records;
 * - an error pause never says agents were stopped;
 * - one name for the setup (the preset), plurals, the load limit constant.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, Approval, Campaign, NowCard } from '../../src/contract/index.js'
import {
  ANNOUNCE, CAMPAIGN, DETAIL, DONE_WAIVED, FULL as FULL_COPY, GATE_COLOUR, LANES, LOAD_LIMIT_MS, LOG, MODE_NAME, NOW, NOW_CARDS, NO_APPROVAL, PREVIEW_FAILED, PRESET_NAME, READ_FAILED, SAVE_FAILED, SETTINGS, SHELL, STATE_SCREEN, TOAST,
  nameOfAgent,
  campaignView, derive, fmtMin, isFfi, listAnd, loadingNow, parkedView, profileLabel, stepSentence,
  CAMP, HEADER, PLAN, TRACK, stageWord, unitStateText,
} from '../../src/pane/model/index.js'
import type { PaneUi, PaneView, TaskLaneView } from '../../src/pane/model/index.js'
import { DEFAULT_UI } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, campaignBlock, generalSnapshot, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'

const NOW_MS = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }
const view = (s: AidlcSnapshot, ui: Partial<PaneUi> = {}, full = false): PaneView => derive(paneInput(s, full), full ? { ...FULL, ...ui } : ui, NOW_MS).view

/** Every string in the view. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k !== 'memo') strings(x, out) }
  return out
}
const OF_ZERO = /\bof 0\b/u

/** The translation fixture as another pair, with one parked unit under `bridge`. */
function pairSnapshot(from: string, to: string, bridge: string | null): AidlcSnapshot {
  const s = translationSnapshot()
  const c = s.campaign!
  s.campaign = {
    ...c, pair: { from, to }, parked: c.parked.map(p => ({ ...p, bridge })),
    evidence: { ...c.evidence, golden: { matched: 0, total: 0 }, mismatches: [], fuzz_seconds: 0, tests_carried: 42 },
    unsafe: { budget: 0, used: 0, justified: 0 },
  }
  if (s.detect) s.detect = { ...s.detect, pair: { from, to } } as AidlcSnapshot['detect']
  s.now = NOW_CARDS.campaignWorking({ key: 'c', at: AT, verified: 92, total: 214, inFlight: 8, parked: 1, working: 3, bridge })
  return s
}

// ---- parked words (H3-7, H5-3, H6-6) ---------------------------------------------------------

test('parked words: FFI only for the FFI stub label (working card, done card, log line)', () => {
  assert.ok(isFfi('FFI stub'))
  assert.ok(!isFfi('Stays JavaScript') && !isFfi('Subprocess shim') && !isFfi(null) && !isFfi(undefined))
  const w = (bridge: string | null | undefined, extra: object = {}) => NOW_CARDS.campaignWorking({ key: 'c', at: AT, verified: 92, total: 214, inFlight: 8, parked: 3, working: 4, bridge, ...extra }).detail
  assert.equal(w('FFI stub'), '92 of 214 units verified, 8 in flight, 3 parked behind an FFI bridge.', 'the mockup sentence')
  assert.equal(w('Stays JavaScript'), '92 of 214 units verified, 8 in flight, 3 parked (Stays JavaScript).')
  assert.equal(w('Subprocess shim'), '92 of 214 units verified, 8 in flight, 3 parked (Subprocess shim).')
  assert.equal(w(null), '92 of 214 units verified, 8 in flight, 3 parked.')
  assert.equal(w(undefined), '92 of 214 units verified, 8 in flight, 3 parked.', 'a host that passes no label claims no bridge')
  assert.equal(w('Stays JavaScript', { inFlight: 0, working: 0 }), '92 of 214 units verified, 3 parked (Stays JavaScript). Integration starts next.')
  assert.equal(w(null, { inFlight: 0, working: 0 }), '92 of 214 units verified, 3 parked. Integration starts next.')

  const base = { key: 'd', at: AT, verified: 211, total: 214, target: 'TypeScript', parked: 3, linesVerified: 47900, cases: 0, unsafeUsed: 0, unsafeBudget: 0 }
  const done = (bridge: string | null, parked = 3): NowCard => NOW_CARDS.doneTranslation({ ...base, parked, bridge })
  assert.ok(done('FFI stub').detail.startsWith('3 units stay in the source language behind an FFI bridge with their reasons recorded.'))
  assert.equal(done('FFI stub').stats[3]!.label, 'parked, bridged')
  assert.ok(done('Stays JavaScript').detail.startsWith('3 units stay in the source language (Stays JavaScript) with their reasons recorded.'))
  assert.ok(done('Subprocess shim', 1).detail.startsWith('One unit stays in the source language (Subprocess shim) with its reason recorded.'))
  assert.ok(done(null).detail.startsWith('3 units stay as they were with their reasons recorded.'))
  assert.ok(done(null, 1).detail.startsWith('One unit stays as it was with its reason recorded.'))
  for (const label of ['Stays JavaScript', 'Subprocess shim', null]) {
    const card = done(label)
    assert.ok(!JSON.stringify(card).includes('FFI'), String(label))
    assert.ok(!JSON.stringify(card).includes('bridged'), String(label))
    assert.deepEqual(card.stats[3], { label: 'parked', value: '3' })
  }

  assert.equal(LOG.unitParked('poly::clip_ring', 'FFI stub'), 'poly::clip_ring parked and bridged through FFI')
  assert.equal(LOG.unitParked('src/util.js', 'Stays JavaScript'), 'src/util.js parked (Stays JavaScript)')
  assert.equal(LOG.unitParked('pkg.mod', 'Subprocess shim'), 'pkg.mod parked (Subprocess shim)')
  assert.equal(LOG.unitParked('core::f', null), 'core::f parked')
})

test('parked words: JavaScript to TypeScript and refactor campaigns never say FFI (view, parked list, log)', () => {
  for (const [from, to, bridge] of [['JavaScript', 'TypeScript', 'Stays JavaScript'], ['current code', 'refactored code', null], ['Python', 'Go', 'Subprocess shim']] as const) {
    const s = pairSnapshot(from, to, bridge)
    let r = derive(paneInput(s, true), FULL, NOW_MS)
    const s2 = structuredClone(s)
    s2.rev += 1
    s2.at = new Date(NOW_MS + 5000).toISOString()
    s2.campaign!.parked = [...s2.campaign!.parked, { id: 'late::unit', index: 12, name: 'late::unit', module: s2.campaign!.modules[0]!.id, reason: 'Did not compile after 6 repair rounds', bridge }]
    r = derive(paneInput(s2, true), FULL, NOW_MS + 5000, r.memo)
    const all = strings(r.view)
    assert.ok(!all.some(x => /FFI/u.test(x)), `${from}: ${all.filter(x => /FFI/u.test(x)).join(' | ')}`)
    assert.equal(r.view.log[0]!.text, bridge ? `late::unit parked (${bridge})` : 'late::unit parked')
    const parked = r.view.parked!
    assert.equal(parked.title, bridge ? 'Parked, bridged to the source build' : 'Parked')
    assert.deepEqual(parked.rows.map(row => row.bridge), [bridge ?? '', bridge ?? ''], 'the adapter label, never a default')
  }
  // C++ to Rust keeps the mockup words.
  const cpp = parkedView(campaignBlock())!
  assert.equal(cpp.title, 'Parked, bridged to the source build')
  assert.equal(cpp.rows[0]!.bridge, 'FFI stub')
})

// ---- the waived done card (H3-16, H5-4, H6-5) ------------------------------------------------

test('done translation card: a waived G-VAL never reads verified', () => {
  const base = { key: 'd', at: AT, verified: 13, total: 14, target: 'Rust', parked: 1, linesVerified: 600, cases: 90, unsafeUsed: 0, unsafeBudget: 8, bridge: 'FFI stub' }
  const plain = NOW_CARDS.doneTranslation(base)
  assert.equal(plain.title, 'Translation verified. 13 of 14 units are in Rust.')
  assert.ok(!plain.detail.includes('G-VAL'))
  const waived = NOW_CARDS.doneTranslation({ ...base, waived: true })
  assert.equal(waived.title, 'Translation accepted as it is. 13 of 14 units are in Rust.')
  assert.ok(!/evidence|G-VAL/u.test(waived.title), 'a waiver after a failing build names no evidence gate')
  assert.ok(!/verified\./u.test(waived.title))
  assert.ok(waived.detail.startsWith('You accepted it although its last check did not pass; the evidence report says which. One unit stays in the source language behind an FFI bridge'), waived.detail)
  assert.equal(DONE_WAIVED, 'You accepted it although its last check did not pass; the evidence report says which.')
  assert.ok(NOW_CARDS.doneTranslation({ ...base, parked: 0, waived: true }).detail.startsWith(DONE_WAIVED))
})

// ---- the carried tests stat (H5-22) ----------------------------------------------------------

test('done translation card: a test-suite pair gets its carried tests stat from the builder', () => {
  const base = { key: 'd', at: AT, verified: 14, total: 14, target: 'TypeScript', parked: 0, linesVerified: 600, cases: 0, unsafeUsed: 0, unsafeBudget: 0 }
  assert.deepEqual(NOW_CARDS.doneTranslation({ ...base, tests: 1234 }).stats[1], { label: 'carried tests passed', value: '1,234' })
  assert.deepEqual(NOW_CARDS.doneTranslation({ ...base, tests: 0 }).stats[1], { label: 'carried tests passed', value: '0' })
  assert.deepEqual(NOW_CARDS.doneTranslation({ ...base, cases: 20800 }).stats[1], { label: 'differential cases', value: '20.8k' })
  assert.deepEqual(NOW_CARDS.doneTranslation({ ...base, cases: 20800, tests: null }).stats[1], { label: 'differential cases', value: '20.8k' })
})

// ---- no "0 of 0" (H5-2) and the per-unit unsafe limit (H5-8) ---------------------------------

test('task detail: a task with no sub-tasks reads None, never "0 of 0 done"', () => {
  const s = generalSnapshot()
  s.tasks = s.tasks!.map(t => ({ ...t, subtasks: [] }))
  const v = view(s, { open: 't:43' })
  const details = (v.lanes.filter(l => 'detail' in l) as TaskLaneView[]).map(l => l.detail).filter(d => d != null)
  assert.ok(details.length > 0, 'an expanded task lane')
  for (const d of details) assert.deepEqual(d.subs, { text: 'None', segments: [], more: null, aria: 'No sub-tasks' })
  assert.equal(DETAIL.noSubs, 'None')
  const all = strings(v)
  assert.ok(!all.some(x => OF_ZERO.test(x)), all.filter(x => OF_ZERO.test(x)).join(' | '))
})

test('unsafe tile: a count with the limit per unit, never "used of budget"', () => {
  const tile = (unsafe: Campaign['unsafe']) => {
    const c = campaignBlock()
    c.unsafe = unsafe
    return campaignView(c).evidence!.unsafe
  }
  // The default budget 0: none allowed, no meter cell, no "of 0".
  assert.deepEqual(tile({ budget: 0, used: 0, justified: 0 }), { value: '0', label: 'blocks, none allowed', budget: 0, used: 0, detail: 'No unsafe blocks used', bad: false })
  const overZero = tile({ budget: 0, used: 2, justified: 2 })
  assert.deepEqual([overZero.value, overZero.label, overZero.budget, overZero.bad], ['2', 'blocks, none allowed', 0, true])
  // A limit of 8 per unit and 11 blocks in the campaign: no "11 of 8", no meter without a unit figure.
  const total = tile({ budget: 8, used: 11, justified: 11 })
  assert.deepEqual(total, { value: '11', label: 'blocks', budget: 0, used: 0, detail: 'Each one has a justification comment. Limit 8 per unit', bad: false })
  assert.equal(tile({ budget: 8, used: 1, justified: 1 }).label, 'block')
  // With the worst unit in the block the meter is that unit against the limit.
  const worst = tile({ budget: 8, used: 11, justified: 11, worst: 5, over: 0 })
  assert.deepEqual([worst.budget, worst.used, worst.bad, worst.detail], [8, 5, false, 'Each one has a justification comment. Limit 8 per unit'])
  const over = tile({ budget: 8, used: 21, justified: 20, worst: 12, over: 2 })
  assert.deepEqual([over.budget, over.used, over.bad, over.detail], [8, 12, true, '20 of 21 have a justification comment. 2 units over the limit of 8'])
  // Not measured: no limit sentence, no meter.
  assert.deepEqual(tile({ budget: 8, used: null, justified: 0, worst: null }), { value: '–', label: 'blocks', budget: 0, used: 0, detail: 'Not measured yet', bad: false })

  const stat = (unsafeUsed: number | null, unsafeBudget: number) => NOW_CARDS.doneTranslation({ key: 'd', at: AT, verified: 1, total: 1, target: 'Rust', parked: 0, linesVerified: 1, cases: 1, unsafeUsed, unsafeBudget }).stats[2]!.value
  assert.equal(stat(0, 0), '0', 'the count alone when the budget is 0')
  assert.equal(stat(3, 0), '3')
  assert.equal(stat(3, 8), '3, limit 8 per unit')
  assert.equal(stat(null, 0), 'not measured yet')
})

test('campaign views: no "of 0" anywhere with the default budget and nothing to compare', () => {
  for (const s of [pairSnapshot('JavaScript', 'TypeScript', 'Stays JavaScript'), pairSnapshot('current code', 'refactored code', null)]) {
    s.campaign = { ...s.campaign!, evidence: { ...s.campaign!.evidence, tests_carried: 0, coverage_src: null } }
    s.now = NOW_CARDS.doneTranslation({ key: 'd', at: AT, verified: 213, total: 214, target: s.campaign.pair.to, parked: 1, linesVerified: 47900, cases: 0, unsafeUsed: 0, unsafeBudget: 0, tests: 0 })
    for (const full of [false, true]) {
      const all = strings(view(s, {}, full))
      assert.ok(!all.some(x => OF_ZERO.test(x)), all.filter(x => OF_ZERO.test(x)).join(' | '))
    }
  }
})

// ---- evidence tiles that state zeros as results (H5-9) ---------------------------------------

test('evidence tiles: a suite pair shows its carried tests, never "0 pairs match"', () => {
  const ev = (edit: (c: Campaign) => void) => { const c = campaignBlock(); edit(c); return campaignView(c).evidence! }
  // The capture pair with golden cases keeps the mockup tile.
  const cpp = ev(() => undefined)
  assert.deepEqual([cpp.equivalence.value, cpp.equivalence.label, cpp.equivalence.detail], ['18.4k', 'pairs match', '1 open mismatch'])
  // JavaScript to TypeScript: the carried suite is the check.
  const js = ev(c => { c.pair = { from: 'JavaScript', to: 'TypeScript' }; c.evidence = { ...c.evidence, golden: { matched: 0, total: 0 }, mismatches: [], tests_carried: 240, fuzz_seconds: 0 } })
  assert.deepEqual(js.equivalence, { value: '240', label: 'carried tests', detail: 'Checked by the carried test suite', bad: false })
  assert.equal(js.coverage.detail, '240 carried tests', 'no fuzzing clause when no fuzzing ran')
  // A suite pair stays a suite pair even when a golden count is sent.
  const jsGolden = ev(c => { c.pair = { from: 'JavaScript', to: 'TypeScript' }; c.evidence = { ...c.evidence, mismatches: [], tests_carried: 1 } })
  assert.deepEqual([jsGolden.equivalence.value, jsGolden.equivalence.label], ['1', 'carried test'])
  // Nothing to compare yet (refactor with no suite, or the static path).
  const none = ev(c => { c.pair = { from: 'current code', to: 'refactored code' }; c.evidence = { ...c.evidence, golden: { matched: 0, total: 0 }, mismatches: [], tests_carried: 0, fuzz_seconds: 0 } })
  assert.deepEqual(none.equivalence, { value: '–', label: '', detail: 'Not compared yet', bad: false })
  assert.equal(none.coverage.detail, 'No carried tests yet')
  // Open mismatches still show, in bad text.
  const bad = ev(c => { c.pair = { from: 'JavaScript', to: 'TypeScript' }; c.evidence = { ...c.evidence, golden: { matched: 0, total: 0 }, tests_carried: 240 } })
  assert.deepEqual([bad.equivalence.detail, bad.equivalence.bad], ['1 open mismatch', true])
  // The fuzzing clause only when fuzzing ran.
  assert.equal(CAMPAIGN.evidence.carried(1284, 38), '1,284 carried tests, 38 min fuzzing', 'the mockup line')
  assert.equal(CAMPAIGN.evidence.carried(1, 0), '1 carried test')
  assert.equal(CAMPAIGN.evidence.carried(0, 5), '5 min fuzzing')
  assert.equal(ev(c => { c.evidence = { ...c.evidence, tests_carried: 10, fuzz_seconds: 20 } }).coverage.detail, '10 carried tests, 1 min fuzzing', 'fuzzing that ran is never rounded to 0')
})

// ---- the Now card (H5-10, H6-7, H6-8) --------------------------------------------------------

test('Now card: a click in flight disables every button', () => {
  const cards: NowCard[] = [
    NOW_CARDS.paused({ key: 'p', at: AT, error: 'The model call failed.', working: 0 }),
    NOW_CARDS.roundLimit({ key: 'r', at: AT, rounds: 512 }),
    NOW_CARDS.kitTimeout({ key: 'k', at: AT, command: 'aidlc status', seconds: 30, since: AT, asOf: null }),
    NOW_CARDS.held({ key: 'h', at: AT, task: 43 }),
    { key: 'x', kind: 'problem', title: 'Stalled', detail: '', ask: null, at: AT, refs: [], stats: [], actions: [{ id: 'resume', label: 'Check again', primary: true }, { id: 'continue', label: 'Continue', primary: false }] },
  ]
  for (const card of cards) {
    const s = generalSnapshot()
    s.now = card
    const idle = view(s).now!
    assert.ok(idle.actions.length > 0 && idle.actions.every(a => !a.disabled), card.key)
    for (const inFlight of ['resume', 'raise-limit', 'retry-kit', 'continue', 'approve'] as const) {
      const busy = view(s, { inFlight }).now!
      assert.ok(busy.actions.every(a => a.disabled), `${card.key} while ${inFlight}`)
    }
  }
  const appr = view(PANE_STATES.approval(), { inFlight: 'request-changes' }).now!
  assert.ok(appr.actions.every(a => a.disabled))
})

test('paused card: an error pause never says agents were stopped', () => {
  const error = 'The model call failed three times.'
  const detail = (working?: number) => NOW_CARDS.paused({ key: 'p', at: AT, error, working }).detail
  assert.equal(detail(0), `${error} Nothing runs until you resume.`)
  assert.equal(detail(1), `${error} 1 agent that was already working finishes its part; nothing new starts until you resume.`)
  assert.equal(detail(3), `${error} 3 agents that were already working finish their part; nothing new starts until you resume.`)
  assert.equal(detail(), `${error} Nothing new starts until you resume.`)
  for (const d of [detail(0), detail(1), detail(3), detail()]) assert.ok(!d.includes('were stopped'), d)
})

test('fine print: a kit approval records a review; the campaign design and the waiver are session records', () => {
  const withApproval = (a: Partial<Approval>, card: Partial<NowCard> = {}): AidlcSnapshot => {
    const s = PANE_STATES.approval()
    s.approvals = [{ ...s.approvals[0]!, ...a }]
    s.now = { ...s.now!, ...card, actions: s.now!.actions.map(x => ({ ...x, approval: s.approvals[0]!.id })) }
    return s
  }
  // Kit approvals: the design gate (a kit command), a design approval of a task, a checkpoint.
  assert.equal(view(PANE_STATES.approval()).now!.fine, NOW.fine)
  assert.equal(view(withApproval({ task: 43, command: null })).now!.fine, NOW.fine)
  assert.equal(view(withApproval({ kind: 'checkpoint', node: 'review', gate: null, command: null })).now!.fine, NOW.fine)
  // The campaign's own design approval (src/host/campaign/approval.ts: no task, no command).
  const campaign = view(withApproval({ kind: 'design', task: null, command: null, run: 'camp-1' })).now!
  assert.equal(campaign.fine, 'Approving is recorded in this session with the terms shown. Agents cannot approve.')
  assert.ok(!campaign.fine!.includes('git identity'))
  // The G-VAL waiver (src/host/loop/loop.ts: checkpoint, node gval), on an approval card and on the problem card that offers it.
  const waiver: Partial<Approval> = { kind: 'checkpoint', node: 'gval', gate: null, command: null }
  assert.equal(view(withApproval(waiver)).now!.fine, 'Accepting is recorded in this session. Agents cannot accept.')
  const problem = withApproval(waiver, { kind: 'problem' })
  problem.now = { ...problem.now!, actions: [{ id: 'approve', label: 'Accept the evidence', primary: true, approval: problem.approvals[0]!.id }] }
  assert.equal(view(problem).now!.fine, NOW.fineWaiver)
  // A problem card with no approval has no fine print.
  const s = generalSnapshot()
  s.now = NOW_CARDS.kitTimeout({ key: 'k', at: AT, command: 'aidlc status', seconds: 30, since: AT, asOf: null })
  assert.equal(view(s).now!.fine, null)
})

test('toasts: the approve toast follows the approval kind', () => {
  assert.equal(TOAST.approvedFor('design', false), 'Design approved')
  assert.equal(TOAST.approvedFor('checkpoint', false), 'Checkpoint approved')
  assert.equal(TOAST.approvedFor('checkpoint', true), 'Evidence accepted')
  assert.equal(TOAST.approvedFor(null, false), 'Approval recorded')
  assert.equal(TOAST.approvedFor('setup', false), 'Approval recorded')
  // One table: no second key repeats these words.
  assert.ok(!('approved' in TOAST) && !('checkpointApproved' in TOAST) && !('evidenceAccepted' in TOAST))
  assert.equal(TOAST.checking, 'Checking again')
})

// ---- copy faults (H5-11, H5-23, H6-20) and the load limit (H5-12) ----------------------------

test('copy: plurals, lists, platform-neutral keys and the setting names the pane shows', () => {
  const done = (warned: string[], noResultTasks: number[]) => NOW_CARDS.doneGeneral({
    key: 'd', at: AT, allEight: false, warned, noResultTasks, staticOnly: [], tasksClosed: 6, reqsCovered: 9, reqsTotal: 9, agents: 14, retried: 2, elapsedMs: 120 * 60_000,
  })
  assert.equal(done(['Validation'], [44]).detail, 'Validation passed with a warning; Task 44 has no deploy readiness result.')
  assert.equal(done(['Validation', 'Audit'], [44, 45]).detail, 'Validation and Audit passed with warnings; Tasks 44 and 45 have no deploy readiness result.')
  assert.equal(done(['Design', 'Validation', 'Audit'], [44, 45, 46]).detail, 'Design, Validation and Audit passed with warnings; Tasks 44, 45 and 46 have no deploy readiness result.')
  assert.equal(done([], []).stats.find(x => x.label === 'elapsed')!.value, '2 h')
  assert.deepEqual([listAnd([]), listAnd(['A']), listAnd(['A', 'B']), listAnd(['A', 'B', 'C'])], ['', 'A', 'A and B', 'A, B and C'])
  assert.deepEqual([fmtMin(120 * 60_000), fmtMin(65 * 60_000), fmtMin(22 * 60_000), fmtMin(60 * 60_000)], ['2 h', '1 h 5 min', '22 min', '1 h'])
  assert.equal(LANES.moreAgentsLabel(1), '1 more agent. Open the activity list.')
  assert.equal(LANES.moreAgentsLabel(3), '3 more agents. Open the activity list.')
  assert.ok(!TOAST.selected.endsWith('press Ctrl+C'), 'the copy key is named for macOS too')
  assert.ok(TOAST.selected.includes('Cmd+C'))
  assert.equal(TOAST.kit('1.4.0', 'setting'), 'Kit 1.4.0, from the Kit folder setting')
  // The repair round limit comes from the data or is left out.
  assert.equal(stepSentence('compiling', { round: 2, target: 'Rust' }), 'cargo check, repair round 2')
  assert.equal(stepSentence('compiling', { round: 2, rounds: 6, target: 'Rust' }), 'cargo check, repair round 2 of 6')
  assert.equal(stepSentence('compiling', { round: 3, rounds: 4, target: 'Go' }), 'Compile check, repair round 3 of 4')
  const s = translationSnapshot()
  const withLimit = structuredClone(s)
  withLimit.campaign!.repair_rounds = 6
  assert.equal(view(withLimit, {}, true).bench!.slots[2]!.sentence, 'cargo check, repair round 2 of 6', 'the mockup words when the block carries the limit')
  // The removal note never tells the person to delete docs/.
  assert.ok(!STATE_SCREEN.notSetUp.note.includes('those two folders'))
  assert.equal(STATE_SCREEN.notSetUp.note, 'Nothing is written before you click. To remove it later, delete aidlc/ and the files AIDLC added under docs/ (Preview lists them), then run /aidlc off.')
})

test('one name for the setup: the preset, in the setup screen and the header meta', () => {
  assert.deepEqual(['minimal', 'standard', 'full', 'maintainer'].map(profileLabel), ['Light preset', 'Balanced preset', 'Strict preset', 'maintainer profile'])
  const ns = PANE_STATES.notSetUp()
  assert.equal(view(ns, { setupProfile: 'minimal' }).stateScreen!.lines[0], 'About 250 files under aidlc/ and docs/, Light preset. Everything runs on this computer.')
  const s = generalSnapshot()
  s.config = { ...s.config!, profile: 'minimal' }
  const meta = view(s).header.meta
  assert.ok(meta.includes(', Light preset'), meta)
  assert.ok(!/minimal/u.test(meta), meta)
})

test('the load limit is one constant', () => {
  assert.equal(LOAD_LIMIT_MS, 4000)
  const ui: PaneUi = { ...DEFAULT_UI, loadingSince: 1000 }
  assert.equal(loadingNow(ui, 1000 + LOAD_LIMIT_MS - 1).kind, 'loading')
  assert.equal(loadingNow(ui, 1000 + LOAD_LIMIT_MS).kind, 'problem')
  assert.equal(NOW.loadFailedDetail, 'No snapshot arrived within 4 s. The AIDLC files may be locked or the kit may still be starting.')
  const r = derive(paneInput(null), { loadingSince: 1000 }, 2000)
  assert.equal(r.view.wakeAt, 1000 + LOAD_LIMIT_MS)
})

// ---- hand-off review round 2 (h2-r1) ---------------------------------------------------------

test('h2: the unsafe meter and the repair round limit come through the typed contract fields', () => {
  const s = translationSnapshot()
  s.campaign!.unsafe = { budget: 8, used: 21, justified: 20, worst: 12, over: 2 }
  s.campaign!.repair_rounds = 4
  const v = view(s, {}, true)
  const tile = v.campaign!.evidence!.unsafe
  assert.deepEqual([tile.budget, tile.used, tile.bad], [8, 12, true], 'the meter is the worst unit against the limit')
  assert.equal(tile.detail, '20 of 21 have a justification comment. 2 units over the limit of 8')
  assert.equal(v.bench!.slots[2]!.sentence, 'cargo check, repair round 2 of 4')
  // Absent fields: no meter, no "of N".
  const bare = translationSnapshot()
  bare.campaign!.unsafe = { budget: 8, used: 21, justified: 21 }
  delete bare.campaign!.repair_rounds
  const b = view(bare, {}, true)
  assert.deepEqual([b.campaign!.evidence!.unsafe.budget, b.campaign!.evidence!.unsafe.used], [0, 0])
  assert.equal(b.bench!.slots[2]!.sentence, 'cargo check, repair round 2')
})

test('h2: copy keys the components asked for, and one table for preset and mode names', () => {
  assert.equal(LANES.attempt(2), 'attempt 2')
  assert.equal(FULL_COPY.tests.failed, 'The tests could not be loaded.')
  assert.equal(GATE_COLOUR.unknown, 'var(--ink-3-mark)')
  assert.equal(DETAIL.moduleKicker('poly'), 'Module poly')
  assert.deepEqual(PRESET_NAME, { minimal: 'Light', standard: 'Balanced', full: 'Strict' })
  assert.deepEqual(MODE_NAME, { governance: 'Process only', assisted: 'With agent team', orchestrated: 'With workflows' })
  assert.equal(SETTINGS.presets.light.name, PRESET_NAME.minimal)
  assert.equal(SETTINGS.presets.balanced.name, PRESET_NAME.standard)
  assert.equal(SETTINGS.presets.strict.name, PRESET_NAME.full)
  assert.equal(SETTINGS.modes, MODE_NAME)
  assert.equal(profileLabel('standard'), 'Balanced preset')
  assert.equal(READ_FAILED, 'The settings could not be read.')
  assert.equal(PREVIEW_FAILED, 'The files of the new mode could not be listed. Nothing was saved.')
  assert.equal(SAVE_FAILED, 'The settings could not be saved.')
  assert.equal(NO_APPROVAL, 'This approval is no longer open.')
  // Keys no source reads are gone.
  for (const [table, key] of [[CAMPAIGN, 'bridge'], [CAMPAIGN, 'agentsByModule'], [SHELL, 'closeDetails'], [ANNOUNCE, 'campaignDetected'], [LOG, 'guardDenied']] as const) assert.ok(!(key in table), key)
})

test('h2: agent and orchestrator names come from the copy keys', () => {
  const v = view(generalSnapshot(), {}, true)
  assert.equal(v.orch.aria, LANES.orchAria(v.orch.statusWord, v.orch.activity))
  assert.equal(nameOfAgent({ name: 'Database developer', attempt: 2 }), 'Database developer, attempt 2')
  assert.equal(nameOfAgent({ name: 'Database developer', attempt: 1 }), 'Database developer')
})

test('h2: the note box is busy while a click is in flight', () => {
  const s = PANE_STATES.approval()
  assert.equal(view(s, { noteOpen: true }).now!.note!.busy, false)
  assert.equal(view(s, { noteOpen: true, inFlight: 'request-changes' }).now!.note!.busy, true)
})

test('h2: the held card sends the person to the kit or the gear, never to a review the pane cannot record', () => {
  const held = NOW_CARDS.held({ key: 'h', at: AT, task: 43 })
  assert.equal(held.detail, 'The stop guard kept the turn open because Task 43 is marked in review and a hard gate has no passing review record. The pane records design approvals only, and the orchestrator cannot record a review.')
  assert.equal(held.ask, 'record the review for Task 43 with the kit in a terminal, or relax that gate with the gear.')
  assert.equal(NOW.needs.held, 'record the missing review with the kit in a terminal, or relax the gate with the gear.')
  assert.ok(!/ask the orchestrator|Ask for a review/u.test(JSON.stringify(held)))
})

test('h2: an in-place refactor is announced as a campaign, a translation keeps the mockup words', () => {
  assert.equal(ANNOUNCE.campaignComplete(), 'Translation campaign complete')
  assert.equal(ANNOUNCE.campaignComplete(true), 'Campaign complete')
})

// ---- hand-off review round 3 ------------------------------------------------------------------

/** A refactor campaign in place: the run is general, the pair is the in-place one. */
function refactorSnapshot(): AidlcSnapshot {
  const s = pairSnapshot('current code', 'refactored code', null)
  s.run = { ...s.run!, kind: 'general' }
  if (s.detect) s.detect = { ...s.detect, kind: 'refactor' } as AidlcSnapshot['detect']
  s.campaign = { ...s.campaign!, parked: [] }
  s.now = NOW_CARDS.campaignWorking({ key: 'c', at: AT, verified: 92, total: 214, inFlight: 8, parked: 0, working: 3, refactor: true })
  return s
}

test('h3: an in-place refactor is never worded as a translation (copy)', () => {
  assert.equal(stageWord('running'), 'Translating')
  assert.equal(stageWord('running', true), 'Refactoring')
  assert.equal(stageWord('integrating', true), 'Integrating')
  assert.equal(unitStateText('translating'), 'translating')
  assert.equal(unitStateText('translating', true), 'refactoring')
  assert.equal(unitStateText('compiling', true), 'compiling')
  assert.equal(stepSentence('translating', { target: 'refactored code', refactor: true }), 'Refactoring')
  assert.equal(stepSentence('translating', { target: 'Rust' }), 'Translating to Rust')
  const w = { key: 'c', at: AT, verified: 92, total: 214, inFlight: 8, parked: 0, working: 3 }
  assert.equal(NOW_CARDS.campaignWorking({ ...w, refactor: true }).title, 'Refactoring units, leaves first')
  assert.equal(NOW_CARDS.campaignWorking(w).title, 'Translating units, leaves first')
  const mismatch = { unit: 'lexer', summary: 'Two tests fail' }
  assert.ok(NOW_CARDS.campaignWorking({ ...w, mismatch, refactor: true }).detail.includes('An agent is retrying it with the mismatch attached.'))
  assert.ok(NOW_CARDS.campaignWorking({ ...w, mismatch }).detail.includes('A translator is retrying it with the mismatch attached.'))
  const d = { key: 'd', at: AT, verified: 12, total: 12, target: 'refactored code', parked: 0, linesVerified: 4100, cases: 0, unsafeUsed: null, unsafeBudget: 0, tests: 88 }
  const done = NOW_CARDS.doneTranslation({ ...d, refactor: true })
  assert.equal(done.title, 'Refactor verified. 12 of 12 units are refactored.')
  assert.deepEqual(done.stats.map(x => x.label), ['lines verified', 'carried tests passed', 'parked'])
  assert.equal(NOW_CARDS.doneTranslation({ ...d, refactor: true, waived: true }).title, 'Refactor accepted as it is. 12 of 12 units are refactored.')
  assert.equal(NOW_CARDS.doneTranslation({ ...d, target: 'Rust' }).title, 'Translation verified. 12 of 12 units are in Rust.')
  assert.equal(NOW_CARDS.stopped({ at: AT, refactor: true }).title, 'Running the refactor as an ordinary task')
  assert.equal(NOW_CARDS.stopped({ at: AT }).title, 'Running the port as an ordinary task')
})

test('h3: an in-place refactor through derive: stage word, meta, unit words, end lines', () => {
  const s = refactorSnapshot()
  s.campaign = { ...s.campaign!, stage: 'running', active: s.campaign!.active.map((u, i): Campaign['active'][number] => { if (i !== 0) return u; const { state_by_step: _steps, ...rest } = u; return { ...rest, step: 'translating' } as unknown as Campaign['active'][number] }) }
  for (const full of [false, true]) {
    const v = view(s, { layer: 'inflight' }, full)
    assert.equal(v.campaign!.stage, 'Refactoring')
    assert.equal(v.campaign!.refactor, true)
    assert.ok(v.header.meta.startsWith(`${s.workspace.name}, refactor in place`), v.header.meta)
    // The fixture agents are named Translator and the state key stays "translating"; no sentence says it.
    assert.deepEqual(strings(v).filter(x => /Translating|translation|translated/iu.test(x) && x !== 'translating'), [])
  }
  const rows = view(s, { layer: 'inflight' }).layer!.view as unknown as { rows: { sentence: string; aria: string }[] }
  assert.equal(rows.rows[0]!.sentence, 'Refactoring')
  assert.ok(rows.rows[0]!.aria.includes(', refactoring. '), rows.rows[0]!.aria)
  // A translation keeps its words.
  assert.equal(view(translationSnapshot()).campaign!.refactor, false)
  // The end of the run: the campaign block decides, the run kind of a refactor is general.
  const a = derive(paneInput(s), {}, NOW_MS)
  const end = refactorSnapshot()
  end.run = { ...end.run!, state: 'finished', ended_at: AT }
  end.campaign = { ...end.campaign!, stage: 'done', active: [] }
  end.now = null
  const b = derive(paneInput(end), {}, NOW_MS + 3000, a.memo)
  const c = derive(paneInput(end), {}, NOW_MS + 6000, b.memo)
  const said = (b.view.announce ?? '') + '|' + (c.view.announce ?? '')
  assert.ok(said.includes('Campaign complete'), said)
  assert.ok(!said.includes('Translation'), said)
  assert.ok(c.view.log.some(e => e.text === 'Campaign complete'))
  assert.ok(!c.view.log.some(e => e.text.startsWith('Run complete')))
  // A stopped refactor campaign with no host card: the fallback card names the refactor.
  const stopped = refactorSnapshot()
  stopped.detect = { ...stopped.detect!, stopped: true }
  stopped.run = { ...stopped.run!, state: 'paused' }
  stopped.now = null
  assert.equal(view(stopped).now?.title, 'Running the refactor as an ordinary task')
})

test('h3: the header meta carries one "as of", the kit-down time first', () => {
  const s = PANE_STATES.kitProblem()
  s.health.check = { ...s.health.check, result: 'stale' }
  const meta = view(s).header.meta
  assert.equal(meta.match(/as of/gu)?.length, 1, meta)
  const stale = view(PANE_STATES.stale()).header.meta
  assert.equal(stale.match(/as of/gu)?.length, 1, stale)
})

test('h3: a sub-task with no steps is not done, and its tooltip is its title', () => {
  assert.equal(DETAIL.subState(0, 0), 'not started')
  assert.equal(DETAIL.subState(2, 2), 'done')
  assert.equal(DETAIL.subState(1, 2), 'in progress')
  assert.equal(DETAIL.subTip('Column map', 0, 0), 'Column map')
  assert.equal(DETAIL.subTip('Column map', 2, 3), 'Column map: 2 of 3')
  const s = generalSnapshot()
  const t = s.tasks![0]!
  s.tasks = [{ ...t, subtasks: [{ id: 'a', title: 'Empty step', done: 0, total: 0 }, { id: 'b', title: 'Real step', done: 2, total: 2 }] }, ...s.tasks!.slice(1)]
  const lane = (view(s, { open: `t:${String(t.id)}` }).lanes.filter(l => 'detail' in l) as TaskLaneView[]).find(l => l.detail != null)
  const sel = lane!.detail!
  assert.equal(sel.subs.text, '1 of 2 done')
  assert.deepEqual(sel.subs.segments.map(x => [x.full, x.tip, x.pct]), [[false, 'Empty step', 0], [true, 'Real step: 2 of 2', 100]])
  assert.equal(sel.subs.aria, 'Empty step: not started; Real step: done')
})

test('h3: copy keys of round 3', () => {
  assert.equal(SETTINGS.confirm.gateOff('Validation'), 'Turn off Validation checks?')
  assert.equal(SETTINGS.confirm.signoffOff('Design'), 'Stop requiring a sign-off for Design?')
  assert.equal(SETTINGS.confirm.designOff, 'Stop requiring design approval before building?')
  assert.equal(SETTINGS.confirmSave, 'Confirm and save')
  assert.equal(SETTINGS.signoffHelp, 'Checked gates wait for a person before they pass. The design sign-off is given in this pane; the others are recorded with the kit in a terminal.')
  assert.equal(DETAIL.noReqs, 'None')
  assert.equal(FULL_COPY.tests.loading, 'Reading the tests')
  assert.deepEqual([PLAN.whyLoading, PLAN.whyFailed, PLAN.whyNone], ['Reading the plan file', 'The plan file could not be read.', 'The plan gives no reason for its order.'])
  assert.equal(CAMPAIGN.evidenceFailed, 'could not be read')
  assert.deepEqual(CAMP.nullCheck, { label: 'Target harness shown to run the translated code', value: { ran: 'yes', 'could-not-tell': 'could not tell', skipped: 'not run' } })
  assert.ok(NOW_CARDS.pythonMissing({ key: 'k', at: AT }).detail.endsWith('Guards are failing open, so writes under aidlc/reviews are not being checked.'))
  assert.equal(TRACK.kind('hard', false), 'hard gate')
  assert.equal(TRACK.kind('off', false), 'gate off')
  assert.equal(TRACK.kind('off', true), 'soft gate')
  assert.equal(TRACK.aria('G-DES', 'Design', 'hard gate', 'passed'), 'G-DES Design, hard gate, passed')
  assert.equal(TRACK.humanAria('approved'), 'Design approval: approved')
  assert.equal(TRACK.title('Design', 'G-DES', 'passed'), 'Design, G-DES: passed')
  assert.equal(TRACK.title('Approval', null, 'approved'), 'Approval: approved')
  assert.equal(HEADER.meta('invoices', 'Balanced preset', 3, 6, ', as of 13:40'), 'invoices, Balanced preset, 3 of 6 tasks complete, as of 13:40')
  assert.equal(HEADER.metaCampaign('invoices', { from: 'C++', to: 'Rust' }, false, 'about 2 h left', ''), 'invoices, C++ to Rust, about 2 h left')
  assert.equal(HEADER.metaCampaign('invoices', { from: 'current code', to: 'refactored code' }, true, '', ''), 'invoices, refactor in place')
  // The orchestrator node on the map reads the same accessible name as its row.
  const v = view(generalSnapshot(), {}, true)
  const orch = v.map?.nodes.find(n => n.kind === 'orch')
  assert.ok(orch && /^Orchestrator, \w+: /u.test(orch.aria), orch?.aria)
})
