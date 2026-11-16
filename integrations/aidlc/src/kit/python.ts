/**
 * Finds a Python the kit can run on (MASTER-PLAN A.6 "Python"): CPython 3.11 or newer, no
 * third-party packages. Probe order: the `python` setting, then `python`, `python3`, `py -3`.
 * Each candidate runs one isolated `-c` line that prints its version and executable; the first one
 * at 3.11 or newer wins. The answer is cached for the host's lifetime per setting value and search
 * path (`createPythonProbe`), and "Retry" clears it. Cortex never downloads or installs Python.
 * A probe for a workspace searches the host `PATH` without that workspace's folders, without the
 * folders outside it its agents may write and without relative entries (env.ts `safeSearchPath`),
 * the same `PATH` the kit process then gets: a `python` an agent placed there is never started,
 * not even to ask its version. The same holds for a configured interpreter: a `python` setting
 * whose program is an absolute path inside the workspace or inside such a folder is answered with
 * `python-inside-workspace` and no process (hand-off review R2-2, R3-3), because agent processes
 * can replace that file.
 */

import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Reason } from '../contract/index.js'
import { KIT_TIMEOUTS, PYTHON_MIN } from './constants.js'
import { safeSearchPath } from './env.js'
import { isInsideFolder } from './locate.js'

/** The `PATH` a probe searches: the variable's own name in the host environment and its value. */
export interface ProbeSearchPath { name: string; value: string }

/**
 * Runs one short probe process. Never throws: a missing program is `{ code: null, error }`. With
 * `searchPath`, bare program names are searched there instead of on the host's own `PATH`.
 */
export type ProbeExec = (argv: string[], timeoutMs: number, searchPath?: ProbeSearchPath | null) => Promise<{ code: number | null; stdout: string; stderr: string; error?: string }>

export interface PythonFound {
  ok: true
  argv: string[]               // the command prefix, e.g. ['python'] or ['py', '-3']
  version: string              // e.g. '3.12.10'
  executable: string | null    // sys.executable, when it printed one
  source: 'setting' | 'python' | 'python3' | 'py'
}

export interface PythonMissing {
  ok: false
  reason: Reason               // code 'python-missing', 'python-too-old' or 'python-inside-workspace'
  tried: { argv: string[]; result: string }[]
}

export type PythonResult = PythonFound | PythonMissing

export const PYTHON_PROBE_CODE = 'import sys;print("%d.%d.%d" % sys.version_info[:3]);print(sys.executable or "")'

/** The default candidates after the setting, in order. */
export const PYTHON_FALLBACKS: readonly { argv: readonly string[]; source: PythonFound['source'] }[] = [
  { argv: ['python'], source: 'python' },
  { argv: ['python3'], source: 'python3' },
  { argv: ['py', '-3'], source: 'py' },
]

/** The place a path resolves to with every link followed; throws when it cannot be resolved. */
export type RealPath = (path: string) => string

const nativeRealPath: RealPath = path => realpathSync.native(path)

/**
 * True when `path` is an absolute path inside `workspace` or inside one of `writable` (the folders
 * outside the workspace its agent processes may write), as written or after links are followed (a
 * path or a folder that cannot be resolved is judged as written). An interpreter there is a
 * program agent processes can replace, so it is never started.
 */
export function isPythonInsideWorkspace(
  path: string | null | undefined, workspace: string, platform: string = process.platform,
  realpath: RealPath = nativeRealPath, writable: readonly string[] = [],
): boolean {
  if (typeof path !== 'string' || path === '' || !isAbsolute(path)) return false
  const roots = [workspace, ...writable].filter(root => typeof root === 'string' && root.trim() !== '')
  if (roots.length === 0) return false
  if (roots.some(root => isInsideFolder(path, root, platform))) return true
  const real = (value: string): string => {
    try { return realpath(value) } catch { return value }
  }
  const realFile = real(path)
  return roots.some(root => {
    const realRoot = real(root)
    return (realFile !== path || realRoot !== root) && isInsideFolder(realFile, realRoot, platform)
  })
}

/** The one sentence for an interpreter in the agent's reach (the probe and the runner both use it). */
export function pythonInsideWorkspaceReason(path: string): Reason {
  return {
    code: 'python-inside-workspace',
    message: `The Python that would run the kit (${path}) is inside this workspace or a folder its agents may write, where an agent can replace it. Set "Python" (python) on the AIDLC card in Plugins to an interpreter outside these folders.`,
  }
}

/** [major, minor, patch] from '3.12.10' (or '3.12'); null when it is not a version. */
export function parsePythonVersion(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/u.exec(text.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
}

export function isSupportedPython(version: readonly [number, number, number]): boolean {
  return version[0] > PYTHON_MIN[0] || (version[0] === PYTHON_MIN[0] && version[1] >= PYTHON_MIN[1])
}

/**
 * The argv prefix a `python` setting names: a quoted path, a path that exists as written (spaces
 * allowed), or a command with arguments split on whitespace ('py -3'). Empty for an empty setting.
 */
export function splitPythonSetting(setting: string, exists: (path: string) => boolean = existsSync): string[] {
  const text = setting.trim()
  if (text === '') return []
  const quoted = /^"([^"]+)"(.*)$/u.exec(text) ?? /^'([^']+)'(.*)$/u.exec(text)
  if (quoted !== null) return [quoted[1] as string, ...(quoted[2] as string).trim().split(/\s+/u).filter(part => part !== '')]
  if (exists(text)) return [text]
  return text.split(/\s+/u)
}

export interface ProbeOptions {
  /** The `python` setting ('' when unset; the legacy default 'python' is simply the first fallback). */
  setting?: string
  exec: ProbeExec
  exists?: (path: string) => boolean
  timeoutMs?: number
  /** The `PATH` the candidates are searched on (see `ProbeExec`); absent or null: the host's own. */
  searchPath?: ProbeSearchPath | null
}

/** Probes the candidates in order; see the module comment. */
export async function probePython(options: ProbeOptions): Promise<PythonResult> {
  const timeoutMs = options.timeoutMs ?? KIT_TIMEOUTS.pythonProbe
  const configured = splitPythonSetting(options.setting ?? '', options.exists)
  const candidates: { argv: string[]; source: PythonFound['source'] }[] = []
  const seen = new Set<string>()
  const add = (argv: readonly string[], source: PythonFound['source']) => {
    const key = argv.join('\0')
    if (argv.length === 0 || seen.has(key)) return
    seen.add(key)
    candidates.push({ argv: [...argv], source })
  }
  add(configured, 'setting')
  for (const fallback of PYTHON_FALLBACKS) add(fallback.argv, fallback.source)

  const tried: PythonMissing['tried'] = []
  let tooOld: string | null = null
  for (const candidate of candidates) {
    const outcome = await options.exec([...candidate.argv, '-I', '-S', '-B', '-c', PYTHON_PROBE_CODE], timeoutMs, options.searchPath ?? null)
    const [first = '', second = ''] = outcome.stdout.split(/\r?\n/u)
    const version = outcome.code === 0 ? parsePythonVersion(first) : null
    if (version === null) {
      tried.push({ argv: candidate.argv, result: outcome.error ?? (outcome.code === null ? 'did not run' : `exit ${String(outcome.code)}`) })
      continue
    }
    const text = version.join('.')
    if (!isSupportedPython(version)) {
      tried.push({ argv: candidate.argv, result: `Python ${text}` })
      tooOld ??= text
      continue
    }
    return { ok: true, argv: candidate.argv, version: text, executable: second.trim() === '' ? null : second.trim(), source: candidate.source }
  }
  const need = `${String(PYTHON_MIN[0])}.${String(PYTHON_MIN[1])}`
  return {
    ok: false, tried,
    reason: tooOld === null
      ? { code: 'python-missing', message: `Python ${need} or newer was not found. Gate checks and approvals are off until it is installed.` }
      : { code: 'python-too-old', message: `Python ${tooOld} was found, but the AIDLC kit needs Python ${need} or newer. Gate checks and approvals are off until it is installed.` },
  }
}

/**
 * A per-host cache of the probe: one probe per setting value and search path until `reset()`
 * ("Retry"). `get(setting, workspace)` probes for that workspace: with its cleaned `PATH`.
 */
export interface PythonProbe {
  get(setting?: string, workspace?: string): Promise<PythonResult>
  reset(): void
}

/**
 * The search path of a workspace's probe: the host `PATH` without that workspace's folders and
 * without `writable`, the folders outside it its agents may write.
 */
export type ProbeSearchPathOf = (workspace: string, writable: readonly string[]) => ProbeSearchPath | null

export interface PythonProbePaths {
  platform?: string
  realpath?: RealPath
  /** The folders outside `workspace` that its agent processes may write. A throw counts as none. */
  writableRoots?: (workspace: string) => readonly string[]
}

export function createPythonProbe(
  exec: ProbeExec, exists?: (path: string) => boolean,
  searchPathOf: ProbeSearchPathOf = (workspace, writable) => safeSearchPath(process.env, workspace, process.platform, writable),
  paths: PythonProbePaths = {},
): PythonProbe {
  const cache = new Map<string, Promise<PythonResult>>()
  const writableOf = (workspace: string): readonly string[] => {
    try { return paths.writableRoots?.(workspace) ?? [] } catch { return [] }
  }
  return {
    get(setting = '', workspace) {
      const writable = workspace === undefined || workspace === '' ? [] : writableOf(workspace)
      // A configured interpreter inside the workspace (or a folder its agents may write) is never
      // started, not even to ask its version. Not cached: the answer costs no process and depends
      // on the workspace.
      if (workspace !== undefined && workspace !== '') {
        const program = splitPythonSetting(setting, exists)[0]
        if (isPythonInsideWorkspace(program, workspace, paths.platform, paths.realpath, writable)) {
          return Promise.resolve({ ok: false, reason: pythonInsideWorkspaceReason(program as string), tried: [] })
        }
      }
      const searchPath = workspace === undefined || workspace === '' ? null : searchPathOf(workspace, writable)
      const key = `${setting.trim()}\0${searchPath === null ? '' : searchPath.value}`
      let entry = cache.get(key)
      if (entry === undefined) {
        entry = probePython({ setting: setting.trim(), exec, searchPath, ...exists === undefined ? {} : { exists } })
        cache.set(key, entry)
      }
      return entry
    },
    reset() { cache.clear() },
  }
}

/**
 * The command prefix kit calls run with: the interpreter the probe printed (`sys.executable`) when
 * it printed one, else the probe's own argv. A launcher such as `py -3` is then never left between
 * Cortex and the real interpreter, so stopping the process (timeout or cancel) stops Python itself.
 */
export function kitPython(python: PythonFound): string[] {
  return python.executable !== null && python.executable.trim() !== '' ? [python.executable] : [...python.argv]
}
