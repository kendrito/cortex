/**
 * The repository-metadata guard: which git files and folders inside a
 * workspace-owned writable root stay read-only for confined children and for
 * the in-process filesystem fence.
 *
 * Why: host processes (Cortex itself, a kit, the person's own tools) run
 * `git` in the workspace outside any confinement. Git starts programs named
 * by the repository's own settings (`filter.<driver>.clean`, `diff.external`,
 * `core.fsmonitor`, hooks, textconv drivers), so a confined child that could
 * rewrite those settings, even for a moment, could make a host `git status`
 * or `git diff` start an agent-chosen program outside the sandbox. Scanning
 * the settings before and after a host git call only detects that; making the
 * settings unwritable prevents it.
 *
 * What is guarded, for every repository whose git folder exists inside a
 * workspace-owned root when a confined call starts:
 * - every git folder as a whole tree (the folder, everything in it and every
 *   entry created in it later): the root `.git` folder, the folder a `gitdir:`
 *   file names, the common folder a linked worktree names in `commondir`, and
 *   with them every submodule git folder under `modules/`. A whole tree, not a
 *   list of names, because git also reads names that do not exist yet
 *   (`commondir`, `hooks/`, `info/`), and a backend that protects file objects
 *   can only refuse new names below a protected folder;
 * - the root `.git` entry when it is a `gitdir:` file or a link, and the
 *   `.git` entry of every submodule checkout `.gitmodules` registers
 *   (`.gitmodules` read as git reads settings; recursively, and also when the
 *   checkout has no `.git` entry yet or is no folder now: missing, a file or
 *   a link, whose `.git` is then a name that does not exist), so
 *   neither can be repointed at a folder the child controls; and a `gitdir:`
 *   or `commondir` target that does not exist yet (a child that created it
 *   would choose what git reads there);
 * - the `.gitmodules` file of every work tree scanned (the root's and every
 *   registered checkout's), so the registrations a host process reads after
 *   this derivation are the ones it was made from; a missing `.gitmodules`
 *   is listed when the work tree's index may list a nested repository (a
 *   gitlink), since only then could a new one register anything. Whether
 *   an index lists one is remembered per git folder while the index file
 *   keeps its size, times and inode (the derivation runs on every file-tool
 *   write and confined command, and an index can be tens of megabytes);
 *   nothing else is remembered, and `freshIndex` reads it again;
 * - every file the settings `[include]` or `[includeIf]` when it lies inside a
 *   root (whether it exists or not), the target of a linked settings file
 *   or hook folder, and a `gitdir:`, `commondir` or include target that is
 *   itself a link (by name, next to what it names);
 * - a root that git would read as a bare repository (`HEAD`, `objects/`,
 *   `refs/` at the root): its `HEAD`, settings files, `info/`, `hooks/`,
 *   `modules/` and `worktrees/`, and a `.git` that would take precedence;
 * - in every other root without a `.git` entry, the names `.git` and `HEAD`
 *   at the root, whether or not they exist: a child that created them would
 *   make the root a repository of its own design, which a host git started
 *   there would then read. `.git` is a whole tree; `HEAD` is a file name,
 *   except that an existing folder named `HEAD` is only an anchor (it cannot
 *   become a `HEAD` file, and what the person keeps in it stays writable);
 * - every per-call read-only path (`SandboxExecutionPolicy.readOnlyPaths`)
 *   that lies inside a root: a folder (or a name that does not exist yet) as
 *   a whole tree, a file as a file. These have nothing to do with git; they
 *   share the derivation so every backend and the fence hold them the same
 *   way, anchors included;
 * - every folder on the way from a root to one of the paths above, both as
 *   git spells the path (through links) and as it resolves (anchors): an
 *   anchor cannot be renamed, deleted or replaced, so a child cannot move a
 *   submodule checkout, a `gitdir:` target or an include target aside and
 *   rebuild the path through a folder it controls, while what is inside an
 *   anchor keeps its own rules. A root nested inside another root is
 *   anchored as well, since the outer root could otherwise move it aside;
 *   this holds for a nested root without a repository too, whose `.git` and
 *   `HEAD` names may not exist: on a name-matching backend the anchor is what
 *   makes those names hold (a child could otherwise move the root aside and
 *   move a folder with a `.git` of its own into its place).
 * Confined git therefore cannot write the repository at all (`git add`,
 * `commit` and `checkout` fail): changing a repository needs an approved
 * escalation, or a host process that runs git for the agent.
 *
 * Backends: the fence and Seatbelt match these paths by name, so they also
 * refuse listed names that do not exist yet. bwrap and the Windows ACL
 * backend protect existing file objects: a guarded tree also refuses new
 * names below it, but a missing entry outside every guarded tree, and a link
 * (an anchor included), cannot be held ({@link gitGuardGaps}), so they report
 * partial enforcement when the entries have such gaps. Landlock cannot carve
 * a read-only path out of a writable tree, so a Landlock wrap of a root with
 * entries reports partial enforcement.
 *
 * Not covered (by design of path-level confinement): a repository a confined
 * child creates below a root while its own call runs (at the root itself the
 * names are guarded: held by Seatbelt and the fence, a reported gap on bwrap
 * and Windows), a nested repository the child creates or repoints (a gitlink
 * plus a `.git` below the root that `.gitmodules` does not register), and git
 * discovery upward from a folder below a root. A host process that runs git must therefore pin the
 * repository it scanned (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`) and keep
 * git out of submodules.
 *
 * @module cortex-sandbox/git-guard
 */

import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep, win32 as win32Path } from 'node:path'
import { SandboxInvalidRootError } from './roots.ts'

/**
 * How one guarded path is protected:
 * - `file`: the file (or link) cannot be written, replaced, renamed or deleted;
 * - `tree`: the folder and everything below it is read-only, including new
 *   entries, and the folder cannot be renamed or deleted;
 * - `anchor`: a folder (rarely a file, or a link) on the path from a root to
 *   another entry: it cannot be renamed, deleted or replaced, while what is
 *   inside it keeps its own rules (new files can still be created there).
 */
export type GitGuardKind = 'file' | 'tree' | 'anchor'

/** One guarded path inside a workspace-owned writable root. */
export interface GitGuardEntry {
  /** Absolute canonical path (the root's canonical spelling plus the git names). */
  readonly path: string
  /** How the path is protected. */
  readonly kind: GitGuardKind
  /** Whether the path existed when the entries were computed (lstat, links not followed). */
  readonly exists: boolean
  /**
   * Whether the path is a symbolic link or junction. Name-matching backends
   * guard the link itself; backends that follow links (bind mounts, Windows
   * security descriptors) cannot, and the entries also list the link's
   * target when that lies inside a root.
   */
  readonly link: boolean
}

/** Largest prefix of a settings file the include scan reads; git settings are tiny. */
const SETTINGS_MAX_BYTES = 8 << 20
/** Deepest `[include]` chain followed, as git's own limit. */
const INCLUDE_MAX_DEPTH = 10
/** Deepest submodule folder walk under `modules/`. */
const MODULES_MAX_DEPTH = 8
/** Most folders visited under every `modules/` of one call. */
const MODULES_MAX_FOLDERS = 512
/** Largest `gitdir:`/`commondir` pointer file read. */
const POINTER_MAX_BYTES = 4096
/** Largest git index the gitlink check reads; a larger one counts as listing a gitlink. */
const INDEX_MAX_BYTES = 64 << 20
/** The object name sizes an index can use (SHA-1, SHA-256). */
const INDEX_HASH_SIZES: readonly number[] = [20, 32]
/** How long an index must have been unchanged before its answer is remembered (3 s, above the coarsest file time step). */
const INDEX_SETTLED_NS = 3_000_000_000n
/** Git folders whose index answer is remembered at most (one entry per folder; all are dropped when full). */
const INDEX_ANSWERS_MAX = 256
/** The remembered `indexMayListGitlink` answer per git folder (comparable path), with the index file identity it was read from. */
const indexAnswers = new Map<string, { stamp: string; answer: boolean }>()
/** The names in a git folder whose links git follows to settings it reads. */
const LINKED_SETTINGS: ReadonlyArray<readonly [string, GitGuardKind]> = [
  ['config', 'file'], ['config.worktree', 'file'], ['commondir', 'file'], ['info', 'tree'], ['hooks', 'tree'],
]

/**
 * The comparable spelling of a canonical path: case folded where the file
 * system folds case (NTFS, default APFS), and on Windows each name stripped
 * of what Win32 ignores or treats as the same file (a `:stream` suffix such
 * as `config::$DATA`, and trailing dots and spaces), so `.git\config.` and
 * `.git\CONFIG::$DATA` compare equal to `.git\config`.
 * @param path - an absolute path.
 * @param platform - the host platform whose rules apply (defaults to this one).
 * @returns the spelling used for equality and containment checks.
 */
export function gitGuardComparablePath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const { root } = win32Path.parse(path)
    const names = path.slice(root.length).split(/[\\/]/u).map(name => name.replace(/:.*$/su, '').replace(/[. ]+$/u, ''))
    return `${root}${names.join('\\')}`.toLowerCase()
  }
  return platform === 'darwin' ? path.toLowerCase() : path
}

/** Whether `path` equals `base` or lies below it, both comparable spellings. */
function within(path: string, base: string): boolean {
  if (path === base) return true
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`
  return path.startsWith(prefix)
}

/** The lstat kind of a path (links not followed), or undefined when it does not exist or cannot be read. */
function kindOf(path: string): 'file' | 'dir' | 'link' | undefined {
  try {
    const info = lstatSync(path)
    if (info.isSymbolicLink()) return 'link'
    return info.isDirectory() ? 'dir' : 'file'
  } catch {
    // Missing or unreadable: nothing to guard at this path.
    return undefined
  }
}

/**
 * Read at most `limit` bytes of an existing file as UTF-8. An unreadable
 * file reads as empty: the scan only adds guards, so a missed pointer or
 * include guards less, never more.
 */
function readSmall(path: string, limit: number): string {
  let descriptor: number
  /* v8 ignore start -- callers pass paths lstat just saw as files; only a
     concurrent removal or a denied read lands here. */
  try {
    descriptor = openSync(path, 'r')
  } catch {
    return ''
  }
  /* v8 ignore stop */
  try {
    const buffer = Buffer.alloc(Math.min(fstatSync(descriptor).size, limit))
    return buffer.subarray(0, readSync(descriptor, buffer, 0, buffer.length, 0)).toString('utf8')
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Read a whole file of at most `limit` bytes. Undefined when it is larger
 * or cannot be opened.
 */
function readBytes(path: string, limit: number): Buffer | undefined {
  let descriptor: number
  /* v8 ignore start -- the caller just saw a file here; only a concurrent
     removal or a denied read lands here, and the caller then assumes the worst. */
  try {
    descriptor = openSync(path, 'r')
  } catch {
    return undefined
  }
  /* v8 ignore stop */
  try {
    const size = fstatSync(descriptor).size
    /* v8 ignore next -- a file over the limit (64 MiB for an index) is not built in tests. */
    if (size > limit) return undefined
    const buffer = Buffer.alloc(size)
    // A short read (the file shrank meanwhile) leaves a truncated index, which reads as invalid.
    return buffer.subarray(0, readSync(descriptor, buffer, 0, size, 0))
  } finally {
    closeSync(descriptor)
  }
}

/** The identity of an index file as last written: size, modification and change times in nanoseconds, inode. */
function indexStamp(info: BigIntStats): string {
  return `${String(info.size)} ${String(info.mtimeNs)} ${String(info.ctimeNs)} ${String(info.ino)}`
}

/**
 * Whether the index of the git folder `gitDir` may list a gitlink (a nested
 * repository entry, mode 160000). The index is read the way git reads it
 * (versions 2 to 4, extended flags, path compression, SHA-1 or SHA-256 object
 * names: both sizes are tried, and an index that reads as a gitlink under
 * either counts). An index this check cannot read completely, a split index
 * (its entries live in another file) and a sparse index (a folder entry can
 * hide gitlinks) count as listing one: a wrong yes costs one more guarded
 * name, a wrong no would cost the guard. A missing index lists nothing (git
 * reads it as empty); inside a guarded git folder it cannot appear later.
 *
 * The guard entries are derived on every file-tool write and several times
 * per confined command, so the answer is remembered per git folder for as
 * long as the index file keeps its size, modification and change times (in
 * nanoseconds) and inode: git replaces the index through a lock file and a
 * rename, which changes the inode, and a write in place changes the times.
 * An index changed within the last seconds is read every time.
 * Only this one answer is remembered; every other part of the derivation is
 * read from disk each time. With `fresh` the index is read whatever is
 * remembered (and the new answer is remembered): the times of a file can be
 * set back by a process that can write it, so an answer a host process acts
 * on is never taken from memory.
 */
function indexMayListGitlink(gitDir: string, fresh: boolean): boolean {
  const index = join(gitDir, 'index')
  let info: BigIntStats | undefined
  /* v8 ignore start -- an index that exists but cannot be inspected cannot be ruled out. */
  try {
    info = lstatSync(index, { bigint: true, throwIfNoEntry: false })
  } catch {
    return true
  }
  /* v8 ignore stop */
  if (info === undefined) return false
  if (!info.isFile()) return true
  const folder = gitGuardComparablePath(gitDir)
  const stamp = indexStamp(info)
  const known = indexAnswers.get(folder)
  if (!fresh && known !== undefined && known.stamp === stamp) return known.answer
  const bytes = readBytes(index, INDEX_MAX_BYTES)
  /* v8 ignore next -- an index over 64 MiB, or one removed meanwhile. */
  if (bytes === undefined) return true
  const readings = INDEX_HASH_SIZES.map(size => readIndexEntries(bytes, size))
  const answer = readings.includes('maybe') || !readings.includes('none')
  // Remembered only when the file is still the one that was inspected: an
  // index replaced between the two looks is read again by the next call.
  let after: BigIntStats | undefined
  /* v8 ignore start -- only a concurrent removal, replacement or denied look lands here; nothing is remembered then. */
  try {
    after = lstatSync(index, { bigint: true, throwIfNoEntry: false })
  } catch {
    return answer
  }
  if (after === undefined || !after.isFile() || indexStamp(after) !== stamp) return answer
  /* v8 ignore stop */
  // An index written within the last seconds (or dated in the future) is not
  // remembered: a second write in the same clock tick, or on a file system
  // with coarse times and no stable inode, could keep the size and times.
  if (BigInt(Date.now()) * 1_000_000n - info.mtimeNs < INDEX_SETTLED_NS) return answer
  /* v8 ignore start -- more git folders than the bound are not built in tests. */
  if (indexAnswers.size >= INDEX_ANSWERS_MAX && !indexAnswers.has(folder)) indexAnswers.clear()
  /* v8 ignore stop */
  indexAnswers.set(folder, { stamp, answer })
  return answer
}

/**
 * One reading of a git index with a given object name size: `maybe` when it
 * lists a gitlink (or something that can hide one), `none` when it lists
 * none, `invalid` when the bytes are not an index of that shape.
 */
function readIndexEntries(bytes: Buffer, hashSize: number): 'maybe' | 'none' | 'invalid' {
  if (bytes.length < 12 + hashSize || bytes.toString('latin1', 0, 4) !== 'DIRC') return 'invalid'
  const version = bytes.readUInt32BE(4)
  if (version < 2 || version > 4) return 'invalid'
  const count = bytes.readUInt32BE(8)
  const end = bytes.length - hashSize
  // Everything before the trailing checksum: a path NUL must lie in here.
  const body = bytes.subarray(0, end)
  // Stat data (the mode at byte 24), the object name, then 16 bits of flags.
  const flagsAt = 40 + hashSize
  let found = false
  let offset = 12
  for (let entry = 0; entry < count; entry++) {
    if (offset + flagsAt + 2 > end) return 'invalid'
    const type = bytes.readUInt32BE(offset + 24) & 0o170000
    if (type === 0o160000 || type === 0o040000) found = true
    const flags = bytes.readUInt16BE(offset + flagsAt)
    // An extended entry (any version, as git reads it) carries 16 more bits of flags.
    let name = offset + flagsAt + ((flags & 0x4000) === 0 ? 2 : 4)
    if (name > end) return 'invalid'
    if (version === 4) {
      // A varint (how much of the previous path to keep), then the rest of the path and a NUL; no padding.
      while (name < end && (bytes.readUInt8(name) & 0x80) !== 0) name++
      const nul = body.indexOf(0, name + 1)
      if (nul < 0) return 'invalid'
      offset = nul + 1
    } else {
      let length = flags & 0x0fff
      if (length === 0x0fff) {
        const nul = body.indexOf(0, name)
        if (nul < 0) return 'invalid'
        length = nul - name
      }
      // The path and one to eight NULs, to a multiple of eight bytes.
      const size = (name - offset + length + 8) & ~7
      if (offset + size > end) return 'invalid'
      offset += size
    }
  }
  // Extensions (a signature and a size each) up to the trailing checksum, as git walks them.
  while (end - offset >= 8) {
    if (bytes.toString('latin1', offset, offset + 4) === 'link') return 'maybe'
    const size = bytes.readUInt32BE(offset + 4)
    if (size > end - offset - 8) return 'invalid'
    offset += 8 + size
  }
  return found ? 'maybe' : 'none'
}

/**
 * Canonical spelling of an absolute path: its real path, or for a path that
 * does not exist (yet) the real path of its deepest existing ancestor
 * followed by the missing names, so a missing include target below a linked
 * folder is named where a write would land.
 */
function canonical(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const parent = dirname(path)
    /* v8 ignore start -- a filesystem root always resolves; this only ends the recursion. */
    if (parent === path) return path
    /* v8 ignore stop */
    return join(canonical(parent), basename(path))
  }
}

/** One `key = value` of a git settings text. */
interface GitConfigValue {
  /** The section name in lower case, without its subsection (`include`, `includeif`, `submodule`). */
  readonly section: string
  /** The key in lower case. */
  readonly key: string
  /** The value after quotes, escapes, comments and continuations; null for a bare key (no `=`). */
  readonly value: string | null
}

/** Whitespace as the kit runner's settings reader counts it (git's own set plus `\v` and `\f`). */
const isConfigSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f'
const isConfigKeyChar = (c: string): boolean => /^[A-Za-z0-9-]$/u.test(c)

/**
 * The values of a git settings text (`.git/config`, an included file,
 * `.gitmodules`), lexed the way git's own config reader lexes them (config.c
 * `get_base_var`, `get_value`, `parse_value`), as the kit runner's reader
 * does too: a key may follow `]` on the header line, `#` and `;` start a
 * comment outside quotes, quoted segments keep their spaces and take the
 * escapes `\\`, `\"`, `\n`, `\t` and `\b`, a backslash at the end of a line
 * continues the value on the next one, and unquoted trailing spaces are
 * dropped. Text git would refuse (git then fails on the whole file) is read
 * on as far as it goes: a malformed line is skipped, a malformed header keeps
 * the previous section, an unknown escape reads as its character and an
 * unterminated quote ends at the line end. The guard only adds entries from
 * these values, so a lenient reading guards more, never less.
 */
function gitConfigValues(source: string): GitConfigValue[] {
  const text = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).replace(/\r\n/gu, '\n')
  let pos = 0
  /** The next character; the end of the text reads as a newline. */
  const next = (): string => pos < text.length ? text[pos++] as string : '\n'
  const skipLine = (): void => {
    while (pos < text.length && text[pos] !== '\n') pos++
  }
  /** Skip the rest of a malformed line (unless `c` already ended it); always undefined. */
  const fail = (c: string): undefined => {
    if (c !== '\n') skipLine()
    return undefined
  }

  /** After `[`: the section name of a well-formed header, its `]` consumed; undefined otherwise. */
  const readHeader = (): string | undefined => {
    let name = ''
    let c = ''
    for (;;) {
      c = next()
      if (c === ']') return name.toLowerCase()
      if (isConfigSpace(c)) break
      if (!isConfigKeyChar(c) && c !== '.') return fail(c)
      name += c
    }
    // A subsection: spaces, a quoted name (backslash takes the next character), then `]`.
    while (c !== '\n' && isConfigSpace(c)) c = next()
    if (c !== '"') return fail(c)
    for (;;) {
      c = next()
      if (c === '\n') return undefined
      if (c === '"') break
      if (c === '\\' && next() === '\n') return undefined
    }
    c = next()
    return c === ']' ? name.toLowerCase() : fail(c)
  }

  /** After `=`: the value up to the end of its (last continued) line. */
  const readValue = (): string => {
    let quote = false
    let comment = false
    let trimLength = 0
    let value = ''
    for (;;) {
      let c = next()
      if (c === '\n') return trimLength > 0 ? value.slice(0, trimLength) : value
      if (comment) continue
      if (isConfigSpace(c) && !quote) {
        if (trimLength === 0) trimLength = value.length
        if (value.length > 0) value += c
        continue
      }
      if (!quote && (c === ';' || c === '#')) {
        comment = true
        continue
      }
      trimLength = 0
      if (c === '\\') {
        c = next()
        // A backslash at the end of a line continues the value.
        if (c === '\n') continue
        if (c === 't') c = '\t'
        else if (c === 'b') c = '\b'
        else if (c === 'n') c = '\n'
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

  const values: GitConfigValue[] = []
  let section = ''
  while (pos < text.length) {
    const c = next()
    if (isConfigSpace(c)) continue
    if (c === '#' || c === ';') {
      skipLine()
      continue
    }
    if (c === '[') {
      section = readHeader() ?? section
      continue
    }
    if (!/^[A-Za-z]$/u.test(c)) {
      skipLine()
      continue
    }
    let key = c
    while (pos < text.length && isConfigKeyChar(text[pos] as string)) key += next()
    while (text[pos] === ' ' || text[pos] === '\t') pos++
    if (pos >= text.length || text[pos] === '\n') {
      values.push({ section, key: key.toLowerCase(), value: null })
      continue
    }
    if (text[pos] !== '=') {
      skipLine()
      continue
    }
    pos++
    values.push({ section, key: key.toLowerCase(), value: readValue() })
  }
  return values
}

/**
 * The include targets named by one git settings text: every `path` value in
 * an `[include]` or `[includeIf "..."]` section, read as git reads settings
 * (quotes, escapes, comments, continuation lines) and resolved the way git
 * resolves them (relative to the settings file, `~/` to the home folder, an
 * `:(optional)` prefix dropped). Conditions are ignored: a guard covers every
 * file the settings could include.
 * @param text - the settings file content.
 * @param file - the settings file path (relative includes resolve against its folder).
 * @returns the absolute include targets, in file order.
 */
export function gitIncludeTargets(text: string, file: string): string[] {
  const targets: string[] = []
  for (const { section, key, value: raw } of gitConfigValues(text)) {
    if ((section !== 'include' && section !== 'includeif') || key !== 'path' || raw === null) continue
    let value = raw
    if (value.startsWith(':(optional)')) value = value.slice(':(optional)'.length)
    if (value.length === 0) continue
    if (value === '~' || value.startsWith('~/')) value = join(homedir(), value.slice(1))
    targets.push(isAbsolute(value) ? resolve(value) : resolve(dirname(file), value))
  }
  return targets
}

/**
 * Where one per-call read-only path lies: as spelled and as it resolves.
 * @throws {SandboxInvalidRootError} The path is not absolute or is a writable root itself.
 */
function readOnlyTarget(path: string, comparableRoots: readonly string[]): { lexical: string; real: string } {
  if (!isAbsolute(path)) throw new SandboxInvalidRootError(path, 'expected an absolute path', 'read-only path')
  const lexical = resolve(path)
  const real = canonical(lexical)
  if (comparableRoots.includes(gitGuardComparablePath(real))) {
    throw new SandboxInvalidRootError(path, 'a writable root cannot be read-only as a whole; name a path inside it', 'read-only path')
  }
  return { lexical, real }
}

/**
 * Check a policy's per-call read-only paths without deriving the entries:
 * the same refusals {@link gitGuardEntries} makes, for a backend that does
 * not derive entries on some path (a Landlock wrap), so an invalid path
 * stops the call on every backend.
 * @param roots - the canonical writable roots the backend grants to the
 *   confined process (the Windows rung passes the workspace root alone).
 * @param readOnlyPaths - the policy's per-call read-only paths.
 * @throws {SandboxInvalidRootError} A path is not absolute or is a writable root itself.
 */
export function assertReadOnlyPaths(roots: readonly string[], readOnlyPaths: readonly string[] = []): void {
  if (readOnlyPaths.length === 0) return
  const comparableRoots = roots.map(root => gitGuardComparablePath(root))
  for (const path of readOnlyPaths) readOnlyTarget(path, comparableRoots)
}

/**
 * The guard entries for a set of workspace-owned writable roots: the paths a
 * confined child must not write so that no host git call in those roots can
 * be made to start a program (see the module comment for the exact list).
 * Paths outside every root are never listed (they are read-only for children
 * already), and neither is a path a listed tree already covers. The result
 * is deduplicated and ordered parent before child.
 * @param roots - canonical workspace-owned writable roots (the workspace and
 *   its explicit extra directories, as `workspaceWritableRoots` returns them).
 * @param readOnlyPaths - absolute paths that stay read-only for this call
 *   (`SandboxExecutionPolicy.readOnlyPaths`): each one inside a root is
 *   listed as a tree (a folder, or a name that does not exist yet) or a file,
 *   with anchors like any other entry; one outside every root is skipped.
 * @param options - `freshIndex`: read every git index again instead of using
 *   the answer remembered for an unchanged index file (see the module
 *   comment). For the derivation behind an answer a host process acts on
 *   (`SandboxProvider.guardRepositoryMetadata`); the per-call derivations of
 *   the fence and the wraps leave it off.
 * @returns the guard entries, each marked with whether it exists now.
 * @throws {SandboxInvalidRootError} A read-only path is not absolute or is a
 *   writable root itself (it could not be held, so the call must not run).
 */
export function gitGuardEntries(
  roots: readonly string[],
  readOnlyPaths: readonly string[] = [],
  options: { readonly freshIndex?: boolean } = {},
): GitGuardEntry[] {
  const freshIndex = options.freshIndex === true
  const comparableRoots = roots.map(root => gitGuardComparablePath(root))
  const entries = new Map<string, GitGuardEntry>()
  const gitFolders = new Set<string>()
  // Paths as git spells them before links resolve (an include target, a
  // pointer target, a submodule checkout's .git): the folders on the way
  // are anchored too, since a link among them could be repointed.
  const routes = new Set<string>()
  let modulesBudget = MODULES_MAX_FOLDERS

  const insideRoots = (path: string): boolean => {
    const comparable = gitGuardComparablePath(path)
    return comparableRoots.some(root => within(comparable, root))
  }
  const isRoot = (path: string): boolean => comparableRoots.includes(gitGuardComparablePath(path))
  /** The roots strictly holding a comparable path. */
  const holdingRoots = (comparable: string): string[] => comparableRoots.filter(root => root !== comparable && within(comparable, root))
  const add = (path: string, kind: GitGuardKind): void => {
    if (!insideRoots(path)) return
    const key = gitGuardComparablePath(path)
    // A root is never guarded itself, except that a root nested inside
    // another one is anchored (the outer root could move it aside).
    if (comparableRoots.includes(key) && (kind !== 'anchor' || holdingRoots(key).length === 0)) return
    // The first listing of a path wins (and already listed a link's target).
    if (entries.has(key)) return
    const found = kindOf(path)
    // A linked settings file or hook folder is written through its target:
    // guard the target too when it lies inside a root.
    if (found === 'link') {
      const target = canonical(path)
      if (gitGuardComparablePath(target) !== key) add(target, kind)
    }
    entries.set(key, { path, kind, exists: found !== undefined, link: found === 'link' })
  }

  const scanIncludes = (file: string, depth: number): void => {
    // A linked settings file is read through its link; git resolves its
    // relative includes against the path it opened.
    if (depth > INCLUDE_MAX_DEPTH || kindOf(canonical(file)) !== 'file') return
    for (const target of gitIncludeTargets(readSmall(file, SETTINGS_MAX_BYTES), file)) {
      routes.add(target)
      const real = canonical(target)
      if (!insideRoots(real)) continue
      const known = entries.has(gitGuardComparablePath(real))
      add(real, 'file')
      if (!known) scanIncludes(real, depth + 1)
    }
  }

  const followPointer = (file: string, prefix: RegExp): string | undefined => {
    const value = String(prefix.exec(readSmall(file, POINTER_MAX_BYTES))?.[1] ?? '').trim()
    if (value.length === 0) return undefined
    const lexical = resolve(dirname(file), value)
    routes.add(lexical)
    const target = canonical(lexical)
    const found = kindOf(target)
    if (found === 'dir') return target
    // Not a folder yet: a child that turned a missing name (or a file it
    // replaced) into a folder would choose what git reads there. Held by
    // name; object backends see a missing tree as a gap.
    if (found === undefined) add(target, 'tree')
    else if (found === 'file') add(target, 'file')
    return undefined
  }

  function walkModules(folder: string, depth: number): void {
    if (depth > MODULES_MAX_DEPTH) return
    let names: string[]
    /* v8 ignore start -- the folder was just seen by lstat; only a concurrent
       removal or a denied listing lands here, and then nothing more is listed. */
    try {
      names = readdirSync(folder)
    } catch {
      return
    }
    /* v8 ignore stop */
    for (const name of names) {
      if (modulesBudget <= 0) return
      const child = join(folder, name)
      if (kindOf(child) !== 'dir') continue
      modulesBudget--
      // A submodule git folder holds HEAD; a folder without one is a path
      // segment of a submodule name that contains slashes.
      if (kindOf(join(child, 'HEAD')) === 'file') addGitFolder(child)
      else walkModules(child, depth + 1)
    }
  }

  /**
   * One git folder: the whole folder as a tree (a root that is itself a git
   * folder instead gets its git names, since the root stays writable), the
   * targets of linked settings, the included settings files, the common
   * folder, and the submodule git folders below it (for their own includes
   * and common folders; the tree already covers them).
   */
  function addGitFolder(folder: string): void {
    if (!insideRoots(folder)) return
    const key = gitGuardComparablePath(folder)
    if (gitFolders.has(key)) return
    gitFolders.add(key)
    if (isRoot(folder)) {
      for (const name of ['HEAD', 'config', 'config.worktree', 'commondir']) add(join(folder, name), 'file')
      for (const name of ['.git', 'info', 'hooks', 'modules', 'worktrees']) add(join(folder, name), 'tree')
    } else {
      add(folder, 'tree')
    }
    for (const [name, kind] of LINKED_SETTINGS) {
      const path = join(folder, name)
      if (kindOf(path) === 'link') add(canonical(path), kind)
    }
    scanIncludes(join(folder, 'config'), 1)
    scanIncludes(join(folder, 'config.worktree'), 1)
    if (kindOf(join(folder, 'commondir')) === 'file') {
      const common = followPointer(join(folder, 'commondir'), /^(.*)$/mu)
      if (common !== undefined) addGitFolder(common)
    }
    if (kindOf(join(folder, 'modules')) === 'dir') walkModules(join(folder, 'modules'), 1)
  }

  /**
   * One work tree: its `.git` entry (folder, `gitdir:` file or link), its
   * `.gitmodules` and, through it, the `.git` entries of its registered
   * submodule checkouts (a submodule `.git` file could otherwise be
   * repointed at a folder the child controls). Returns whether a `.git`
   * entry was found.
   */
  function scanWorktree(dir: string, depth: number): boolean {
    const dotGit = join(dir, '.git')
    /** The git folder of this work tree, when there is one now (its index tells whether gitlinks exist). */
    let gitDir: string | undefined
    switch (kindOf(dotGit)) {
      case 'dir':
        gitDir = dotGit
        addGitFolder(dotGit)
        break
      case 'file': {
        add(dotGit, 'file')
        gitDir = followPointer(dotGit, /^gitdir:\s*(.*)$/mu)
        if (gitDir !== undefined) addGitFolder(gitDir)
        break
      }
      case 'link': {
        // The link itself is guarded by name (fence, Seatbelt); a backend
        // that follows links protects the folder it names instead. The
        // folder is listed first, so it stays a tree rather than the file
        // entry `add` would derive from the link.
        const target = canonical(dotGit)
        if (kindOf(target) === 'dir') {
          gitDir = target
          addGitFolder(target)
        }
        add(dotGit, 'file')
        break
      }
      case undefined:
        return false
    }
    // `.gitmodules` decides which nested repositories are registered
    // submodules, for this derivation and for a host process that reads it
    // afterwards (a kit runner reads it again once the guard holds): held
    // like a settings file, both readings are of the same file. A missing
    // one is listed only when the index may list a gitlink: without one a
    // new `.gitmodules` registers nothing git or the runner would follow
    // (the index lies in the guarded git folder, so no gitlink can be added
    // later), and an object backend, which cannot hold a missing name, would
    // otherwise be partial for every repository without submodules. Without
    // a git folder now (a pointer to a missing folder, which is held by name
    // and is a gap itself) nothing reads it. A git folder that is itself a
    // writable root holds its index by no name, so it counts as listing a
    // gitlink. A folder of that name (or a link to one) is anchored: it
    // cannot be swapped for a file. A linked `.gitmodules` is read through
    // its link, like a linked settings file.
    const modules = join(dir, '.gitmodules')
    const modulesKind = kindOf(modules)
    const modulesTarget = modulesKind === 'link' ? kindOf(canonical(modules)) : modulesKind
    if (modulesTarget === 'dir') add(modules, 'anchor')
    else if (modulesKind !== undefined || (gitDir !== undefined && (isRoot(gitDir) || indexMayListGitlink(gitDir, freshIndex)))) add(modules, 'file')
    if (depth < MODULES_MAX_DEPTH && modulesTarget === 'file') {
      // Read as git and the kit runner read it (comments, quotes, escapes,
      // continuation lines, the key on the header line), so every checkout
      // the runner counts as registered is held here. A `path` key of any
      // section counts: that only guards more.
      for (const { key, value } of gitConfigValues(readSmall(canonical(modules), SETTINGS_MAX_BYTES))) {
        if (key !== 'path' || value === null) continue
        if (modulesBudget <= 0) break
        // The runner drops trailing slashes before it compares.
        const spelled = value.replace(/\/+$/u, '')
        const checkout = resolve(dir, spelled)
        if (spelled.length === 0 || !insideRoots(checkout) || isRoot(checkout)) continue
        modulesBudget--
        // Git reaches the checkout through the path as spelled (a linked
        // folder on the way could be repointed); its entries are named where
        // they resolve, which is where a write lands.
        routes.add(join(checkout, '.git'))
        const real = canonical(checkout)
        if (!insideRoots(real) || isRoot(real)) continue
        // A registered checkout without a `.git` entry yet (a submodule that
        // was never initialised), or with no folder there at all (missing, a
        // file or a link in its place): the `.git` name is guarded, since a
        // child that created it (or the folder holding it) would point host
        // git at a folder of its choice the moment it appears. A name that
        // does not exist is held by name and is a gap for object backends;
        // the anchor pass holds the checkout name on the way.
        if (kindOf(real) !== 'dir' || !scanWorktree(real, depth + 1)) add(join(real, '.git'), 'file')
      }
    }
    return true
  }

  for (const root of roots) {
    if (scanWorktree(root, 0)) continue
    if (kindOf(join(root, 'HEAD')) === 'file' && kindOf(join(root, 'objects')) === 'dir' && kindOf(join(root, 'refs')) === 'dir') {
      addGitFolder(root)
      continue
    }
    // No repository here (yet): the two names that would make the root one
    // are listed whether or not they exist, so name-matching backends refuse
    // to create them and object backends report the gap. A `.git` could be
    // created as a folder, a `gitdir:` file or a link: a tree covers each.
    // A root nested in another root is anchored through these entries like
    // through any other, missing or not: a name-matching backend holds a
    // missing name only while the folders above it stay in place.
    add(join(root, '.git'), 'tree')
    // A folder that happens to be named HEAD (`head` on a file system that
    // folds case) is the person's own folder: as an anchor it cannot be
    // renamed, deleted or replaced by a HEAD file, and its contents keep
    // their own rules. A file, a link or a missing name is held as a file.
    add(join(root, 'HEAD'), kindOf(join(root, 'HEAD')) === 'dir' ? 'anchor' : 'file')
  }

  // Per-call read-only paths: named where a write would land, and also as
  // spelled (a linked folder on the way could otherwise be repointed).
  for (const path of readOnlyPaths) {
    const { lexical, real } = readOnlyTarget(path, comparableRoots)
    if (!insideRoots(real)) continue
    routes.add(lexical)
    add(real, kindOf(real) === 'file' ? 'file' : 'tree')
  }

  // A pointer or include target whose own name is a link (`gitdir: linked`,
  // an included file that is a link): the link is guarded by name, as a
  // linked `.git` is, so it cannot be repointed; what it names was listed
  // above and keeps its kind.
  for (const route of routes) {
    if (kindOf(route) === 'link') add(route, 'file')
  }

  /** Whether a comparable path lies strictly inside one of the given guarded trees. */
  const inTree = (key: string, trees: readonly string[]): boolean => trees.some(tree => tree !== key && within(key, tree))
  const treeKeys = (): string[] => [...entries.values()].filter(entry => entry.kind === 'tree').map(entry => gitGuardComparablePath(entry.path))

  /** Anchor every folder strictly between the outermost root holding `path` and `path` itself. */
  const anchorAncestors = (path: string): void => {
    const holding = holdingRoots(gitGuardComparablePath(path))
    if (holding.length === 0) return
    const outermost = holding.reduce((shortest, root) => root.length < shortest.length ? root : shortest)
    for (let folder = dirname(path); ; folder = dirname(folder)) {
      const key = gitGuardComparablePath(folder)
      if (key === outermost || !within(key, outermost)) return
      add(folder, 'anchor')
    }
  }

  // Anchors for every entry and route outside a guarded tree (a tree
  // already holds what is below it). An anchored link adds its target, which
  // needs anchors of its own, so this repeats until nothing new appears.
  let settled = -1
  while (settled !== entries.size) {
    settled = entries.size
    const trees = treeKeys()
    for (const path of [...[...entries.values()].map(entry => entry.path), ...routes]) {
      const key = gitGuardComparablePath(path)
      if (!inTree(key, trees)) anchorAncestors(path)
    }
  }

  // A path inside a guarded tree needs no entry of its own: the tree covers
  // it on every backend, present or future.
  const trees = treeKeys()
  return [...entries.entries()]
    .filter(([key]) => !inTree(key, trees))
    .map(([, entry]) => entry)
    .sort((left, right) => left.path.length - right.path.length || (left.path < right.path ? -1 : 1))
}

/**
 * The entries a backend that protects existing file objects (bind mounts,
 * Windows security descriptors) cannot hold: a missing entry outside every
 * guarded tree (the child could create it, and git would read it) and a link,
 * an anchor included (protecting it would protect its target instead, so the
 * child could replace or repoint the link). Name-matching backends (Seatbelt,
 * the fence) hold these too. A backend that leaves any of them open must
 * report partial enforcement for the repository-metadata guard.
 * @param entries - the guard entries ({@link gitGuardEntries}).
 * @returns the entries such a backend leaves writable.
 */
export function gitGuardGaps(entries: readonly GitGuardEntry[]): GitGuardEntry[] {
  return entries.filter(entry => !entry.exists || entry.link)
}

/**
 * Whether a guard forbids a file mutation at `target`: the target is a
 * guarded file, tree or anchor, or lies in a guarded tree (or below a
 * guarded file name; never merely inside an anchor, whose contents keep
 * their own rules), or is a folder that holds a guarded path (deleting or
 * moving it would take the guarded path along). A writable root itself is never
 * refused for holding guarded paths: it cannot be deleted or moved through
 * the fence, and writing to it fails on its file type.
 * @param entries - the guard entries ({@link gitGuardEntries}).
 * @param target - the canonical absolute target of the mutation.
 * @param roots - the writable roots the entries were computed for.
 * @returns whether the mutation must be refused.
 */
export function gitGuardCovers(entries: readonly GitGuardEntry[], target: string, roots: readonly string[] = []): boolean {
  const comparableTarget = gitGuardComparablePath(target)
  const isRoot = roots.some(root => gitGuardComparablePath(root) === comparableTarget)
  return entries.some((entry) => {
    const guarded = gitGuardComparablePath(entry.path)
    if (entry.kind === 'anchor' ? comparableTarget === guarded : within(comparableTarget, guarded)) return true
    return !isRoot && within(guarded, comparableTarget)
  })
}
