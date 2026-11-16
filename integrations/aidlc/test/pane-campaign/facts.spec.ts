/**
 * The campaign view's pure decisions (src/pane/components/campaign/facts.ts): the wafer's roving focus
 * and arrow keys (mockup keydown handler), which unit is selected and which the tab stop follows, the
 * row comparator, the unsafe meter, the unit view's evidence list before and after its record arrives
 * (FINAL-DESIGN 8.5; the level only from a record of the unit's current state), the module lane cells'
 * arrow step and tab stop, the module unit list (mockup detailHTML 'mod'), and when the index tier shows.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { UnitState } from '../../src/contract/index.js'
import {
  BUDGET_SEGMENTS_MAX, budgetCells, cellName, cellState, evidenceId, followedUnit, indexTierLine, moduleIdOf, moduleRows, rangeStep,
  rangeStop, sameNamesInRange, selectedUnit, tabStop, unitFacts, waferOrder, waferStep,
} from '../../src/pane/components/campaign/facts.js'
import { CAMPAIGN, type SelectionView, type WaferRowView } from '../../src/pane/model/index.js'
import { bigInput, evidence, translationInput, viewOf } from './helpers.js'

const row = (key: string, offset: number, n: number): WaferRowView => ({ key, module: key, pct: 0, verified: 0, total: n, cells: 'q'.repeat(n), offset, aria: null })

describe('wafer focus (mockup keydown on button[data-cell])', () => {
  const order = waferOrder([row('a', 0, 30), row('b', 30, 12)])
  it('lists unit indexes in document order', () => {
    assert.equal(order.length, 42)
    assert.equal(order[0], 0); assert.equal(order[30], 30); assert.equal(order[41], 41)
  })
  it('left and right move one cell, up and down 20, clamped to the ends', () => {
    assert.equal(waferStep(order, 0, 'ArrowRight'), 1)
    assert.equal(waferStep(order, 0, 'ArrowLeft'), 0)
    assert.equal(waferStep(order, 5, 'ArrowDown'), 25)
    assert.equal(waferStep(order, 5, 'ArrowUp'), 0)
    assert.equal(waferStep(order, 35, 'ArrowDown'), 41)
    assert.equal(waferStep(order, 41, 'ArrowRight'), 41)
  })
  it('ignores other keys and an empty wafer', () => {
    assert.equal(waferStep(order, 3, 'Enter'), null)
    assert.equal(waferStep([], 0, 'ArrowRight'), null)
  })
  it('keeps one tab stop: the focused unit when drawn, else the first cell', () => {
    assert.equal(tabStop(order, 17), 17)
    assert.equal(tabStop(order, 400), 0)
    assert.equal(tabStop([], 0), null)
  })
})

describe('selection', () => {
  it('a docked unit layer and a full-screen unit selection mark the cell; other kinds do not', () => {
    const docked = viewOf(translationInput(), { layer: 'unit:92' }).view
    assert.equal(selectedUnit(docked), 92)
    assert.equal(followedUnit(docked), null, 'a docked layer leaves the tab stop where it was (mockup open())')
    const full = viewOf(translationInput(undefined, true), { sel: 'unit:93' }).view
    assert.equal(selectedUnit(full), 93)
    assert.equal(followedUnit(full), 93)
    const mod = viewOf(translationInput(), { layer: 'mod:poly' }).view
    assert.equal(selectedUnit(mod), null)
    const log = viewOf(translationInput(), { layer: 'log', sel: 'unit:93' }).view
    assert.equal(log.layer?.view.kind, 'log')
    assert.equal(selectedUnit(log), 93, "a docked layer of another kind keeps the selection's mark (mockup: layer or sel)")
    const both = viewOf(translationInput(), { layer: 'unit:92', sel: 'unit:93' }).view
    assert.equal(selectedUnit(both), 92, 'a unit layer comes first')
  })
  it('the evidence id is the contract id, else the unit index', () => {
    assert.equal(evidenceId({ unitId: 'poly::clip_ring', index: 92 }), 'poly::clip_ring')
    assert.equal(evidenceId({ unitId: null, index: 7 }), '7')
  })
})

describe('wafer row comparator', () => {
  it("compares only the names of the row's own units", () => {
    const a = { 1: 'x', 50: 'far' }
    assert.ok(sameNamesInRange(a, { 1: 'x', 50: 'changed' }, 0, 10))
    assert.ok(!sameNamesInRange(a, { 1: 'y', 50: 'far' }, 0, 10))
    assert.ok(!sameNamesInRange(a, { 1: 'x', 2: 'new', 50: 'far' }, 0, 10))
    assert.ok(!sameNamesInRange({ 1: 'x', 2: 'gone' }, { 1: 'x' }, 0, 10))
    assert.ok(sameNamesInRange(a, a, 0, 100))
  })
})

describe('index tier line (B.3, F.2 L5 "tier shown")', () => {
  const tier = 'Parser (tree-sitter)'
  const tiered = { tier: 2 as const, label: tier }
  it('shows before the plan and with the plan written until the run is approved', () => {
    assert.equal(indexTierLine({ planned: false, beforeApproval: null, indexTier: tier }), 'Index: Parser (tree-sitter)')
    assert.equal(indexTierLine({ planned: true, beforeApproval: CAMPAIGN.beforeApproval, indexTier: tier }), 'Index: Parser (tree-sitter)')
  })
  it('names nothing once approved or without a recorded tier', () => {
    assert.equal(indexTierLine({ planned: true, beforeApproval: null, indexTier: tier }), null)
    assert.equal(indexTierLine({ planned: false, beforeApproval: null, indexTier: null }), null)
    assert.equal(indexTierLine({ planned: true, beforeApproval: CAMPAIGN.beforeApproval, indexTier: null }), null)
  })
  it("follows the model's approval through the view", () => {
    const design = viewOf(translationInput(c => { c.stage = 'design'; c.index_tier = tiered })).view.campaign!
    assert.ok(design.planned)
    assert.equal(indexTierLine(design), 'Index: Parser (tree-sitter)')
    const running = viewOf(translationInput(c => { c.stage = 'running'; c.index_tier = tiered })).view.campaign!
    assert.equal(indexTierLine(running), null)
  })
})

describe('cells', () => {
  it('reads unit characters, unknown ones as queued', () => {
    assert.equal(cellState('v'), 'verified'); assert.equal(cellState('p'), 'parked'); assert.equal(cellState('?'), 'queued')
  })
  it('names a unit by its known name, else by module and number', () => {
    assert.equal(cellName({ 92: 'poly::clip_ring' }, 'poly', 92), 'poly::clip_ring')
    assert.equal(cellName({}, 'poly', 70), CAMPAIGN.unnamed('poly', 71))
  })
})

describe('unsafe budget meter (8.1 item 5)', () => {
  it('one segment per block, used ones on', () => {
    assert.deepEqual(budgetCells(8, 2), [true, true, false, false, false, false, false, false])
    assert.deepEqual(budgetCells(0, 0), [])
    assert.equal(budgetCells(4, 9).filter(Boolean).length, 4, 'used is clamped to the budget')
  })
  it('to scale above 40 blocks, a used block never rounds to nothing', () => {
    const c = budgetCells(1000, 1)
    assert.equal(c.length, BUDGET_SEGMENTS_MAX); assert.equal(c.filter(Boolean).length, 1)
    assert.equal(budgetCells(100, 50).filter(Boolean).length, 20)
  })
})

describe('module lane cells (the wafer roving pattern over one module)', () => {
  it('left and right move one cell, up and down 20, clamped to the module range', () => {
    assert.equal(rangeStep(30, 41, 30, 'ArrowRight'), 31)
    assert.equal(rangeStep(30, 41, 30, 'ArrowLeft'), 30)
    assert.equal(rangeStep(30, 41, 35, 'ArrowDown'), 55)
    assert.equal(rangeStep(30, 41, 65, 'ArrowDown'), 70)
    assert.equal(rangeStep(30, 41, 45, 'ArrowUp'), 30)
    assert.equal(rangeStep(30, 41, 70, 'ArrowRight'), 70)
  })
  it('ignores other keys and an empty lane; a focus outside the range counts from the first cell', () => {
    assert.equal(rangeStep(30, 41, 31, 'Enter'), null)
    assert.equal(rangeStep(30, 0, 30, 'ArrowRight'), null)
    assert.equal(rangeStep(30, 41, 5, 'ArrowRight'), 31)
  })
  it('one tab stop: the focused cell in range, else the first; none without cells', () => {
    assert.equal(rangeStop(30, 41, 40), 40)
    assert.equal(rangeStop(30, 41, 71), 30)
    assert.equal(rangeStop(30, 41, 2), 30)
    assert.equal(rangeStop(30, 0, 30), null)
  })
})

describe('unit view evidence (8.5)', () => {
  const base = { agent: 'Translator', model: null, lintTool: 'Clippy' }
  it("names no level without a record: never inferred from the unit's state", () => {
    assert.equal(CAMPAIGN.evidenceUnread, 'not read yet')
    const states: UnitState[] = ['parked', 'verified', 'integrated', 'reviewing', 'captured', 'compiling', 'queued', 'failed']
    for (const state of states) {
      const f = unitFacts({ ...base, state }, null)
      assert.equal(f.heading, 'Evidence: not read yet', state)
      assert.equal(f.level, CAMPAIGN.evidenceUnread, state)
    }
  })
  it("the level is the record's own, only from a record of the unit's current state", () => {
    const tests = unitFacts({ ...base, state: 'verified' }, evidence({ state: 'verified', level: 'tests-only', golden: { matched: 0, total: 0 }, mismatches: [] }))
    assert.equal(tests.heading, 'Evidence: tests only', 'a JS to TS unit verified by its test suite is never called differential')
    assert.equal(unitFacts({ ...base, state: 'reviewing' }, evidence({ state: 'reviewing', level: 'static' })).heading, 'Evidence: static')
    assert.equal(unitFacts({ ...base, state: 'parked' }, evidence({ state: 'parked', level: 'parked' })).heading, 'Evidence: parked')
    const old = evidence({ state: 'verified', level: 'differential+fuzz', golden: { matched: 406, total: 406 }, mismatches: [], fuzz_seconds: 60 })
    const back = unitFacts({ ...base, state: 'failed' }, old)
    assert.equal(back.heading, 'Evidence: not read yet', 'a verified unit that failed again never shows its old level')
    assert.equal(back.facts[0]!.value, '406 of 406 match', 'the rows still hold the last record (they never blank)')
  })
  it('keeps its nine rows before the record arrives: settled words, the rest a dash', () => {
    const q = unitFacts({ ...base, state: 'queued' }, null)
    assert.deepEqual(q.facts.map(f => f.label), ['Golden pairs', 'Fuzz parity', 'Coverage', 'Lint', 'Unsafe', 'Attempts', 'Agent', 'Model', 'Target'])
    assert.equal(q.heading, 'Evidence: not read yet')
    assert.deepEqual(q.facts.map(f => f.value), ['Not compared yet', 'Not run yet', 'Not measured yet', 'Not run yet', '–', '–', 'Translator', '–', '–'])
    const v = unitFacts({ ...base, state: 'verified', agent: null }, null)
    assert.equal(v.heading, 'Evidence: not read yet')
    assert.deepEqual(v.facts.map(f => f.value).slice(0, 4), ['–', '–', '–', '–'])
    assert.equal(v.facts[6]!.value, 'None right now')
  })
  it('fills from the record: golden pairs, fuzz, coverage, lint, unsafe, attempts, model, target', () => {
    const f = unitFacts({ ...base, state: 'failed' }, evidence())
    assert.equal(f.heading, 'Evidence: static')
    const by = Object.fromEntries(f.facts.map(x => [x.key, x]))
    assert.equal(by.golden!.value, '214 of 217 match'); assert.equal(by.golden!.tone, 'bad')
    assert.equal(by.fuzz!.value, 'Not run yet'); assert.equal(by.coverage!.value, 'Not measured yet'); assert.equal(by.lint!.value, 'Not run yet')
    assert.equal(by.unsafe!.value, 'None'); assert.equal(by.attempts!.value, '2, 2 repair rounds')
    assert.equal(by.model!.value, 'model-label-1'); assert.ok(by.model!.code)
    assert.equal(by.target!.path, 'src/poly/clip_ring.rs')
    const d = unitFacts({ ...base, state: 'verified', model: 'session-model' }, evidence({ state: 'verified', level: 'differential+fuzz', golden: { matched: 406, total: 406 }, fuzz_seconds: 60, coverage_src: 92.4, unsafe: { blocks: 1, justified: 1 }, attempts: 1, compile_rounds: 1 }))
    const dy = Object.fromEntries(d.facts.map(x => [x.key, x]))
    assert.equal(d.heading, 'Evidence: differential and fuzz')
    assert.equal(dy.golden!.value, '406 of 406 match'); assert.equal(dy.golden!.tone, null)
    assert.equal(dy.fuzz!.value, '60 s, 0 differences')
    assert.equal(dy.coverage!.value, '92% of the source unit')
    assert.equal(dy.lint!.value, 'Clippy clean')
    assert.equal(dy.unsafe!.value, '1 block, justified')
    assert.equal(dy.attempts!.value, '1, 1 repair round')
    assert.equal(dy.model!.value, 'session-model', 'the session model label wins (FINAL-DESIGN 5.8)')
  })
  it('says that the evidence could not be read when the read for the current state failed', () => {
    assert.equal(CAMPAIGN.evidenceFailed, 'could not be read')
    assert.equal(unitFacts({ ...base, state: 'verified' }, null, true).heading, 'Evidence: could not be read')
    assert.equal(unitFacts({ ...base, state: 'verified' }, null, true).facts.length, 9, 'the provisional rows stay')
    const old = evidence({ state: 'failed', level: 'static' })
    const stale = unitFacts({ ...base, state: 'verified' }, old, true)
    assert.equal(stale.heading, 'Evidence: could not be read', 'a record of an earlier state names no level')
    assert.equal(stale.facts[0]!.value, '214 of 217 match', 'and its rows stay')
    assert.equal(unitFacts({ ...base, state: 'failed' }, old, true).heading, 'Evidence: static', 'a record of the current state wins over a failed read')
    assert.equal(unitFacts({ ...base, state: 'verified' }, null).heading, 'Evidence: not read yet')
  })
  it('names the fuzz time, lint warnings and the null check when the record carries it', () => {
    const ev = evidence({ state: 'verified', level: 'differential+fuzz', fuzz_seconds: 60, lint_warnings: 2 })
    const f = unitFacts({ ...base, state: 'verified' }, ev)
    assert.equal(f.facts[1]!.value, '60 s, 0 differences')
    assert.equal(unitFacts({ ...base, state: 'verified' }, evidence({ state: 'verified', level: 'differential', fuzz_seconds: 60 })).facts[1]!.value, '60 s', 'no difference count below the fuzz level')
    assert.equal(f.facts[3]!.value, '2 warnings')
    assert.equal(f.facts.length, 9, 'no null check in the record: no row for it')
    for (const [word, value] of [['ran', 'yes'], ['could-not-tell', 'could not tell'], ['skipped', 'not run']] as const) {
      const n = unitFacts({ ...base, state: 'verified' }, { ...ev, null_check: word })
      assert.equal(n.facts.length, 10)
      assert.deepEqual([n.facts[0]!.key, n.facts[1]!.key, n.facts[2]!.key], ['golden', 'nullCheck', 'fuzz'])
      assert.equal(n.facts[1]!.label, 'Target harness shown to run the translated code'); assert.equal(n.facts[1]!.value, value)
    }
    assert.equal(unitFacts({ ...base, state: 'verified' }, { ...ev, null_check: 'maybe' } as unknown as typeof ev).facts.length, 9, 'an unknown word draws nothing')
    assert.equal(unitFacts({ ...base, lintTool: null, state: 'integrated' }, evidence({ level: 'differential+fuzz' })).facts[3]!.value, 'Lint clean')
  })
  it("reads unmeasured lint and unsafe figures as not run and not measured, never clean or none", () => {
    const ev = evidence({ state: 'verified', level: 'differential+fuzz', golden: { matched: 406, total: 406 }, mismatches: [], fuzz_seconds: 60, coverage_src: 92.4, lint_warnings: null, unsafe: null, attempts: 1, compile_rounds: 1 })
    const done = unitFacts({ ...base, state: 'verified' }, ev)
    const by = Object.fromEntries(done.facts.map(x => [x.key, x]))
    assert.equal(by.lint!.value, 'Not run yet', 'a done unit with no lint run is never "Clippy clean"')
    assert.equal(by.unsafe!.value, 'Not measured yet', 'an unmeasured unit is never "None"')
    assert.equal(done.heading, 'Evidence: differential and fuzz')
    assert.equal(by.golden!.value, '406 of 406 match')
    assert.equal(by.fuzz!.value, '60 s, 0 differences')
    assert.equal(by.coverage!.value, '92% of the source unit')
    assert.equal(by.attempts!.value, '1, 1 repair round')
    assert.equal(by.agent!.value, 'Translator')
    assert.equal(by.model!.value, 'model-label-1')
    assert.equal(by.target!.path, 'src/poly/clip_ring.rs')
    const busy = unitFacts({ ...base, state: 'reviewing' }, ev)
    const bb = Object.fromEntries(busy.facts.map(x => [x.key, x]))
    assert.equal(busy.heading, 'Evidence: not read yet', 'a record of another state names no level')
    assert.equal(bb.lint!.value, 'Not run yet')
    assert.equal(bb.unsafe!.value, 'Not measured yet')
    assert.equal(bb.golden!.value, '406 of 406 match')
    assert.equal(bb.target!.path, 'src/poly/clip_ring.rs')
  })
})

describe('module unit list (mockup detailHTML mod)', () => {
  const modSel = (v: ReturnType<typeof viewOf>['view']): Extract<SelectionView, { kind: 'mod' }> => {
    const s = v.layer?.view
    assert.ok(s && s.kind === 'mod', 'a module layer')
    return s
  }
  it('lists every unit of the module in plan order, active rows as the model built them', () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:poly' })
    const sel = modSel(view)
    assert.equal(moduleIdOf(sel), 'poly')
    const { rows, complete } = moduleRows(sel)
    assert.ok(complete)
    assert.equal(rows, sel.units, 'the model rows as they are')
    assert.equal(rows.length, 41)
    assert.deepEqual(rows.map(r => r.index), Array.from({ length: 41 }, (_, i) => 62 + i))
    assert.equal(rows[30]!.name, 'poly::clip_ring', 'the active row in its place')
    assert.equal(rows[0]!.sentence, 'Verified')
    assert.equal(rows[40]!.state, 'queued')
    assert.equal(rows[40]!.name, CAMPAIGN.unnamed('poly', 103))
  })
  it('a parked unit carries its reason', () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:simplify' })
    const { rows } = moduleRows(modSel(view))
    const p = rows.find(r => r.index === 168)!
    assert.equal(p.state, 'parked'); assert.equal(p.sentence, 'Recursion depth differs on 3 inputs'); assert.equal(p.name, 'simplify::douglas_peucker_rec')
  })
  it('above 600 units (cells grouped): still every unit of the module, complete', () => {
    const { view } = viewOf(bigInput(1800), { layer: 'modlist:poly' })
    const sel = modSel(view)
    assert.ok(sel.detail.grouped, 'the lane cells are grouped')
    const { rows, complete } = moduleRows(sel)
    assert.ok(complete)
    assert.equal(rows, sel.units)
    assert.equal(rows.length, sel.stats.total)
    assert.deepEqual(rows.map(r => r.index), Array.from({ length: sel.stats.total }, (_, i) => sel.detail.offset + i))
    assert.equal(rows.filter(r => r.state === 'compiling').length, 3)
  })
  it('unit string withheld (above 2,000 units, counts only): only the active and parked units, incomplete', () => {
    const poly = modSel(viewOf(bigInput(2400), { layer: 'modlist:poly' }).view)
    const p = moduleRows(poly)
    assert.ok(!p.complete)
    assert.equal(p.rows, poly.units)
    assert.deepEqual(p.rows.map(r => r.state), ['compiling', 'compiling', 'compiling', 'failed'], 'the units in flight of poly')
    assert.ok(p.rows.length < poly.stats.total)
    const simplify = modSel(viewOf(bigInput(2400), { layer: 'modlist:simplify' }).view)
    const s2 = moduleRows(simplify)
    assert.ok(!s2.complete)
    assert.deepEqual(s2.rows.map(r => [r.state, r.name]), [['parked', 'simplify::unit_0']], 'the parked unit of simplify')
  })
})
