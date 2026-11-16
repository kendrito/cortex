/**
 * Watching one workspace (MASTER-PLAN A.3 Watching, D.2 "Watch debounce"). One watcher set per
 * AIDLC-active workspace, shared by every session on that root: `aidlc/` (recursive where the
 * platform supports it, its folders one by one otherwise), the requirements and design folders
 * from `[paths]`, and `.cortex/aidlc/campaigns/`; plus the root itself (not recursive) so an
 * `aidlc/` or `.cortex/` folder that appears is picked up. A target folder that does not exist yet
 * is tried again at the next arm (every body refresh), without touching the watches already open.
 * Events are coalesced: 300 ms debounce,
 * 2 s maximum wait, one rebuild per burst. Backstops (turn ends, commands, routes, gate checks)
 * live in the hub; there are no timers otherwise.
 */

import { watch as nodeWatch } from 'node:fs'
import type { Clock } from './publish.js'
import { systemClock } from './publish.js'

export const WATCH_DEBOUNCE_MS = 300
export const WATCH_MAX_WAIT_MS = 2_000

/** Debounce with a maximum wait: a burst gives one `run` with every path it carried. */
export class Coalescer {
  private timer: unknown = null
  private first = 0
  private paths = new Set<string>()
  private disposed = false

  constructor(
    private readonly run: (paths: string[]) => void,
    private readonly clock: Clock = systemClock,
    private readonly wait = WATCH_DEBOUNCE_MS,
    private readonly maxWait = WATCH_MAX_WAIT_MS,
  ) {}

  note(path: string | null): void {
    if (this.disposed) return
    const now = this.clock.now()
    if (this.timer === null) this.first = now
    if (path !== null) this.paths.add(path)
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    const delay = Math.max(0, Math.min(this.wait, this.first + this.maxWait - now))
    this.timer = this.clock.setTimeout(() => this.fire(), delay)
  }

  /** Run now if a burst is pending. */
  flush(): void {
    if (this.timer !== null) this.fire()
  }

  get pending(): boolean { return this.timer !== null }

  private fire(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
    const paths = [...this.paths]
    this.paths = new Set()
    this.run(paths)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
  }
}

/** One open watch as the watcher sees it. */
export interface WatchHandle { close(): void }

/**
 * The face of `fs.watch` the watcher uses; tests pass a fake. `gone` (optional) is called when the
 * watch dies by itself (Node's 'error' event: on Windows a deleted folder gives EPERM and closes the
 * watch); the watcher then forgets that handle and opens the folder again once it exists.
 */
export type WatchFn = (
  path: string,
  options: { recursive: boolean },
  listener: (event: string, file: string | null) => void,
  gone?: () => void,
) => WatchHandle

export const nodeWatchFn: WatchFn = (path, options, listener, gone) => {
  const watcher = nodeWatch(path, { recursive: options.recursive, persistent: false }, (event, file) => listener(event, file === null ? null : String(file)))
  watcher.on('error', () => { gone?.() })
  return watcher
}

export interface WatchTargets {
  /** Workspace-relative folders to watch recursively. */
  folders: readonly string[]
  /** Sub-folders of each folder for the per-directory fallback (workspace-relative). */
  fallback: readonly string[]
  /**
   * The AIDLC folder (workspace-relative; default the first of `folders`). It is the only target
   * whose absence makes the watcher unreliable: the `[paths]` folders and the campaign ledger
   * folder are often missing in a real workspace (N1 of defects/pass-7-r2.md).
   */
  aidlc?: string
}

/** The folders of one workspace: the AIDLC folder, `[paths]` folders and the campaign ledger folder. */
export function watchTargets(aidlcRoot: string | null, paths: { requirements?: string | null; design?: string | null; waivers?: string | null }): WatchTargets {
  const tidy = (folder: string): string => folder.replace(/\\/gu, '/').replace(/\/+$/u, '')
  const root = aidlcRoot ?? 'aidlc'
  // The folder of the RTM waivers file (requests/A05.md item 5), so a waivers edit refreshes the
  // coverage at once; none when the file lies in the workspace root (the root watch sees it).
  const waivers = typeof paths.waivers === 'string' ? tidy(paths.waivers).split('/').slice(0, -1).join('/') : ''
  const folders = [root, paths.requirements ?? null, paths.design ?? null, waivers === '' || waivers === '.' ? null : waivers, '.cortex/aidlc/campaigns']
    .filter((folder): folder is string => folder !== null && folder !== '' && !folder.includes('..'))
  const unique = [...new Set(folders.map(tidy))]
  const fallback = ['tasks', 'tasks/done', 'plans', 'plans/done', 'reviews', 'agent-handoffs'].map(sub => `${root}/${sub}`)
  return { folders: unique, fallback, aidlc: tidy(root) }
}

/** One watch: a workspace-relative folder ('' is the root itself), recursive or not. */
interface WatchSpec { rel: string; recursive: boolean }

const specKey = (spec: WatchSpec): string => `${spec.recursive ? 'r' : 'f'}:${spec.rel}`

/**
 * One workspace's watcher set. `changed` receives the workspace-relative paths of one burst.
 * Each watch is kept by its folder: `arm` with the same targets keeps every open watch and only
 * tries again the folders that were missing (a `[paths]` folder or the campaign ledger folder that
 * does not exist yet); new targets close only the watches no longer wanted. Once a recursive watch
 * is refused because the platform has none (ERR_FEATURE_UNAVAILABLE_ON_PLATFORM), the per-directory
 * fallback stays for this watcher; any other open failure (EPERM, EACCES, EMFILE, ENOSPC...) only
 * marks that folder missing, tried again at the next arm.
 *
 * A watch that dies (its `gone` signal, or a 'rename' of the watched folder itself) and the watches
 * under a top-level folder the root watch sees renamed ('aidlc', 'docs', '.cortex', any ancestor of
 * a target) are closed and marked missing, and the path is reported: the hub re-reads and re-arms,
 * so a deleted and remade folder gets a live watch on every platform.
 */
export class WorkspaceWatcher {
  private readonly handles = new Map<string, WatchHandle>()
  /** Watches that could not be opened (the folder does not exist, or the open failed): tried again at the next `arm`. */
  private readonly missing = new Set<string>()
  private readonly coalescer: Coalescer
  private targets: WatchTargets | null = null
  private disposed = false
  events = 0
  /** Watches opened (an open watch is never opened again while its target stays). */
  opens = 0
  recursive = true

  constructor(
    private readonly root: string,
    changed: (paths: string[]) => void,
    private readonly watchFn: WatchFn = nodeWatchFn,
    clock: Clock = systemClock,
  ) {
    this.coalescer = new Coalescer(changed, clock)
  }

  /** (Re)arm the watches for these targets: open watches stay; only missing or new ones are opened. */
  arm(targets: WatchTargets): void {
    if (this.disposed) return
    const same = this.targets !== null && JSON.stringify(this.targets) === JSON.stringify(targets)
    if (same && this.handles.size > 0 && this.missing.size === 0) return
    this.targets = targets
    // Two passes at most: a refused recursive watch switches to the per-directory set once.
    for (let pass = 0; pass < 2; pass++) {
      const wanted = this.wanted(targets)
      for (const [key, handle] of [...this.handles]) {
        if (wanted.has(key)) continue
        try { handle.close() } catch { /* already closed */ }
        this.handles.delete(key)
      }
      for (const key of [...this.missing]) if (!wanted.has(key)) this.missing.delete(key)
      let fellBack = false
      for (const [key, spec] of wanted) {
        if (this.handles.has(key)) continue
        if (this.open(key, spec) === 'unsupported') { this.recursive = false; fellBack = true; break }
      }
      if (!fellBack) break
    }
  }

  /** The watches these targets need: the root (not recursive), each folder, and the fallback sub-folders when there is no recursive watch. */
  private wanted(targets: WatchTargets): Map<string, WatchSpec> {
    const out = new Map<string, WatchSpec>()
    const add = (spec: WatchSpec): void => { out.set(specKey(spec), spec) }
    add({ rel: '', recursive: false })
    for (const folder of targets.folders) add({ rel: folder, recursive: this.recursive })
    if (!this.recursive) for (const sub of targets.fallback) add({ rel: sub, recursive: false })
    return out
  }

  private listener(rel: string, key: string, handle: () => WatchHandle | null): (event: string, file: string | null) => void {
    const base = rel.slice(rel.lastIndexOf('/') + 1)
    return (event, file) => {
      if (this.disposed) return
      this.events += 1
      const local = file === null ? null : file.replace(/\\/gu, '/')
      const name = local === null ? null : `${rel === '' ? '' : `${rel}/`}${local}`
      if (rel === '') {
        if (name === null) return
        const top = name.split('/')[0]!
        // The root watch only cares about the folders it would arm (and their ancestors).
        const folders = this.targets?.folders ?? []
        const related = /^(aidlc|\.cortex|docs)$/u.test(top) || folders.some(folder => folder === top || folder.startsWith(`${top}/`))
        if (!related) return
        // A top-level folder renamed, deleted or made again: the watches under it may be dead
        // (Linux inotify stops quietly); close them and open them again at the next arm.
        if (event === 'rename') this.dropUnder(top)
        this.coalescer.note(name)
        return
      }
      // The watched folder itself was deleted or moved (Linux reports a 'rename' of its own name).
      if (event === 'rename' && local === base) { this.lost(key, handle()); return }
      this.coalescer.note(name)
    }
  }

  /** Close every watch at or under this top-level folder and mark it missing (never the root watch). */
  private dropUnder(top: string): void {
    for (const [key, handle] of [...this.handles]) {
      const rel = key.slice(2)
      if (rel === '' || (rel !== top && !rel.startsWith(`${top}/`))) continue
      try { handle.close() } catch { /* already closed */ }
      this.handles.delete(key)
      this.missing.add(key)
    }
  }

  /** A watch died by itself: forget it (only while it is still the open one), mark it missing and report its folder. */
  private lost(key: string, handle: WatchHandle | null): void {
    if (this.disposed || handle === null || this.handles.get(key) !== handle) return
    try { handle.close() } catch { /* already closed */ }
    this.handles.delete(key)
    this.missing.add(key)
    const rel = key.slice(2)
    this.coalescer.note(rel === '' ? null : rel)
  }

  private open(key: string, spec: WatchSpec): 'open' | 'missing' | 'unsupported' {
    const path = `${this.root.replace(/[\\/]+$/u, '')}/${spec.rel}`
    let handle: WatchHandle | null = null
    // `gone` may come before `watchFn` returns: then the handle is dropped right after it is kept.
    const early = { died: false }
    const gone = (): void => { if (handle === null) early.died = true; else this.lost(key, handle) }
    let created: WatchHandle
    try {
      created = this.watchFn(path, { recursive: spec.recursive }, this.listener(spec.rel, key, () => handle), gone)
    } catch (error) {
      // Only a platform without recursive watches moves the watcher to the per-directory set. A
      // missing folder, or a refused or busy one (EPERM, EACCES, EMFILE, ENOSPC from the inotify
      // limit...), is marked missing and tried again at the next arm (every body refresh).
      if (spec.recursive && (error as { code?: string }).code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') return 'unsupported'
      this.missing.add(key)
      return 'missing'
    }
    handle = created
    this.handles.set(key, created)
    this.missing.delete(key)
    this.opens += 1
    if (early.died) { this.lost(key, created); return 'missing' }
    return 'open'
  }

  /** Workspace-relative folders whose watch is not open (missing, or the open failed), sorted. */
  get missingFolders(): string[] {
    return [...this.missing].map(key => key.slice(2)).sort()
  }

  /**
   * Armed recursively and the AIDLC folder is watched: the watcher reports every change the kit's
   * `status`/`resume` read, so a backstop need not refresh them at the watcher's pace (hub `poke`).
   * A missing `[paths]` folder or campaign ledger folder does not count: no kit view depends on the
   * watcher for them (each backstop re-reads and re-arms, so a folder that appears is armed then).
   */
  get reliable(): boolean {
    if (this.disposed || !this.recursive || this.targets === null) return false
    const aidlc = this.targets.aidlc ?? this.targets.folders[0]
    return aidlc !== undefined && this.handles.has(specKey({ rel: aidlc, recursive: true }))
  }

  /** A change the hub learned of another way: coalesced with any burst in flight. */
  poke(): void { this.coalescer.note(null) }
  flush(): void { this.coalescer.flush() }

  close(): void {
    for (const handle of this.handles.values()) {
      try { handle.close() } catch { /* already closed */ }
    }
    this.handles.clear()
    this.missing.clear()
  }

  dispose(): void {
    this.disposed = true
    this.close()
    this.coalescer.dispose()
  }
}
