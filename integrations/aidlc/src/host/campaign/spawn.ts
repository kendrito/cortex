/**
 * Confine-then-spawn for project builds (MASTER-PLAN B.4, Q8). A campaign build or test runs
 * inside the calling child's confinement, never as a bare host subprocess:
 *
 *   policy = sandboxPolicy.resolve({ session: child })
 *   argv   = mode === 'danger-full-access' ? argv : (await sandbox.confine(argv, policy, signal)).argv
 *   spawn(argv) with a deadline and bounded output; a runner failure is classified apart from a
 *   build failure (the command never ran versus it ran and failed).
 *
 * The program is resolved to its absolute path before it is confined (the runner does not search
 * PATH for it). Tool caches point inside the workspace (the adapter's `cacheEnv`, B.4). Cortex
 * never raises the sandbox mode; without a sandbox service a confined mode fails closed.
 *
 * `BuildLock`: one build at a time per target folder.
 */

import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import type { KitSpawner } from '../../kit/spawn.js'
import type { SessionLike } from '../internal.js'
import type { PolicyLike, RunnerFailureRuleLike, SandboxPolicyPort, SandboxPort } from './ports.js'

export const OUTPUT_CAP = 256 * 1024
export const DEFAULT_DEADLINE_MS = 10 * 60_000

export interface RunRequest {
  argv: readonly string[]
  cwd: string
  env: Record<string, string>
  /** The session whose confinement the command runs in (the child that asked, or the campaign's root). */
  session: SessionLike
  timeoutMs?: number
  signal?: AbortSignal
  /**
   * Pass 5 R4-8 (B06 R22): absolute paths the command may not write, added to the session's policy
   * for this call (the campaign folder: ledger, evidence, integrity record). Workspace-write only.
   */
  readOnly?: readonly string[]
}

/** The campaign folder of a workspace, read-only for every confined project run (pass 5 R4-8). */
export function campaignsFolder(workspace: string): string {
  return join(workspace, '.cortex', 'aidlc', 'campaigns')
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
  /** The command never ran: the program is missing, or the sandbox runner failed (with its line). */
  infrastructure: string | null
  /** What was spawned (the confined argv), for the evidence and the tests. */
  spawned: string[]
  mode: PolicyLike['mode']
  ms: number
}

/** The selected backend's runner-failure rules, matched as `@cortex/sandbox` `classifyRunnerFailure` does. */
export function classifyRunnerFailure(exitCode: number | null, stderr: string, rules: readonly RunnerFailureRuleLike[]): string | null {
  if (exitCode === null || exitCode === 0) return null
  const lines = stderr.split(/\r?\n/u)
  for (const rule of rules) {
    if (rule.allowedExitCodes !== undefined && !rule.allowedExitCodes.includes(exitCode)) continue
    const informational = new Set((rule.informationalLines ?? []).map(line => line.toLowerCase()))
    const fatal = rule.fatalSignatures.filter(s => s.trim().length > 0).map(s => s.toLowerCase())
    for (const line of lines) {
      const lowered = line.toLowerCase()
      if (informational.has(lowered)) continue
      if (fatal.some(signature => lowered.includes(signature))) return line
    }
  }
  return null
}

export interface ConfinedRunnerDeps {
  sandbox: SandboxPort | null
  policy: SandboxPolicyPort | null
  spawner: KitSpawner
  /**
   * Absolute path of a program, looked up with the environment the command will run in (the
   * resolver of the subprocess service; H4-13: its second parameter is the environment, so a tool
   * found only through the PATH of the adapter is found).
   */
  resolveExecutable?: (name: string, env: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<string>
  now?: () => number
}

/** The end of the infrastructure text when the program of a command is not installed or not on the PATH (R3-7: the engine stops the campaign for it). */
export const NOT_FOUND_TAIL = 'was not found on this computer'

/** Runs project commands inside the calling session's confinement. */
export class ConfinedRunner {
  /** Every spawn, newest last (bounded): the evidence and the tests read it. */
  readonly history: { argv: string[]; mode: PolicyLike['mode']; at: number }[] = []

  constructor(private readonly deps: ConfinedRunnerDeps) {}

  policyFor(session: SessionLike): PolicyLike {
    if (this.deps.policy === null) throw new Error('The sandbox policy service is not available, so a campaign build cannot be confined.')
    return this.deps.policy.resolve({ session })
  }

  async run(request: RunRequest): Promise<RunResult> {
    const now = this.deps.now ?? Date.now
    const started = now()
    const empty = (infrastructure: string, mode: PolicyLike['mode'] = 'workspace-write'): RunResult => ({ code: null, stdout: '', stderr: '', timedOut: false, truncated: false, infrastructure, spawned: [], mode, ms: now() - started })
    const [program, ...args] = request.argv
    if (program === undefined) return empty('empty command')
    if (request.signal?.aborted === true) return empty('The command was cancelled before it started.')
    let policy: PolicyLike
    try { policy = this.policyFor(request.session) } catch (error) { return empty(error instanceof Error ? error.message : String(error)) }
    if (policy.mode === 'workspace-write' && request.readOnly !== undefined && request.readOnly.length > 0) {
      policy = { ...policy, readOnlyPaths: [...new Set([...policy.readOnlyPaths ?? [], ...request.readOnly])] }
    }
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    request.signal?.addEventListener('abort', onAbort, { once: true })
    const timeoutMs = request.timeoutMs ?? DEFAULT_DEADLINE_MS
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    try {
      let resolved = program
      if (!isAbsolute(program) && this.deps.resolveExecutable !== undefined) {
        try { resolved = await this.deps.resolveExecutable(program, request.env, controller.signal) } catch { return empty(`${program} ${NOT_FOUND_TAIL}`, policy.mode) }
      }
      let argv: string[] = [resolved, ...args]
      let rules: readonly RunnerFailureRuleLike[] = []
      if (policy.mode !== 'danger-full-access') {
        if (this.deps.sandbox === null) return empty('No sandbox is available, so the build is not run unconfined.', policy.mode)
        try {
          const confined = await this.deps.sandbox.confine(argv, policy, controller.signal)
          argv = [...confined.argv]
          rules = confined.runnerFailureRules ?? []
        } catch (error) {
          return empty(`The sandbox refused the command: ${error instanceof Error ? error.message : String(error)}`, policy.mode)
        }
      }
      this.history.push({ argv, mode: policy.mode, at: now() })
      if (this.history.length > 200) this.history.splice(0, this.history.length - 200)
      const result = await this.deps.spawner.run({
        argv, cwd: request.cwd, env: request.env, signal: controller.signal, maxStdout: OUTPUT_CAP, maxStderr: OUTPUT_CAP,
      })
      const runner = classifyRunnerFailure(result.code, result.stderr, rules)
      const infrastructure = runner !== null
        ? `The sandbox runner failed: ${runner.trim().slice(0, 300)}`
        : (result.code === null && !timedOut && result.error !== undefined && result.error !== 'stopped' ? result.error : null)
      return { code: result.code, stdout: result.stdout, stderr: result.stderr, timedOut, truncated: result.truncated, infrastructure, spawned: argv, mode: policy.mode, ms: now() - started }
    } finally {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** One build at a time per target folder (B.4); waiters run in arrival order. */
export class BuildLock {
  private readonly tails = new Map<string, Promise<unknown>>()
  /** Builds waiting or running per folder (for the tests and the state route). */
  readonly depth = new Map<string, number>()

  private key(folder: string): string {
    const full = resolvePath(folder).replace(/\\/gu, '/').replace(/\/+$/u, '')
    return process.platform === 'win32' ? full.toLowerCase() : full
  }

  async run<T>(folder: string, task: () => Promise<T>): Promise<T> {
    const key = this.key(folder)
    const before = this.tails.get(key) ?? Promise.resolve()
    this.depth.set(key, (this.depth.get(key) ?? 0) + 1)
    let release!: () => void
    const mine = new Promise<void>(done => { release = done })
    const tail = before.then(() => mine)
    this.tails.set(key, tail)
    try {
      await before.catch(() => undefined)
      return await task()
    } finally {
      release()
      const left = (this.depth.get(key) ?? 1) - 1
      if (left <= 0) this.depth.delete(key)
      else this.depth.set(key, left)
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }

  busy(folder: string): boolean { return (this.depth.get(this.key(folder)) ?? 0) > 0 }
}

/**
 * Target files held by one unit across its translate and compile/repair steps (B.4). Several units
 * of one module can map to ONE target file (cpp->rust and py->go write a file per module, js->ts a
 * file per source file); a second translator editing it at the same time would leave half-done
 * edits in the first unit's narrowed build. A unit takes all of its files at once or waits (no
 * partial holds, so no deadlock); capture, verification and review never take them.
 */
export class TargetMutex {
  private readonly held = new Map<string, string>()
  private waiters: (() => void)[] = []

  private key(file: string): string {
    const k = file.replace(/\\/gu, '/').replace(/^\.\//u, '')
    return process.platform === 'win32' ? k.toLowerCase() : k
  }

  /** Is any of these files held by someone other than `owner`? */
  busy(files: readonly string[], owner: string | null = null): boolean {
    return files.some(file => { const o = this.held.get(this.key(file)); return o !== undefined && o !== owner })
  }

  /** The owner holding a file, if any. */
  holder(file: string): string | undefined { return this.held.get(this.key(file)) }

  /**
   * Take every file for `owner` (already held ones count). `check` runs before each try and after
   * each wake: it throws to give up (stop, pause, the unit parked meanwhile).
   */
  async acquire(owner: string, files: readonly string[], check: () => void = () => undefined): Promise<void> {
    const keys = [...new Set(files.map(f => this.key(f)))]
    for (;;) {
      check()
      if (keys.every(k => { const o = this.held.get(k); return o === undefined || o === owner })) {
        for (const k of keys) this.held.set(k, owner)
        return
      }
      await new Promise<void>(resolve => this.waiters.push(resolve))
    }
  }

  /** Give back everything `owner` holds; waiters try again. */
  release(owner: string): void {
    let freed = false
    for (const [k, o] of this.held) if (o === owner) { this.held.delete(k); freed = true }
    if (freed) this.wake()
  }

  /** Drop every hold (stop): waiters wake and their `check` decides. */
  clear(): void {
    this.held.clear()
    this.wake()
  }

  /** Waiters try again (a pause or a stop changed what their `check` says). */
  wake(): void {
    const waiting = this.waiters
    this.waiters = []
    for (const resolve of waiting) resolve()
  }
}
