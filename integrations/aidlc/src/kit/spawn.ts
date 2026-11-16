/**
 * How a kit process is started. The runner talks to a `KitSpawner`; two exist:
 *   - `subprocessSpawner(ctx.subprocess)`: the host's subprocess service (what the plugin uses; the
 *     service supplies its own scrubbed base environment, so the runner adds only `kitEnv`),
 *   - `nodeSpawner()`: `child_process.spawn` with no shell and a fully replaced environment (tests,
 *     the vendoring script's helpers and any host without the service).
 * Both cap the output, stop the process when the request's signal aborts and never throw. On
 * Windows the node spawner stops the whole process tree (`taskkill /T /F`), so a git child of the
 * kit, or Python behind a launcher, never outlives a timeout or a cancel.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'
import { KILL_GRACE_MS } from './constants.js'
import { scrubEnv } from './env.js'
import type { ProbeExec } from './python.js'

export interface SpawnRequest {
  argv: string[]
  cwd: string
  env: Record<string, string>
  /**
   * Names a spawner with its own base environment must drop from it (the node spawner's `env` is
   * already the whole environment and ignores this).
   */
  unset?: readonly string[]
  stdin?: string
  signal: AbortSignal
  maxStdout: number
  maxStderr: number
}

export interface SpawnResult {
  code: number | null
  signal: string | null
  stdout: string
  stderr: string
  /** Output went over a cap and was cut. */
  truncated: boolean
  /** The process could not start, or was stopped. */
  error?: string
}

export interface KitSpawner {
  /** True when the spawner adds its own scrubbed base environment (the runner then sends only the kit entries). */
  readonly ownsBaseEnv: boolean
  run(request: SpawnRequest): Promise<SpawnResult>
}

export interface NodeSpawnerOptions {
  /** Default: the host's. On 'win32' an abort stops the whole process tree. */
  platform?: string
  /** How the tree is stopped on 'win32' (tests); default `windowsKillTree`. */
  killTree?: (pid: number) => void
}

/**
 * Stops a process and every process it started: `taskkill /pid <pid> /T /F` from System32, no
 * shell, nothing waited on. A failure is ignored (the spawner's grace-time kill still follows).
 */
export function windowsKillTree(pid: number, env: Record<string, string | undefined> = process.env): void {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows'
  try {
    const killer = spawn(join(root, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
      shell: false, windowsHide: true, stdio: 'ignore', env: scrubEnv(env),
    })
    killer.on('error', () => { /* the grace-time kill follows */ })
    killer.unref()
  } catch { /* the grace-time kill follows */ }
}

/** `child_process.spawn`, no shell, the environment exactly as given. */
export function nodeSpawner(spawnerOptions: NodeSpawnerOptions = {}): KitSpawner {
  const platform = spawnerOptions.platform ?? process.platform
  const killTree = spawnerOptions.killTree ?? ((pid: number) => windowsKillTree(pid))
  return {
    ownsBaseEnv: false,
    run: request => new Promise<SpawnResult>(resolvePromise => {
      const [program, ...args] = request.argv
      if (program === undefined) {
        resolvePromise({ code: null, signal: null, stdout: '', stderr: '', truncated: false, error: 'empty command' })
        return
      }
      if (request.signal.aborted) {
        resolvePromise({ code: null, signal: null, stdout: '', stderr: '', truncated: false, error: 'cancelled' })
        return
      }
      const out: Buffer[] = []
      const err: Buffer[] = []
      let outBytes = 0
      let errBytes = 0
      let truncated = false
      let settled = false
      let stopped = false
      let error: string | undefined
      let killTimer: ReturnType<typeof setTimeout> | undefined
      let child: ChildProcess
      const finish = (code: number | null, signal: string | null) => {
        if (settled) return
        settled = true
        if (killTimer !== undefined) clearTimeout(killTimer)
        request.signal.removeEventListener('abort', onAbort)
        resolvePromise({
          // A stopped process has no exit code of its own (taskkill makes it exit 1).
          code: stopped ? null : code, signal, truncated,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
          ...error === undefined ? {} : { error },
        })
      }
      const onAbort = () => {
        error ??= 'stopped'
        stopped = true
        if (platform === 'win32' && child.pid !== undefined) killTree(child.pid)
        else {
          try { child.kill() } catch { /* already gone */ }
        }
        killTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch { /* already gone */ }
          finish(null, 'SIGKILL')
        }, KILL_GRACE_MS)
        killTimer.unref?.()
      }
      try {
        child = spawn(program, args, {
          cwd: request.cwd, env: request.env, shell: false, windowsHide: true,
          stdio: [request.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        })
      } catch (cause) {
        resolvePromise({ code: null, signal: null, stdout: '', stderr: '', truncated: false, error: `could not start ${program}: ${String(cause)}` })
        return
      }
      const keep = (chunks: Buffer[], chunk: Buffer, used: number, max: number): number => {
        if (used >= max) { truncated = true; return used }
        const room = max - used
        if (chunk.length > room) { truncated = true; chunks.push(chunk.subarray(0, room)); return max }
        chunks.push(chunk)
        return used + chunk.length
      }
      child.stdout?.on('data', (chunk: Buffer) => { outBytes = keep(out, chunk, outBytes, request.maxStdout) })
      child.stderr?.on('data', (chunk: Buffer) => { errBytes = keep(err, chunk, errBytes, request.maxStderr) })
      child.on('error', cause => {
        error ??= `could not start ${program}: ${cause.message}`
        if (child.pid === undefined) finish(null, null)
      })
      child.on('close', (code, signal) => finish(code, signal))
      request.signal.addEventListener('abort', onAbort, { once: true })
      if (request.stdin !== undefined && child.stdin !== null) {
        child.stdin.on('error', () => { /* the process may exit before reading its input */ })
        child.stdin.end(request.stdin, 'utf8')
      }
    }),
  }
}

/** The parts of the host's subprocess service the runner uses (structural; no import from core). */
export interface SubprocessService {
  /**
   * Finds a program: an absolute path is checked, a bare name is searched on the service's scrubbed
   * `PATH` with the entries of `env` laid over it (so a `PATH` passed here is the one searched).
   */
  resolveExecutable?(name: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
  spawn(options: {
    /** Merged onto the service's scrubbed base; an `undefined` entry removes that name from the child. */
    argv: string[]; cwd: string; env: Record<string, string | undefined>; signal: AbortSignal; graceMs: number
    stdio: { stdin: 'ignore' | { data: string }; stdout: { maxBytes: number }; stderr: { maxBytes: number } }
  }): SubprocessHandle
}

export interface SubprocessHandle {
  done: Promise<{ exitCode: number | null; signal?: string | null }>
  collected?: {
    stdout?: SubprocessReader
    stderr?: SubprocessReader
  }
  terminate?(): void
  waitForExit?(): Promise<unknown>
}

/** One collected stream: `lossy` on a read from 0 means the in-memory tail lost its head (the cap was hit). */
export interface SubprocessReader {
  readFrom(offset: number): { text: string; nextOffset?: number; lossy?: boolean }
}

/** True when a collected stream reached its cap: the service says it lost bytes, or the kept text fills the cap. */
function hitCap(read: { text: string; nextOffset?: number; lossy?: boolean } | undefined, maxBytes: number): boolean {
  if (read === undefined) return false
  if (read.lossy === true) return true
  if (typeof read.nextOffset === 'number' && read.nextOffset > maxBytes) return true
  return Buffer.byteLength(read.text, 'utf8') >= maxBytes
}

/** Adapts `ctx.subprocess` (the same calls the legacy integration makes). */
export function subprocessSpawner(service: SubprocessService): KitSpawner {
  return {
    ownsBaseEnv: true,
    async run(request) {
      const [program, ...args] = request.argv
      if (program === undefined) return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: 'empty command' }
      let resolved = program
      try {
        // The request's environment carries the cleaned `PATH` (env.ts `safeSearchPath`): a bare
        // `git` or `python` is searched there, never on the host's raw `PATH`, whose relative and
        // in-workspace entries could name a program an agent placed (hand-off review H4-2).
        if (typeof service.resolveExecutable === 'function') resolved = await service.resolveExecutable(program, request.env, request.signal)
      } catch (cause) {
        return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: `could not find ${program}: ${String(cause)}` }
      }
      let handle: SubprocessHandle
      try {
        handle = service.spawn({
          argv: [resolved, ...args], cwd: request.cwd, signal: request.signal, graceMs: KILL_GRACE_MS,
          env: request.unset === undefined || request.unset.length === 0
            ? request.env
            : { ...Object.fromEntries(request.unset.map(name => [name, undefined])), ...request.env },
          stdio: {
            stdin: request.stdin === undefined ? 'ignore' : { data: request.stdin },
            stdout: { maxBytes: request.maxStdout }, stderr: { maxBytes: request.maxStderr },
          },
        })
      } catch (cause) {
        return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: `could not start ${program}: ${String(cause)}` }
      }
      try {
        const exit = await handle.done
        const out = handle.collected?.stdout?.readFrom(0)
        const err = handle.collected?.stderr?.readFrom(0)
        const truncated = hitCap(out, request.maxStdout) || hitCap(err, request.maxStderr)
        return { code: exit.exitCode, signal: exit.signal ?? null, stdout: out?.text ?? '', stderr: err?.text ?? '', truncated, ...request.signal.aborted ? { error: 'stopped' } : {} }
      } catch (cause) {
        return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: String(cause) }
      } finally {
        try { handle.terminate?.(); await handle.waitForExit?.() } catch { /* already gone */ }
      }
    },
  }
}

/**
 * Where the Python probe runs: the folder of the program the host itself runs as. Never the temp
 * folder, which confined agent processes may write and which, as the current folder, is on the
 * Windows search path of the libraries a child loads (hand-off review R2-8).
 */
export const PROBE_CWD = dirname(process.execPath)

/**
 * A `ProbeExec` for the Python probe on top of a spawner: `PROBE_CWD` as cwd. The probe passes the
 * search path of the workspace it probes for (python.ts `createPythonProbe`), and it replaces the
 * base's `PATH` here, so `python`, `python3` and `py` are never found in a workspace folder.
 */
export function probeExec(spawner: KitSpawner, baseEnv: Record<string, string | undefined> = process.env): ProbeExec {
  return async (argv, timeoutMs, searchPath) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const env: Record<string, string> = spawner.ownsBaseEnv ? {} : scrubEnv(baseEnv)
      if (searchPath !== undefined && searchPath !== null) {
        for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name]
        env[searchPath.name] = searchPath.value
      }
      env.PYTHONUTF8 = '1'
      const result = await spawner.run({ argv, cwd: PROBE_CWD, env, signal: controller.signal, maxStdout: 4096, maxStderr: 4096 })
      return { code: result.code, stdout: result.stdout, stderr: result.stderr, ...result.error === undefined ? {} : { error: result.error } }
    } finally {
      clearTimeout(timer)
    }
  }
}
