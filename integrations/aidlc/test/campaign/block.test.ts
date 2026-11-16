/**
 * The campaign block (FINAL-DESIGN 12.2) and its patch builder: contract-valid output, counts that
 * agree with each other (11.11 self-agreement), the mockup's in-flight and step rules, the grouped
 * form above 2,000 units, and patches that rebuild the next block exactly.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UNIT_CHARS, applyCampaignPatch, validateCampaign, validateCampaignPatch } from '../../src/contract/index.js'
import type { Campaign, UnitState } from '../../src/contract/index.js'
import { buildCampaignBlock, stepStates, waferOrder } from '../../src/campaign/block.js'
import type { BlockInput } from '../../src/campaign/block.js'
import { campaignPatch, unitRuns } from '../../src/campaign/diff.js'
import { emptyEvidence } from '../../src/campaign/evidence.js'
import type { EvidenceRecord } from '../../src/campaign/evidence.js'
import { applyEvent, foldLedger } from '../../src/campaign/ledger.js'
import type { Fold } from '../../src/campaign/ledger.js'
import type { PlanDraft, PlanUnit } from '../../src/campaign/plan.js'
import { buildSummary } from '../../src/campaign/summary.js'
import { at } from './helpers.js'

/** A plan like the mockup's: seven modules, `perModule` units each. */
function mockPlan(perModule: number): PlanDraft {
  const mods = ['geom', 'index', 'poly', 'mesh', 'io', 'simplify', 'cli']
  const units: PlanUnit[] = []
  mods.forEach(m => units.push({ id: `${m}::(skeleton)`, name: `${m}::(skeleton)`, module: m, kind: 'skeleton', defs: [], files: [`src/${m}.cpp`], lines: 0, hash: `s${m}`, deps: [], order: 0, tested: false, macroHeavy: false, complexity: 0, cycle: false }))
  mods.forEach(m => { for (let i = 0; i < perModule; i++) units.push({ id: `${m}::f${i}`, name: `${m}::f${i}`, module: m, kind: 'body', defs: [`d:${m}:${i}`], files: [`src/${m}.cpp`], lines: 100 + i, hash: `h${m}${i}`, deps: [`${m}::(skeleton)`], order: 0, tested: i % 2 === 0, macroHeavy: false, complexity: 1, cycle: false }) })
  units.forEach((u, i) => { u.order = i })
  return {
    v: 1, units, waves: [{ wave: 1, modules: mods }],
    modules: mods.map((m, i) => ({ id: m, name: m, order: i, wave: 1, files: [`src/${m}.cpp`], units: units.filter(u => u.module === m).map(u => u.id), deps: [], lines: 0 })),
    stats: { definitions: units.length, units: mods.length * perModule, skeletons: mods.length, cycles: 0, oversized: 0, macroHeavy: 0, tested: 0, lines: 0, external: 0 },
  }
}

/** Walk units to target states through allowed transitions. */
function moveTo(fold: Fold, unit: string, target: UnitState, minute: number, actor = 'tr1', note: string | null = null): void {
  const paths: Record<UnitState, UnitState[]> = {
    queued: [], captured: ['captured'], translating: ['captured', 'translating'], compiling: ['captured', 'translating', 'compiling'],
    equivalence: ['captured', 'translating', 'compiling', 'equivalence'], reviewing: ['captured', 'translating', 'compiling', 'equivalence', 'reviewing'],
    verified: ['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified'], integrated: ['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified', 'integrated'],
    failed: ['captured', 'translating', 'compiling', 'equivalence', 'failed'], parked: ['captured', 'translating', 'compiling', 'equivalence', 'parked'], stale: ['captured', 'stale'],
  }
  for (const to of paths[target]) {
    const from = fold.units.get(unit)!.state
    assert.ok(applyEvent(fold, { ts: at(minute), unit, from, to, actor, attempt: 1, note: to === target ? note : null, evidenceRef: null, ...(to === 'compiling' ? { round: 2 } : {}) }), `${unit}: ${from} -> ${to}`)
  }
}

function input(plan: PlanDraft, fold: Fold, extra: Partial<BlockInput> = {}): BlockInput {
  return {
    id: 'camp-1', stage: 'running', pair: { from: 'C++', to: 'Rust' }, files: 312, plan, fold, evidence: new Map(), live: new Map(),
    unsafeBudget: 8, indexTier: { tier: 2, label: 'Parser (tree-sitter)' }, liveVerified: false, lintTool: 'Clippy', bridge: 'FFI stub', eta: 35, at: at(60), ...extra,
  }
}
const valid = (c: Campaign): void => { const v = validateCampaign(c); assert.deepEqual(v.ok ? [] : v.problems, []) }

test('the block validates, its counts agree, and in-flight follows the mockup (active steps plus a unit being captured)', () => {
  const plan = mockPlan(10)
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  moveTo(fold, 'geom::f0', 'verified', 1)
  moveTo(fold, 'geom::f1', 'integrated', 2)
  moveTo(fold, 'geom::f2', 'compiling', 3, 'tr2')
  moveTo(fold, 'geom::f3', 'failed', 4, 'v1', 'Not equivalent: input 217, expected -0.0, got 0.0')
  moveTo(fold, 'poly::f1', 'parked', 5, 'v1', 'Recursion depth differs on 3 inputs')
  moveTo(fold, 'mesh::f0', 'captured', 6)
  const evidence = new Map<string, EvidenceRecord>([
    ['geom::f0', { ...emptyEvidence('geom::f0', 'geom::f0', 'geom'), golden: { matched: 406, total: 406 }, unsafe: { blocks: 1, justified: 1 }, coverageSrc: 50, tests: { carried: 10, generated: 0, passed: 10, failed: 0 } }],
    ['mesh::f0', { ...emptyEvidence('mesh::f0', 'mesh::f0', 'mesh'), golden: { matched: 0, total: 120 } }],
  ])
  // a golden pair with its source toolchain: every unit past capture was captured
  const c = buildCampaignBlock(input(plan, fold, { evidence, live: new Map([['io::f0', 'ta1']]), captures: true }))
  valid(c)
  assert.equal(c.units!.length, 70)
  assert.equal(c.unit_index.reduce((s, r) => s + r.count, 0), 70)
  assert.deepEqual(c.unit_index.map(r => r.module), ['geom', 'index', 'poly', 'mesh', 'io', 'simplify', 'cli'])
  const t = c.totals
  assert.equal(t.queued + t.captured + t.in_progress + t.verified + t.integrated + t.parked + t.failed + t.stale, 70)
  assert.deepEqual([t.verified, t.integrated, t.in_progress, t.failed, t.parked, t.captured], [1, 1, 1, 1, 1, 1])
  const geom = c.modules.find(m => m.id === 'geom')!
  assert.deepEqual([geom.total, geom.verified, geom.in_flight], [10, 2, 2])
  assert.equal(c.modules.reduce((s, m) => s + m.total, 0), 70)
  assert.equal(c.loc.verified, 100 + 101)
  // in flight: compiling, failed, captured, plus the queued unit a worker is capturing
  assert.deepEqual(c.active.map(a => a.id), ['geom::f2', 'geom::f3', 'mesh::f0', 'io::f0'])
  const compiling = c.active.find(a => a.id === 'geom::f2')!
  assert.equal(compiling.round, 2)
  assert.equal(compiling.agent, 'tr2')
  assert.deepEqual(compiling.state_by_step, ['pass', 'running', 'pending', 'pending', 'pending'])
  assert.deepEqual(c.active.find(a => a.id === 'io::f0')!.state_by_step, ['running', 'pending', 'pending', 'pending', 'pending'])
  assert.equal(c.active.find(a => a.id === 'mesh::f0')!.pairs, 120)
  assert.equal(c.active.find(a => a.id === 'geom::f3')!.message, 'Not equivalent: input 217, expected -0.0, got 0.0')
  assert.deepEqual(c.parked.map(p => [p.id, p.reason, p.bridge]), [['poly::f1', 'Recursion depth differs on 3 inputs', 'FFI stub']])
  assert.equal(c.evidence.mismatches.length, 1)
  assert.deepEqual(c.unsafe, { budget: 8, used: 1, justified: 1 })
  assert.equal(c.evidence.golden.total, 526)
  assert.equal(c.units![c.active.find(a => a.id === 'geom::f2')!.index], UNIT_CHARS.compiling)
  assert.equal(c.live_verified, false)
  assert.equal(c.eta_minutes, 35)
})

test('carried tests is the suite size, never the suite counted once per unit', () => {
  const plan = mockPlan(10)
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  const suite = { carried: 20, generated: 0, passed: 20, failed: 0 }
  const evidence = new Map<string, EvidenceRecord>()
  for (let i = 0; i < 7; i++) {
    moveTo(fold, `geom::f${i}`, 'verified', i + 1)
    evidence.set(`geom::f${i}`, { ...emptyEvidence(`geom::f${i}`, `geom::f${i}`, 'geom'), tests: suite })
  }
  // an untested unit keeps no carried figure (the host stores it as static)
  moveTo(fold, 'geom::f7', 'verified', 9)
  evidence.set('geom::f7', emptyEvidence('geom::f7', 'geom::f7', 'geom'))
  const c = buildCampaignBlock(input(plan, fold, { evidence }))
  valid(c)
  assert.equal(c.evidence.tests_carried, 20, '20 suite tests and 7 verified units show 20, not 140')
  const measured = buildCampaignBlock(input(plan, fold, { evidence, suiteTests: 24 }))
  assert.equal(measured.evidence.tests_carried, 24, 'the campaign-level suite figure wins when the host gives it')
  assert.equal(buildCampaignBlock(input(plan, fold)).evidence.tests_carried, 0)
})

test("unsafe blocks and lint warnings read null until the engine measured them (A13 request 19)", () => {
  const plan = mockPlan(4)
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  moveTo(fold, 'geom::f0', 'verified', 1)
  const evidence = new Map<string, EvidenceRecord>([['geom::f0', { ...emptyEvidence('geom::f0', 'geom::f0', 'geom'), unsafe: { blocks: 2, justified: 1 }, lint: { tool: 'Clippy', warnings: 3 } }]])
  const before = buildCampaignBlock(input(plan, fold, { evidence, measured: { unsafe: false, lint: false } }))
  valid(before)
  assert.deepEqual([before.unsafe.used, before.evidence.lint.warnings], [null, null], "not measured yet, never 0")
  const after = buildCampaignBlock(input(plan, fold, { evidence, measured: { unsafe: true, lint: true } }))
  valid(after)
  assert.deepEqual([after.unsafe.used, after.evidence.lint.warnings], [2, 3])
  const legacy = buildCampaignBlock(input(plan, fold, { evidence }))
  assert.deepEqual([legacy.unsafe.used, legacy.evidence.lint.warnings], [2, 3], "without the flag the sums stand")
  // A01 request 23: a verified unit whose own figures are not measured (null) adds nothing to the sums
  moveTo(fold, 'geom::f1', 'verified', 2)
  evidence.set('geom::f1', emptyEvidence('geom::f1', 'geom::f1', 'geom'))
  const mixed = buildCampaignBlock(input(plan, fold, { evidence, measured: { unsafe: true, lint: true } }))
  valid(mixed)
  assert.deepEqual([mixed.unsafe.used, mixed.unsafe.justified, mixed.evidence.lint.warnings], [2, 1, 3])
  assert.deepEqual(buildSummary(plan, fold, evidence, at(9)).unsafe, { blocks: 2, justified: 1 }, "the summary skips a unit whose unsafe is null")
})

test('the five-step track follows the mockup for every state', () => {
  assert.deepEqual(stepStates('queued', false), ['pending', 'pending', 'pending', 'pending', 'pending'])
  assert.deepEqual(stepStates('equivalence', false), ['pass', 'pass', 'running', 'pending', 'pending'])
  assert.deepEqual(stepStates('failed', false), ['pass', 'pass', 'fail', 'pending', 'pending'])
  assert.deepEqual(stepStates('reviewing', false), ['pass', 'pass', 'pass', 'running', 'pending'])
  assert.deepEqual(stepStates('verified', false), ['pass', 'pass', 'pass', 'pass', 'pending'])
  assert.deepEqual(stepStates('integrated', false), ['pass', 'pass', 'pass', 'pass', 'pass'])
  assert.deepEqual(stepStates('parked', false), ['pass', 'pass', 'waiting', 'pending', 'pending'])
})

test('a step whose check did not run is never drawn passing (R2-9)', () => {
  const none = { captured: false, equivalent: false }
  assert.deepEqual(stepStates('reviewing', false, none), ['pending', 'pass', 'pending', 'running', 'pending'])
  assert.deepEqual(stepStates('integrated', false, none), ['pending', 'pass', 'pending', 'pass', 'pass'])
  assert.deepEqual(stepStates('failed', false, none), ['pending', 'pass', 'fail', 'pending', 'pending'], 'a failed check did run: it stays fail')
  assert.deepEqual(stepStates('parked', false, none), ['pending', 'pass', 'waiting', 'pending', 'pending'])
  assert.deepEqual(stepStates('equivalence', false, none), ['pending', 'pass', 'running', 'pending', 'pending'])
  assert.deepEqual(stepStates('queued', true, none), ['running', 'pending', 'pending', 'pending', 'pending'], 'only a pass is withheld; the caller decides whether a capture runs')

  const plan = mockPlan(6)
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  for (let i = 0; i < 6; i++) moveTo(fold, `geom::f${i}`, 'reviewing', i + 1)
  moveTo(fold, 'mesh::f0', 'translating', 7)
  const ev = (id: string, patch: Partial<EvidenceRecord>): [string, EvidenceRecord] => [id, { ...emptyEvidence(id, id, 'geom'), ...patch }]
  const evidence = new Map<string, EvidenceRecord>([
    ev('geom::f0', { golden: { matched: 12, total: 12 } }),                                          // differential
    ev('geom::f1', { golden: { matched: 0, total: 0 } }),                                            // static path: nothing captured or compared
    ev('geom::f2', { tests: { carried: 3, generated: 0, passed: 3, failed: 0 } }),                  // test-suite unit the tests reach
    ev('geom::f3', { tests: { carried: 0, generated: 0, passed: 0, failed: 0 } }),                  // test-suite unit no test reaches
    ev('geom::f4', { golden: { matched: 0, total: 9 } }),                                            // captured, then a static-only result
  ])
  const steps = (c: Campaign, id: string): string[] => c.active.find(a => a.id === id)!.state_by_step
  // the host says nothing about captures: the evidence decides
  const derived = buildCampaignBlock(input(plan, fold, { evidence, live: new Map([['io::f0', 'ta1']]) }))
  valid(derived)
  assert.deepEqual(steps(derived, 'geom::f0'), ['pass', 'pass', 'pass', 'running', 'pending'])
  assert.deepEqual(steps(derived, 'geom::f1'), ['pending', 'pass', 'pending', 'running', 'pending'], 'golden 0 of 0: neither Captured nor Equivalent passed')
  assert.deepEqual(steps(derived, 'geom::f2'), ['pending', 'pass', 'pass', 'running', 'pending'], 'a test-suite unit: no capture, the suite is its equivalence')
  assert.deepEqual(steps(derived, 'geom::f3'), ['pending', 'pass', 'pending', 'running', 'pending'], 'an untested test-suite unit is static: Equivalent not yet')
  assert.deepEqual(steps(derived, 'geom::f4'), ['pass', 'pass', 'pending', 'running', 'pending'])
  assert.deepEqual(steps(derived, 'geom::f5'), ['pending', 'pass', 'pending', 'running', 'pending'], 'no evidence at all claims nothing')
  assert.deepEqual(steps(derived, 'mesh::f0'), ['pending', 'running', 'pending', 'pending', 'pending'])
  assert.deepEqual(steps(derived, 'io::f0'), ['running', 'pending', 'pending', 'pending', 'pending'], 'a capture in progress is drawn running')

  // a test-suite pair (or no source toolchain): Captured never runs or passes
  const suite = buildCampaignBlock(input(plan, fold, { evidence, live: new Map([['io::f0', 'ta1']]), captures: false }))
  valid(suite)
  assert.deepEqual(steps(suite, 'geom::f0'), ['pending', 'pass', 'pass', 'running', 'pending'])
  assert.deepEqual(steps(suite, 'io::f0'), ['pending', 'pending', 'pending', 'pending', 'pending'])

  // a golden pair with its toolchain: every unit past capture was captured
  const golden = buildCampaignBlock(input(plan, fold, { evidence, captures: true }))
  assert.deepEqual(steps(golden, 'geom::f1'), ['pass', 'pass', 'pending', 'running', 'pending'])
  assert.deepEqual(steps(golden, 'mesh::f0'), ['pass', 'running', 'pending', 'pending', 'pending'])
})

test('above 2,000 units the unit string is null and per-module counts carry the wafer; the active list keeps every stage', () => {
  const plan = mockPlan(300) // 2,100 units
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  for (let i = 0; i < 80; i++) moveTo(fold, `geom::f${i}`, 'compiling', 1)
  moveTo(fold, 'cli::f299', 'reviewing', 2)
  moveTo(fold, 'cli::f298', 'failed', 3, 'v1', 'Not equivalent')
  const c = buildCampaignBlock(input(plan, fold))
  valid(c)
  assert.equal(c.units, null)
  assert.equal(c.modules.reduce((s, m) => s + m.total, 0), 2100)
  assert.equal(c.modules.find(m => m.id === 'geom')!.counts.compiling, 80)
  assert.equal(c.active.length, 64)
  assert.ok(c.active.some(a => a.step === 'reviewing') && c.active.some(a => a.step === 'failed'), 'round-robin keeps the pipeline visible')
  assert.equal(waferOrder(plan).length, 2100)
})

test('patches: first appearance replaces; later ones rebuild the next block exactly and validate', () => {
  const plan = mockPlan(12)
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  let prev: Campaign | null = null
  let held = null as Campaign | null
  const order = plan.units.filter(u => u.kind === 'body').map(u => u.id)
  const steps: [string, UnitState, string | null][] = [
    [order[0]!, 'captured', null], [order[1]!, 'compiling', null], [order[0]!, 'verified', null], [order[5]!, 'parked', 'Needs a person'],
    [order[2]!, 'failed', 'Not equivalent'], [order[1]!, 'reviewing', null], [order[3]!, 'parked', 'Earlier unit parked later'], [order[40]!, 'integrated', null],
  ]
  for (let i = 0; i <= steps.length; i++) {
    if (i > 0) {
      const [unit, state, note] = steps[i - 1]!
      const current = fold.units.get(unit)!.state
      if (current === 'captured' && state === 'compiling') { for (const to of ['translating', 'compiling'] as const) applyEvent(fold, { ts: at(i), unit, from: fold.units.get(unit)!.state, to, actor: 'tr', attempt: 1, note: null, evidenceRef: null }) }
      else if (current === 'compiling' && state === 'reviewing') { for (const to of ['equivalence', 'reviewing'] as const) applyEvent(fold, { ts: at(i), unit, from: fold.units.get(unit)!.state, to, actor: 'tr', attempt: 1, note: null, evidenceRef: null }) }
      else if (current === 'captured' && state === 'verified') { for (const to of ['translating', 'compiling', 'equivalence', 'reviewing', 'verified'] as const) applyEvent(fold, { ts: at(i), unit, from: fold.units.get(unit)!.state, to, actor: 'tr', attempt: 1, note: null, evidenceRef: null }) }
      else moveTo(fold, unit, state, i, 'tr', note)
    }
    const next = buildCampaignBlock(input(plan, fold, { at: at(100 + i) }))
    const patch = campaignPatch(prev, next)
    if (prev === null) assert.ok(patch !== null && patch.replace !== undefined)
    if (patch === null) { assert.deepEqual(prev, next); continue }
    const pv = validateCampaignPatch(patch)
    assert.deepEqual(pv.ok ? [] : pv.problems, [])
    const before: Campaign | null = held
    const after: Campaign = applyCampaignPatch(before, patch)
    assert.deepEqual(after, next, `step ${i}`)
    if (before !== null && patch.replace === undefined) {
      assert.equal(after.modules.find(m => m.id === 'cli'), before.modules.find(m => m.id === 'cli'), 'an untouched module keeps its identity')
    }
    held = after
    prev = next
  }
  assert.equal(campaignPatch(prev, prev!), null)
})

test('unit runs: only the changed cells, run-length encoded', () => {
  assert.deepEqual(unitRuns('qqqqq', 'qccqv'), [{ at: 1, n: 2, c: 'c' }, { at: 4, n: 1, c: 'v' }])
  assert.deepEqual(unitRuns('qq', 'qqvv'), [{ at: 2, n: 2, c: 'v' }])
  assert.deepEqual(unitRuns('abc', 'abc'), [])
})
