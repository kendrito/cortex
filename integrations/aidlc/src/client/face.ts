/**
 * What the plugin hands every seat it registers (the `client` prop of the tab body, the chip, the badge,
 * the row dot): the feed registry, the HTTP door, and the app actions the pane needs. Built once in
 * `apply`, so the seats hold no service of their own.
 */

import type { PaneActions, PaneInput, PaneSource } from '../contract/index.js'
import type { DevPaneProps } from '../pane/dev/props.js'
import type { FeedRegistry } from './registry.js'
import type { ScriptedPanes } from './scripted.js'
import type { SettingsScope } from './ctx.js'
import type { FetchLike } from './wire.js'

/** A Session standard selector hook (`useSession`, `useConversation`, ...), typed by shape. */
export type SelectorHook<S> = <T>(select: (snapshot: S) => T, eq?: (a: T, b: T) => boolean) => T

/**
 * What a tab body publishes for the marks outside the pane while a scripted scenario plays (C.4,
 * `scripted.ts`): the scripted source and its first-load state, so the tab chip and the header badge follow
 * the mockup's `chipState` ("Starting", then "Kit problem" when the first load fails, "Starting" again after
 * Retry).
 */
export interface ScriptedPane {
  readonly source: PaneSource
  /** The scripted first load has failed (the `loading` scenario after 4 s; mockup `chipState`). */
  loadFailed(): boolean
  /**
   * Told when `loadFailed()` may have changed without a new source input (a Retry restarts the load while the
   * input stays the same, so the source itself has nothing to announce). The source's own changes come
   * through `source.subscribe`.
   */
  subscribeLoad(onChange: () => void): () => void
}

/** The in-app scripted pane (C.4): the dev chunk's answer. */
export interface DevPane extends ScriptedPane {
  readonly source: PaneSource
  actions: PaneActions
  dev: NonNullable<DevPaneProps['dev']>
  setHost(host: Partial<PaneInput['host']>): void
  dispose(): void
}

/** The dev chunk's exports (`src/client/dev-entry.ts`, built to `lib/client.dev.js`). */
export interface DevModule {
  /** `timers` replaces the browser's clock (tests drive the scenario with it). */
  createDevPane(search: string, host: PaneInput['host'], win: Window, timers?: DevTimers): DevPane
}

/** The dev source's clock (`src/pane/dev/source.ts` `Timers`), by shape. */
export interface DevTimers {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** The right-sidebar tab information the body reads (`useTabInfo()`), the fields used here. */
export interface TabInfo {
  readonly sidebar: { readonly fullscreen: boolean }
  readonly tab: {
    readonly visible: boolean
    readonly actions?: { openResource?(address: string, options?: Record<string, unknown>): void }
  }
}

export interface ClientFace {
  readonly registry: FeedRegistry
  readonly fetch: FetchLike
  /** Run a slash command in a Session; resolves to an error text or null. */
  execute(sessionId: string, line: string): Promise<string | null>
  /** Open the pane for the on-screen Session (badge). */
  openPane(): void
  /** Open a child agent's conversation. */
  openSession(sessionId: string): void
  /** Open an address beside the pane (fallback when the tab's own actions are absent). */
  openResource(address: string, options?: Record<string, unknown>): void
  /**
   * Leave full screen for the tab that holds `element` (the dock strip's own toggle). Returns whether the host
   * was asked to toggle: false when the host has no target for `element` or the tab is floated (the host
   * leaves a floating target unchanged).
   */
  leaveFullscreen(element: Element | null): boolean
  /** The Session's workspace root. */
  cwd(sessionId: string): string | undefined
  /** The plugin's settings form, when the host serves one. */
  settings(): SettingsScope | undefined
  /** The dev chunk loader, or null when this build cannot load it (C.4). */
  loadDev: (() => Promise<DevModule>) | null
  /** The scripted panes the tab bodies publish while a scenario plays, read by the chip and badge (C.4). */
  readonly scripted: ScriptedPanes
}

/** Props every Session-scoped seat of this plugin receives (the Session standard kit plus `client`). */
export interface SessionSeatProps {
  readonly sessionId: string
  readonly useProjection: (key: string) => unknown
  readonly useSession: SelectorHook<{ readonly running?: boolean }>
  readonly useSessions: SelectorHook<{ readonly byId: Readonly<Record<string, { readonly displayTitle?: string } | undefined>> }>
  readonly useConversation?: SelectorHook<unknown>
  readonly useInput?: SelectorHook<unknown>
  readonly inputActions?: unknown
  readonly useTabInfo?: () => TabInfo
  readonly client: ClientFace
}
