/**
 * Git settings a kit run must never act on (defects/pass-1-r1.md P1-1). The kit's gate checks run
 * plain `git status`, `git diff` and `git show --patch` in the workspace. An agent can write the
 * repository's own git config, and three of its settings make git start a program the agent chose,
 * outside the agent's sandbox, the next time Cortex runs a check:
 *   - `diff.external` (an external diff program for every patch),
 *   - `diff.<driver>.command` / `diff.<driver>.textconv` (a driver named by an attributes line),
 *   - `filter.<driver>.clean` / `.smudge` / `.process` (run by `git status` on changed files).
 * The runner refuses to start the kit while the repository's own config files (the ones inside
 * the agent's reach: `.git/config`, `config.worktree`, and every file they include) define any of
 * them, and checks again after the run (a change during the run voids the result). The same holds
 * for every repository git enters from there: submodule git dirs under `.git/modules/**`, and every
 * nested repository the index lists as a gitlink (`git status` and a worktree `git diff` run
 * `git status` inside each one, where that repository's own config applies), recursively. Which
 * folder is the git dir follows git's own rules (is_git_directory), fail-closed: every folder git
 * might use is read. A driver defined in the person's global or system config is theirs and stays allowed: an attributes line can only
 * pick a driver, never define one. The settings git reads that the environment can override for
 * certain (`core.fsmonitor`, `core.hooksPath`, `core.pager`, `log.showSignature`) are overridden in
 * env.ts instead, so a legitimate repo-local value of those (a watchman hook, husky) is never
 * refused.
 *
 * Round a3-r1 (P1-1 residual): the scan alone is a check before and after, so the runner also pins
 * git to the repository the scan saw (`inspectWorkspaceGit(...).pin` -> `GIT_DIR`, `GIT_WORK_TREE`,
 * `GIT_COMMON_DIR` in env.ts; a folder that never exists when it saw none). git then never looks
 * for a repository itself: a `.git` an agent process creates in the workspace while the kit runs is
 * not read at all. For a workspace that does hold a repository the runner asks the sandbox to hold
 * its git folders before each kit process (`guardRepository`), and refuses when it cannot.
 *
 * Round a3-r2: a gitlink no `.gitmodules` registers counts as in the agent's reach whether or not a
 * git folder lies there now (git enters the folder the moment a `.git` appears, and the sandbox
 * holds registered submodules only). A repository above the workspace is pinned only when its owner
 * is known to be the current user; otherwise it is reported as `unverified` and the runner asks git
 * itself (an explicit `GIT_DIR` would skip git's ownership check, safe.directory).
 *
 * The parser follows git's own config reader (config.c `git_parse_source`, `get_base_var`,
 * `get_value`, `parse_value`), so a spelling git accepts is read the same way here; text git would
 * refuse is refused here too (git would fail every call on it anyway).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Reason } from '../contract/index.js'

/** Config files larger than this are not read (git config files are a few kilobytes). */
export const GIT_CONFIG_MAX_BYTES = 1 << 20
/** Git's own include depth limit. */
export const GIT_INCLUDE_DEPTH = 10

export interface GitConfigItem {
  /** Full name, lower case except the subsection: `diff.external`, `filter.lfs.process`. */
  name: string
  /** null for a bare key without `=` (a boolean true). */
  value: string | null
  line: number
}

export type GitConfigParse = { ok: true; items: GitConfigItem[] } | { ok: false; line: number }

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f'
const isAlpha = (c: string): boolean => /^[A-Za-z]$/u.test(c)
const isKeyChar = (c: string): boolean => /^[A-Za-z0-9-]$/u.test(c)

/** Reads git config text the way git does. */
export function parseGitConfig(source: string): GitConfigParse {
  const text = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).replace(/\r\n/gu, '\n')
  let pos = 0
  let line = 1
  let eof = false
  /** git's get_next_char: the end of the text reads as one more newline, with `eof` set. */
  const next = (): string => {
    if (pos >= text.length) {
      eof = true
      return '\n'
    }
    const c = text[pos] as string
    pos += 1
    if (c === '\n') line += 1
    return c
  }

  const readExtended = (name: string, first: string): string | null => {
    let c = first
    do {
      if (c === '\n') return null
      c = next()
    } while (isSpace(c))
    if (c !== '"') return null
    let sub = ''
    for (;;) {
      let d = next()
      if (d === '\n') return null
      if (d === '"') break
      if (d === '\\') {
        d = next()
        if (d === '\n') return null
      }
      sub += d
    }
    return next() === ']' ? `${name}.${sub}` : null
  }

  const readHeader = (): string | null => {
    let name = ''
    for (;;) {
      const c = next()
      if (eof) return null
      if (c === ']') return name
      if (isSpace(c)) return readExtended(name, c)
      if (!isKeyChar(c) && c !== '.') return null
      name += c.toLowerCase()
    }
  }

  const readValue = (): string | null => {
    let quote = false
    let comment = false
    let trimLen = 0
    let value = ''
    for (;;) {
      let c = next()
      if (c === '\n') {
        if (quote) return null
        return trimLen > 0 ? value.slice(0, trimLen) : value
      }
      if (comment) continue
      if (isSpace(c) && !quote) {
        if (trimLen === 0) trimLen = value.length
        if (value.length > 0) value += c
        continue
      }
      if (!quote && (c === ';' || c === '#')) {
        comment = true
        continue
      }
      trimLen = 0
      if (c === '\\') {
        c = next()
        if (c === '\n') continue
        if (c === 't') c = '\t'
        else if (c === 'b') c = '\b'
        else if (c === 'n') c = '\n'
        else if (c !== '\\' && c !== '"') return null
        value += c
        continue
      }
      if (c === '"') {
        quote = !quote
        continue
      }
      value += c
    }
  }

  const items: GitConfigItem[] = []
  let base = ''
  let comment = false
  for (;;) {
    const c = next()
    if (c === '\n') {
      if (eof) return { ok: true, items }
      comment = false
      continue
    }
    if (comment || isSpace(c)) continue
    if (c === '#' || c === ';') {
      comment = true
      continue
    }
    if (c === '[') {
      const header = readHeader()
      if (header === null || header === '') return { ok: false, line }
      base = `${header}.`
      continue
    }
    if (!isAlpha(c)) return { ok: false, line }
    const at = line
    let key = c.toLowerCase()
    let d: string
    for (;;) {
      d = next()
      if (eof || !isKeyChar(d)) break
      key += d.toLowerCase()
    }
    while (d === ' ' || d === '\t') d = next()
    if (d === '\n') {
      items.push({ name: base + key, value: null, line: at })
      continue
    }
    if (d !== '=') return { ok: false, line }
    const value = readValue()
    if (value === null) return { ok: false, line }
    items.push({ name: base + key, value, line: at })
  }
}

/** Section, subsection (null when absent; it may hold dots) and key of a full config name. */
export function splitGitConfigName(name: string): { section: string; sub: string | null; key: string } {
  const first = name.indexOf('.')
  const last = name.lastIndexOf('.')
  if (first < 0) return { section: '', sub: null, key: name }
  return { section: name.slice(0, first), sub: first === last ? null : name.slice(first + 1, last), key: name.slice(last + 1) }
}

/** The values `git lfs install --local` writes: the one repo-local filter Cortex trusts. */
export const LFS_FILTER_VALUES: Readonly<Record<string, readonly string[]>> = {
  clean: ['git-lfs clean -- %f'],
  smudge: ['git-lfs smudge -- %f', 'git-lfs smudge --skip -- %f'],
  process: ['git-lfs filter-process', 'git-lfs filter-process --skip'],
}

/**
 * True when a repo-local setting would make git start a program the repository chose: diff and
 * filter programs (git runs them while it reads the work tree), and the programs and switches of a
 * fetch (defects round 4, R4-1): `remote.<name>.uploadpack` / `receivepack` (started through the
 * shell for a local remote), `core.sshCommand`, `core.gitProxy`, and `protocol.allow` /
 * `protocol.<name>.allow` (they open transports such as `ext::`, which is a command line). Kit
 * processes cannot fetch at all (`GIT_NO_FETCH_ENV`), so the second group is the second lock on
 * the same door: a repository that sets them is not read by a kit process either.
 *
 * Hand-off review H4-1: the trusted `filter.lfs` values start git-lfs, and git-lfs itself starts
 * every program a repository names as `lfs.extension.<name>.clean` / `.smudge` (for each file with
 * `filter=lfs`) and as `lfs.customtransfer.<name>.path` (on a transfer). They are refused like a
 * filter program, whatever the case of the subsection (git-lfs reads its keys in lower case). So
 * are `core.virtualFilesystem` (a hook program some git builds run on every index read) and
 * `core.alternateRefsCommand` (run when refs of an alternate are listed).
 */
export function isUnsafeGitSetting(name: string, value: string | null): boolean {
  const { section, sub, key } = splitGitConfigName(name)
  if (section === 'diff') return sub === null ? key === 'external' : key === 'command' || key === 'textconv'
  if (section === 'filter' && sub !== null && (key === 'clean' || key === 'smudge' || key === 'process')) {
    return !(sub === 'lfs' && value !== null && (LFS_FILTER_VALUES[key] ?? []).includes(value))
  }
  if (section === 'remote' && sub !== null) return key === 'uploadpack' || key === 'receivepack'
  if (section === 'core' && sub === null) return key === 'sshcommand' || key === 'gitproxy' || key === 'virtualfilesystem' || key === 'alternaterefscommand'
  if (section === 'lfs' && sub !== null) {
    const name = sub.toLowerCase()
    if (name.startsWith('extension.')) return key === 'clean' || key === 'smudge'
    if (name.startsWith('customtransfer.')) return key === 'path'
  }
  if (section === 'protocol') return key === 'allow'
  return false
}

/**
 * True for the repo-local settings that make git fetch objects it misses (a partial clone):
 * `extensions.partialClone`, `remote.<name>.promisor`, `remote.<name>.partialCloneFilter`. They are
 * what a real `git clone --filter=...` writes, so they refuse nothing; the scan reports them
 * (`GitInspection.lazyFetch`) and kit processes run with every fetch switched off.
 */
export function isLazyFetchSetting(name: string): boolean {
  const { section, sub, key } = splitGitConfigName(name)
  if (section === 'extensions' && sub === null) return key === 'partialclone'
  return section === 'remote' && sub !== null && (key === 'promisor' || key === 'partialclonefilter')
}

export interface GitDirEntry { name: string; dir: boolean }

export interface GitConfigFs {
  /** The file's text; null when it does not exist or is a folder. Throws on any other read failure, and above GIT_CONFIG_MAX_BYTES. */
  readText(path: string): string | null
  isDirectory(path: string): boolean
  /** True when a file or folder is at the path (a failure other than "not found" counts as present). */
  exists(path: string): boolean
  /** The file's bytes; null when it does not exist or is a folder. Throws on any other failure, and when it is larger than `max`. */
  readBytes(path: string, max: number): Uint8Array | null
  /** The folder's entries (links followed); null when it does not exist or is not a folder. Throws on any other failure. */
  list(path: string): GitDirEntry[] | null
  /**
   * False when the path belongs to another user of this computer (git's own ownership rule on
   * POSIX); true when it is the current user's; null when that cannot be told (Windows, a missing
   * path). Only `true` lets a repository above the workspace be pinned without asking git.
   * Optional: without it (tests) every path counts as the current user's.
   */
  ownedByCurrentUser?(path: string): boolean | null
}

const errorCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code
const notFound = (error: unknown): boolean => errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR'
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** A file's size; null when nothing or a folder is there. */
function fileSize(path: string): number | null {
  let stat: Stats
  try {
    stat = statSync(path)
  } catch (error) {
    if (notFound(error)) return null
    throw error
  }
  return stat.isDirectory() ? null : stat.size
}

export const nodeGitConfigFs: GitConfigFs = {
  readText(path) {
    const size = fileSize(path)
    if (size === null) return null
    if (size > GIT_CONFIG_MAX_BYTES) throw new Error(`larger than ${String(GIT_CONFIG_MAX_BYTES)} bytes`)
    return readFileSync(path, 'utf8')
  },
  isDirectory(path) {
    try { return statSync(path).isDirectory() } catch { return false }
  },
  exists(path) {
    try {
      statSync(path)
      return true
    } catch (error) {
      return !notFound(error)
    }
  },
  readBytes(path, max) {
    const size = fileSize(path)
    if (size === null) return null
    if (size > max) throw new Error(`larger than ${String(max)} bytes`)
    return readFileSync(path)
  },
  list(path) {
    let entries: Dirent[]
    try {
      entries = readdirSync(path, { withFileTypes: true })
    } catch (error) {
      if (notFound(error)) return null
      throw error
    }
    return entries.map(entry => ({ name: entry.name, dir: entry.isDirectory() || (entry.isSymbolicLink() && nodeGitConfigFs.isDirectory(join(path, entry.name))) }))
  },
  ownedByCurrentUser(path) {
    // setup.c ensure_valid_ownership: the owner is the current user, or the user who ran sudo.
    if (typeof process.geteuid !== 'function') return null
    try {
      const owner = statSync(path).uid
      const user = process.geteuid()
      return owner === user || (user === 0 && String(owner) === (process.env.SUDO_UID ?? ''))
    } catch {
      return null
    }
  },
}

export interface GitDirs { gitDir: string; commonDir: string }

/** The git dir with its common dir (`commondir` of a linked worktree, else itself). */
function withCommon(gitDir: string, fs: GitConfigFs): GitDirs {
  const common = fs.readText(join(gitDir, 'commondir'))
  const text = common === null ? '' : common.trim()
  return { gitDir, commonDir: text === '' ? gitDir : resolve(gitDir, text) }
}

/** setup.c validate_headref: `ref:` + spaces + `refs/...`, or a detached object id. */
function headIsValid(text: string | null): boolean {
  if (text === null) return false
  if (/^ref:\s*refs\//u.test(text)) return true
  return /^[0-9a-fA-F]{40}/u.test(text)
}

/** setup.c is_git_directory: a valid HEAD, and objects and refs in the common dir. */
export function isGitDirectory(dir: string, fs: GitConfigFs = nodeGitConfigFs): boolean {
  if (!headIsValid(fs.readText(join(dir, 'HEAD')))) return false
  const { commonDir } = withCommon(dir, fs)
  return fs.exists(join(commonDir, 'objects')) && fs.exists(join(commonDir, 'refs'))
}

/** The folder a `.git` file names, or null when the file is not a gitfile. */
function gitfileTarget(folder: string, text: string): string | null {
  const match = /^gitdir:[ \t]*(.*?)[ \t]*$/mu.exec(text.replace(/^﻿/u, ''))
  if (match === null || (match[1] ?? '') === '') return null
  return resolve(folder, match[1] as string)
}

/**
 * The git folder git itself uses for `git -C <folder>` (setup.c setup_git_directory_gently_1):
 * `.git` when it is a git directory (`is_git_directory`), the folder a `.git` file names, or the
 * folder itself when it is a git directory (a bare repository). null when none of these holds (git
 * then looks in the folders above) or the `.git` file is not a gitfile (git stops with an error).
 */
export function workspaceGitDirs(workspace: string, fs: GitConfigFs = nodeGitConfigFs): GitDirs | null {
  const root = resolve(workspace)
  const dotGit = join(root, '.git')
  if (fs.isDirectory(dotGit)) {
    if (isGitDirectory(dotGit, fs)) return withCommon(dotGit, fs)
  } else {
    const text = fs.readText(dotGit)
    if (text !== null) {
      const target = gitfileTarget(root, text)
      return target === null ? null : withCommon(target, fs)
    }
  }
  return isGitDirectory(root, fs) ? withCommon(root, fs) : null
}

/**
 * Every git folder git might use in `folder`, fail-closed: a `.git` folder whether or not it is
 * valid, the folder a `.git` file names, and the folder itself whenever it looks bare (HEAD plus
 * `commondir`, or HEAD plus objects and refs, of any kind). Reading one more config than git does
 * costs nothing; missing the one git uses would let its programs run.
 */
export function gitDirCandidates(folder: string, fs: GitConfigFs = nodeGitConfigFs): GitDirs[] {
  const root = resolve(folder)
  const out: GitDirs[] = []
  const dotGit = join(root, '.git')
  if (fs.isDirectory(dotGit)) out.push(withCommon(dotGit, fs))
  else {
    const text = fs.readText(dotGit)
    const target = text === null ? null : gitfileTarget(root, text)
    if (target !== null) out.push(withCommon(target, fs))
  }
  const has = (name: string) => fs.exists(join(root, name))
  if (has('HEAD') && (has('commondir') || (has('objects') && has('refs')))) out.push(withCommon(root, fs))
  return out
}

/* ------------------------------------------------------------------------------------------------
 * The index (read-cache.c): gitlinks are the nested repositories git enters. `git status` and a
 * worktree `git diff` run `git status --porcelain=2` inside every gitlink whose folder holds a `.git`
 * (submodule.c is_submodule_modified; no .gitmodules entry is needed), and that repository's own
 * config then applies there. */

/** Index files larger than this are refused (an index this size lists about 600,000 files). */
export const GIT_INDEX_MAX_BYTES = 64 << 20
/** Nested repositories entered from the workspace, at most this deep. */
export const GIT_NESTED_MAX_DEPTH = 8
/** Repositories (the workspace and the nested ones) checked in one scan, at most. */
export const GIT_NESTED_MAX_REPOS = 256
/** Folders read under the `modules` stores of one scan, at most (larger or deeper stores are refused). */
export const GIT_STORE_MAX_FOLDERS = 20_000
const GIT_STORE_MAX_DEPTH = 64
/** The parts of a git folder that never hold config: not walked. */
const GIT_STORE_SKIP = new Set(['objects', 'refs', 'logs', 'hooks', 'info', 'lfs', 'rr-cache', 'branches', 'remotes', 'svn'])

export interface GitIndexEntry { path: string; mode: number }
export interface GitIndexLink { shared: string; replace: number[] }
export type GitIndex = { ok: true; version: number; entries: GitIndexEntry[]; link: GitIndexLink | null }
export type GitIndexParse = GitIndex | { ok: false; problem: string }

const S_IFMT = 0o170000
const S_IFGITLINK = 0o160000
export const isGitlinkMode = (mode: number): boolean => (mode & S_IFMT) === S_IFGITLINK

/** varint.c decode_varint (the v4 name prefix length); null on overflow or at the end of the data. */
function readVarint(bytes: Uint8Array, at: number, end: number): { value: number; next: number } | null {
  let p = at
  if (p >= end) return null
  let c = bytes[p++] as number
  let value = c & 127
  while ((c & 128) !== 0) {
    if (p >= end) return null
    value += 1
    if (value > 0x3fffffff) return null
    c = bytes[p++] as number
    value = value * 128 + (c & 127)
  }
  return { value, next: p }
}

/**
 * ewah_io.c ewah_read_mmap + ewah_each_bit, in 32-bit halves (no per-bit work on zero words). With
 * `maxBits` the set positions are collected (more than `maxBits` of them is refused); without, the
 * bitmap is only stepped over. null when it is cut off or inconsistent.
 */
function ewahBits(bytes: Uint8Array, at: number, end: number, maxBits: number | null): { bits: number[]; next: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (at + 8 > end) return null
  const words = view.getUint32(at + 4)
  const dataAt = at + 8
  if (words > (end - dataAt - 4) / 8) return null
  const bits: number[] = []
  const take = (position: number): boolean => {
    if (maxBits === null) return true
    if (bits.length >= maxBits) return false
    bits.push(position)
    return true
  }
  let pos = 0
  let pointer = 0
  while (pointer < words) {
    const hi = view.getUint32(dataAt + pointer * 8)
    const lo = view.getUint32(dataAt + pointer * 8 + 4)
    const run = (((lo >>> 1) | ((hi & 1) << 31)) >>> 0) * 64
    const literals = hi >>> 1
    if ((lo & 1) === 1 && maxBits !== null) {
      if (bits.length + run > maxBits) return null
      for (let k = 0; k < run; k++) bits.push(pos + k)
    }
    pos += run
    pointer += 1
    if (pointer + literals > words) return null
    for (let k = 0; k < literals; k++, pointer++, pos += 64) {
      if (maxBits === null) continue
      const halves = [view.getUint32(dataAt + pointer * 8 + 4), view.getUint32(dataAt + pointer * 8)]
      for (const [half, value] of halves.entries()) {
        for (let c = 0; c < 32 && value !== 0; c++) {
          if (((value >>> c) & 1) === 1 && !take(pos + half * 32 + c)) return null
        }
      }
    }
  }
  return { bits, next: dataAt + words * 8 + 4 }
}

const LINK_EXTENSION = 0x6c696e6b // "link": split index

/**
 * Reads an index file the way read-cache.c does (versions 2 to 4, `hashSize` 20 or 32): each
 * entry's mode and path (the name length comes from the entry flags, as in git; v4 names are
 * prefix-compressed), and the split-index `link` extension (base index name and replace positions,
 * one per unnamed entry at most). Any other version, a cut-off entry or extension, a name that is not
 * UTF-8 or a name prefix longer than the previous name is refused.
 */
export function parseGitIndex(bytes: Uint8Array, hashSize: number): GitIndexParse {
  const fail = (problem: string): GitIndexParse => ({ ok: false, problem })
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - hashSize
  if (end < 12) return fail('it is too short')
  if (view.getUint32(0) !== 0x44495243) return fail('it has no index signature')
  const version = view.getUint32(4)
  if (version < 2 || version > 4) return fail(`index version ${String(version)} is not one Cortex reads`)
  const count = view.getUint32(8)
  // Every entry takes at least its fixed part, flags, one name byte or varint and a NUL.
  if (count > (end - 12) / (40 + hashSize + 4)) return fail(`it claims ${String(count)} entries, more than it holds`)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries: GitIndexEntry[] = []
  let previous: Uint8Array = new Uint8Array(0)
  let pos = 12
  for (let i = 0; i < count; i++) {
    const cut = `entry ${String(i + 1)} is cut off`
    const head = 40 + hashSize
    if (pos + head + 2 > end) return fail(cut)
    const mode = view.getUint32(pos + 24)
    const flags = view.getUint16(pos + head)
    let nameAt = pos + head + 2
    if ((flags & 0x4000) !== 0) {
      if (version < 3) return fail(`entry ${String(i + 1)} has extended flags in a version 2 index`)
      nameAt += 2
    }
    const flagLen = flags & 0x0fff
    let name: Uint8Array
    if (version === 4) {
      const strip = readVarint(bytes, nameAt, end)
      if (strip === null || strip.value > previous.length) return fail(`entry ${String(i + 1)} has a bad name prefix`)
      const keep = previous.length - strip.value
      let suffixLen: number
      if (flagLen === 0x0fff) {
        const nul = bytes.indexOf(0, strip.next)
        if (nul < 0 || nul >= end) return fail(cut)
        suffixLen = nul - strip.next
      } else {
        if (flagLen < keep) return fail(`entry ${String(i + 1)} has a bad name length`)
        suffixLen = flagLen - keep
      }
      if (strip.next + suffixLen + 1 > end) return fail(cut)
      name = new Uint8Array(keep + suffixLen)
      name.set(previous.subarray(0, keep), 0)
      name.set(bytes.subarray(strip.next, strip.next + suffixLen), keep)
      pos = strip.next + suffixLen + 1
    } else {
      let len = flagLen
      if (flagLen === 0x0fff) {
        const nul = bytes.indexOf(0, nameAt)
        if (nul < 0 || nul >= end) return fail(cut)
        len = nul - nameAt
      }
      const size = (nameAt - pos + len + 8) & ~7
      if (pos + size > end) return fail(cut)
      name = bytes.subarray(nameAt, nameAt + len)
      pos += size
    }
    previous = name
    // git keeps the flag length, but every path use stops at a NUL: refuse rather than guess.
    if (name.includes(0)) return fail(`entry ${String(i + 1)} has a NUL in its name`)
    let path: string
    try {
      path = decoder.decode(name)
    } catch {
      return fail(`entry ${String(i + 1)} has a name that is not UTF-8`)
    }
    entries.push({ path, mode })
  }
  let link: GitIndexLink | null = null
  while (pos + 8 <= end) {
    const signature = view.getUint32(pos)
    const size = view.getUint32(pos + 4)
    const dataAt = pos + 8
    if (size > end - dataAt) return fail('an extension is cut off')
    if (signature === LINK_EXTENSION) {
      if (size < hashSize) return fail('the split-index link is cut off')
      const shared = Array.from(bytes.subarray(dataAt, dataAt + hashSize), byte => byte.toString(16).padStart(2, '0')).join('')
      let replace: number[] = []
      if (size > hashSize) {
        const deleted = ewahBits(bytes, dataAt + hashSize, dataAt + size, null)
        const replaced = deleted === null ? null : ewahBits(bytes, deleted.next, dataAt + size, entries.length)
        if (replaced === null) return fail('the split-index bitmaps cannot be read')
        replace = replaced.bits
      }
      link = { shared, replace }
    }
    pos = dataAt + size
  }
  return { ok: true, version, entries, link }
}

/**
 * The gitlink paths of an index, with its split-index base when it has one: the base's gitlinks,
 * the index's named gitlinks, and the base paths of gitlink entries the index writes without a name
 * (read-cache.c CE_STRIP_NAME: the n-th unnamed entry replaces the n-th replace position). Deleted
 * base entries are kept (fail-closed).
 */
export function indexGitlinks(index: GitIndex, base: GitIndex | null): { ok: true; paths: string[] } | { ok: false; problem: string } {
  const paths = new Set<string>()
  const stripped = index.entries.filter(entry => entry.path === '')
  if (index.link === null) {
    if (stripped.length > 0) return { ok: false, problem: 'an entry has no name' }
  } else {
    if (base === null) return { ok: false, problem: 'its split-index base is missing' }
    if (stripped.length !== index.link.replace.length) return { ok: false, problem: 'its split-index replacements do not match' }
    for (const entry of base.entries) if (isGitlinkMode(entry.mode)) paths.add(entry.path)
    for (const [i, entry] of stripped.entries()) {
      const replaced = base.entries[index.link.replace[i] as number]
      if (replaced === undefined) return { ok: false, problem: 'a split-index replacement is out of range' }
      if (isGitlinkMode(entry.mode)) paths.add(replaced.path)
    }
  }
  for (const entry of index.entries) if (entry.path !== '' && isGitlinkMode(entry.mode)) paths.add(entry.path)
  return { ok: true, paths: [...paths] }
}

/** Why a gitlink path cannot be followed safely, or null (empty, `.` and `..` parts; also a back-slash part or `:` on Windows). */
export function gitlinkPathProblem(path: string, platform: string): string | null {
  const parts = path.split(platform === 'win32' ? /[\\/]/u : /\//u)
  if (parts.some(part => part === '' || part === '.' || part === '..')) return `the index names a nested repository at "${path}", outside its folder`
  if (platform === 'win32' && path.includes(':')) return `the index names a nested repository at "${path}", which Windows reads as another place`
  return null
}

export interface GitScanOptions {
  fs?: GitConfigFs
  /** The person's home folder (for `~/` include paths); default os.homedir(). */
  home?: string
  platform?: string
  /**
   * Folders outside the workspace that the workspace's agent processes may write (the session's
   * extra writable folders). A repository above the workspace whose git dir or common dir lies in
   * one of them is in the agent's reach like the workspace's own: its settings are read loudly
   * (they refuse like the workspace's), it counts as `owned` (the runner asks the sandbox to hold
   * it) and all its nested repositories are followed (hand-off review H4-5).
   */
  writableRoots?: readonly string[]
}

export interface GitScanFinding { setting: string; file: string }

export type GitScan =
  | { ok: true; files: string[] }
  | { ok: false; findings: GitScanFinding[]; reason: Reason }

/**
 * The repository git itself would use for `git -C <workspace>` at the time of the scan. The runner
 * hands it to every kit process as `GIT_DIR`, `GIT_COMMON_DIR` and `GIT_WORK_TREE`, so git does not
 * look for a repository again (a `.git` or `commondir` that appears later is never read).
 */
export interface GitPin {
  gitDir: string
  commonDir: string
  /** The work tree (the folder holding `.git`, or `core.worktree`); null for a bare repository. */
  workTree: string | null
  /** True when the repository lies above the workspace (the workspace has none of its own). */
  enclosing: boolean
}

export interface GitInspection {
  scan: GitScan
  /**
   * null: git would find no repository, or only one above the workspace whose owner is not known to
   * be the current user (see `unverified`). The runner then points git at a folder that never
   * exists. Meaningful only when `scan.ok`.
   */
  pin: GitPin | null
  /**
   * The repository git would use, when Cortex may not pin it without asking git: one above the
   * workspace whose owner is not known to be the current user (another user's on POSIX; never
   * known on Windows), or the workspace's own when it, or the workspace folder, is known to belong
   * to another user (POSIX only; hand-off review H4-10). An explicit `GIT_DIR` skips git's own
   * ownership check (safe.directory), so it is not pinned as it is: the runner asks git in
   * `folder` (the folder the repository was found in) and pins it only when git accepts it.
   * null when `pin` is set or there is no such repository.
   */
  unverified: (GitPin & { folder: string }) | null
  /**
   * True when a git folder in the agent's reach was read: the workspace's own repository (any
   * folder git might take for one), a nested repository an index lists, or a repository above the
   * workspace that lies in one of `writableRoots`. Only then can an agent process reach settings
   * git reads, and only then the sandbox guard is needed.
   */
  owned: boolean
  /**
   * Gitlink folders an index lists that no `.gitmodules` of their work tree registers, and every
   * gitlink folder inside the workspace that a repository above it lists, whether or not a git
   * folder lies there now: git enters such a folder the moment a `.git` appears in it, and the
   * sandbox guard holds registered submodules of the workspace only. A guarded run refuses these.
   */
  unregistered: string[]
  /** The entries of `unregistered` that a repository above the workspace lists. */
  listedAbove: string[]
  /**
   * Partial-clone settings found in the files read (`isLazyFetchSetting`), the person's own
   * repository above the workspace included: this repository would fetch objects it misses.
   * Reported, never a refusal: kit processes cannot fetch (`GIT_NO_FETCH_ENV`), so in such a
   * repository a kit git call that needs a missing object fails instead of fetching it. The runner
   * adds `partialCloneNote` to that failure, so the person reads why and what to do.
   */
  lazyFetch: GitScanFinding[]
}

/** Where an include line points, or null when it names nothing the repository controls. */
function includeTarget(value: string, from: string, home: string): string | null | 'unsupported' {
  let path = value.startsWith(':(optional)') ? value.slice(':(optional)'.length) : value
  if (path === '' || path.startsWith('%(prefix)/')) return null
  if (path === '~') return 'unsupported'
  if (path.startsWith('~/') || path.startsWith('~\\')) path = join(home, path.slice(2))
  else if (path.startsWith('~')) return 'unsupported'
  return isAbsolute(path) ? resolve(path) : resolve(dirname(from), path)
}

type LoadedConfig = { items: GitConfigItem[] } | { problem: string } | null

/**
 * Scans the config files git would read for a kit call in `workspace` (and what they include) for
 * settings that start a program. Covered: the workspace repository (`.git` folder or file, a linked
 * worktree's common dir, a bare-looking workspace), every config under its `modules` stores
 * (submodule git dirs, nested ones too), and every nested repository its index lists as a gitlink
 * (recursively, with that repository's own stores and index). When the workspace has no repository
 * git would use, the repository git finds above it is read only for its gitlinks inside the
 * workspace (its own settings are the person's). `ok: false` carries the findings and the reason the
 * pane shows; anything that cannot be read or is over a limit refuses too (fail closed).
 */
export function scanWorkspaceGitConfig(workspace: string, options: GitScanOptions = {}): GitScan {
  return inspectWorkspaceGit(workspace, options).scan
}

/** The scan of `scanWorkspaceGitConfig` plus what the runner pins and guards (see `GitInspection`). */
export function inspectWorkspaceGit(workspace: string, options: GitScanOptions = {}): GitInspection {
  const fs = options.fs ?? nodeGitConfigFs
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const root = resolve(workspace)
  const fold = (value: string) => platform === 'win32' ? value.toLowerCase() : value
  const keyOf = (path: string) => fold(resolve(path))
  const splitPath = platform === 'win32' ? /[\\/]/u : /\//u
  const show = (file: string): string => {
    const rel = relative(root, file)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : file
  }
  const insideRoot = (path: string): boolean => {
    const child = keyOf(path)
    const parent = keyOf(root)
    return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  }
  const writable = (options.writableRoots ?? []).map(path => keyOf(path))
  /** True when the path lies in one of the extra folders agent processes may write. */
  const inWritableRoot = (path: string): boolean => {
    const child = keyOf(path)
    return writable.some(parent => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep))
  }
  const findings: GitScanFinding[] = []
  const findingKeys = new Set<string>()
  const lazyFetch: GitScanFinding[] = []
  const lazyFetchKeys = new Set<string>()
  const problems = new Set<string>()
  const read = new Map<string, string>()
  const cache = new Map<string, LoadedConfig>()
  const repos = new Set<string>()
  const unregistered = new Set<string>()
  const listedAbove = new Set<string>()
  let owned = false
  let storeFolders = 0

  const load = (file: string): LoadedConfig => {
    const key = keyOf(file)
    if (cache.has(key)) return cache.get(key) as LoadedConfig
    let loaded: LoadedConfig
    try {
      const text = fs.readText(file)
      if (text === null) loaded = null
      else {
        const parsed = parseGitConfig(text)
        loaded = parsed.ok ? { items: parsed.items } : { problem: `${show(file)} is not valid git config (line ${String(parsed.line)})` }
      }
    } catch (error) {
      loaded = { problem: `${show(file)} could not be read (${errorText(error)})` }
    }
    cache.set(key, loaded)
    return loaded
  }

  /** One config file and its includes; `quiet` reads the person's own files only for their values. */
  const traverse = (file: string, sink: GitConfigItem[], quiet: boolean, visited: Set<string>, depth: number): void => {
    const key = keyOf(file)
    if (visited.has(key)) return
    visited.add(key)
    if (depth > GIT_INCLUDE_DEPTH) {
      if (!quiet) problems.add(`includes nested deeper than ${String(GIT_INCLUDE_DEPTH)} levels at ${show(file)}`)
      return
    }
    const loaded = load(file)
    if (loaded === null) return
    if ('problem' in loaded) {
      if (!quiet) problems.add(loaded.problem)
      return
    }
    if (!quiet) read.set(key, file)
    for (const item of loaded.items) {
      sink.push(item)
      if (!quiet && isUnsafeGitSetting(item.name, item.value) && !findingKeys.has(`${key}\0${item.name}`)) {
        findingKeys.add(`${key}\0${item.name}`)
        findings.push({ setting: item.name, file: show(file) })
      }
      if (isLazyFetchSetting(item.name) && !lazyFetchKeys.has(`${key}\0${item.name}`)) {
        lazyFetchKeys.add(`${key}\0${item.name}`)
        lazyFetch.push({ setting: item.name, file: show(file) })
      }
      const { section, sub, key: name } = splitGitConfigName(item.name)
      const include = name === 'path' && ((section === 'include' && sub === null) || (section === 'includeif' && sub !== null))
      if (!include || item.value === null) continue
      const target = includeTarget(item.value, file, home)
      if (target === 'unsupported') {
        if (!quiet) problems.add(`${show(file)} includes ${item.value}, a path Cortex cannot check`)
      } else if (target !== null) traverse(target, sink, quiet, visited, depth + 1)
    }
  }

  /** Every `config` and `config.worktree` under a `modules` store (submodule git dirs, nested ones too). */
  const walkStore = (dir: string, depth: number): void => {
    storeFolders += 1
    if (storeFolders > GIT_STORE_MAX_FOLDERS || depth > GIT_STORE_MAX_DEPTH) {
      problems.add(`${show(dir)} holds more folders than Cortex checks (${String(GIT_STORE_MAX_FOLDERS)} at most, ${String(GIT_STORE_MAX_DEPTH)} deep)`)
      return
    }
    let entries: GitDirEntry[] | null
    try {
      entries = fs.list(dir)
    } catch (error) {
      problems.add(`${show(dir)} could not be read (${errorText(error)})`)
      return
    }
    if (entries === null) return
    // Both sides folded: git's names are HEAD (upper case) and commondir, config, config.worktree.
    const isGitDir = entries.some(entry => !entry.dir && (fold(entry.name) === fold('HEAD') || fold(entry.name) === fold('commondir')))
    for (const entry of entries) {
      if (!entry.dir && (fold(entry.name) === fold('config') || fold(entry.name) === fold('config.worktree'))) traverse(join(dir, entry.name), [], false, new Set(), 0)
    }
    for (const entry of entries) {
      if (entry.dir && !(isGitDir && GIT_STORE_SKIP.has(fold(entry.name)))) {
        walkStore(join(dir, entry.name), depth + 1)
        if (storeFolders > GIT_STORE_MAX_FOLDERS) return
      }
    }
  }

  /** The file's bytes; null when absent; undefined after recording why it could not be read. */
  const readIndexFile = (file: string): Uint8Array | null | undefined => {
    try {
      return fs.readBytes(file, GIT_INDEX_MAX_BYTES)
    } catch (error) {
      problems.add(`${show(file)} could not be read (${errorText(error)})`)
      return undefined
    }
  }

  /** The gitlink paths of a git dir's index (with its split-index base); a problem refuses. */
  const readGitlinks = (gitDir: string, hashSize: number): string[] => {
    const file = join(gitDir, 'index')
    const bytes = readIndexFile(file)
    if (bytes === null || bytes === undefined) return []
    const index = parseGitIndex(bytes, hashSize)
    if (!index.ok) {
      problems.add(`${show(file)} is not an index Cortex can read (${index.problem})`)
      return []
    }
    let base: GitIndex | null = null
    if (index.link !== null) {
      const baseFile = join(gitDir, `sharedindex.${index.link.shared}`)
      const baseBytes = readIndexFile(baseFile)
      if (baseBytes === undefined) return []
      if (baseBytes !== null) {
        const parsed = parseGitIndex(baseBytes, hashSize)
        if (!parsed.ok || parsed.link !== null) {
          problems.add(`${show(baseFile)} is not an index Cortex can read (${parsed.ok ? 'it links to another index' : parsed.problem})`)
          return []
        }
        base = parsed
      }
    }
    const links = indexGitlinks(index, base)
    if (!links.ok) {
      problems.add(`${show(file)} is not an index Cortex can read (${links.problem})`)
      return []
    }
    for (const path of links.paths) {
      const bad = gitlinkPathProblem(path, platform)
      if (bad !== null) {
        problems.add(`${show(file)}: ${bad}`)
        return []
      }
    }
    return links.paths
  }

  const candidatesOf = (folder: string, quiet: boolean): GitDirs[] => {
    try {
      return gitDirCandidates(folder, fs)
    } catch (error) {
      if (!quiet) problems.add(`the git folder in ${show(folder)} could not be read (${errorText(error)})`)
      return []
    }
  }

  /** The `submodule.<name>.path` values of a work tree's `.gitmodules` (empty when absent or unreadable). */
  const registeredSubmodules = (worktree: string): Set<string> => {
    const out = new Set<string>()
    const loaded = load(join(worktree, '.gitmodules'))
    if (loaded === null || 'problem' in loaded) return out
    for (const item of loaded.items) {
      const { section, sub, key: name } = splitGitConfigName(item.name)
      if (section === 'submodule' && sub !== null && name === 'path' && item.value !== null) out.add(fold(item.value.replace(/\/+$/u, '')))
    }
    return out
  }

  /** The work tree git uses with this git dir found in `folder`; null for a bare repository. */
  const workTreeOf = (dirs: GitDirs, folder: string): string | null => {
    const items: GitConfigItem[] = []
    const visited = new Set<string>()
    for (const file of [join(dirs.commonDir, 'config'), join(dirs.gitDir, 'config'), join(dirs.gitDir, 'config.worktree'), join(dirs.commonDir, 'config.worktree')]) {
      traverse(file, items, true, visited, 0)
    }
    const last = (name: string) => items.filter(item => item.name === name).pop()
    const moved = last('core.worktree')
    if (moved !== undefined && moved.value !== null && moved.value !== '') return resolve(dirs.gitDir, moved.value)
    const bare = last('core.bare')
    if (bare !== undefined && (bare.value === null || /^(true|yes|on|1)$/iu.test(bare.value.trim()))) return null
    return keyOf(dirs.gitDir) === keyOf(folder) ? null : resolve(folder)
  }

  /**
   * One repository: its config files (and includes), its `modules` stores, then the nested
   * repositories its index lists. `enclosing` marks the repository above the workspace: its own
   * files are read quietly and only gitlinks inside the workspace are followed.
   */
  const scanRepo = (dirs: GitDirs, worktrees: string[], depth: number, enclosing: boolean): void => {
    const key = keyOf(dirs.gitDir)
    if (!enclosing) owned = true
    if (repos.has(key)) return
    repos.add(key)
    if (repos.size > GIT_NESTED_MAX_REPOS) {
      problems.add(`the workspace holds more than ${String(GIT_NESTED_MAX_REPOS)} nested repositories`)
      return
    }
    const items: GitConfigItem[] = []
    const visited = new Set<string>()
    for (const file of [join(dirs.commonDir, 'config'), join(dirs.gitDir, 'config'), join(dirs.gitDir, 'config.worktree'), join(dirs.commonDir, 'config.worktree')]) {
      traverse(file, items, enclosing, visited, 0)
    }
    if (!enclosing) {
      const stores = new Map([join(dirs.gitDir, 'modules'), join(dirs.commonDir, 'modules')].map((path): [string, string] => [keyOf(path), path]))
      for (const store of stores.values()) walkStore(store, 0)
    }
    const format = items.filter(item => item.name === 'extensions.objectformat').pop()
    const formatName = format === undefined ? 'sha1' : (format.value ?? '').toLowerCase()
    if (formatName !== 'sha1' && formatName !== 'sha256') {
      problems.add(`the repository at ${show(dirs.gitDir)} uses object format "${format?.value ?? ''}", which Cortex cannot read`)
      return
    }
    // Gitlink paths are relative to the work tree: the folder holding `.git`, and any core.worktree
    // (git resolves it against the git dir).
    const roots = new Map(worktrees.map((path): [string, string] => [keyOf(path), resolve(path)]))
    for (const item of items) {
      if (item.name === 'core.worktree' && item.value !== null && item.value !== '') roots.set(keyOf(resolve(dirs.gitDir, item.value)), resolve(dirs.gitDir, item.value))
    }
    for (const link of readGitlinks(dirs.gitDir, formatName === 'sha256' ? 32 : 20)) {
      for (const worktree of roots.values()) {
        const sub = resolve(worktree, ...link.split(splitPath))
        if (enclosing && !insideRoot(sub)) continue
        // Counted with or without a git folder there now: git enters the folder as soon as a
        // `.git` appears in it (submodule.c is_submodule_modified), and nothing holds that name.
        if (enclosing) {
          unregistered.add(show(sub))
          listedAbove.add(show(sub))
        } else if (!registeredSubmodules(worktree).has(fold(link.replace(/\/+$/u, '')))) unregistered.add(show(sub))
        const nested = candidatesOf(sub, false)
        if (nested.length === 0) continue
        if (depth + 1 > GIT_NESTED_MAX_DEPTH) {
          problems.add(`nested repositories go deeper than ${String(GIT_NESTED_MAX_DEPTH)} levels at ${show(sub)}`)
          return
        }
        for (const inner of nested) scanRepo(inner, [sub], depth + 1, false)
      }
    }
  }

  // The repository git would use is decided first and read first: whatever is pinned has been
  // counted as inside the workspace (`owned`), so a pinned workspace repository is always one the
  // runner asks the sandbox to hold. A repository that appears after this line is not pinned.
  let own: GitDirs | null
  try {
    own = workspaceGitDirs(root, fs)
  } catch {
    own = null
  }
  if (own !== null) scanRepo(own, [root], 0, false)
  for (const dirs of candidatesOf(root, false)) scanRepo(dirs, [root], 0, false)
  /** False only when the path is known to belong to another user (POSIX); Windows and tests answer null or true. */
  const notForeign = (path: string): boolean => fs.ownedByCurrentUser === undefined || fs.ownedByCurrentUser(path) !== false
  let pin: GitPin | null = null
  let unverified: (GitPin & { folder: string }) | null = null
  if (own !== null) {
    // git refuses a repository another user of this computer owns (safe.directory), and a pinned
    // GIT_DIR skips that check. A workspace repository known to be someone else's is therefore not
    // pinned as it is: the runner asks git itself, as for a repository above the workspace.
    const found: GitPin = { ...own, workTree: workTreeOf(own, root), enclosing: false }
    if (notForeign(own.gitDir) && notForeign(root)) pin = found
    else unverified = { ...found, folder: root }
  } else {
    // git then uses a repository above the workspace: its settings are the person's, but nested
    // repositories it lists inside the workspace are in the agent's reach. Every folder on the way
    // up that might be a git folder is read for those (fail closed); the walk ends at the first one
    // git itself would use, which is the one pinned. A repository whose git folder lies in a folder
    // the agent processes may write is read like the workspace's own instead (loudly, `owned`).
    const reach = (dirs: GitDirs): boolean => inWritableRoot(dirs.gitDir) || inWritableRoot(dirs.commonDir)
    for (let dir = dirname(root); ; dir = dirname(dir)) {
      const loud = inWritableRoot(dir)
      for (const dirs of candidatesOf(dir, !loud)) scanRepo(dirs, [dir], 0, !(loud || reach(dirs)))
      let used: GitDirs | null
      try {
        used = workspaceGitDirs(dir, fs)
      } catch {
        used = null
      }
      if (used !== null) {
        scanRepo(used, [dir], 0, !(loud || reach(used)))
        // git refuses a repository another user owns (safe.directory), and a pinned GIT_DIR skips
        // that check. So it is pinned here only when the owner is known to be the current user; when
        // it is another user (POSIX) or cannot be told (Windows), the runner asks git itself.
        const mine = (path: string): boolean => fs.ownedByCurrentUser === undefined || fs.ownedByCurrentUser(path) === true
        const found: GitPin = { ...used, workTree: workTreeOf(used, dir), enclosing: true }
        if (mine(used.gitDir) && mine(dir)) pin = found
        else unverified = { ...found, folder: resolve(dir) }
        break
      }
      if (dirname(dir) === dir) break
    }
  }

  const inspection = (scan: GitScan): GitInspection => ({ scan, pin, unverified, owned, unregistered: [...unregistered], listedAbove: [...listedAbove], lazyFetch })
  if (findings.length === 0 && problems.size === 0) return inspection({ ok: true, files: [...read.values()] })
  const named = findings.slice(0, 3).map(finding => `${finding.setting} in ${finding.file}`)
  const more = findings.length > 3 ? ` and ${String(findings.length - 3)} more` : ''
  const message = findings.length > 0
    ? `This repository's own git settings name programs git would start while the kit reads the repository (${named.join(', ')}${more}). Cortex does not run the kit while they are set: remove them, or move them to your global git config if you trust them.`
    : `Cortex could not check this repository's git settings before running the kit: ${[...problems].slice(0, 2).join('; ')}.`
  return inspection({ ok: false, findings, reason: { code: 'kit-git-unsafe', message } })
}

/**
 * The sentence the runner adds to a failed kit call in a partial clone (hand-off review H4-9): git
 * could not fetch the object it missed, and its own message names only the transport.
 */
export function partialCloneNote(lazyFetch: readonly GitScanFinding[]): string {
  const first = lazyFetch[0]
  if (first === undefined) return ''
  return `This repository is a partial clone (${first.setting} in ${first.file}), and Cortex never lets git download while the kit runs. If the message is about a missing object, run git fetch in a terminal, then try again.`
}
