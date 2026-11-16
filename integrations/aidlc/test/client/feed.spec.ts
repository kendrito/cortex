/**
 * The real source's body fetch and composition (MASTER-PLAN A.5 items 3a and 4, D.1 "Update coalescing"):
 * first read and reconnect with since=-1, single flight with exactly one more, epoch and base checks,
 * a projection rev that goes back or comes again reads again (defects S2-6),
 * stale mark and retry (next tick or 5 s, three times), the stale mark while the connection is lost
 * (L3-av1), the off body, the load-failed flag, a session the host has not opened (L4-aw1: its own card and
 * a quiet poll, never the load-failed card), a body the switched-off plugin left (S2-10), one
 * notification per frame for a burst of 500 frames, identity of untouched parts, nothing in storage.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { validateSnapshot } from '../../src/contract/index.js'
import type { AidlcLive, NowCard, SnapshotResponse } from '../../src/contract/index.js'
import { CHIP, derive, NOW } from '../../src/pane/model/index.js'
import { chipFor } from '../../src/client/chip.js'
import * as ROUTE_NAMES from '../../src/contract/routes.js'
import { LOAD_FAIL_MS, MAX_RETRIES, READ_LIMIT_MS, NO_SESSION_CODE, NO_SESSION_KEY, NO_SESSION_POLL_MS, OFFLINE_GRACE_MS, OFFLINE_REASON, PLUGIN_OFF_KEY, RETRY_MS, watchConnectionState } from '../../src/client/feed.js'
import { NO_SESSION, WIRE } from '../../src/client/strings.js'
import { Box, EMPTY_LIST, fullResponse, json, makeFeed, renamePatch, settle, snapshotAt, split } from './helpers.js'
import type { ListState } from '../../src/client/ctx.js'

const general = split(snapshotAt('scn=general&at=24'))

/** The general body before any gate check ran (Intake, or any run right after a restart): no checked time. */
const unchecked = { ...general.body, health: { ...general.body.health, check: { result: 'never' as const, as_of: null, head: null, failing_hard: [], gates: {} } } }
/** What the pane derives from a feed snapshot (N8: the out-of-date flag the Now card and the facts line read). */
const paneOf = (snapshot: NonNullable<ReturnType<ReturnType<typeof makeFeed>['feed']['get']>['snapshot']>) =>
  derive({ snapshot, tree: null, session: { id: 's1', title: 't', running: false, modelLabel: null }, host: { fullscreen: false, visible: true, reducedMotion: false } }, {}, 1_700_000_000_000).view

function liveAt(rev: number, base: AidlcLive = general.live): AidlcLive {
  return { ...base, rev }
}

describe('first paint', () => {
  it('reads the whole body with since=-1, and composes the snapshot once the projection is in', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    assert.deepEqual(f.fetch.sinces(), [-1])
    assert.equal(f.fetch.requests[0]!.url.startsWith('/api/aidlc/snapshot?session=s1&since=-1'), true)
    await settle(); f.frames.flush()
    assert.equal(f.feed.get().snapshot, null, 'no snapshot without the projection')
    f.feed.setLive(general.live)
    f.frames.flush()
    const snap = f.feed.get().snapshot
    assert.ok(snap)
    assert.equal(snap.session.id, 's1')
    assert.equal(snap.rev, general.body.rev)
    assert.equal(snap.team, general.live.team, 'live fields come from the projection by identity')
    // The fetched body went through JSON, so its blocks equal the source body by value, not by identity.
    assert.deepEqual(snap.tasks, general.body.tasks, 'body blocks carried over')
    const v = validateSnapshot(snap)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    // A new live object with the same content recomposes the snapshot; the body blocks keep their identity.
    f.feed.setLive({ ...general.live })
    f.frames.flush()
    const again = f.feed.get().snapshot!
    assert.equal(again.tasks, snap.tasks, 'tasks keep their identity across a live update')
    assert.equal(again.plan, snap.plan, 'plan keeps its identity across a live update')
    // A meta change (title) also leaves the body blocks untouched.
    f.feed.setMeta({ title: 'Renamed session', running: false, modelLabel: null })
    f.frames.flush()
    const third = f.feed.get().snapshot!
    assert.equal(third.tasks, snap.tasks, 'tasks keep their identity across a meta change')
    assert.equal(third.plan, snap.plan, 'plan keeps its identity across a meta change')
    f.feed.dispose()
  })

  it('a projection newer than the body in hand reads the patches from its rev', async () => {
    let answer: SnapshotResponse = fullResponse(general.body)
    const f = makeFeed({ handler: () => json(answer) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const before = f.feed.get().snapshot!
    const patch = renamePatch(general.body, 'A renamed task')
    answer = { epoch: 'e1', rev: patch.rev, full: null, patches: [patch] }
    f.feed.setLive(liveAt(patch.rev))
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, general.body.rev])
    const after = f.feed.get().snapshot!
    assert.equal(after.rev, patch.rev)
    assert.equal(after.tasks![0]!.title, 'A renamed task')
    assert.equal(after.tasks![1], before.tasks![1], 'untouched tasks keep their identity')
    assert.equal(after.plan, before.plan, 'untouched blocks keep their identity')
    f.feed.dispose()
  })
})

describe('single flight', () => {
  it('ticks during a fetch schedule exactly one more', async () => {
    // The held first read answers with the older body (rev), so the ticks up to rev+3 need exactly one more
    // read; later reads answer with the newer body. FakeFetch calls the handler after release(), so key on the call.
    const newer = { ...general.body, rev: general.body.rev + 3 }
    let calls = 0
    const f = makeFeed({ handler: () => json(fullResponse(++calls === 1 ? general.body : newer)), hold: true })
    f.feed.setLive(general.live)
    f.feed.setLive(liveAt(general.body.rev + 1))
    f.feed.setLive(liveAt(general.body.rev + 2))
    f.feed.setLive(liveAt(general.body.rev + 3))
    assert.equal(f.fetch.requests.length, 1, 'one fetch in flight')
    f.fetch.release()
    await settle()
    assert.equal(f.fetch.requests.length, 2, 'exactly one more after the flight')
    assert.deepEqual(f.fetch.sinces(), [-1, general.body.rev], 'the extra read asks from the rev in hand')
    await settle()
    assert.equal(f.fetch.requests.length, 2, 'and no more once the body caught up')
    f.feed.dispose()
  })

  it('no extra read when the answer already covers the newer rev', async () => {
    const ahead = { ...general.body, rev: general.body.rev + 5 }
    const f = makeFeed({ handler: () => json(fullResponse(ahead)), hold: true })
    f.feed.setLive(liveAt(general.body.rev + 4))
    f.feed.setLive(liveAt(general.body.rev + 5)) // a tick arrives during the flight
    f.fetch.release()
    await settle()
    assert.equal(f.fetch.requests.length, 1)
    f.feed.dispose()
  })
})

describe('a projection rev that goes back or comes again (defects S2-6)', () => {
  const R = general.body.rev

  it('a lower rev than the body in hand reads again, and the full body of the host replaces the old one', async () => {
    assert.ok(R >= 2, 'the scenario body has room below its rev')
    let answer: SnapshotResponse = fullResponse(general.body)
    const f = makeFeed({ handler: () => json(answer) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1])
    const reborn = { ...general.body, rev: R - 2, done_count: 77 }
    answer = fullResponse(reborn)
    f.feed.setLive(liveAt(R - 2))
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, R], 'the lower rev reads, from the rev in hand')
    const snap = f.feed.get().snapshot!
    assert.equal(snap.rev, R - 2)
    assert.equal(snap.done_count, 77, 'the body of the new revision line is shown, not the old one')
    f.feed.dispose()
  })

  it('every change of the rev reads, a repeat included; the same rev on a new projection object reads nothing', async () => {
    let answer: SnapshotResponse = fullResponse(general.body)
    const f = makeFeed({ handler: () => json(answer) })
    f.feed.setLive(general.live)
    await settle()
    answer = fullResponse({ ...general.body, rev: R + 1, done_count: 11 })
    f.feed.setLive(liveAt(R + 1))
    await settle()
    answer = fullResponse({ ...general.body, rev: R, done_count: 22 })
    f.feed.setLive(liveAt(R))
    await settle()
    answer = fullResponse({ ...general.body, rev: R + 1, done_count: 33 })
    f.feed.setLive(liveAt(R + 1))
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, R, R + 1, R], 'up, back and the repeat each read once')
    assert.equal(f.feed.get().snapshot!.done_count, 33, 'the repeated rev shows the body read for it')
    f.feed.setLive({ ...liveAt(R + 1) })
    await settle()
    assert.equal(f.fetch.requests.length, 4, 'an unchanged rev reads nothing')
    f.feed.dispose()
  })

  it('a rev that went back during a flight reads exactly once more after it', async () => {
    // each read takes the next answer; the last one stays
    const answers: SnapshotResponse[] = [fullResponse(general.body)]
    const f = makeFeed({ handler: () => json(answers.length > 1 ? answers.shift()! : answers[0]!), hold: true })
    f.feed.setLive(general.live)
    f.fetch.release(); await settle()
    f.fetch.hold()
    answers.splice(0, 1, fullResponse({ ...general.body, rev: R + 2 }), fullResponse({ ...general.body, rev: R + 1, done_count: 44 }))
    f.feed.setLive(liveAt(R + 2))
    f.feed.setLive(liveAt(R + 1)) // went back while the read of R + 2 runs: its answer may predate it
    assert.equal(f.fetch.requests.length, 2, 'single flight')
    f.fetch.release(); await settle(); await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, R, R + 2], 'one more read after the flight')
    assert.equal(f.feed.get().snapshot!.done_count, 44)
    await settle()
    assert.equal(f.fetch.requests.length, 3, 'and no more')
    f.feed.dispose()
  })
})

describe('epoch and base checks', () => {
  it('an epoch change with a full body uses the full body', async () => {
    let answer: SnapshotResponse = fullResponse(general.body, 'e1')
    const f = makeFeed({ handler: () => json(answer) })
    f.feed.setLive(general.live)
    await settle()
    const next = { ...general.body, rev: general.body.rev + 1, done_count: 99 }
    answer = fullResponse(next, 'e2')
    f.feed.setLive(liveAt(next.rev))
    await settle(); f.frames.flush()
    assert.equal(f.feed.get().snapshot!.done_count, 99)
    f.feed.dispose()
  })

  it('an epoch change without a full body re-reads with since=-1', async () => {
    let answer: SnapshotResponse = fullResponse(general.body, 'e1')
    const f = makeFeed({ handler: (r) => json(r.url.includes('since=-1') ? answer : { epoch: 'e2', rev: general.body.rev + 1, full: null, patches: [] }) })
    f.feed.setLive(general.live)
    await settle()
    answer = fullResponse({ ...general.body, rev: general.body.rev + 1 }, 'e2')
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, general.body.rev, -1])
    assert.equal(f.feed.get().snapshot!.rev, general.body.rev + 1)
    f.feed.dispose()
  })

  it('patches that do not start at the rev in hand re-read with since=-1', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle()
    const patch = { ...renamePatch(general.body, 'x'), base: general.body.rev - 3, rev: general.body.rev + 1 }
    const full = { ...general.body, rev: general.body.rev + 1 }
    f.fetch.handler = r => json(r.url.includes('since=-1') ? fullResponse(full) : { epoch: 'e1', rev: patch.rev, full: null, patches: [patch] })
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    assert.deepEqual(f.fetch.sinces(), [-1, general.body.rev, -1])
    assert.equal(f.feed.get().snapshot!.rev, full.rev)
    f.feed.dispose()
  })
})

describe('failures', () => {
  it('keeps the old body, marks it stale, and retries after 5 s three times', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const good = f.feed.get().snapshot!
    assert.notEqual(good.health.check.as_of, null, 'the scenario carries a checked time')
    f.fetch.handler = () => json({ ok: false, code: 'down', message: 'host down' }, 503)
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    const stale = f.feed.get().snapshot!
    assert.equal(stale.tasks, good.tasks, 'the old body stays')
    assert.equal(stale.health.check.result, 'stale', 'the facts line reads out of date')
    assert.ok(stale.health.errors.some(e => e.code === 'body-stale'))
    const reads = (): number => f.fetch.requests.length
    const before = reads()
    for (let i = 0; i < MAX_RETRIES; i++) { f.timers.advance(RETRY_MS); await settle() }
    assert.equal(reads(), before + MAX_RETRIES, 'three timed retries')
    f.timers.advance(RETRY_MS * 3); await settle()
    assert.equal(reads(), before + MAX_RETRIES, 'and no more by timer')
    f.fetch.handler = () => json(fullResponse({ ...general.body, rev: general.body.rev + 2 }))
    f.feed.setLive(liveAt(general.body.rev + 2))
    await settle(); f.frames.flush()
    const back = f.feed.get().snapshot!
    assert.equal(back.rev, general.body.rev + 2, 'a later tick still reads and recovers')
    assert.notEqual(back.health.check.result, 'stale')
    f.feed.dispose()
  })

  it('a tick retries before the 5 s timer', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle()
    f.fetch.handler = () => { throw new TypeError('Failed to fetch') }
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    // the reason beside the out-of-date mark is the product sentence, never the raw failure text of the browser (H5-21)
    const why = f.feed.get().snapshot!.health.errors.filter(e => e.code === 'body-stale').map(e => e.message)
    assert.deepEqual(why, ['The plan view could not be refreshed (Cortex could not be reached). It shows the last one read.'])
    assert.ok(why[0]!.includes(`(${WIRE.unreachableReason})`))
    assert.equal(WIRE.unreachableReason, 'Cortex could not be reached')
    const n = f.fetch.requests.length
    f.fetch.handler = () => json(fullResponse({ ...general.body, rev: general.body.rev + 2 }))
    f.feed.setLive(liveAt(general.body.rev + 2))
    assert.equal(f.fetch.requests.length, n + 1, 'read at once on the tick')
    await settle()
    f.timers.advance(RETRY_MS); await settle()
    assert.equal(f.fetch.requests.length, n + 1, 'the timer was cleared by the successful read')
    f.feed.dispose()
  })

  it('a read the host never answers is aborted after 30 s, marks the body out of date, and later reads go on (R3-11)', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const good = f.feed.get().snapshot!
    // the first-paint limit passes with a body in hand; after it an answered read leaves no timer at all
    f.timers.advance(LOAD_FAIL_MS); await settle(); f.frames.flush()
    const base = f.timers.pending
    assert.equal(base, 0, 'an answered read leaves no limit timer')
    // the host stops answering: this read stays in flight
    f.fetch.hold()
    f.feed.setLive(liveAt(general.body.rev + 1))
    f.feed.setLive(liveAt(general.body.rev + 2))
    await settle(); f.frames.flush()
    const n = f.fetch.requests.length
    assert.equal(READ_LIMIT_MS, 30_000)
    f.timers.advance(READ_LIMIT_MS - 1); await settle(); f.frames.flush()
    assert.equal(f.fetch.requests.length, n, 'nothing new before the limit')
    assert.notEqual(f.feed.get().snapshot!.health.check.result, 'stale')
    f.timers.advance(1); await settle(); f.frames.flush()
    const stale = f.feed.get().snapshot!
    assert.equal(stale.tasks, good.tasks, 'the old body stays')
    assert.equal(stale.health.check.result, 'stale', 'the facts line reads out of date')
    assert.deepEqual(stale.health.errors.filter(e => e.code === 'body-stale').map(e => e.message),
      [`The plan view could not be refreshed (${WIRE.readTimedOut}). It shows the last one read.`])
    assert.equal(WIRE.readTimedOut, 'Cortex did not answer in time')
    assert.equal(f.fetch.requests.length, n + 1, 'the tick that waited behind the dead read reads now')
    // the host answers again: the late end of the aborted read changes nothing, the new read recovers
    f.fetch.handler = () => json(fullResponse({ ...general.body, rev: general.body.rev + 2 }))
    f.fetch.release(); await settle(); f.frames.flush()
    const back = f.feed.get().snapshot!
    assert.equal(back.rev, general.body.rev + 2)
    assert.notEqual(back.health.check.result, 'stale')
    assert.equal(f.timers.pending, base, 'no limit or retry timer left after the answer')
    // a read cut off by dispose leaves no limit timer either
    f.fetch.hold()
    f.feed.setLive(liveAt(general.body.rev + 3))
    assert.equal(f.timers.pending, base + 1, 'the read in flight holds one limit timer')
    f.feed.dispose()
    assert.equal(f.timers.pending, 0)
    f.fetch.release(); await settle()
  })

  it('a reconnect reads the whole body again', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle()
    f.feed.reconnect()
    await settle()
    assert.deepEqual(f.fetch.sinces(), [-1, -1])
    f.feed.dispose()
  })

  it('a reconnect during a flight reads the whole body after it', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)), hold: true })
    f.feed.setLive(general.live)
    f.fetch.release(); await settle()
    f.fetch.hold()
    f.feed.setLive(liveAt(general.body.rev + 1))
    f.feed.reconnect()
    f.fetch.release(); await settle(); f.fetch.release(); await settle()
    assert.deepEqual(f.fetch.sinces(), [-1, general.body.rev, -1])
    f.feed.dispose()
  })

  it('a failed refresh marks a body with no checked time out of date too (N8: Intake, or right after a restart)', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(unchecked)) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const good = f.feed.get().snapshot!
    assert.equal(good.health.check.as_of, null, 'no gate check ran yet')
    assert.equal(good.health.check.result, 'never')
    assert.equal(paneOf(good).flags.stale, false)
    f.fetch.handler = () => json({ ok: false, code: 'down', message: 'host down' }, 503)
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    const stale = f.feed.get().snapshot!
    assert.equal(stale.tasks, good.tasks, 'the old body stays')
    assert.equal(stale.health.check.result, 'stale', 'marked with no checked time')
    assert.equal(stale.health.check.as_of, null, 'no time is made up')
    assert.equal(stale.health.errors.filter(e => e.code === 'body-stale').length, 1)
    const v = validateSnapshot(stale)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    assert.equal(paneOf(stale).flags.stale, true, 'the pane reads it as out of date')
    f.fetch.handler = () => json(fullResponse({ ...unchecked, rev: general.body.rev + 2 }))
    f.feed.setLive(liveAt(general.body.rev + 2))
    await settle(); f.frames.flush()
    const back = f.feed.get().snapshot!
    assert.equal(back.health.check.result, 'never', 'a good read clears the mark')
    assert.equal(back.health.errors.some(e => e.code === 'body-stale'), false)
    f.feed.dispose()
  })
})

/*
 * The states are the ones the real controller reports (packages/client/connection): `connected` while the
 * stream is up; a stopped host or a dropped stream goes `connected` -> `connecting` and stays `connecting`
 * through every retry; `disconnected` only while the browser is offline, then `connecting` when the network
 * is back. There is no `connecting` <-> `disconnected` retry cycle.
 */
describe('a lost connection (L3-av1: the pane does not go on claiming fresh work)', () => {
  const ready = async (connection?: () => unknown) => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)), ...(connection ? { connection } : {}) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    return f
  }
  const isStale = (f: Awaited<ReturnType<typeof ready>>): boolean => {
    f.frames.flush()
    const s = f.feed.get().snapshot!
    return s.health.check.result === 'stale' && s.health.errors.some(e => e.code === 'body-stale' && e.message.includes(OFFLINE_REASON))
  }

  it('a stopped host (connected, then connecting through the retries) marks the body out of date after the grace period, with no read', async () => {
    const f = await ready(() => 'connected')
    const good = f.feed.get().snapshot!
    assert.notEqual(good.health.check.as_of, null, 'the scenario carries a checked time')
    assert.notEqual(good.health.check.result, 'stale')
    const reads = f.fetch.requests.length
    f.feed.setConnection('connecting')
    f.timers.advance(OFFLINE_GRACE_MS - 1)
    assert.equal(isStale(f), false, 'nothing inside the grace period')
    f.timers.advance(1)
    assert.equal(isStale(f), true, 'out of date after it')
    const stale = f.feed.get().snapshot!
    assert.equal(stale.tasks, good.tasks, 'the body in hand stays')
    assert.equal(stale.run, good.run, 'the live part is untouched')
    assert.equal(f.fetch.requests.length, reads, 'no read while the connection is lost')
    // the controller dedupes, but a repeated state must change nothing either
    f.feed.setConnection('connecting')
    f.timers.advance(OFFLINE_GRACE_MS * 3)
    assert.equal(isStale(f), true, 'still out of date while the retries go on')
    assert.equal(f.fetch.requests.length, reads)
    f.feed.setConnection('connected')
    f.feed.reconnect()
    await settle()
    assert.equal(isStale(f), false, 'connected clears the mark')
    assert.equal(f.fetch.sinces().at(-1), -1, 'the new connection read the whole body')
    f.feed.dispose()
  })

  it('a reconnect inside the grace period shows nothing', async () => {
    const f = await ready(() => 'connected')
    const before = f.feed.get().snapshot
    const notes = f.notifications()
    const idle = f.timers.pending
    f.feed.setConnection('connecting')
    assert.equal(f.timers.pending, idle + 1, 'the grace timer is armed')
    f.timers.advance(OFFLINE_GRACE_MS - 500)
    f.feed.setConnection('connected')
    assert.equal(f.timers.pending, idle, 'and cleared when the connection is back')
    f.timers.advance(OFFLINE_GRACE_MS * 2)
    f.frames.flush()
    assert.equal(f.feed.get().snapshot, before, 'the same snapshot object')
    assert.equal(f.notifications(), notes, 'no notification')
    f.feed.dispose()
  })

  it('offline, then the network is back but the retry still runs: the first timer fires on time and the mark stays until connected', async () => {
    const f = await ready(() => 'connected')
    const idle = f.timers.pending
    f.feed.setConnection('disconnected')
    f.timers.advance(OFFLINE_GRACE_MS - 1000)
    f.feed.setConnection('connecting')
    assert.equal(f.timers.pending, idle + 1, 'one grace timer, not restarted and not cleared')
    f.timers.advance(999)
    assert.equal(isStale(f), false, 'not before the grace period counted from the first lost state')
    f.timers.advance(1)
    assert.equal(isStale(f), true, 'on time, although the state changed to connecting on the way')
    f.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(isStale(f), true, 'kept while it is still connecting')
    const marked = f.timers.pending
    f.feed.setConnection('disconnected')
    assert.equal(f.timers.pending, marked, 'offline again while marked arms nothing')
    assert.equal(isStale(f), true)
    f.feed.setConnection('connected')
    assert.equal(isStale(f), false, 'only connected clears it')
    f.feed.dispose()
  })

  it('a failed read keeps its own reason while the connection is lost', async () => {
    const f = await ready(() => 'connected')
    f.fetch.handler = () => json({ ok: false, code: 'down', message: 'host down' }, 503)
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle()
    f.feed.setConnection('connecting')
    f.timers.advance(OFFLINE_GRACE_MS)
    f.frames.flush()
    const reasons = f.feed.get().snapshot!.health.errors.filter(e => e.code === 'body-stale')
    assert.equal(reasons.length, 1, 'one reason, not two')
    assert.equal(reasons[0]!.message.includes(OFFLINE_REASON), false)
    f.feed.dispose()
  })

  it('the plugin pushes the state now, on every change, and undefined when the service goes', async () => {
    const f = await ready()
    const state = new Box<unknown>('connecting')
    const seen: unknown[] = []
    const stop = watchConnectionState(state, now => { seen.push(now); f.feed.setConnection(now) })
    f.timers.advance(OFFLINE_GRACE_MS)
    assert.equal(isStale(f), true, 'the state at the start counts')
    state.set('connected')
    assert.equal(isStale(f), false)
    state.set('disconnected')
    state.set('connecting')
    f.timers.advance(OFFLINE_GRACE_MS)
    assert.equal(isStale(f), true)
    stop()
    assert.equal(isStale(f), false, 'no service, no mark')
    state.set('connecting')
    assert.deepEqual(seen, ['connecting', 'connected', 'disconnected', 'connecting', undefined], 'nothing after the stop')
    f.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(isStale(f), false, 'and nothing is armed after it')
    f.feed.dispose()
  })

  it('a feed made while the app is connecting is marked after the grace period; so is one made offline', async () => {
    const f = await ready(() => 'connecting')
    assert.equal(isStale(f), false, 'not at once')
    f.timers.advance(OFFLINE_GRACE_MS)
    assert.equal(isStale(f), true)
    f.feed.setConnection('connected')
    assert.equal(isStale(f), false)
    f.feed.dispose()
    const g = await ready(() => 'disconnected')
    g.timers.advance(OFFLINE_GRACE_MS)
    assert.equal(isStale(g), true)
    g.feed.dispose()
  })

  it('undefined (no service, or before the first outcome) never marks, and a throwing state port is no state', async () => {
    const f = await ready(() => undefined)
    const idle = f.timers.pending
    f.feed.setConnection(undefined)
    assert.equal(f.timers.pending, idle, 'nothing armed')
    f.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(isStale(f), false)
    const later = f.timers.pending
    f.feed.setConnection('connecting')
    assert.equal(f.timers.pending, later + 1)
    f.feed.setConnection(undefined)
    assert.equal(f.timers.pending, later, 'undefined clears a running grace timer')
    f.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(isStale(f), false)
    f.feed.dispose()
    const g = await ready(() => { throw new Error('gone') })
    g.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(isStale(g), false)
    g.feed.dispose()
  })

  it('dispose leaves no grace timer and a disposed feed arms nothing', async () => {
    const g = await ready(() => 'connected')
    g.feed.setConnection('connecting')
    g.feed.dispose()
    const left = g.timers.pending
    g.feed.setConnection('connecting')
    g.feed.setConnection('disconnected')
    assert.equal(g.timers.pending, left, 'a disposed feed arms nothing')
    g.timers.advance(OFFLINE_GRACE_MS * 2)
    assert.equal(g.feed.get().snapshot!.health.check.result === 'stale', false, 'and nothing fires after dispose')
  })

  it('a lost connection marks a body with no checked time out of date too, and connected clears it (N8)', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(unchecked)), connection: () => 'connected' })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const good = f.feed.get().snapshot!
    assert.equal(good.health.check.as_of, null, 'no gate check ran yet')
    f.feed.setConnection('connecting')
    f.timers.advance(OFFLINE_GRACE_MS - 1)
    assert.equal(isStale(f), false, 'nothing inside the grace period')
    f.timers.advance(1)
    assert.equal(isStale(f), true, 'out of date after it, with no checked time')
    const stale = f.feed.get().snapshot!
    assert.equal(stale.health.check.as_of, null, 'no time is made up')
    assert.equal(stale.tasks, good.tasks, 'the body in hand stays')
    assert.equal(paneOf(stale).flags.stale, true, 'the pane reads it as out of date')
    f.feed.setConnection('connected')
    f.feed.reconnect()
    await settle()
    assert.equal(isStale(f), false, 'cleared once the stream is back')
    assert.equal(f.feed.get().snapshot!.health.check.result, 'never')
    f.feed.dispose()
  })
})

describe('whole-pane states', () => {
  it('AIDLC off and no body from the host: the off screen, never loading forever', async () => {
    const f = makeFeed({ handler: () => json({ ok: false, code: 'inactive', message: 'not active' }, 404) })
    f.feed.setLive({ ...general.live, active: false, run: null })
    await settle(); f.frames.flush()
    const snap = f.feed.get().snapshot
    assert.ok(snap)
    assert.equal(snap.session.active, false)
    const v = validateSnapshot(snap)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    const input = { snapshot: snap, tree: null, session: { id: 's1', title: 't', running: false, modelLabel: null }, host: { fullscreen: false, visible: true, reducedMotion: false } }
    assert.equal(derive(input, {}, f.timers.now()).view.screen, 'off')
    f.feed.dispose()
  })

  it('no snapshot after 4 s sets loadFailed; Retry clears it and reads again', async () => {
    const f = makeFeed({ handler: () => { throw new Error('offline') } })
    await settle()
    f.timers.advance(LOAD_FAIL_MS - 1); f.frames.flush()
    assert.equal(f.feed.get().loadFailed, false)
    f.timers.advance(1); f.frames.flush()
    assert.equal(f.feed.get().loadFailed, true)
    f.fetch.handler = () => json(fullResponse(general.body))
    f.feed.retry(); f.frames.flush()
    assert.equal(f.feed.get().loadFailed, false)
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    assert.ok(f.feed.get().snapshot)
    assert.equal(f.fetch.sinces().at(-1), -1)
    f.feed.dispose()
  })
})

/** The host's answer for a session it has not opened (src/host/routes-read.ts). */
const noSession = () => json({ ok: false, code: 'no-session', message: 'No live session with that id.' }, 404)

describe('a session the host has not opened (L4-aw1: 404 no-session is not a failed read)', () => {
  const words = (v: unknown): string => JSON.stringify(v)
  const neverLoadFailed = (v: unknown, where: string): void => {
    const text = words(v)
    // "locked" is a whole word: as a substring it would match "blocked" in the
    // Guards fact ("Guards: nothing blocked"), which is not load-failed wording.
    const badWords: ReadonlyArray<string | RegExp> = [
      NOW.loadFailedTitle, NOW.loadFailedDetail, NOW.needs.loadFailed, /\blocked\b/u, 'still be starting',
    ]
    for (const bad of badWords) {
      const found = typeof bad === 'string' ? text.includes(bad) : bad.test(text)
      assert.equal(found, false, `${where}: no load-failed wording (${String(bad)})`)
    }
  }

  it('no body in hand: the no-session card with no action, never the load-failed card, even after 4 s', async () => {
    const f = makeFeed({ handler: noSession })
    f.feed.setLive(general.live)
    await settle(12); f.frames.flush()
    const snap = f.feed.get().snapshot
    assert.ok(snap, 'a snapshot at once, so the pane never waits for its 4 s mark')
    const v = validateSnapshot(snap)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    assert.equal(snap.session.active, true)
    assert.equal(snap.now?.key, NO_SESSION_KEY)
    assert.equal(snap.now?.kind, 'paused')
    assert.equal(snap.now?.title, NO_SESSION.title)
    assert.deepEqual(snap.now?.actions, [], 'no Retry that cannot help')
    assert.equal(snap.health.unavailable.tasks?.message, NO_SESSION.unavailable)
    assert.equal(snap.health.errors.length, 0, 'not a failed read')
    assert.equal(f.feed.stats.failures, 0)
    f.timers.advance(LOAD_FAIL_MS); await settle(); f.frames.flush()
    assert.equal(f.feed.get().loadFailed, false, 'the chip never reads "Kit problem" for it')
    const view = paneOf(f.feed.get().snapshot!)
    assert.equal(view.screen, 'pane')
    assert.equal(view.now?.key, NO_SESSION_KEY)
    assert.equal(view.now?.title, NO_SESSION.title)
    assert.equal(view.now?.detail, NO_SESSION.detail)
    assert.deepEqual(view.now?.actions, [])
    assert.equal(view.now?.needs.text, NO_SESSION.ask)
    neverLoadFailed(view, 'pane view')
    const chip = chipFor(f.feed.get().snapshot, f.feed.get().loadFailed)
    assert.deepEqual(chip, view.chip, 'the chip agrees with the pane')
    assert.notEqual(chip.text, CHIP.kitProblem)
    f.feed.dispose()
  })

  it('no projection either: the same card, not "Starting" forever and not the load-failed card', async () => {
    const f = makeFeed({ handler: noSession })
    await settle(); f.frames.flush()
    const snap = f.feed.get().snapshot
    assert.ok(snap)
    assert.equal(snap.session.active, true)
    assert.equal(snap.now?.key, NO_SESSION_KEY)
    f.timers.advance(LOAD_FAIL_MS); await settle(); f.frames.flush()
    assert.equal(f.feed.get().loadFailed, false)
    neverLoadFailed(paneOf(f.feed.get().snapshot!), 'pane view')
    f.feed.dispose()
  })

  it('a body in hand stays readable, marked out of date for that reason, under the no-session card', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const good = f.feed.get().snapshot!
    f.fetch.handler = noSession
    f.feed.reconnect()
    await settle(); f.frames.flush()
    const snap = f.feed.get().snapshot!
    assert.equal(snap.tasks, good.tasks, 'the tasks in hand stay')
    assert.equal(snap.plan, good.plan, 'the plan in hand stays')
    assert.equal(snap.health.check.result, 'stale')
    const marks = snap.health.errors.filter(e => e.code === 'body-stale')
    assert.equal(marks.length, 1)
    assert.ok(marks[0]!.message.includes(NO_SESSION.reason), marks[0]!.message)
    assert.equal(snap.now?.key, NO_SESSION_KEY, 'the last card (and its buttons) is not offered')
    const v = validateSnapshot(snap)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
    assert.equal(paneOf(snap).flags.stale, true)
    neverLoadFailed(paneOf(snap), 'pane view')
    f.feed.dispose()
  })

  it('reads again quietly: 5 s, 10 s, 20 s, then every 30 s, and the first 200 brings the normal pane back', async () => {
    assert.deepEqual(NO_SESSION_POLL_MS, [5000, 10000, 20000, 30000])
    const f = makeFeed({ handler: noSession })
    f.feed.setLive(general.live)
    await settle(12); f.frames.flush()
    const reads = (): number => f.fetch.sinces().length
    const n = reads()
    const step = async (ms: number): Promise<void> => { f.timers.advance(ms); await settle() }
    await step(4999); assert.equal(reads(), n, 'nothing before 5 s')
    await step(1); assert.equal(reads(), n + 1, 'first re-read at 5 s')
    await step(9999); assert.equal(reads(), n + 1)
    await step(1); assert.equal(reads(), n + 2, 'then 10 s')
    await step(19999); assert.equal(reads(), n + 2)
    await step(1); assert.equal(reads(), n + 3, 'then 20 s')
    await step(30000); assert.equal(reads(), n + 4, 'then 30 s')
    await step(30000); assert.equal(reads(), n + 5, 'and every 30 s after')
    assert.equal(f.feed.stats.failures, 0, 'never counted as a failure')
    assert.equal(f.fetch.sinces().every(s => s === -1), true, 'every read is a whole one')
    f.fetch.handler = () => json(fullResponse(general.body))
    await step(30000); f.frames.flush()
    const back = f.feed.get().snapshot!
    assert.equal(back.now?.key, general.body.now?.key, 'the host card is back')
    assert.notEqual(back.now?.key, NO_SESSION_KEY)
    assert.equal(back.health.errors.some(e => e.code === 'body-stale'), false)
    assert.equal(f.fetch.sinces().at(-1), -1)
    const after = reads()
    await step(120000)
    assert.equal(reads(), after, 'no poll once the session is open')
    f.feed.dispose()
  })

  it('a projection change or a turn start reads at once, and the wait starts again at 5 s', async () => {
    const f = makeFeed({ handler: noSession })
    f.feed.setLive(general.live)
    await settle(12)
    const reads = (): number => f.fetch.sinces().length
    f.timers.advance(5000); await settle()
    f.timers.advance(10000); await settle()
    const n = reads()
    f.feed.setLive({ ...general.live })
    assert.equal(reads(), n + 1, 'a new projection value reads at once, same rev included')
    await settle()
    f.timers.advance(4999); await settle()
    assert.equal(reads(), n + 1)
    f.timers.advance(1); await settle()
    assert.equal(reads(), n + 2, 'the wait went back to 5 s')
    f.feed.setMeta({ title: '', running: true, modelLabel: null })
    assert.equal(reads(), n + 3, 'the session started a turn: read at once')
    await settle()
    f.feed.setMeta({ title: '', running: false, modelLabel: null })
    assert.equal(reads(), n + 3, 'the turn ending reads nothing')
    f.fetch.handler = () => json(fullResponse(general.body))
    f.feed.setMeta({ title: '', running: true, modelLabel: null })
    await settle(); f.frames.flush()
    assert.notEqual(f.feed.get().snapshot!.now?.key, NO_SESSION_KEY)
    const open = reads()
    f.feed.setMeta({ title: '', running: false, modelLabel: null })
    f.feed.setMeta({ title: '', running: true, modelLabel: null })
    assert.equal(reads(), open, 'a turn start of an open session reads nothing by itself')
    f.feed.dispose()
  })

  it('another 404 is still a failed read, and dispose leaves no poll timer', async () => {
    const f = makeFeed({ handler: () => json({ ok: false, code: 'missing', message: 'gone' }, 404) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    assert.equal(f.feed.get().snapshot, null, 'an active session with no body and a real failure waits for the load-failed mark')
    assert.ok(f.feed.stats.failures >= 1)
    f.feed.dispose()
    const g = makeFeed({ handler: noSession })
    g.feed.setLive(general.live)
    await settle(12)
    g.feed.dispose()
    assert.equal(g.timers.pending, 0)
  })
})

describe('a body the switched-off plugin left (S2-10, requests/A10 item 30)', () => {
  it('uses the one key and the one refusal code of the contract, with no copy in the client (H1-06)', () => {
    assert.equal(PLUGIN_OFF_KEY, ROUTE_NAMES.PLUGIN_OFF_KEY)
    assert.equal(NO_SESSION_CODE, ROUTE_NAMES.NO_SESSION_CODE)
    const feed = readFileSync(join(process.cwd(), 'src', 'client', 'feed.ts'), 'utf8')
    assert.doesNotMatch(feed, /(?:PLUGIN_OFF_KEY|NO_SESSION_CODE)\s*=\s*['"`]/u, 'no literal copy in feed.ts')
    assert.match(feed, /import \{ NO_SESSION_CODE, PLUGIN_OFF_KEY \} from '\.\.\/contract\/routes\.js'/u)
    // the host card is built from the same name (a literal there would be a second copy)
    const host = readFileSync(join(process.cwd(), 'src', 'host', 'runtime.ts'), 'utf8')
    assert.match(host, /key: PLUGIN_OFF_KEY\b/u)
  })

  it('the session is not shown as on over it, and is again once the card goes', async () => {
    const offCard: NowCard = { key: PLUGIN_OFF_KEY, kind: 'paused', title: 'AIDLC is switched off', detail: 'd', ask: null, at: general.body.at, refs: [], actions: [], stats: [] }
    const f = makeFeed({ handler: () => json(fullResponse({ ...general.body, now: offCard })) })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const snap = f.feed.get().snapshot!
    assert.equal(general.live.active, true, 'the projection still says on')
    assert.equal(snap.session.active, false)
    const view = paneOf(snap)
    assert.equal(view.screen, 'off')
    assert.deepEqual(chipFor(snap, false), view.chip)
    assert.equal(view.chip.text, '', 'no chip state for it')
    f.fetch.handler = () => json(fullResponse({ ...general.body, rev: general.body.rev + 1 }))
    f.feed.setLive(liveAt(general.body.rev + 1))
    await settle(); f.frames.flush()
    assert.equal(f.feed.get().snapshot!.session.active, true)
    f.feed.dispose()
  })
})

describe('coalescing and identity', () => {
  it('500 frames in one animation frame give one notification', async () => {
    const list = new Box<ListState>(EMPTY_LIST)
    const f = makeFeed({ handler: () => json(fullResponse(general.body)), list })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const n0 = f.notifications()
    for (let i = 0; i < 500; i++) {
      list.set({ byId: {}, projectionsBySession: { s1: { state: 'ready', values: { agentActivity: { v: 1, status: 'running', current: { tool: 'read', text: `Reading file ${String(i)}`, since: i }, steps: i, toolCalls: i, startedAt: 1, endedAt: null, lastError: null, recent: [] } } } } })
    }
    assert.equal(f.frames.pending, 1, 'one frame requested for the burst')
    f.frames.flush()
    assert.equal(f.notifications() - n0, 1)
    f.feed.dispose()
  })

  it('a frame that changes nothing the pane reads sends no notification', async () => {
    const list = new Box<ListState>(EMPTY_LIST)
    const f = makeFeed({ handler: () => json(fullResponse(general.body)), list })
    f.feed.setLive(general.live)
    await settle(); f.frames.flush()
    const n0 = f.notifications()
    list.set({ byId: { other: { displayTitle: 'x' } }, projectionsBySession: { other: { state: 'ready', values: { tokenUsage: { uncachedInputTokens: 9 } } } } })
    f.frames.flush()
    assert.equal(f.notifications(), n0)
    f.feed.setLive(general.live)
    f.frames.flush()
    assert.equal(f.notifications(), n0, 'the same projection value is no change')
    f.feed.dispose()
  })

  it('the body never reaches browser storage', async () => {
    const g = globalThis as Record<string, unknown>
    const touched: string[] = []
    const saved = new Map<string, PropertyDescriptor | undefined>()
    for (const k of ['localStorage', 'sessionStorage', 'indexedDB']) {
      saved.set(k, Object.getOwnPropertyDescriptor(g, k))
      Object.defineProperty(g, k, { configurable: true, get: () => { touched.push(k); return undefined } })
    }
    try {
      const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
      f.feed.setLive(general.live)
      await settle(); f.frames.flush()
      f.feed.setLive(liveAt(general.body.rev + 1)); await settle(); f.frames.flush()
      f.feed.dispose()
    } finally {
      for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k] }
    }
    assert.deepEqual(touched, [])
  })

  it('dispose aborts the flight and stops every timer', async () => {
    const f = makeFeed({ handler: () => json(fullResponse(general.body)), hold: true })
    f.feed.setLive(general.live)
    f.feed.dispose()
    f.fetch.release(); await settle()
    f.frames.flush()
    assert.equal(f.timers.pending, 0)
    assert.equal(f.feed.get().snapshot, null)
  })
})
