import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_GLYPHS, BODY_BLOCKS, CAPS, GATE_KEYS, INITIAL_LIVE, ROOT_AGENT, RUN_STATES, foldLive, foldLiveAll, normalizeLive, validateLive,
  validateRecord,
} from '../../src/contract/index.js'
import type { AgentTag, AidlcLive, AidlcRecords, AidlcRecordType, LiveEvent } from '../../src/contract/index.js'
import { TAG, VALID_RECORDS } from '../fixtures/contract/records.js'

let clock = Date.UTC(2026, 10, 13, 14, 0, 0)
function record<K extends AidlcRecordType>(type: K, data: AidlcRecords[K], ignorable = true): LiveEvent {
  clock += 1000
  return { type, data, time: clock, ignorable }
}
const tag = (agentId: string, extra: Partial<AgentTag> = {}): AgentTag => ({ ...TAG, agentId, ...extra })
const tagged = (agentId: string, extra: Partial<AgentTag> = {}, from?: string) =>
  record('plugin:aidlc/agent', { op: 'tag', agentId, tag: tag(agentId, extra), ...(from === undefined ? {} : { from }) })
const valid = (state: AidlcLive): AidlcLive => {
  const result = validateLive(state)
  assert.deepEqual(result.ok ? [] : result.problems, [])
  return state
}

test('activation records switch the session and record who switched it', () => {
  const on = foldLive(INITIAL_LIVE, record('plugin:aidlc/activate', { on: true, by: 'auto', reason: 'Multi-step feature' }))
  assert.equal(on.active, true)
  assert.equal(on.mode, 'auto')
  assert.equal(foldLive(on, record('plugin:aidlc/activate', { on: true, by: 'auto', reason: null })), on, 'no change keeps identity')
  const off = foldLive(on, record('plugin:aidlc/activate', { on: false, by: 'user', reason: null }))
  assert.equal(off.active, false)
  assert.equal(off.mode, 'auto', 'mode stays what started it')
  assert.equal(foldLive(off, record('plugin:aidlc/activate', { on: true, by: 'user', reason: null })).mode, 'manual')
  valid(off)
})

test('only ignorable events of the five types count; a bad payload is skipped and counted', () => {
  const state = foldLive(INITIAL_LIVE, tagged('a'))
  assert.equal(foldLive(state, record('plugin:aidlc/activate', { on: true, by: 'user', reason: null }, false)), state, 'not ignorable')
  assert.equal(foldLive(state, { type: 'plugin:aidlc/future', data: {}, ignorable: true, time: 1 }), state, 'unknown AIDLC type')
  assert.equal(foldLive(state, { type: 'plugin:other/entry', data: {}, ignorable: true, time: 1 }), state, 'another package')
  assert.equal(foldLive(state, { type: 'turn/end', data: {} }), state, 'ordinary event')
  const bad = foldLive(state, { type: 'plugin:aidlc/tick', data: { rev: 'one' }, ignorable: true, time: 1 })
  assert.equal(bad.skipped, 1)
  assert.equal(bad.team, state.team, 'a skipped record leaves the team untouched')
  const huge = foldLive(bad, { type: 'plugin:aidlc/run', data: { ...VALID_RECORDS['plugin:aidlc/run'], note: 'x'.repeat(20_000) }, ignorable: true, time: 1 })
  assert.equal(huge.skipped, 2)
  assert.equal(huge.run, null)
})

test('run records track start, end, retries and the campaign flag', () => {
  const started = foldLive(INITIAL_LIVE, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'running' }))
  const run = started.run!
  assert.equal(run.started_at, new Date(clock).toISOString())
  assert.equal(run.ended_at, null)
  assert.equal(foldLive(started, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'running' })), started, 'same state, same object')
  const paused = foldLive(started, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'paused' }))
  const resumed = foldLive(paused, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'running', phase: 'design' }))
  assert.equal(resumed.run!.retries, 1)
  assert.equal(resumed.run!.started_at, run.started_at)
  assert.equal(resumed.team, started.team, 'a run record leaves the team untouched')
  const finished = foldLive(resumed, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'finished', phase: 'audit' }))
  assert.equal(finished.run!.ended_at, new Date(clock).toISOString())
  const next = foldLive(finished, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], id: 'run-2', state: 'running' }))
  assert.equal(next.run!.retries, 0)
  assert.equal(next.run!.ended_at, null)
  assert.notEqual(next.run!.started_at, run.started_at)
  const campaign = foldLive(next, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], id: 'camp', kind: 'translation', state: 'running' }))
  assert.equal(campaign.campaign, 'translation')
  const cancelled = foldLive(campaign, record('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], id: 'camp', kind: 'translation', state: 'cancelled' }))
  assert.equal(cancelled.campaign, null)
  valid(cancelled)
})

test('detection sets or clears the campaign; ticks only move rev forward', () => {
  const detect = VALID_RECORDS['plugin:aidlc/detect']
  const found = foldLive(INITIAL_LIVE, record('plugin:aidlc/detect', detect))
  assert.equal(found.campaign, 'translation')
  assert.deepEqual(found.detect, detect)
  const stopped = foldLive(found, record('plugin:aidlc/detect', { ...detect, stopped: true }))
  assert.equal(stopped.campaign, null)
  const general = foldLive(found, record('plugin:aidlc/detect', { ...detect, kind: 'general', pair: null }))
  assert.equal(general.campaign, 'translation', 'a general detection does not touch the campaign')
  const ticked = foldLive(found, record('plugin:aidlc/tick', { rev: 5, blocks: ['tasks'] }))
  assert.equal(ticked.rev, 5)
  assert.equal(ticked.detect, found.detect)
  assert.equal(foldLive(ticked, record('plugin:aidlc/tick', { rev: 4, blocks: [] })), ticked)
  assert.equal(foldLive(ticked, record('plugin:aidlc/tick', { rev: 5, blocks: [] })), ticked)
})

test('agent records keep live tags, history segments, edges and the role registry', () => {
  let state = foldLive(INITIAL_LIVE, tagged('p1', { role: 'planner', display: 'Planner', glyph: 'plan', station: null }))
  assert.deepEqual(state.team.live.map(item => item.agentId), ['p1'])
  assert.deepEqual(state.team.edges.map(e => [e.from, e.to, e.kind]), [[ROOT_AGENT, 'p1', 'spawned']])
  assert.deepEqual(state.team.registry, [{ id: 'planner', name: 'Planner', role: 'planner' }])
  assert.equal(state.team.history[0]!.outcome, 'running')

  state = foldLive(state, tagged('d1', { station: 'task:41' }, 'p1'))
  assert.equal(state.team.history[1]!.parent, 'p1')
  assert.deepEqual(state.team.edges.at(-1), { from: 'p1', to: 'd1', kind: 'spawned', at: state.team.history[1]!.from })

  const beforeMove = state
  state = foldLive(state, record('plugin:aidlc/agent', { op: 'move', agentId: 'd1', to: 'task:42' }))
  assert.equal(state.team.live[1]!.station, 'task:42')
  assert.equal(state.team.live[0], beforeMove.team.live[0], 'untouched tags keep identity')
  assert.deepEqual(state.team.history.filter(s => s.agentId === 'd1').map(s => [s.station, s.outcome]), [['task:41', 'moved'], ['task:42', 'running']])
  assert.equal(foldLive(state, record('plugin:aidlc/agent', { op: 'move', agentId: 'd1', to: 'task:42' })), state, 'same station')
  assert.equal(foldLive(state, record('plugin:aidlc/agent', { op: 'move', agentId: 'ghost', to: 'task:1' })), state, 'unknown agent')

  state = foldLive(state, record('plugin:aidlc/agent', { op: 'handoff', agentId: 'd1', from: 'p1' }))
  assert.equal(state.team.live[1]!.handoffFrom, 'p1')
  assert.deepEqual(state.team.edges.at(-1)!.kind, 'handoff')

  state = foldLive(state, tagged('d2', { handoffFrom: 'd1', retryOf: 'd0', attempt: 2 }))
  assert.deepEqual(state.team.edges.at(-1)!.from, 'd1')
  assert.equal(state.team.history.at(-1)!.retryOf, 'd0')

  state = foldLive(state, record('plugin:aidlc/agent', { op: 'end', agentId: 'd1', outcome: 'failed' }))
  assert.deepEqual(state.team.live.map(item => item.agentId), ['p1', 'd2'])
  assert.equal(state.team.history.filter(s => s.agentId === 'd1').at(-1)!.outcome, 'failed')
  const retag = foldLive(state, tagged('p1', { role: 'planner', display: 'Planner', glyph: 'plan', station: null, attempt: 2 }))
  assert.equal(retag.team.live.length, 2, 'a re-tag replaces the tag')
  assert.equal(retag.team.history.filter(s => s.agentId === 'p1').map(s => s.outcome).join(','), 'moved,running')
  assert.equal(retag.team.registry.length, 2)
  valid(retag)

  // An end as moved (a fork inherited the tag, or a restart lost it) drops the live tag and closes
  // its open segment as moved, never as failed.
  const handedOver = foldLive(retag, record('plugin:aidlc/agent', { op: 'end', agentId: 'd2', outcome: 'moved' }))
  assert.deepEqual(handedOver.team.live.map(item => item.agentId), ['p1'])
  assert.equal(handedOver.team.history.filter(s => s.agentId === 'd2').at(-1)!.outcome, 'moved')
  assert.equal(handedOver.team.history.filter(s => s.outcome === 'failed').length, retag.team.history.filter(s => s.outcome === 'failed').length)
  assert.equal(handedOver.skipped, retag.skipped, 'a moved end is a valid record')
  valid(handedOver)
})

test('history and edges stay capped at 300 over a long run', () => {
  let state = INITIAL_LIVE
  for (let i = 0; i < 400; i++) {
    state = foldLive(state, tagged(`a${String(i)}`))
    state = foldLive(state, record('plugin:aidlc/agent', { op: 'end', agentId: `a${String(i)}`, outcome: 'done' }))
  }
  assert.equal(state.team.history.length, CAPS.history)
  assert.equal(state.team.edges.length, CAPS.edges)
  assert.equal(state.team.history.at(-1)!.agentId, 'a399')
  assert.equal(state.team.live.length, 0)
  valid(state)
})

test('legacy /aidlc on|off command records still fold, and turn/start marks the session started', () => {
  const run = (commandId: string, args: string, name = 'aidlc'): LiveEvent => ({ type: 'command/run', data: { commandId, name, args, source: { kind: 'user' } } })
  const done = (commandId: string, kind = 'success'): LiveEvent => ({ type: 'command/done', data: { commandId, kind } })
  const on = foldLiveAll([run('c1', ' on'), done('c1')])
  assert.equal(on.active, true)
  assert.equal(on.mode, 'manual')
  assert.equal(on.pending, null)
  assert.equal(foldLiveAll([run('c2', 'off'), done('c2')], on).active, false)
  assert.equal(foldLiveAll([run('c3', 'on'), done('c3', 'error')]).active, false)
  const auto = foldLive(INITIAL_LIVE, record('plugin:aidlc/activate', { on: true, by: 'auto', reason: 'Multi-step feature' }))
  const again = foldLiveAll([run('c8', 'on'), done('c8')], auto)
  assert.deepEqual([again.active, again.mode, again.pending], [true, 'auto', null], 'an already-on answer keeps the auto start')
  const autoOff = foldLive(auto, record('plugin:aidlc/activate', { on: false, by: 'user', reason: null }))
  const back = foldLiveAll([run('c9', 'on'), done('c9')], autoOff)
  assert.deepEqual([back.active, back.mode], [true, 'manual'], 'an inactive session switched on by hand is manual')
  valid(again)
  valid(back)
  assert.equal(foldLiveAll([run('c4', 'on'), done('other')]).pending!.commandId, 'c4')
  assert.equal(foldLive(INITIAL_LIVE, run('c5', 'status')), INITIAL_LIVE)
  assert.equal(foldLive(INITIAL_LIVE, run('c6', 'on', 'other')), INITIAL_LIVE)
  assert.equal(foldLive(INITIAL_LIVE, done('c7')), INITIAL_LIVE)
  assert.equal(foldLive(INITIAL_LIVE, { type: 'command/run' }), INITIAL_LIVE)
  const started = foldLive(INITIAL_LIVE, { type: 'turn/start', data: { turn: 1 } })
  assert.equal(started.started, true)
  assert.equal(foldLive(started, { type: 'turn/start', data: { turn: 2 } }), started)
})

test('normalizeLive upgrades the version 1 state and rejects junk', () => {
  const v1 = { v: 1, active: true, started: true, running: { commandId: 'c9', wanted: false } }
  const upgraded = normalizeLive(v1)
  assert.deepEqual([upgraded.v, upgraded.active, upgraded.started, upgraded.pending], [2, true, true, { commandId: 'c9', wanted: false }])
  valid(upgraded)
  assert.deepEqual(normalizeLive({ v: 1, active: 'yes', running: null }).active, false)
  const current = foldLive(INITIAL_LIVE, tagged('a'))
  assert.equal(normalizeLive(current), current)
  assert.equal(normalizeLive(null), INITIAL_LIVE)
  assert.equal(normalizeLive({ v: 3 }), INITIAL_LIVE)
  assert.equal(normalizeLive('state'), INITIAL_LIVE)
})

test('a record without a time folds at the epoch, and 10,000 records fold quickly', () => {
  const untimed = foldLive(INITIAL_LIVE, { type: 'plugin:aidlc/run', data: VALID_RECORDS['plugin:aidlc/run'], ignorable: true })
  assert.equal(untimed.run!.started_at, '1970-01-01T00:00:00.000Z')
  const events: LiveEvent[] = []
  for (let i = 0; i < 10_000; i++) {
    events.push(i % 10 === 0 ? tagged(`b${String(i % 300)}`) : record('plugin:aidlc/tick', { rev: i, blocks: ['tasks'] }))
  }
  const start = performance.now()
  const state = foldLiveAll(events)
  const ms = performance.now() - start
  assert.equal(state.rev, 9_999)
  // D.2 budget for opening a session with 10,000 AIDLC records is 50 ms; this bound allows a loaded machine.
  assert.ok(ms < 250, `fold of 10,000 records took ${ms.toFixed(1)} ms`)
  console.log(`fold of 10,000 records: ${ms.toFixed(1)} ms`)
})

const event = (type: string, data: unknown, time: unknown = 1_000): LiveEvent => ({ type, data, time: time as number, ignorable: true })
const DETECT_KEYS = ['at', 'files', 'kind', 'lines', 'pair', 'reversible', 'score', 'signals', 'stopped']
const TAG_KEYS = Object.keys(TAG).sort()

test('extra fields from a newer build never reach the live state', () => {
  const detectData = { ...VALID_RECORDS['plugin:aidlc/detect'], newer: 1, pair: { from: 'C++', to: 'Rust', dialect: 'c++20' } }
  const found = valid(foldLive(INITIAL_LIVE, event('plugin:aidlc/detect', detectData)))
  assert.deepEqual(Object.keys(found.detect!).sort(), DETECT_KEYS)
  assert.deepEqual(Object.keys(found.detect!.pair!).sort(), ['from', 'to'])
  assert.notEqual(found.detect!.signals, detectData.signals, 'signals are copied, not shared with the event payload')
  const tagData = { op: 'tag', agentId: 'child-1', tag: { ...TAG, future: { glow: true } }, from: 'root', extra: 1 }
  const tagged1 = valid(foldLive(found, event('plugin:aidlc/agent', tagData)))
  assert.deepEqual(Object.keys(tagged1.team.live[0]!).sort(), TAG_KEYS)
  const moved = valid(foldLive(tagged1, event('plugin:aidlc/agent', { op: 'move', agentId: 'child-1', to: 'task:9', newer: [1] })))
  assert.deepEqual(Object.keys(moved.team.live[0]!).sort(), TAG_KEYS)
  const runData = { ...VALID_RECORDS['plugin:aidlc/run'], budget: 3 }
  assert.deepEqual(Object.keys(valid(foldLive(moved, event('plugin:aidlc/run', runData))).run!).sort(),
    ['ended_at', 'id', 'kind', 'phase', 'retries', 'started_at', 'state'])
})

test('an empty nullable id is refused, so no edge or segment gets an empty agent', () => {
  for (const extra of [{ handoffFrom: '' }, { retryOf: '' }, { station: '' }, { unit: '' }]) {
    const state = foldLive(INITIAL_LIVE, event('plugin:aidlc/agent', { op: 'tag', agentId: 'a', tag: { ...TAG, agentId: 'a', ...extra } }))
    assert.equal(state.skipped, 1, JSON.stringify(extra))
    assert.equal(state.team, INITIAL_LIVE.team)
  }
  const live = foldLive(INITIAL_LIVE, tagged('a'))
  assert.equal(foldLive(live, event('plugin:aidlc/agent', { op: 'move', agentId: 'a', to: '' })).skipped, 1)
  assert.equal(foldLive(live, event('plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], goal: '' })).skipped, 1)
})

test('live tags and the role registry stay capped: 500 tags over 250 roles', () => {
  let state = INITIAL_LIVE
  for (let i = 0; i < 500; i++) {
    state = foldLive(state, tagged(`a${String(i)}`, { role: `role-${String(i % 250)}`, display: `Role ${String(i % 250)}` }))
    if (i === CAPS.live - 1) {
      // a0 is re-tagged: it keeps the oldest live position and gets a fresh open segment.
      state = foldLive(state, tagged('a0', { attempt: 2 }))
    }
  }
  valid(state)
  assert.equal(state.team.live.length, CAPS.live)
  assert.equal(state.team.registry.length, CAPS.registry)
  assert.equal(state.team.live[0]!.agentId, 'a100', 'the oldest tags were dropped first')
  assert.equal(state.team.live.at(-1)!.agentId, 'a499')
  const liveIds = new Set(state.team.live.map(item => item.agentId))
  for (const segment of state.team.history) {
    assert.equal(segment.outcome === 'running', liveIds.has(segment.agentId), `${segment.agentId} ${segment.outcome}`)
  }
  const a0 = state.team.history.filter(segment => segment.agentId === 'a0')
  assert.deepEqual(a0.map(segment => segment.outcome), ['done'], 'the dropped tag closed its open segment')
})

test('legacy command ids that do not fit are ignored, and odd times fold at the epoch', () => {
  const run = (commandId: unknown, args = 'on'): LiveEvent => ({ type: 'command/run', data: { commandId, name: 'aidlc', args } })
  const done = (commandId: unknown): LiveEvent => ({ type: 'command/done', data: { commandId, kind: 'success' } })
  for (const odd of ['x'.repeat(CAPS.id + 1), undefined, null, {}, ['c1'], Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(foldLive(INITIAL_LIVE, run(odd)), INITIAL_LIVE, `commandId ${String(odd)}`)
  }
  assert.equal(valid(foldLiveAll([run(7), done(7)])).active, true, 'a numeric id matches itself')
  assert.equal(valid(foldLiveAll([run('x'.repeat(CAPS.id)), done('x'.repeat(CAPS.id))])).active, true, 'an id at the cap')
  assert.equal(foldLiveAll([run('c1'), done(['c1'])]).pending!.commandId, 'c1')
  // A missing time is covered by the epoch test below; the default here would hide it.
  for (const time of [1e20, -1, Number.NaN, Number.POSITIVE_INFINITY, '5']) {
    const state = valid(foldLive(INITIAL_LIVE, event('plugin:aidlc/run', VALID_RECORDS['plugin:aidlc/run'], time)))
    assert.equal(state.run!.started_at, '1970-01-01T00:00:00.000Z', String(time))
  }
  const longV1 = normalizeLive({ v: 1, active: true, started: false, running: { commandId: 'x'.repeat(CAPS.id + 1), wanted: true } })
  assert.equal(valid(longV1).pending, null)
})

test('normalizeLive keeps the good fields of a version 2 state with a bad one', () => {
  let good = foldLive(INITIAL_LIVE, record('plugin:aidlc/activate', { on: true, by: 'auto', reason: null }))
  good = foldLive(good, record('plugin:aidlc/tick', { rev: 7, blocks: ['tasks'] }))
  good = foldLive(good, record('plugin:aidlc/run', VALID_RECORDS['plugin:aidlc/run']))
  const corrupt = { ...good, team: { ...good.team, live: [{ agentId: '' }] } }
  assert.equal(validateLive(corrupt).ok, false)
  const salvaged = valid(normalizeLive(corrupt))
  assert.deepEqual([salvaged.active, salvaged.mode, salvaged.rev], [true, 'auto', 7])
  assert.equal(salvaged.run, good.run, 'a good field keeps its object')
  assert.equal(salvaged.team, INITIAL_LIVE.team, 'only the bad field resets')
  const extra = valid(normalizeLive({ ...good, future: 1, rev: -3 }))
  assert.deepEqual([extra.active, extra.rev, Object.hasOwn(extra, 'future')], [true, 0, false])
  assert.deepEqual(valid(normalizeLive({ v: 2 })), INITIAL_LIVE)
})

/** Seeded generator (mulberry32), so a failure reproduces. */
function mulberry(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

test('foldLive never produces a state that validateLive rejects: 5,000 random valid records', () => {
  const random = mulberry(20_261_113)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
  const chance = (p: number): boolean => random() < p
  const atCap = (prefix: string, cap: number, n: number): string => `${prefix}${'x'.repeat(cap)}`.slice(0, cap - 6) + String(n).padStart(6, '0')
  const ids = Array.from({ length: 700 }, (_, i) => (i % 40 === 0 ? atCap('agent-', CAPS.id, i) : `ag-${String(i)}`))
  const roles = Array.from({ length: 250 }, (_, i) => (i % 25 === 0 ? atCap('role-', CAPS.name, i) : `role-${String(i)}`))
  const longId = atCap('id-', CAPS.id, 1)
  const extras: unknown[] = [1, 'newer', null, { deep: { deeper: true } }, [1, 2], false]
  const withExtra = <T extends object>(value: T): T => (chance(0.3) ? { ...value, [`future${String(Math.floor(random() * 3))}`]: pick(extras) } : value)
  const oddIds: unknown[] = ['c1', 'c2', 7, 7.5, Number.NaN, '', 'x'.repeat(CAPS.id + 1), 'x'.repeat(CAPS.id), {}, null, undefined, ['c1']]
  let now = Date.UTC(2026, 10, 13)
  const timeOf = (): unknown => (chance(0.05) ? pick([undefined, 1e20, -5, Number.NaN]) : (now += 1_000))

  const tagFor = (agentId: string): unknown => {
    const role = pick(roles)
    return withExtra({
      agentId, role, display: chance(0.1) ? 'D'.repeat(CAPS.name) : `Display ${role.slice(0, 40)}`, glyph: pick(AGENT_GLYPHS),
      station: pick([null, 'task:1', 'module:geom', longId]), gate: pick([null, ...GATE_KEYS]), attempt: 1 + Math.floor(random() * 3),
      retryOf: chance(0.3) ? pick(ids) : null, handoffFrom: chance(0.3) ? pick(ids) : null, unit: pick([null, 'poly::clip', longId]),
    })
  }
  const agentRecord = (): unknown => {
    const agentId = pick(ids)
    const roll = random()
    if (roll < 0.45) return withExtra({ op: 'tag', agentId, tag: tagFor(agentId), ...(chance(0.5) ? { from: pick(ids) } : {}) })
    if (roll < 0.65) return withExtra({ op: 'end', agentId, outcome: pick(['done', 'failed', 'moved']) })
    if (roll < 0.85) return withExtra({ op: 'move', agentId, to: pick([null, 'task:2', 'module:mesh', longId]) })
    return withExtra({ op: 'handoff', agentId, from: pick(ids) })
  }
  const recordOf = (type: string): unknown => {
    switch (type) {
      case 'plugin:aidlc/activate': return withExtra({ on: chance(0.5), by: pick(['user', 'auto']), reason: pick([null, 'why', 'r'.repeat(400)]) })
      case 'plugin:aidlc/run': return withExtra({
        id: pick(['run-1', 'run-2', longId]), kind: pick(['general', 'translation']), state: pick(RUN_STATES),
        phase: pick([null, 'approval', ...GATE_KEYS]), goal: pick([null, 'goal-1', longId]), note: pick([null, 'n']),
      })
      case 'plugin:aidlc/detect': return withExtra({
        kind: pick(['translation', 'refactor', 'general']),
        pair: pick([null, { from: 'C++', to: 'Rust' }, withExtra({ from: 'L'.repeat(40), to: 'Go' })]),
        lines: Math.floor(random() * 100_000), files: Math.floor(random() * 500), score: random(),
        signals: Array.from({ length: Math.floor(random() * 13) }, () => 's'.repeat(1 + Math.floor(random() * 200))),
        reversible: chance(0.5), at: '2026-11-13T10:00:00.000Z', stopped: chance(0.3),
      })
      case 'plugin:aidlc/tick': return withExtra({ rev: Math.floor(random() * 10_000), blocks: BODY_BLOCKS.filter(() => chance(0.3)) })
      default: return agentRecord()
    }
  }
  const nextEvent = (): LiveEvent => {
    const roll = random()
    if (roll < 0.1) {
      const legacy = pick(['command/run', 'command/done', 'turn/start'])
      const data = legacy === 'command/run'
        ? { commandId: pick(oddIds), name: pick(['aidlc', 'aidlc', 'other']), args: pick(['on', ' OFF ', 'status', 3]) }
        : { commandId: pick(oddIds), kind: pick(['success', 'error']) }
      return { type: legacy, data, time: now }
    }
    const type = roll < 0.55 ? 'plugin:aidlc/agent' : pick(['plugin:aidlc/activate', 'plugin:aidlc/run', 'plugin:aidlc/detect', 'plugin:aidlc/tick'])
    const data = recordOf(type)
    const checked = validateRecord(type, data)
    assert.ok(checked.ok, `the generator made an invalid record: ${checked.ok ? '' : checked.problems.join('; ')}`)
    return { type, data, time: timeOf() as number, ignorable: true }
  }

  let state = INITIAL_LIVE
  let changed = 0
  for (let step = 0; step < 5_000; step++) {
    const next = foldLive(state, nextEvent())
    if (next !== state) {
      changed++
      const result = validateLive(next)
      assert.ok(result.ok, `step ${String(step)}: ${result.ok ? '' : result.problems.join('; ')}`)
    }
    state = next
  }
  assert.equal(state.skipped, 0)
  assert.ok(changed > 2_000, `only ${String(changed)} steps changed the state`)
  assert.equal(state.team.registry.length, CAPS.registry, 'the run reached the registry cap')
  assert.equal(state.team.history.length, CAPS.history)
})
