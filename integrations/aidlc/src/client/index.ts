/**
 * Browser half of the AIDLC integration (MASTER-PLAN A.7, package A20):
 *
 * - the AIDLC pane as a right-Sidebar page type: kind `aidlc`, id `@cortex/aidlc/pane`, kept mounted,
 *   builtin, with a guide entry; its body in `sidebar.right.pane.tab` and its live chip in
 *   `sidebar.right.pane.tab.title`, bound to the Session the tab is in (no core slot, no layout change);
 * - the pane opens by itself once per Session when AIDLC engages (activation or campaign detection) and
 *   never again after the person closed it;
 * - a quiet "AIDLC" header badge that opens the pane and mirrors the chip's dot (no poll);
 * - a run-state dot in the Session row (`sidebar.session.row.trailing`);
 * - the AIDLC card on the Plugins page with the new settings and the kit source line.
 *
 * The old composer chip is gone: AIDLC starts by itself or with `/aidlc on`, and the off-state pane has
 * "Turn on now". The plugin is optional at boot (#7733): if it fails, the app loads without the pane and
 * shows the loader's notice.
 *
 * Timers: the client uses its own timers and never the return value of `ctx.throttle` / `ctx.debounce`
 * (#6193; test/client/lint.spec.ts).
 */

import { AidlcBody } from './Body.js'
import { AidlcCard } from './Card.js'
import { AidlcBadge, AidlcRowDot, AidlcTitle } from './chrome.js'
import { watchAidlcEngagement } from './auto-open.js'
import type { ClientCtx, Observable, SettingsScope, UiWorkspaceFace } from './ctx.js'
import type { ClientFace, DevModule } from './face.js'
import { watchConnectionState } from './feed.js'
import { FeedRegistry } from './registry.js'
import { ScriptedPanes } from './scripted.js'
import { CLIENT } from './strings.js'
import { injectClientStyles } from './styles.js'
import type { FetchLike } from './wire.js'

export const name = '@cortex/aidlc'
/** Required browser services (A.7 "Registration"; `sidebarRightTabs` is the tab-type registry beside `sidebarRight`). */
export const inject = ['slots', 'remote', 'remote.commands', 'configForms', 'sidebarRight', 'sidebarRightTabs', 'sessions']

const NS = 'aidlc'
export const TAB_KIND = 'aidlc'
export const TAB_ID = '@cortex/aidlc/pane'

/** The module loader's `require` handed to this bundle's factory (scripts/build.mjs banner); undefined outside the app. */
declare const __aidlcRequire: { async?: (spec: string) => Promise<unknown> } | undefined

/** The dev chunk's file name: the module system loads package-local chunks named `client.<name>.js` only. */
export const DEV_CHUNK = './client.dev.js'

function loaderRequire(): { async?: (spec: string) => Promise<unknown> } | undefined {
  return typeof __aidlcRequire === 'undefined' ? undefined : __aidlcRequire
}

/** Run a slash command in a Session; resolves to the error text, or null on success. */
export async function runCommand(ctx: Pick<ClientCtx, 'remote'>, sessionId: string, line: string): Promise<string | null> {
  const result = await ctx.remote.commands.execute(sessionId, line, [])
  if (!result.ok) return `${result.error?.message ?? 'failed'}${result.error?.code ? ` (${result.error.code})` : ''}`
  if (result.value === undefined) return `unknown command: ${line}`
  const outcome = result.value.result ?? result.value
  return outcome?.kind === 'error' ? String(outcome.text ?? 'failed') : null
}

/** Calls `onNew` for every connection generation after the first one this plugin saw (a reconnect). */
export function watchReconnect(generation: Observable<unknown>, onNew: () => void): () => void {
  let last = generation.getSnapshot()
  return generation.subscribe(() => {
    const g = generation.getSnapshot()
    if (g === undefined || g === null || g === last) return
    const was = last
    last = g
    if (was !== undefined && was !== null) onNew()
  })
}

export function apply(ctx: ClientCtx): void {
  if (typeof document !== 'undefined') injectClientStyles(document)
  const fetchFn: FetchLike = (url, init) => globalThis.fetch(url, init)
  const sessions = ctx.sessions
  const settings = (): SettingsScope | undefined => {
    try { return ctx.configForms?.get(NS) } catch { return undefined }
  }

  // the connection's recovery state, while the optional connection service is there (a lost connection
  // marks every feed's body out of date; a feed made while it is lost starts with the same state)
  let connectionState: Observable<unknown> | undefined
  const registry = new FeedRegistry(sessionId => ({
    sessionId, fetch: fetchFn, list: sessions.list, connectionState: () => connectionState?.getSnapshot(),
    ...(sessions.refreshProjections ? { refreshProjections: (id: string) => sessions.refreshProjections!(id) } : {}),
  }))
  ctx.effect(() => () => { registry.dispose() }, 'aidlc: session feeds')

  // optional services: the workspace view (open a child agent's conversation) and the connection (reconnects)
  let uiWorkspace: UiWorkspaceFace | undefined
  ctx.inject?.(['uiWorkspace'], scope => {
    scope.effect(() => { uiWorkspace = scope.uiWorkspace; return () => { uiWorkspace = undefined } }, 'aidlc: workspace view')
  })
  ctx.inject?.(['connection'], scope => {
    scope.effect(() => {
      const generation = scope.connection?.generation
      return generation === undefined ? undefined : watchReconnect(generation, () => { registry.forEach(feed => { feed.reconnect() }) })
    }, 'aidlc: full re-read after a reconnect')
    scope.effect(() => {
      const state = scope.connection?.state
      if (state === undefined) return undefined
      connectionState = state
      const stop = watchConnectionState(state, now => { registry.forEach(feed => { feed.setConnection(now) }) })
      return () => {
        if (connectionState === state) connectionState = undefined
        stop()
      }
    }, 'aidlc: out-of-date mark while the connection is lost')
  })

  const req = loaderRequire()
  const loadAsync = req?.async
  const client: ClientFace = {
    registry,
    fetch: fetchFn,
    execute: (sessionId, line) => runCommand(ctx, sessionId, line),
    openPane: () => { ctx.sidebarRight.openTab(TAB_KIND) },
    openSession: id => { uiWorkspace?.openSession(sessions.subagentAddress?.(id) ?? id) },
    openResource: (address, options) => { ctx.sidebarRight.openResource?.(address, options) },
    // the host's toggleFullscreen does nothing for a floating or missing target, so the client says false then
    // and the body leaves the focus where it is (it moves focus to the strip toggle only after a real toggle)
    leaveFullscreen: element => {
      const right = ctx.sidebarRight
      if (typeof right.commandTarget !== 'function' || typeof right.toggleFullscreen !== 'function') return false
      const target = right.commandTarget(element)
      if (target === undefined || target === null || (target as { host?: string }).host === 'float') return false
      right.toggleFullscreen(target)
      return true
    },
    cwd: id => sessions.list.getSnapshot().byId[id]?.cwd,
    settings,
    loadDev: typeof loadAsync === 'function' ? () => loadAsync.call(req, DEV_CHUNK).then(m => m as DevModule) : null,
    // a scripted scenario (C.4): the tab bodies publish their scripted source here, and the chip and badge
    // read it instead of opening a real feed, so the page reads nothing from the host (scripted.ts)
    scripted: new ScriptedPanes(),
  }
  const seat = (): { client: ClientFace } => ({ client })

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID, kind: TAB_KIND, priority: 'builtin', keepMounted: true,
    title: () => CLIENT.tabTitle,
    guide: [{ id: TAB_KIND, order: 40, title: () => CLIENT.tabTitle, description: () => CLIENT.guideDescription }],
  }), 'aidlc: pane tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID, inject: seat }, AidlcBody))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID, inject: seat }, AidlcTitle))
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'aidlc', order: -5, inject: seat }, AidlcBadge))
  ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({ name: 'sidebar.session.row.trailing', id: 'aidlc', order: 10, inject: seat }, AidlcRowDot))
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: NS, order: 40, label: () => 'AIDLC',
    inject: () => ({ scope: settings(), fetch: fetchFn }),
  }, AidlcCard))

  const { mounted, openTabs } = ctx.sidebarRight
  if (mounted !== undefined && openTabs !== undefined) {
    ctx.effect(() => watchAidlcEngagement({
      kind: TAB_KIND, mounted, openTabs,
      faceOf: id => sessions.binding?.(id)?.session.projections.faceOf('aidlc'),
      retainInfo: id => sessions.retainInfo?.(id),
      open: () => { ctx.sidebarRight.openTab(TAB_KIND) },
    }), 'aidlc: open the pane once when AIDLC engages')
  }
}
