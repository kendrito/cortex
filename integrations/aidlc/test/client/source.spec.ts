/**
 * The per-body PaneSource (MASTER-PLAN A.4, D.1 "Hidden tab"): it adds the body's host flags to the
 * Session's feed, notifies once per feed notification, holds while hidden and sends one notification on
 * return, and keeps the input object when nothing the pane reads changed. The registry shares one feed
 * per Session and keeps it across a remount.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { validatePaneInput } from '../../src/contract/index.js'
import { FeedRegistry, RELEASE_GRACE_MS, UNHELD_GRACE_MS } from '../../src/client/registry.js'
import { BodySource } from '../../src/client/source.js'
import { FakeFetch, FakeFrames, FakeTimers, fullResponse, json, makeFeed, settle, snapshotAt, split, EMPTY_LIST, Box } from './helpers.js'

const general = split(snapshotAt('scn=general&at=24'))
const HOST = { fullscreen: false, visible: true, reducedMotion: false }

describe('BodySource', () => {
  it("composes a valid PaneInput with the body's own host flags", async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    const src = new BodySource(f.feed, HOST)
    let n = 0
    src.subscribe(() => { n++ })
    f.feed.setLive(general.live)
    f.feed.setMeta({ title: 'Billing export', running: true, modelLabel: 'flash' })
    await settle(); f.frames.flush()
    const input = src.get()
    assert.ok(input.snapshot)
    assert.equal(input.host.fullscreen, false)
    assert.equal(input.session.title, 'Billing export')
    const v = validatePaneInput(input)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    assert.ok(n >= 1)
    const same = src.get()
    f.frames.flush()
    assert.equal(src.get(), same, 'no change, same object')
    src.setHost({ fullscreen: true })
    assert.equal(src.get().host.fullscreen, true)
    assert.equal(src.get().snapshot, same.snapshot, 'the snapshot keeps its identity across a host change')
    f.feed.dispose()
  })

  it('holds while hidden and sends one notification on return', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    const src = new BodySource(f.feed, HOST)
    let n = 0
    src.subscribe(() => { n++ })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const n0 = n
    src.setHost({ visible: false })
    assert.equal(n, n0 + 1, 'the hidden flip itself is told')
    f.feed.setMeta({ title: 'a', running: true, modelLabel: null }); f.frames.flush()
    f.feed.setMeta({ title: 'b', running: true, modelLabel: null }); f.frames.flush()
    assert.equal(n, n0 + 1, 'nothing while hidden')
    assert.equal(src.holding, true)
    src.setHost({ visible: true })
    assert.equal(n, n0 + 2, 'one notification on return')
    assert.equal(src.get().session.title, 'b', 'with the current input')
    f.feed.dispose()
  })
})

describe('FeedRegistry', () => {
  function rig() {
    const fetch = new FakeFetch()
    fetch.handler = () => json(fullResponse(general.body))
    const deferred: (() => void)[] = []
    const delays: number[] = []
    const frames = new FakeFrames()
    const reg = new FeedRegistry(id => ({ sessionId: id, fetch: fetch.fetch, list: new Box(EMPTY_LIST), timers: new FakeTimers(), frame: frames.frame }), (fn, ms) => { deferred.push(fn); delays.push(ms); return deferred.length }, () => undefined)
    return { reg, fetch, frames, delays, runDeferred: () => { const d = deferred.splice(0); for (const fn of d) fn() } }
  }

  it('one feed per Session, shared by every holder', () => {
    const { reg } = rig()
    const a = reg.get('s1'); const release1 = reg.hold('s1'); const release2 = reg.hold('s1')
    assert.equal(reg.get('s1'), a)
    assert.notEqual(reg.get('s2'), a)
    release1(); release2(); reg.dispose()
  })

  it('a release followed by a new hold keeps the feed; the last release drops it on the next turn', () => {
    const { reg, runDeferred } = rig()
    const a = reg.get('s1')
    const release = reg.hold('s1')
    release()
    const again = reg.hold('s1')
    runDeferred()
    assert.equal(reg.get('s1'), a, 'kept across a remount')
    again()
    again() // idempotent
    runDeferred()
    assert.equal(reg.size, 0)
    reg.dispose()
  })

  it('a feed created by a render that never committed is dropped', () => {
    const { reg, runDeferred } = rig()
    reg.get('s9')
    runDeferred()
    assert.equal(reg.size, 0)
    reg.dispose()
  })

  it('a feed nobody holds yet gets a long grace, renewed by every read; a release gets the short one', () => {
    const { reg, delays, runDeferred } = rig()
    const a = reg.get('s1')
    assert.deepEqual(delays, [UNHELD_GRACE_MS])
    assert.ok(UNHELD_GRACE_MS >= 2000, 'long enough for a render that yields across tasks')
    assert.equal(reg.get('s1'), a)
    assert.deepEqual(delays, [UNHELD_GRACE_MS, UNHELD_GRACE_MS], 'a second read renews it')
    const release = reg.hold('s1')
    assert.equal(reg.get('s1'), a)
    assert.equal(delays.length, 2, 'a held feed schedules nothing on read')
    runDeferred()
    assert.equal(reg.get('s1'), a, 'the replaced and the cancelled sweeps do nothing')
    release()
    assert.equal(delays[delays.length - 1], RELEASE_GRACE_MS)
    runDeferred()
    assert.equal(reg.size, 0)
    assert.equal(a.isDisposed, true)
    reg.dispose()
  })

  it("a sweep that runs between the render's read and the hold leaves the holder on a live feed", async () => {
    const { reg, fetch, frames, runDeferred } = rig()
    const a = reg.get('s1') // the render reads feed A
    runDeferred() // the sweep task runs before the commit
    assert.equal(a.isDisposed, true)
    const release = reg.hold('s1') // the commit
    const b = reg.get('s1')
    assert.notEqual(b, a, 'the hold made the Session a new feed')
    assert.equal(b.isDisposed, false)
    runDeferred()
    assert.equal(reg.get('s1'), b, 'the held feed is never swept')
    let told = 0
    const off = b.subscribe(() => { told++ })
    b.setLive(general.live)
    await settle(); frames.flush()
    assert.ok(b.get().snapshot, 'B publishes a snapshot')
    assert.ok(told >= 1, 'and tells its subscribers')
    assert.equal(fetch.sinces().filter(s => s === -1).length, 2, "A's read was dropped, B read once")
    off(); release(); reg.dispose()
  })

  it('after dispose, a read makes no feed, starts no fetch and leaves nothing behind', async () => {
    const { reg, fetch, delays, runDeferred } = rig()
    reg.dispose()
    const n0 = delays.length
    const f = reg.get('s1')
    assert.equal(f.isDisposed, true, 'the late read gets a feed disposed from birth')
    assert.equal(reg.size, 0, 'nothing is stored')
    const release = reg.hold('s1')
    assert.equal(reg.size, 0, 'a late hold stores nothing either')
    release(); release()
    assert.equal(delays.length, n0, 'no sweep is armed')
    await settle(); runDeferred()
    assert.equal(fetch.requests.length, 0, 'no fetch was started')
    assert.equal(f.stats.fetches, 0)
    f.setLive(general.live); f.retry(); f.reconnect()
    await settle()
    assert.equal(fetch.requests.length, 0, 'and none later')
    assert.equal(f.get().snapshot, null)
    assert.equal(reg.isDisposed, true)
  })

  it('reconnect reaches every live feed', async () => {
    const { reg, fetch } = rig()
    const r1 = reg.hold('s1'); const r2 = reg.hold('s2')
    await settle()
    reg.forEach(f => { f.reconnect() })
    await settle()
    assert.equal(fetch.sinces().filter(s => s === -1).length, 4)
    r1(); r2(); reg.dispose()
  })
})
