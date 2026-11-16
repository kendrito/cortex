import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ELECTRON_ABI_PACKAGES,
  type ElectronAbiPackage,
  installElectronNativeBinaries,
  runtimeNodeRunner,
} from '../scripts/electron-native-binaries.ts'

const windows = { platform: 'win32' as const, arch: 'x64' }
const NO_PREBUILD_STDERR = 'prebuild-install info begin Prebuild-install version 7.1.3\n'
  + 'prebuild-install warn install No prebuilt binaries found (target=44.0.0 runtime=electron arch=x64 libc= platform=win32)\n'

/** The parts every failure message of the step is built from. */
const SUBJECT = 'desktop runtime: better-sqlite3 12.10.0 (for @cortex/memos-local-memory)'
const REMEDY = 'per DECISIONS 10 MemOS must move its storage to node:sqlite (MemOS owner), '
  + 'or pin a better-sqlite3 release that publishes Electron prebuilds (orchestrator approval)'
const STEP = '[step runtime:electron-native (apps/desktop/scripts/prepare-cortex.ts)]'

/**
 * The step is tested with its own package entry, so these cases do not depend on what the shipped
 * `ELECTRON_ABI_PACKAGES` list holds (MemOS leaves it once its storage moves to node:sqlite).
 */
const SQLITE_PACKAGE: ElectronAbiPackage = {
  name: 'better-sqlite3',
  owner: '@cortex/memos-local-memory',
  remedy: REMEDY,
  probe: directory => `const D = require(${JSON.stringify(directory)}); new D(":memory:").close()`,
}
const PACKAGES = [SQLITE_PACKAGE]

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** A materialized runtime with MemOS, better-sqlite3 12.10.0 and its bundled prebuild-install. */
function runtimeFixture(): { root: string; directory: string } {
  // The real path, as module resolution reports it (a short or linked temp path would differ).
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-electron-native-')))
  roots.push(root)
  const modules = join(root, 'node_modules')
  const write = (path: string, text: string): void => {
    mkdirSync(join(modules, path, '..'), { recursive: true })
    writeFileSync(join(modules, path), text)
  }
  write('@cortex/memos-local-memory/package.json', JSON.stringify({ name: '@cortex/memos-local-memory', version: '0.0.0' }))
  write('better-sqlite3/package.json', JSON.stringify({ name: 'better-sqlite3', version: '12.10.0' }))
  write('better-sqlite3/build/Release/better_sqlite3.node', 'host-node binary')
  write('prebuild-install/package.json', JSON.stringify({ name: 'prebuild-install', version: '7.1.3' }))
  write('prebuild-install/bin.js', '')
  return { root, directory: join(modules, 'better-sqlite3') }
}

interface FakeRun {
  args: readonly string[]
  cwd: string
  stdout?: string
  stderr?: string
  code?: number | null
  signal?: NodeJS.Signals | null
  startError?: Error
}

/**
 * A stub for the runtime-Node spawn: each call takes the next scripted result, writes its streams, then
 * closes with its exit code (or emits a start error).
 */
function fakeSpawn(script: ((args: readonly string[]) => Omit<FakeRun, 'args' | 'cwd'>)) {
  const calls: FakeRun[] = []
  const spawn = (_command: string, args: readonly string[], options: { cwd: string }): ChildProcess => {
    const result = script(args)
    calls.push({ args, cwd: options.cwd, ...result })
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => boolean }
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => true
    setImmediate(() => {
      if (result.startError !== undefined) {
        child.emit('error', result.startError)
        return
      }
      // Close only after both streams have delivered their data, as a real child does.
      let open = 2
      const ended = (): void => {
        open -= 1
        if (open === 0) child.emit('close', result.code ?? 0, result.signal ?? null)
      }
      child.stdout.once('end', ended)
      child.stderr.once('end', ended)
      child.stdout.end(result.stdout ?? '')
      child.stderr.end(result.stderr ?? '')
    })
    return child as unknown as ChildProcess
  }
  return { spawn, calls }
}

function runner(script: Parameters<typeof fakeSpawn>[0]) {
  const fake = fakeSpawn(script)
  const forwarded: string[] = []
  const run = runtimeNodeRunner('electron.exe', { ELECTRON_RUN_AS_NODE: '1' }, {
    spawn: fake.spawn,
    forwardStderr: (chunk) => { forwarded.push(chunk) },
  })
  return { run, calls: fake.calls, forwarded }
}

/** What one runtime-Node call was: the version query, the probe, or the installer. */
function kind(args: readonly string[]): string {
  return args[0] === '-p' || args[0] === '-e' ? args[0] : 'installer'
}

describe('runtime:electron-native', () => {
  it('installs the Electron prebuild for the target and probes it on the runtime Node', async () => {
    const { root, directory } = runtimeFixture()
    const { run, calls } = runner(args => (args[0] === '-p' ? { stdout: '44.0.0\n' } : {}))
    await installElectronNativeBinaries(root, windows, run, PACKAGES)
    expect(calls.map(call => kind(call.args))).toEqual(['-p', 'installer', '-e'])
    expect(calls[1]?.args.slice(1)).toEqual(['--runtime=electron', '--target=44.0.0', '--arch=x64', '--platform=win32'])
    expect(calls[1]?.cwd).toBe(directory)
    expect(calls[2]?.args[1]).toContain(JSON.stringify(directory))
    // The binary built for the build machine's Node is removed before the Electron one is fetched.
    expect(existsSync(join(directory, 'build'))).toBe(false)
  })

  it('names the package, version, owner, Electron target, platform-arch, step and remedy when no prebuild exists', async () => {
    const { root } = runtimeFixture()
    const { run, forwarded } = runner(args => (
      args[0] === '-p' ? { stdout: '44.0.0\n' } : kind(args) === 'installer' ? { stderr: NO_PREBUILD_STDERR, code: 1 } : {}
    ))
    await expect(installElectronNativeBinaries(root, windows, run, PACKAGES)).rejects.toThrow(
      `${SUBJECT} has no Electron 44.0.0 win32-x64 prebuild; ${REMEDY} ${STEP}`,
    )
    // The installer output still reaches the packaging log.
    expect(forwarded.join('')).toContain('No prebuilt binaries found')
  })

  it('names the installer failure when it is not the missing-prebuild case', async () => {
    const { root } = runtimeFixture()
    const offline = 'prebuild-install warn install getaddrinfo ENOTFOUND\n'
    const { run } = runner(args => (
      args[0] === '-p' ? { stdout: '44.0.0\n' } : kind(args) === 'installer' ? { stderr: offline, code: 1 } : {}
    ))
    await expect(installElectronNativeBinaries(root, windows, run, PACKAGES)).rejects.toThrow(
      `${SUBJECT} could not install its Electron 44.0.0 win32-x64 prebuild `
      + '(runtime Node exited with 1: prebuild-install warn install getaddrinfo ENOTFOUND); '
      + `${REMEDY} ${STEP}`,
    )
  })

  it('names the package, version, owner, Electron target, platform-arch and remedy when the probe fails', async () => {
    const { root } = runtimeFixture()
    const abiError = 'Error: The module was compiled against a different Node.js version using NODE_MODULE_VERSION 137.'
    const { run } = runner(args => (
      args[0] === '-p' ? { stdout: '44.0.0\n' } : args[0] === '-e' ? { stderr: `${abiError}\n`, code: 1 } : {}
    ))
    await expect(installElectronNativeBinaries(root, windows, run, PACKAGES)).rejects.toThrow(
      `${SUBJECT} installed an Electron 44.0.0 win32-x64 binary that does not load on the runtime Node `
      + `(runtime Node exited with 1: ${abiError}); ${REMEDY} ${STEP}`,
    )
  })

  it('names the step when the runtime Node cannot start or the owner integration is missing', async () => {
    const { root } = runtimeFixture()
    const broken = runner(() => ({ startError: new Error('spawn electron.exe ENOENT') }))
    await expect(installElectronNativeBinaries(root, windows, broken.run, PACKAGES)).rejects.toThrow(
      'desktop runtime: the runtime Node did not report its Electron version '
      + `(runtime Node could not start: spawn electron.exe ENOENT) ${STEP}`,
    )
    rmSync(join(root, 'node_modules', '@cortex'), { recursive: true, force: true })
    const { run } = runner(() => ({ stdout: '44.0.0\n' }))
    await expect(installElectronNativeBinaries(root, windows, run, PACKAGES)).rejects.toThrow(
      `desktop runtime: required integration @cortex/memos-local-memory is not installed ${STEP}`,
    )
  })

  it('is a no-op without packages', async () => {
    const { run, calls } = runner(() => ({ stdout: '44.0.0\n' }))
    await installElectronNativeBinaries(join(tmpdir(), 'no-such-runtime'), windows, run, [])
    expect(calls).toEqual([])
  })

  it('ships only well-formed entries, each owned by a built-in integration', () => {
    // Invariants rather than a pinned list: entries leave as their owners drop ABI-bound bindings.
    const names = ELECTRON_ABI_PACKAGES.map(entry => entry.name)
    expect(new Set(names).size).toBe(names.length)
    for (const entry of ELECTRON_ABI_PACKAGES) {
      expect(entry.name.trim()).not.toBe('')
      expect(entry.owner.startsWith('@cortex/')).toBe(true)
      expect(entry.remedy.trim()).not.toBe('')
      const probe = entry.probe('/runtime/node_modules/x')
      expect(typeof probe).toBe('string')
      expect(probe.trim()).not.toBe('')
    }
  })
})
