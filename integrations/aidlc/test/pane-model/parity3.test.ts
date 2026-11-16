process.env.TZ = 'UTC'
/**
 * A09 parity round 3 fixes (notes/A03.md round 11): the first-paint handoff age counts steps that
 * only changed what agents were doing (the tree's activity times), agent elapsed times use the
 * derive's own clock (not the 1 Hz tick), and a new snapshot object with equal content keeps the
 * campaign, parked and timeline parts (content interning, D.1 cold path).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { derive } from '../../src/pane/model/index.js'
import type { AgentRowView, DeriveResult, ModelMemo, PaneUi, PaneView } from '../../src/pane/model/index.js'
import { DEMO_LINGER, DevSource, parseParams } from '../../src/pane/dev/index.js'
import type { Timers } from '../../src/pane/dev/index.js'
import { AT, generalSnapshot, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { T0, treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULL = (w = 1440, h = 900): Partial<PaneUi> => ({ paneWidth: w, mapBox: { w: w - 656, h: h - 121 } })
const FOLDS: Partial<PaneUi> = { lingerMs: DEMO_LINGER.doneMs, failedLingerMs: DEMO_LINGER.failedMs }

function input(snap: AidlcSnapshot | null, opts: { full?: boolean; tree?: PaneInput['tree'] } = {}): PaneInput {
  const p = paneInput(snap, opts.full ?? false)
  return { ...p, tree: opts.tree === undefined ? (snap ? treeFor(snap) : null) : opts.tree }
}

/** Every agent row of the lanes (in flight, Up next, Complete), by agent id. */
function rowOf(v: PaneView, id: string): AgentRowView | undefined {
  for (const l of [...v.lanes, ...v.upNext.rows, ...v.complete.rows]) {
    const r = l.agents.find(a => a.id === id)
    if (r) return r
  }
  return undefined
}

/** Deterministic timers for the dev source (runs due callbacks in time order). */
class Clock implements Timers {
  t = 0
  private seq = 0
  private queue = new Map<number, { at: number; fn: () => void }>()
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.seq; this.queue.set(id, { at: this.t + Math.max(0, ms), fn }); return id }
  clearTimeout(handle: unknown): void { this.queue.delete(handle as number) }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.queue) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))) next = e
      if (next === undefined) break
      this.queue.delete(next[0]); this.t = Math.max(this.t, next[1].at); next[1].fn()
    }
    this.t = end
  }
}

/** The dev source booted as the parity shots boot it (the picture is taken 1.3 s after boot). */
function boot(query: string) {
  const timers = new Clock()
  const src = new DevSource({ params: parseParams(query), timers })
  timers.advance(1300)
  return src
}

test('first paint: a step that only changed activity text still counts (tree activity times), so an old handoff tag is hidden', () => {
  const s = generalSnapshot()
  // The d1 handoff at 14:01, the snapshot at 14:02: one step, the tag shows (parity2).
  s.team.edges = s.team.edges.map(e => (e.to === 'd1' ? { ...e, at: '2026-11-13T14:01:00.000Z' } : e))
  const lane42 = (v: PaneView) => v.lanes.find(l => l.key === 't:42')!
  const fromD1 = (v: PaneView) => lane42(v).agents.find(a => a.id === 'd1')!.from
  assert.equal(fromD1(derive(input(s), {}, NOW).view), 'from Test author')
  // A middle step at 14:01:30 that only changed what an agent is doing (no snapshot time): two steps.
  const mid = Date.parse('2026-11-13T14:01:30.000Z')
  const tree = treeFor(s, { d2: { activity: { tool: 'shell', text: 'Writing backfill/resume.py', since: mid }, recent: [{ text: 'Writing backfill/resume.py', at: mid }] } })
  assert.equal(fromD1(derive(input(s, { tree }), {}, NOW).view), null, 'two steps after the handoff: hidden (mockup r.step - handoffFrom.step < 2)')
  // The same time in a node recent list only (not the current activity) counts as well.
  const tree2 = treeFor(s, { d2: { recent: [{ text: 'Writing backfill/resume.py', at: mid }, { text: 'Working on d2', at: T0 }] } })
  assert.equal(fromD1(derive(input(s, { tree: tree2 }), {}, NOW).view), null)
  // A tree time inside the handoff step or the snapshot step adds no step.
  const same = treeFor(s, { d2: { activity: { tool: 'shell', text: 'Writing backfill/resume.py', since: NOW - 300 }, recent: [{ text: 'x', at: Date.parse('2026-11-13T14:01:00.400Z') }] } })
  assert.equal(fromD1(derive(input(s, { tree: same }), {}, NOW).view), 'from Test author')
})

test('general at=31: the lingering failure classifier has no "from" tag; at=29 it still has one (mockup whoHTML)', () => {
  for (const [at, want] of [[29, 'from Database developer'], [31, null]] as const) {
    const src = boot(`scn=general&at=${String(at)}&speed=0.5`)
    const run = src.player.run!
    const hf = run.agents.find(a => a.id === 'c1')?.handoffFrom
    assert.ok(hf, `at ${String(at)}: the mock has c1 with its handoff`)
    const mockShows = run.step - hf.step < 2
    for (const ui of [{ ...FOLDS, completeAll: true }, { ...FOLDS, ...FULL() }] as Partial<PaneUi>[]) {
      const p = src.get()
      const v = derive(ui.mapBox ? { ...p, host: { ...p.host, fullscreen: true } } : p, ui, src.clock()).view
      const row = rowOf(v, 'c1')
      assert.ok(row, `at ${String(at)}: c1 is a row`)
      assert.equal(row.from, want, `at ${String(at)}: c1 from`)
      assert.equal(row.from != null, mockShows, `at ${String(at)}: the same as the mock`)
    }
  }
})

test('agent elapsed times use the derive clock, not the 1 Hz tick (mockup fmtDur(liveClock() - startedAt))', () => {
  const s = generalSnapshot()
  const tree = treeFor(s, { d1: { startedAt: T0 } })
  // 120.7 s after the start: the mockup reads 2m 01s; a floored tick would read 2m 00s.
  const v = derive(input(s, { tree }), {}, NOW + 700).view
  assert.equal(rowOf(v, 'd1')!.elapsed, '2m 01s')
  // A frozen clock (paused run) with a sub-second part reads the same.
  const paused = structuredClone(s)
  paused.run = { ...paused.run!, state: 'paused' }
  assert.equal(rowOf(derive(input(paused, { tree }), {}, NOW + 700).view, 'd1')!.elapsed, '2m 01s')
  // Frames inside one rounding step keep the row object.
  const a = derive(input(s, { tree }), {}, NOW + 600)
  const b = derive(input(s, { tree }), {}, NOW + 900, a.memo)
  assert.equal(b.view.lanes.find(l => l.key === 't:42'), a.view.lanes.find(l => l.key === 't:42'))
})

test('a new snapshot object with equal content keeps the campaign, parked list and timeline (content interning, D.1)', () => {
  const ui: Partial<PaneUi> = { ...FULL(), view: 'timeline' }
  const s = translationSnapshot()
  const a = derive(input(s, { full: true }), ui, NOW)
  assert.ok(a.view.campaign && a.view.timeline)
  const copy = structuredClone(s)
  copy.rev += 1
  const b = derive(input(copy, { full: true }), ui, NOW + 100, a.memo)
  assert.equal(b.view.campaign, a.view.campaign)
  assert.equal(b.view.parked, a.view.parked)
  assert.equal(b.view.timeline, a.view.timeline, 'the same history, edges and tick: the same timeline')
  // The same source snapshot again (a warm frame) keeps them too.
  const c = derive(input(copy, { full: true }), ui, NOW + 200, b.memo)
  assert.equal(c.view.campaign, a.view.campaign)
  // Changed content is never interned: a module that gained a verified unit shows it.
  const moved = structuredClone(copy)
  moved.rev += 1
  const m0 = moved.campaign!.modules[0]!
  moved.campaign!.modules[0] = { ...m0, verified: m0.verified + 1 }
  const d = derive(input(moved, { full: true }), ui, NOW + 300, c.memo)
  assert.notEqual(d.view.campaign, a.view.campaign)
  assert.equal(d.view.campaign!.wafer!.rows.find(r => r.key === m0.id)!.verified, m0.verified + 1)
  // A history segment more changes the timeline.
  const more = structuredClone(moved)
  more.rev += 1
  more.team.history.push({ agentId: 'zz', role: 'translator', display: 'Translator', station: null, from: new Date(NOW - 5000).toISOString(), to: null, outcome: 'running', parent: 'root', retryOf: null })
  const e = derive(input(more, { full: true }), ui, NOW + 400, d.memo)
  assert.notEqual(e.view.timeline, d.view.timeline)
})

test('interning never changes the view: every frame equals a derive made with an empty cache', () => {
  const frames: [AidlcSnapshot, Partial<PaneUi>, boolean][] = []
  const g = generalSnapshot(); const t = translationSnapshot()
  for (const [snap, ui, full] of [[g, FULL(), true], [g, { ...FULL(), view: 'timeline' }, true], [g, {}, false], [t, FULL(), true], [t, { ...FULL(), view: 'timeline' }, true], [t, {}, false]] as const) {
    frames.push([snap, ui, full])
    const copy = structuredClone(snap); copy.rev += 1
    frames.push([copy, ui, full])
    const changed = structuredClone(copy); changed.rev += 1
    changed.team.edges = changed.team.edges.slice(0, -1)
    frames.push([changed, ui, full])
  }
  let memo: ModelMemo | null = null
  frames.forEach(([snap, ui, full], i) => {
    const now = NOW + i * 1000
    const r: DeriveResult = derive(input(snap, { full }), ui, now, memo)
    const fresh = derive(input(snap, { full }), ui, now, memo ? { ...memo, parts: new Map(), view: null } : null).view
    assert.deepEqual(r.view, fresh, `frame ${String(i)}`)
    memo = r.memo
  })
})

test('a snapshot changed in place after it was interned is read again (rev, at, team.live), equal to an empty part cache', () => {
  const s = generalSnapshot()
  s.team.live.push({ agentId: 't1', role: 'test-author', display: 'Test author', glyph: 'test', station: 'task:42', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  let r: DeriveResult = derive(input(s, { tree: treeFor(s, { t1: { status: 'completed', endedAt: NOW - 100 } }) }), {}, NOW)
  // B: a structured clone with equal history and edges, so derive works on an interned copy of it.
  const b = structuredClone(s)
  b.team.live[0] = { ...b.team.live[0]!, agentId: 'd1b', handoffFrom: 't1' }
  b.rev = s.rev + 1
  // d2 has no tag in the tree, so its tag (and handoff) comes from the snapshot, team.live.
  const tree = treeFor(b, { t1: { status: 'completed', endedAt: NOW - 100 }, d2: { tag: null } })
  let i = 0
  const step = (label: string) => {
    i++
    const now = NOW + i * 10
    const next = derive(input(b, { tree }), {}, now, r.memo)
    const fresh = derive(input(b, { tree }), {}, now, { ...r.memo, parts: new Map(), view: null }).view
    assert.deepEqual(next.view, fresh, label)
    r = next
    return next.view
  }
  assert.equal(rowOf(step('rev + 1, a new object'), 'd1b')!.from, 'from Test author')
  // In place: one revision more and a new time; the tag still shows (one revision since the handoff).
  b.rev += 1
  b.at = new Date(NOW + 60000).toISOString()
  assert.equal(rowOf(step('rev + 2 and a new at, in place'), 'd1b')!.from, 'from Test author')
  // In place: two revisions since the handoff, the tag hides (derive.test "two snapshot revisions").
  b.rev += 1
  assert.equal(rowOf(step('rev + 3, in place'), 'd1b')!.from, null)
  // The same object again with nothing changed: the fast path, still the same view.
  const warm = r.view
  assert.equal(step('unchanged'), warm)
  // In place: team.live replaced, d2 is now handed off from the Correctness reviewer (no rev change).
  b.team.live = b.team.live.map(l => l.agentId === 'd2' ? { ...l, handoffFrom: 'r1' } : l)
  assert.equal(rowOf(step('team.live replaced, in place'), 'd2')!.from, 'from Correctness reviewer')
  // In place again: another handoff for d2 together with a rev bump.
  b.team.live = b.team.live.map(l => l.agentId === 'd2' ? { ...l, handoffFrom: 'd1b' } : l)
  b.rev += 1
  assert.equal(rowOf(step('team.live replaced with rev + 1, in place'), 'd2')!.from, 'from Python developer')
})
