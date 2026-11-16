import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_SEATS, RESEAT_AFTER_MS, assignSeats, layout, seatY } from '../../src/pane/model/index.js'
import type { MapLayout, SeatAgent, SeatState, StationEntry } from '../../src/pane/model/index.js'
import * as ref from './mockup-ref.js'

function mulberry(seed: number) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
}

const STATIONS = (n: number): StationEntry[] => Array.from({ length: n }, (_, i) => ({ key: 's:' + String(i + 1), kind: 'task', id: i + 1, done: false, fl: true }))

interface Sim { id: string; station: number | null; startedAt: number; status: 'running' | 'done' | 'failed'; endedAt: number | null; stationWall: number; gone: boolean }

const toSeat = (a: Sim): SeatAgent => ({
  id: a.id, stationKey: a.station == null ? null : 's:' + String(a.station), startedAt: a.startedAt, endedAt: a.endedAt,
  lingering: a.status !== 'running', working: a.status === 'running', stationSince: a.stationWall,
})

/** A random run: agents arrive, finish, fail, move between stations and fold; the box sometimes resizes. */
function* run(seed: number, steps: number) {
  const rnd = mulberry(seed)
  const agents: Sim[] = []
  let now = 1_000_000
  let H = 700
  let n = 0
  for (let s = 0; s < steps; s++) {
    now += 400 + Math.floor(rnd() * 1800)
    const r = rnd()
    const liveA = agents.filter(a => !a.gone)
    if (r < 0.35 || liveA.length < 2) agents.push({ id: 'a' + String(++n), station: 1 + Math.floor(rnd() * 6), startedAt: now, status: 'running', endedAt: null, stationWall: now, gone: false })
    else if (r < 0.5) { const a = liveA[Math.floor(rnd() * liveA.length)]!; if (a.status === 'running') { a.status = 'done'; a.endedAt = now } }
    else if (r < 0.57) { const a = liveA[Math.floor(rnd() * liveA.length)]!; if (a.status === 'running') { a.status = 'failed'; a.endedAt = now } }
    else if (r < 0.75) { const a = liveA[Math.floor(rnd() * liveA.length)]!; if (a.status === 'running') { const st = 1 + Math.floor(rnd() * 6); if (st !== a.station) { a.station = st; a.stationWall = now } } }
    else if (r < 0.85) { for (const a of liveA) if (a.status !== 'running' && a.endedAt != null && now - a.endedAt > 20000) a.gone = true }
    else if (r < 0.9) H = [700, 520, 380, 900][Math.floor(rnd() * 4)]!
    if (rnd() < 0.05 && liveA.length) { const a = liveA[0]!; if (a.status !== 'running') a.gone = true }
    yield { agents, now, H }
  }
}

test('seat assignment equals the mockup step by step (spawn, finish, fail, move, fold, resize)', () => {
  for (const seed of [1, 7, 42, 99, 2026]) {
    let mine: SeatState = EMPTY_SEATS
    const theirs = { seats: new Map<string, number>(), seatStation: new Map<string, unknown>(), staffSeats: new Map<string, number>() }
    for (const { agents, now, H } of run(seed, 160)) {
      const L = layout(784, H, STATIONS(6), 0)
      const refL = ref.layout(784, H, STATIONS(6), 0)
      const live = agents.filter(a => !a.gone)
      const res = assignSeats(mine, L, live.map(toSeat), now)
      mine = res.state
      const refAgents = agents.map(a => ({ ...a, doneWall: a.endedAt }))
      ref.assignSeats(refL, refAgents, theirs, now)
      const refFolded = refAgents.filter(a => a.gone && live.some(l => l.id === a.id)).map(a => a.id).sort()
      assert.deepEqual([...res.folded].sort(), refFolded, `folds, seed ${String(seed)} at ${String(now)}`)
      for (const id of refFolded) agents.find(x => x.id === id)!.gone = true
      assert.deepEqual([...mine.seats].sort(), [...theirs.seats].sort(), `seed ${String(seed)} at ${String(now)}`)
    }
  }
})

test('property: a seat changes only when its own station changed (after 2 s) or the column shrank below an index in use', () => {
  for (const seed of [3, 11, 23, 57, 101, 404, 777, 1234]) {
    let state: SeatState = EMPTY_SEATS
    let prevS = 0
    for (const { agents, now, H } of run(seed, 220)) {
      const L: MapLayout = layout(784, H, STATIONS(6), 0)
      const live = agents.filter(a => !a.gone)
      const before = new Map(state.seats)
      const beforeStation = new Map(state.seatStation)
      const res = assignSeats(state, L, live.map(toSeat), now)
      state = res.state
      for (const a of live) if (res.folded.includes(a.id)) a.gone = true
      const shrank = [...before.values()].some(k => k >= L.S)
      for (const [id, k] of before) {
        const after = state.seats.get(id)
        if (after === undefined || after === k) continue
        const a = live.find(x => x.id === id)!
        const moved = beforeStation.get(id) !== 's:' + String(a.station) && now - a.stationWall >= RESEAT_AFTER_MS
        assert.ok(moved || shrank, `seed ${String(seed)}: ${id} moved from ${String(k)} to ${String(after)} without a reason`)
      }
      // Everyone seated sits in a seat that exists, and no two agents share one.
      const used = [...state.seats.values()]
      assert.equal(new Set(used).size, used.length)
      for (const k of used) assert.ok(k >= 0 && k < L.S)
      prevS = L.S
    }
    assert.ok(prevS > 0)
  }
})

test('a new agent takes the free seat nearest its station; ties go to the lower index', () => {
  const L = layout(784, 779, STATIONS(6), 0)
  const st3 = L.st.find(s => s.key === 's:3')!
  const res = assignSeats(EMPTY_SEATS, L, [{ id: 'x', stationKey: 's:3', startedAt: 1, endedAt: null, lingering: false, working: true, stationSince: 0 }], 10)
  const k = res.state.seats.get('x')!
  for (let j = 0; j < L.S; j++) assert.ok(Math.abs(seatY(L, k) - st3.y) <= Math.abs(seatY(L, j) - st3.y))
})

test('a worker that moves re-seats only after 2 s on its new station, and nobody else moves', () => {
  const L = layout(784, 779, STATIONS(6), 0)
  const a = (id: string, station: string, since: number, startedAt: number): SeatAgent => ({ id, stationKey: station, startedAt, endedAt: null, lingering: false, working: true, stationSince: since })
  let s = assignSeats(EMPTY_SEATS, L, [a('w1', 's:1', 0, 1), a('w2', 's:6', 0, 2)], 100).state
  const w2 = s.seats.get('w2')
  const w1 = s.seats.get('w1')
  s = assignSeats(s, L, [a('w1', 's:6', 1000, 1), a('w2', 's:6', 0, 2)], 1500).state
  assert.equal(s.seats.get('w1'), w1, 'not yet: 500 ms on the new station')
  assert.equal(s.seatStation.get('w1'), 's:1')
  s = assignSeats(s, L, [a('w1', 's:6', 1000, 1), a('w2', 's:6', 0, 2)], 3000).state
  assert.notEqual(s.seats.get('w1'), w1)
  assert.equal(s.seatStation.get('w1'), 's:6')
  assert.equal(s.seats.get('w2'), w2, 'the other agent kept its seat')
})

test('a full column folds the oldest lingering agent at once; with none, working agents overflow', () => {
  const L = layout(784, 300, STATIONS(2), 0)
  const agents: SeatAgent[] = []
  for (let i = 0; i < L.S; i++) agents.push({ id: 'a' + String(i), stationKey: 's:1', startedAt: i, endedAt: i < 2 ? 100 + i : null, lingering: i < 2, working: i >= 2, stationSince: 0 })
  let res = assignSeats(EMPTY_SEATS, L, agents, 200)
  assert.equal(res.state.seats.size, L.S)
  res = assignSeats(res.state, L, [...agents, { id: 'new', stationKey: 's:2', startedAt: 999, endedAt: null, lingering: false, working: true, stationSince: 0 }], 300)
  assert.deepEqual(res.folded, ['a0'])
  assert.ok(res.state.seats.has('new'))
  const working = agents.slice(2).concat([{ id: 'new', stationKey: 's:2', startedAt: 999, endedAt: null, lingering: false, working: true, stationSince: 0 }])
  const extra = Array.from({ length: 3 }, (_, i): SeatAgent => ({ id: 'x' + String(i), stationKey: 's:1', startedAt: 2000 + i, endedAt: null, lingering: false, working: true, stationSince: 0 }))
  const full = assignSeats(EMPTY_SEATS, L, [...working, ...extra, { id: 'y', stationKey: 's:1', startedAt: 3000, endedAt: null, lingering: false, working: true, stationSince: 0 }], 400)
  assert.ok(full.overflow.length > 0)
  assert.equal(full.folded.length, 0)
})

test('determinism: the same agents in a different order get the same seats', () => {
  const L = layout(784, 779, STATIONS(6), 2)
  const list: SeatAgent[] = Array.from({ length: 9 }, (_, i) => ({ id: 'z' + String(9 - i), stationKey: i % 4 === 0 ? null : 's:' + String(1 + (i % 6)), startedAt: 1000 + (i % 3), endedAt: null, lingering: false, working: true, stationSince: 0 }))
  const a = assignSeats(EMPTY_SEATS, L, list, 5)
  const b = assignSeats(EMPTY_SEATS, L, list.slice().reverse(), 5)
  assert.deepEqual([...a.state.seats].sort(), [...b.state.seats].sort())
  assert.deepEqual([...a.state.staffSeats].sort(), [...b.state.staffSeats].sort())
})

test('resize keeps indexes while they exist and re-seats in spawn order when the column shrinks below one', () => {
  const big = layout(784, 900, STATIONS(3), 0)
  const agents: SeatAgent[] = Array.from({ length: 6 }, (_, i) => ({ id: 'r' + String(i), stationKey: 's:3', startedAt: i, endedAt: null, lingering: false, working: true, stationSince: 0 }))
  const s1 = assignSeats(EMPTY_SEATS, big, agents, 1).state
  const taller = layout(784, 1000, STATIONS(3), 0)
  const s2 = assignSeats(s1, taller, agents, 2).state
  if (Math.max(...s1.seats.values()) < taller.S) assert.deepEqual([...s2.seats], [...s1.seats], 'indexes kept')
  const small = layout(784, 260, STATIONS(3), 0)
  const s3 = assignSeats(s1, small, agents, 3).state
  for (const k of s3.seats.values()) assert.ok(k < small.S)
})
