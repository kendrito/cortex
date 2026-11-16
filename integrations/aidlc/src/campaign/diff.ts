/**
 * The campaign part of a snapshot patch (contract `CampaignPatch`): the smallest edit that turns
 * the block the pane holds into the new one. Scalars and small objects go in `set` only when they
 * changed; modules and parked units are upserted and removed by id (with a full order when the
 * order moved); the unit string is sent as run-length edits of the cells that changed, or whole
 * when that is smaller; the active list is sent whole when it changed. Applying the patch with the
 * contract's `applyCampaignPatch` gives back exactly the new block (tested), and untouched modules
 * and parked rows keep their identity on the reader's side.
 */

import type { Campaign, CampaignModule, CampaignParked, CampaignPatch, UnitRun } from '../contract/campaign.js'
import { CAMPAIGN_CAPS } from '../contract/campaign.js'
import { deepEqual } from './util.js'

const SETTABLE = ['id', 'stage', 'pair', 'files', 'loc', 'eta_minutes', 'totals', 'evidence', 'unsafe', 'index_tier', 'live_verified', 'as_of', 'unit_index'] as const

/** Run-length edits from `before` to `after` (same or different length). */
export function unitRuns(before: string, after: string): UnitRun[] {
  const runs: UnitRun[] = []
  let i = 0
  while (i < after.length) {
    const c = after[i]!
    if (i < before.length && before[i] === c) { i++; continue }
    let j = i + 1
    while (j < after.length && after[j] === c && !(j < before.length && before[j] === c)) j++
    runs.push({ at: i, n: j - i, c })
    i = j
  }
  return runs
}

/** The patch from `prev` to `next`; null when nothing changed. */
export function campaignPatch(prev: Campaign | null, next: Campaign): CampaignPatch | null {
  if (prev === null) return { replace: next }
  if (prev === next) return null
  const patch: CampaignPatch = {}
  const set: Record<string, unknown> = {}
  for (const key of SETTABLE) if (!deepEqual(prev[key], next[key])) set[key] = next[key]
  if (Object.keys(set).length > 0) patch.set = set as CampaignPatch['set']

  const modules = listEdit(prev.modules, next.modules, (m: CampaignModule) => m.id)
  if (modules !== null) patch.modules = modules

  if (prev.units !== next.units) {
    if (prev.units === null || next.units === null) patch.units = { full: next.units }
    else {
      const runs = unitRuns(prev.units, next.units)
      const cost = JSON.stringify(runs).length
      patch.units = runs.length > CAMPAIGN_CAPS.runs || cost >= next.units.length + 12 ? { full: next.units } : { length: next.units.length, runs }
    }
  }
  if (!deepEqual(prev.active, next.active)) patch.active = next.active

  const parked = listEdit(prev.parked, next.parked, (p: CampaignParked) => p.id)
  if (parked !== null) {
    // the contract's parked edit has no order: when a unit parks ahead of an earlier parked one
    // (parked rows follow plan order, as in the mockup), the whole block is sent instead (rare)
    if (parked.order !== undefined) return { replace: next }
    patch.parked = { ...(parked.upsert !== undefined ? { upsert: parked.upsert } : {}), ...(parked.remove !== undefined ? { remove: parked.remove } : {}) }
  }
  return Object.keys(patch).length === 0 ? null : patch
}

/** Upserts, removals and (only when needed) the full order of a keyed list. */
function listEdit<T>(before: readonly T[], after: readonly T[], keyOf: (item: T) => string): { order?: string[]; upsert?: T[]; remove?: string[] } | null {
  const old = new Map(before.map(item => [keyOf(item), item]))
  const now = new Set(after.map(keyOf))
  const remove = before.map(keyOf).filter(k => !now.has(k))
  const upsert = after.filter(item => { const prior = old.get(keyOf(item)); return prior === undefined || !deepEqual(prior, item) })
  // what the reader's list will look like after removals and appended new ids
  const kept = before.map(keyOf).filter(k => now.has(k))
  for (const item of after) if (!old.has(keyOf(item))) kept.push(keyOf(item))
  const target = after.map(keyOf)
  const orderMoved = kept.length !== target.length || kept.some((k, i) => k !== target[i])
  if (remove.length === 0 && upsert.length === 0 && !orderMoved) return null
  return {
    ...(orderMoved ? { order: target } : {}),
    ...(upsert.length > 0 ? { upsert } : {}),
    ...(remove.length > 0 ? { remove } : {}),
  }
}
