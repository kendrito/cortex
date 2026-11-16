/**
 * File-system faces for the workspace reader: `nodeWorkspaceFs` over `node:fs/promises` (the
 * host), and `MemoryWorkspaceFs`, an in-memory tree for tests and the dev harness. Neither writes
 * anything to disk.
 */

import { lstat, readFile, readdir } from 'node:fs/promises'
import type { DirEntry, FileStat, WorkspaceFs } from './workspace.js'

/**
 * The reader's face over the real file system. Missing or unreadable paths read as null.
 * Symbolic links (and Windows junctions) are never followed, so a link inside the workspace that
 * points elsewhere cannot make the reader leave it: a linked file reads as missing, a linked
 * directory is neither listed nor descended into (its entry has `dir: false` and its stat is null).
 */
export function nodeWorkspaceFs(): WorkspaceFs {
  return {
    async readDir(path: string): Promise<DirEntry[] | null> {
      try {
        if ((await lstat(path)).isSymbolicLink()) return null
        const entries = await readdir(path, { withFileTypes: true })
        return entries.map(entry => ({ name: entry.name, dir: entry.isDirectory() && !entry.isSymbolicLink() }))
      } catch {
        return null
      }
    },
    async stat(path: string): Promise<FileStat | null> {
      try {
        const info = await lstat(path)
        return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : null
      } catch {
        return null
      }
    },
    async dirMtime(path: string): Promise<number | null> {
      try {
        const info = await lstat(path)
        return info.isDirectory() && !info.isSymbolicLink() ? info.mtimeMs : null
      } catch {
        return null
      }
    },
    async readText(path: string): Promise<string | null> {
      try {
        if ((await lstat(path)).isSymbolicLink()) return null
        return await readFile(path, 'utf8')
      } catch {
        return null
      }
    },
  }
}

const norm = (path: string): string => path.replace(/\\/gu, '/').replace(/\/+$/u, '')

/**
 * An in-memory workspace tree. `write` bumps the file's modification time (a fake clock that
 * only moves forward, starting in 1970 so every fixture file is older than any recorded check),
 * `touch` changes the time without changing the text, `remove` deletes, `advanceTo` moves the
 * clock to a real time (a file saved after a check). A directory's time moves when an entry is
 * added to or removed from it, as on disk; `write` with an explicit time models a copy that keeps
 * the source's time. `reads` counts `readText` calls, so tests can prove the reader's cache.
 */
export class MemoryWorkspaceFs implements WorkspaceFs {
  private files = new Map<string, { text: string; mtimeMs: number }>()
  private dirs = new Map<string, number>()
  private clock = 1_000
  reads = 0

  constructor(files: Readonly<Record<string, string>> = {}) {
    for (const [path, text] of Object.entries(files)) this.write(path, text)
  }

  /** Write a file; `mtimeMs` keeps a given time (a copy), otherwise the clock's next tick. */
  write(path: string, text: string, mtimeMs?: number): void {
    this.clock += 1
    const key = norm(path)
    if (!this.files.has(key)) this.entryChanged(key)
    this.files.set(key, { text, mtimeMs: mtimeMs ?? this.clock })
  }

  /** Move the fake clock forward to `ms` (never back): later writes are newer than that time. */
  advanceTo(ms: number): void {
    this.clock = Math.max(this.clock, ms)
  }

  private entryChanged(path: string): void {
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) this.dirs.set(path.slice(0, slash), this.clock)
  }

  touch(path: string): void {
    const file = this.files.get(norm(path))
    if (file === undefined) return
    this.clock += 1
    file.mtimeMs = this.clock
  }

  remove(path: string): void {
    const key = norm(path)
    if (!this.files.delete(key)) return
    this.clock += 1
    this.entryChanged(key)
  }

  has(path: string): boolean {
    return this.files.has(norm(path))
  }

  async readDir(path: string): Promise<DirEntry[] | null> {
    const dir = `${norm(path)}/`
    const out = new Map<string, boolean>()
    for (const file of this.files.keys()) {
      if (!file.startsWith(dir)) continue
      const rest = file.slice(dir.length)
      const slash = rest.indexOf('/')
      if (slash === -1) out.set(rest, false)
      else out.set(rest.slice(0, slash), true)
    }
    if (out.size === 0) return Promise.resolve(null)
    return Promise.resolve([...out].map(([name, dirFlag]) => ({ name, dir: dirFlag })))
  }

  async stat(path: string): Promise<FileStat | null> {
    const file = this.files.get(norm(path))
    return Promise.resolve(file === undefined ? null : { mtimeMs: file.mtimeMs, size: Buffer.byteLength(file.text, 'utf8') })
  }

  async dirMtime(path: string): Promise<number | null> {
    const dir = norm(path)
    const prefix = `${dir}/`
    for (const file of this.files.keys()) if (file.startsWith(prefix)) return Promise.resolve(this.dirs.get(dir) ?? this.clock)
    return Promise.resolve(null)
  }

  async readText(path: string): Promise<string | null> {
    this.reads++
    return Promise.resolve(this.files.get(norm(path))?.text ?? null)
  }
}
