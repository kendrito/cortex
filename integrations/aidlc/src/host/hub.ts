/**
 * Workspaces and session bodies (MASTER-PLAN A.3 Watching, Scheduler, Publishing; D.2; L14).
 *   - `WorkspaceHub`: one per AIDLC-active workspace root, shared by every session on it: one
 *     watcher set and one kit queue, whatever the number of sessions.
 *   - `SessionPublisher`: one per session whose body was asked for: its snapshot builder (the
 *     body carries session-scoped blocks such as the Now card and approvals), the patch ring and
 *     the tick limiter. Only an AIDLC-active session ticks; any live session can be read (the
 *     pane's off state and setup card read the same body), but nothing is ever written into the
 *     log of a session that is not using AIDLC.
 */

import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { campaignPatch } from '../campaign/diff.js'
import { GATE_KEYS } from '../contract/index.js'
import type { AidlcBody, BodyBlock, GateKey, Iso } from '../contract/index.js'
import type { KitCall, KitRunner } from '../kit/index.js'
import { CONFIG_PATH, DEFAULT_PATHS, parseToml, resolveConfig, SnapshotBuilder, tomlGet } from '../snapshot/index.js'
import type { HostState, KitInputs, RefreshResult, WorkspaceFiles, WorkspaceFs } from '../snapshot/index.js'
import type { Clock } from './publish.js'
import { PatchRing, TickLimiter } from './publish.js'
import { BACKSTOP_STATUS_INTERVAL_MS, campaignJunitDir, campaignResultsSpec, gateInputs, KitScheduler, promptLogDir, STATUS_MIN_INTERVAL_MS } from './scheduler.js'
import type { WatchFn } from './watcher.js'
import { watchTargets, WorkspaceWatcher } from './watcher.js'

/** Where `init` writes its configuration; its presence means AIDLC is installed. */
export const configPath = (workspace: string): string => resolve(workspace, CONFIG_PATH)
export const isInstalled = (workspace: string): boolean => existsSync(configPath(workspace))

/**
 * The project an AIDLC session judges: the nearest folder at or above `dir` that holds an AIDLC
 * install, or `dir` itself when none does (a session can move into a subfolder).
 */
export function projectRoot(dir: string, installed: (path: string) => boolean = isInstalled): string {
  let current = resolve(dir)
  for (let depth = 0; depth < 64; depth++) {
    if (installed(current)) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return resolve(dir)
}

const slash = (path: string): string => path.replace(/\\/gu, '/').replace(/\/+$/u, '')

/**
 * The identity of a workspace for counting (L14: one watcher set and one kit queue per workspace):
 * the resolved path with forward slashes, without a trailing slash, case-folded where the file
 * system is (Windows, macOS), so two spellings of one folder count as one workspace.
 */
export function workspaceKey(root: string, platform: string = process.platform): string {
  const key = slash(resolve(root))
  return platform === 'win32' || platform === 'darwin' ? key.toLowerCase() : key
}

/**
 * A map keyed by workspace (`workspaceKey`): `get`, `has`, `set` and `delete` take any spelling of
 * a root, so two sessions on one folder whose working directories differ in case (a CLI and the
 * desktop) share one entry (L14: one watcher set and one kit queue per workspace). Iteration gives
 * the keys; the root as first spelled stays on the value (`WorkspaceHub.root`).
 */
export class WorkspaceMap<V> extends Map<string, V> {
  override get(root: string): V | undefined { return super.get(workspaceKey(root)) }
  override has(root: string): boolean { return super.has(workspaceKey(root)) }
  override set(root: string, value: V): this { return super.set(workspaceKey(root), value) }
  override delete(root: string): boolean { return super.delete(workspaceKey(root)) }
}

/** Two spellings of one workspace root. */
export const sameWorkspace = (a: string, b: string): boolean => a === b || workspaceKey(a) === workspaceKey(b)

/**
 * May the integration gate be `hard` for the kit (its push guard is a no-op otherwise:
 * guards.py `_hard_review_errors` skips a gate that is not hard)? Read from the repo config text
 * the way the host reads it, and true whenever the host's reading could differ from the kit's:
 * no or unreadable text, `[[overrides]]` (the kit applies them; the host does not), a profile
 * written in another case or missing (the kit refuses it), or any problem the host found.
 */
export function integrationMayBeHard(raw: string | null): boolean {
  if (raw === null) return true
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const parsed = parseToml(text)
  if (parsed.problems.length > 0 || tomlGet(parsed.table, 'overrides') !== undefined || /^[ \t]*\[\[[ \t]*["']?overrides["']?[ \t]*\]\]/mu.test(text)) return true
  const profile = tomlGet(parsed.table, 'profile')
  if (typeof profile !== 'string' || !['minimal', 'standard', 'full', 'maintainer'].includes(profile)) return true
  const config = resolveConfig(text)
  return config.problems.length > 0 || config.gates.integration === 'hard'
}

/** git HEAD of a workspace, read from `.git` without a spawn ('' when there is none). */
export async function gitHead(root: string, fs: WorkspaceFs): Promise<string> {
  const base = `${slash(root)}/.git`
  const head = (await fs.readText(`${base}/HEAD`))?.trim() ?? ''
  const ref = /^ref:\s*(\S+)$/u.exec(head)?.[1]
  if (ref === undefined) return head.slice(0, 64)
  const direct = (await fs.readText(`${base}/${ref}`))?.trim()
  if (direct !== undefined && direct !== '') return direct.slice(0, 64)
  const packed = await fs.readText(`${base}/packed-refs`)
  const line = packed?.split(/\r?\n/u).find(entry => entry.endsWith(` ${ref}`))
  return line?.split(' ')[0]?.slice(0, 64) ?? ref
}

/** What one walk of a gate's inputs found: the newest modification time, the file count, and an order-free hash of every (path, mtime, size). */
export interface InputsPrint { newest: number; count: number; hash: string }

/** FNV-1a over one string (32 bits). */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * The evidence print of workspace-relative prefixes (bounded walk; links are not followed): the
 * newest modification time, how many files, and a hash of each file's relative path, mtime and
 * size, combined without regard to the order the folders list them in. A deleted or renamed
 * input (a rename keeps the mtime) changes the count or the hash, so the check is not skipped.
 * `exclude` prefixes are left out (the prompt log, which no gate verdict reads).
 */
export async function inputsPrint(root: string, prefixes: readonly string[], fs: WorkspaceFs, exclude: readonly string[] = [], limit = 4_000): Promise<InputsPrint> {
  let newest = 0
  let count = 0
  let sum = 0
  let mix = 0
  const base = slash(root)
  const skipped = exclude.map(prefix => prefix.replace(/\\/gu, '/').replace(/\/+$/u, ''))
  const visited = new Set<string>()
  const visit = async (rel: string, depth: number): Promise<void> => {
    if (count >= limit || depth > 6 || visited.has(rel)) return
    if (skipped.some(prefix => rel === prefix || rel.startsWith(`${prefix}/`))) return
    const abs = `${base}/${rel}`
    const stat = await fs.stat(abs)
    if (stat !== null) {
      visited.add(rel)
      count += 1
      newest = Math.max(newest, stat.mtimeMs)
      const one = fnv1a(`${rel}\u0000${String(stat.mtimeMs)}\u0000${String(stat.size)}`)
      sum = (sum + one) >>> 0
      mix = (mix ^ Math.imul(one, 0x9e3779b1)) >>> 0
      return
    }
    const entries = await fs.readDir(abs)
    if (entries === null) return
    visited.add(rel)
    for (const entry of entries) {
      if (count >= limit) return
      await visit(`${rel}/${entry.name}`, depth + 1)
    }
  }
  for (const prefix of prefixes) await visit(prefix.replace(/\\/gu, '/').replace(/\/+$/u, ''), 0)
  return { newest, count, hash: `${sum.toString(16)}.${mix.toString(16)}` }
}

/**
 * A view of `fs` that reads each path at most once (R4-4): one drain's gate prints share it, so a
 * file that is an input of several gates is stat'ed once and git HEAD is read once.
 */
export function onceFs(fs: WorkspaceFs): WorkspaceFs {
  const stats = new Map<string, Promise<Awaited<ReturnType<WorkspaceFs['stat']>>>>()
  const dirs = new Map<string, Promise<Awaited<ReturnType<WorkspaceFs['readDir']>>>>()
  const texts = new Map<string, Promise<string | null>>()
  const once = <T>(map: Map<string, Promise<T>>, path: string, read: () => Promise<T>): Promise<T> => {
    let hit = map.get(path)
    if (hit === undefined) { hit = read(); map.set(path, hit) }
    return hit
  }
  return {
    stat: path => once(stats, path, () => fs.stat(path)),
    readDir: path => once(dirs, path, () => fs.readDir(path)),
    readText: path => once(texts, path, () => fs.readText(path)),
  }
}

/**
 * The evidence prints of several gates from one walk (R4-4): `head|newest:count:hash` per gate,
 * with each file read at most once and HEAD read once. `extra(gate)` is appended after a `|` when
 * it gives a string (the validation gate's `--results` spec).
 */
export async function gatePrints(
  root: string, gates: readonly GateKey[], inputs: Record<GateKey, string[]>, fs: WorkspaceFs, ignored: readonly string[],
  extra?: (gate: GateKey) => Promise<string | null> | string | null,
): Promise<Map<GateKey, string>> {
  const shared = onceFs(fs)
  const head = await gitHead(root, shared)
  const out = new Map<GateKey, string>()
  for (const gate of gates) {
    const walk = await inputsPrint(root, inputs[gate], shared, ignored)
    const print = `${head}|${String(walk.newest)}:${String(walk.count)}:${walk.hash}`
    const more = extra === undefined ? null : await extra(gate)
    out.set(gate, more === null ? print : `${print}|${more}`)
  }
  return out
}

export interface HubDeps {
  fs: WorkspaceFs
  runner: KitRunner
  clock: Clock
  /** null: no file watching (tests, or a platform without fs.watch); the backstops still refresh. */
  watchFn: WatchFn | null
  now(): Iso
  /**
   * Is AIDLC set up in this root (its `aidlc/aidlc.config.toml` exists)? The kit queue makes no call
   * while it is not. The runtime always passes its own (`RuntimeDeps.installed`, default
   * `isInstalled`); absent (a bare hub in a test): treated as set up.
   */
  installed?: (root: string) => boolean
  /** Each kit call the kit queue starts by itself (not the `aidlc_check` tool): the host-initiated count. */
  hostCall?: (kind: KitCall['kind']) => void
}

/** The campaign ledger folder (campaign/store.ts), watched for the validation gate's JUnit files. */
const CAMPAIGNS_DIR = '.cortex/aidlc/campaigns'

/** One workspace's shared watcher set and kit queue. */
export class WorkspaceHub {
  readonly scheduler: KitScheduler
  readonly watcher: WorkspaceWatcher | null
  readonly sessions = new Set<string>()
  /** The campaign each session of this workspace runs (its id), from the campaign block of its body. */
  private readonly campaigns = new Map<string, string>()
  private files: WorkspaceFiles | null = null
  /**
   * The steady/churn marker of this workspace (D.2 "Kit calls", defects/pass-7-r3.md N4). It moves
   * in exactly two places: a watcher burst that reached the kit inputs (a re-read and a `status` +
   * `resume` refresh at the 2 s spacing), and each `check` the kit queue starts by itself. The
   * queue starts a check only when gate evidence changed (also where no watcher burst counts: a
   * campaign JUnit file, git HEAD after a commit), was never checked, went stale (a full check or
   * an accepted tool result dropped its print, an answer could not be used) or a full check was
   * asked for. So an interval in which this did not move had no designed work beyond the 30 s
   * backstop `status` + `resume` and the prompt log: a steady one.
   */
  kitInputBursts = 0

  constructor(
    readonly root: string,
    deps: HubDeps,
    /**
     * Files changed (paths of one burst; empty: unknown) or kit results changed (paths null); a
     * backstop names the session that re-reads its own body (`except`), so it is read once.
     */
    private readonly changed: (hub: WorkspaceHub, paths: readonly string[] | null, except?: string | null) => void,
  ) {
    const installed = deps.installed
    // Always passed: a check the queue starts by itself moves the marker, with or without a counter.
    const hostCall = (kind: KitCall['kind']): void => {
      if (kind === 'check') this.kitInputBursts += 1
      deps.hostCall?.(kind)
    }
    this.scheduler = new KitScheduler({
      root, runner: deps.runner, clock: deps.clock, now: deps.now,
      changed: () => this.changed(this, null),
      fingerprint: async gate => (await this.prints([gate], deps.fs)).get(gate)!,
      fingerprints: gates => this.prints(gates, deps.fs),
      enabled: () => this.enabledGates(),
      inputs: () => this.inputs(),
      // Always aidlc/aidlc.config.toml: `[paths].aidlc_root` moves the lifecycle folder, never the config.
      configPath: CONFIG_PATH,
      ignored: () => this.ignored(),
      results: () => this.resultsSpec(deps.fs),
      ...installed === undefined ? {} : { installed: () => installed(root) },
      hostCall,
    })
    this.watcher = deps.watchFn === null ? null : new WorkspaceWatcher(root, paths => this.filesChanged(paths), deps.watchFn, deps.clock)
  }

  /**
   * The gates' evidence prints from one walk (R4-4): HEAD, then the newest mtime, the file count and
   * the (path, mtime, size) hash of each gate's inputs, so a deleted or renamed input changes the
   * print too; the prompt log is left out. The validation check is judged with `--results` too: a
   * campaign that starts or stops, or a new `[paths].test_results`, changes the evidence even when
   * no input file is newer. The head stays the first `|` part (runCheck reads it from there).
   */
  private async prints(gates: readonly GateKey[], fs: WorkspaceFs): Promise<Map<GateKey, string>> {
    let spec: Promise<string | null> | null = null
    return gatePrints(this.root, gates, this.inputs(), fs, this.ignored(), gate => {
      if (gate !== 'validation') return null
      spec ??= this.resultsSpec(fs)
      return spec.then(value => value ?? '')
    })
  }

  /** The parsed workspace of the newest refresh (any session's): watch targets and gate inputs follow its config. */
  noteFiles(files: WorkspaceFiles | null): void {
    if (files === null) return
    this.files = files
    const paths = files.config?.paths
    this.watcher?.arm(watchTargets(files.aidlcRoot, { requirements: paths?.requirements ?? null, design: paths?.designHld ?? null, waivers: paths?.rtmWaivers ?? DEFAULT_PATHS.rtmWaivers }))
  }

  inputs(): Record<GateKey, string[]> {
    const paths = this.files?.config?.paths
    const inputs = gateInputs(this.files?.aidlcRoot ?? 'aidlc', { requirements: paths?.requirements ?? null, design: paths?.designHld ?? null })
    // A campaign's JUnit files are validation evidence (`--results`): a new file re-checks the gate.
    for (const id of this.campaignIds()) inputs.validation.push(campaignJunitDir(id))
    return inputs
  }

  /**
   * A session's campaign (its body's campaign block id; null when it runs none or it was cancelled).
   * Called on every body build of a governed session, so it is a cheap map write.
   */
  noteCampaign(sessionId: string, id: string | null): void {
    if (id === null) this.campaigns.delete(sessionId)
    else this.campaigns.set(sessionId, id)
  }

  /** A session left this workspace. */
  leave(sessionId: string): void {
    this.sessions.delete(sessionId)
    this.campaigns.delete(sessionId)
  }

  /** Workspace-relative folders no gate verdict and no body block reads: the kit's prompt log (P3-8). */
  ignored(): string[] {
    return [promptLogDir(this.files?.aidlcRoot ?? 'aidlc')]
  }

  /**
   * A path whose change neither the kit's `status`/`resume` nor the body builder reads: inside the
   * prompt log, or inside the campaign ledger folder (`.cortex/aidlc/campaigns/<id>/...`: the
   * campaign host rebuilds its own block; its JUnit files reach the validation gate through the
   * gate inputs). The folders themselves (a folder that appears) still count, so a watch target
   * that was missing is armed by the re-read.
   */
  quiet(path: string): boolean {
    const inside = (prefix: string): boolean => path.startsWith(`${prefix}/`)
    return this.ignored().some(prefix => path === prefix || inside(prefix)) || inside(CAMPAIGNS_DIR)
  }

  /** The campaigns running in this workspace, sorted, each once. */
  campaignIds(): string[] {
    return [...new Set(this.campaigns.values())].sort()
  }

  /**
   * `--results` for a validation check while campaigns run here: the repo's `[paths].test_results`
   * plus the campaigns' JUnit files (`campaignResultsSpec`); null (the kit's own setting) otherwise.
   * Read at check time, off the turn path.
   */
  private async resultsSpec(fs: WorkspaceFs): Promise<string | null> {
    const ids = this.campaignIds()
    if (ids.length === 0) return null
    const raw = await fs.readText(`${slash(this.root)}/${CONFIG_PATH}`)
    if (raw === null) return null
    const parsed = parseToml(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
    return campaignResultsSpec(tomlGet(parsed.table, 'paths.test_results'), ids)
  }

  private enabledGates(): GateKey[] {
    const gates = this.files?.config?.gates
    if (gates === undefined) return [...GATE_KEYS]
    return (Object.keys(gates) as GateKey[]).filter(key => gates[key] !== 'off')
  }

  /**
   * A burst of file changes (the watcher's; empty: unknown paths). The bodies are re-read and the
   * kit's `status` + `resume` refreshed (2 s spacing) only when a path could change what they read:
   * a burst confined to the prompt log or the campaign ledgers re-reads nothing and spawns nothing
   * (D.2 "Kit calls"). The touched gates are scheduled either way (a campaign JUnit file is
   * validation evidence; the prompt log touches no gate); a burst that touches no gate never
   * moves a pending quiet timer.
   */
  filesChanged(paths: readonly string[]): void {
    const kitInputs = paths.length === 0 || paths.some(path => !this.quiet(path))
    if (kitInputs) {
      this.kitInputBursts += 1
      this.changed(this, paths)
      void this.scheduler.refreshStatus()
    }
    this.scheduler.filesChanged(paths.length === 0 ? [null] : paths)
  }

  /**
   * A backstop (a turn end, a command, a route): something may have changed that no watch event
   * reported. The other sessions of this workspace re-read their bodies (the caller re-reads its
   * own, `except`, so one backstop reads each body once), every gate is marked for its quiet,
   * fingerprinted check (a quiet timer already due within 5 s is left as it is, so backstops neither
   * delay nor multiply the checks; a later one is pulled in to 5 s), and `status` + `resume` run at most once per 30 s while the watcher is
   * armed recursively on the AIDLC folder (`WorkspaceWatcher.reliable`: it reports real changes
   * itself, at the 2 s spacing; a missing `[paths]` or campaign ledger folder does not count), every
   * 2 s otherwise (no watcher, the AIDLC folder missing, or the per-directory fallback).
   */
  poke(except: string | null = null): void {
    this.changed(this, [], except)
    void this.scheduler.refreshStatus(this.watcher?.reliable === true ? BACKSTOP_STATUS_INTERVAL_MS : STATUS_MIN_INTERVAL_MS)
    this.scheduler.filesChanged([null], true)
  }

  get kit(): KitInputs { return this.scheduler.kit }

  dispose(): void {
    this.watcher?.dispose()
    this.scheduler.dispose()
  }
}

export interface PublisherDeps {
  fs: WorkspaceFs
  clock: Clock
  /** Append one tick record; false when the session is not live (the change is kept in memory). */
  tick(rev: number, blocks: BodyBlock[]): void
  /** The body changed (after the ring has it). */
  changed(result: { rev: number; blocks: readonly BodyBlock[]; body: AidlcBody }): void
}

/** One session's body: builder, ring and tick limiter. */
export class SessionPublisher {
  readonly builder: SnapshotBuilder
  readonly ring = new PatchRing()
  readonly ticks: TickLimiter
  /** Ticks are written only while the session runs under AIDLC. */
  publishing = false
  private first: Promise<void> | null = null
  rebuilds = 0

  constructor(readonly sessionId: string, readonly root: string, startRev: number, private readonly deps: PublisherDeps) {
    // The campaign engine's patch builder (A07): run-length unit edits and keyed module and parked
    // edits instead of the whole block each tick (D.2 median patch under 4 KB; D.1 identity of the
    // untouched modules and parked rows on the reader's side).
    this.builder = new SnapshotBuilder({ root, fs: deps.fs, rev: startRev, campaignDiffer: (prev, next) => campaignPatch(prev, next) ?? { replace: next } })
    this.ticks = new TickLimiter((rev, blocks) => deps.tick(rev, blocks), deps.clock)
  }

  get body(): AidlcBody | null { return this.ring.body }

  /** Re-read the files and rebuild. Never throws: a build error is reported by the caller's catch. */
  async refresh(kit: KitInputs, host: () => HostState): Promise<void> {
    const run = this.builder.refresh(kit, host()).then(result => this.take(result))
    if (this.first === null) this.first = run.catch(() => undefined)
    await run
  }

  /** Rebuild from the files in hand (host state or kit results changed); reads the files when none are in hand yet. */
  rebuild(kit: KitInputs, host: () => HostState): Promise<void> | null {
    const result = this.builder.rebuildFromCache(kit, host())
    if (result === null) return this.refresh(kit, host)
    this.take(result)
    return null
  }

  /** Resolves when the first body exists. */
  ready(kit: KitInputs, host: () => HostState): Promise<void> {
    if (this.ring.body !== null) return Promise.resolve()
    return this.first ?? this.refresh(kit, host)
  }

  private take(result: RefreshResult): void {
    this.rebuilds += 1
    if (!result.changed) return
    if (result.patch === null) this.ring.reset(result.body)
    else this.ring.push(result.patch, result.body)
    if (this.publishing) this.ticks.note(result.body.rev, result.blocks)
    this.deps.changed({ rev: result.body.rev, blocks: result.blocks, body: result.body })
  }

  dispose(): void {
    this.ticks.flush()
    this.ticks.dispose()
  }
}
