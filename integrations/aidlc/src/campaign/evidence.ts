/**
 * Per-unit equivalence evidence (B.5, B.6). The level is computed from what was actually run,
 * never claimed: `differential+fuzz` needs every golden pair matched and a fuzz run with no
 * difference; `differential` every golden pair matched; `tests-only` passing carried or generated
 * tests and none failing; otherwise `static`; a parked unit is `parked`. The adapter's own
 * ceiling (a missing source toolchain means no captures) applies through the same rules, since
 * nothing captured means no golden pairs. G-VAL's thresholds are checked against levels.
 */

import type { EvidenceLevel, UnitState } from '../contract/campaign.js'
import { EVIDENCE_LEVELS } from '../contract/campaign.js'
import type { UnitEvidence } from '../contract/pane.js'
import { clip as clipText } from '../snapshot/text.js'
import type { AdapterId } from './types.js'

/**
 * What the null check of a unit's golden harness showed (the target harness is run before the unit
 * is translated and must NOT match then): `ran` it ran and did not match, so the harness is shown to
 * run the translated code; `could-not-tell` it ran but the run proved nothing (the toolchain or the
 * harness failed for its own reasons); `skipped` it was not run for this unit.
 */
export type NullCheck = 'ran' | 'could-not-tell' | 'skipped'
export const NULL_CHECKS: readonly NullCheck[] = ['ran', 'could-not-tell', 'skipped']

/**
 * The payload of the unit route: the contract shape, whose optional `null_check` is the null check
 * of the unit (absent: not recorded for this unit). `toUnitEvidence` adds it when asked
 * (`{ nullCheck: true }`), which the host route does.
 */
export type UnitEvidencePayload = UnitEvidence

export interface EvidenceRecord {
  v: 1
  unit: string; name: string; module: string
  tests: { carried: number; generated: number; passed: number; failed: number }
  golden: { matched: number; total: number }
  fuzz: { seconds: number; runs: number; differences: number }
  coverageSrc: number | null                 // 0..100
  mismatches: { input: string; expected: string; got: string }[]
  compileRounds: number
  /** `warnings` null: no lint run covered this unit yet (never 0 for "not measured"; the tool name cannot mark it, `refactor:in-place` has none). */
  lint: { tool: string | null; warnings: number | null }
  /** null: the unit's static check has not run yet. */
  unsafe: { blocks: number; justified: number } | null
  attempts: number
  /** Absent: not recorded (a record written before the field existed, or a pair without a golden harness). */
  nullCheck?: NullCheck
  model: string | null; tokens: number; durationMs: number
  sourceHash: string | null; sourceFiles: string[]; targetFiles: string[]
  network: { registry: string; command: string; at: string }[]
  at: string | null
}

/** A fresh record. `nullCheck` is left out (unknown) unless the caller has one. */
export function emptyEvidence(unit: string, name: string, module: string, nullCheck?: NullCheck): EvidenceRecord {
  return {
    v: 1, unit, name, module, tests: { carried: 0, generated: 0, passed: 0, failed: 0 }, golden: { matched: 0, total: 0 },
    fuzz: { seconds: 0, runs: 0, differences: 0 }, coverageSrc: null, mismatches: [], compileRounds: 0, lint: { tool: null, warnings: null },
    unsafe: null, attempts: 0, model: null, tokens: 0, durationMs: 0, sourceHash: null, sourceFiles: [], targetFiles: [], network: [], at: null,
    ...(nullCheck !== undefined ? { nullCheck } : {}),
  }
}

/** The strongest level the record supports. */
export function evidenceLevel(record: EvidenceRecord, state: UnitState): EvidenceLevel {
  if (state === 'parked') return 'parked'
  const goldenOk = record.golden.total > 0 && record.golden.matched === record.golden.total && record.mismatches.length === 0
  if (goldenOk && record.fuzz.seconds > 0 && record.fuzz.runs > 0 && record.fuzz.differences === 0) return 'differential+fuzz'
  if (goldenOk) return 'differential'
  if (record.tests.carried + record.tests.generated > 0 && record.tests.passed > 0 && record.tests.failed === 0) return 'tests-only'
  return 'static'
}

/** Level order: lower index is stronger. */
export function atLeast(level: EvidenceLevel, floor: EvidenceLevel): boolean {
  return EVIDENCE_LEVELS.indexOf(level) <= EVIDENCE_LEVELS.indexOf(floor)
}

export interface GvalThresholds { share: number; floor: EvidenceLevel; unjustifiedUnsafe: number; lintWarnings: number }
export const DEFAULT_GVAL: GvalThresholds = { share: 0.95, floor: 'differential', unjustifiedUnsafe: 0, lintWarnings: 0 }

/**
 * The default thresholds of a pair. The test-suite pairs (`js->ts`, `refactor:in-place`) have no
 * golden capture by design (B.6: "existing tests unchanged"), so their strongest reachable level
 * is `tests-only` and that is their floor; every other pair keeps B.6's `differential`.
 */
export function gvalFor(adapter: AdapterId): GvalThresholds {
  return adapter === 'js->ts' || adapter === 'refactor:in-place' ? { ...DEFAULT_GVAL, floor: 'tests-only' } : { ...DEFAULT_GVAL }
}

/** G-VAL against levels (B.6): share of units at the floor or better, unjustified unsafe, lint. */
export function gvalCheck(units: readonly { state: UnitState; record: EvidenceRecord | null }[], t: GvalThresholds = DEFAULT_GVAL): { pass: boolean; findings: string[]; share: number } {
  const findings: string[] = []
  const total = units.length
  const strong = units.filter(u => u.record !== null && (u.state === 'verified' || u.state === 'integrated') && atLeast(evidenceLevel(u.record, u.state), t.floor)).length
  const share = total === 0 ? 0 : strong / total
  if (share + 1e-9 < t.share) findings.push(`${strong} of ${total} units have ${t.floor} evidence or better (${Math.round(share * 100)} %), below ${Math.round(t.share * 100)} %`)
  // not measured (null) counts as 0 for the thresholds only; the figures shown keep null
  const unjustified = units.reduce((s, u) => s + (u.record === null || u.record.unsafe === null ? 0 : Math.max(0, u.record.unsafe.blocks - u.record.unsafe.justified)), 0)
  if (unjustified > t.unjustifiedUnsafe) findings.push(`${unjustified} unsafe ${unjustified === 1 ? 'block has' : 'blocks have'} no justification`)
  const lint = units.reduce((s, u) => s + (u.record?.lint.warnings ?? 0), 0)
  if (lint > t.lintWarnings) findings.push(`${lint} lint ${lint === 1 ? 'warning' : 'warnings'}`)
  return { pass: findings.length === 0, findings, share }
}

/** The lazy route payload (`GET /api/aidlc/campaign/unit`). `options.nullCheck`: also send `null_check` (see `UnitEvidencePayload`). */
export function toUnitEvidence(record: EvidenceRecord, state: UnitState, options: { nullCheck?: boolean } = {}): UnitEvidencePayload {
  const clip = (s: string, n = 400): string => clipText(s, n)
  const whole = (n: number): number => Math.max(0, Math.round(n))
  return {
    v: 1, id: record.unit, name: clip(record.name, 200), module: record.module, state, level: evidenceLevel(record, state),
    tests: { carried: whole(record.tests.carried), generated: whole(record.tests.generated), passed: whole(record.tests.passed), failed: whole(record.tests.failed) },
    golden: { matched: whole(record.golden.matched), total: whole(record.golden.total) }, coverage_src: record.coverageSrc, fuzz_seconds: whole(record.fuzz.seconds),
    mismatches: record.mismatches.slice(0, 50).map(m => ({ input: clip(m.input), expected: clip(m.expected), got: clip(m.got) })),
    compile_rounds: whole(record.compileRounds), lint_warnings: record.lint.warnings === null ? null : whole(record.lint.warnings),
    unsafe: record.unsafe === null ? null : { blocks: whole(record.unsafe.blocks), justified: whole(record.unsafe.justified) },
    attempts: whole(record.attempts), model: record.model === null ? null : clip(record.model, 200), tokens: whole(record.tokens), duration_ms: whole(record.durationMs),
    source_hash: record.sourceHash === null ? null : record.sourceHash.slice(0, 128),
    source_files: record.sourceFiles.slice(0, 200), target_files: record.targetFiles.slice(0, 200),
    network: record.network.slice(0, 200).map(n => ({ registry: clip(n.registry, 200), command: clip(n.command), at: n.at })), as_of: record.at,
    ...(options.nullCheck === true && record.nullCheck !== undefined && NULL_CHECKS.includes(record.nullCheck) ? { null_check: record.nullCheck } : {}),
  }
}

/** Read a stored record defensively (a corrupt file is treated as no evidence). */
export function readEvidence(raw: unknown): EvidenceRecord | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Partial<EvidenceRecord>
  if (r.v !== 1 || typeof r.unit !== 'string' || typeof r.name !== 'string' || typeof r.module !== 'string') return null
  const base = emptyEvidence(r.unit, r.name, r.module)
  const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d)
  const lintTool = typeof r.lint?.tool === 'string' ? r.lint.tool : null
  const rawWarnings = r.lint?.warnings
  // null or missing stays null; so does the old empty default `{ tool: null, warnings: 0 }` (written
  // before "not measured" existed, when no lint had run); a value that is not a count reads as null
  const lintWarnings = typeof rawWarnings !== 'number' || !Number.isFinite(rawWarnings) || rawWarnings < 0 || (lintTool === null && rawWarnings === 0) ? null : rawWarnings
  return {
    ...base,
    tests: { carried: num(r.tests?.carried), generated: num(r.tests?.generated), passed: num(r.tests?.passed), failed: num(r.tests?.failed) },
    golden: { matched: num(r.golden?.matched), total: num(r.golden?.total) },
    fuzz: { seconds: num(r.fuzz?.seconds), runs: num(r.fuzz?.runs), differences: num(r.fuzz?.differences) },
    coverageSrc: typeof r.coverageSrc === 'number' ? Math.min(100, num(r.coverageSrc)) : null,
    mismatches: Array.isArray(r.mismatches) ? r.mismatches.filter(m => typeof m?.input === 'string' && typeof m?.expected === 'string' && typeof m?.got === 'string') : [],
    compileRounds: num(r.compileRounds), lint: { tool: lintTool, warnings: lintWarnings },
    unsafe: r.unsafe === null || typeof r.unsafe !== 'object' ? null : { blocks: num(r.unsafe.blocks), justified: num(r.unsafe.justified) }, attempts: num(r.attempts),
    model: typeof r.model === 'string' ? r.model : null, tokens: num(r.tokens), durationMs: num(r.durationMs),
    sourceHash: typeof r.sourceHash === 'string' ? r.sourceHash : null,
    sourceFiles: Array.isArray(r.sourceFiles) ? r.sourceFiles.filter((s): s is string => typeof s === 'string') : [],
    targetFiles: Array.isArray(r.targetFiles) ? r.targetFiles.filter((s): s is string => typeof s === 'string') : [],
    network: Array.isArray(r.network) ? r.network.filter(n => typeof n?.registry === 'string' && typeof n?.command === 'string' && typeof n?.at === 'string') : [],
    at: typeof r.at === 'string' ? r.at : null,
    // anything but one of the three words reads as absent (unknown), never as a guess
    ...(typeof r.nullCheck === 'string' && (NULL_CHECKS as readonly string[]).includes(r.nullCheck) ? { nullCheck: r.nullCheck as NullCheck } : {}),
  }
}
