/**
 * What the campaign host reads from and writes to disk, behind one port so the suites run on an
 * in-memory file system. Reads: the workspace path list (git or a bounded walk, plus the
 * `node_modules/<pkg>/package.json` entries a listing usually skips, A07 request 7d) and source
 * texts (capped). Writes: only through the campaign store (`.cortex/aidlc/campaigns/<id>/`), the
 * cache ignore file (`.cortex/aidlc/cache/.gitignore`), the skeleton stubs and scaffold files
 * inside the target root, and the adapter's test tree under the workspace cache (`copyInside`,
 * `removeInside`), each checked to stay inside the workspace (#7415: no write path outside it).
 */

import { constants, copyFile, lstat, open, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FsLike } from '../../campaign/index.js'
import { nodeFs, writeTemp } from '../../campaign/index.js'
import { listWorkspacePaths } from '../../detect/scan.js'
import { errorCode } from './ports.js'
import { insideWorkspace } from './roles.js'

/** Largest source file read for the index; a larger one is skipped and counted. */
export const MAX_SOURCE_BYTES = 1024 * 1024
export const MAX_PATHS = 50_000

export interface CampaignFiles {
  /** The file system the store and the stub writer use (every write goes through `writeInside`). */
  readonly fs: FsLike
  /** Workspace-relative paths, forward slashes. */
  list(workspace: string): Promise<string[]>
  /**
   * The same list with whether it is the whole workspace: `truncated` when the listing stopped at
   * `MAX_PATHS` or at its time limit (the oracle then cannot tell an added test file from one the
   * listing never reached). A port without it lists everything.
   */
  listed?(workspace: string): Promise<{ paths: string[]; truncated: boolean }>
  /** A file's text, or null when it is missing, unreadable or over `MAX_SOURCE_BYTES`. */
  read(absolute: string): Promise<string | null>
  /** Does a file exist (any size)? */
  exists(absolute: string): Promise<boolean>
  /** Copy one file byte for byte to a path where nothing exists yet (H4-4: an existing entry, a planted link included, is refused; callers go through `copyInside`). */
  copy(from: string, to: string): Promise<void>
  /** Remove a folder and everything in it, if present (callers go through `removeInside`). */
  removeTree(absolute: string): Promise<void>
  /** Size in bytes and modification time of a file, or null when it is missing (a read-only view compares them, R2-8). */
  stat?(absolute: string): Promise<{ size: number; mtimeMs: number } | null>
  /** A file's text from a byte offset to its end, or null when it is missing (new ledger lines only, R2-8). */
  readFrom?(absolute: string, offset: number): Promise<string | null>
  /**
   * Pass 1 R4-2: does no part of `rel` below the workspace root exist as a link (a symbolic link or
   * a Windows junction)? A missing part ends the walk (nothing below it exists yet). A port without
   * it (the in-memory suites) has no links.
   */
  linkFree?(workspace: string, rel: string): Promise<boolean>
}

/**
 * Pass 1 R4-2: the host's own writes, copies, folder creations and removals never pass through a
 * link planted inside the workspace (a confined agent can make one): the path is walked from the
 * workspace root before the operation and again after the folder was made.
 */
async function noLinks(files: CampaignFiles, workspace: string, rel: string, what: string): Promise<void> {
  if (files.linkFree === undefined) return
  if (!await files.linkFree(workspace, rel)) throw new Error(`refused a ${what} through a link inside the workspace: ${rel}`)
}

/** Error codes Windows gives while a scanner, an indexer or a just-ended process still holds a file (H3-5). */
export const BUSY_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])
/** Tries of a busy file operation after the first, and the wait before try n (n from 1): 100 ms, 200 ms, ... */
export const BUSY_RETRIES = 5
export const BUSY_DELAY_MS = 100

/**
 * H3-5: one file operation of the host, tried again while the file is busy. A busy file is the
 * computer's doing, never a unit's failed work, so it is waited out here; what is still busy after
 * the last try is thrown on as it is (the engine counts it for no unit).
 */
export async function retryBusy<T>(job: () => Promise<T>, wait: (ms: number) => Promise<void> = ms => new Promise<void>(resolve => { setTimeout(resolve, ms) })): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await job()
    } catch (error) {
      const code = errorCode(error)
      if (attempt >= BUSY_RETRIES || code === null || !BUSY_CODES.has(code)) throw error
      await wait(BUSY_DELAY_MS * (attempt + 1))
    }
  }
}

/**
 * Write one file inside the workspace, temp-then-rename; refuses any path outside it. H4-4: the
 * temp file has a random name and is created new (`FsLike.writeNew`, exclusive create), so the text
 * is never written through a link a confined agent planted at a name it could guess.
 */
export async function writeInside(files: CampaignFiles, workspace: string, rel: string, text: string): Promise<void> {
  const inside = insideWorkspace(workspace, join(workspace, rel))
  if (inside === null || inside === '') throw new Error(`refused a write outside the workspace: ${rel}`)
  const target = join(workspace, inside)
  const dir = target.replace(/[\\/][^\\/]*$/u, '')
  await noLinks(files, workspace, inside, 'write')
  await files.fs.mkdir(dir)
  await noLinks(files, workspace, inside, 'write')
  // A07's one temp-file create (`writeTemp`: a new name, exclusive create where the port has it).
  const temp = await retryBusy(() => writeTemp(files.fs, target, text))
  try {
    await retryBusy(() => files.fs.rename(temp, target))
  } catch (error) {
    try { await files.fs.rm(temp) } catch { /* the next write replaces it */ }
    throw error
  }
}

/** The workspace-relative form of a path that must lie strictly inside the workspace, or an error. */
function strictlyInside(workspace: string, path: string, what: string): string {
  const inside = insideWorkspace(workspace, path)
  if (inside === null || inside === '') throw new Error(`refused a ${what} outside the workspace: ${path}`)
  return inside
}

/** Copy one workspace file to another place inside the workspace (the adapter's test tree). */
export async function copyInside(files: CampaignFiles, workspace: string, from: string, to: string): Promise<void> {
  const fromRel = strictlyInside(workspace, from, 'copy')
  const toRel = strictlyInside(workspace, to, 'copy')
  const source = join(workspace, fromRel)
  const target = join(workspace, toRel)
  // A link as the source (or on its way) would copy a file from outside the workspace into it.
  await noLinks(files, workspace, fromRel, 'copy')
  await noLinks(files, workspace, toRel, 'copy')
  await files.fs.mkdir(target.replace(/[\\/][^\\/]*$/u, ''))
  await noLinks(files, workspace, toRel, 'copy')
  await retryBusy(() => files.copy(source, target))
}

/** Workspace cache folders the host may remove (`.cortex/aidlc/cache/<tool>` and below). */
const CACHE_TREE = /^\.cortex\/aidlc\/cache\/[^/]+(?:\/.+)?$/u

/**
 * Remove a folder under the workspace cache: the adapter's test tree, rebuilt for every run.
 * Anything else is refused, so a wrong path never deletes a project file.
 */
export async function removeInside(files: CampaignFiles, workspace: string, folder: string): Promise<void> {
  const rel = strictlyInside(workspace, folder, 'removal')
  if (!CACHE_TREE.test(rel)) throw new Error(`refused a removal outside the workspace cache: ${rel}`)
  await noLinks(files, workspace, rel, 'removal')
  await retryBusy(() => files.removeTree(join(workspace, rel)))
}

/**
 * Remove one file inside the workspace (A23 item 34b: the unproven target file of a parked in-place
 * unit), never through a link; a missing file is no error.
 */
export async function removeFileInside(files: CampaignFiles, workspace: string, rel: string): Promise<boolean> {
  const inside = strictlyInside(workspace, join(workspace, rel), 'removal')
  if (!await files.exists(join(workspace, inside))) return false
  await noLinks(files, workspace, inside, 'removal')
  await retryBusy(() => files.fs.rm(join(workspace, inside)))
  return true
}

/** The disk. */
export function nodeCampaignFiles(options: { writableRoots?: (workspace: string) => readonly string[] } = {}): CampaignFiles {
  const files: CampaignFiles = {
    fs: nodeFs,
    async list(workspace) { return (await files.listed!(workspace)).paths },
    async listed(workspace) {
      const listing = await listWorkspacePaths(workspace, { maxPaths: MAX_PATHS, deadline: Date.now() + 5_000, now: Date.now, writableRoots: options.writableRoots?.(workspace) ?? [] })
      const out = listing.paths.map(p => p.replace(/\\/gu, '/'))
      const truncated = listing.truncated === true || out.length >= MAX_PATHS
      // Installed packages (offline evidence for npm projects): `node_modules/<pkg>/package.json`.
      try {
        const modules = join(workspace, 'node_modules')
        for (const name of (await readdir(modules)).slice(0, 2000)) {
          if (name.startsWith('.')) continue
          if (name.startsWith('@')) {
            for (const inner of (await readdir(join(modules, name)).catch(() => [] as string[])).slice(0, 200)) out.push(`node_modules/${name}/${inner}/package.json`)
          } else out.push(`node_modules/${name}/package.json`)
        }
      } catch { /* no node_modules */ }
      return { paths: out, truncated }
    },
    async read(absolute) {
      try {
        const info = await stat(absolute)
        if (!info.isFile() || info.size > MAX_SOURCE_BYTES) return null
        return await readFile(absolute, 'utf8')
      } catch {
        return null
      }
    },
    async exists(absolute) {
      try { return (await stat(absolute)).isFile() } catch { return false }
    },
    // H4-4: never over an existing entry (a link planted after the tree was removed would be written through).
    copy: (from, to) => copyFile(from, to, constants.COPYFILE_EXCL),
    async linkFree(workspace, rel) {
      let at = workspace
      for (const part of rel.split('/')) {
        if (part === '' || part === '.') continue
        at = join(at, part)
        try {
          if ((await lstat(at)).isSymbolicLink()) return false
        } catch (error) {
          // Nothing below a missing part exists yet; any other failure is not proof of no link.
          return (error as { code?: unknown }).code === 'ENOENT'
        }
      }
      return true
    },
    removeTree: absolute => rm(absolute, { recursive: true, force: true, maxRetries: BUSY_RETRIES, retryDelay: BUSY_DELAY_MS }),
    async stat(absolute) {
      try {
        const info = await stat(absolute)
        return info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
      } catch {
        return null
      }
    },
    async readFrom(absolute, offset) {
      let handle: Awaited<ReturnType<typeof open>> | null = null
      try {
        handle = await open(absolute, 'r')
        const size = (await handle.stat()).size
        if (offset >= size) return ''
        const buffer = Buffer.alloc(size - offset)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
        return buffer.subarray(0, bytesRead).toString('utf8')
      } catch {
        return null
      } finally {
        await handle?.close().catch(() => undefined)
      }
    },
  }
  return files
}
