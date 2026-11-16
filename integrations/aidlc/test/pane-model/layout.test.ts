import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dockedWidthFlags, fullLayoutKind, layout, seatY, staffY, windowed } from '../../src/pane/model/index.js'
import type { StationEntry } from '../../src/pane/model/index.js'
import * as ref from './mockup-ref.js'

/**
 * The map boxes of the mockup's full-screen windows: the strip (44 px) and the header band (about
 * 77 px) above; the plan column clamp(256, 22cqw, 288) and the right column clamp(320, 28cqw, 368)
 * from 1180 px; one 320 px column from 860 to 1179; the stacked map (min 440 px) under 860; the
 * lane tree under 560 (the layout is still checked there for its clamps).
 */
const BOXES: [string, number, number][] = [
  ['1100x800', 1100 - 320, 800 - 121],
  ['1440x900', 1440 - 288 - 368, 900 - 121],
  ['1920x1080', 1920 - 288 - 368, 1080 - 121],
  ['768x900', 768, 440],
  ['390x844', 390, 440],
]

function stations(n: number): StationEntry[] {
  return Array.from({ length: n }, (_, i) => {
    const done = i < Math.floor(n * 0.3)
    const fl = !done && i < Math.floor(n * 0.3) + Math.max(1, Math.floor(n * 0.2))
    return { key: 's:' + String(41 + i), kind: 'task', id: 41 + i, done, fl }
  })
}

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${String(a)} vs ${String(b)}`)

test('golden coordinates: layout equals the mockup for its boxes and task counts 0, 1, 6, 14, 40', () => {
  for (const [name, W, H] of BOXES) for (const n of [0, 1, 6, 14, 40]) for (const staff of [0, 1, 3]) {
    const all = stations(n)
    const mine = layout(W, H, all, staff)
    const theirs = ref.layout(W, H, all, staff)
    const at = `${name}, ${String(n)} tasks, ${String(staff)} staff`
    for (const k of ['W', 'H', 'top', 'bottom', 'span', 'cx', 'cy', 'stW', 'agW', 'ax', 'S', 'reach', 'staffX', 'maxStaff', 'staffLW', 'orchLW'] as const) near(mine[k], (theirs as unknown as Record<string, number>)[k]!, `${at} ${k}`)
    near(seatY(mine, 0), theirs.seatY(0), `${at} seat 0`)
    near(seatY(mine, mine.S - 1), theirs.seatY(theirs.S - 1), `${at} last seat`)
    near(staffY(mine, 2), theirs.staffY(2), `${at} staff row 2`)
    assert.equal(mine.st.length, theirs.st.length, at)
    mine.st.forEach((s, i) => {
      const t = theirs.st[i]
      assert.equal(s.key, t.key, at)
      near(s.x, t.x, `${at} ${s.key} x`)
      near(s.y, t.y, `${at} ${s.key} y`)
      if (s.kind === 'group') assert.equal(s.n, t.n)
    })
    assert.deepEqual(mine.ghosts, theirs.ghostsY.map((g: { x: number; y: number }) => ({ x: g.x, y: g.y })), at)
  }
})

test('the 1440x900 map box: hand-checked numbers of section 6.2', () => {
  const L = layout(784, 779, stations(6), 0)
  assert.equal(L.span, 659)
  assert.equal(L.cx, 96)
  near(L.stW, 125.44, 'stW')
  near(L.agW, 203.84, 'agW')
  near(L.ax, 536.16, 'ax')
  assert.equal(L.S, 15)
  assert.equal(L.y0, 85.5)
  assert.equal(L.cy, 393.5)
  assert.equal(L.st.length, 6)
  // Stations sit on a shallow arc: the middle ones are farthest right, and every label leaves 70 px before the agent column.
  const xs = L.st.map(s => s.x)
  assert.ok(xs[2]! > xs[0]! && xs[3]! > xs[5]!)
  for (const s of L.st) assert.ok(s.x + 34 + L.stW + 70 <= L.ax + 1e-9)
})

test('windowing: tasks in flight always show; groups stand for hidden completed (top) and pending (bottom)', () => {
  for (const n of [8, 14, 40]) for (const budget of [3, 5, 7, 9]) {
    const all = stations(n)
    const out = windowed(all, budget)
    const fl = all.filter(s => s.fl)
    for (const s of fl) assert.ok(out.some(o => o.key === s.key), `in flight ${s.key} shown`)
    const groups = out.filter(o => o.kind === 'group')
    const shown = out.filter(o => o.kind !== 'group')
    if (fl.length + 2 <= budget) assert.ok(out.length <= budget, `fits ${String(n)}/${String(budget)}`)
    const hidden = all.length - shown.length
    assert.equal(groups.reduce((s, g) => s + (g.kind === 'group' ? g.n : 0), 0), hidden)
    if (groups.some(g => g.key === 'g:complete')) assert.equal(out[0]!.key, 'g:complete')
    if (groups.some(g => g.key === 'g:pending')) assert.equal(out[out.length - 1]!.key, 'g:pending')
    const order = shown.map(s => all.findIndex(a => a.key === s.key))
    assert.deepEqual(order, order.slice().sort((a, b) => a - b), 'plan order kept')
    assert.deepEqual(out, ref.windowed(all, budget))
  }
  assert.equal(windowed(stations(4), 7).length, 4, 'no windowing under the budget')
})

test('when tasks in flight exceed the budget the map scrolls at 84 px spacing', () => {
  const all = Array.from({ length: 12 }, (_, i): StationEntry => ({ key: 's:' + String(i), kind: 'task', id: i, done: false, fl: true }))
  const L = layout(784, 500, all, 0)
  assert.ok(L.scrolls)
  assert.equal(L.span, 12 * 84)
  assert.equal(L.H, 64 + 56 + 12 * 84)
})

test('breakpoints by pane width (3.1, 3.2)', () => {
  assert.equal(fullLayoutKind(1440), 'wide')
  assert.equal(fullLayoutKind(1180), 'wide')
  assert.equal(fullLayoutKind(1179), 'drawer')
  assert.equal(fullLayoutKind(860), 'drawer')
  assert.equal(fullLayoutKind(859), 'stacked')
  assert.equal(fullLayoutKind(560), 'stacked')
  assert.equal(fullLayoutKind(559), 'narrow')
  assert.deepEqual(dockedWidthFlags(380), { smallRail: true, hideElapsed: false, wrapTitles: false })
  assert.deepEqual(dockedWidthFlags(350), { smallRail: true, hideElapsed: true, wrapTitles: false })
  assert.deepEqual(dockedWidthFlags(520), { smallRail: false, hideElapsed: false, wrapTitles: true })
})

/** A plan that lists `listed` ids (41 and up) of which the first `exist` tasks exist; the first two existing ones are in flight. */
function planned(listed: number, exist: number): { mine: StationEntry[]; theirs: unknown[] } {
  const ids = Array.from({ length: listed }, (_, i) => 41 + i)
  const tasks = ids.slice(0, exist).map((id, i) => ({ id, status: i < 2 ? 'in_progress' : 'pending', fl: i < 2 }))
  const mine = ids.map((id, i): StationEntry => (i < exist ? { key: 's:' + String(id), kind: 'task', id, done: false, fl: i < 2 } : { key: 's:' + String(id), kind: 'slot', id, done: false, fl: false }))
  return { mine, theirs: ref.stationsAll(ids, tasks) }
}

test('slots (mockup stationsDisplay/windowed r4): golden coordinates with a plan of 6 and 14 ids and 0, 2 or 6 tasks', () => {
  for (const [name, W, H] of BOXES) for (const listed of [6, 14]) for (const exist of [0, 2, 6]) {
    const { mine: all, theirs } = planned(listed, exist)
    const mine = layout(W, H, all, 1)
    const ref1 = ref.layout(W, H, theirs as never[], 1)
    const at = `${name}, ${String(listed)} listed, ${String(exist)} exist`
    assert.equal(mine.st.length, ref1.st.length, at)
    mine.st.forEach((s, i) => {
      const t = ref1.st[i]
      assert.equal(s.key, t.key, at)
      assert.equal(s.kind, t.kind, `${at} ${s.key} kind`)
      near(s.x, t.x, `${at} ${s.key} x`)
      near(s.y, t.y, `${at} ${s.key} y`)
      if (s.kind === 'group') assert.equal(s.n, t.n, `${at} group size`)
    })
    near(mine.staffLW, ref1.staffLW, `${at} staffLW`)
    assert.deepEqual(mine.ghosts, [], `${at}: no ghosts once the plan lists ids`)
  }
})

test('windowed r4: a hidden slot is not counted, a pending group of slots only is a slot', () => {
  const { mine: all } = planned(14, 2)
  const out = windowed(all, 7)
  assert.deepEqual(out.map(o => o.key), ['s:41', 's:42', 's:43', 's:44', 's:45', 's:46', 'g:pending'])
  assert.deepEqual(out[6], { key: 'g:pending', kind: 'slot' }, 'eight hidden slots: the bottom position is a slot, not "8 up next"')
  const some = planned(14, 9).mine
  const g = windowed(some, 7).find(o => o.key === 'g:pending')
  assert.ok(g && g.kind === 'group' && g.n === 3, 'three hidden tasks (47 to 49) are counted; the five hidden slots are not')
  for (const n of [0, 2, 6, 9, 14]) assert.deepEqual(windowed(planned(14, n).mine, 7), ref.windowed(planned(14, n).mine, 7))
})

test('slots keep every existing station in place as planned tasks arrive', () => {
  for (const [name, W, H] of BOXES) for (const listed of [6, 14]) {
    let prev: Map<string, { x: number; y: number }> | null = null
    for (let exist = 0; exist <= listed; exist++) {
      const L = layout(W, H, planned(listed, exist).mine, 0)
      const now = new Map(L.st.filter(s => s.kind === 'task').map(s => [s.key, { x: s.x, y: s.y }]))
      if (prev) for (const [k, p] of now) {
        const q = prev.get(k)
        if (q) { near(p.x, q.x, `${name} ${String(listed)}/${String(exist)} ${k} x`); near(p.y, q.y, `${name} ${String(listed)}/${String(exist)} ${k} y`) }
      }
      prev = now
    }
  }
})
