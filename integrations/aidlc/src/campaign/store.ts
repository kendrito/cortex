/**
 * The campaign folder on disk (B.5): `.cortex/aidlc/campaigns/<id>/` with `campaign.json`,
 * `units.jsonl`, `evidence/<unit>.json`, `summary.json`, `junit/<module>.xml`, `index/` and
 * `report.md`. Every whole-file write is write-temp-then-rename, so a crash between the two leaves
 * the previous file intact and a stray temp file that the next `open` deletes. The ledger is
 * appended line by line; a torn last line (a crash mid-append) is skipped by the fold, and the
 * next append starts on a fresh line. The folder carries its own ignore file: everything is
 * ignored except `summary.json` and `report.md`. Every path stays inside the workspace.
 *
 * Inside means on the disk, not only in the path text (R4-2): the store runs in an unconfined host
 * process, and a confined agent process can replace `.cortex`, `.cortex/aidlc/campaigns`, the
 * campaign folder or one of its sub-folders with a symbolic link or a directory junction (neither
 * needs a privilege). So `open()` and every write, append and temp-file removal first walk the path
 * from the workspace root without following links (`folderProblem`): each folder on the way must be
 * a real folder, and the real path of the folder must lie inside the real workspace path. A link on the way is refused with `UnsafeFolderError` before anything is created,
 * written or removed. A temp file is always created new (`FsLike.writeNew`, exclusive create): a
 * name that is taken, by a stale file or a planted link, is skipped, never removed and never
 * written through (H4-4). The ledger that is itself a link is never appended through.
 * Not covered: hard links to a file (making one needs access to the outside file already) and
 * reads (a linked campaign folder is refused at `open()`; what a read returns is validated by its
 * reader). The check and the write are two steps: closing that window needs handle-relative file
 * calls the runtime does not offer.
 */

import { appendFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { LedgerEvent } from './ledger.js'
import { safeName } from './util.js'

export type PathKind = 'dir' | 'file' | 'link' | 'other'

export interface FsLike {
  readFile(path: string): Promise<string>
  writeFile(path: string, data: string): Promise<void>
  /**
   * Create `path` and write it; fail with code `EEXIST` when anything already sits there (a file,
   * a folder, a link, a link to nothing), in one step, so a link planted at the name is never
   * followed. Every temp file is written with it (`writeTemp`). A port without links (an
   * in-memory one) may leave it out; `writeFile` is used then.
   */
  writeNew?(path: string, data: string): Promise<void>
  appendFile(path: string, data: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  mkdir(path: string): Promise<void>
  readdir(path: string): Promise<string[]>
  rm(path: string): Promise<void>
  /**
   * What sits at `path` itself, links NOT followed (a directory junction counts as a link); null
   * when nothing is there. A port without links (an in-memory one) leaves it out, and the link
   * checks are then skipped.
   */
  kind?(path: string): Promise<PathKind | null>
  /** The real path, every link resolved. Optional like `kind`. */
  realpath?(path: string): Promise<string>
}

export const nodeFs: FsLike = {
  readFile: path => readFile(path, 'utf8'),
  writeFile: (path, data) => writeFile(path, data, 'utf8'),
  writeNew: (path, data) => writeFile(path, data, { encoding: 'utf8', flag: 'wx' }),
  appendFile: (path, data) => appendFile(path, data, 'utf8'),
  rename: (from, to) => rename(from, to),
  mkdir: async path => { await mkdir(path, { recursive: true }) },
  readdir: path => readdir(path),
  rm: path => rm(path, { force: true }),
  kind: async path => {
    try {
      const info = await lstat(path)
      return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'other'
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      throw error
    }
  },
  realpath: path => realpath(path),
}

const TEMP = /\.tmp-\d+-\d+$/u
let tempCounter = 0
const SUBDIRS = ['evidence', 'junit', 'index'] as const

/** `<workspace>/.cortex/aidlc/campaigns/<id>` */
export function campaignDir(workspace: string, id: string): string {
  return join(workspace, '.cortex', 'aidlc', 'campaigns', safeName(id))
}
/** Workspace-local tool caches (B.4): `<workspace>/.cortex/aidlc/cache/<tool>` */
export function cacheDir(workspace: string, tool: string): string {
  return join(workspace, '.cortex', 'aidlc', 'cache', safeName(tool))
}

export const CACHE_IGNORE = '# Workspace-local tool caches (registries, build caches): never version-controlled\n*\n'

/** True when `path` is inside `root` (both resolved). Path text only: see `folderProblem` for the disk. */
export function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/u.test(rel))
}

/** Thrown when a folder the store would write into is a link, is not a folder, or resolves outside the workspace. */
export class UnsafeFolderError extends Error {
  readonly code = 'UNSAFE_FOLDER'
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeFolderError'
  }
}

/**
 * Why `folder` is not a real folder inside the real `root`, or null when it is (or when the port has
 * no links). Walks from `root` down without following links and stops at the first name that does
 * not exist yet: nothing can be followed below it, and the caller checks again after creating it.
 * The message names the first offending path relative to the root, with forward slashes.
 */
export async function folderProblem(fs: FsLike, root: string, folder: string): Promise<string | null> {
  const base = resolve(root)
  if (!inside(base, folder)) return 'it is outside the workspace'
  if (!fs.kind) return null
  const rel = relative(base, resolve(folder))
  let current = base
  let shown = '.'
  for (const part of rel.split(sep)) {
    if (part === '') continue
    current = join(current, part)
    shown = shown === '.' ? part : `${shown}/${part}`
    const kind = await fs.kind(current)
    if (kind === null) return null
    if (kind === 'link') return `"${shown}" is a link, not a folder of the workspace`
    if (kind !== 'dir') return `"${shown}" is not a folder`
  }
  if (!fs.realpath) return null
  try {
    const realRoot = await fs.realpath(base)
    const real = await fs.realpath(current)
    return inside(realRoot, real) ? null : `"${shown}" leads to a place outside the workspace`
  } catch {
    return `"${shown}" could not be resolved`
  }
}

/** Throw `UnsafeFolderError` unless `folder` is a real folder inside the real `root` (see `folderProblem`). */
export async function requireRealFolder(fs: FsLike, root: string, folder: string, what = 'the folder'): Promise<void> {
  const problem = await folderProblem(fs, root, folder)
  if (problem !== null) throw new UnsafeFolderError(`Refused to use ${what}: ${problem}. Nothing was written there. Remove the link and start again.`)
}

/** How many taken temp names `writeTemp` steps over before it gives up. */
const TEMP_TRIES = 8

/**
 * Write `text` to a new temp file beside `target` (`<target>.tmp-<pid>-<n>`) and return its
 * path; the caller renames it over `target`. The file is created exclusively (`FsLike.writeNew`),
 * so nothing is ever written through what already sits at a temp name: a taken name (a stale temp
 * file, or a link planted there) is left alone and the next name is tried, and after
 * `TEMP_TRIES` taken names the write fails with the last error. One extra look after the create
 * covers a platform whose exclusive create follows a link that points at nothing: a temp name that
 * is not a plain file then is removed (the link itself) and the write refused.
 * Shared by the store and by the host's workspace writes (`src/host/campaign/files.ts`).
 */
export async function writeTemp(fs: FsLike, target: string, text: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const temp = `${target}.tmp-${process.pid}-${++tempCounter}`
    if (!fs.writeNew) {
      await fs.writeFile(temp, text)
      return temp
    }
    try {
      await fs.writeNew(temp, text)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'EEXIST' || attempt >= TEMP_TRIES) throw error
      continue
    }
    const kind = (await fs.kind?.(temp)) ?? 'file'
    if (kind !== 'file') {
      try { await fs.rm(temp) } catch { /* left where it is: never written again */ }
      throw new UnsafeFolderError(`Refused to write "${basename(target)}": its temporary file was replaced by a link. Nothing was written to the file itself. Remove the link and start again.`)
    }
    return temp
  }
}

/**
 * Keep the cache folder out of version control (B.4): `<workspace>/.cortex/aidlc/cache/.gitignore`
 * holding `*`, written temp-then-rename. The host calls it before the first build of a campaign.
 * Returns true when the file was written (absent or different), false when it was already right.
 * Throws `UnsafeFolderError` when `.cortex`, `.cortex/aidlc` or the cache folder is a link.
 */
export async function ensureCacheIgnore(workspace: string, fs: FsLike = nodeFs): Promise<boolean> {
  const dir = join(workspace, '.cortex', 'aidlc', 'cache')
  const target = join(dir, '.gitignore')
  await requireRealFolder(fs, workspace, dir, 'the tool cache folder')
  let current: string | null = null
  try { current = await fs.readFile(target) } catch { current = null }
  if (current === CACHE_IGNORE && ((await fs.kind?.(target)) ?? 'file') === 'file') return false
  await fs.mkdir(dir)
  await requireRealFolder(fs, workspace, dir, 'the tool cache folder')
  const temp = await writeTemp(fs, target, CACHE_IGNORE)
  try {
    await fs.rename(temp, target)
  } catch (error) {
    try { await fs.rm(temp) } catch { /* left: the next call writes a new temp name */ }
    throw error
  }
  return true
}

/** The workspace of a campaign folder: four levels up for `<workspace>/.cortex/aidlc/campaigns/<id>`, else its parent. */
function workspaceOf(dir: string): string {
  const full = resolve(dir)
  const up = resolve(full, '..', '..', '..', '..')
  const tail = relative(up, dirname(full)).split(sep).join('/').toLowerCase()
  return tail === '.cortex/aidlc/campaigns' && basename(full) !== '' ? up : dirname(full)
}

export class CampaignStore {
  private ledgerEndsClean: boolean | null = null
  /** The workspace root every folder of the campaign must really be inside. */
  readonly workspace: string

  constructor(readonly dir: string, private readonly fs: FsLike = nodeFs, workspace?: string) {
    this.workspace = workspace ?? workspaceOf(dir)
  }

  /** Throws `UnsafeFolderError` unless the folder that holds `full` is a real folder inside the real workspace. */
  private async guard(full: string): Promise<void> {
    await requireRealFolder(this.fs, this.workspace, dirname(full), 'the campaign folder')
  }

  /**
   * Create the folder layout and its ignore file; delete temp files left by a crash. Each folder is
   * checked before it is created and again after (a recursive create would follow a link on the
   * way), so with a link at `.cortex`, at `campaigns`, at the campaign folder or at a sub-folder
   * nothing is created, written or removed behind it and the call throws `UnsafeFolderError`.
   */
  async open(): Promise<{ removedTemps: number }> {
    const folders = [this.dir, ...SUBDIRS.map(sub => join(this.dir, sub))]
    for (const folder of folders) {
      await requireRealFolder(this.fs, this.workspace, folder, 'the campaign folder')
      await this.fs.mkdir(folder)
      await requireRealFolder(this.fs, this.workspace, folder, 'the campaign folder')
    }
    let removed = 0
    for (const folder of folders) {
      let names: string[] = []
      try { names = await this.fs.readdir(folder) } catch { names = [] }
      for (const name of names) if (TEMP.test(name)) { await this.fs.rm(join(folder, name)); removed++ }
    }
    const ignore = '# Campaign ledger: kept out of version control except the summary and the report\n*\n!.gitignore\n!summary.json\n!report.md\n'
    if ((await this.readText('.gitignore')) !== ignore) await this.writeText('.gitignore', ignore)
    return { removedTemps: removed }
  }

  private path(rel: string): string {
    const full = join(this.dir, rel)
    if (!inside(this.dir, full)) throw new Error(`path escapes the campaign folder: ${rel}`)
    return full
  }

  /** Write a whole file atomically: temp file, then rename over the old one. */
  async writeText(rel: string, text: string): Promise<void> {
    const target = this.path(rel)
    await this.guard(target)
    const temp = await writeTemp(this.fs, target, text)
    try {
      await this.fs.rename(temp, target)
    } catch (error) {
      try { await this.fs.rm(temp) } catch { /* the next open removes it */ }
      throw error
    }
  }

  async readText(rel: string): Promise<string | null> {
    try { return await this.fs.readFile(this.path(rel)) } catch { return null }
  }

  async writeJson(rel: string, value: unknown): Promise<void> {
    await this.writeText(rel, `${JSON.stringify(value, null, 2)}\n`)
  }

  async readJson<T>(rel: string): Promise<T | null> {
    const text = await this.readText(rel)
    if (text === null) return null
    try { return JSON.parse(text) as T } catch { return null }
  }

  /** Append ledger events, one JSON line each; a torn last line is closed off first. */
  async append(events: readonly LedgerEvent[]): Promise<void> {
    if (events.length === 0) return
    const ledger = this.path('units.jsonl')
    await this.guard(ledger)
    const kind = (await this.fs.kind?.(ledger)) ?? null
    if (kind !== null && kind !== 'file') throw new UnsafeFolderError('Refused to append to the campaign ledger: "units.jsonl" is not a plain file. Nothing was written there. Remove it and start again.')
    if (this.ledgerEndsClean === null) {
      const current = await this.readText('units.jsonl')
      this.ledgerEndsClean = current === null || current.length === 0 || current.endsWith('\n')
    }
    const lines = events.map(e => JSON.stringify(e)).join('\n')
    await this.fs.appendFile(ledger, `${this.ledgerEndsClean ? '' : '\n'}${lines}\n`)
    this.ledgerEndsClean = true
  }

  async readLedger(): Promise<string> {
    return (await this.readText('units.jsonl')) ?? ''
  }

  /** `evidence/<unit>.json`, file-name safe. */
  static evidenceRef(unit: string): string {
    return `evidence/${safeName(unit)}.json`
  }

  async writeEvidence(unit: string, record: unknown): Promise<string> {
    const ref = CampaignStore.evidenceRef(unit)
    await this.writeJson(ref, record)
    return ref
  }

  async readEvidence<T>(unit: string): Promise<T | null> {
    const ref = CampaignStore.evidenceRef(unit)
    return this.readJson<T>(ref)
  }
}
