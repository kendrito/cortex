/**
 * Shared helpers of the campaign suites: fixture paths (the suites run bundled from .cache/test,
 * so the package root is found by walking up to this package's package.json), corpus loading and
 * an in-memory file system for the store.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FsLike } from '../../src/campaign/store.js'
import type { SourceFile } from '../../src/campaign/types.js'

export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 10; i++) {
    const pkg = join(dir, 'package.json')
    if (existsSync(pkg) && /"name":\s*"@cortex\/aidlc"/u.test(readFileSync(pkg, 'utf8'))) return dir
    const up = resolve(dir, '..')
    if (up === dir) break
    dir = up
  }
  return process.cwd()
}

export const corpusRoot = (): string => join(packageRoot(), 'test', 'fixtures', 'corpus')

/** Read every file below a corpus folder, paths relative to it with forward slashes. */
export function readCorpus(folder: string, only?: readonly string[]): SourceFile[] {
  const root = join(corpusRoot(), folder)
  const out: SourceFile[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) { walk(path); continue }
      const rel = relative(root, path).split('\\').join('/')
      if (only !== undefined && !only.includes(rel)) continue
      out.push({ path: rel, text: readFileSync(path, 'utf8') })
    }
  }
  walk(root)
  return out
}

export function readJson<T>(...parts: string[]): T {
  return JSON.parse(readFileSync(join(corpusRoot(), ...parts), 'utf8')) as T
}

/** An in-memory FsLike with optional failure injection. */
export class MemoryFs implements FsLike {
  readonly files = new Map<string, string>()
  readonly dirs = new Set<string>()
  failRename = false
  failAppendAfter: number | null = null
  private appends = 0
  private key(path: string): string { return path.split('\\').join('/') }
  async readFile(path: string): Promise<string> {
    const v = this.files.get(this.key(path))
    if (v === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return v
  }
  async writeFile(path: string, data: string): Promise<void> { this.files.set(this.key(path), data) }
  /** Exclusive create, as on a real disk: a taken name fails with EEXIST. */
  async writeNew(path: string, data: string): Promise<void> {
    if (this.files.has(this.key(path))) throw Object.assign(new Error(`EEXIST: ${path}`), { code: 'EEXIST' })
    this.files.set(this.key(path), data)
  }
  async appendFile(path: string, data: string): Promise<void> {
    this.appends++
    if (this.failAppendAfter !== null && this.appends > this.failAppendAfter) {
      // a crash mid-append: half the line reaches the disk
      this.files.set(this.key(path), (this.files.get(this.key(path)) ?? '') + data.slice(0, Math.floor(data.length / 2)))
      throw new Error('crash during append')
    }
    this.files.set(this.key(path), (this.files.get(this.key(path)) ?? '') + data)
  }
  async rename(from: string, to: string): Promise<void> {
    if (this.failRename) throw new Error('crash between write and rename')
    const v = this.files.get(this.key(from))
    if (v === undefined) throw new Error(`ENOENT: ${from}`)
    this.files.delete(this.key(from))
    this.files.set(this.key(to), v)
  }
  async mkdir(path: string): Promise<void> { this.dirs.add(this.key(path)) }
  async readdir(path: string): Promise<string[]> {
    const dir = `${this.key(path).replace(/\/$/u, '')}/`
    return [...this.files.keys()].filter(k => k.startsWith(dir) && !k.slice(dir.length).includes('/')).map(k => k.slice(dir.length))
  }
  async rm(path: string): Promise<void> { this.files.delete(this.key(path)) }
}

export const at = (minute: number): string => new Date(Date.UTC(2026, 10, 13, 12, minute, 0)).toISOString()
