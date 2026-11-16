/**
 * Shared helpers of the client wiring suites (not a suite itself): fake timers and frames, a scripted
 * fetch that records every request, contract bodies and live states taken from the scripted scenarios,
 * and a feed wired to all of them.
 */

import type { AidlcBody, AidlcLive, AidlcSnapshot, SnapshotPatch, SnapshotResponse } from '../../src/contract/index.js'
import { DevSource, parseParams, type Timers } from '../../src/pane/dev/index.js'
import type { ListState, Observable } from '../../src/client/ctx.js'
import { SessionFeed, type FrameFn } from '../../src/client/feed.js'
import type { FetchLike } from '../../src/client/wire.js'

/** Timers that never fire by themselves: `advance(ms)` runs what is due, in time order. */
export class FakeTimers implements Timers {
  t = 1_700_000_000_000
  private seq = 0
  private readonly queue = new Map<number, { at: number; fn: () => void }>()
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.seq; this.queue.set(id, { at: this.t + Math.max(0, ms), fn }); return id }
  clearTimeout(h: unknown): void { this.queue.delete(h as number) }
  get pending(): number { return this.queue.size }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.queue) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e
      if (next === undefined) break
      this.queue.delete(next[0]); this.t = Math.max(this.t, next[1].at); next[1].fn()
    }
    this.t = end
  }
}

/** Animation frames run only when the test says so. */
export class FakeFrames {
  private queue: (() => void)[] = []
  requested = 0
  readonly frame: FrameFn = fn => { this.requested++; this.queue.push(fn); return () => { this.queue = this.queue.filter(f => f !== fn) } }
  flush(): void { const q = this.queue; this.queue = []; for (const fn of q) fn() }
  get pending(): number { return this.queue.length }
}

export interface Request { url: string; method: string; body: unknown }

/** A fetch that answers from a handler and records every request; `hold()` keeps the next answers until `release()`. */
export class FakeFetch {
  readonly requests: Request[] = []
  handler: (req: Request) => Response | Promise<Response> = () => json({ ok: false, code: 'no-handler', message: 'no handler' }, 500)
  private held: (() => void)[] | null = null
  readonly fetch: FetchLike = async (url, init) => {
    const req: Request = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined }
    this.requests.push(req)
    if (this.held !== null) await new Promise<void>(resolve => { this.held!.push(resolve) })
    if (init?.signal?.aborted) throw new Error('aborted')
    return this.handler(req)
  }
  hold(): void { this.held = [] }
  release(): void { const h = this.held ?? []; this.held = null; for (const fn of h) fn() }
  /** The `since` of every snapshot read so far. */
  sinces(): number[] { return this.requests.filter(r => r.url.includes('/snapshot?')).map(r => Number(new URL(r.url, 'http://x').searchParams.get('since'))) }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Let pending promise callbacks run (fetch answers, response.json()). */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>(resolve => { setImmediate(resolve) })
}

/** A scripted scenario's snapshot (the mockup's URL parameters), with timers that never fire. */
export function snapshotAt(query: string): AidlcSnapshot {
  const timers = new FakeTimers()
  const source = new DevSource({ params: parseParams(query, 1600), timers })
  const snap = source.get().snapshot
  source.dispose()
  if (snap === null) throw new Error(`no snapshot for ${query}`)
  return snap
}

/** Split a snapshot into the fetched body and the folded projection state the host would publish. */
export function split(snap: AidlcSnapshot, sessionId = 's1'): { body: AidlcBody; live: AidlcLive } {
  const { session, run, detect, team, ...body } = snap
  void sessionId
  return {
    body,
    live: { v: 2, active: session.active, mode: session.mode, started: true, campaign: session.campaign, run, detect, team, rev: snap.rev, pending: null, skipped: 0 },
  }
}

export const fullResponse = (body: AidlcBody, epoch = 'e1'): SnapshotResponse => ({ epoch, rev: body.rev, full: body, patches: [] })

/** A patch that renames the first task (a minimal real change). */
export function renamePatch(body: AidlcBody, title: string): SnapshotPatch {
  const first = body.tasks![0]!
  return { v: 1, rev: body.rev + 1, base: body.rev, at: body.at, tasks: { upsert: [{ ...first, title }] } }
}

/** An observable value the test sets. */
export class Box<T> implements Observable<T> {
  private readonly fns = new Set<() => void>()
  constructor(private value: T) {}
  getSnapshot(): T { return this.value }
  subscribe(fn: () => void): () => void { this.fns.add(fn); return () => { this.fns.delete(fn) } }
  set(next: T): void { this.value = next; for (const fn of Array.from(this.fns)) fn() }
  get listeners(): number { return this.fns.size }
}

export const EMPTY_LIST: ListState = { byId: {}, projectionsBySession: {} }

/** A feed on fakes; the list is a `Box` the test drives. */
export function makeFeed(opts: { sessionId?: string; list?: Box<ListState>; refresh?: (id: string) => Promise<void>; handler?: FakeFetch['handler']; hold?: boolean; connection?: () => unknown } = {}) {
  const timers = new FakeTimers()
  const frames = new FakeFrames()
  const fetch = new FakeFetch()
  if (opts.handler) fetch.handler = opts.handler
  if (opts.hold) fetch.hold()
  const list = opts.list ?? new Box<ListState>(EMPTY_LIST)
  const feed = new SessionFeed({
    sessionId: opts.sessionId ?? 's1', fetch: fetch.fetch, list, timers, frame: frames.frame,
    ...(opts.refresh ? { refreshProjections: opts.refresh } : {}),
    ...(opts.connection ? { connectionState: opts.connection } : {}),
  })
  let notes = 0
  feed.subscribe(() => { notes++ })
  return { feed, timers, frames, fetch, list, notifications: () => notes }
}
