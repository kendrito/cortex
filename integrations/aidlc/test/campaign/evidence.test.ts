import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { validateUnitEvidence } from '../../src/contract/index.js'
import { emptyEvidence, evidenceLevel, gvalCheck, gvalFor, readEvidence, toUnitEvidence } from '../../src/campaign/evidence.js'
import type { EvidenceRecord } from '../../src/campaign/evidence.js'
import { junitFile, junitOutcome, junitXml } from '../../src/campaign/junit.js'
import { etaMinutes } from '../../src/campaign/summary.js'
import { at, packageRoot } from './helpers.js'

const rec = (patch: Partial<EvidenceRecord> = {}): EvidenceRecord => ({ ...emptyEvidence('geom::cross', 'geom::cross', 'geom'), ...patch })

test('evidence levels are computed from what ran and never overstated', () => {
  assert.equal(evidenceLevel(rec(), 'verified'), 'static')
  assert.equal(evidenceLevel(rec({ tests: { carried: 3, generated: 0, passed: 3, failed: 0 } }), 'verified'), 'tests-only')
  assert.equal(evidenceLevel(rec({ tests: { carried: 3, generated: 0, passed: 2, failed: 1 } }), 'verified'), 'static', 'a failing test proves nothing')
  assert.equal(evidenceLevel(rec({ golden: { matched: 40, total: 40 } }), 'verified'), 'differential')
  assert.equal(evidenceLevel(rec({ golden: { matched: 39, total: 40 } }), 'verified'), 'static', 'one differing pair is not differential')
  assert.equal(evidenceLevel(rec({ golden: { matched: 40, total: 40 }, mismatches: [{ input: '1', expected: '2', got: '3' }] }), 'verified'), 'static')
  assert.equal(evidenceLevel(rec({ golden: { matched: 40, total: 40 }, fuzz: { seconds: 60, runs: 26658, differences: 0 } }), 'verified'), 'differential+fuzz')
  assert.equal(evidenceLevel(rec({ golden: { matched: 40, total: 40 }, fuzz: { seconds: 60, runs: 100, differences: 1 } }), 'verified'), 'differential')
  assert.equal(evidenceLevel(rec({ golden: { matched: 40, total: 40 } }), 'parked'), 'parked')
})

test('G-VAL checks the share at differential or better, unjustified unsafe and lint', () => {
  const good = rec({ golden: { matched: 10, total: 10 } })
  const units = Array.from({ length: 20 }, () => ({ state: 'verified' as const, record: good }))
  assert.equal(gvalCheck(units).pass, true)
  const one = [...units.slice(0, 19), { state: 'parked' as const, record: good }]
  const r = gvalCheck(one)
  assert.equal(r.pass, true, '19 of 20 is exactly 95 %')
  const two = [...units.slice(0, 18), { state: 'parked' as const, record: good }, { state: 'verified' as const, record: rec() }]
  assert.equal(gvalCheck(two).pass, false)
  const unsafe = [{ state: 'verified' as const, record: rec({ golden: { matched: 1, total: 1 }, unsafe: { blocks: 2, justified: 1 } }) }]
  assert.match(gvalCheck(unsafe).findings.join(' '), /1 unsafe block has no justification/u)
  const lint = [{ state: 'verified' as const, record: rec({ golden: { matched: 1, total: 1 }, lint: { tool: 'Clippy', warnings: 2 } }) }]
  assert.match(gvalCheck(lint).findings.join(' '), /2 lint warnings/u)
})

test('the unit evidence route payload validates against the contract, with integers and caps applied', () => {
  const r = rec({
    tests: { carried: 4, generated: 2, passed: 6, failed: 0 }, golden: { matched: 406, total: 406 }, fuzz: { seconds: 60.4, runs: 26658, differences: 0 },
    coverageSrc: 53.5, compileRounds: 2, lint: { tool: 'Clippy', warnings: 0 }, model: 'route-model', tokens: 1200.7, durationMs: 81234.5,
    sourceHash: 'sha256:abc', sourceFiles: ['src/geom.cpp'], targetFiles: ['src/geom.rs'], network: [{ registry: 'index.crates.io', command: 'cargo check --locked', at: at(3) }], at: at(4),
  })
  const payload = toUnitEvidence(r, 'verified')
  const v = validateUnitEvidence(payload)
  assert.deepEqual(v.ok ? [] : v.problems, [])
  assert.equal(payload.level, 'differential+fuzz')
  assert.equal(payload.fuzz_seconds, 60)
  assert.deepEqual(readEvidence(JSON.parse(JSON.stringify(r))), r)
  assert.equal(readEvidence({ v: 2 }), null)
  assert.equal(readEvidence({ v: 1, unit: 'u', name: 'u', module: 'm', golden: { matched: -1, total: 'x' } })!.golden.total, 0)
})

test('the null check of a unit is stored, read back and sent to the unit view; unknown stays absent (H3-14)', () => {
  const empty = rec()
  assert.equal('nullCheck' in empty, false, 'not recorded: the field is absent, never a guess')
  assert.equal('null_check' in toUnitEvidence(empty, 'verified', { nullCheck: true }), false)
  assert.equal(emptyEvidence('u', 'u', 'm', 'skipped').nullCheck, 'skipped')
  for (const value of ['ran', 'could-not-tell', 'skipped'] as const) {
    const record = rec({ nullCheck: value })
    assert.deepEqual(readEvidence(JSON.parse(JSON.stringify(record))), record)
    // sent only on request: the frozen contract validator, which the pane runs, does not know the field yet
    const plain = toUnitEvidence(record, 'verified')
    assert.equal('null_check' in plain, false)
    const v = validateUnitEvidence(plain)
    assert.deepEqual(v.ok ? [] : v.problems, [], 'the default payload stays inside the contract')
    assert.equal(toUnitEvidence(record, 'verified', { nullCheck: true }).null_check, value)
  }
  // the stored reader: a record from before the field, and values that are not one of the three words
  const base = { v: 1, unit: 'u', name: 'u', module: 'm' }
  assert.equal('nullCheck' in readEvidence(base)!, false)
  for (const bad of ['yes', '', true, 1, null, ['ran']]) assert.equal('nullCheck' in readEvidence({ ...base, nullCheck: bad })!, false, `${JSON.stringify(bad)} reads as not recorded`)
  assert.equal(readEvidence({ ...base, nullCheck: 'could-not-tell' })!.nullCheck, 'could-not-tell')
})

test("lint warnings and unsafe blocks stay null until measured, and sums skip them (A01 request 23)", () => {
  const empty = rec()
  assert.deepEqual([empty.lint, empty.unsafe], [{ tool: null, warnings: null }, null], 'the empty record says not measured, never 0')
  const payload = toUnitEvidence(empty, 'verified')
  assert.deepEqual([payload.lint_warnings, payload.unsafe], [null, null])
  const v = validateUnitEvidence(payload)
  assert.deepEqual(v.ok ? [] : v.problems, [])
  const measured = toUnitEvidence(rec({ lint: { tool: 'Clippy', warnings: 0 }, unsafe: { blocks: 0, justified: 0 } }), 'verified')
  assert.deepEqual([measured.lint_warnings, measured.unsafe], [0, { blocks: 0, justified: 0 }], 'a measured zero stays 0')
  // the stored reader keeps null, reads missing as null, and the old empty default as not measured
  assert.deepEqual(readEvidence(JSON.parse(JSON.stringify(empty))), empty)
  const old = readEvidence({ v: 1, unit: 'u', name: 'u', module: 'm', lint: { tool: null, warnings: 0 }, unsafe: { blocks: 0, justified: 0 } })!
  assert.deepEqual([old.lint.warnings, old.unsafe], [null, { blocks: 0, justified: 0 }])
  const missing = readEvidence({ v: 1, unit: 'u', name: 'u', module: 'm' })!
  assert.deepEqual([missing.lint, missing.unsafe], [{ tool: null, warnings: null }, null])
  const kept = readEvidence({ v: 1, unit: 'u', name: 'u', module: 'm', lint: { tool: 'Clippy', warnings: 0 }, unsafe: { blocks: 2, justified: 1 } })!
  assert.deepEqual([kept.lint.warnings, kept.unsafe], [0, { blocks: 2, justified: 1 }])
  assert.equal(readEvidence({ v: 1, unit: 'u', name: 'u', module: 'm', lint: { tool: 'Clippy', warnings: -3 } })!.lint.warnings, null, 'not a count: not measured')
  // G-VAL counts null as 0 for its thresholds only
  const units = [
    { state: 'verified' as const, record: rec({ golden: { matched: 1, total: 1 } }) },
    { state: 'verified' as const, record: rec({ golden: { matched: 1, total: 1 }, unsafe: { blocks: 1, justified: 0 }, lint: { tool: 'Clippy', warnings: 1 } }) },
  ]
  assert.deepEqual(gvalCheck(units).findings, ['1 unsafe block has no justification', '1 lint warning'])
  assert.equal(gvalCheck([units[0]!]).pass, true, 'nothing measured fails nothing')
})

test('ETA: moving average of the gaps between verifications times what remains', () => {
  assert.equal(etaMinutes([], 10), null)
  assert.equal(etaMinutes([at(0)], 10), null)
  assert.equal(etaMinutes([at(0), at(2), at(4)], 10), 20)
  assert.equal(etaMinutes([at(0), at(2)], 0), 0)
})

test('JUnit: a testcase per unit with a verdict, tagged with the requirement, escaped; the outcome follows the evidence', () => {
  const xml = junitXml({ module: 'geom', requirement: 'REQ-201', testFile: 'tests/geom_test.rs', at: at(5), floor: 'tests-only', units: [
    { id: 'geom::cross', name: 'geom::cross', level: 'differential', timeMs: 1500, pairs: 40, tests: 3 },
    { id: 'geom::a<b>&"c"', name: 'x', level: 'tests-only', timeMs: 10, pairs: 0, tests: 1 },
  ] })
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/u)
  assert.equal((xml.match(/<testcase /gu) ?? []).length, 2)
  assert.ok(xml.includes('name="geom::a&lt;b&gt;&amp;&quot;c&quot;"'))
  assert.ok(xml.includes('<property name="requirement" value="REQ-201"/>'))
  assert.ok(!/<failure|<error|<skipped/u.test(xml), 'both units are at the tests-only floor or better')
  assert.match(xml, /<testsuite name="geom" tests="2" failures="0" errors="0" skipped="0"/u)

  // the default floor is B.6's differential: static and tests-only are skipped (never a pass), parked fails
  const mixed = junitXml({ module: 'geom', requirement: 'REQ-201', testFile: 'tests/geom_test.rs', at: at(5), units: [
    { id: 'geom::cross', name: 'geom::cross', level: 'differential', timeMs: 1500, pairs: 40, tests: 0 },
    { id: 'geom::dot', name: 'geom::dot', level: 'static', timeMs: 10, pairs: 0, tests: 0 },
    { id: 'geom::len', name: 'geom::len', level: 'tests-only', timeMs: 10, pairs: 0, tests: 5 },
    { id: 'geom::area', name: 'geom::area', level: 'parked', state: 'parked', reason: 'Recursion depth differs on 3 inputs', timeMs: 10, pairs: 12, tests: 0 },
  ] })
  assert.equal((mixed.match(/<testcase /gu) ?? []).length, 4)
  assert.equal((mixed.match(/<skipped message="evidence: static, below the differential floor"\/>/gu) ?? []).length, 1)
  assert.equal((mixed.match(/<skipped message="evidence: tests-only, below the differential floor"\/>/gu) ?? []).length, 1)
  assert.ok(mixed.includes('<failure type="parked" message="parked: Recursion depth differs on 3 inputs"/>'))
  assert.match(mixed, /<testsuites name="campaign" tests="4" failures="1" errors="0" skipped="2"/u)
  assert.match(mixed, /<testsuite name="geom" tests="4" failures="1" errors="0" skipped="2"/u)
  assert.equal(junitOutcome({ id: 'a', name: 'a', level: 'static', timeMs: 0, pairs: 0, tests: 0 }, 'static'), 'passed', 'a static floor accepts static evidence')
  assert.equal(junitOutcome({ id: 'a', name: 'a', level: 'differential', state: 'parked', timeMs: 0, pairs: 0, tests: 0 }), 'failed', 'a parked unit fails whatever evidence it had')
  assert.ok(junitXml({ module: 'geom', requirement: 'R', testFile: 't', at: at(5), units: [{ id: 'p', name: 'p', level: 'parked', timeMs: 0, pairs: 0, tests: 0 }] }).includes('message="parked: no reason recorded"'))
  assert.equal(gvalFor('js->ts').floor, 'tests-only', 'the test-suite pairs cannot capture goldens, so their floor is tests-only')
  assert.equal(gvalFor('refactor:in-place').floor, 'tests-only')
  assert.equal(gvalFor('cpp->rust').floor, 'differential')
  assert.equal(gvalFor('py->go').floor, 'differential')
  assert.equal(junitFile('geom'), 'geom.xml')
  assert.match(junitFile('geom/core'), /^geom_core~[0-9a-f]{12}\.xml$/u)
  const names = ['a/b', 'a_b', 'Geo', 'geo'].map(m => junitFile(m).toLowerCase())
  assert.equal(new Set(names).size, 4, `distinct on a case-insensitive file system: ${names.join(', ')}`)
})

/** The kit used by the real-kit check: AIDLC_KIT, the vendored copy, or the sibling kit checkout. */
function kitRoot(): string | null {
  const root = packageRoot()
  const candidates = [process.env.AIDLC_KIT, join(root, 'kit'), resolve(root, '..', '..', '..', 'aidlc')].filter((c): c is string => c !== undefined && c.length > 0)
  return candidates.find(c => existsSync(join(c, 'aidlc', 'cli', 'verifiers', 'test_results.py'))) ?? null
}
function python(): string[] | null {
  for (const cmd of [['python'], ['python3'], ['py', '-3']]) {
    const r = spawnSync(cmd[0]!, [...cmd.slice(1), '--version'], { encoding: 'utf8' })
    if (r.status === 0 && /Python 3\.(1[1-9]|[2-9]\d)/u.test(`${r.stdout}${r.stderr}`)) return cmd
  }
  return null
}

test('real kit: the kit validation-gate reader joins every testcase to its test file and reads static as skipped and parked as failed', { timeout: 60_000 }, () => {
  const kit = kitRoot()
  const py = python()
  assert.ok(kit !== null, 'an AIDLC kit is needed: set AIDLC_KIT, or vendor it (A02), or keep the sibling kit checkout')
  assert.ok(py !== null, 'Python 3.11 or newer is needed for the real-kit check')
  const dir = mkdtempSync(join(tmpdir(), 'campaign-junit-'))
  try {
    mkdirSync(join(dir, 'tests'), { recursive: true })
    writeFileSync(join(dir, 'tests', 'geom_test.rs'), '// Verifies: REQ-201\n#[test] fn cross() {}\n')
    const xmlPath = join(dir, 'geom.xml')
    writeFileSync(xmlPath, junitXml({ module: 'geom', requirement: 'REQ-201', testFile: 'tests/geom_test.rs', at: at(5), units: [
      { id: 'geom::cross', name: 'geom::cross', level: 'differential', timeMs: 1500, pairs: 40, tests: 3 },
      { id: 'geom::dot', name: 'geom::dot', level: 'differential+fuzz', timeMs: 900, pairs: 12, tests: 1 },
      { id: 'geom::len', name: 'geom::len', level: 'static', timeMs: 100, pairs: 0, tests: 0 },
      { id: 'geom::area', name: 'geom::area', level: 'parked', state: 'parked', reason: 'Needs a person', timeMs: 100, pairs: 0, tests: 0 },
    ] }))
    const script = [
      'import json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'from pathlib import Path',
      'from aidlc.cli.verifiers import test_results as t',
      'cases = t.parse(Path(sys.argv[2]))',
      'grouped = t.by_file(cases, ["tests/geom_test.rs"], Path(sys.argv[3]))',
      'print(json.dumps({"cases": len(cases), "files": {k: [c.outcome for c in v] for k, v in grouped.items()}}))',
    ].join('\n')
    const r = spawnSync(py[0]!, [...py.slice(1), '-B', '-X', 'utf8', '-c', script, kit, xmlPath, dir], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1' } })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim()) as { cases: number; files: Record<string, string[]> }
    assert.equal(out.cases, 4)
    assert.deepEqual(out.files, { 'tests/geom_test.rs': ['passed', 'passed', 'skipped', 'failed'] }, 'an all-static or half-parked campaign never reads as 100 % passing')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
