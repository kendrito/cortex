/**
 * JUnit export (B.5): `junit/<module>.xml`, one testcase per body unit that reached a verdict,
 * tagged with the module's requirement id, written where the kit's `[paths].test_results` reads
 * it, so the kit's validation gate counts real evidence. The kit joins a testcase to a test file
 * by its `file` attribute (the module's target test file, which carries the `Verifies: <REQ>` tag),
 * and reads a `<failure>` or `<error>` child as failed, a `<skipped>` child as not run (never a
 * pass) and anything else as passed. So the outcome follows the evidence, never the state alone:
 * - verified or integrated at the design's floor or better: passed;
 * - verified or integrated below the floor (for example `static` only): skipped, with the level;
 * - parked: failed, with the reason (a parked unit counts against the module, it never vanishes).
 */

import type { EvidenceLevel } from '../contract/campaign.js'
import { DEFAULT_GVAL, atLeast } from './evidence.js'
import { shortHash } from './util.js'

export interface JunitUnit {
  id: string
  name: string
  level: EvidenceLevel
  timeMs: number
  pairs: number
  tests: number
  /** The unit's state; `parked` (or level `parked`) writes a failure. Default: verified. */
  state?: 'verified' | 'integrated' | 'parked'
  /** Why a parked unit was parked (the ledger note). */
  reason?: string | null
}

export type JunitOutcome = 'passed' | 'skipped' | 'failed'

const esc = (text: string): string => text
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, '')
  .replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&apos;')

/** The kit outcome of one unit against the floor. */
export function junitOutcome(unit: JunitUnit, floor: EvidenceLevel = DEFAULT_GVAL.floor): JunitOutcome {
  if (unit.state === 'parked' || unit.level === 'parked') return 'failed'
  return atLeast(unit.level, floor) ? 'passed' : 'skipped'
}

/**
 * One module's JUnit XML. `testFile` is workspace-relative with forward slashes; `requirement` is
 * the module's requirement id; `floor` is the design's G-VAL floor (`thresholds.floor`; default
 * B.6's `differential`). Verified, integrated and parked units appear; queued and in-flight units
 * do not (they have no verdict yet). An empty module still writes a valid suite with no testcases.
 */
export function junitXml(input: { module: string; requirement: string; testFile: string; units: readonly JunitUnit[]; at: string; floor?: EvidenceLevel }): string {
  const floor = input.floor ?? DEFAULT_GVAL.floor
  let failures = 0
  let skipped = 0
  const cases = input.units.map(u => {
    const time = (Math.max(0, u.timeMs) / 1000).toFixed(3)
    const outcome = junitOutcome(u, floor)
    const verdict: string[] = []
    if (outcome === 'failed') {
      failures++
      const reason = (u.reason ?? '').trim()
      verdict.push(`      <failure type="parked" message="${esc(`parked: ${reason.length > 0 ? reason.slice(0, 400) : 'no reason recorded'}`)}"/>`)
    } else if (outcome === 'skipped') {
      skipped++
      verdict.push(`      <skipped message="${esc(`evidence: ${u.level}, below the ${floor} floor`)}"/>`)
    }
    return [
      `    <testcase classname="campaign.${esc(input.module)}" name="${esc(u.id)}" file="${esc(input.testFile)}" time="${time}">`,
      '      <properties>',
      `        <property name="requirement" value="${esc(input.requirement)}"/>`,
      `        <property name="evidence" value="${esc(u.level)}"/>`,
      `        <property name="golden_pairs" value="${Math.max(0, Math.round(u.pairs))}"/>`,
      `        <property name="tests" value="${Math.max(0, Math.round(u.tests))}"/>`,
      '      </properties>',
      ...verdict,
      '    </testcase>',
    ].join('\n')
  })
  const total = (input.units.reduce((s, u) => s + Math.max(0, u.timeMs), 0) / 1000).toFixed(3)
  const counts = `tests="${input.units.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${total}"`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="campaign" ${counts}>`,
    `  <testsuite name="${esc(input.module)}" ${counts} timestamp="${esc(input.at)}">`,
    '    <properties>',
    `      <property name="requirement" value="${esc(input.requirement)}"/>`,
    `      <property name="floor" value="${esc(floor)}"/>`,
    '    </properties>',
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n')
}

/**
 * The file name of a module's report under the junit folder. A name that had to be rewritten
 * (`a/b` -> `a_b`) or that carries upper-case letters (case-insensitive file systems) gets a
 * short hash of the module id, so two modules never share a file (`a/b`, `a_b`, `Geo`, `geo`).
 */
export function junitFile(module: string): string {
  const plain = module.replace(/[^A-Za-z0-9._-]/gu, '_')
  return plain === module && !/[A-Z]/u.test(module) ? `${plain}.xml` : `${plain}~${shortHash(module)}.xml`
}
