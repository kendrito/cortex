/**
 * Where a writing kit call writes, and the check that none of those places is a link (hand-off
 * review H4-3). The kit creates its files with plain `mkdir` and `open` calls under
 * `<workspace>/aidlc/`. An agent process, confined to the workspace, can replace one of those
 * folders by a junction or symbolic link to a folder elsewhere, or a file the kit appends to by a
 * link to another file; the kit, which runs outside the sandbox, would then write text a model
 * chose into that other place on the next prompt, approval or upgrade. So before a writing call the
 * runner looks at every folder the call writes into, from `aidlc` down:
 *   - none of them is a link (lstat), and each still resolves to a place inside the workspace
 *     (realpath; this also catches a link further up the path),
 *   - no entry of the folders the kit appends to or replaces files in is a link,
 *   - for the calls that write all over `aidlc/` (`init`, `upgrade --apply`) the whole tree is
 *     walked, the run store `aidlc/.runs` excepted (the kit does not write there in these calls).
 * Anything else starts no process: reason `kit-path-unsafe`, not counted towards the circuit. A
 * check that cannot be made (a folder that cannot be read, a tree over the limit) refuses too.
 * A file with a second name (a hard link) is refused the same way (hand-off review R2-7): the kit
 * would append to, or copy over, the other file too. Sandboxes are expected to keep agent processes
 * from linking files they cannot write, but this check does not lean on that: every regular file
 * the call may write (the single files, the entries of the listed folders, the files of a walked
 * tree) must have exactly one name. One lstat per file; the tree calls are rare and the listed
 * folders are the prompt log and the review records.
 * The review records go where `[paths].reviews` of `aidlc/aidlc.config.toml` says (the kit takes
 * an absolute path as it is): a folder outside the workspace refuses an approval, one inside is
 * checked from the workspace root down (R2-6).
 */

import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import type { Reason } from '../contract/index.js'
import type { KitCall } from './args.js'
import { isInsideFolder } from './locate.js'

/** Entries looked at in one check, at most (a larger `aidlc/` tree is refused for the tree calls). */
export const KIT_WRITE_CHECK_MAX_ENTRIES = 50_000

export interface KitPathEntry { name: string; dir: boolean; link: boolean }

export interface KitPathFs {
  /**
   * What is at the path itself, links not followed; null when nothing is there. `links` is the
   * number of names the file has (1 when absent). Throws on any other failure.
   */
  lstat(path: string): { dir: boolean; link: boolean; links?: number } | null
  /** The place the path resolves to, every link followed. Throws when it cannot be resolved. */
  realpath(path: string): string
  /** The folder's entries, links not followed; null when it is not there. Throws on any other failure. */
  list(path: string): KitPathEntry[] | null
}

const errorCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code
const notFound = (error: unknown): boolean => errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR'

export const nodeKitPathFs: KitPathFs = {
  lstat(path) {
    let stat: Stats
    try {
      stat = lstatSync(path)
    } catch (error) {
      if (notFound(error)) return null
      throw error
    }
    // A Windows junction reads as a symbolic link here.
    return { dir: stat.isDirectory(), link: stat.isSymbolicLink(), links: stat.nlink }
  },
  realpath: path => realpathSync.native(path),
  list(path) {
    let entries: Dirent[]
    try {
      entries = readdirSync(path, { withFileTypes: true })
    } catch (error) {
      if (notFound(error)) return null
      throw error
    }
    return entries.map(entry => ({ name: entry.name, dir: entry.isDirectory(), link: entry.isSymbolicLink() }))
  },
}

export interface KitWriteScope {
  /** The folder the paths below are relative to (the workspace, or the `init` target). */
  base: string
  /** Folders the call writes into, parents first, relative to `base` with `/`. */
  folders: string[]
  /** The ones of `folders` whose entries the kit replaces or appends to: no entry may be a link. */
  listed: string[]
  /** Folders walked in full (every folder and file below). */
  trees: string[]
  /** Single files the kit appends to or copies over. */
  files: string[]
  /** Set when the call would write outside `base` whatever is on disk: what is wrong (the check refuses with it). */
  outside?: string
}

const AIDLC = 'aidlc'
/** Under a walked tree, never entered: the run store holds agent work trees and is not written by a tree call. */
const TREE_SKIP = new Set(['.runs'])
/** Root files `init` and `upgrade --apply` append to or write. */
const ROOT_FILES = ['.gitignore', 'AI_AGENT.md']

/**
 * The places a kit call writes (kit sources: `log.py`, `commands/review/cli.py` approve,
 * `orchestration/ledger.py`, `commands/migrate.py`, `commands/upgrade.py`, `commands/init_cmd.py`).
 * null for a call that writes nothing (every read-only call, and the dry runs). `reviews` is the
 * review-record folder of the workspace's config (`[paths].reviews`: absolute, or relative to the
 * workspace; absent or '' for the kit's default `aidlc/reviews`).
 */
export function kitWriteScope(call: KitCall, workspace: string, reviews?: string, platform: string = process.platform): KitWriteScope | null {
  const scope = (base: string, part: Partial<Omit<KitWriteScope, 'base'>>): KitWriteScope =>
    ({ base: resolve(base), folders: part.folders ?? [AIDLC], listed: part.listed ?? [], trees: part.trees ?? [], files: part.files ?? [] })
  switch (call.kind) {
    case 'log': {
      const prompt = `${AIDLC}/prompt`
      const stores = [prompt, `${prompt}/responses`, `${prompt}/sessions`]
      return scope(workspace, { folders: [AIDLC, ...stores], listed: stores })
    }
    case 'review-approve': {
      const base = resolve(workspace)
      const folder = reviews === undefined || reviews.trim() === '' ? join(base, AIDLC, 'reviews') : resolve(base, reviews)
      if (!isInsideFolder(folder, base, platform)) {
        return { ...scope(workspace, {}), outside: 'the reviews folder set in aidlc/aidlc.config.toml ([paths].reviews) is outside this workspace' }
      }
      // Every folder from the workspace root down to the records, then the records themselves.
      const parts = resolve(folder).slice(base.replace(/[\\/]+$/u, '').length).split(/[\\/]+/u).filter(part => part !== '')
      const chain = parts.map((_, index) => parts.slice(0, index + 1).join('/'))
      const folders = chain.includes(AIDLC) ? chain : [AIDLC, ...chain]
      return scope(workspace, { folders, listed: [parts.length === 0 ? '.' : parts.join('/')] })
    }
    case 'run-approve':
    case 'run-answer': {
      const store = `${AIDLC}/.runs`
      return scope(workspace, { folders: [AIDLC, store, `${store}/${call.run}`], listed: [`${store}/${call.run}`] })
    }
    case 'migrate':
      return scope(workspace, { listed: [AIDLC] })
    case 'upgrade':
      return call.apply === true ? scope(workspace, { trees: [AIDLC], files: ROOT_FILES }) : null
    case 'init':
      return call.dryRun === true ? null : scope(call.target, { trees: [AIDLC], files: ROOT_FILES })
    default:
      return null
  }
}

export interface KitWriteCheckOptions {
  fs?: KitPathFs
  platform?: string
  /** Overrides `KIT_WRITE_CHECK_MAX_ENTRIES` (tests). */
  maxEntries?: number
}

/**
 * null when every place of the scope is a real folder or file inside its base; else the reason the
 * pane shows. Nothing is changed on disk.
 */
export function checkKitWritePaths(scope: KitWriteScope, options: KitWriteCheckOptions = {}): Reason | null {
  const fs = options.fs ?? nodeKitPathFs
  const platform = options.platform ?? process.platform
  const maxEntries = options.maxEntries ?? KIT_WRITE_CHECK_MAX_ENTRIES
  const fold = (path: string) => platform === 'win32' ? path.toLowerCase() : path
  const at = (rel: string) => join(scope.base, ...rel.split('/'))
  const show = (path: string) => {
    const rel = relative(scope.base, path)
    return rel === '' ? path : rel.split(sep).join('/')
  }
  const refuse = (what: string): Reason => ({
    code: 'kit-path-unsafe',
    message: `The kit was not started: ${what}, so the kit would write outside this workspace. Replace it with a real folder or file inside the workspace (or delete it), then try again.`,
  })
  const unchecked = (what: string): Reason => ({
    code: 'kit-path-unsafe',
    message: `The kit was not started: Cortex could not check where the kit would write (${what}). Fix that, then try again.`,
  })

  if (scope.outside !== undefined) {
    return { code: 'kit-path-unsafe', message: `The kit was not started: ${scope.outside}, so the kit would write outside this workspace. Set it to a folder inside the workspace, then try again.` }
  }
  try {
    if (fs.lstat(scope.base) === null) return null
    const baseReal = fold(fs.realpath(scope.base))
    const inside = (path: string): boolean => {
      const real = fold(fs.realpath(path))
      return real === baseReal || real.startsWith(baseReal.endsWith(sep) ? baseReal : baseReal + sep)
    }
    /** A folder the kit writes into: null when it is a real folder inside the base, undefined when absent. */
    const folderProblem = (path: string): Reason | null | undefined => {
      const stat = fs.lstat(path)
      if (stat === null) return undefined
      if (stat.link) return refuse(`${show(path)} is a link to another place`)
      if (!stat.dir) return undefined
      return inside(path) ? null : refuse(`${show(path)} leads to a folder outside the workspace`)
    }
    /** A regular file with more than one name: writing it writes the other file too. */
    const hardLinked = (path: string): boolean => {
      const stat = fs.lstat(path)
      return stat !== null && !stat.dir && !stat.link && (stat.links ?? 1) > 1
    }
    let seen = 0
    const entriesProblem = (folder: string, deep: boolean, top: boolean): Reason | null => {
      const entries = fs.list(folder)
      if (entries === null) return null
      for (const entry of entries) {
        seen += 1
        if (seen > maxEntries) return unchecked(`${show(folder)} holds more than ${String(maxEntries)} files and folders`)
        const path = join(folder, entry.name)
        if (entry.link) return refuse(`${show(path)} is a link to another place`)
        if (!entry.dir && hardLinked(path)) return refuse(`${show(path)} is a hard link to another file`)
        if (!deep || !entry.dir || (top && TREE_SKIP.has(fold(entry.name)))) continue
        if (!inside(path)) return refuse(`${show(path)} leads to a folder outside the workspace`)
        const below = entriesProblem(path, true, false)
        if (below !== null) return below
      }
      return null
    }

    const present = new Set<string>()
    for (const rel of scope.folders) {
      const problem = folderProblem(at(rel))
      if (problem === undefined) continue
      if (problem !== null) return problem
      present.add(rel)
    }
    for (const rel of scope.listed) {
      // '.' is the base itself (review records kept in the workspace root).
      if (rel !== '.' && !present.has(rel)) continue
      const problem = entriesProblem(at(rel), false, false)
      if (problem !== null) return problem
    }
    for (const rel of scope.trees) {
      const root = folderProblem(at(rel))
      if (root === undefined) continue
      if (root !== null) return root
      const problem = entriesProblem(at(rel), true, true)
      if (problem !== null) return problem
    }
    for (const rel of scope.files) {
      if (fs.lstat(at(rel))?.link === true) return refuse(`${show(at(rel))} is a link to another place`)
      if (hardLinked(at(rel))) return refuse(`${show(at(rel))} is a hard link to another file`)
    }
    return null
  } catch (error) {
    return unchecked(error instanceof Error ? error.message : String(error))
  }
}
