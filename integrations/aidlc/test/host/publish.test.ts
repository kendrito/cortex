// Patch ring, snapshot answers and tick coalescing (MASTER-PLAN A.3 Publishing, A.5 items 1 and 3a, D.2).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyResponse, PATCH_RING } from '../../src/contract/index.js'
import type { AidlcBody, BodyBlock, SnapshotPatch } from '../../src/contract/index.js'
import { PatchRing, RateWindow, SampleWindow, TickLimiter } from '../../src/host/publish.js'
import { MemoryWorkspaceFs, SnapshotBuilder } from '../../src/snapshot/index.js'
import type { HostState } from '../../src/snapshot/index.js'
import { generalWorkspace, rooted } from '../fixtures/workspaces/general.js'
import { AT, manualClock, ROOT } from './helpers.js'

const host = (n: number): HostState => ({
  at: new Date(Date.parse(AT) + n * 1000).toISOString(), today: '2026-11-13',
  kit: { ok: true, version: '0.2.0', source: 'bundled', python: '3.12.4', warning: null, as_of: null },
  guards: { failOpen: n, denied: 0, lastDenial: null },
})

/** A real builder over the general workspace; each step changes the guard counter (a real block change). */
async function chain(steps: number): Promise<{ ring: PatchRing; bodies: AidlcBody[] }> {
  const builder = new SnapshotBuilder({ root: ROOT, fs: new MemoryWorkspaceFs(rooted(generalWorkspace())) })
  const ring = new PatchRing()
  const bodies: AidlcBody[] = []
  const first = await builder.refresh({}, host(0))
  ring.reset(first.body)
  bodies.push(first.body)
  for (let i = 1; i <= steps; i++) {
    const next = builder.rebuildFromCache({}, host(i))!
    assert.ok(next.patch !== null)
    ring.push(next.patch, next.body)
    bodies.push(next.body)
  }
  return { ring, bodies }
}

test('since -1 and since newer than the body get the full body; since = rev gets an empty answer', async () => {
  const { ring, bodies } = await chain(3)
  const last = bodies.at(-1)!
  const full = ring.response('e1', -1)
  assert.equal(full.kind, 'full')
  assert.equal(full.full, last)
  assert.equal(ring.response('e1', last.rev + 5).kind, 'full')
  const empty = ring.response('e1', last.rev)
  assert.deepEqual({ kind: empty.kind, full: empty.full, patches: empty.patches, rev: empty.rev }, { kind: 'empty', full: null, patches: [], rev: last.rev })
})

test('since inside the ring gets the chained patches, and applying them gives the host body', async () => {
  const { ring, bodies } = await chain(5)
  const reader = bodies[2]!
  const answer = ring.response('e1', reader.rev)
  assert.equal(answer.kind, 'patch')
  assert.equal(answer.patches.length, 3)
  assert.equal(answer.patches[0]!.base, reader.rev)
  const { kind, ...response } = answer
  void kind
  const applied = applyResponse({ epoch: 'e1', rev: reader.rev, body: reader }, response)
  assert.equal(applied.kind, 'patched')
  assert.deepEqual((applied as { state: { body: AidlcBody } }).state.body, bodies.at(-1))
})

test('ring overflow and another host start get the full body', async () => {
  const { ring, bodies } = await chain(PATCH_RING + 3)
  assert.equal(ring.length, PATCH_RING)
  assert.equal(ring.response('e1', bodies[1]!.rev).kind, 'full')
  assert.equal(ring.response('e1', bodies[3]!.rev).kind, 'patch')
  assert.equal(ring.response('e2', bodies.at(-2)!.rev, 'e1').kind, 'full')
  assert.equal(ring.response('e2', bodies.at(-2)!.rev, 'e2').kind, 'patch')
})

test('a patch that does not continue the chain resets it (a reader never gets a broken chain)', async () => {
  const { ring, bodies } = await chain(2)
  const last = bodies.at(-1)!
  const stray: SnapshotPatch = { v: 1, rev: last.rev + 10, base: last.rev + 9, at: AT }
  ring.push(stray, { ...last, rev: last.rev + 10 })
  assert.equal(ring.length, 1)
  assert.equal(ring.response('e1', last.rev).kind, 'full')
})

test('ticks: the first change goes at once, a burst inside one second gives one more tick with the union of blocks', () => {
  const clock = manualClock()
  const ticks: { rev: number; blocks: BodyBlock[] }[] = []
  const limiter = new TickLimiter((rev, blocks) => ticks.push({ rev, blocks }), clock)
  limiter.note(1, ['tasks'])
  assert.deepEqual(ticks, [{ rev: 1, blocks: ['tasks'] }])
  for (let i = 0; i < 50; i++) { clock.advance(10); limiter.note(2 + i, i % 2 === 0 ? ['health'] : ['now']) }
  assert.equal(ticks.length, 1)
  assert.equal(clock.pending(), 1)
  clock.advance(1_000)
  assert.equal(ticks.length, 2)
  assert.equal(ticks[1]!.rev, 51)
  assert.deepEqual([...ticks[1]!.blocks].sort(), ['health', 'now'])
  assert.equal(limiter.coalesced, 49)
  // Idle: no timer is left running.
  assert.equal(clock.pending(), 0)
  clock.advance(5_000)
  limiter.note(60, ['plan'])
  assert.equal(ticks.length, 3)
})

test('ticks: at most one per second under steady churn, and flush on dispose keeps the last change', () => {
  const clock = manualClock()
  const ticks: number[] = []
  const limiter = new TickLimiter(rev => ticks.push(rev), clock)
  for (let i = 1; i <= 100; i++) { limiter.note(i, ['tasks']); clock.advance(100) }
  assert.ok(ticks.length <= 11, `${String(ticks.length)} ticks in 10 s`)
  limiter.note(500, ['tasks'])
  limiter.flush()
  assert.equal(ticks.at(-1), 500)
  limiter.dispose()
  assert.equal(clock.pending(), 0)
})

test('sample window: median and max over the last values, count and total over all of them', () => {
  const empty = new SampleWindow(4)
  assert.deepEqual([empty.median(), empty.max(), empty.count, empty.total], [0, 0, 0, 0])
  const w = new SampleWindow(4)
  for (const v of [5, 1, 3]) w.record(v)
  assert.deepEqual([w.median(), w.max()], [3, 5])
  w.record(10)
  assert.equal(w.median(), 4, 'even count: the mean of the two middle values')
  // The window keeps the last 4: 1, 3, 10, 2 (the 5 left).
  w.record(2)
  assert.deepEqual([w.median(), w.max(), w.count, w.total], [2.5, 10, 5, 21])
  w.record(Number.NaN)
  w.record(Number.POSITIVE_INFINITY)
  assert.deepEqual([w.count, w.total], [5, 21], 'a value that is not finite is not recorded')
})

test('rate window: events in the last minute, and the most any sliding minute held', () => {
  const rate = new RateWindow(60_000)
  assert.deepEqual([rate.count(0), rate.most, rate.total], [0, 0, 0])
  for (let t = 0; t < 60_000; t += 10_000) rate.note(t)
  assert.deepEqual([rate.count(59_999), rate.most], [6, 6])
  // The first event leaves the window at 60 s; the next one makes 6 again, never 7.
  rate.note(60_000)
  assert.deepEqual([rate.count(60_000), rate.most, rate.total], [6, 6, 7])
  for (let i = 0; i < 4; i++) rate.note(61_000)
  assert.equal(rate.most, 10)
  assert.equal(rate.count(200_000), 0, 'a quiet minute counts nothing')
  assert.equal(rate.most, 10, 'the maximum stays')
  for (let i = 0; i < 5_000; i++) rate.note(300_000 + i * 100)
  assert.equal(rate.count(300_000 + 4_999 * 100), 600, 'one event every 100 ms: 600 a minute')
})
