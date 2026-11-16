/**
 * Finds the kit a workspace runs (MASTER-PLAN A.6 "Lookup order at run time"; replaces the legacy
 * `locateKit` in core.ts at wave 7):
 *   1. the `kitPath` setting, 2. `AIDLC_KIT`, 3. the bundled kit (found from this module's own
 *   location, in the checkout layout `<cortex>/integrations/aidlc/lib` and the packed layout
 *   `cortex/node_modules/@cortex/aidlc/lib`), 4. the old well-known folders (`<cortex>/../aidlc`,
 *   `CORTEX_HOME/aidlc`, `~/aidlc`), reached only when the bundled copy is missing or its version
 *   cannot be read.
 * A configured path (1 or 2) is final: when it is wrong the answer says why instead of quietly
 * using another kit. A kit inside the session workspace, or inside a folder outside it that its
 * agents may write (`writableRoots`), is refused, so a repository can never
 * swap in its own CLI; when the workspace holds the Cortex checkout itself (and so the bundled
 * kit), the reason names the setting. Any `app.asar` path segment becomes `app.asar.unpacked`
 * before a path is used, because Python cannot read inside the archive.
 * Pure apart from the injected file checks; no process is started here.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Reason } from '../contract/index.js'
import { cortexHome, cortexHomeConfigured } from './home.js'

export interface KitFs {
  exists(path: string): boolean
  /** File text, or null when it cannot be read. */
  readText(path: string): string | null
  /**
   * The entry names of a folder, or null when the path is not a readable folder. Optional: it only
   * sharpens the "no kit here" message (empty folder, a file instead of a folder).
   */
  list?(path: string): string[] | null
}

export const nodeKitFs: KitFs = {
  exists: path => existsSync(path),
  readText: path => {
    try { return readFileSync(path, 'utf8') } catch { return null }
  },
  list: path => {
    try { return readdirSync(path) } catch { return null }
  },
}

export type KitSource = 'setting' | 'env' | 'bundled' | 'legacy'

export interface KitFound {
  ok: true
  root: string                 // the kit root: the folder holding aidlc/cli
  cli: string                  // <root>/aidlc/cli, the path Python runs
  source: KitSource
  version: string | null       // aidlc/cli/__init__.py __version__
  warning: Reason | null       // set when a legacy folder stands in for the bundled kit
}

export interface KitMissing {
  ok: false
  source: 'setting' | 'env' | 'bundled' | 'none'
  reason: Reason
  tried: string[]
}

export type KitLocation = KitFound | KitMissing

export interface LocateOptions {
  /** The `kitPath` setting ('' when unset). */
  setting?: string
  /** Process environment: `AIDLC_KIT` and `CORTEX_HOME` are read. */
  env?: Record<string, string | undefined>
  /** The session workspace; a kit inside it is refused. */
  workspace?: string
  /**
   * The folders outside the workspace its agent processes may write (the session's extra writable
   * folders). A kit inside one is refused like a kit inside the workspace: agents can rewrite it.
   */
  writableRoots?: readonly string[]
  /** URL (or path) of the running module; defaults to this module's own URL. */
  moduleUrl?: string
  /** The user's home folder; defaults to os.homedir(). */
  home?: string
  fs?: KitFs
  /** Path comparison is case-insensitive on win32. Defaults to process.platform. */
  platform?: string
}

/** `aidlc/cli/__main__.py` plus the three markers the kit itself checks before it accepts a root. */
export const KIT_MARKERS: readonly string[] = [
  'aidlc/cli/__main__.py',
  'aidlc/aidlc.config.toml',
  'aidlc/templates',
  'aidlc/adapters',
]

const SETTING_HINT = 'set "Kit folder" (kitPath) on the AIDLC card in Plugins'
const SETTING_SOURCE = 'set in the "Kit folder" setting'

/** Replaces every `app.asar` path segment with `app.asar.unpacked` (already unpacked segments stay). */
export function unpackedPath(path: string): string {
  return path.replace(/(^|[\\/])app\.asar(?=[\\/]|$)/gu, '$1app.asar.unpacked')
}

export function hasKitMarkers(root: string, fs: KitFs = nodeKitFs): boolean {
  return KIT_MARKERS.every(marker => fs.exists(join(root, ...marker.split('/'))))
}

/** The kit markers not found under `root`, in KIT_MARKERS order. */
export function missingKitMarkers(root: string, fs: KitFs = nodeKitFs): string[] {
  return KIT_MARKERS.filter(marker => !fs.exists(join(root, ...marker.split('/'))))
}

/** "a", "a and b", "a, b and c". */
function joinList(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * Why a configured folder is not a kit, as the tail of one sentence (no capital, no full stop):
 * the folder does not exist, is a file, is empty, is the inner `aidlc` folder of a kit (so its parent
 * is the root), has no `aidlc` folder, or exactly which marker paths are missing.
 */
export function whyNoKit(root: string, fs: KitFs = nodeKitFs): string {
  if (!fs.exists(root)) return 'the folder does not exist'
  const entries = fs.list === undefined ? undefined : fs.list(root)
  if (entries === null) return 'it is a file or a folder that cannot be read'
  if (entries !== undefined && entries.length === 0) return 'the folder is empty'
  const innerMarkers = KIT_MARKERS.map(marker => marker.replace(/^aidlc\//u, ''))
  if (basename(root).toLowerCase() === 'aidlc' && innerMarkers.every(marker => fs.exists(join(root, ...marker.split('/'))))) {
    return `this is the inner aidlc folder of a kit; choose its parent, ${dirname(root)}`
  }
  if (!fs.exists(join(root, 'aidlc'))) return 'it has no aidlc folder'
  return `missing ${joinList(missingKitMarkers(root, fs))}`
}

/** The kit's version from `aidlc/cli/__init__.py`, read as text (no spawn); null when unreadable. */
export function readKitVersion(root: string, fs: KitFs = nodeKitFs): string | null {
  const text = fs.readText(join(root, 'aidlc', 'cli', '__init__.py'))
  const match = text === null ? null : /^__version__\s*=\s*["']([^"'\r\n]{1,40})["']/mu.exec(text)
  return match?.[1] ?? null
}

/**
 * True when `child` is `parent` or lies below it. The comparison is done on the strings themselves
 * (not with the host's `path.relative`, which ignores case on a Windows host whatever `platform`
 * says): both paths resolved, lower-cased only for `win32`, a trailing separator dropped, then equal
 * or a prefix ending at a separator.
 */
export function isInsideFolder(child: string, parent: string, platform: string = process.platform): boolean {
  const trailing = sep === '\\' ? /[\\/]+$/u : /\/+$/u
  const fold = (path: string) => {
    const full = resolve(path).replace(trailing, '')
    return platform === 'win32' ? full.toLowerCase() : full
  }
  const c = fold(child)
  const p = fold(parent)
  return c === p || c.startsWith(p + sep)
}

function moduleDir(moduleUrl: string): string {
  return dirname(moduleUrl.startsWith('file:') ? fileURLToPath(moduleUrl) : moduleUrl)
}

/**
 * The bundled kit next to the running module: the nearest `kit/` folder holding the kit markers,
 * looking in the module's folder and up to four folders above it (`lib/host.js` -> `../kit` in both
 * shipped layouts; the test build sits deeper). Null when there is none.
 */
export function bundledKitRoot(moduleUrl: string, fs: KitFs = nodeKitFs): string | null {
  let dir = unpackedPath(moduleDir(moduleUrl))
  for (let level = 0; level <= 4; level++) {
    const candidate = join(dir, 'kit')
    if (hasKitMarkers(candidate, fs)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * The old well-known kit folders: an `aidlc` clone beside the Cortex checkout (only in the checkout
 * layout, where an `integrations` folder sits above the module), `CORTEX_HOME/aidlc`, `~/aidlc`.
 */
export function legacyKitFolders(moduleUrl: string, env: Record<string, string | undefined>, home: string): string[] {
  const folders: string[] = []
  let dir = moduleDir(moduleUrl)
  for (let level = 0; level <= 4; level++) {
    if (basename(dir) === 'integrations') {
      folders.push(join(dirname(dirname(dir)), 'aidlc'))
      break
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  // Only a Cortex home the person moved counts as an old kit folder; the same resolution as the
  // review key and the saved host facts (home.ts).
  if (cortexHomeConfigured(env)) folders.push(join(cortexHome(env, home), 'aidlc'))
  if (home !== '') folders.push(join(home, 'aidlc'))
  return folders.map(folder => unpackedPath(resolve(folder)))
}

function found(root: string, source: KitSource, version: string | null, warning: Reason | null): KitFound {
  return { ok: true, root, cli: join(root, 'aidlc', 'cli'), source, version, warning }
}

/** Resolves the kit for one call. See the module comment for the order and the refusals. */
export function locateKit(options: LocateOptions = {}): KitLocation {
  const fs = options.fs ?? nodeKitFs
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const workspace = options.workspace === undefined || options.workspace === '' ? undefined : resolve(options.workspace)
  const moduleUrl = options.moduleUrl ?? import.meta.url
  const writable = (options.writableRoots ?? []).filter(folder => typeof folder === 'string' && folder.trim() !== '').map(folder => resolve(folder))
  const inWorkspace = (root: string) => workspace !== undefined && isInsideFolder(root, workspace, platform)
  const inWritable = (root: string) => writable.some(folder => isInsideFolder(root, folder, platform))
  const inside = (root: string) => inWorkspace(root) || inWritable(root)

  const setting = (options.setting ?? '').trim()
  const fromEnv = (env.AIDLC_KIT ?? '').trim()
  const configured = setting !== '' ? { path: setting, source: 'setting' as const } : fromEnv !== '' ? { path: fromEnv, source: 'env' as const } : null
  if (configured !== null) {
    const setBy = configured.source === 'setting' ? SETTING_SOURCE : 'set by AIDLC_KIT'
    if (!isAbsolute(configured.path)) {
      const subject = configured.source === 'setting' ? 'The "Kit folder" setting' : 'AIDLC_KIT'
      return { ok: false, source: configured.source, tried: [configured.path], reason: { code: 'kit-path-relative', message: `${subject} must be an absolute path, not ${configured.path}.` } }
    }
    const root = unpackedPath(resolve(configured.path))
    if (!hasKitMarkers(root, fs)) {
      return { ok: false, source: configured.source, tried: [root], reason: { code: 'kit-missing', message: `No AIDLC kit at ${root} (${setBy}): ${whyNoKit(root, fs)}.` } }
    }
    if (inside(root)) {
      const message = inWorkspace(root)
        ? `The AIDLC kit at ${root} is inside this workspace. Cortex runs only a kit outside the repository it judges.`
        : `The AIDLC kit at ${root} (${setBy}) is inside a folder the agents of this workspace may write. Cortex runs only a kit its agents cannot change: choose a kit folder outside the extra writable folders of this session.`
      return { ok: false, source: configured.source, tried: [root], reason: { code: 'kit-inside-workspace', message } }
    }
    return found(root, configured.source, readKitVersion(root, fs), null)
  }

  const tried: string[] = []
  let warning: Reason | null = null
  const bundled = bundledKitRoot(moduleUrl, fs)
  if (bundled !== null) {
    tried.push(bundled)
    if (inside(bundled)) {
      return {
        ok: false, source: 'bundled', tried,
        reason: {
          code: 'kit-inside-workspace',
          message: inWorkspace(bundled)
            ? `This workspace contains the Cortex installation and its bundled AIDLC kit (${bundled}). Cortex does not run a kit from inside the workspace it judges: ${SETTING_HINT} to a kit copy outside this folder.`
            : `The bundled AIDLC kit (${bundled}) is inside a folder the agents of this workspace may write. Cortex does not run a kit its agents can change: remove the Cortex installation folder from the extra writable folders of this session, or ${SETTING_HINT} to a kit copy outside them.`,
        },
      }
    }
    const version = readKitVersion(bundled, fs)
    if (version !== null) return found(bundled, 'bundled', version, null)
    warning = { code: 'kit-bundled-unreadable', message: `The bundled AIDLC kit at ${bundled} has no readable version; a kit from a well-known folder is used instead.` }
  } else {
    warning = { code: 'kit-bundled-missing', message: 'The bundled AIDLC kit is missing from this installation; a kit from a well-known folder is used instead.' }
  }

  for (const folder of legacyKitFolders(moduleUrl, env, options.home ?? homedir())) {
    tried.push(folder)
    if (!hasKitMarkers(folder, fs) || inside(folder)) continue
    return found(folder, 'legacy', readKitVersion(folder, fs), warning)
  }
  return {
    ok: false, source: 'none', tried,
    reason: bundled === null
      ? { code: 'kit-not-found', message: `No AIDLC kit was found: the bundled kit is missing from this installation. Reinstall Cortex or ${SETTING_HINT}.` }
      : { code: 'kit-not-found', message: `The bundled AIDLC kit at ${bundled} is damaged (its version cannot be read) and no other kit was found. Reinstall Cortex or ${SETTING_HINT}.` },
  }
}

/**
 * The snapshot's `kit.source` (contract values) for a lookup result. The contract has no value for
 * a legacy folder, so it reports `bundled` (the kit Cortex looks for there) and keeps the warning
 * that says which folder stands in.
 */
export function snapshotKitSource(location: KitLocation): { source: 'setting' | 'env' | 'bundled' | 'none'; warning: Reason | null } {
  if (!location.ok) return { source: location.source, warning: location.reason }
  if (location.source === 'legacy') return { source: 'bundled', warning: location.warning }
  return { source: location.source, warning: location.warning }
}
