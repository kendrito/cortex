process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UNIT_CHARS } from '../../src/contract/index.js'
import type { AgentSegment, AgentTag, AidlcSnapshot, CampaignActive, PaneInput, UnitState } from '../../src/contract/index.js'
import { derive } from '../../src/pane/model/index.js'
import type { ModelMemo, PaneUi } from '../../src/pane/model/index.js'
import { AT, every, gates, generalSnapshot, paneInput, task, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { T0, treeFor } from './tree.js'

/**
 * MASTER-PLAN D.1: derive() within 2 ms p95 at 14 tasks and 20 agents, and within 10 ms at 200
 * tasks, 300 history segments and 1,800 units (a campaign) or 200 tasks on the general path. The
 * test fails over budget x 2 (machine noise).
 */
const NOW = Date.parse(AT)

function tag(i: number, station: string): AgentTag {
  return { agentId: 'g' + String(i), role: i % 3 ? 'python-developer' : 'tester', display: i % 3 ? 'Python developer' : 'Tester', glyph: i % 3 ? 'code' : 'test', station, gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null }
}

function p95(samples: number[]): number {
  const s = samples.slice().sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!
}

/**
 * Time `n` derives where one agent's activity changes each frame and the clock moves `stepMs`
 * (40 ms: activity-only frames, mostly inside one second). Full screen when the ui has a map box,
 * docked otherwise; `withTree` false measures a snapshot-only source (agents from the tags and the
 * history). With `stepMs` >= 1000 every frame is a new second of the 1 Hz clock (a tick frame: in a
 * working run every clock-driven frame is one), so the elapsed times and the timeline move each frame.
 */
function measure(snap: AidlcSnapshot, ui: Partial<PaneUi>, n: number, withTree = true, stepMs = 40): number {
  let memo: ModelMemo | null = null
  const samples: number[] = []
  for (let i = 0; i < n + 30; i++) {
    const who = snap.team.live[i % snap.team.live.length]?.agentId ?? ''
    const tree = withTree ? treeFor(snap, { [who]: { activity: { tool: 'shell', text: `step ${String(i)}`, since: T0 + i } } }) : null
    const input: PaneInput = { ...paneInput(snap, ui.mapBox != null), tree }
    const t = performance.now()
    memo = derive(input, ui, NOW + i * stepMs, memo).memo
    const ms = performance.now() - t
    if (i >= 30) samples.push(ms)
  }
  return p95(samples)
}

/**
 * Time `n` derives where every frame brings a new snapshot object (a fresh copy, as the host sends
 * one per change) and a new tree: nothing can be reused by identity, so this is the cold path.
 */
function measureCold(snap: AidlcSnapshot, ui: Partial<PaneUi>, n: number, mutate?: (s: AidlcSnapshot, i: number) => void): number {
  let memo: ModelMemo | null = null
  const samples: number[] = []
  for (let i = 0; i < n + 10; i++) {
    const s = structuredClone(snap)
    s.rev = snap.rev + i
    mutate?.(s, i)
    const input: PaneInput = { ...paneInput(s, ui.mapBox != null), tree: treeFor(s) }
    const t = performance.now()
    memo = derive(input, ui, NOW + i * 1000, memo).memo
    const ms = performance.now() - t
    if (i >= 10) samples.push(ms)
  }
  return p95(samples)
}

test('derive at 14 tasks and 20 agents: within 2 ms p95 (x2 for noise), docked and full screen', () => {
  const snap = generalSnapshot()
  for (let id = 47; id <= 54; id++) snap.tasks!.push(task(id, { status: id < 50 ? 'in_progress' : 'pending', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: id < 50 ? 'running' : 'pending' }) }))
  const stations = snap.tasks!.filter(t => t.status !== 'pending').map(t => 'task:' + String(t.id))
  snap.team.live = Array.from({ length: 20 }, (_, i) => tag(i, i < 2 ? '' : stations[i % stations.length]!)).map(t => (t.station === '' ? { ...t, station: null } : t))
  const docked = measure(snap, { paneWidth: 420 }, 300)
  const full = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 } }, 300)
  console.log(`derive p95 at 14 tasks, 20 agents: docked ${docked.toFixed(3)} ms, full ${full.toFixed(3)} ms`)
  assert.ok(docked < 4, `docked p95 ${docked.toFixed(2)} ms`)
  assert.ok(full < 4, `full p95 ${full.toFixed(2)} ms`)
})

test('derive at 200 tasks, 300 history segments and 1,800 units: within 10 ms p95 (x2 for noise)', () => {
  const snap = translationSnapshot()
  snap.tasks = Array.from({ length: 200 }, (_, i) => task(1000 + i, { status: i < 60 ? 'complete' : i < 80 ? 'in_progress' : 'pending', module: null, depends_on: [], deps_complete: true }))
  // 1,800 units in 7 modules, leaves first.
  const sizes = [270, 250, 300, 290, 240, 230, 220]
  const states: UnitState[] = []
  const camp = snap.campaign!
  camp.modules = camp.modules.map((m, mi) => {
    const list: UnitState[] = Array.from({ length: sizes[mi]! }, (_, i): UnitState => (mi < 3 ? 'verified' : i < 4 ? 'compiling' : i < 6 ? 'equivalence' : 'queued'))
    states.push(...list)
    const counts: Partial<Record<UnitState, number>> = {}
    for (const s of list) counts[s] = (counts[s] ?? 0) + 1
    return { ...m, total: list.length, verified: counts.verified ?? 0, parked: 0, in_flight: (counts.compiling ?? 0) + (counts.equivalence ?? 0), counts }
  })
  camp.units = states.map(s => UNIT_CHARS[s]).join('')
  camp.unit_index = camp.modules.map(m => ({ module: m.id, count: m.total }))
  camp.totals = { queued: states.filter(s => s === 'queued').length, captured: 0, in_progress: states.filter(s => s === 'compiling' || s === 'equivalence').length, verified: states.filter(s => s === 'verified').length, integrated: 0, parked: 0, failed: 0, stale: 0 }
  const active: CampaignActive[] = []
  let at = 0
  camp.modules.forEach(m => {
    for (let i = 0; i < m.total; i++) {
      const st = states[at + i]!
      if (st === 'compiling' || st === 'equivalence') active.push({ id: `${m.id}::u${String(i)}`, index: at + i, name: `${m.id}::u${String(i)}`, module: m.id, step: st, state_by_step: st === 'compiling' ? ['pass', 'running', 'pending', 'pending', 'pending'] : ['pass', 'pass', 'running', 'pending', 'pending'], agent: null, attempt: 1, round: 1, pairs: 100, message: null })
    }
    at += m.total
  })
  camp.active = active
  snap.team.live = Array.from({ length: 20 }, (_, i) => tag(i, 'module:' + camp.modules[3 + (i % 4)]!.id))
  const history: AgentSegment[] = []
  for (let i = 0; i < 300; i++) history.push({ agentId: 'h' + String(i % 120), role: 'translator', display: 'Translator', station: 'module:' + camp.modules[i % 7]!.id, from: new Date(T0 - (300 - i) * 20000).toISOString(), to: i > 280 ? null : new Date(T0 - (300 - i) * 20000 + 15000).toISOString(), outcome: i > 280 ? 'running' : i % 17 === 0 ? 'failed' : 'done', parent: 'root', retryOf: null })
  snap.team.history = history
  const map = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 } }, 120)
  const timeline = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline' }, 120)
  const timelineTick = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline' }, 120, true, 1000)
  const docked = measure(snap, { paneWidth: 420 }, 120)
  const coldTimeline = measureCold(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline' }, 40)
  // A new snapshot whose campaign really changed every frame (one queued unit starts compiling in
  // module 4, a different one each frame): the campaign block is rebuilt, unchanged modules keep
  // their grouping, the timeline base stays (same history).
  const queuedAt = states.indexOf('queued')
  const moveUnit = (s: AidlcSnapshot, i: number) => {
    const c = s.campaign!
    const at = queuedAt + (i % 200)
    c.units = c.units!.slice(0, at) + UNIT_CHARS.compiling + c.units!.slice(at + 1)
    c.totals = { ...c.totals, queued: c.totals.queued - 1, in_progress: c.totals.in_progress + 1 }
  }
  const churnTimeline = measureCold(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline' }, 40, moveUnit)
  const churnDocked = measureCold(snap, { paneWidth: 420 }, 40, moveUnit)
  // The 300-unit module selected (its view lists every unit): in the inspector full screen and in the
  // layer docked, on activity-only frames and with one of its units moved every frame (its rows are
  // made again for the new campaign block; every unit that did not move keeps its row object).
  const big = camp.modules[2]!
  assert.equal(big.total, 300)
  const bigAt = sizes[0]! + sizes[1]!
  const modFull: Partial<PaneUi> = { paneWidth: 1440, mapBox: { w: 784, h: 779 }, sel: 'mod:' + big.id }
  const modDocked: Partial<PaneUi> = { paneWidth: 420, layer: 'modlist:' + big.id }
  const moveInModule = (s: AidlcSnapshot, i: number) => {
    const c = s.campaign!
    const at = bigAt + (i % big.total)
    c.units = c.units!.slice(0, at) + UNIT_CHARS.compiling + c.units!.slice(at + 1)
    c.totals = { ...c.totals, verified: c.totals.verified - 1, in_progress: c.totals.in_progress + 1 }
  }
  const modViewFull = measure(snap, modFull, 120)
  const modViewDocked = measure(snap, modDocked, 120)
  const modMovedFull = measureCold(snap, modFull, 40, moveInModule)
  const modMovedDocked = measureCold(snap, modDocked, 40, moveInModule)
  const mv = derive({ ...paneInput(snap, true), tree: treeFor(snap) }, modFull, NOW).view
  assert.equal(mv.inspector.selection?.kind === 'mod' ? mv.inspector.selection.units.length : -1, 300, 'the module view lists every unit')
  const lv = derive({ ...paneInput(snap, false), tree: treeFor(snap) }, modDocked, NOW).view
  assert.equal(lv.layer?.view.kind === 'mod' ? lv.layer.view.units.length : -1, 300, 'the module list layer lists every unit')
  console.log(`derive p95 at 200 tasks, 300 segments, 1,800 units: map ${map.toFixed(3)} ms, timeline ${timeline.toFixed(3)} ms, timeline tick frames ${timelineTick.toFixed(3)} ms, docked ${docked.toFixed(3)} ms; a new snapshot every frame: timeline ${coldTimeline.toFixed(3)} ms; a unit moved every frame: timeline ${churnTimeline.toFixed(3)} ms, docked ${churnDocked.toFixed(3)} ms; the 300-unit module selected: full ${modViewFull.toFixed(3)} ms, docked layer ${modViewDocked.toFixed(3)} ms, a unit of it moved every frame: full ${modMovedFull.toFixed(3)} ms, docked layer ${modMovedDocked.toFixed(3)} ms`)
  for (const [name, ms] of [['map', map], ['timeline', timeline], ['timeline tick frames', timelineTick], ['docked', docked], ['cold timeline', coldTimeline], ['unit moved, timeline', churnTimeline], ['unit moved, docked', churnDocked], ['module view, full', modViewFull], ['module layer, docked', modViewDocked], ['module unit moved, full', modMovedFull], ['module unit moved, docked layer', modMovedDocked]] as const) assert.ok(ms < 20, `${name} p95 ${ms.toFixed(2)} ms`)
})

/**
 * The general path at 200 tasks (no campaign): task lanes, Up next and Complete rows (all shown),
 * plan-column milestone groups, task stations with windowing, 300 history segments, 20 agents.
 */
function generalAt200(): AidlcSnapshot {
  const snap = generalSnapshot()
  const waves = ['Wave 1', 'Wave 2', 'Wave 3']
  snap.tasks = Array.from({ length: 200 }, (_, i) => {
    const id = 1000 + i
    const status = i < 60 ? 'complete' as const : i < 75 ? 'in_progress' as const : 'pending' as const
    const g = status === 'complete' ? gates(every('pass')) : status === 'in_progress' ? gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: i % 4 ? 'running' : 'fail' }) : gates({ intake: 'pass', design: 'pass', planning: 'pass' })
    return task(id, { status, milestone: waves[Math.floor(i / 67)]!, depends_on: i >= 75 && i % 5 === 0 ? [id - 1] : [], deps_complete: !(i >= 75 && i % 5 === 0), gates: g, commit: status === 'complete' ? 'abcdef1234' : null })
  })
  snap.plan!.milestones = waves.map((name, w) => {
    const ids = snap.tasks!.filter(t => t.milestone === name).map(t => t.id)
    return { name, due: '2026-11-2' + String(w), tasks: ids, complete: snap.tasks!.filter(t => t.milestone === name && t.status === 'complete').length, members: ids.length, overdue: false }
  })
  snap.plan!.progress = { complete: 60, members: 200 }
  const flight = snap.tasks!.filter(t => t.status === 'in_progress').map(t => 'task:' + String(t.id))
  snap.team.live = Array.from({ length: 20 }, (_, i) => tag(i, i < 2 ? '' : flight[i % flight.length]!)).map(t => (t.station === '' ? { ...t, station: null } : t))
  const history: AgentSegment[] = []
  for (let i = 0; i < 300; i++) {
    const done = i < 280
    history.push({ agentId: 'h' + String(i % 120), role: 'python-developer', display: 'Python developer', station: 'task:' + String(1000 + (i % 75)), from: new Date(T0 - (300 - i) * 20000).toISOString(), to: done ? new Date(T0 - (300 - i) * 20000 + 15000).toISOString() : null, outcome: done ? (i % 17 === 0 ? 'failed' : 'done') : 'running', parent: 'root', retryOf: null })
  }
  snap.team.history = history
  return snap
}

test('derive on the general path at 200 tasks, 300 history segments and 20 agents: within 10 ms p95 (x2 for noise)', () => {
  const snap = generalAt200()
  const docked = measure(snap, { paneWidth: 420, completeAll: true }, 120)
  const map = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, completeAll: true }, 120)
  const timeline = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline', completeAll: true }, 120)
  const timelineTick = measure(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline', completeAll: true }, 120, true, 1000)
  const snapshotOnly = measure(snap, { paneWidth: 420, completeAll: true }, 120, false)
  const coldDocked = measureCold(snap, { paneWidth: 420, completeAll: true }, 40)
  const coldMap = measureCold(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, completeAll: true }, 40)
  const coldTimeline = measureCold(snap, { paneWidth: 1440, mapBox: { w: 784, h: 779 }, view: 'timeline', completeAll: true }, 40)
  console.log(`derive p95 general at 200 tasks, 300 segments, 20 agents: docked ${docked.toFixed(3)} ms, map ${map.toFixed(3)} ms, timeline ${timeline.toFixed(3)} ms, timeline tick frames ${timelineTick.toFixed(3)} ms, docked without a tree ${snapshotOnly.toFixed(3)} ms; a new snapshot every frame: docked ${coldDocked.toFixed(3)} ms, map ${coldMap.toFixed(3)} ms, timeline ${coldTimeline.toFixed(3)} ms`)
  for (const [name, ms] of [['docked', docked], ['map', map], ['timeline', timeline], ['timeline tick frames', timelineTick], ['docked without a tree', snapshotOnly], ['cold docked', coldDocked], ['cold map', coldMap], ['cold timeline', coldTimeline]] as const) assert.ok(ms < 20, `${name} p95 ${ms.toFixed(2)} ms`)
  // The run is the general path: lanes, both lists and the plan column are all built.
  const v = derive({ ...paneInput(snap, false), tree: treeFor(snap) }, { paneWidth: 420, completeAll: true }, NOW).view
  assert.equal(v.complete.rows.length, 60)
  assert.equal(v.upNext.rows.length, 125)
  assert.equal(v.plan.groups.length, 3)
  assert.ok(v.lanes.length >= 15)
})
