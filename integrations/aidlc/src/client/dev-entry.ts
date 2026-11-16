/**
 * The in-app scripted pane (MASTER-PLAN C.4), built alone into `lib/client.dev.js` and fetched only when
 * the host config reports `devScenarios: true` and the page URL carries `aidlcScenario`. Nothing in the
 * main bundle imports this file at run time (scripts/build.mjs fails the build if it did).
 *
 * The scenario plays from the mockup's URL parameters (`aidlcScenario`, `step`, `speed`, `tasks`, `crowd`,
 * `units`, `state`, `noroute`, `cfg`, `layer`, ...); full screen, visibility and reduced motion come from
 * the real tab, so the dock strip's own control switches layouts as it does with the real source.
 *
 * The tab chip and the header badge read the same source plus its first-load state (`loadFailed`, the
 * mockup's `chipState`): "Starting" while the `loading` scenario waits, "Kit problem" once its 4 s mark
 * fires (the source announces that itself), and "Starting" again after Retry. A Retry restarts the load with
 * the same input, so the source has nothing to announce; every action call therefore tells the load
 * readers once when it is made and once when it settles (a click, never a frame: the chip compares and
 * re-renders only on a change).
 */

import type { PaneActions, PaneInput } from '../contract/index.js'
import { createDevActions, DEMO_LINGER, DevSource, FOCUS_CHAT_EVENT, parseParams } from '../pane/dev/index.js'
import type { DevModule, DevPane, DevTimers } from './face.js'

export function createDevPane(search: string, host: PaneInput['host'], win: Window, timers?: DevTimers): DevPane {
  const params = parseParams(search, win.innerWidth)
  const source = new DevSource(timers === undefined ? { params, host } : { params, host, timers })
  const loadListeners = new Set<() => void>()
  const tellLoad = (): void => { for (const fn of [...loadListeners]) fn() }
  const actions = announcing(createDevActions(source, {
    focusChat: () => { if (source.get().host.fullscreen) win.dispatchEvent(new CustomEvent(FOCUS_CHAT_EVENT)) },
  }), tellLoad)
  return {
    source, actions,
    loadFailed: () => source.player.loading && source.player.loadFailed,
    subscribeLoad: fn => { loadListeners.add(fn); return () => { loadListeners.delete(fn) } },
    dev: {
      chat: { get: () => source.getChat(), subscribe: fn => source.subscribeChat(fn), send: text => source.sendChat(text) },
      clock: () => source.clock(),
      // as the harness: `layer=settings` (or the `settings` scenario) opens the per-repo settings layer on load
      ui: { view: params.view, open: params.open, sel: params.sel, layer: params.layer },
      approveRoute: !params.noRoute,
      // as the harness: the source folds (non-finite linger), and the pane replays the fast-forwarded steps
      linger: { ...DEMO_LINGER },
      replay: () => source.replay(),
    },
    setHost: next => { source.setHost(next) },
    dispose: () => { loadListeners.clear(); source.dispose() },
  }
}

/** The same actions, each call followed by `tell()` (at once, and again when its promise settles). */
function announcing(actions: PaneActions, tell: () => void): PaneActions {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(actions)) {
    if (typeof value !== 'function') { out[key] = value; continue }
    const fn = value as (...args: unknown[]) => unknown
    out[key] = (...args: unknown[]): unknown => {
      const result = fn.apply(actions, args)
      tell()
      if (result instanceof Promise) void result.then(tell, tell)
      return result
    }
  }
  return out as unknown as PaneActions
}

const mod: DevModule = { createDevPane }
export default mod
