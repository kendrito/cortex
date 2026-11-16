import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UNIT_STRING_MAX, validatePaneInput } from '../../src/contract/index.js'
import { chatView, mulberry, Player, SCENARIOS, START } from '../../src/pane/dev/index.js'
import type { Options, ScenarioName } from '../../src/pane/dev/index.js'
import { assertValid, inputOf, playAll, problems } from './helpers.js'

/** Every step of a live scenario yields a contract-valid PaneInput (C.1 acceptance). */
function everyStepValid(kind: 'general' | 'translation', opts: Partial<Options>, label: string): Player {
  const p = new Player(opts); p.start(kind)
  assertValid(p, `${label} start`)
  playAll(p, step => { assertValid(p, `${label} step ${String(step)}`) })
  assert.equal(p.run!.finished, true, `${label} finishes`)
  return p
}

test('general: every step validates (default, tasks=14, crowd=20, noroute, speed 4)', () => {
  everyStepValid('general', {}, 'general')
  everyStepValid('general', { tasksPad: 14 }, 'general tasks=14')
  everyStepValid('general', { crowd: 20 }, 'general crowd=20')
  everyStepValid('general', { crowd: 40, tasksPad: 14 }, 'general crowd=40 tasks=14')
  everyStepValid('general', { noRoute: true, speed: 4 }, 'general noroute speed 4')
})

/** The campaign's unit counts agree everywhere: modules, the unit list of the run, the totals and the unit index. */
function countsAgree(p: Player, label: string): number {
  const c = inputOf(p).snapshot!.campaign!
  const sum = c.modules.reduce((s, m) => s + Object.values(m.counts).reduce((a, n) => a + (n ?? 0), 0), 0)
  assert.equal(sum, p.run!.campaign!.units.length, `${label}: module counts = units of the run`)
  assert.equal(sum, Object.values(c.totals).reduce((a, n) => a + n, 0), `${label}: module counts = totals`)
  assert.equal(sum, c.unit_index.reduce((a, m) => a + m.count, 0), `${label}: module counts = unit index`)
  return sum
}

test('translation: every step validates (214 units, units=1800 grouped, units=5000 counts only)', () => {
  const def = everyStepValid('translation', {}, 'translation')
  assert.equal(countsAgree(def, 'default'), 214)
  const big = everyStepValid('translation', { units: 1800 }, 'translation units=1800')
  assert.equal(inputOf(big).snapshot!.campaign!.units!.length, 1800)
  assert.equal(countsAgree(big, 'units=1800'), 1800)
  const huge = everyStepValid('translation', { units: 5000 }, 'translation units=5000')
  const c = inputOf(huge).snapshot!.campaign!
  assert.equal(c.units, null, `above ${String(UNIT_STRING_MAX)} units only counts are sent`)
  // the mockup's buildCampaign rounds each of the 7 modules (Math.round(count0 * units / 214)), so 5000 asks give 5001 units there too
  const sum = countsAgree(huge, 'units=5000')
  assert.ok(Math.abs(sum - 5000) <= 4, `about 5000 units (7 modules of rounding), got ${String(sum)}`)
})

test('every whole-pane scenario validates and has the expected shape', () => {
  const seen: Partial<Record<ScenarioName, string>> = {}
  for (const name of SCENARIOS) {
    const p = new Player(); p.start(name)
    const input = assertValid(p, name)
    seen[name] = input.snapshot === null ? 'null' : input.snapshot.now?.kind ?? 'no card'
  }
  assert.deepEqual(seen, {
    general: 'working', translation: 'working', finished: 'done', paused: 'paused', held: 'held', question: 'question', stale: 'working',
    kit: 'problem', loading: 'null', off: 'no card', notinit: 'no card',
  })
})

test('the parity matrix steps land where the mockup has them', () => {
  const at = (kind: 'general' | 'translation', n: number, opts: Partial<Options> = {}) => { const p = new Player(opts); p.start(kind); p.fastForward(n, true); return p }
  const g10 = at('general', 10)
  assert.equal(g10.waiting, true, 'general step 10 holds at the design approval')
  assert.equal(inputOf(g10).snapshot!.now!.kind, 'approval')
  const t8 = at('translation', 8)
  assert.equal(t8.waiting, true, 'translation step 8 holds at the campaign design approval')
  for (const n of [3, 12, 24, 27, 29, 31]) assertValid(at('general', n), `general at=${String(n)}`)
  for (const n of [9, 20, 30, 35, 50, 60, 75]) assertValid(at('translation', n), `translation at=${String(n)}`)
  assert.equal(inputOf(at('translation', 3)).snapshot!.campaign!.modules.length, 0, 'units are not planned during the inventory')
  assert.equal(inputOf(at('translation', 20)).snapshot!.campaign!.stage, 'running')
})

test('request changes, the question answer and stop campaign keep the input valid', () => {
  for (const kind of ['general', 'translation'] as const) {
    const p = new Player(); p.start(kind); p.fastForward(kind === 'general' ? 10 : 8, true)
    assert.equal(p.requestChanges(''), true)
    assert.equal(p.run!.chat.at(-1)!.text, 'Please add Status lines to every design document.')
    assertValid(p, `${kind} after request changes`)
    playAll(p, step => { assertValid(p, `${kind} revised, step ${String(step)}`) })
    assert.ok(p.run!.log.some(e => e.text === 'Design approved by you'))
  }
  const q = new Player(); q.start('question')
  assert.notEqual(q.answerQuestion('Yes, exempt them'), null)
  assert.equal(inputOf(q).snapshot!.now!.title, 'Applying your answer to Task 44')
  assertValid(q, 'question answered')
  const t = new Player(); t.start('translation'); t.fastForward(20, true)
  assert.equal(t.stopCampaign(), true)
  const snap = assertValid(t, 'stopped').snapshot!
  assert.equal(snap.campaign!.stage, 'cancelled'); assert.equal(snap.detect!.stopped, true); assert.equal(snap.team.live.length, 0)
  assert.equal(snap.now!.title, 'Running the port as an ordinary task')
  assert.equal(t.halted, true)
})

test('scenarios are deterministic: the same parameters give the same snapshots', () => {
  for (const kind of ['general', 'translation'] as const) {
    const a = new Player({ crowd: 5 }); a.start(kind); a.fastForward(30, true)
    const b = new Player({ crowd: 5 }); b.start(kind); b.fastForward(30, true)
    assert.deepEqual(inputOf(a), inputOf(b), kind)
  }
  const r1 = mulberry(7); const r2 = mulberry(7)
  for (let i = 0; i < 50; i++) assert.equal(r1(), r2())
  assert.equal(mulberry(7)().toFixed(6), mulberry(7)().toFixed(6))
})

test('the run starts at the mockup clock and the fast-forward keeps simulated time', () => {
  const p = new Player(); p.start('general')
  assert.equal(p.run!.clock, START)
  p.fastForward(5)
  assert.equal(p.run!.clock, START + Math.round(1.2 * 24000) + Math.round(1.0 * 24000) + Math.round(0.8 * 24000) * 2 + Math.round(1.0 * 24000))
  assert.equal(new Date(START).getHours(), 14); assert.equal(new Date(START).getMinutes(), 2)
})

test('finished agents fold after the linger, failed ones after a minute (wall clock, speed scaled)', () => {
  const p = new Player({ speed: 2 }); p.start('general'); p.setNow(0)
  while (p.run!.agents.find(a => a.id === 'p1')?.status !== 'done') { p.setNow(p.wall + 100); p.applyStep() }
  const doneAt = p.run!.agents.find(a => a.id === 'p1')!.doneWall!
  p.tick(doneAt + 3000 - 1); assert.notEqual(p.run!.agents.find(a => a.id === 'p1')!.gone, true, 'still lingering under 6 s / speed')
  p.tick(doneAt + 3001); assert.equal(p.run!.agents.find(a => a.id === 'p1')!.gone, true)
})

test('the mini chat fixture exists for every run scenario and is null without a run', () => {
  for (const name of SCENARIOS) {
    const p = new Player(); p.start(name)
    const v = chatView(p)
    if (name === 'off' || name === 'notinit' || name === 'loading') assert.equal(v, null, name)
    else assert.ok(v !== null && v.items[0]!.kind === 'tool', name)
  }
})

test('a snapshot never carries text over its caps', () => {
  const p = new Player({ crowd: 40, tasksPad: 14 }); p.start('general')
  playAll(p, () => {
    const result = validatePaneInput(inputOf(p))
    assert.deepEqual(problems(result), [])
  })
})
