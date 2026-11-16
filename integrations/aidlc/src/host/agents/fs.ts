/**
 * The disk face of the agents package: what the write-scope engine reads (real paths, a worktree's
 * `.git` file) and what the task and handoff tools write (lifecycle files only, write-temp-then-
 * rename). Injected: the suites run on a memory fake, and test/agents/fs.test.ts proves this disk
 * adapter on a real temporary folder (links included).
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ScopeFs } from './scope.js'

export interface AgentFs extends ScopeFs {
  /** Write a whole file: parent folders created, a new temporary file (random name, exclusive create) renamed over the target. */
  writeText(path: string, text: string): Promise<void>
  /** Move a file (the target's folder is created); fails when the target exists. */
  move(from: string, to: string): Promise<void>
  /** File names in a folder, or null when it does not exist. */
  list(dir: string): Promise<string[] | null>
  exists(path: string): Promise<boolean>
}

const MAX_READ = 2 * 1024 * 1024

/**
 * Write `text` to the new file `temp` and rename it over `path`. The temporary file is created
 * exclusively (`wx`): a file or a link that is already at that name makes the write fail instead
 * of being followed and renamed into place, and it is left alone (it is not ours). `writeText`
 * gives a name nobody can guess; exported for the suite, which plants a link at the name.
 */
export async function writeThrough(path: string, text: string, temp: string): Promise<void> {
  await writeFile(temp, text, { encoding: 'utf8', flag: 'wx' })
  try {
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export const nodeAgentFs: AgentFs = {
  async realpath(path) {
    try { return await realpath(path) } catch { return null }
  },
  async readText(path) {
    try {
      const info = await stat(path)
      if (!info.isFile() || info.size > MAX_READ) return null
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  },
  async writeText(path, text) {
    await mkdir(dirname(path), { recursive: true })
    await writeThrough(path, text, `${path}.${randomBytes(8).toString('hex')}.tmp`)
  },
  async move(from, to) {
    await mkdir(dirname(to), { recursive: true })
    try { await stat(to); throw new Error(`${to} already exists`) } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
    await rename(from, to)
  },
  async list(dir) {
    try { return (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name) } catch { return null }
  },
  async exists(path) {
    try { await stat(path); return true } catch { return false }
  },
}
