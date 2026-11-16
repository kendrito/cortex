/**
 * Electron-ABI native bindings for the sealed desktop runtime (packaging step `runtime:electron-native`).
 *
 * Kept apart from `prepare-cortex.ts`, whose module body runs the whole packaging pipeline, so the step and
 * its failure messages can be tested with a stubbed runtime-Node spawn.
 */

import { spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** The packaging step this module implements, named in every failure so a runner can place it. */
export const ELECTRON_NATIVE_STEP = 'runtime:electron-native (apps/desktop/scripts/prepare-cortex.ts)'

/** Longest a single runtime-Node step may take (a stalled prebuild download must not hang packaging). */
export const RUNTIME_NODE_TIMEOUT_MS = 5 * 60_000

/** Most stderr kept per run for the failure message; the full text is still forwarded live. */
const STDERR_TAIL_CHARS = 8_192

/** A runtime-Node failure; `stderr` holds the tail of what the child wrote there. */
export class RuntimeNodeError extends Error {
  readonly stderr: string
  constructor(message: string, stderr: string) {
    super(message)
    this.name = 'RuntimeNodeError'
    this.stderr = stderr
  }
}

/** Runs one script on the runtime's own Node (Electron as Node) and resolves with its stdout. */
export type RuntimeNodeRunner = (args: readonly string[], cwd: string) => Promise<string>

type SpawnRuntimeNode = (command: string, args: readonly string[], options: {
  cwd: string
  env: NodeJS.ProcessEnv
  stdio: ['ignore', 'pipe', 'pipe']
}) => ChildProcess

export interface RuntimeNodeRunnerOptions {
  /** Spawns the child; tests pass a stub. */
  spawn?: SpawnRuntimeNode
  /** Receives the child's stderr as it arrives (default: this process's stderr). */
  forwardStderr?: (chunk: string) => void
  timeoutMs?: number
}

/** A runner for `executable` (the Electron binary) with ELECTRON_RUN_AS_NODE already in `env`. */
export function runtimeNodeRunner(executable: string, env: NodeJS.ProcessEnv, options: RuntimeNodeRunnerOptions = {}): RuntimeNodeRunner {
  const spawn: SpawnRuntimeNode = options.spawn ?? ((command, args, spawnOptions) => spawnProcess(command, [...args], spawnOptions))
  const forward = options.forwardStderr ?? ((chunk: string) => { process.stderr.write(chunk) })
  const timeoutMs = options.timeoutMs ?? RUNTIME_NODE_TIMEOUT_MS
  return (args, cwd) => new Promise((resolvePromise, reject) => {
    const child = spawn(executable, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    const finish = (error: Error | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) resolvePromise(stdout)
      else reject(error)
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => { stdout += chunk })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      forward(chunk)
      stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS)
    })
    child.once('error', error => finish(new RuntimeNodeError(`runtime Node could not start: ${error.message}`, stderr)))
    child.once('close', (code, signal) => {
      if (timedOut) finish(new RuntimeNodeError(`runtime Node timed out after ${String(timeoutMs / 60_000)} min`, stderr))
      else if (code === 0) finish(undefined)
      else finish(new RuntimeNodeError(`runtime Node exited with ${String(code ?? signal)}`, stderr))
    })
  })
}

/**
 * A package whose native binding is built against one runtime ABI rather than N-API, required by a built-in
 * integration (`owner`). pnpm leaves its install script off (it would fetch a binary for the build machine's
 * Node), so it gets the binary for Electron's own ABI through its bundled prebuild-install, from the same
 * source `build:integrations` uses, and must then load and answer one query on the runtime Node.
 */
export interface ElectronAbiPackage {
  name: string
  /** The integration that requires it; the package is resolved from there, as the owner loads it. */
  owner: string
  /** Who must act and how when no binary can be had, quoted in the failure. */
  remedy: string
  /** A script for `node -e` that exits non-zero unless the binding in `directory` works. */
  probe: (directory: string) => string
}

/**
 * Remove an entry once its owner no longer needs an ABI-bound binding; with the list empty the step is a no-op
 * (it does not even start the runtime Node).
 */
export const ELECTRON_ABI_PACKAGES: readonly ElectronAbiPackage[] = []

export interface ElectronNativeTarget {
  platform: NodeJS.Platform
  arch: string
}

function stepError(message: string): Error {
  return new Error(`desktop runtime: ${message} [step ${ELECTRON_NATIVE_STEP}]`)
}

function resolvePackageDirectory(name: string, from: string, subject: string): string {
  try {
    return dirname(createRequire(from).resolve(`${name}/package.json`))
  } catch {
    throw stepError(`${subject} cannot resolve ${name}, so the packaged app would ship without its native binding`)
  }
}

function packageVersion(directory: string): string {
  try {
    const version = (JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { version?: unknown }).version
    return typeof version === 'string' ? version : 'unknown version'
  } catch {
    return 'unknown version'
  }
}

/** The last non-empty stderr line, for a failure that is not the plain "no prebuild" case. */
function lastLine(text: string): string {
  return text.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '').at(-1) ?? ''
}

function cause(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const detail = error instanceof RuntimeNodeError ? lastLine(error.stderr) : ''
  return detail === '' ? message : `${message}: ${detail}`
}

/** prebuild-install prints this when the release has no asset for the requested runtime/target/platform/arch. */
const NO_PREBUILD = /No prebuilt binaries found/iu

/**
 * Give every package in `packages` its Electron-ABI binary inside the materialized runtime `root` and prove
 * it loads there. Every failure names the package and version, its owner, the Electron target, the platform
 * and arch, the step, and the remedy.
 */
export async function installElectronNativeBinaries(
  root: string,
  target: ElectronNativeTarget,
  runRuntimeNode: RuntimeNodeRunner,
  packages: readonly ElectronAbiPackage[] = ELECTRON_ABI_PACKAGES,
): Promise<void> {
  if (packages.length === 0) return
  const modules = join(root, 'node_modules')
  let electron: string
  try {
    electron = (await runRuntimeNode(['-p', 'process.versions.electron'], root)).trim()
  } catch (error) {
    throw stepError(`the runtime Node did not report its Electron version (${cause(error)})`)
  }
  if (!/^\d+\.\d+\.\d+/u.test(electron)) throw stepError(`the runtime Node reports no Electron version (${electron})`)
  const platformArch = `${target.platform}-${target.arch}`
  for (const entry of packages) {
    const ownerManifest = join(modules, ...entry.owner.split('/'), 'package.json')
    if (!existsSync(ownerManifest)) throw stepError(`required integration ${entry.owner} is not installed`)
    const directory = resolvePackageDirectory(entry.name, ownerManifest, entry.owner)
    const subject = `${entry.name} ${packageVersion(directory)} (for ${entry.owner})`
    const installer = join(resolvePackageDirectory('prebuild-install', join(directory, 'package.json'), subject), 'bin.js')
    if (!existsSync(installer)) {
      throw stepError(`prebuild-install has no bin.js, so ${subject} cannot get its Electron ${electron} ${platformArch} binary; `
        + entry.remedy)
    }
    rmSync(join(directory, 'build'), { recursive: true, force: true })
    try {
      const args = [installer, '--runtime=electron', `--target=${electron}`, `--arch=${target.arch}`, `--platform=${target.platform}`]
      await runRuntimeNode(args, directory)
    } catch (error) {
      const stderr = error instanceof RuntimeNodeError ? error.stderr : ''
      throw stepError(NO_PREBUILD.test(stderr)
        ? `${subject} has no Electron ${electron} ${platformArch} prebuild; ${entry.remedy}`
        : `${subject} could not install its Electron ${electron} ${platformArch} prebuild (${cause(error)}); ${entry.remedy}`)
    }
    try {
      await runRuntimeNode(['-e', entry.probe(directory)], root)
    } catch (error) {
      throw stepError(`${subject} installed an Electron ${electron} ${platformArch} binary that does not load on the runtime Node `
        + `(${cause(error)}); ${entry.remedy}`)
    }
  }
}
