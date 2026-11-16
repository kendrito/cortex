/**
 * The parts of the Cortex client the AIDLC client plugin reads, written as small structural types.
 *
 * The integration is a stand-alone npm project that the web bundle links: it imports no runtime value
 * and no type from `@cortex/client-*` (MASTER-PLAN A.7 "Manifest"), so the faces it uses are declared
 * here by shape. Each one names the package that owns the real face. Every member is optional where an
 * older or partial host could lack it, so the plugin degrades instead of throwing at boot (#7733).
 */

/** `@cortex/client-store` ObservableSnapshot. */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** One row of `ctx.sessions.list` (`@cortex/api-session-controller/client` SessionSummary), the fields read here. */
export interface SessionRow {
  readonly displayTitle?: string
  readonly cwd?: string
  readonly parentId?: string
  readonly origin?: 'subagent'
  readonly running?: boolean
}

/** `SessionProjectionSnapshot`: every projection value the client holds for one Session. */
export interface ProjectionRow {
  readonly values: Readonly<Record<string, unknown>>
  readonly state: 'idle' | 'loading' | 'ready' | 'error'
}

/** `SessionListState`, the fields read here. */
export interface ListState {
  readonly byId: Readonly<Record<string, SessionRow | undefined>>
  readonly projectionsBySession: Readonly<Record<string, ProjectionRow | undefined>>
}

/** `ctx.sessions` (`ISessions`), the members used here. */
export interface SessionsFace {
  readonly list: Observable<ListState>
  refreshProjections?(sessionId: string): Promise<void>
  subagentAddress?(sessionId: string): unknown
  binding?(sessionId: string): { readonly session: { readonly projections: { faceOf(key: string): Observable<unknown> } } } | undefined
  retainInfo?(sessionId: string): Observable<{ readonly referenceCount: number }>
}

/** `ui-sidebar-right` open-tab metadata (`SidebarRightOpenTab`). */
export interface OpenTabRow { readonly sessionId: string; readonly kind: string }

/** `ctx.sidebarRight` (`SidebarRightController`), the members used here. */
export interface SidebarRightFace {
  readonly mounted?: Observable<string | undefined>
  readonly openTabs?: Observable<readonly OpenTabRow[]>
  openTab(kind: string, options?: Record<string, unknown>): void
  openResource?(address: string, options?: Record<string, unknown>): void
  commandTarget?(element?: Element | null): unknown
  toggleFullscreen?(target: unknown): void
}

/** `ctx.sidebarRightTabs` (`SidebarRightTabRegistry`). */
export interface SidebarRightTabsFace {
  register(definition: {
    id: string; kind: string; title: (address: string) => string; priority?: 'extension' | 'builtin' | 'fallback'
    keepMounted?: boolean; multiple?: boolean
    guide?: readonly { id: string; order: number; title: () => string; description?: () => string }[]
  }): () => void
}

/** The settings form the Host serves for this plugin's namespace (`ctx.configForms.get('aidlc')`). */
export interface SettingsScope {
  getSnapshot(): { status: string; value?: Record<string, unknown> | undefined; writable?: boolean; revision?: number | undefined }
  subscribe(listener: () => void): () => void
  mutate(ops: { op: 'set'; path: string[]; value: unknown }[], revision?: number): Promise<boolean>
}

/** `ctx.remote.commands.execute` result, the fields read here. */
export interface CommandResult {
  ok: boolean
  error?: { message?: string; code?: string }
  value?: { result?: { kind?: string; text?: string }; kind?: string; text?: string }
}

/** `ctx.slots` (`@cortex/client-ui-slots`), the two calls used here. */
export interface SlotsFace {
  inject(name: string, register: () => unknown): unknown
  register(entry: Record<string, unknown>, component: unknown): unknown
}

/**
 * `ctx.connection` (`@cortex/client-connection`): `generation` changes on every (re)connection; `state` is
 * the recovery lifecycle: `connected` while the stream is up, `connecting` for the first connect and for
 * every retry after a stopped host or a dropped stream (it stays `connecting` until one succeeds),
 * `disconnected` only while the browser reports the network offline, undefined before the first outcome.
 */
export interface ConnectionFace { readonly generation?: Observable<unknown>; readonly state?: Observable<unknown> }

/** `ctx.uiWorkspace` (`@cortex/client-ui-workspace`), the one call used here. */
export interface UiWorkspaceFace { openSession(target: unknown): void }

/**
 * The client plugin context (`@cortex/cordis` Context), the members used here. `inject` and `effect`
 * are Cordis; the services are the ones the plugin's inject list names, plus optional ones reached
 * through `inject([...], scope => ...)`.
 */
export interface ClientCtx {
  readonly slots: SlotsFace
  readonly remote: { readonly commands: { execute(sessionId: string, line: string, args: unknown[]): Promise<CommandResult> } }
  readonly configForms?: { get(ns: string): SettingsScope | undefined }
  readonly sidebarRight: SidebarRightFace
  readonly sidebarRightTabs: SidebarRightTabsFace
  readonly sessions: SessionsFace
  effect(body: () => (() => void) | void, label?: string): unknown
  inject?(names: string[], body: (scope: ClientCtx & { connection?: ConnectionFace; uiWorkspace?: UiWorkspaceFace }) => void): unknown
}
