import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GATE_STATUSES } from '../../src/contract/index.js'
import type { GateStatus } from '../../src/contract/index.js'
import { arc, curve, gateRing, glideMs, groupRing, handoffArc, modRing, nodeOrigin, polar, staffEdge } from '../../src/pane/model/index.js'
import * as ref from './mockup-ref.js'

const IDS = ['G-REQ', 'G-DES', 'G-PLN', 'G-IMP', 'G-VAL', 'G-MRG', 'G-DEP', 'G-AUD']
const refTask = (statuses: GateStatus[]) => ({ gates: Object.fromEntries(IDS.map((id, i) => [id, { status: statuses[i] }])) })

test('polar and arc equal the mockup for a spread of angles and radii', () => {
  for (const r of [9.5, 19.5, 20.5, 6]) for (let a = -90; a <= 270; a += 17) {
    assert.deepEqual(polar(24, 24, r, a), ref.polar(24, 24, r, a))
    assert.equal(arc(24, 24, r, a, a + 35), ref.arc(24, 24, r, a, a + 35))
    assert.equal(arc(24, 24, r, a, a + 200), ref.arc(24, 24, r, a, a + 200), 'large-arc flag')
  }
})

test('gate ring path strings equal the mockup for the three ring sizes (48, 26, 16)', () => {
  const mixes: GateStatus[][] = [
    ['pass', 'pass', 'pass', 'running', 'pending', 'pending', 'pending', 'pending'],
    ['pass', 'warn', 'pass', 'fail', 'waiting', 'skip', 'unknown', 'pending'],
    [...GATE_STATUSES],
  ]
  for (const size of [48, 26, 16]) for (const mix of mixes) {
    const mine = gateRing(mix, size)
    const theirs = ref.paths(ref.gateRingSVG(refTask(mix), size))
    assert.deepEqual(mine.segments.map(s => s.d), theirs, `size ${String(size)}`)
    const svg = ref.gateRingSVG(refTask(mix), size)
    mine.segments.forEach((s, i) => {
      const el = svg.split('<path ')[i + 1]!
      // The mockup draws the unknown segment in its --ink-3; the pane keeps that unmixed value as --ink-3-mark (H5-7).
      const stroke = s.stroke === 'var(--ink-3-mark)' ? 'var(--ink-3)' : s.stroke
      assert.ok(el.includes(`stroke="${stroke}"`), `stroke of ${String(i)}`)
      assert.ok(el.includes(`stroke-width="${String(s.strokeWidth)}"`))
      assert.equal(el.includes('stroke-dasharray'), s.dash != null)
      if (s.dash) assert.ok(el.includes(`stroke-dasharray="${s.dash}"`))
      assert.equal(el.includes('stroke-opacity'), s.opacity != null)
      assert.equal(el.includes('ringrun'), s.pulse)
    })
  }
})

test('the eight gates stay countable: real gaps at every size', () => {
  for (const [size, gap] of [[48, 10], [26, 14], [16, 20]] as const) {
    const ring = gateRing(Array(8).fill('pass'), size)
    assert.equal(ring.segments.length, 8)
    const [x0, y0] = polar(size / 2, size / 2, size / 2 - (size < 20 ? 2.4 : 3) / 2 - 2, -90 + 45 - gap / 2)
    const end = ring.segments[0]!.d.split(' ').slice(-2).map(Number)
    assert.ok(Math.abs(end[0]! - Number(x0.toFixed(2))) < 1e-9 && Math.abs(end[1]! - Number(y0.toFixed(2))) < 1e-9)
  }
})

test('module ring equals the mockup, including the full-circle and parked cases', () => {
  const cases: Record<string, number>[] = [
    { verified: 10, captured: 2, translating: 1, failed: 1, parked: 1, queued: 5 },
    { verified: 41 },
    { queued: 30 },
    { verified: 3, parked: 1 },
    { verified: 1, compiling: 1, equivalence: 1, reviewing: 1, queued: 30, failed: 2 },
  ]
  for (const counts of cases) for (const size of [48, 26, 16]) {
    const units: { mod: string; state: string }[] = []
    for (const [state, n] of Object.entries(counts)) for (let i = 0; i < n; i++) units.push({ mod: 'geom', state })
    const c = { units }
    const s = ref.modStats(c, 'geom')
    const mine = modRing(s, size)
    const svg = ref.modRingSVG(c, 'geom', size)
    assert.deepEqual(mine.filter(p => p.kind === 'arc').map(p => p.d), ref.paths(svg))
    assert.equal(mine.filter(p => p.kind !== 'arc').length, (svg.match(/<circle/gu) ?? []).length)
    for (const p of mine.filter(x => x.kind === 'arc')) assert.ok(svg.includes(`d="${p.d!}" stroke="${p.stroke}" stroke-width="${String(p.strokeWidth)}"`))
  }
})

test('group ring equals the mockup', () => {
  for (const kind of ['complete', 'pending'] as const) {
    const g = groupRing(kind, 48)
    assert.ok(ref.groupRingSVG(kind, 48).includes(`cx="${String(g.cx)}" cy="${String(g.cy)}" r="${String(g.r)}" stroke="${g.stroke}" stroke-width="${String(g.strokeWidth)}"`))
  }
})

test('edges: curve, staff edge and handoff arc follow the mockup formulas', () => {
  assert.equal(curve(126.4, 410.5, 300, 120.25), ref.curve(126.4, 410.5, 300, 120.25))
  assert.equal(staffEdge(130, 400, 86, 514), 'M101 400 C70 400, 46 514, 72 514')
  assert.equal(handoffArc({ x: 600, y: 100 }, { x: 600, y: 188 }), 'M586 100 Q520 144 586 188')
})

test('node origins match the mockup place() offsets', () => {
  assert.deepEqual(nodeOrigin('orch', 120, 400, 180), { x: 30, y: 371 })
  assert.deepEqual(nodeOrigin('st', 300.4, 200), { x: 274, y: 174 })
  assert.deepEqual(nodeOrigin('ag', 500, 222), { x: 486, y: 206 })
  assert.deepEqual(nodeOrigin('chip', 500, 222), { x: 486, y: 210 })
})

test('glide duration follows max(base, 2.6 ms per px), capped at 2.2 s', () => {
  assert.equal(glideMs(10, 300), 300)
  assert.equal(glideMs(-200, 300), 520)
  assert.equal(glideMs(5000, 300), 2200)
  assert.ok(Math.abs(glideMs(236, 560) - 613.6) < 1e-9)
})
