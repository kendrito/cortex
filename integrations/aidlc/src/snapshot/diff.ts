/**
 * Block diff (MASTER-PLAN A.3 "Publishing"): two bodies in, the minimal `SnapshotPatch` and the
 * changed `BodyBlock` names out, or null when nothing changed. Whole blocks are replaced through
 * `set`; tasks and requirements are diffed by id (only changed or new items are upserted, removed
 * ids listed, and a task `order` only when the order the patch would leave differs); the campaign
 * block is handed to a campaign differ (the campaign engine's patch builder) or replaced whole.
 * Applying the patch to `prev` with the contract's `applyPatch` gives a body equal to `next`,
 * except that requirements keep `prev`'s order with new ones appended (the patch has no order for
 * them); the builder publishes the applied body, so host and pane always hold the same one.
 */

import { BODY_BLOCKS } from '../contract/index.js'
import type { AidlcBody, BodyBlock, CampaignPatch, SettableBodyKey, SnapshotPatch } from '../contract/index.js'
import { deepEqual } from './text.js'

/** The campaign engine's differ: a patch from one campaign block to the next (both non-null). */
export type CampaignDiffer = (prev: NonNullable<AidlcBody['campaign']>, next: NonNullable<AidlcBody['campaign']>) => CampaignPatch

const BLOCK_OF: Readonly<Record<SettableBodyKey, BodyBlock>> = {
  workspace: 'workspace', kit: 'kit', config: 'config', now: 'now', plan: 'plan', approvals: 'approvals', health: 'health',
  tasks_omitted: 'tasks', done_count: 'tasks',
}
const SETTABLE = Object.keys(BLOCK_OF) as SettableBodyKey[]

export interface BodyDiff { patch: SnapshotPatch; blocks: BodyBlock[] }

interface ListDiff<T, K> { upsert: T[]; remove: K[]; order: K[] | null }

/** Upserts, removals and (when needed) the full order that turn `prev` into `next`. */
export function diffList<T, K>(prev: readonly T[], next: readonly T[], keyOf: (item: T) => K): ListDiff<T, K> {
  const before = new Map<K, T>()
  for (const item of prev) before.set(keyOf(item), item)
  const nextKeys = new Set(next.map(keyOf))
  const remove = prev.map(keyOf).filter(key => !nextKeys.has(key))
  const upsert: T[] = []
  const appended: K[] = []
  for (const item of next) {
    const key = keyOf(item)
    const held = before.get(key)
    if (held === undefined) appended.push(key)
    if (held === undefined || (held !== item && !deepEqual(held, item))) upsert.push(item)
  }
  // The order applyListEdit leaves: prev's surviving keys, then new keys in upsert order.
  const leaves = [...prev.map(keyOf).filter(key => nextKeys.has(key)), ...appended]
  const wanted = next.map(keyOf)
  const same = leaves.length === wanted.length && leaves.every((key, i) => key === wanted[i])
  return { upsert, remove, order: same ? null : wanted }
}

/** The patch from `prev` to `next`, or null when no block changed. `rev` and `at` come from `next`'s build. */
export function diffBodies(prev: AidlcBody, next: AidlcBody, campaignDiffer?: CampaignDiffer): BodyDiff | null {
  const blocks = new Set<BodyBlock>()
  const patch: SnapshotPatch = { v: 1, rev: prev.rev + 1, base: prev.rev, at: next.at }

  const set: Partial<Pick<AidlcBody, SettableBodyKey>> = {}
  for (const key of SETTABLE) {
    if (prev[key] === next[key] || deepEqual(prev[key], next[key])) continue
    ;(set as Record<string, unknown>)[key] = next[key]
    blocks.add(BLOCK_OF[key])
  }
  if (Object.keys(set).length > 0) patch.set = set

  if (prev.tasks !== next.tasks) {
    if (next.tasks === null) {
      patch.tasks = null
      blocks.add('tasks')
    } else if (prev.tasks === null) {
      patch.tasks = next.tasks.length === 0 ? {} : { upsert: next.tasks }
      blocks.add('tasks')
    } else {
      const edit = diffList(prev.tasks, next.tasks, task => task.id)
      if (edit.upsert.length > 0 || edit.remove.length > 0 || edit.order !== null) {
        patch.tasks = {
          ...(edit.order === null ? {} : { order: edit.order }),
          ...(edit.upsert.length === 0 ? {} : { upsert: edit.upsert }),
          ...(edit.remove.length === 0 ? {} : { remove: edit.remove }),
        }
        blocks.add('tasks')
      }
    }
  }

  if (prev.requirements !== next.requirements) {
    if (next.requirements === null) {
      patch.requirements = null
      blocks.add('requirements')
    } else if (prev.requirements === null) {
      patch.requirements = next.requirements.length === 0 ? {} : { upsert: next.requirements }
      blocks.add('requirements')
    } else {
      const edit = diffList(prev.requirements, next.requirements, req => req.id)
      if (edit.upsert.length > 0 || edit.remove.length > 0) {
        patch.requirements = {
          ...(edit.upsert.length === 0 ? {} : { upsert: edit.upsert }),
          ...(edit.remove.length === 0 ? {} : { remove: edit.remove }),
        }
        blocks.add('requirements')
      }
    }
  }

  if (prev.campaign !== next.campaign && !deepEqual(prev.campaign, next.campaign)) {
    patch.campaign = next.campaign === null ? null
      : prev.campaign === null || campaignDiffer === undefined ? { replace: next.campaign }
      : campaignDiffer(prev.campaign, next.campaign)
    blocks.add('campaign')
  }

  if (blocks.size === 0) return null
  return { patch, blocks: BODY_BLOCKS.filter(block => blocks.has(block)) }
}
