/** React glue between a Session seat and its feed. */

import { useCallback, useLayoutEffect, useReducer, useSyncExternalStore } from 'react'
import type { FeedState, SessionFeed } from './feed.js'
import type { FeedRegistry } from './registry.js'
import type { SessionSeatProps } from './face.js'

const bumpReducer = (n: number): number => n + 1

/**
 * The Session's feed, held while the seat is mounted. The hold is taken in a layout effect, which runs
 * in the commit itself, before any task a render may have queued; if the feed this render read was
 * dropped anyway (a render that yielded past the registry's grace), the hold lands on the Session's live
 * feed and the seat re-renders onto it at once, before paint, so it never stays on a disposed feed.
 */
export function useHeldFeed(registry: FeedRegistry, sessionId: string): SessionFeed {
  const feed = registry.get(sessionId)
  const [, bump] = useReducer(bumpReducer, 0)
  useLayoutEffect(() => {
    const release = registry.hold(sessionId)
    // a disposed registry hands out a new inert feed on every read: no bump (the seat is unmounting)
    if (!registry.isDisposed && registry.get(sessionId) !== feed) bump()
    return release
  }, [registry, sessionId, feed])
  return feed
}

/** Push the Session's `aidlc` projection into the feed (the only live input a chip or badge needs). */
export function usePushLive(feed: SessionFeed, useProjection: SessionSeatProps['useProjection']): unknown {
  const live = useProjection('aidlc')
  useLayoutEffect(() => { feed.setLive(live) }, [feed, live])
  return live
}

/** The feed's published state, re-rendering only when it changes. */
export function useFeedState(feed: SessionFeed): FeedState {
  const subscribe = useCallback((cb: () => void) => feed.subscribe(cb), [feed])
  const get = useCallback(() => feed.get(), [feed])
  return useSyncExternalStore(subscribe, get, get)
}

interface ReducedQuery { matches: boolean; addEventListener?(t: 'change', fn: () => void): void; removeEventListener?(t: 'change', fn: () => void): void }
let reducedQuery: ReducedQuery | null | undefined
function query(): ReducedQuery | null {
  if (reducedQuery === undefined) {
    const mm = (globalThis as { matchMedia?: (q: string) => ReducedQuery }).matchMedia
    reducedQuery = typeof mm === 'function' ? mm.call(globalThis, '(prefers-reduced-motion: reduce)') : null
  }
  return reducedQuery
}
const subscribeReduced = (fn: () => void): (() => void) => {
  const q = query()
  if (q === null || typeof q.addEventListener !== 'function') return () => undefined
  q.addEventListener('change', fn)
  return () => { q.removeEventListener?.('change', fn) }
}
const getReduced = (): boolean => query()?.matches ?? false
const noReduced = (): boolean => false

/** The OS reduced-motion setting, followed live (the app has no setting of its own; `host.reducedMotion`). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, getReduced, noReduced)
}
