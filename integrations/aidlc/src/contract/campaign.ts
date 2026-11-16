/**
 * The campaign block of the snapshot (FINAL-DESIGN 12.2), built from the campaign ledger summary
 * and the folded unit log, and the patch that edits it. Above UNIT_STRING_MAX units the host sends
 * counts by state per module instead of the unit string, and the wafer draws grouped cells.
 */

import type { Iso } from './snapshot.js'

/** Unit states in pipeline order (the mockup's names; B.2's `verified-eq` is `reviewing` here). */
export const UNIT_STATES = ['queued', 'captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified', 'integrated', 'parked', 'failed', 'stale'] as const
export type UnitState = (typeof UNIT_STATES)[number]

/** One character per unit state in the compact unit string. */
export const UNIT_CHARS: Readonly<Record<UnitState, string>> = {
  queued: 'q', captured: 'c', translating: 't', compiling: 'm', equivalence: 'e', reviewing: 'r',
  verified: 'v', integrated: 'i', parked: 'p', failed: 'f', stale: 's',
}
export const UNIT_OF_CHAR: Readonly<Record<string, UnitState>> = Object.fromEntries(
  UNIT_STATES.map(state => [UNIT_CHARS[state], state]),
)

/** Above this many units the host sends per-module counts (`units: null`). */
export const UNIT_STRING_MAX = 2000

export type CampaignStage = 'inventory' | 'design' | 'running' | 'integrating' | 'done' | 'cancelled' | 'paused'
export const CAMPAIGN_STAGES: readonly CampaignStage[] = ['inventory', 'design', 'running', 'integrating', 'done', 'cancelled', 'paused']

/** One step of the five-step unit track: Captured, Compiles, Equivalent, Reviewed, Integrated. */
export type StepStatus = 'pending' | 'running' | 'pass' | 'fail' | 'waiting'
export const STEP_STATUSES: readonly StepStatus[] = ['pending', 'running', 'pass', 'fail', 'waiting']

/** Evidence levels, strongest first (B.6). */
export type EvidenceLevel = 'differential+fuzz' | 'differential' | 'tests-only' | 'static' | 'parked'
export const EVIDENCE_LEVELS: readonly EvidenceLevel[] = ['differential+fuzz', 'differential', 'tests-only', 'static', 'parked']

export interface CampaignModule {
  id: string; name: string; order: number
  total: number; verified: number; parked: number; in_flight: number
  counts: Partial<Record<UnitState, number>>             // always sent; the only per-unit data above UNIT_STRING_MAX
}
export interface CampaignActive {
  id: string; index: number; name: string; module: string
  step: UnitState                                        // the unit's current state
  state_by_step: [StepStatus, StepStatus, StepStatus, StepStatus, StepStatus]
  agent: string | null; attempt: number; round: number | null; pairs: number | null; message: string | null
}
export interface CampaignParked { id: string; index: number; name: string; module: string; reason: string; bridge: string | null }
export interface CampaignEvidence {
  golden: { matched: number; total: number }
  mismatches: { unit: string; summary: string }[]
  fuzz_seconds: number; coverage_src: number | null; tests_carried: number
  /** `warnings`: the lint warnings over the measured units; null until the engine measured lint once (shown as "not measured yet", never 0). */
  lint: { tool: string | null; warnings: number | null }
}
export interface CampaignTotals { queued: number; captured: number; in_progress: number; verified: number; integrated: number; parked: number; failed: number; stale: number }

export interface Campaign {
  id: string
  stage: CampaignStage
  pair: { from: string; to: string }
  files: number
  loc: { total: number; verified: number }
  eta_minutes: number | null
  totals: CampaignTotals
  modules: CampaignModule[]
  units: string | null                                   // one UNIT_CHARS character per unit in plan order; null above UNIT_STRING_MAX
  unit_index: { module: string; count: number }[]        // run lengths of `units` by module, in plan order
  active: CampaignActive[]
  parked: CampaignParked[]
  evidence: CampaignEvidence
  /**
   * `budget` is the limit per unit. `used`: null until the engine measured unsafe blocks once ("not measured
   * yet", never 0). `worst`: the highest count in one unit; `over`: how many units are over the limit; both
   * optional, absent or null = not known (the pane then draws no meter and no "over the limit" figure).
   */
  unsafe: { budget: number; used: number | null; justified: number; worst?: number | null; over?: number | null }
  repair_rounds?: number | null                          // the repair round limit per unit; absent or null: not known, not drawn
  index_tier: { tier: 1 | 2 | 3 | 4; label: string } | null
  live_verified: boolean                                 // false: the pane writes "<pair> full loop not live-verified" (campaign/live-label.ts)
  as_of: Iso | null
}

/** Caps of the campaign block. */
export const CAMPAIGN_CAPS = { modules: 500, active: 64, parked: 500, mismatches: 50, runs: 2000 } as const

/** One run-length edit of the unit string: `n` units from `at` become state character `c`. */
export interface UnitRun { at: number; n: number; c: string }

export interface CampaignPatch {
  replace?: Campaign                                     // whole block (first appearance, or a rebuild)
  set?: Partial<Pick<Campaign, 'id' | 'stage' | 'pair' | 'files' | 'loc' | 'eta_minutes' | 'totals' | 'evidence' | 'unsafe' | 'repair_rounds' | 'index_tier' | 'live_verified' | 'as_of' | 'unit_index'>>
  modules?: { order?: string[]; upsert?: CampaignModule[]; remove?: string[] }
  units?: { length: number; runs: UnitRun[] } | { full: string | null }
  active?: CampaignActive[]                              // whole list (small)
  parked?: { upsert?: CampaignParked[]; remove?: string[] }
}
