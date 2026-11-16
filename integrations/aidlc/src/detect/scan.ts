/**
 * Builds the workspace summary from disk (MASTER-PLAN B.1): `git ls-files` (tracked and untracked
 * but not ignored files) or, when the workspace root holds no repository or its git settings name a
 * program (the kit's own scan, `scanWorkspaceGitConfig`), a bounded directory walk;
 * the git call is hardened so nothing the repository configures can start a program (no monitor, no
 * hook, no lazy fetch and so no transport program); at most 50,000 paths and a 1 s budget for the whole summary. Lines are counted by reading source files until the
 * budget runs out, in an order spread across languages and directories; files not reached are
 * extrapolated from the ones that were and the language is marked `estimated`. Everything stays on
 * the machine: no network, and the summary holds counts and project file names only.
 *
 * Host only (Node). The pure aggregation is `workspace.ts`; `index.ts` does not re-export this file
 * so the pane bundle never pulls in Node modules.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import type { Dirent } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { GIT_NO_FETCH_ENV, NO_HOOKS_DIR } from '../kit/constants.js'
import { safeSearchPath, scrubEnv } from '../kit/env.js'
import { scanWorkspaceGitConfig } from '../kit/git-safety.js'
import { compileTable, DEFAULT_PAIR_TABLE } from './table.js'
import type { PairTable } from './table.js'
import { isIgnoredPath, normalizePath, summarizeEntries } from './workspace.js'
import type { PathEntry, WorkspaceSummary } from './workspace.js'

export interface PathListing {
  paths: string[]
  source: 'git' | 'walk'
  /**
   * The listing is not the whole workspace: it stopped at the path cap or the time limit, or the
   * root could not be read. An empty listing with this mark means "not known", never "empty".
   */
  truncated: boolean
}

export interface LineCount {
  lines: number
  /** The file was over the read cap and its lines were estimated from its size. */
  estimated: boolean
  bytes: number
}

export interface ScanOptions {
  table?: PairTable
  /** Wall-clock budget for the whole summary, in ms (default 1000). */
  budgetMs?: number
  /** Most paths listed (default 50,000). */
  maxPaths?: number
  /** Total bytes read for line counts (default 48 MiB). */
  maxReadBytes?: number
  /** Files larger than this are not read; their lines are estimated from their size (default 1 MiB). */
  maxFileBytes?: number
  /** Parallel file reads (default 16). */
  concurrency?: number
  /** Try `git ls-files` first (default true). */
  useGit?: boolean
  /**
   * The folders outside the workspace that its agents may write (the session's extra writable
   * folders). The git of the listing is never looked up in a `PATH` entry inside one of them.
   */
  writableRoots?: readonly string[]
  /** Read the root `package.json` dependency names for test frameworks (default true). */
  readManifest?: boolean
  /** Test seam: replaces the listing. */
  listPaths?: (root: string, limits: { maxPaths: number; deadline: number; now: () => number }) => Promise<PathListing>
  /** Test seam: replaces reading one file. */
  countLines?: (absolutePath: string, maxFileBytes: number) => Promise<LineCount | null>
  /** Test seam: the clock (ms). */
  now?: () => number
}

export const SCAN_DEFAULTS = {
  budgetMs: 1000, maxPaths: 50_000, maxReadBytes: 48 * 1024 * 1024, maxFileBytes: 1024 * 1024, concurrency: 16,
} as const

/** Share of the budget the listing may use; the rest is for line counts. */
const LIST_SHARE = 0.7
/**
 * Share of the listing time git has to print its first path. A git that printed nothing by then
 * (a cold start on a busy machine) is stopped and the rest of the listing time goes to the walk,
 * so a small workspace is still listed in full and never reported as "0 files".
 */
export const GIT_FIRST_PATH_SHARE = 0.6
/** The longest delay a timer takes; a longer one would fire at once. */
const TIMER_MAX_MS = 2_147_483_647
/** Least time kept free at the end of the budget for the aggregation. */
const TAIL_MIN_MS = 25
/** Time kept free for the aggregation of a full listing (50,000 paths); it scales with the listing. */
const TAIL_FULL_MS = 150
/** The aggregation does about this many times the work of the pre-pass, which is timed as a check on slow machines. */
const TAIL_PREPASS_FACTOR = 4

/** Milliseconds kept free at the end of the budget so the aggregation of `paths` paths fits inside it. */
export function tailMs(paths: number, prepassMs = 0): number {
  return Math.max(TAIL_MIN_MS, Math.ceil((paths / SCAN_DEFAULTS.maxPaths) * TAIL_FULL_MS), Math.ceil(prepassMs * TAIL_PREPASS_FACTOR))
}
/** Bytes per line assumed for a file over the read cap. */
const BYTES_PER_LINE = 36

/**
 * Builds the summary of a workspace root. Never throws: an unreadable root, a failed listing or a
 * listing that ran out of time before its first path gives an empty summary marked `truncated`
 * (not known), so no caller reads it as an empty workspace; only a listing that finished with no
 * files is empty and not truncated.
 */
export async function summarizeWorkspace(root: string, options: ScanOptions = {}): Promise<WorkspaceSummary> {
  const now = options.now ?? (() => performance.now())
  const start = now()
  const budget = Math.max(50, options.budgetMs ?? SCAN_DEFAULTS.budgetMs)
  const maxPaths = Math.max(1, options.maxPaths ?? SCAN_DEFAULTS.maxPaths)
  const table = options.table ?? DEFAULT_PAIR_TABLE
  const compiled = compileTable(table)
  const listDeadline = start + budget * LIST_SHARE

  let listing: PathListing
  try {
    listing = options.listPaths
      ? await options.listPaths(root, { maxPaths, deadline: listDeadline, now })
      : await listWorkspacePaths(root, {
        maxPaths, deadline: listDeadline, now, useGit: options.useGit ?? true,
        ...options.writableRoots === undefined ? {} : { writableRoots: options.writableRoots },
      })
  } catch {
    // A listing that failed says nothing about the workspace: not known, never "empty".
    listing = { paths: [], source: 'walk', truncated: true }
  }
  if (listing.paths.length > maxPaths) listing = { ...listing, paths: listing.paths.slice(0, maxPaths), truncated: true }
  // An empty listing that used up its time ran out of time; it did not prove an empty workspace.
  if (listing.paths.length === 0 && !listing.truncated && now() >= listDeadline) listing = { ...listing, truncated: true }

  // Source files to count, spread across languages (round-robin) and directories (strided).
  // Paths are normalized once here; the entries below reuse them.
  const prepassStart = now()
  const normalized = listing.paths.map(normalizePath)
  const byLanguage = new Map<string, string[]>()
  for (const path of normalized) {
    if (isIgnoredPath(path)) continue
    const base = path.slice(path.lastIndexOf('/') + 1)
    const dot = base.lastIndexOf('.')
    if (dot <= 0) continue
    const ext = base.slice(dot).toLowerCase()
    const language = ext === '.h' ? 'header' : compiled.extToLanguage.get(ext)
    if (language === undefined) continue
    let list = byLanguage.get(language)
    if (!list) { list = []; byLanguage.set(language, list) }
    list.push(path)
  }
  const order = spreadOrder([...byLanguage.values()])
  // The tail scales with the listing (and with the pre-pass just timed), so the whole call returns inside the budget.
  const endDeadline = start + budget - tailMs(normalized.length, now() - prepassStart)

  const counts = new Map<string, LineCount>()
  const countLines = options.countLines ?? countFileLines
  const maxFileBytes = options.maxFileBytes ?? SCAN_DEFAULTS.maxFileBytes
  const maxReadBytes = options.maxReadBytes ?? SCAN_DEFAULTS.maxReadBytes
  let readBytes = 0
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < order.length && now() < endDeadline && readBytes < maxReadBytes) {
      const path = order[next++]
      if (path === undefined) break
      try {
        const count = await countLines(join(root, path), maxFileBytes)
        if (count) { counts.set(path, count); if (!count.estimated) readBytes += count.bytes }
      } catch {
        // An unreadable file is left uncounted and extrapolated like the ones not reached.
      }
    }
  }
  const concurrency = Math.max(1, Math.min(64, options.concurrency ?? SCAN_DEFAULTS.concurrency))
  if (now() < endDeadline) await Promise.all(Array.from({ length: concurrency }, worker))

  let dependencies: string[] = []
  if ((options.readManifest ?? true) && !options.listPaths && listing.paths.includes('package.json') && now() < endDeadline) {
    dependencies = await manifestDependencies(join(root, 'package.json'))
  }

  const entries: PathEntry[] = normalized.map(path => {
    const count = counts.get(path)
    return count ? { path, lines: count.lines, estimated: count.estimated } : { path }
  })
  const summary = summarizeEntries(entries, { table, source: listing.source, truncated: listing.truncated, dependencies })
  // The time of the whole call, aggregation included.
  summary.elapsedMs = Math.max(0, Math.round(now() - start))
  return summary
}

/** Round-robin over the lists, each list visited in a strided order so a partial read is a fair sample. */
export function spreadOrder(lists: readonly (readonly string[])[]): string[] {
  const strided = lists.map(list => {
    const n = list.length
    if (n <= 2) return [...list]
    let step = Math.max(1, Math.floor(n * 0.618))
    while (gcd(step, n) !== 1) step += 1
    const out: string[] = []
    for (let i = 0, at = 0; i < n; i += 1, at = (at + step) % n) out.push(list[at] as string)
    return out
  })
  const total = strided.reduce((sum, list) => sum + list.length, 0)
  const out: string[] = []
  for (let round = 0; out.length < total; round += 1) {
    for (const list of strided) {
      const item = list[round]
      if (item !== undefined) out.push(item)
    }
  }
  return out
}

function gcd(a: number, b: number): number {
  let x = a
  let y = b
  while (y !== 0) [x, y] = [y, x % y]
  return x
}

/**
 * Lists workspace-relative paths: `git ls-files` when the root holds a repository, a bounded walk
 * otherwise, and also when git printed nothing in its share of the time (`GIT_FIRST_PATH_SHARE`).
 * An empty result is `truncated` unless the walk finished: the time ran out or the root could not
 * be read, which is not the same as an empty workspace.
 */
export async function listWorkspacePaths(
  root: string,
  limits: { maxPaths: number; deadline: number; now: () => number; useGit?: boolean; writableRoots?: readonly string[] },
): Promise<PathListing> {
  if (limits.useGit !== false) {
    const start = limits.now()
    const left = limits.deadline - start
    const firstPathBy = Number.isFinite(left) ? start + Math.max(0, left) * GIT_FIRST_PATH_SHARE : limits.deadline
    const git = await gitPaths(root, {
      maxPaths: limits.maxPaths, deadline: limits.deadline, now: limits.now, firstPathBy,
      ...limits.writableRoots === undefined ? {} : { writableRoots: limits.writableRoots },
    })
    if (git && git.paths.length > 0) return git
  }
  const walked = await walkPaths(root, limits)
  if (walked.paths.length === 0 && !walked.truncated && limits.now() >= limits.deadline) return { ...walked, truncated: true }
  return walked
}

/**
 * Git settings forced on the listing (defects/pass-*-r3.md R3-2). The listing runs on the host,
 * outside the kit runner, on every start decision, so nothing the repository configures may start
 * a program: no monitor program (`core.fsmonitor`), no untracked cache (the index extension that
 * makes `ls-files --others` ask the monitor), no hook (`core.hooksPath` is a path that cannot
 * exist). Command-line settings win over the repository's own config.
 *
 * These settings do not cover a lazy fetch: `remote.*` and `extensions.*` cannot be overridden
 * with `-c`, so a planted partial-clone repository is stopped by the two environment entries
 * `gitListCommand` sets (`GIT_NO_LAZY_FETCH`, `GIT_ALLOW_PROTOCOL`).
 *
 * `core.virtualFilesystem` is emptied (hand-off review R2-3): some git builds run the program it
 * names on every index read, which the listing is. This is the second lock; the first is
 * `gitListingAllowed`, which keeps git out of a repository whose settings name any program.
 */
export const GIT_LIST_FORCED_CONFIG: readonly (readonly [string, (hooksDir: string) => string])[] = [
  ['core.quotepath', () => 'off'],
  ['core.fsmonitor', () => 'false'],
  ['core.untrackedCache', () => 'false'],
  ['core.hooksPath', hooksDir => hooksDir],
  ['core.virtualFilesystem', () => ''],
]

/** A hooks folder that can never exist: a path below the running executable, which is a file. */
export function neverHooksDir(execPath: string = process.execPath): string {
  return join(execPath, NO_HOOKS_DIR)
}

export interface GitListCommand {
  args: string[]
  env: Record<string, string>
}

/**
 * The arguments and environment of the hardened listing. The environment starts from the kit's
 * scrubbed base (`scrubEnv`, kit/env.ts: only the system, temp, home and locale entries a git needs
 * to start), so no API key, token or other host variable reaches a git started in the workspace
 * (hand-off review R2-3), and no `GIT_*` name either (a stray `GIT_DIR`, `GIT_CONFIG_*`,
 * `GIT_EXTERNAL_DIFF` and the like never reach this git; they are dropped again by name in case
 * the allowlist ever grows). Its `PATH` loses the entries inside the workspace, the entries inside
 * a folder its agents may write (`writable`, the session's extra writable folders: with workspace
 * `repo/packages/app` and extra folder `repo`, a planted `repo/node_modules/.bin/git` is never
 * started; hand-off review R3-3) and the relative ones; then the fixed
 * entries are set: no optional locks (the index is never written), no prompt, and repository
 * discovery pinned to the workspace root (`GIT_CEILING_DIRECTORIES` is its parent folder, so git
 * never adopts a repository above the workspace), and no lazy fetch. A planted repository can
 * name a promisor remote with an `uploadpack` program and an index whose skip-worktree root
 * `.gitignore` has no object; `ls-files --others --exclude-standard` then reads the ignore file
 * from the index, misses the object and fetches it, and the transport starts that program through
 * the shell. `GIT_NO_LAZY_FETCH=1` turns the fetch off in the git versions that know it (2.39.4+,
 * 2.44.1+, 2.45+); `GIT_ALLOW_PROTOCOL` set to a token that is no transport works in every git
 * since 2.6: it replaces every `protocol.*.allow` of the repository config, so any fetch dies in
 * the transport check before a program is started. The token is never empty (Windows cannot carry
 * an empty variable). The listing itself needs no transport. Both entries are the kit runner's own
 * (`GIT_NO_FETCH_ENV`, kit/constants.ts): one constant for every git Cortex starts in a workspace.
 */
export function gitListCommand(
  root: string,
  base: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  hooksDir: string = neverHooksDir(),
  writable: readonly string[] = [],
): GitListCommand {
  const args: string[] = []
  for (const [key, value] of GIT_LIST_FORCED_CONFIG) args.push('-c', `${key}=${value(hooksDir)}`)
  args.push('ls-files', '-z', '--cached', '--others', '--exclude-standard')
  const env = scrubEnv(base)
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('GIT_')) delete env[name]
  // One pass of the kit's own `PATH` cleaning per folder agents can write: the workspace, then each extra one.
  let search = safeSearchPath(base, root, platform)
  for (const folder of writable) {
    if (search === null) break
    search = safeSearchPath({ [search.name]: search.value }, folder, platform)
  }
  if (search) env[search.name] = search.value
  env.GIT_OPTIONAL_LOCKS = '0'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_CEILING_DIRECTORIES = dirname(resolvePath(root))
  Object.assign(env, GIT_NO_FETCH_ENV)
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1'
  return { args, env }
}

/** True when the workspace root itself holds a repository: a `.git` folder, or a `.git` file (a linked worktree or a submodule). */
export async function hasRepository(root: string): Promise<boolean> {
  try {
    const stat = await lstat(join(root, '.git'))
    return stat.isDirectory() || stat.isFile()
  } catch {
    return false
  }
}

/**
 * True when git may list this workspace: the root holds a repository and the kit's scan of the
 * config files git would read there (`scanWorkspaceGitConfig`: the repository, its includes, its
 * submodule stores and nested repositories) finds no setting that starts a program. The listing
 * runs before any kit call, so it applies the kit's own refusal (hand-off review R2-3): a
 * repository that sets `core.virtualFilesystem`, a filter or diff program, a remote program or the
 * like is never read by a git Cortex starts; the caller walks the folder instead. A scan that
 * cannot read something, or throws, refuses too (fail closed).
 */
export async function gitListingAllowed(root: string): Promise<boolean> {
  if (!await hasRepository(root)) return false
  try {
    return scanWorkspaceGitConfig(root).ok
  } catch {
    return false
  }
}

/**
 * The hardened `git ls-files -z --cached --others --exclude-standard`, streamed and stopped at the
 * path cap. Null (the caller walks instead) when the root holds no repository, so git is never
 * started in a plain folder and never lists a repository found above the workspace; null too, with
 * no git started, when the repository's settings name a program (`gitListingAllowed`); also null
 * when git fails, or prints no path by `firstPathBy` or by the deadline.
 */
export async function gitPaths(
  root: string,
  limits: { maxPaths: number; deadline: number; now: () => number; firstPathBy?: number; writableRoots?: readonly string[] },
): Promise<PathListing | null> {
  if (!await gitListingAllowed(root)) return null
  const command = gitListCommand(root, process.env, process.platform, neverHooksDir(), limits.writableRoots ?? [])
  return new Promise(resolve => {
    const delay = (until: number): number => Math.min(TIMER_MAX_MS, Math.max(1, Math.floor(until - limits.now())))
    const timeout = delay(limits.deadline)
    let child: ChildProcess
    try {
      child = spawn('git', command.args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: command.env })
    } catch {
      resolve(null)
      return
    }
    const stdout = child.stdout
    if (!stdout) {
      child.kill()
      resolve(null)
      return
    }
    const seen = new Set<string>()
    let rest = ''
    let truncated = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let firstTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: PathListing | null): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (firstTimer !== undefined) clearTimeout(firstTimer)
      if (child.exitCode === null) child.kill()
      resolve(value)
    }
    timer = setTimeout(() => finish(seen.size > 0 ? { paths: [...seen], source: 'git', truncated: true } : null), timeout)
    // No path by `firstPathBy`: give up on git (null) while the caller still has time to walk.
    if (limits.firstPathBy !== undefined && limits.firstPathBy < limits.deadline) {
      firstTimer = setTimeout(() => { if (seen.size === 0) finish(null) }, delay(limits.firstPathBy))
    }
    stdout.setEncoding('utf8')
    stdout.on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\0')
      rest = parts.pop() ?? ''
      for (const part of parts) {
        if (part === '') continue
        if (seen.size >= limits.maxPaths) { truncated = true; break }
        seen.add(part)
      }
      if (truncated) finish({ paths: [...seen], source: 'git', truncated: true })
    })
    child.on('error', () => finish(null))
    child.on('close', (code: number | null) => {
      if (code !== 0) { finish(null); return }
      if (rest !== '' && seen.size < limits.maxPaths) seen.add(rest)
      finish({ paths: [...seen], source: 'git', truncated })
    })
  })
}

/** Directories read at once by the walk. */
const WALK_READERS = 8

/**
 * Breadth-first walk, one level at a time, that skips dot and dependency directories and symbolic
 * links. `truncated` when it stopped at the path cap or the deadline, or the root could not be read.
 */
export async function walkPaths(root: string, limits: { maxPaths: number; deadline: number; now: () => number }): Promise<PathListing> {
  const paths: string[] = []
  let level: string[] = ['']
  let truncated = false
  let rootUnread = false
  while (level.length > 0 && !truncated) {
    const dirs = level
    const nextLevel: string[] = []
    let index = 0
    const reader = async (): Promise<void> => {
      while (index < dirs.length && !truncated) {
        if (limits.now() >= limits.deadline) { truncated = true; return }
        const dir = dirs[index++] as string
        let entries: Dirent[]
        try {
          entries = await readdir(dir === '' ? root : join(root, dir), { withFileTypes: true })
        } catch {
          // A root that cannot be read is not an empty workspace: the listing is marked incomplete.
          if (dir === '') rootUnread = true
          continue
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue
          const rel = dir === '' ? entry.name : `${dir}/${entry.name}`
          if (entry.isDirectory()) {
            if (!entry.name.startsWith('.') && !isIgnoredPath(`${entry.name}/`)) nextLevel.push(rel)
          } else if (entry.isFile()) {
            if (paths.length >= limits.maxPaths) { truncated = true; return }
            paths.push(rel)
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(WALK_READERS, dirs.length) }, reader))
    nextLevel.sort()
    level = nextLevel
  }
  paths.sort()
  return { paths, source: 'walk', truncated: truncated || rootUnread }
}

/** Counts the lines of one file; a file over the cap is estimated from its size. */
export async function countFileLines(path: string, maxFileBytes: number): Promise<LineCount | null> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    if (size > maxFileBytes) return { lines: Math.round(size / BYTES_PER_LINE), estimated: true, bytes: size }
    const buffer = await handle.readFile()
    return { lines: countNewlines(buffer), estimated: false, bytes: buffer.length }
  } finally {
    await handle.close()
  }
}

/** Lines in a buffer: newline count, plus one for a last line without a newline. */
export function countNewlines(buffer: Uint8Array): number {
  if (buffer.length === 0) return 0
  let lines = 0
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines += 1
  if (bytes[bytes.length - 1] !== 10) lines += 1
  return lines
}

/** Dependency names of the root manifest (dependencies and devDependencies), at most 256 KiB read. */
async function manifestDependencies(path: string): Promise<string[]> {
  try {
    const text = await readFile(path, 'utf8')
    if (text.length > 256 * 1024) return []
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return []
    const record = parsed as Record<string, unknown>
    const names: string[] = []
    for (const key of ['dependencies', 'devDependencies']) {
      const block = record[key]
      if (typeof block === 'object' && block !== null && !Array.isArray(block)) names.push(...Object.keys(block))
    }
    return names
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------------------------
// A small per-root cache, so a message does not rescan a workspace the watcher says is unchanged.

export interface SummaryCache {
  /** The summary of a root: a fresh cached one, the scan already in flight, or a new scan. An empty truncated summary is never reused. */
  get(root: string): Promise<WorkspaceSummary>
  /** Forget one root (a file changed) or every root. */
  invalidate(root?: string): void
}

/** Creates a cache of at most `maxRoots` summaries, each kept for `maxAgeMs` (default 60 s). */
export function createSummaryCache(options: ScanOptions & { maxAgeMs?: number; maxRoots?: number } = {}): SummaryCache {
  const maxAge = options.maxAgeMs ?? 60_000
  const maxRoots = options.maxRoots ?? 8
  const now = options.now ?? (() => performance.now())
  const entries = new Map<string, { at: number; value: Promise<WorkspaceSummary> }>()
  return {
    get(root) {
      const hit = entries.get(root)
      if (hit && now() - hit.at < maxAge) return hit.value
      const value = summarizeWorkspace(root, options)
      entries.delete(root)
      const entry = { at: now(), value }
      entries.set(root, entry)
      // A scan that learned nothing (no path before the time ran out) is not kept: the next message scans again.
      const drop = (): void => { if (entries.get(root) === entry) entries.delete(root) }
      void value.then(summary => { if (summary.truncated && summary.paths === 0) drop() }, drop)
      while (entries.size > maxRoots) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
      return value
    },
    invalidate(root) {
      if (root === undefined) entries.clear()
      else entries.delete(root)
    },
  }
}
