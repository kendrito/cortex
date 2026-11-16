/**
 * The one remembered part of the repository-metadata guard derivation:
 * whether the index of a git folder may list a gitlink. `gitGuardEntries`
 * runs on every file-tool write and several times per confined command, so
 * an unchanged index (same size, times and inode) is read once; a changed
 * one, a just-written one and a `freshIndex` derivation read it again.
 * The reads are counted through a wrapped `openSync`.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gitGuardEntries } from '@cortex/sandbox'

const opened = vi.hoisted(() => ({ paths: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const openSync = ((...args: Parameters<typeof actual.openSync>) => {
    opened.paths.push(String(args[0]))
    return actual.openSync(...args)
  }) as typeof actual.openSync
  return { ...actual, default: { ...actual, openSync }, openSync }
})

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A version 2 SHA-1 index with one entry of the given mode per element. */
function indexBytes(modes: readonly number[]): Buffer {
  const header = Buffer.alloc(12)
  header.write('DIRC', 0, 'latin1')
  header.writeUInt32BE(2, 4)
  header.writeUInt32BE(modes.length, 8)
  const parts = [header]
  modes.forEach((mode, position) => {
    const path = Buffer.from(`e${String(position)}`, 'latin1')
    const fixed = Buffer.alloc(62)
    fixed.writeUInt32BE(mode, 24)
    fixed.writeUInt16BE(path.length, 60)
    const length = fixed.length + path.length
    parts.push(fixed, path, Buffer.alloc(((length + 8) & ~7) - length))
  })
  parts.push(Buffer.alloc(20))
  return Buffer.concat(parts)
}

/** A canonical temp workspace with a git folder and no `.gitmodules`. */
function repository(): { root: string; index: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cortex-git-index-cache-')))
  roots.push(root)
  for (const folder of ['objects', 'refs']) mkdirSync(join(root, '.git', folder), { recursive: true })
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(root, '.git', 'config'), '[core]\n')
  return { root, index: join(root, '.git', 'index') }
}

/** Write the index and date it `minutesAgo` in the past (an index written this instant is never remembered). */
function writeIndex(index: string, modes: readonly number[], minutesAgo: number): void {
  writeFileSync(index, indexBytes(modes))
  const when = new Date(Date.now() - minutesAgo * 60_000)
  utimesSync(index, when, when)
}

/** How often the index was opened since the last call. */
function indexReads(index: string): number {
  const count = opened.paths.filter(path => path === index).length
  opened.paths = []
  return count
}

const listsModules = (root: string): boolean => gitGuardEntries([root]).some(entry => entry.path === join(root, '.gitmodules'))

describe('gitGuardEntries: the remembered index answer', () => {
  it('two derivations of an unchanged index read it once, and a changed index is read again', () => {
    const { root, index } = repository()
    writeIndex(index, [0o100644], 10)
    indexReads(index)
    expect(listsModules(root)).toBe(false)
    expect(listsModules(root)).toBe(false)
    expect(listsModules(root)).toBe(false)
    expect(indexReads(index)).toBe(1)
    // Changed (a gitlink now, another size and time): read again, and the new answer is remembered.
    writeIndex(index, [0o100644, 0o160000], 5)
    expect(listsModules(root)).toBe(true)
    expect(listsModules(root)).toBe(true)
    expect(indexReads(index)).toBe(1)
    // The same size with another time is a change too.
    writeIndex(index, [0o100644, 0o100644], 3)
    expect(listsModules(root)).toBe(false)
    expect(listsModules(root)).toBe(false)
    expect(indexReads(index)).toBe(1)
  })

  it('freshIndex reads an unchanged index again, and what it reads is remembered', () => {
    const { root, index } = repository()
    writeIndex(index, [0o160000], 10)
    indexReads(index)
    expect(listsModules(root)).toBe(true)
    expect(gitGuardEntries([root], [], { freshIndex: true }).some(entry => entry.path === join(root, '.gitmodules'))).toBe(true)
    expect(gitGuardEntries([root], [], { freshIndex: true }).some(entry => entry.path === join(root, '.gitmodules'))).toBe(true)
    expect(indexReads(index)).toBe(3)
    expect(listsModules(root)).toBe(true)
    expect(indexReads(index)).toBe(0)
  })

  it('an index written this instant is not remembered (a second write in the same clock tick could keep its size and times)', () => {
    const { root, index } = repository()
    writeFileSync(index, indexBytes([0o100644]))
    indexReads(index)
    expect(listsModules(root)).toBe(false)
    expect(listsModules(root)).toBe(false)
    expect(indexReads(index)).toBe(2)
  })

  it('each git folder keeps its own answer', () => {
    const first = repository()
    const second = repository()
    writeIndex(first.index, [0o100644], 10)
    writeIndex(second.index, [0o160000], 10)
    opened.paths = []
    expect(listsModules(first.root)).toBe(false)
    expect(listsModules(second.root)).toBe(true)
    expect(listsModules(first.root)).toBe(false)
    expect(listsModules(second.root)).toBe(true)
    expect(opened.paths.filter(path => path === first.index)).toHaveLength(1)
    expect(opened.paths.filter(path => path === second.index)).toHaveLength(1)
  })
})
