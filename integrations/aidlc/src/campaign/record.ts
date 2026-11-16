/**
 * `campaign.json` (B.5): the campaign's identity and decisions: pair, roots, behaviour policy,
 * thresholds, the detection record, the stage, the toolchain report, the index tier, the network
 * choice and whether the design was approved. Read defensively; written through the store.
 */

import type { CampaignStage } from '../contract/campaign.js'
import { CAMPAIGN_STAGES } from '../contract/campaign.js'
import type { Detect } from '../contract/snapshot.js'
import type { ToolchainReport } from './adapters/types.js'
import type { GvalThresholds } from './evidence.js'
import { gvalFor } from './evidence.js'
import type { AdapterId, BehaviourPolicy, IndexTier, InventorySummary, Lang, NetworkChoice, SymbolIndex, TierInfo } from './types.js'
import { ADAPTER_IDS } from './types.js'

export interface CampaignRecord {
  v: 1
  id: string
  adapter: AdapterId
  pair: { from: string; to: string }
  roots: string[]
  targetRoot: string
  policy: BehaviourPolicy
  unsafeBudget: number
  thresholds: GvalThresholds
  detection: Detect | null
  stage: CampaignStage
  createdAt: string
  updatedAt: string
  design: { approved: boolean; approvedAt: string | null; network: NetworkChoice; file: string | null }
  toolchain: ToolchainReport | null
  index: { tiers: TierInfo[]; primary: { tier: IndexTier; label: string } | null; summary: InventorySummary | null }
  workers: number
  plan: { units: number; modules: number; hashes: Record<string, string> } | null
}

export function newCampaignRecord(input: { id: string; adapter: AdapterId; pair: { from: string; to: string }; roots: string[]; targetRoot: string; detection: Detect | null; at: string; workers?: number; policy?: BehaviourPolicy; unsafeBudget?: number }): CampaignRecord {
  return {
    v: 1, id: input.id, adapter: input.adapter, pair: input.pair, roots: input.roots, targetRoot: input.targetRoot,
    policy: input.policy ?? 'exact', unsafeBudget: input.unsafeBudget ?? 0, thresholds: gvalFor(input.adapter), detection: input.detection,
    stage: 'inventory', createdAt: input.at, updatedAt: input.at,
    design: { approved: false, approvedAt: null, network: 'allow-listed', file: null },
    toolchain: null, index: { tiers: [], primary: null, summary: null }, workers: Math.min(8, Math.max(1, input.workers ?? 4)), plan: null,
  }
}

/** The tier the campaign's source language was indexed on. */
export function primaryTier(index: SymbolIndex, langs: readonly Lang[]): { tier: IndexTier; label: string } | null {
  const hits = index.tiers.filter(t => langs.includes(t.lang)).sort((a, b) => b.files - a.files)
  const top = hits[0]
  return top === undefined ? null : { tier: top.tier, label: top.label }
}

/** Read a stored record; null when it is not a campaign record of this version. */
export function readCampaignRecord(raw: unknown): CampaignRecord | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Partial<CampaignRecord>
  if (r.v !== 1 || typeof r.id !== 'string' || r.id.length === 0) return null
  if (typeof r.adapter !== 'string' || !ADAPTER_IDS.includes(r.adapter)) return null
  if (typeof r.stage !== 'string' || !CAMPAIGN_STAGES.includes(r.stage)) return null
  if (typeof r.pair !== 'object' || r.pair === null || typeof r.pair.from !== 'string' || typeof r.pair.to !== 'string') return null
  if (!Array.isArray(r.roots) || typeof r.targetRoot !== 'string') return null
  if (typeof r.design !== 'object' || r.design === null || typeof r.design.approved !== 'boolean') return null
  return {
    ...(r as CampaignRecord),
    policy: r.policy === 'intent' ? 'intent' : 'exact',
    unsafeBudget: typeof r.unsafeBudget === 'number' && r.unsafeBudget >= 0 ? Math.floor(r.unsafeBudget) : 0,
    thresholds: { ...gvalFor(r.adapter as AdapterId), ...(typeof r.thresholds === 'object' && r.thresholds !== null ? r.thresholds : {}) },
    design: { approved: r.design.approved, approvedAt: typeof r.design.approvedAt === 'string' ? r.design.approvedAt : null, network: r.design.network === 'offline-only' ? 'offline-only' : 'allow-listed', file: typeof r.design.file === 'string' ? r.design.file : null },
    workers: typeof r.workers === 'number' ? Math.min(8, Math.max(1, Math.floor(r.workers))) : 4,
  }
}
