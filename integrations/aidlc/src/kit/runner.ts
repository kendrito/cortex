/**
 * Runs kit commands (MASTER-PLAN A.3 "Failure handling that never blocks a session", A.6, D.2).
 *   - One call = one typed `KitCall` (src/kit/args.ts); the argv is re-checked before every spawn.
 *   - Kit and Python are resolved per call (`locate`, cached `python` probe). A missing kit or
 *     Python answers at once, without a spawn, with the reason the pane shows. The process runs
 *     the probed interpreter itself (`kitPython`), never a launcher in front of it, so stopping
 *     the process stops Python.
 *   - Timeouts per call kind (constants.ts); a timed-out process is stopped.
 *   - Single flight: an identical read-only call that is already running is joined
 *     (`share: 'join'`, the default for read-only calls). `share: 'fresh'` asks for a result that
 *     started after the request: if one is running, exactly one more run follows it, shared by every
 *     `fresh` caller that arrived meanwhile (the scheduler's "a change during a call schedules
 *     exactly one more"); when every one of them leaves before it starts, it never starts. Writes
 *     and human commands never share.
 *   - A caller's abort ends only that caller's wait. A caller is counted on a flight in the same
 *     step that picks the flight for it, so one caller leaving can never stop a process another
 *     caller is about to wait on. When the last waiter leaves, the process is stopped and the
 *     flight is forgotten at once: a stopped flight is never joined, a later call starts afresh.
 *   - Circuit per workspace: three failures in a row (no start, timeout, unexpected exit, unreadable
 *     JSON) refuse further calls for 60 s without a spawn; a success closes it; `retry()` ("Retry
 *     the kit") closes it at once. A refusal by the kit (for example `init` into an existing
 *     install) or a cancelled call is not a failure.
 *   - Environment: see env.ts; `-B` and PYTHONDONTWRITEBYTECODE keep `__pycache__` out of the kit.
 *   - The workspace is untrusted input (defects/pass-1-r1.md P1-1): the kit runs with its own folder
 *     as the current folder (never the workspace, so no `git` planted there is started), git's
 *     hook, monitor and pager settings forced off (env.ts), a `PATH` without workspace entries, and
 *     a Python that is not inside the workspace. A repository whose own git config names a diff or
 *     filter program is refused before any spawn, and checked again after the run: a change during
 *     the run voids the result (git-safety.ts).
 *   - git is pinned (round a3-r1): every kit process gets `GIT_DIR`, `GIT_COMMON_DIR` and
 *     `GIT_WORK_TREE` of the repository that scan saw, or a `GIT_DIR` that never exists when it saw
 *     none, so git never opens a repository that appears in the workspace during the run. When the
 *     workspace holds a repository and the host passes `guardRepository`, the sandbox is asked to
 *     hold its git folders right before each process; the settings are then read once more and only
 *     that reading is used. Anything short of a full hold starts no process (`kit-git-unsafe`),
 *     unless the host answers that no hold is needed (agent processes run unconfined by the
 *     person's choice, or cannot write at all). An index-listed nested repository folder that no
 *     `.gitmodules` registers refuses a guarded run too, with or without a git folder in it.
 *   - A repository above the workspace is pinned only when its owner is the current user or git
 *     itself accepts it (round a3-r2): an explicit `GIT_DIR` skips git's ownership check, so the
 *     runner first runs `git -C <its folder> rev-parse --absolute-git-dir` without the pin and
 *     pins only on the same answer; otherwise git is pointed at nothing.
 *   - Every kit process gets the host's review-record key (review-key.ts), so the kit refuses a
 *     record an agent sealed itself. When the key cannot be read or made, nothing runs.
 *   - A writing call (the prompt log, an approval, an answer, `upgrade --apply`, `migrate`, `init`)
 *     starts only when the folders it writes into under `aidlc/` are real folders inside the
 *     workspace (write-paths.ts, hand-off review H4-3): a junction or link an agent put there would
 *     make the kit, which runs outside the sandbox, write elsewhere. Refused as `kit-path-unsafe`.
 *     The same for a file there with a second name (a hard link), and for an approval when the
 *     `[paths].reviews` of the config names a folder outside the workspace (R2-6, R2-7).
 *   - Python is probed per workspace, with the same cleaned `PATH` the kit process gets, so an
 *     interpreter an agent placed in the workspace is never the one found (H4-2). A configured
 *     interpreter inside the workspace is never started either (R2-2).
 * Nothing here runs on the turn path by itself; callers decide when to call.
 */

import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Reason } from '../contract/index.js'
import { assertKitArgs, buildKitCall, KitArgsError, kitArgv } from './args.js'
import type { KitCall, KitCallKind, KitCommand } from './args.js'
import { CIRCUIT, GIT_OWNER_CHECK, NO_GIT_DIR, NO_HOOKS_DIR, OUTPUT_CAPS } from './constants.js'
import { kitProcessEnv } from './env.js'
import { inspectWorkspaceGit, partialCloneNote } from './git-safety.js'
import type { GitConfigFs, GitInspection, GitPin } from './git-safety.js'
import type { KitFound, KitLocation } from './locate.js'
import { isPythonInsideWorkspace, kitPython, pythonInsideWorkspaceReason } from './python.js'
import type { PythonFound, PythonResult } from './python.js'
import type { ReviewKeyResult } from './review-key.js'
import type { KitSpawner, SpawnResult } from './spawn.js'
import { checkKitWritePaths, kitWriteScope } from './write-paths.js'
import type { KitPathFs, KitWriteScope } from './write-paths.js'

/**
 * What the sandbox can do for a workspace's git folders (`KitRunnerOptions.guardRepository`):
 *   - `full`: agent processes cannot write them,
 *   - `partial`: they can (no kit process starts),
 *   - `not-needed`: the agent processes of this workspace run unconfined by the person's own choice
 *     (there is no confinement a planted program could leave), or cannot write anything at all
 *     (read-only). Nothing is held and nothing is refused on the sandbox's account.
 */
export type RepositoryHold = 'full' | 'partial' | 'not-needed'

export interface KitRunnerOptions {
  spawner: KitSpawner
  /** The kit for a workspace (the host binds the `kitPath` setting and the environment). */
  locate: (workspace: string) => KitLocation
  /**
   * The Python to run it with, for this workspace (normally a cached
   * `createPythonProbe(...).get(setting, workspace)`: the probe then searches the same cleaned
   * `PATH` the kit process gets, without the workspace's own folders).
   */
  python: (workspace: string) => Promise<PythonResult>
  /** Host environment the node spawner scrubs; unused with the subprocess service. */
  baseEnv?: Record<string, string | undefined>
  /** Extra fixed entries (tests only: an empty git config, CI=1). */
  extraEnv?: Record<string, string>
  now?: () => number
  caps?: { stdout: number; stderr: number }
  platform?: string
  /**
   * The review-record key for every kit process (the host passes `createReviewKeySource(...)`). When
   * it answers `ok: false`, no kit process starts. Absent: no key (tests only).
   */
  reviewKey?: () => ReviewKeyResult
  /** File access for the git-config check (tests); default the real file system. */
  gitFs?: GitConfigFs
  /** Home folder for `~/` include paths in the git-config check; default os.homedir(). */
  home?: string
  /**
   * Asks the sandbox to hold the repository metadata of `workspace` against the agent processes of
   * that workspace (the host binds `sandbox.guardRepositoryMetadata` with the policy those processes
   * run under). Called right before every kit process whose workspace holds a git folder of its own
   * or an index-listed nested repository folder nothing registers (never for a workspace with
   * neither: git is pinned away from it). `full`: agent processes cannot write the git folders, so
   * the settings read after this call are the ones git will read; a nested repository folder that
   * no `.gitmodules` registers (which the sandbox does not hold) still refuses. `partial`, or a
   * throw: they can, and no kit process starts (`kit-git-unsafe`, not counted). `not-needed`: the
   * process starts with the reading made before the call, and nothing is refused (see
   * `RepositoryHold`). The call is raced against the run's timeout and its last waiter leaving, so
   * a guard that never settles ends as `kit-timeout` or `cancelled`. Absent (tests, a host without
   * a sandbox service): the checks before and after the run are all there is.
   */
  guardRepository?: (workspace: string, signal: AbortSignal) => Promise<RepositoryHold>
  /** Overrides `GIT_OWNER_CHECK.timeoutMs` (tests). */
  ownerCheckMs?: number
  /**
   * The folders outside `workspace` that its agent processes may write (the session's extra
   * writable folders). A repository above the workspace that lies in one of them is in the agent's
   * reach: its settings refuse like the workspace's own and the sandbox is asked to hold it
   * (`GitScanOptions.writableRoots`, hand-off review H4-5). Must not throw. Absent: none.
   */
  writableRoots?: (workspace: string) => readonly string[]
  /** File access for the write-path check (tests); default the real file system. */
  pathFs?: KitPathFs
  /**
   * The folder the kit writes review records into for `workspace`: `[paths].reviews` of
   * `aidlc/aidlc.config.toml` as the kit reads it (an absolute path, or one relative to the
   * workspace; '' for the default `aidlc/reviews`). Awaited before an approval starts: a folder
   * outside the workspace starts no process (`kit-path-unsafe`), one inside is checked for links
   * from the workspace root down. A throw refuses too. Absent: the default folder.
   */
  reviewsFolder?: (workspace: string) => Promise<string>
}

export type Share = 'join' | 'fresh' | 'none'

export interface RunOptions {
  signal?: AbortSignal
  /** Overrides the call kind's timeout. */
  timeoutMs?: number
  /** Default: 'join' for read-only calls; writes and human commands always run alone. */
  share?: Share
}

export interface KitOk {
  ok: true
  kind: KitCallKind
  code: number
  stdout: string
  stderr: string
  /** Parsed stdout for JSON calls, otherwise undefined. */
  json: unknown
  ms: number
  kit: KitFound
  python: PythonFound
}

export interface KitFail {
  ok: false
  kind: KitCallKind
  /**
   * Codes: the lookup's own (`kit-not-found`, `kit-missing`, `kit-path-relative`,
   * `kit-inside-workspace`), `python-missing`, `python-too-old`, `python-inside-workspace`,
   * `kit-review-key`, `kit-git-unsafe`, `kit-path-unsafe`, `kit-args`, `kit-spawn`, `kit-timeout`,
   * `kit-exit`, `kit-bad-output`, `kit-circuit-open`, `kit-refused`, `cancelled`.
   */
  reason: Reason
  code: number | null
  stdout: string
  stderr: string
  ms: number
  /** Counted towards the circuit. */
  counted: boolean
}

export type KitOutcome = KitOk | KitFail

export interface CircuitState { failures: number; openUntil: number | null; lastError: Reason | null }

export interface KitRunnerStats {
  spawns: number
  byKind: Partial<Record<KitCallKind, number>>
  joined: number
  followUps: number
  timeouts: number
  failures: number
  refused: number
  /** Callers whose own signal ended their wait. */
  cancelled: number
  circuitRejects: number
}

export interface KitRunner {
  run(workspace: string, call: KitCall, options?: RunOptions): Promise<KitOutcome>
  circuit(workspace: string): CircuitState
  /** "Retry the kit": closes the circuit (one workspace, or all). */
  retry(workspace?: string): void
  stats(): KitRunnerStats
}

interface Flight {
  promise: Promise<KitOutcome>
  controller: AbortController
  /** Callers counted on this flight. A caller is counted the moment the flight is chosen for it. */
  waiters: number
  settled: boolean
  /** Its single-flight key (null: never shared). */
  key: string | null
}

/** A coalesced 'fresh' follow-up that has not started yet. */
interface FollowUp {
  /** The running flight it follows. */
  after: Flight
  /** 'fresh' callers still waiting; an abort before the start takes one off. */
  waiters: number
  /** The flight once chosen; from then on the waiters are counted on it instead. */
  flight: Flight | null
  promise: Promise<Flight>
}

/** Last lines of a kit message, at most 400 characters (the contract's finding cap). */
export function tailText(text: string, lines = 6): string {
  const kept = text.trim().split(/\r?\n/u).slice(-lines).join('\n')
  return kept.length > 400 ? `${kept.slice(0, 399)}…` : kept
}

/** Parses one JSON document from kit stdout (a leading byte-order mark is dropped). */
export function parseKitJson(stdout: string): { ok: true; value: unknown } | { ok: false } {
  const text = stdout.replace(/^﻿/u, '').trim()
  if (text === '') return { ok: false }
  try { return { ok: true, value: JSON.parse(text) as unknown } } catch { return { ok: false } }
}

function tryBuild(call: KitCall): { ok: true; command: KitCommand } | { ok: false; message: string } {
  try {
    return { ok: true, command: buildKitCall(call) }
  } catch (error) {
    return { ok: false, message: error instanceof KitArgsError ? error.message : String(error) }
  }
}

/** A flight that can still be joined: running and not stopped (by a timeout or its last waiter leaving). */
const live = (flight: Flight | undefined): flight is Flight =>
  flight !== undefined && !flight.settled && !flight.controller.signal.aborted

/** The same folder, by spelling or, when both exist, by what the file system resolves them to. */
export function sameGitFolder(a: string, b: string, platform: string = process.platform): boolean {
  if (a === '') return false
  const fold = (path: string) => platform === 'win32' ? path.toLowerCase() : path
  if (fold(resolve(a)) === fold(resolve(b))) return true
  try {
    return fold(realpathSync.native(a)) === fold(realpathSync.native(b))
  } catch {
    return false
  }
}

export interface GitOwnerCheckOptions {
  spawner: KitSpawner
  /** Host environment (see `KitRunnerOptions.baseEnv`). */
  baseEnv?: Record<string, string | undefined>
  extraEnv?: Record<string, string>
  platform?: string
  now?: () => number
  /** Default `GIT_OWNER_CHECK.timeoutMs`. */
  timeoutMs?: number
  /** Default `GIT_OWNER_CHECK.cacheMs`. */
  cacheMs?: number
}

export interface GitOwnerQuestion {
  /** `GitInspection.unverified`: the repository and the folder it was found in. */
  target: GitPin & { folder: string }
  /** The workspace whose folders are taken off the `PATH`. */
  workspace: string
  /** Where git starts: a folder outside the workspace (the runner uses the kit folder). */
  cwd: string
  /** A hooks folder that never exists (`NO_HOOKS_DIR` beside the kit or the Cortex home). */
  hooksDir: string
  /** The folders outside the workspace its agents may write; their folders are taken off the `PATH` too. */
  writableRoots?: readonly string[]
}

export type GitOwnerCheck = (question: GitOwnerQuestion, signal: AbortSignal) => Promise<boolean>

/**
 * Asks git itself whether it accepts a repository Cortex may not pin unasked
 * (`GitInspection.unverified`; git's ownership rule and the person's own safe.directory entries):
 * `git -C <folder> rev-parse --absolute-git-dir` with the hardened environment and no pin. True
 * only on exit 0 naming the same git dir. A refusal is remembered for a short time like an
 * acceptance; a question that timed out or was stopped is not remembered and counts as not
 * accepted. One rule for the kit runner and the host's own git (the task commit).
 */
export function createGitOwnerCheck(options: GitOwnerCheckOptions): GitOwnerCheck {
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  const fold = (path: string) => platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
  /** git's answers per folder and git dir, for a short time. */
  const answers = new Map<string, { accepted: boolean; until: number }>()
  return async ({ target, workspace, cwd, hooksDir, writableRoots }, signal) => {
    const cacheKey = `${fold(target.folder)}\0${fold(target.gitDir)}`
    const cached = answers.get(cacheKey)
    if (cached !== undefined && now() < cached.until) return cached.accepted
    answers.delete(cacheKey)
    if (signal.aborted) return false
    const limit = new AbortController()
    const onAbort = () => { limit.abort() }
    signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(onAbort, options.timeoutMs ?? GIT_OWNER_CHECK.timeoutMs)
    try {
      const { env, unset } = kitProcessEnv({
        base: options.baseEnv ?? process.env, ownsBaseEnv: options.spawner.ownsBaseEnv, workspace, platform, hooksDir,
        ...writableRoots === undefined ? {} : { writableRoots },
        ...options.extraEnv === undefined ? {} : { extra: options.extraEnv },
      })
      const result = await options.spawner.run({
        argv: ['git', '-C', target.folder, 'rev-parse', '--absolute-git-dir'], cwd, env,
        ...unset.length === 0 ? {} : { unset },
        signal: limit.signal, maxStdout: 8_192, maxStderr: 8_192,
      })
      if (limit.signal.aborted) return false
      const accepted = result.code === 0 && !result.truncated && sameGitFolder(result.stdout.trim(), target.gitDir, platform)
      answers.set(cacheKey, { accepted, until: now() + (options.cacheMs ?? GIT_OWNER_CHECK.cacheMs) })
      return accepted
    } catch {
      return false
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export function createKitRunner(options: KitRunnerOptions): KitRunner {
  const now = options.now ?? Date.now
  const caps = options.caps ?? OUTPUT_CAPS
  const platform = options.platform ?? process.platform
  const flights = new Map<string, Flight>()
  const followUps = new Map<string, FollowUp>()
  const circuits = new Map<string, CircuitState>()
  const stats: KitRunnerStats = { spawns: 0, byKind: {}, joined: 0, followUps: 0, timeouts: 0, failures: 0, refused: 0, cancelled: 0, circuitRejects: 0 }

  const workspaceKey = (workspace: string) => platform === 'win32' ? resolve(workspace).toLowerCase() : resolve(workspace)
  const circuitOf = (key: string): CircuitState => {
    let state = circuits.get(key)
    if (state === undefined) {
      state = { failures: 0, openUntil: null, lastError: null }
      circuits.set(key, state)
    }
    return state
  }

  const fail = (kind: KitCallKind, reason: Reason, started: number, extra: Partial<KitFail> = {}): KitFail =>
    ({ ok: false, kind, reason, code: null, stdout: '', stderr: '', ms: now() - started, counted: false, ...extra })
  const cancelled = (kind: KitCallKind, started: number): KitFail =>
    fail(kind, { code: 'cancelled', message: 'The kit call was cancelled.' }, started)
  /** An answer without a process (circuit open, no kit, no Python, nobody left waiting). */
  const immediate = (outcome: KitOutcome): Flight =>
    ({ promise: Promise.resolve(outcome), controller: new AbortController(), waiters: 0, settled: true, key: null })

  /**
   * One caller stops waiting on `flight`. When it was the last one, the process is stopped and the
   * flight is forgotten at once, so no later caller joins a cancelled run.
   */
  function leave(flight: Flight): void {
    flight.waiters -= 1
    if (flight.waiters > 0 || flight.settled) return
    flight.controller.abort()
    if (flight.key !== null && flights.get(flight.key) === flight) flights.delete(flight.key)
  }

  /** Waits on a flight the caller is already counted on; the caller's abort ends only its own wait. */
  function attach(flight: Flight, kind: KitCallKind, signal: AbortSignal | undefined, started: number): Promise<KitOutcome> {
    if (signal === undefined) return flight.promise
    return new Promise<KitOutcome>(resolvePromise => {
      const onAbort = () => {
        leave(flight)
        stats.cancelled += 1
        resolvePromise(cancelled(kind, started))
      }
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
      void flight.promise.then(outcome => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(outcome)
      })
    })
  }

  /** Records a finished run in the workspace's circuit. */
  function settle(key: string, outcome: KitOutcome): KitOutcome {
    const circuit = circuitOf(key)
    if (outcome.ok) {
      circuit.failures = 0
      circuit.openUntil = null
      circuit.lastError = null
    } else if (outcome.counted) {
      stats.failures += 1
      circuit.failures += 1
      circuit.lastError = outcome.reason
      if (circuit.failures >= CIRCUIT.failures) circuit.openUntil = now() + CIRCUIT.openMs
    }
    return outcome
  }

  function classify(command: KitCommand, result: SpawnResult, stop: 'timeout' | 'cancelled' | null, timeoutMs: number, kit: KitFound, python: PythonFound, started: number, seen: GitInspection): KitOutcome {
    const base = { kind: command.kind, code: result.code, stdout: result.stdout, stderr: result.stderr, ms: now() - started }
    if (stop === 'timeout') {
      stats.timeouts += 1
      return { ok: false, ...base, counted: true, reason: { code: 'kit-timeout', message: `The kit did not answer within ${String(Math.round(timeoutMs / 1000))} s (${command.args.slice(0, 2).join(' ')}).` } }
    }
    if (stop === 'cancelled') {
      // Reached only when every waiter left; each of them already counted its own cancellation.
      return { ok: false, ...base, counted: false, reason: { code: 'cancelled', message: 'The kit call was cancelled.' } }
    }
    if (result.code === null) {
      return { ok: false, ...base, counted: true, reason: { code: 'kit-spawn', message: tailText(result.error ?? `The kit process ended without an exit code${result.signal === null ? '' : ` (${result.signal})`}.`) } }
    }
    const code = result.code
    if (command.okCodes.includes(code)) {
      if (!command.json) return { ok: true, ...base, code, json: undefined, kit, python }
      const parsed = result.truncated ? { ok: false as const } : parseKitJson(result.stdout)
      if (parsed.ok) return { ok: true, ...base, code, json: parsed.value, kit, python }
      return { ok: false, ...base, counted: true, reason: { code: 'kit-bad-output', message: `The kit printed no readable JSON for ${command.args.slice(0, 2).join(' ')}${result.truncated ? ' (the output was too large)' : ''}.` } }
    }
    // In a partial clone a git call that misses an object fails with the transport's own words
    // (kit processes cannot fetch): say why, and what the person can do.
    const note = partialCloneNote(seen.lazyFetch)
    const detail = `${tailText(result.stderr) || tailText(result.stdout) || `exit code ${String(code)}`}${note === '' ? '' : `\n${note}`}`
    if (command.refusalCodes.includes(code)) {
      stats.refused += 1
      return { ok: false, ...base, counted: false, reason: { code: 'kit-refused', message: detail } }
    }
    return { ok: false, ...base, counted: true, reason: { code: 'kit-exit', message: detail } }
  }

  /** The extra writable folders of a workspace; a provider that throws counts as none. */
  const writableOf = (workspace: string): readonly string[] => {
    try { return options.writableRoots?.(workspace) ?? [] } catch { return [] }
  }

  const inspectGit = (workspace: string): GitInspection =>
    inspectWorkspaceGit(workspace, {
      ...options.gitFs === undefined ? {} : { fs: options.gitFs }, home: options.home ?? homedir(), platform,
      ...options.writableRoots === undefined ? {} : { writableRoots: writableOf(workspace) },
    })

  /** git's own answer about a repository Cortex may not pin unasked (see `createGitOwnerCheck`). */
  const ownerCheck = createGitOwnerCheck({
    spawner: options.spawner, platform, now,
    ...options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv },
    ...options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv },
    ...options.ownerCheckMs === undefined ? {} : { timeoutMs: options.ownerCheckMs },
  })
  const gitAccepts = (target: GitPin & { folder: string }, kit: KitFound, workspace: string, signal: AbortSignal): Promise<boolean> =>
    ownerCheck({ target, workspace, cwd: kit.root, hooksDir: join(kit.root, NO_HOOKS_DIR), writableRoots: writableOf(workspace) }, signal)

  /**
   * Where an approval writes its record: the folder the config of the workspace names
   * (`[paths].reviews`), read by the host (`reviewsFolder`). undefined: the default folder. A
   * reading that fails starts no process.
   */
  const reviewsOf = async (root: string): Promise<{ folder: string | undefined; problem: Reason | null }> => {
    if (options.reviewsFolder === undefined) return { folder: undefined, problem: null }
    try {
      return { folder: await options.reviewsFolder(root), problem: null }
    } catch (error) {
      return { folder: undefined, problem: { code: 'kit-path-unsafe', message: `The kit was not started: Cortex could not read the reviews folder set in aidlc/aidlc.config.toml ([paths].reviews) (${tailText(error instanceof Error ? error.message : String(error), 2)}). Fix that, then try again.` } }
    }
  }

  /** Why a writing call may not start (a link where the kit writes), or null. */
  const writeProblem = (scope: KitWriteScope | null): Reason | null =>
    scope === null ? null : checkKitWritePaths(scope, { ...options.pathFs === undefined ? {} : { fs: options.pathFs }, platform })

  /**
   * Starts one process for `command` with no waiter counted yet (the caller counts them in the same
   * step). `seen` is the pre-run reading of the workspace's git state (its scan passed).
   */
  function startFlight(key: string | null, wsKey: string, workspace: string, command: KitCommand, timeoutMs: number, kit: KitFound, python: PythonFound, reviewKey: string | undefined, seen: GitInspection, writes: KitWriteScope | null): Flight {
    const controller = new AbortController()
    const started = now()
    let timedOut = false
    const flight: Flight = { controller, waiters: 0, settled: false, key, promise: Promise.resolve(null as unknown as KitOutcome) }
    // Registered before the process starts, so a synchronous failure still clears its own entry.
    if (key !== null) flights.set(key, flight)
    flight.promise = (async (): Promise<KitOutcome> => {
      const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      const unsafe = (message: string): KitOutcome => {
        stats.refused += 1
        return settle(wsKey, fail(command.kind, { code: 'kit-git-unsafe', message }, started))
      }
      try {
        assertKitArgs(command.args)
        let git = seen
        /** True once this flight waited on something: the write paths are then looked at once more. */
        let waited = false
        /** The answer of a flight stopped before its process started (the timeout, or its last waiter left). */
        const stopped = (): KitOutcome => {
          if (!timedOut) return settle(wsKey, cancelled(command.kind, started))
          stats.timeouts += 1
          return settle(wsKey, fail(command.kind, { code: 'kit-timeout', message: `The kit did not start within ${String(Math.round(timeoutMs / 1000))} s (${command.args.slice(0, 2).join(' ')}).` }, started, { counted: true }))
        }
        const guard = options.guardRepository
        if (guard !== undefined && (git.owned || git.unregistered.length > 0)) {
          // Agent processes could write a git folder git reads (the workspace's own, or one that
          // appears in an index-listed folder). Hold them, then read the settings again: what is
          // read after a full hold is what git will read. The question is raced against the stop
          // signal, so a guard that never settles cannot keep this flight open.
          waited = true
          let held: RepositoryHold | 'stopped'
          let resolveStop: (value: 'stopped') => void = () => { /* replaced below */ }
          const stop = new Promise<'stopped'>(resolvePromise => { resolveStop = resolvePromise })
          const onStop = () => { resolveStop('stopped') }
          if (controller.signal.aborted) onStop()
          else controller.signal.addEventListener('abort', onStop, { once: true })
          try {
            // Called in this step; a guard that throws at once counts like one that rejects.
            const asking = new Promise<RepositoryHold>(resolveAsk => { resolveAsk(guard(workspace, controller.signal)) })
            // A failure that arrives after the stop is of no interest.
            void asking.catch(() => undefined)
            held = await Promise.race([asking, stop])
          } catch (error) {
            if (!controller.signal.aborted) {
              return unsafe(`Cortex could not protect this repository's git settings before running the kit (${tailText(error instanceof Error ? error.message : String(error), 2)}). The kit was not started. Close programs that hold files in the .git folder open, then try again.`)
            }
            held = 'stopped'
          } finally {
            controller.signal.removeEventListener('abort', onStop)
          }
          if (held === 'stopped' || controller.signal.aborted) return stopped()
          if (held === 'full') {
            git = inspectGit(workspace)
            if (!git.scan.ok) return unsafe(git.scan.reason.message)
            if (git.unregistered.length > 0) {
              const above = new Set(git.listedAbove)
              const own = git.unregistered.filter(path => !above.has(path))
              const list = (paths: string[]) => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${String(paths.length - 3)} more` : ''}`
              return unsafe(own.length > 0
                ? `The kit was not started: this repository lists nested repositories that no .gitmodules registers (${list(own)}), and the sandbox does not protect their git settings. Register them as submodules, or remove them from the index (git rm --cached <path>).`
                : `The kit was not started: the repository above this workspace lists nested repositories inside it (${list(git.unregistered)}), and the sandbox cannot keep agent processes from placing git settings there. Open the folder of that repository as the workspace instead, or remove these entries from its index.`)
            }
          } else if (held !== 'not-needed') {
            return unsafe('The kit was not started: the sandbox on this system cannot keep agent processes away from the git settings of this repository, and git could be made to start a program outside the sandbox. This happens with a linked .git folder, a git folder as the workspace root, a submodule that was never initialised, or a sandbox without that protection.')
          }
          // 'not-needed': agent processes are unconfined by choice or cannot write; the reading
          // made before the call stands and nothing is refused on the sandbox's account.
        }
        // A repository above the workspace whose owner is not known: git decides (safe.directory).
        let pin = git.pin
        if (pin === null && git.unverified !== null) {
          waited = true
          const accepted = await gitAccepts(git.unverified, kit, workspace, controller.signal)
          if (controller.signal.aborted) return stopped()
          if (accepted) pin = git.unverified
        }
        // A link placed where the kit writes while this flight waited starts no process either.
        const linked = waited ? writeProblem(writes) : null
        if (linked !== null) {
          stats.refused += 1
          return settle(wsKey, fail(command.kind, linked, started))
        }
        stats.spawns += 1
        stats.byKind[command.kind] = (stats.byKind[command.kind] ?? 0) + 1
        const { env, unset } = kitProcessEnv({
          base: options.baseEnv ?? process.env, ownsBaseEnv: options.spawner.ownsBaseEnv, workspace, platform,
          // Read at the start, not at the call: a folder made writable while this flight waited counts.
          writableRoots: writableOf(workspace),
          hooksDir: join(kit.root, NO_HOOKS_DIR),
          // git uses the repository this reading saw and never looks for one itself.
          git: { pin, noGitDir: join(kit.root, NO_GIT_DIR) },
          ...reviewKey === undefined ? {} : { reviewKey },
          ...options.extraEnv === undefined ? {} : { extra: options.extraEnv },
        })
        // The kit folder, never the workspace, is the current folder: `--root` names the workspace,
        // and a `git` the agent placed in the workspace is never the one started.
        const result = await options.spawner.run({
          argv: kitArgv(kitPython(python), kit.cli, workspace, command.args), cwd: kit.root, env,
          ...unset.length === 0 ? {} : { unset },
          ...command.stdin === undefined ? {} : { stdin: command.stdin },
          signal: controller.signal, maxStdout: caps.stdout, maxStderr: caps.stderr,
        })
        const stop = timedOut ? 'timeout' : controller.signal.aborted ? 'cancelled' : null
        // Checked again: a program named while the kit ran may have run, so that result is not used.
        const after = stop === null ? inspectGit(workspace).scan : { ok: true as const, files: [] }
        if (!after.ok) {
          stats.refused += 1
          return settle(wsKey, fail(command.kind, {
            code: 'kit-git-unsafe',
            message: `This repository's git settings changed while the kit ran. ${after.reason.message} The result of this kit run is not used.`,
          }, started, { code: result.code, stdout: '', stderr: '' }))
        }
        return settle(wsKey, classify(command, result, stop, timeoutMs, kit, python, started, git))
      } catch (error) {
        return settle(wsKey, fail(command.kind, { code: 'kit-spawn', message: tailText(String(error)) }, started, { counted: true }))
      } finally {
        clearTimeout(timer)
        flight.settled = true
        if (key !== null && flights.get(key) === flight) flights.delete(key)
      }
    })()
    return flight
  }

  async function run(workspace: string, call: KitCall, runOptions: RunOptions = {}): Promise<KitOutcome> {
    const started = now()
    const built = tryBuild(call)
    if (!built.ok) return fail(call.kind, { code: 'kit-args', message: built.message }, started)
    const command = built.command
    const signal = runOptions.signal
    if (signal?.aborted === true) {
      stats.cancelled += 1
      return cancelled(call.kind, started)
    }
    const root = resolve(workspace)
    const wsKey = workspaceKey(root)
    const share: Share = command.shareable ? runOptions.share ?? 'join' : 'none'
    const timeoutMs = runOptions.timeoutMs ?? command.timeoutMs
    const key = share === 'none' ? null
      : `${wsKey}\0${String(timeoutMs)}\0${command.args.join('\0')}\0${command.stdin === undefined ? '' : createHash('sha1').update(command.stdin).digest('hex')}`

    const running = key === null ? undefined : flights.get(key)
    if (key !== null && live(running)) {
      if (share === 'join') {
        stats.joined += 1
        running.waiters += 1
        return attach(running, call.kind, signal, started)
      }
      return fresh(key, running)
    }
    const flight = await begin(() => signal?.aborted === true ? 0 : 1)
    return attach(flight, call.kind, signal, started)

    /**
     * 'fresh': one follow-up run after `current`, shared by every fresh caller that arrives before it
     * starts. A caller who leaves before the start is taken off its count; when none is left, no
     * process starts. After the start, callers leave the flight like any waiter.
     */
    function fresh(followKey: string, current: Flight): Promise<KitOutcome> {
      let entry = followUps.get(followKey)
      if (entry === undefined || entry.after !== current) {
        stats.followUps += 1
        const created: FollowUp = { after: current, waiters: 0, flight: null, promise: Promise.resolve(current) }
        created.promise = current.promise.then(() => {
          if (followUps.get(followKey) === created) followUps.delete(followKey)
          return begin(() => created.waiters, flight => { created.flight = flight })
        })
        followUps.set(followKey, created)
        entry = created
      } else {
        stats.joined += 1
      }
      entry.waiters += 1
      const follow = entry
      return new Promise<KitOutcome>(resolvePromise => {
        let done = false
        const finish = (outcome: KitOutcome) => {
          if (done) return
          done = true
          signal?.removeEventListener('abort', onAbort)
          resolvePromise(outcome)
        }
        const onAbort = () => {
          if (done) return
          if (follow.flight === null) follow.waiters -= 1
          else leave(follow.flight)
          stats.cancelled += 1
          finish(cancelled(call.kind, started))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        void follow.promise.then(flight => flight.promise).then(finish)
      })
    }

    /**
     * Resolves kit and Python, checks the circuit, then joins or starts the flight. `count()` callers
     * are counted on the chosen flight in the same step as the choice, so no waiter is ever missing
     * while another one leaves; when it is 0 (everyone left meanwhile) no process starts. `chosen`
     * hears which flight took them.
     */
    async function begin(count: () => number, chosen?: (flight: Flight) => void): Promise<Flight> {
      const claim = (pick: () => Flight): Flight => {
        const n = count()
        if (n <= 0) return immediate(cancelled(call.kind, started))
        const flight = pick()
        flight.waiters += n
        chosen?.(flight)
        return flight
      }
      const already = key === null ? undefined : flights.get(key)
      if (live(already)) {
        const found = already
        return claim(() => found)
      }
      const circuit = circuitOf(wsKey)
      if (circuit.openUntil !== null && now() < circuit.openUntil) {
        stats.circuitRejects += 1
        const seconds = Math.max(1, Math.ceil((circuit.openUntil - now()) / 1000))
        return immediate(fail(call.kind, {
          code: 'kit-circuit-open',
          message: `The kit failed ${String(circuit.failures)} times in a row${circuit.lastError === null ? '' : ` (${circuit.lastError.message})`}; it is paused for ${String(seconds)} s. Retry the kit to try again now.`,
        }, started))
      }
      const kit = options.locate(root)
      if (!kit.ok) return immediate(fail(call.kind, kit.reason, started))
      const python = await options.python(root)
      if (!python.ok) return immediate(fail(call.kind, python.reason, started))
      // Awaited here, with the probe: from the check below to the start nothing is awaited, so
      // two callers can never both miss a flight the other is about to start.
      const reviews = call.kind === 'review-approve' ? await reviewsOf(root) : null
      if (reviews !== null && reviews.problem !== null) {
        stats.refused += 1
        return immediate(fail(call.kind, reviews.problem, started))
      }
      // A flight may have started while the Python probe (or the reviews folder) was awaited; a
      // stopped one is never joined.
      const raced = key === null ? undefined : flights.get(key)
      if (live(raced)) {
        const found = raced
        stats.joined += 1
        return claim(() => found)
      }
      // An interpreter inside the workspace is a program the agent can replace.
      // Both the program the probe started (`argv[0]`) and the one it printed are looked at: a
      // replaced interpreter inside the workspace can print any path it likes.
      const writable = writableOf(root)
      const interpreter = [python.argv[0], python.executable, kitPython(python)[0]].find(path => isPythonInsideWorkspace(path, root, platform, undefined, writable))
      if (typeof interpreter === 'string') return immediate(fail(call.kind, pythonInsideWorkspaceReason(interpreter), started))
      const reviewKey = options.reviewKey?.()
      if (reviewKey !== undefined && !reviewKey.ok) return immediate(fail(call.kind, reviewKey.reason, started))
      const git = inspectGit(root)
      if (!git.scan.ok) {
        stats.refused += 1
        return immediate(fail(call.kind, git.scan.reason, started))
      }
      // A writing call starts only when the folders it writes into are real folders of the workspace.
      const writes = command.writes ? kitWriteScope(call, root, reviews?.folder, platform) : null
      const linked = writeProblem(writes)
      if (linked !== null) {
        stats.refused += 1
        return immediate(fail(call.kind, linked, started))
      }
      return claim(() => startFlight(key, wsKey, root, command, timeoutMs, kit, python, reviewKey?.ok === true ? reviewKey.key : undefined, git, writes))
    }
  }

  return {
    run,
    circuit: workspace => ({ ...circuitOf(workspaceKey(workspace)) }),
    retry(workspace) {
      if (workspace === undefined) circuits.clear()
      else circuits.delete(workspaceKey(workspace))
    },
    stats: () => ({ ...stats, byKind: { ...stats.byKind } }),
  }
}
