/**
 * The accuracy harness of B.3 (A07 acceptance): the measured C++ thresholds on json11 (tier 2:
 * definitions 0.98 / 0.98, call edges recall 0.90 and precision 0.80, 100 % complete unit ranges),
 * and the recorded numbers for Rust and TypeScript (definitions not below 0.95). The numbers are
 * printed so the runner can copy them into its report.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { THRESHOLDS, meetsThresholds, scoreIndex } from '../../src/campaign/accuracy.js'
import type { AccuracyReport, TruthFile } from '../../src/campaign/accuracy.js'
import { buildIndex, verifyRanges } from '../../src/campaign/indexer/ladder.js'
import { openTreeSitter } from '../../src/campaign/indexer/treesitter.js'
import { TS_API_LABEL } from '../../src/campaign/types.js'
import { readCorpus, readJson } from './helpers.js'

const show = (name: string, r: AccuracyReport): string =>
  `${name}: definitions recall ${r.definitions.recall.toFixed(3)} precision ${r.definitions.precision.toFixed(3)} (${r.definitions.tp}/${r.definitions.tp + r.definitions.fn}, ${r.definitions.fp} extra); ` +
  `call edges recall ${r.edges.recall.toFixed(3)} precision ${r.edges.precision.toFixed(3)} (${r.edges.tp}/${r.edges.tp + r.edges.fn}, ${r.edges.fp} extra); ` +
  `complete ranges ${r.ranges.complete}/${r.ranges.checked}`
const detail = (r: AccuracyReport): string => JSON.stringify({ missedDefs: r.definitions.missed, extraDefs: r.definitions.extra, missedEdges: r.edges.missed, extraEdges: r.edges.extra, incomplete: r.ranges.incomplete }, null, 1)

test('C++ (json11) on tree-sitter meets the tier 2 thresholds', { timeout: 120_000 }, async () => {
  const truth = readJson<TruthFile>('cpp', 'json11.truth.json')
  const files = readCorpus(truth.root, truth.files)
  assert.equal(files.length, 3)
  const ts = await openTreeSitter()
  const index = await buildIndex(files, { treeSitter: ts, typescript: null })
  assert.ok(index.tiers.every(t => t.tier === 2), `tier 2 for every C++ file: ${JSON.stringify(index.tiers)}`)
  const ranges = await verifyRanges(index, files, ts)
  const report = scoreIndex(index, truth, ranges)
  console.log(`[accuracy] ${show('C++ json11 tier 2', report)}`)
  const verdict = meetsThresholds(report, THRESHOLDS.tier2)
  assert.ok(verdict.ok, `${verdict.failures.join('; ')}\n${detail(report)}`)
  assert.equal(report.ranges.checked, index.definitions.length, 'every definition range was checked')
})

test('C++ (json11) on the outline scanner: numbers recorded (tier 4 is not shipped for C++ while the grammars are bundled)', async () => {
  const truth = readJson<TruthFile>('cpp', 'json11.truth.json')
  const files = readCorpus(truth.root, truth.files)
  const index = await buildIndex(files, { treeSitter: null, typescript: null })
  assert.ok(index.tiers.every(t => t.tier === 4))
  const report = scoreIndex(index, truth)
  console.log(`[accuracy] ${show('C++ json11 tier 4 (outline)', report)}`)
  assert.ok(report.definitions.tp > 0)
})

test('Rust (geo) on tree-sitter: numbers recorded, definitions at least 0.95', { timeout: 60_000 }, async () => {
  const truth = readJson<TruthFile>('rust', 'geo.truth.json')
  const files = readCorpus(truth.root, truth.files)
  const ts = await openTreeSitter()
  const index = await buildIndex(files, { treeSitter: ts, typescript: null })
  assert.ok(index.tiers.every(t => t.tier === 2))
  const ranges = await verifyRanges(index, files, ts)
  const report = scoreIndex(index, truth, ranges)
  console.log(`[accuracy] ${show('Rust geo tier 2', report)}`)
  const verdict = meetsThresholds(report, THRESHOLDS.definitionsOnly)
  assert.ok(verdict.ok, `${verdict.failures.join('; ')}\n${detail(report)}`)
  assert.equal(report.ranges.share, 1, detail(report))
})

test('TypeScript (shop) on the compiler API: numbers recorded, definitions at least 0.95; the outline scanner recorded too', async () => {
  const truth = readJson<TruthFile>('ts', 'shop.truth.json')
  const files = readCorpus(truth.root, truth.files)
  const index = await buildIndex(files, { treeSitter: null, typescript: 'auto' })
  assert.ok(index.tiers.every(t => t.label === TS_API_LABEL), `TypeScript compiler API in use: ${JSON.stringify(index.tiers)}`)
  const report = scoreIndex(index, truth)
  console.log(`[accuracy] ${show('TypeScript shop (compiler API)', report)}`)
  const verdict = meetsThresholds(report, THRESHOLDS.definitionsOnly)
  assert.ok(verdict.ok, `${verdict.failures.join('; ')}\n${detail(report)}`)
  const outline = await buildIndex(files, { treeSitter: null, typescript: null })
  const outlineReport = scoreIndex(outline, truth)
  console.log(`[accuracy] ${show('TypeScript shop (outline)', outlineReport)}`)
  assert.ok(outlineReport.definitions.tp > 0)
})
