/**
 * A09 parity round 5 fixes (A03):
 * - the plan track line through off gates after the current phase stays pending (grey), FINAL-DESIGN 5.3;
 * - the setup card body names the profile the setup will use (`ui.setupProfile`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, GateKey } from '../../src/contract/index.js'
import { derive, profileLabel } from '../../src/pane/model/index.js'
import type { PaneView } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, generalSnapshot, paneInput } from '../fixtures/contract/snapshots.js'

const NOW = Date.parse(AT)

/** Light (kit profile minimal): Intake, Design, Validation, Integration and Deploy readiness are off, no approval step. */
const OFF: readonly GateKey[] = ['intake', 'design', 'validation', 'integration', 'deployment']
function light(from: AidlcSnapshot): AidlcSnapshot {
  const snap = structuredClone(from)
  snap.config = { ...snap.config!, profile: 'minimal', design_approval: 'off', gates: snap.config!.gates.map(d => (OFF.includes(d.key) ? { ...d, state: 'off' as const } : d)) }
  for (const t of snap.tasks ?? []) t.gates = t.gates.map(g => (OFF.includes(g.key) ? { ...g, state: 'off' as const, status: 'skip' as const } : g))
  for (const k of OFF) snap.health.check.gates[k] = 'SKIP'
  return snap
}
const track = (v: PaneView) => v.track.pips.map(p => [p.key, p.state, p.connector] as const)

test('plan track: off gates after the current phase keep the pending line (Light, Implementation current)', () => {
  const v = derive(paneInput(light(generalSnapshot())), {}, NOW).view
  assert.equal(v.track.current, 3)
  assert.deepEqual(track(v), [
    ['intake', 'off', false],
    ['design', 'off', true],
    ['planning', 'pass', true],
    ['implementation', 'cur', true],
    ['validation', 'off', false],
    ['integration', 'off', false],
    ['deployment', 'off', false],
    ['audit', 'pending', false],
  ])
  // Same rule full screen.
  const full = derive(paneInput(light(generalSnapshot()), true), { paneWidth: 1440, mapBox: { w: 784, h: 779 } }, NOW).view
  assert.deepEqual(track(full), track(v))
})

test('plan track: off gates behind the current phase draw the passed line, also into the current pip', () => {
  const snap = light(generalSnapshot())
  snap.run = { ...snap.run!, phase: 'audit' }
  snap.health.check.gates.implementation = 'PASS'   // a gate behind the current phase draws passed only with its result
  const v = derive(paneInput(snap), {}, NOW).view
  assert.equal(v.track.current, 7)
  assert.deepEqual(track(v).slice(3), [
    ['implementation', 'pass', true],
    ['validation', 'off', true],
    ['integration', 'off', true],
    ['deployment', 'off', true],
    ['audit', 'cur', true],
  ])
})

test('plan track: a finished run draws every line as passed, off gates included', () => {
  const fin = light(PANE_STATES.finished())
  // The finish check passed every gate that is on (a gate without a result reads unknown, N2).
  for (const k of ['planning', 'implementation', 'audit'] as const) fin.health.check.gates[k] = 'PASS'
  const v = derive(paneInput(fin), {}, NOW).view
  const pips = v.track.pips
  assert.ok(pips.some(p => p.state === 'off'), 'the Light run has off pips')
  assert.deepEqual(pips.map(p => p.connector), pips.map((_, i) => i > 0))
})

test('plan track: a profile with every gate on is unchanged (the passed line ends at the current pip)', () => {
  const v = derive(paneInput(generalSnapshot()), {}, NOW).view
  const cur = v.track.current
  for (const p of v.track.pips.slice(cur + 1)) {
    assert.equal(p.state, 'pending')
    assert.equal(p.connector, false)
  }
  assert.equal(v.track.pips[cur]!.connector, true)
})

test('setup card: the body names the profile the setup will use', () => {
  const ns = PANE_STATES.notSetUp()
  const body = (profile: string) => `About 250 files under aidlc/ and docs/, ${profileLabel(profile)}. Everything runs on this computer.`
  // Before the settings read answers: the snapshot profile, else "standard" (mockup).
  assert.equal(derive(paneInput(ns), {}, NOW).view.stateScreen!.lines[0], body(ns.config?.profile ?? 'standard'))
  const noConfig = structuredClone(ns)
  noConfig.config = null
  assert.equal(derive(paneInput(noConfig), {}, NOW).view.stateScreen!.lines[0], body('standard'))
  // The Default for new repos (Light) and a held choice (Balanced, Strict as set up).
  assert.equal(derive(paneInput(ns), { setupProfile: 'minimal' }, NOW).view.stateScreen!.lines[0], body('minimal'))
  assert.equal(derive(paneInput(ns), { setupProfile: 'standard' }, NOW).view.stateScreen!.lines[0], body('standard'))
  // A change of the held choice changes the body on the next derive with the same snapshot.
  const first = derive(paneInput(ns), { setupProfile: 'minimal' }, NOW)
  const next = derive(paneInput(ns), { setupProfile: 'full' }, NOW, first.memo)
  assert.equal(next.view.stateScreen!.lines[0], body('full'))
  // An empty value counts as not read.
  assert.equal(derive(paneInput(noConfig), { setupProfile: '' }, NOW).view.stateScreen!.lines[0], body('standard'))
})
