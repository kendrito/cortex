/**
 * Indexer accuracy, measured against a hand-labelled corpus (B.3, A07 acceptance). A truth file
 * lists every function-level definition (name, file, line range) and every direct call edge; the
 * harness matches the index against it and reports recall and precision for both, plus the share
 * of emitted ranges that parse on their own. A tier below its threshold is not shipped for that
 * language: `tierAccepted` says so, and the campaign stops at inventory with the reason.
 */

import type { RangeCheck } from './indexer/ladder.js'
import type { IndexTier, Lang, SymbolIndex } from './types.js'

export interface TruthDefinition { key: string; name: string; file: string; start: number; end: number }
export interface TruthFile {
  v: 1
  corpus: string
  root: string                      // relative to test/fixtures/corpus
  files: string[]                   // relative to root
  rules: string[]
  definitions: TruthDefinition[]
  edges: [string, string][]         // [caller key, callee key]; key = `${file}:${start}`
}

export interface Score { tp: number; fp: number; fn: number; recall: number; precision: number }
export interface AccuracyReport {
  definitions: Score & { missed: string[]; extra: string[] }
  edges: Score & { missed: string[]; extra: string[] }
  ranges: { checked: number; complete: number; share: number; incomplete: string[] }
}

const score = (tp: number, fp: number, fn: number): Score => ({
  tp, fp, fn, recall: tp + fn === 0 ? 1 : tp / (tp + fn), precision: tp + fp === 0 ? 1 : tp / (tp + fp),
})

/** Match an index (paths relative to the corpus root) against the truth. */
export function scoreIndex(index: SymbolIndex, truth: TruthFile, ranges: readonly RangeCheck[] = []): AccuracyReport {
  const inCorpus = new Set(truth.files)
  const emitted = index.definitions.filter(d => inCorpus.has(d.file))
  const truthByPlace = new Map(truth.definitions.map(t => [`${t.file}:${t.start}:${t.end}:${t.name}`, t]))
  const keyOf = new Map<string, string>() // def id -> truth key
  const matchedTruth = new Set<string>()
  const extra: string[] = []
  for (const def of emitted) {
    const t = truthByPlace.get(`${def.file}:${def.start}:${def.end}:${def.name}`)
    if (t !== undefined && !matchedTruth.has(t.key)) { keyOf.set(def.id, t.key); matchedTruth.add(t.key) }
    else extra.push(`${def.file}:${def.start}-${def.end} ${def.name}`)
  }
  const missed = truth.definitions.filter(t => !matchedTruth.has(t.key)).map(t => `${t.key}-${t.end} ${t.name}`)
  const truthEdges = new Set(truth.edges.map(([a, b]) => `${a}->${b}`))
  const emittedEdges = new Set<string>()
  const extraEdges: string[] = []
  for (const edge of index.edges) {
    const a = keyOf.get(edge.from)
    const b = keyOf.get(edge.to)
    const fromIn = emitted.some(d => d.id === edge.from)
    if (!fromIn) continue
    const key = `${a ?? edge.from}->${b ?? edge.to}`
    if (emittedEdges.has(key)) continue
    emittedEdges.add(key)
    if (!truthEdges.has(key)) extraEdges.push(key)
  }
  let edgeTp = 0
  for (const key of emittedEdges) if (truthEdges.has(key)) edgeTp++
  const missedEdges = [...truthEdges].filter(k => !emittedEdges.has(k))
  const checked = ranges.filter(r => keyOf.has(r.id) || emitted.some(d => d.id === r.id))
  const complete = checked.filter(r => r.complete).length
  return {
    definitions: { ...score(matchedTruth.size, extra.length, missed.length), missed: missed.slice(0, 60), extra: extra.slice(0, 60) },
    edges: { ...score(edgeTp, emittedEdges.size - edgeTp, missedEdges.length), missed: missedEdges.slice(0, 80), extra: extraEdges.slice(0, 80) },
    ranges: { checked: checked.length, complete, share: checked.length === 0 ? 1 : complete / checked.length, incomplete: checked.filter(r => !r.complete).map(r => `${r.id}: ${r.reason ?? ''}`).slice(0, 40) },
  }
}

export interface Thresholds { defRecall: number; defPrecision: number; edgeRecall: number; edgePrecision: number; ranges: number }

/** B.3 thresholds. */
export const THRESHOLDS = {
  tier2: { defRecall: 0.98, defPrecision: 0.98, edgeRecall: 0.9, edgePrecision: 0.8, ranges: 1 },
  tier4Cpp: { defRecall: 0.9, defPrecision: 0, edgeRecall: 0.8, edgePrecision: 0, ranges: 1 },
  definitionsOnly: { defRecall: 0.95, defPrecision: 0.95, edgeRecall: 0, edgePrecision: 0, ranges: 0 },
} as const satisfies Record<string, Thresholds>

export function meetsThresholds(report: AccuracyReport, t: Thresholds): { ok: boolean; failures: string[] } {
  const failures: string[] = []
  const check = (name: string, value: number, min: number): void => { if (value + 1e-9 < min) failures.push(`${name} ${value.toFixed(3)} is below ${min}`) }
  check('definition recall', report.definitions.recall, t.defRecall)
  check('definition precision', report.definitions.precision, t.defPrecision)
  check('call-edge recall', report.edges.recall, t.edgeRecall)
  check('call-edge precision', report.edges.precision, t.edgePrecision)
  check('complete ranges', report.ranges.share, t.ranges)
  return { ok: failures.length === 0, failures }
}

/**
 * Which tiers ship per language, from the build's measurements (the accuracy suites must pass for
 * a `true` here to stay true). Tier 4 for C and C++ was not measured because the grammars are
 * bundled (owner decision 6), so a C or C++ campaign whose parser cannot load stops at inventory.
 * Tiers 1 and 3 are proven against a fake server and recorded output only (F.5 6a).
 */
export const TIER_ACCEPTANCE: Readonly<Record<Lang, Partial<Record<IndexTier, boolean>>>> = {
  cpp: { 1: true, 2: true, 3: false, 4: false },
  c: { 1: true, 2: true, 3: false, 4: false },
  rust: { 1: true, 2: true, 3: false, 4: false },
  typescript: { 1: true, 4: true },
  javascript: { 1: true, 4: true },
  python: { 1: true, 3: true, 4: true },
  go: { 1: true, 3: true, 4: true },
}

/** Whether a campaign may plan units on this tier for this language, and the sentence when not. */
export function tierAccepted(lang: Lang, tier: IndexTier): { ok: true } | { ok: false; reason: string } {
  if (TIER_ACCEPTANCE[lang][tier] === true) return { ok: true }
  const label = { c: 'C', cpp: 'C++', rust: 'Rust', typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python', go: 'Go' }[lang]
  return { ok: false, reason: `The ${label} index fell back to a tier that has not met its accuracy bar in this build, so the campaign stops after the inventory. Check that the bundled parser files are present.` }
}
