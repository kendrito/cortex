/**
 * `summary.json` (B.5): totals by state, percent verified by units and by lines, and the ETA as a
 * moving average of minutes per verified unit times the units still to verify. Rewritten after
 * each ledger event; cheap to read. Skeleton units are counted separately from body units.
 */

import type { CampaignTotals, UnitState } from '../contract/campaign.js'
import { UNIT_STATES } from '../contract/campaign.js'
import type { EvidenceRecord } from './evidence.js'
import type { Fold } from './ledger.js'
import type { PlanDraft } from './plan.js'

export interface CampaignSummary {
  v: 1
  at: string
  totals: CampaignTotals
  byState: Record<UnitState, number>
  units: { total: number; verified: number; percent: number }
  lines: { total: number; verified: number; percent: number }
  skeletons: { total: number; done: number }
  eta_minutes: number | null
  coverage_mean: number | null
  unsafe: { blocks: number; justified: number }
}

/** Moving average of the gaps between the last `window` verifications, times the remaining units. */
export function etaMinutes(verifications: readonly string[], remaining: number, window = 10): number | null {
  if (remaining <= 0) return 0
  const times = verifications.map(t => Date.parse(t)).filter(t => Number.isFinite(t)).sort((a, b) => a - b).slice(-(window + 1))
  if (times.length < 2) return null
  const span = times[times.length - 1]! - times[0]!
  const perUnit = span / (times.length - 1) / 60_000
  return Math.max(1, Math.ceil(perUnit * remaining))
}

export function totalsOf(byState: Readonly<Record<UnitState, number>>): CampaignTotals {
  return {
    queued: byState.queued, captured: byState.captured,
    in_progress: byState.translating + byState.compiling + byState.equivalence + byState.reviewing,
    verified: byState.verified, integrated: byState.integrated, parked: byState.parked, failed: byState.failed, stale: byState.stale,
  }
}

export function buildSummary(plan: PlanDraft, fold: Fold, evidence: ReadonlyMap<string, EvidenceRecord>, at: string): CampaignSummary {
  const byState = Object.fromEntries(UNIT_STATES.map(s => [s, 0])) as Record<UnitState, number>
  let linesTotal = 0
  let linesVerified = 0
  let skeletons = 0
  let skeletonsDone = 0
  let covWeighted = 0
  let covLines = 0
  let blocks = 0
  let justified = 0
  for (const unit of plan.units) {
    const state = fold.units.get(unit.id)?.state ?? 'queued'
    if (unit.kind === 'skeleton') { skeletons++; if (state === 'verified' || state === 'integrated') skeletonsDone++; continue }
    byState[state]++
    linesTotal += unit.lines
    const done = state === 'verified' || state === 'integrated'
    if (done) linesVerified += unit.lines
    const record = evidence.get(unit.id)
    if (record !== undefined) {
      if (record.coverageSrc !== null) { covWeighted += record.coverageSrc * Math.max(1, unit.lines); covLines += Math.max(1, unit.lines) }
      if (done && record.unsafe !== null) { blocks += record.unsafe.blocks; justified += record.unsafe.justified }
    }
  }
  const total = plan.units.filter(u => u.kind === 'body').length
  const verified = byState.verified + byState.integrated
  const remaining = total - verified - byState.parked
  const pct = (a: number, b: number): number => (b === 0 ? 0 : Math.round((a / b) * 1000) / 10)
  return {
    v: 1, at, totals: totalsOf(byState), byState,
    units: { total, verified, percent: pct(verified, total) },
    lines: { total: linesTotal, verified: linesVerified, percent: pct(linesVerified, linesTotal) },
    skeletons: { total: skeletons, done: skeletonsDone },
    eta_minutes: etaMinutes(fold.verifications, remaining),
    coverage_mean: covLines === 0 ? null : Math.round(covWeighted / covLines),
    unsafe: { blocks, justified },
  }
}
