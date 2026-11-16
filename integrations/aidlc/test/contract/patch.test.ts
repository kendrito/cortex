import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PatchError, UNIT_CHARS, applyCampaignPatch, applyListEdit, applyPatch, applyResponse, validateBody, validateCampaign, validatePatch,
} from '../../src/contract/index.js'
import type { AidlcBody, AidlcSnapshot, BodyState, ResponseOutcome, SnapshotPatch } from '../../src/contract/index.js'
import { campaignBlock, generalSnapshot, task, translationSnapshot } from '../fixtures/contract/snapshots.js'

function bodyOf(snapshot: AidlcSnapshot): AidlcBody {
  const { session: _session, run: _run, detect: _detect, team: _team, ...body } = snapshot
  return body
}
const at = (n: number) => `2026-11-13T14:${String(10 + n).padStart(2, '0')}:00.000Z`
const patch = (base: number, edits: Omit<SnapshotPatch, 'v' | 'rev' | 'base' | 'at'> = {}): SnapshotPatch =>
  ({ v: 1, rev: base + 1, base, at: at(base), ...edits })
const held = (snapshot = generalSnapshot()): BodyState => ({ epoch: 'e1', rev: snapshot.rev, body: bodyOf(snapshot) })
const stateOf = (outcome: ResponseOutcome): BodyState => {
  assert.notEqual(outcome.kind, 'resync', outcome.kind === 'resync' ? outcome.reason : '')
  return (outcome as Extract<ResponseOutcome, { state: BodyState }>).state
}
const validBody = (body: AidlcBody): void => {
  const result = validateBody(body)
  assert.deepEqual(result.ok ? [] : result.problems, [])
}

test('the first fetch uses the full body; a repeat with nothing new keeps the same state', () => {
  const body = bodyOf(generalSnapshot())
  const first = applyResponse(null, { epoch: 'e1', rev: 12, full: body, patches: [] })
  assert.equal(first.kind, 'full')
  const state = stateOf(first)
  assert.equal(state.body, body)
  const again = applyResponse(state, { epoch: 'e1', rev: 12, full: null, patches: [] })
  assert.equal(again.kind, 'unchanged')
  assert.equal(stateOf(again), state)
  assert.equal(applyResponse(null, { epoch: 'e1', rev: 12, full: null, patches: [] }).kind, 'resync')
})

test('chained patches apply in order and every untouched block, task and requirement keeps its identity', () => {
  const current = held()
  const changed = task(42, { status: 'review' })
  const response = {
    epoch: 'e1', rev: 14, full: null,
    patches: [patch(12, { tasks: { upsert: [changed] }, set: { done_count: 1 } }), patch(13, { tasks: { remove: [46], order: [42, 41, 43, 44, 45] } })],
  }
  const outcome = applyResponse(current, response)
  assert.equal(outcome.kind, 'patched')
  const next = stateOf(outcome)
  assert.equal(next.rev, 14)
  const { body } = next
  assert.deepEqual(body.tasks!.map(item => item.id), [42, 41, 43, 44, 45])
  assert.equal(body.tasks![0], changed)
  assert.equal(body.tasks![1], current.body.tasks![0], 'task 41 untouched')
  for (const key of ['kit', 'config', 'plan', 'requirements', 'health', 'workspace', 'approvals', 'now'] as const) {
    assert.equal(body[key], current.body[key], `${key} keeps identity`)
  }
  assert.equal(body.done_count, 1)
  assert.equal(body.at, at(13))
  validBody(body)
})

test('a new epoch, a base mismatch or a patch that does not fit falls back to the full body, or asks for a resync', () => {
  const current = held()
  const full = { ...bodyOf(generalSnapshot()), rev: 20 }
  assert.equal(applyResponse(current, { epoch: 'e2', rev: 13, full: null, patches: [patch(12)] }).kind, 'resync')
  assert.equal(applyResponse(current, { epoch: 'e2', rev: 20, full, patches: [] }).kind, 'full')
  assert.equal(applyResponse(current, { epoch: 'e1', rev: 20, full: null, patches: [patch(19)] }).kind, 'resync')
  assert.equal(applyResponse(current, { epoch: 'e1', rev: 20, full, patches: [patch(19)] }).kind, 'full')
  const misfit = { epoch: 'e1', rev: 13, full: null, patches: [patch(12, { tasks: { remove: [999] } })] }
  const resync = applyResponse(current, misfit)
  assert.equal(resync.kind, 'resync')
  assert.match(resync.kind === 'resync' ? resync.reason : '', /cannot remove 999/)
  assert.equal(applyResponse(current, { ...misfit, rev: 13, full: { ...full, rev: 13 } }).kind, 'full')
  const stale = applyResponse({ ...current, rev: 30 }, { epoch: 'e1', rev: 20, full: null, patches: [] })
  assert.equal(stale.kind, 'unchanged', 'an older response never moves the body back')
})

test('a full body always wins, also at the same or an older revision of the same epoch (a regressed host)', () => {
  const current = held()
  const reset = { ...bodyOf(generalSnapshot()), rev: 9 }
  const older = applyResponse({ ...current, rev: 30 }, { epoch: 'e1', rev: 9, full: reset, patches: [] })
  assert.equal(older.kind, 'full', 'a reader ahead of the host takes its reset')
  assert.equal(stateOf(older).rev, 9)
  assert.equal(stateOf(older).body, reset)
  const same = { ...reset, rev: current.rev }
  const sameRev = applyResponse(current, { epoch: 'e1', rev: current.rev, full: same, patches: [] })
  assert.equal(sameRev.kind, 'full', 'the same revision under a different body is replaced')
  assert.equal(stateOf(sameRev).body, same)
  const both = applyResponse(current, { epoch: 'e1', rev: 13, full: { ...reset, rev: 13 }, patches: [patch(12)] })
  assert.equal(both.kind, 'full', 'a full body wins over patches that would fit')
  assert.equal(applyResponse(current, { epoch: 'e1', rev: current.rev - 1, full: null, patches: [] }).kind, 'unchanged')
})

test('an invalid response asks for a resync instead of throwing', () => {
  const outcome = applyResponse(held(), { epoch: 'e1', rev: 13, full: null, patches: [{ ...patch(12), rev: 15 }] })
  assert.equal(outcome.kind, 'resync')
  assert.match(outcome.kind === 'resync' ? outcome.reason : '', /^invalid response: .*rev must be base \+ 1/)
  assert.equal(applyResponse(held(), 'not json').kind, 'resync')
  const trusted = applyResponse(held(), { epoch: 'e1', rev: 13, full: null, patches: [patch(12)] }, false)
  assert.equal(trusted.kind, 'patched')
})

test('blocks can become unavailable and come back', () => {
  const current = held()
  const gone = applyPatch(current.body, patch(12, { tasks: null, requirements: null, set: { plan: null } }))
  assert.deepEqual([gone.tasks, gone.requirements, gone.plan], [null, null, null])
  const back = applyPatch(gone, patch(13, { tasks: { upsert: [task(41), task(42)] }, requirements: { upsert: current.body.requirements!.slice(0, 1) } }))
  assert.deepEqual(back.tasks!.map(item => item.id), [41, 42])
  assert.equal(back.requirements!.length, 1)
  const fewer = applyPatch(back, patch(14, { requirements: { remove: ['REQ-001'] } }))
  assert.deepEqual(fewer.requirements, [])
  assert.throws(() => applyPatch(back, patch(20)), PatchError)
})

test('list edits reuse untouched items and refuse an order that does not cover every id', () => {
  const list = [{ id: 1 }, { id: 2 }, { id: 3 }]
  assert.equal(applyListEdit(list, {}, item => item.id), list)
  const edited = applyListEdit(list, { upsert: [{ id: 4 }], remove: [2] }, item => item.id)
  assert.deepEqual(edited.map(item => item.id), [1, 3, 4])
  assert.equal(edited[0], list[0])
  assert.throws(() => applyListEdit(list, { order: [1, 2] }, item => item.id), /order must list every remaining id exactly once/)
  assert.throws(() => applyListEdit(list, { order: [1, 2, 2] }, item => item.id), PatchError)
  assert.throws(() => applyListEdit(list, { order: [1, 2, 9] }, item => item.id), PatchError)
})

test('campaign patches: replace, set, module upserts, unit run-length edits, active and parked', () => {
  const before = campaignBlock()
  assert.equal(applyCampaignPatch(before, {}), before, 'an empty patch changes nothing')
  assert.throws(() => applyCampaignPatch(null, { set: { stage: 'done' } }), /does not have/)
  const fresh = applyCampaignPatch(null, { replace: before })
  assert.equal(fresh, before)

  const v = UNIT_CHARS.verified
  const units = before.units!
  const geomVerified = units.indexOf(UNIT_CHARS.compiling)
  const next = applyCampaignPatch(before, {
    set: { stage: 'running', totals: { ...before.totals, verified: before.totals.verified + 3, in_progress: before.totals.in_progress - 3 } },
    modules: { upsert: [{ ...before.modules[2]!, verified: before.modules[2]!.verified + 3 }] },
    units: { length: units.length, runs: [{ at: geomVerified, n: 3, c: v }] },
    active: before.active.slice(0, 1),
    parked: { upsert: [{ id: 'io::mmap_reader', index: 140, name: 'io::mmap_reader', module: 'io', reason: 'Needs a package that is not available offline', bridge: null }] },
  })
  assert.equal(next.units!.slice(geomVerified, geomVerified + 3), 'vvv')
  assert.equal(next.units!.length, units.length)
  assert.equal(next.modules[0], before.modules[0], 'untouched module keeps identity')
  assert.equal(next.modules[2]!.verified, before.modules[2]!.verified + 3)
  assert.equal(next.evidence, before.evidence, 'untouched evidence keeps identity')
  assert.equal(next.active.length, 1)
  assert.deepEqual(next.parked.map(item => item.id), ['simplify::douglas_peucker_rec', 'io::mmap_reader'])
  const removed = applyCampaignPatch(next, { parked: { remove: ['io::mmap_reader'] }, modules: { remove: ['cli'], order: ['index', 'geom', 'poly', 'mesh', 'io', 'simplify'] } })
  assert.deepEqual(removed.modules.map(item => item.id), ['index', 'geom', 'poly', 'mesh', 'io', 'simplify'])
  assert.equal(removed.parked.length, 1)

  const grown = applyCampaignPatch(before, { units: { length: units.length + 2, runs: [] } })
  assert.equal(grown.units!.slice(-2), 'qq')
  const shrunk = applyCampaignPatch(before, { units: { length: 10, runs: [] } })
  assert.equal(shrunk.units, units.slice(0, 10))
  const grouped = applyCampaignPatch(before, { units: { full: null } })
  assert.equal(grouped.units, null)
  assert.throws(() => applyCampaignPatch(grouped, { units: { length: 5, runs: [{ at: 0, n: 1, c: v }] } }), /no unit string/)
  assert.equal(applyCampaignPatch(grouped, { units: { length: 3, runs: [] } }).units, 'qqq')
  assert.throws(() => applyCampaignPatch(before, { units: { length: 4, runs: [{ at: 3, n: 2, c: v }] } }), /reaches past/)
})

test('a campaign patch inside a snapshot patch, and its removal', () => {
  const current = held(translationSnapshot())
  const body = applyPatch(current.body, patch(12, { campaign: { set: { eta_minutes: 80 } } }))
  assert.equal(body.campaign!.eta_minutes, 80)
  assert.equal(body.campaign!.modules, current.body.campaign!.modules)
  validBody(body)
  assert.equal(applyPatch(body, patch(13, { campaign: null })).campaign, null)
  const noCampaign = held()
  const outcome = applyResponse(noCampaign, { epoch: 'e1', rev: 13, full: null, patches: [patch(12, { campaign: { set: { stage: 'done' } } })] })
  assert.equal(outcome.kind, 'resync')
})

test('an undefined value in set never blanks a block', () => {
  const current = held()
  const blank = patch(12, { set: { workspace: undefined, done_count: 3 } })
  assert.equal(validatePatch(blank).ok, true, 'the validator lets an undefined optional key through')
  const body = applyPatch(current.body, blank)
  assert.equal(body.workspace, current.body.workspace, 'workspace keeps its object')
  assert.ok(Object.hasOwn(body, 'workspace'))
  assert.equal(body.done_count, 3)
  validBody(body)
  const campaign = held(translationSnapshot()).body.campaign!
  const next = applyCampaignPatch(campaign, { set: { stage: undefined, eta_minutes: 80 } })
  assert.equal(next.stage, campaign.stage)
  assert.equal(next.eta_minutes, 80)
  assert.equal(validateCampaign(next).ok, true)
})
