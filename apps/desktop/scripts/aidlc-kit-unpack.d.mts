/** The AIDLC integration inside the prepared runtime tree. */
export const AIDLC_PACKAGE_DIRECTORY: string
/** The vendored kit inside the prepared runtime tree. */
export const AIDLC_KIT_DIRECTORY: string
/** electron-builder `asarUnpack` pattern that keeps the kit as real files. */
export const AIDLC_KIT_UNPACK_PATTERN: string
/** The campaign indexer's vendored tree-sitter runtime and grammars inside the prepared runtime tree. */
export const AIDLC_TREE_SITTER_DIRECTORY: string
/** electron-builder `asarUnpack` pattern that keeps the tree-sitter files as real files (imported by file URL). */
export const AIDLC_TREE_SITTER_UNPACK_PATTERN: string
/** Graphify and its parsers inside the prepared runtime tree. */
export const AIDLC_GRAPHIFY_DIRECTORY: string
/** electron-builder `asarUnpack` pattern that keeps Graphify as real files (Python cannot read inside `app.asar`). */
export const AIDLC_GRAPHIFY_UNPACK_PATTERN: string

/**
 * List a kit tree's files, rejecting links and Python caches.
 * @param kitRoot Kit directory.
 * @param label Prefix of the error messages (default "AIDLC kit").
 * @returns Sorted paths relative to the kit, with native separators.
 */
export function listKitFiles(kitRoot: string, label?: string): Promise<string[]>

/**
 * Reject an inline, absent, linked, changed or extra kit, tree-sitter or Graphify file in the assembled application.
 * @param sourceRoot Prepared and sealed cortex directory.
 * @param resourcesDir Assembled application resources directory.
 * @param options `required: true` (the packaging path) rejects a prepared tree without the AIDLC integration
 *   or without its `vendor/tree-sitter` or `vendor/graphify` folder.
 * @returns Checked kit paths relative to the kit; empty when the prepared tree has no AIDLC integration and
 *   the integration is not required.
 */
export function verifyAidlcKitUnpack(sourceRoot: string, resourcesDir: string, options?: { required?: boolean }): Promise<string[]>

/**
 * Check every file the tree-sitter VENDORED.json lists (package files and licence texts) against its SHA-256.
 * @param directory The vendored tree-sitter folder.
 * @returns Packages and files checked.
 */
export function verifyVendoredTreeSitter(directory: string, options?: { packed?: boolean }): Promise<{ packages: number; files: number }>

/**
 * Check every file VENDORED.json lists against its recorded SHA-256.
 * @param kitRoot Kit directory.
 * @returns The vendored kit version and the number of files checked.
 */
export function verifyVendoredKit(kitRoot: string, options?: { packed?: boolean }): Promise<{ version: string; files: number }>

/**
 * The kit version as its CLI declares it, read as text.
 * @param kitRoot Kit directory.
 * @returns Version string.
 */
export function readKitVersion(kitRoot: string): Promise<string>

/**
 * Find a CPython 3.11 or newer: the given executable, else python, python3, py -3.
 * @param executable Explicit interpreter.
 * @returns Interpreter argv.
 */
export function findPython(executable: string | undefined): string[]

/**
 * Run the kit's `--version` from an assembled application's unpacked kit, as the integration runs it.
 * @param resourcesDir Assembled application resources directory.
 * @param python Interpreter argv.
 * @returns The version line the kit printed.
 */
export function packedKitVersion(resourcesDir: string, python: string[]): Promise<string>

/**
 * Pick the desktop shell's main page (`cortex-app://app/`) from a DevTools `/json/list` answer. Throws when the
 * answer is not a list, when no such page is open, and when the page has no `webSocketDebuggerUrl` (Chromium
 * leaves it out while another DevTools client is attached: 'already attached to another debugger').
 * @param targets The parsed target list.
 * @returns The page and its debugging socket address.
 */
export function debuggerPage(targets: unknown): { url: string; webSocketDebuggerUrl: string }

/**
 * Ask the running desktop shell's main page for `/api/aidlc/state` (or another AIDLC read route, `path`)
 * through the shell's own request forwarding.
 * The target list is read with a 15 s limit; no answer (or a non-JSON one) on the port rejects with
 * 'no DevTools endpoint answered on port <port>'. A `path` that is not `/api/aidlc/<name>` rejects.
 * @param port Chromium remote debugging port of the running app.
 * @param session Session id, `auto` to take one from the page address, or undefined.
 * @param path Route path under `/api/aidlc/`; the state route by default.
 * @returns The route's answer.
 */
export function desktopStateRoute(port: number, session: string | undefined, path?: string): Promise<{ status: number; body: string; session: string | undefined }>

/**
 * Judge the packed Host's answer to `GET /api/aidlc/kit` (it locates the kit and runs `--version` through the
 * Host's real kit runner, with no session and no model). Passes only when the Host found and ran ITS OWN
 * unpacked kit: HTTP 200, `ok` true, `source` `bundled` (not `legacy`, `env` or `setting`) and `root` inside
 * the app's own unpacked resources: `<folder of the executable>/resources/app.asar.unpacked/` on Windows and
 * Linux, `<folder of the executable>/../Resources/app.asar.unpacked/` on macOS (resolved paths,
 * case-insensitive on Windows).
 * @param answer The route's answer.
 * @param executable The packed app's executable.
 * @param platform The platform the app was packed for; `process.platform` by default.
 * @returns The verdict; `retry` says whether asking again can help (a wrong source or folder never does);
 *   `detail` is one line with `ok`, `source`, `root` and the reason code and message.
 */
export function bundledKitFound(answer: { status: number; body: string }, executable: string, platform?: string): {
  ok: boolean
  retry: boolean
  detail: string
  version: string | undefined
  python: string | undefined
  root: string | undefined
}

/**
 * Read the DevTools protocol reply to `desktopStateRoute`'s `Runtime.evaluate` call. Throws on a protocol
 * error (its message), a thrown or rejected evaluation (text plus the exception's description), or a reply
 * without a string value ('the page returned no answer').
 * @param message One parsed protocol message.
 * @returns The evaluated JSON text, or undefined for any other message (events, other ids).
 */
export function evaluateReply(message: unknown): string | undefined

/**
 * Whether the desktop shell's answer proves it reached the AIDLC state route. With a requested session only
 * a resolved session answered with HTTP 200 and `ok: true` counts, and only when the Host found the kit it
 * ships: `kit.ok` true, `kit.source` `bundled` (from `snapshotKitSource` in integrations/aidlc/src/kit/locate.ts)
 * and no `kit.warning` (a legacy-folder fallback reports `bundled` with a `kit-bundled-*` warning). This proves
 * the packed Host finds the unpacked kit through the app.asar to app.asar.unpacked rewrite. Without a
 * requested session only the route's `no-session` 404 counts.
 * @param answer The route's answer.
 * @param body The parsed answer body.
 * @param requested The session the caller asked for.
 * @returns True when the route itself answered as expected.
 */
export function routeReached(answer: { status: number; session: string | undefined }, body: unknown, requested: string | undefined): boolean

/**
 * One line naming where the Host looked for the kit, for a failed route check.
 * @param body The parsed answer body.
 * @returns `kit.ok`, `kit.source` and the reason or warning code and message.
 */
export function describeKitBlock(body: unknown): string

/** The part of a started process `smokePackedApp` uses. */
export interface SmokeChild {
  pid?: number | undefined
  /** `error` passes the start failure; `exit` passes the exit code and the signal. */
  once(event: 'error' | 'exit', listener: (...values: unknown[]) => void): unknown
  kill(signal?: NodeJS.Signals | number): boolean
}

/**
 * Smoke-start a packed desktop app: run it with a throwaway home and profile on a local debugging port, wait
 * until its shell reaches `/api/aidlc/state` (the route's own `no-session` 404), then ask the same page for
 * `/api/aidlc/kit` until the packed Host reports that it found and ran its own unpacked kit (see
 * `bundledKitFound`), then stop it and remove both folders. The app is always stopped, also when a check
 * fails. The app never inherits `ELECTRON_RUN_AS_NODE` or `AIDLC_KIT` and is started with
 * `CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT=1`. Rejects when there is no file at `executable`, when the app does
 * not stay up, when the state route is not reached or the kit is not found and run in time (180 s together
 * by default), or at once when the kit comes from another source or folder; each message names the last
 * answer or error seen. The options exist for tests.
 * @param executable The packed app's executable.
 * @param options Replacements for the process start, the route check and the stop, a fixed port, and the wait.
 * @returns The port, the number of attempts, the wait, the state answer and the kit answer that proved it.
 */
export function smokePackedApp(executable: string, options?: {
  spawn?: (command: string, args: string[], options: { env: NodeJS.ProcessEnv; stdio: 'ignore'; detached: boolean }) => SmokeChild
  route?: (port: number, session: undefined, path?: string) => Promise<{ status: number; body: string; session: string | undefined }>
  stop?: (child: SmokeChild) => void
  port?: number
  timeoutMs?: number
  intervalMs?: number
}): Promise<{
  port: number
  attempts: number
  elapsedMs: number
  answer: { status: number; body: string; session: string | undefined }
  kit: { version: string | undefined; python: string | undefined; root: string; answer: { status: number; body: string; session: string | undefined } }
}>
