// Shared helpers of the kit suites (not a suite itself: build-test bundles it into each suite).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { KitFs } from '../../src/kit/locate.js'
import type { KitSpawner, SpawnRequest, SpawnResult } from '../../src/kit/spawn.js'

/** The integration's own folder, found by walking up from the running (built) suite. */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let level = 0; level < 8; level++) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === '@cortex/aidlc') return dir
      } catch { /* keep looking */ }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error('test/kit: the @cortex/aidlc package folder was not found above the suite')
}

export const kitDir = (): string => join(packageRoot(), 'kit')

export interface VendoredManifest {
  name: string; version: string; license: string; sourceCommit: string; vendoredAt: string
  files: Record<string, string>
  adoption: Record<string, string[]>
}

export function readVendored(): VendoredManifest {
  const path = join(kitDir(), 'VENDORED.json')
  if (!existsSync(path)) throw new Error('kit/VENDORED.json is missing: run `node scripts/vendor-kit.mjs --from <kit checkout>` first')
  return JSON.parse(readFileSync(path, 'utf8')) as VendoredManifest
}

/** Every file below `root`, as forward-slash paths relative to it. */
export function walkFiles(root: string, skip: (relativePath: string) => boolean = () => false): string[] {
  const out: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const rel = relative(root, path).split(sep).join('/')
      if (skip(rel)) continue
      if (entry.isDirectory()) visit(path)
      else out.push(rel)
    }
  }
  visit(root)
  return out.sort()
}

/** Every directory below `root` (relative, forward slashes). */
export function walkDirs(root: string): string[] {
  const out: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(dir, entry.name)
      out.push(relative(root, path).split(sep).join('/'))
      visit(path)
    }
  }
  visit(root)
  return out
}

export function tempDir(prefix: string): { path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), prefix))
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }) }
}

/**
 * An in-memory file view for the lookup tests: listed files exist, and so does every parent folder;
 * `folders` adds (possibly empty) folders. `list` gives a folder's entry names, null for a file or a
 * path that does not exist.
 */
export function memFs(files: Record<string, string | null>, folders: readonly string[] = []): KitFs & { checked: string[] } {
  const existing = new Set<string>()
  const texts = new Map<string, string>()
  const fileSet = new Set<string>()
  const entries: Array<[string, string | null | undefined]> = [...Object.entries(files), ...folders.map(folder => [folder, undefined] as [string, undefined])]
  for (const [path, text] of entries) {
    let current = resolve(path)
    if (text !== undefined) fileSet.add(current)
    if (typeof text === 'string') texts.set(current, text)
    for (;;) {
      existing.add(current)
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  const checked: string[] = []
  return {
    checked,
    exists: path => { checked.push(resolve(path)); return existing.has(resolve(path)) },
    readText: path => texts.get(resolve(path)) ?? null,
    list: path => {
      const folder = resolve(path)
      if (!existing.has(folder) || fileSet.has(folder)) return null
      const names: string[] = []
      for (const item of existing) if (item !== folder && dirname(item) === folder) names.push(basename(item))
      return names
    },
  }
}

/** The files a kit root needs to pass the marker check, plus a version file. */
export function kitFiles(root: string, version: string | null = '0.2.0'): Record<string, string | null> {
  return {
    [join(root, 'aidlc', 'cli', '__main__.py')]: '',
    [join(root, 'aidlc', 'cli', '__init__.py')]: version === null ? '"""no version here"""\n' : `"""kit"""\n\n__version__ = "${version}"\n`,
    [join(root, 'aidlc', 'aidlc.config.toml')]: '',
    [join(root, 'aidlc', 'templates', 'task.md')]: '',
    [join(root, 'aidlc', 'adapters', 'generic', 'AI_AGENT.md')]: '',
  }
}

export interface Deferred<T> { promise: Promise<T>; resolve(value: T): void }
export function deferred<T>(): Deferred<T> {
  let resolveFn!: (value: T) => void
  const promise = new Promise<T>(resolvePromise => { resolveFn = resolvePromise })
  return { promise, resolve: resolveFn }
}

/**
 * A scripted spawner: each run waits for the test to answer it (or for its signal to abort). With
 * `slowStop` an abort only marks the call: the "process" keeps running until the test answers it,
 * like a real process that takes a while to die.
 */
export function fakeSpawner(ownsBaseEnv = false, slowStop = false): KitSpawner & {
  calls: { request: SpawnRequest; answer(result: Partial<SpawnResult>): void; aborted: boolean }[]
  next(): Promise<{ request: SpawnRequest; answer(result: Partial<SpawnResult>): void; aborted: boolean }>
} {
  const calls: { request: SpawnRequest; answer(result: Partial<SpawnResult>): void; aborted: boolean }[] = []
  const waiting: ((call: (typeof calls)[number]) => void)[] = []
  return {
    ownsBaseEnv,
    calls,
    next() {
      const unanswered = calls.find(call => !(call as { taken?: boolean }).taken)
      if (unanswered !== undefined) {
        (unanswered as { taken?: boolean }).taken = true
        return Promise.resolve(unanswered)
      }
      return new Promise(resolvePromise => waiting.push(call => { (call as { taken?: boolean }).taken = true; resolvePromise(call) }))
    },
    run(request) {
      return new Promise<SpawnResult>(resolvePromise => {
        let done = false
        const call = {
          request, aborted: false,
          answer(result: Partial<SpawnResult>) {
            if (done) return
            done = true
            resolvePromise({ code: 0, signal: null, stdout: '', stderr: '', truncated: false, ...result })
          },
        }
        request.signal.addEventListener('abort', () => {
          call.aborted = true
          if (!slowStop) call.answer({ code: null, error: 'stopped' })
        }, { once: true })
        calls.push(call)
        const waiter = waiting.shift()
        if (waiter !== undefined) waiter(call)
      })
    },
  }
}

/** Lets pending promise callbacks run. */
export const flush = async (rounds = 5): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise(resolvePromise => setImmediate(resolvePromise))
}

export const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile()
