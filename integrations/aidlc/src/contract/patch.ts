/**
 * Reference application of the body fetch protocol (MASTER-PLAN A.5 item 3a). A non-null full body
 * always wins: the host sends one only on a reset (first paint, a new epoch, a ring overflow, or a
 * reader ahead of the host), so it replaces the body in hand even at the same or an older revision.
 * Without one, patches are applied in order when the epoch matches and the first patch's base is
 * the revision in hand; otherwise the reader must fetch again with `since=-1`. Every block, task,
 * requirement, module and parked unit a patch does not touch keeps its object identity.
 */

import { UNIT_CHARS } from './campaign.js'
import type { Campaign, CampaignPatch } from './campaign.js'
import type { AidlcBody, SnapshotPatch, SnapshotResponse } from './records.js'
import { validateResponse } from './validate.js'

/** The body a reader holds, with the revision and host epoch it came from. */
export interface BodyState { epoch: string; rev: number; body: AidlcBody }

export type ResponseOutcome =
  | { kind: 'unchanged' | 'patched' | 'full'; state: BodyState }
  | { kind: 'resync'; reason: string }

/** A patch does not fit the body in hand. */
export class PatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PatchError'
  }
}

interface ListEdit<T, K> { order?: K[]; upsert?: T[]; remove?: K[] }

/** Apply upserts, removals and an optional full order to a keyed list, reusing untouched items. */
export function applyListEdit<T, K>(list: readonly T[], edit: ListEdit<T, K>, keyOf: (item: T) => K): T[] {
  const { order, upsert = [], remove = [] } = edit
  if (order === undefined && upsert.length === 0 && remove.length === 0) return list as T[]
  const byKey = new Map<K, T>()
  for (const item of list) byKey.set(keyOf(item), item)
  const keys = list.map(keyOf)
  for (const key of remove) {
    if (!byKey.delete(key)) throw new PatchError(`cannot remove ${String(key)}: not in the body`)
  }
  for (const item of upsert) {
    const key = keyOf(item)
    if (!byKey.has(key)) keys.push(key)
    byKey.set(key, item)
  }
  const sequence = order ?? keys.filter(key => byKey.has(key))
  if (sequence.length !== byKey.size || new Set(sequence).size !== sequence.length || !sequence.every(key => byKey.has(key))) {
    throw new PatchError('order must list every remaining id exactly once')
  }
  return sequence.map(key => byKey.get(key)!)
}

/**
 * The keys of a `set` whose value is not undefined. The validator lets an optional key through
 * when it is undefined, so a plain spread would write undefined over a required block.
 */
export function definedEntries<T extends object>(set: T): Partial<T> {
  const out: Partial<T> = {}
  for (const key of Object.keys(set) as (keyof T)[]) {
    if (set[key] !== undefined) out[key] = set[key]
  }
  return out
}

function applyUnits(units: string | null, edit: NonNullable<CampaignPatch['units']>): string | null {
  if ('full' in edit) return edit.full
  if (units === null && edit.runs.length > 0) throw new PatchError('cannot edit units: the body has no unit string')
  const queued = UNIT_CHARS.queued
  let chars = units ?? ''
  chars = chars.length >= edit.length ? chars.slice(0, edit.length) : chars + queued.repeat(edit.length - chars.length)
  if (edit.runs.length === 0) return chars
  const cells = [...chars]
  for (const run of edit.runs) {
    if (run.at + run.n > cells.length) throw new PatchError('a unit run reaches past the unit string')
    cells.fill(run.c, run.at, run.at + run.n)
  }
  return cells.join('')
}

/** Apply one campaign patch; `replace` sets the whole block first. */
export function applyCampaignPatch(campaign: Campaign | null, patch: CampaignPatch): Campaign {
  const base = patch.replace ?? campaign
  if (base === null) throw new PatchError('cannot patch a campaign the body does not have')
  let next: Campaign = patch.set === undefined ? base : { ...base, ...definedEntries(patch.set) }
  if (patch.modules !== undefined) {
    const modules = applyListEdit(next.modules, patch.modules, module => module.id)
    if (modules !== next.modules) next = { ...next, modules }
  }
  if (patch.units !== undefined) {
    const units = applyUnits(next.units, patch.units)
    if (units !== next.units) next = { ...next, units }
  }
  if (patch.active !== undefined) next = { ...next, active: patch.active }
  if (patch.parked !== undefined) {
    const parked = applyListEdit(next.parked, patch.parked, unit => unit.id)
    if (parked !== next.parked) next = { ...next, parked }
  }
  return next
}

/** Apply one patch to the body it was made against. */
export function applyPatch(body: AidlcBody, patch: SnapshotPatch): AidlcBody {
  if (patch.base !== body.rev) throw new PatchError(`patch base ${String(patch.base)} does not match body rev ${String(body.rev)}`)
  const next: AidlcBody = { ...body, ...(patch.set === undefined ? {} : definedEntries(patch.set)), rev: patch.rev, at: patch.at }
  if (patch.tasks !== undefined) next.tasks = patch.tasks === null ? null : applyListEdit(body.tasks ?? [], patch.tasks, task => task.id)
  if (patch.requirements !== undefined) {
    next.requirements = patch.requirements === null ? null : applyListEdit(body.requirements ?? [], patch.requirements, req => req.id)
  }
  if (patch.campaign !== undefined) next.campaign = patch.campaign === null ? null : applyCampaignPatch(body.campaign, patch.campaign)
  return next
}

/**
 * Apply one snapshot response to the body in hand.
 * @param current - the body in hand, or null before the first fetch.
 * @param response - the route's answer; validated first unless `validate` is false.
 * @returns the new body state (`full` whenever the response carries a full body, also at the same
 * or an older revision), or `resync` when the reader must fetch again with `since=-1`.
 */
export function applyResponse(current: BodyState | null, response: unknown, validate = true): ResponseOutcome {
  let checked: SnapshotResponse
  if (validate) {
    const result = validateResponse(response)
    if (!result.ok) return { kind: 'resync', reason: `invalid response: ${result.problems.join('; ')}` }
    checked = result.value
  } else {
    checked = response as SnapshotResponse
  }
  if (checked.full !== null) return { kind: 'full', state: { epoch: checked.epoch, rev: checked.rev, body: checked.full } }
  if (current !== null && current.epoch === checked.epoch) {
    if (checked.rev <= current.rev && checked.patches.length === 0) return { kind: 'unchanged', state: current }
    const first = checked.patches[0]
    if (first !== undefined && first.base === current.rev) {
      try {
        let body = current.body
        for (const patch of checked.patches) body = applyPatch(body, patch)
        return { kind: 'patched', state: { epoch: checked.epoch, rev: checked.rev, body } }
      } catch (error: unknown) {
        if (!(error instanceof PatchError)) throw error
        return { kind: 'resync', reason: error.message }
      }
    }
  }
  return { kind: 'resync', reason: current === null ? 'no body in hand and no full body' : 'the patches do not start at the body in hand' }
}
