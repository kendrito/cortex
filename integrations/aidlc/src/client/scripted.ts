/**
 * In-app scripted scenarios (MASTER-PLAN C.4) outside the tab body: while the page plays a scripted
 * scenario, nothing of this plugin reads the host. The tab body mounts the scripted pane (`Body.tsx`
 * `DevBody`), and the marks outside the pane (the tab chip and the header badge, `chrome.tsx`) read the same
 * scripted source instead of a real Session feed, so the strip and the pane say the same thing, as in the
 * mockup, and no `GET /api/aidlc/snapshot` leaves the page (requests/A23.md items 1f and 26).
 *
 * The scripted pane of a Session (its source and first-load state, `ScriptedPane`) is published here by its
 * tab body once the dev chunk has made it, and withdrawn when the body unmounts. If the chunk cannot be loaded, the body falls back to the real pane and
 * publishes `'failed'`, and the chip and badge fall back to the real feed with it. The session row dot reads
 * only the Session list (no request), so it needs no scripted path.
 *
 * The chip is the mockup's `chipState` as the model writes it (`chipFor`), with the scripted first-load
 * state: in the `loading` scenario it reads "Starting", "Kit problem" (bad dot) once the 4 s mark fires, and
 * "Starting" again after Retry, as the scripted pane's own Now card does.
 *
 * Cost: the chip and badge re-render only when the chip's dot or text changes (a cached view per pane),
 * never on every scripted step or frame.
 */

import { useCallback, useState, useSyncExternalStore } from 'react'
import type { ChipView } from '../pane/model/index.js'
import { chipFor } from './chip.js'
import type { ClientFace, ScriptedPane } from './face.js'

export type { ScriptedPane }

/** A Session's scripted pane, or `'failed'` when its tab body fell back to the real pane. */
export type ScriptedEntry = ScriptedPane | 'failed'

/** The scripted panes of the Sessions whose tab body plays a scenario (one store per plugin `apply`). */
export class ScriptedPanes {
  private readonly bySession = new Map<string, ScriptedEntry>()
  private readonly listeners = new Set<() => void>()

  get(sessionId: string): ScriptedEntry | undefined { return this.bySession.get(sessionId) }

  /** Publish a Session's entry; the returned withdraw removes it only while it is still this entry (idempotent). */
  put(sessionId: string, entry: ScriptedEntry): () => void {
    this.bySession.set(sessionId, entry)
    this.emit()
    let live = true
    return () => {
      if (!live) return
      live = false
      if (this.bySession.get(sessionId) !== entry) return
      this.bySession.delete(sessionId)
      this.emit()
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  get size(): number { return this.bySession.size }

  private emit(): void { for (const fn of [...this.listeners]) fn() }
}

/** The page URL asks for a scripted scenario and the host allows it (hidden `devScenarios` setting). */
export function wantsDevScenario(client: ClientFace, search: string): boolean {
  if (client.loadDev === null) return false
  if (!new URLSearchParams(search).has('aidlcScenario')) return false
  return client.settings()?.getSnapshot().value?.devScenarios === true
}

/** The page's own query string (empty outside a browser). */
export function pageSearch(): string {
  return typeof location === 'undefined' ? '' : location.search
}

/**
 * Whether this seat plays the scripted scenario, decided once when it mounts, as the tab body decides
 * (`AidlcBody`): the seats of one tab mount in the same commit, so they agree.
 */
export function useScriptedMode(client: ClientFace): boolean {
  const [on] = useState(() => wantsDevScenario(client, pageSearch()))
  return on
}

/** The Session's scripted entry, followed live. */
export function useScriptedEntry(store: ScriptedPanes, sessionId: string): ScriptedEntry | undefined {
  const subscribe = useCallback((fn: () => void) => store.subscribe(fn), [store])
  const get = useCallback(() => store.get(sessionId), [store, sessionId])
  return useSyncExternalStore(subscribe, get, get)
}

const BEFORE_SOURCE: ChipView = chipFor(null, false)
const sameChip = (a: ChipView, b: ChipView): boolean => a.dot === b.dot && a.text === b.text && a.aria === b.aria
const NO_UNSUBSCRIBE = (): void => undefined

/**
 * The chip of a scripted pane (the model's own chip rule, `chipFor`, on the scripted snapshot and the
 * scripted first-load state), or the "Starting" chip while the chunk is still loading. The view is cached per
 * pane and replaced only when it changes, so a scripted step that leaves the chip alone re-renders nothing.
 */
export function useScriptedChip(pane: ScriptedPane | null): ChipView {
  const [cache] = useState(() => ({ pane: null as ScriptedPane | null, view: BEFORE_SOURCE }))
  const subscribe = useCallback((fn: () => void): (() => void) => {
    if (pane === null) return NO_UNSUBSCRIBE
    const offSource = pane.source.subscribe(fn)
    const offLoad = pane.subscribeLoad(fn)
    return () => { offSource(); offLoad() }
  }, [pane])
  const get = useCallback((): ChipView => {
    const next = pane === null ? BEFORE_SOURCE : chipFor(pane.source.get().snapshot, pane.loadFailed())
    if (cache.pane !== pane || !sameChip(cache.view, next)) { cache.pane = pane; cache.view = next }
    return cache.view
  }, [cache, pane])
  return useSyncExternalStore(subscribe, get, get)
}
