process.env.TZ = 'UTC'
/**
 * The activity list of a first snapshot taken mid-campaign (notes/A03.md round 32, live scenario L5:
 * the page loaded again read "Recent: Nothing yet." beside an approved design and 14 parked units):
 * the approved campaign design and the units parked so far are worded once, kept, and never doubled.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, CampaignParked, PaneInput } from '../../src/contract/index.js'
import { EMPTY_LOG_KEEP, LOG, buildLog, derive, deriveLog } from '../../src/pane/model/index.js'
import { AT, generalSnapshot, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { treeFor } from './tree.js'

const NOW = Date.parse(AT)
const iso = (ms: number) => new Date(ms).toISOString()
const input = (snap: AidlcSnapshot): PaneInput => ({ ...paneInput(snap, false), tree: treeFor(snap) })
const texts = (snap: AidlcSnapshot): string[] => buildLog(snap, []).map(e => e.text)
const unit = (n: number): CampaignParked => ({ id: `geo::u${String(n)}`, index: n, name: `geo::u${String(n)}`, module: 'geo', reason: 'Recursion depth differs on 3 inputs', bridge: null })
const APPROVED = LOG.campaignDesignApproved(false)
const FOUND = ['14 units parked so far', 'Campaign design approved earlier']

/** The L5 picture: a run with an approved design and 14 parked units, nothing else to word. */
function loadedAgain(): AidlcSnapshot {
  const s = translationSnapshot()
  s.team.history = []
  s.team.edges = []
  s.tasks = []
  s.campaign!.parked = Array.from({ length: 14 }, (_, i) => unit(i))
  s.campaign!.totals = { ...s.campaign!.totals, parked: 14 }
  return s
}

test('first load mid-campaign: the approved design and the parked units are worded, never an empty list', () => {
  const s = loadedAgain()
  const log = buildLog(s, [])
  assert.deepEqual(log.map(e => e.text), FOUND)
  assert.deepEqual(log.map(e => e.kind), ['gate', 'you'])
  assert.deepEqual(log.map(e => e.at), [Date.parse(s.at), Date.parse(s.at)], 'both stand at the time of the snapshot')
  const all = derive(input(s), {}, NOW).view.log.map(e => e.text)
  for (const line of FOUND) assert.ok(all.includes(line), line)
})

test('first load: the copy agrees in number and takes the larger of the list and the total', () => {
  assert.equal(LOG.unitsParkedSoFar(1), '1 unit parked so far')
  assert.equal(LOG.unitsParkedSoFar(1200), '1,200 units parked so far')
  const s = loadedAgain()
  s.campaign!.parked = [unit(0)]
  s.campaign!.totals = { ...s.campaign!.totals, parked: 1 }
  assert.ok(texts(s).includes('1 unit parked so far'))
  s.campaign!.totals = { ...s.campaign!.totals, parked: 620 }   // the list is capped, the total is not
  assert.ok(texts(s).includes('620 units parked so far'))
  s.campaign!.parked = []
  s.campaign!.totals = { ...s.campaign!.totals, parked: 0 }
  assert.ok(!texts(s).some(t => /parked/u.test(t)), 'no line for no parked unit')
})

test('first load: the design line needs a stage that proves the approval', () => {
  const stage = (st: NonNullable<AidlcSnapshot['campaign']>['stage'], zero = false): string[] => {
    const s = loadedAgain()
    s.campaign!.stage = st
    if (zero) {
      s.campaign!.parked = []
      s.campaign!.totals = { queued: 12, captured: 0, in_progress: 0, verified: 0, integrated: 0, parked: 0, failed: 0, stale: 0 }
    }
    return texts(s)
  }
  for (const st of ['running', 'integrating', 'done'] as const) assert.ok(stage(st, true).includes(APPROVED), st)
  for (const st of ['inventory', 'design'] as const) assert.ok(!stage(st, true).includes(APPROVED), st)
  for (const st of ['paused', 'cancelled'] as const) {
    assert.ok(!stage(st, true).includes(APPROVED), `${st} with no unit touched proves nothing`)
    assert.ok(stage(st).includes(APPROVED), `${st} with units past the queue`)
  }
})

test('first load: the approval time is used when the block carries one', () => {
  const s = loadedAgain()
  const at = Date.parse(s.at) - 3_600_000
  Object.assign(s.campaign!, { design_approved_at: iso(at) })
  const log = buildLog(s, [])
  assert.deepEqual(log.map(e => e.text), ['14 units parked so far', 'Campaign design approved'])
  assert.equal(log[1]!.at, at)
})

test('first load: the lines are kept, made once, and a unit parked later gets its own line above them', () => {
  const s = loadedAgain()
  const a = deriveLog(s, [], EMPTY_LOG_KEEP)
  const again = deriveLog(s, [], a.keep)
  assert.deepEqual(again.log, a.log, 'the same snapshot again gives the same list')
  const next = structuredClone(s)
  next.rev += 1
  next.at = iso(Date.parse(s.at) + 5000)
  next.campaign!.parked = [...next.campaign!.parked, unit(99)]
  next.campaign!.totals = { ...next.campaign!.totals, parked: 15 }
  const b = deriveLog(next, [], a.keep)
  assert.deepEqual(b.log.map(e => e.text), ['geo::u99 parked', ...FOUND])
  assert.equal(b.log[1], a.log[0], 'the kept line keeps its words and time')
})

test('first load: a campaign block that arrives after the first snapshot is still a first load', () => {
  const full = loadedAgain()
  const bare = structuredClone(full)
  bare.campaign = null
  const a = deriveLog(bare, [], EMPTY_LOG_KEEP)
  assert.deepEqual(a.log, [])
  assert.equal(a.keep.parked, null)
  const b = deriveLog(full, [], a.keep)
  assert.deepEqual(b.log.map(e => e.text), FOUND)
})

test('first load: a campaign watched from the design stage on and a general run get no such lines', () => {
  const s = loadedAgain()
  s.campaign!.stage = 'design'
  s.campaign!.parked = []
  s.campaign!.totals = { ...s.campaign!.totals, parked: 0 }
  assert.ok(!texts(s).includes(APPROVED))
  assert.ok(!texts(generalSnapshot()).some(t => /approved earlier|parked so far/u.test(t)))
  // watched from the design stage on: the approval is worded by the mockup line, never the "earlier" one
  const running: AidlcSnapshot = { ...s, at: iso(Date.parse(s.at) + 5000), rev: s.rev + 1, campaign: { ...s.campaign!, stage: 'running' } }
  const run = deriveLog(running, [], deriveLog(s, [], EMPTY_LOG_KEEP).keep)
  assert.ok(!run.log.some(e => e.text === APPROVED))
})
