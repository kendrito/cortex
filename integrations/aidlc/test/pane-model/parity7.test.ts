/**
 * A09 parity round 7 (p7-r1): a replayed (fast-forwarded) step seats nobody on the full-screen map,
 * and the current phase pip pulses only for a check of the project gates of a run that goes on.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { derive } from '../../src/pane/model/index.js'
import type { DeriveResult, PaneUi } from '../../src/pane/model/index.js'
import { AT, generalSnapshot, paneInput } from '../fixtures/contract/snapshots.js'
import { treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULL: Partial<PaneUi> = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }
const iso = (ms: number) => new Date(ms).toISOString()
const input = (snap: AidlcSnapshot): PaneInput => ({ ...paneInput(snap, true), tree: treeFor(snap) })

/** Agent node positions of a drawn map, by key. */
function seatsOf(r: DeriveResult): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of r.view.map?.nodes ?? []) if (n.kind === 'agent') out[n.key] = `${String(n.x)},${String(n.y)}`
  return out
}

test('map seats: replayed steps seat nobody; the first drawn derive seats once, in start order', () => {
  // Step 1: an earlier agent x1 works beside station 42. Step 2: d1 joins it. Step 3: x1 is long gone.
  const s3 = generalSnapshot()
  const s2 = structuredClone(s3)
  s2.rev -= 1
  s2.team.live.unshift({ ...s2.team.live[0]!, agentId: 'x1', role: 'test-author', display: 'Test author', handoffFrom: null })
  s2.team.history.push({ agentId: 'x1', role: 'test-author', display: 'Test author', station: 'task:42', from: iso(NOW - 600_000), to: null, outcome: 'running', parent: 'root', retryOf: null })
  const s1 = structuredClone(s2)
  s1.rev -= 1
  s1.team.live = s1.team.live.filter(a => a.agentId !== 'd1')
  s1.team.history = s1.team.history.filter(h => h.agentId !== 'd1')
  s3.team.history.push({ agentId: 'x1', role: 'test-author', display: 'Test author', station: 'task:42', from: iso(NOW - 600_000), to: iso(NOW - 300_000), outcome: 'done', parent: 'root', retryOf: null })
  const run = (ui: Partial<PaneUi>): DeriveResult => {
    let r = derive(input(s1), ui, NOW - 500_000, null, { replay: true })
    assert.equal(r.view.map, null, 'a replayed step draws no map')
    r = derive(input(s2), ui, NOW - 400_000, r.memo, { replay: true })
    r = derive(input(s3), ui, NOW, r.memo, { replay: true })
    return derive(input(s3), FULL, NOW, r.memo)
  }
  const drawn = run(FULL)
  const seats = seatsOf(drawn)
  assert.ok(seats['a:d1'], 'the developer is drawn')
  assert.ok(!seats['a:x1'], 'the earlier agent is folded')
  // The same steps folded before the map was measured, then drawn: nothing but the last input seats.
  assert.deepEqual(seats, seatsOf(run({})))
  // A drawn history keeps the seat the developer took beside x1 (seat stability): another seat.
  let live = derive(input(s1), FULL, NOW - 500_000, null)
  live = derive(input(s2), FULL, NOW - 400_000, live.memo)
  live = derive(input(s3), FULL, NOW, live.memo)
  assert.notEqual(seatsOf(live)['a:d1'], seats['a:d1'], 'the scenario does tell the two orders apart')
})

test('current phase pip: checking only for a project check of a run that goes on', () => {
  const pip = (s: AidlcSnapshot) => derive(paneInput(s), {}, NOW).view.track.pips.find(p => p.isNow)!
  const noTaskGate = () => {
    const s = generalSnapshot()
    s.health.check.result = 'running'
    for (const t of s.tasks!) for (const g of t.gates) if (g.status === 'running') g.status = 'pending'
    return s
  }
  // A task gate in flight also sets the check to running: the phase is in progress, not being checked.
  const task = generalSnapshot()
  task.health.check.result = 'running'
  assert.equal(pip(task).state, 'cur')
  assert.ok(pip(task).aria.endsWith('in progress'), pip(task).aria)
  assert.equal(pip(noTaskGate()).state, 'checking')
  for (const state of ['paused', 'held'] as const) {
    const s = noTaskGate()
    s.run = { ...s.run!, state }
    assert.equal(pip(s).state, 'cur', state)
    assert.ok(!pip(s).aria.includes('being checked'), pip(s).aria)
  }
})
