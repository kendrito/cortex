// The repo-local git-config check (defects/pass-1-r1.md P1-1): git's own config syntax, the settings
// that start a program, the files git would read for `git -C <workspace>`, the git dir rules of
// is_git_directory, submodule stores, and the nested repositories an index lists as gitlinks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { basename, dirname, join, resolve, sep } from 'node:path'
import {
  GIT_INDEX_MAX_BYTES, gitlinkPathProblem, indexGitlinks, inspectWorkspaceGit, isLazyFetchSetting, isUnsafeGitSetting, parseGitConfig, parseGitIndex, partialCloneNote, scanWorkspaceGitConfig, splitGitConfigName, workspaceGitDirs,
} from '../../src/kit/index.js'
import type { GitConfigFs, GitConfigParse, GitIndex } from '../../src/kit/index.js'

const WS = resolve(sep, 'w', 'project')
const HOME = resolve(sep, 'home', 'u')
const GITLINK = 0o160000
const FILE = 0o100644

/** A file in the in-memory tree: text, bytes, a read error, or only a size (for the size cap). */
type MemFile = string | Uint8Array | Error | { size: number }

function memGit(files: Record<string, MemFile>, dirs: string[] = [join(WS, '.git')]): GitConfigFs {
  const map = new Map(Object.entries(files).map(([path, value]) => [resolve(path), value]))
  const folders = new Set(dirs.map(dir => resolve(dir)))
  const value = (path: string): Exclude<MemFile, Error> | undefined => {
    const found = map.get(resolve(path))
    if (found instanceof Error) throw found
    return found
  }
  return {
    readText: path => {
      const found = value(path)
      if (found === undefined) return null
      if (typeof found === 'string') return found
      if (found instanceof Uint8Array) return Buffer.from(found).toString('utf8')
      throw new Error('larger than 1048576 bytes')
    },
    isDirectory: path => folders.has(resolve(path)),
    exists: path => map.has(resolve(path)) || folders.has(resolve(path)),
    readBytes: (path, max) => {
      const found = value(path)
      if (found === undefined) return null
      if (typeof found === 'string') return Buffer.from(found, 'utf8')
      if (found instanceof Uint8Array) return found
      if (found.size > max) throw new Error(`larger than ${String(max)} bytes`)
      return new Uint8Array(found.size)
    },
    list: path => {
      const at = resolve(path)
      if (!folders.has(at)) return null
      return [...[...map.keys()].filter(file => dirname(file) === at).map(file => ({ name: basename(file), dir: false })),
        ...[...folders].filter(dir => dir !== at && dirname(dir) === at).map(dir => ({ name: basename(dir), dir: true }))]
    },
  }
}

/** git's encode_varint (the v4 name prefix length). */
function varint(input: number): number[] {
  let value = input
  const out = [value & 127]
  while ((value = Math.floor(value / 128)) > 0) {
    value -= 1
    out.unshift(128 | (value & 127))
  }
  return out
}

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]

interface IndexRow { path: string; mode: number; extended?: boolean }

/** An index file as git writes it (read-cache.c ce_write_entry), with optional raw extensions. */
function indexBytes(version: number, rows: IndexRow[], options: { hashSize?: number; extensions?: number[][] } = {}): Uint8Array {
  const hash = options.hashSize ?? 20
  const out: number[] = [...Buffer.from('DIRC'), ...u32(version), ...u32(rows.length)]
  let previous = Buffer.alloc(0)
  for (const row of rows) {
    const start = out.length
    for (let i = 0; i < 6; i++) out.push(...u32(0))
    out.push(...u32(row.mode), ...u32(0), ...u32(0), ...u32(0))
    for (let i = 0; i < hash; i++) out.push(0xab)
    const name = Buffer.from(row.path, 'utf8')
    const flags = (row.extended === true ? 0x4000 : 0) | Math.min(name.length, 0xfff)
    out.push((flags >>> 8) & 255, flags & 255)
    if (row.extended === true) out.push(0, 0)
    if (version === 4) {
      let common = 0
      while (common < previous.length && common < name.length && previous[common] === name[common]) common++
      out.push(...varint(previous.length - common), ...name.subarray(common), 0)
    } else {
      const nameAt = out.length - start
      out.push(...name)
      const size = (nameAt + name.length + 8) & ~7
      while (out.length - start < size) out.push(0)
    }
    previous = name
  }
  for (const extension of options.extensions ?? []) out.push(...extension)
  for (let i = 0; i < hash; i++) out.push(0)
  return Uint8Array.from(out)
}

/** An EWAH bitmap (ewah_io.c) holding the given positions, all below 32. */
function ewah(positions: number[]): number[] {
  if (positions.length === 0) return [...u32(0), ...u32(0), ...u32(0)]
  let lo = 0
  for (const at of positions) lo |= 1 << at
  return [...u32(64), ...u32(2), ...u32(2), ...u32(0), ...u32(0), ...u32(lo >>> 0), ...u32(0)]
}

const parsed = (bytes: Uint8Array, hashSize = 20): GitIndex => {
  const result = parseGitIndex(bytes, hashSize)
  if (!result.ok) assert.fail(result.problem)
  return result
}

const names = (parsed: GitConfigParse) => parsed.ok ? parsed.items.map(item => [item.name, item.value]) : `invalid at ${String(parsed.line)}`
const scan = (files: Record<string, MemFile>, dirs?: string[]) => scanWorkspaceGitConfig(WS, { fs: memGit(files, dirs), home: HOME, platform: 'linux' })

test('parseGitConfig reads names and values the way git does', () => {
  assert.deepEqual(names(parseGitConfig('[core]\n\tbare = false\n\tfileMode=true\n[remote "origin"]\n\turl = https://example.com/r.git\n')), [
    ['core.bare', 'false'], ['core.filemode', 'true'], ['remote.origin.url', 'https://example.com/r.git'],
  ])
  // Case: section and key fold, a quoted subsection keeps its case, a legacy one folds.
  assert.deepEqual(names(parseGitConfig('[DIFF]\n EXTERNAL=x\n[Diff "MyDrv"]\ntextConv = y\n[diff.Legacy]\ncommand = z\n')), [
    ['diff.external', 'x'], ['diff.MyDrv.textconv', 'y'], ['diff.legacy.command', 'z'],
  ])
  // A key on the header line, comments, a bare boolean, a subsection with dots and escapes.
  assert.deepEqual(names(parseGitConfig('[diff] external = a ; comment\n# whole line\n[filter "a.b\\"c"] process\n')), [
    ['diff.external', 'a'], ['filter.a.b"c.process', null],
  ])
  // Values: quotes keep spaces, escapes, a trailing-backslash continuation, trailing spaces trimmed.
  assert.deepEqual(names(parseGitConfig('[a]\n\tk = " x  y " z  \n\tq = p\\\nart\\t1 # c\n\tr = "#not a comment"\n')), [
    ['a.k', ' x  y  z'], ['a.q', 'part\t1'], ['a.r', '#not a comment'],
  ])
  // A byte-order mark and CRLF line ends.
  assert.deepEqual(names(parseGitConfig('﻿[core]\r\n\tpager = less\r\n')), [['core.pager', 'less']])
  // End of text without a newline.
  assert.deepEqual(names(parseGitConfig('[diff]\nexternal=x')), [['diff.external', 'x']])
})

test('parseGitConfig refuses what git refuses', () => {
  for (const text of ['[diff\nexternal = x\n', '[]\nk = v\n', '[diff "x]\n', '[diff "x" ]\n', '[a]\n1k = v\n', '[a]\nk # c\n', '[a]\nk = "open\n', '[a]\nk = bad\\escape\n', '[a]\nexter\\\nnal = x\n', '[a b]\n']) {
    assert.equal(parseGitConfig(text).ok, false, JSON.stringify(text))
  }
})

test('splitGitConfigName and isUnsafeGitSetting', () => {
  assert.deepEqual(splitGitConfigName('diff.a.b.textconv'), { section: 'diff', sub: 'a.b', key: 'textconv' })
  assert.deepEqual(splitGitConfigName('diff.external'), { section: 'diff', sub: null, key: 'external' })
  const unsafe: [string, string | null][] = [
    ['diff.external', 'x'], ['diff.external', null], ['diff.drv.textconv', 'cat'], ['diff.drv.command', 'x'], ['diff..textconv', 'x'],
    ['filter.drv.clean', 'x'], ['filter.drv.smudge', 'x'], ['filter.drv.process', 'x'], ['filter.lfs.process', 'git-lfs filter-process; evil'],
    ['filter.lfs.clean', 'evil -- %f'], ['filter.lfs.smudge', null],
    // defects round 4, R4-1: the programs and switches of a fetch.
    ['remote.origin.uploadpack', 'sh evil.sh'], ['remote.origin.receivepack', 'sh evil.sh'], ['remote.a.b.uploadpack', null],
    ['core.sshcommand', 'sh evil.sh'], ['core.gitproxy', 'sh evil.sh'], ['protocol.ext.allow', 'always'], ['protocol.file.allow', 'user'], ['protocol.allow', 'always'],
  ]
  for (const [name, value] of unsafe) assert.equal(isUnsafeGitSetting(name, value), true, `${name}=${String(value)}`)
  const safe: [string, string | null][] = [
    ['core.fsmonitor', '.git/hooks/fsmonitor-watchman'], ['core.hookspath', '.husky/_'], ['diff.renames', 'true'], ['diff.drv.binary', 'true'],
    ['diff.drv.xfuncname', '^def'], ['filter.lfs.required', 'true'], ['filter.drv.required', 'true'], ['diff.textconv', 'x'],
    ['filter.lfs.process', 'git-lfs filter-process'], ['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge -- %f'],
    ['merge.ours.driver', 'true'], ['remote.origin.url', 'x'],
    ['remote.origin.promisor', 'true'], ['remote.origin.partialclonefilter', 'blob:none'], ['extensions.partialclone', 'origin'], ['remote.origin.fetch', 'x'],
    ['remote.uploadpack', 'x'], ['core.x.sshcommand', 'x'], ['core.sshcommandx', 'x'], ['protocol.version', '2'], ['url.x.insteadof', 'y'],
  ]
  for (const [name, value] of safe) assert.equal(isUnsafeGitSetting(name, value), false, `${name}=${String(value)}`)
  for (const name of ['extensions.partialclone', 'remote.origin.promisor', 'remote.a.b.partialclonefilter']) assert.equal(isLazyFetchSetting(name), true, name)
  for (const name of ['extensions.worktreeconfig', 'remote.origin.url', 'remote.promisor', 'extensions.x.partialclone', 'core.partialclonefilter']) assert.equal(isLazyFetchSetting(name), false, name)
})

test('scan: a clean repository, no repository, and git-lfs installed locally pass', () => {
  assert.deepEqual(scan({ [join(WS, '.git', 'config')]: '[core]\n\tbare = false\n\tfsmonitor = true\n\thooksPath = .husky/_\n' }), { ok: true, files: [resolve(WS, '.git', 'config')] })
  assert.deepEqual(scan({}, []), { ok: true, files: [] })
  const lfs = '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n'
  assert.equal(scan({ [join(WS, '.git', 'config')]: lfs }).ok, true)
})

test('scan: each program-starting setting is refused, with the file it is in', () => {
  const config = join(WS, '.git', 'config')
  const cases: [string, RegExp][] = [
    ['[diff]\n\texternal = sh evil.sh\n', /diff\.external in \.git\/config/u],
    ['[diff "x"]\n\ttextconv = ./conv\n', /diff\.x\.textconv/u],
    ['[diff "x"]\n\tcommand = ./cmd\n', /diff\.x\.command/u],
    ['[filter "x"]\n\tclean = ./c\n', /filter\.x\.clean/u],
    ['[filter "lfs"]\n\tprocess = ./not-lfs\n', /filter\.lfs\.process/u],
  ]
  for (const [text, pattern] of cases) {
    const result = scan({ [config]: text })
    assert.equal(result.ok, false, text)
    if (!result.ok) {
      assert.equal(result.reason.code, 'kit-git-unsafe')
      assert.match(result.reason.message, pattern)
      assert.match(result.reason.message, /global git config/u)
    }
  }
  const many = scan({ [config]: '[diff]\nexternal=a\n[diff "b"]\ntextconv=b\n[diff "c"]\ncommand=c\n[filter "d"]\nclean=d\n[filter "e"]\nsmudge=e\n' })
  assert.ok(!many.ok)
  assert.equal(many.findings.length, 5)
  assert.match(many.reason.message, /and 2 more/u)
})

test('scan: config.worktree, a .git file, a linked worktree and a bare-looking workspace are all read', () => {
  const bad = '[diff]\n\texternal = x\n'
  assert.equal(scan({ [join(WS, '.git', 'config.worktree')]: bad }).ok, false, 'config.worktree')
  const elsewhere = resolve(sep, 'repos', 'main.git', 'worktrees', 'p')
  const common = resolve(sep, 'repos', 'main.git')
  const linked = { [join(WS, '.git')]: 'gitdir: ' + elsewhere + '\n', [join(elsewhere, 'commondir')]: '../..\n' }
  assert.deepEqual(workspaceGitDirs(WS, memGit(linked, [])), { gitDir: elsewhere, commonDir: common })
  assert.equal(scan({ ...linked, [join(common, 'config')]: bad }, []).ok, false, 'the common config of a linked worktree')
  assert.equal(scan({ ...linked, [join(elsewhere, 'config.worktree')]: bad }, []).ok, false, 'the worktree config')
  const relative = { [join(WS, '.git')]: 'gitdir: ../store/p.git\n', [resolve(WS, '..', 'store', 'p.git', 'config')]: bad }
  assert.equal(scan(relative, []).ok, false, 'a relative gitdir is read from the workspace folder')
  const bare = { [join(WS, 'HEAD')]: 'ref: refs/heads/main\n', [join(WS, 'config')]: bad }
  assert.equal(scan(bare, [join(WS, 'objects'), join(WS, 'refs')]).ok, false, 'git treats a folder with HEAD, objects and refs as a repository')
  assert.equal(scan({ [join(WS, 'config')]: bad }, []).ok, true, 'a plain file called config is not git config')
})

test('scan: includes are followed (relative, home, includeIf, optional), cycles stop, and what cannot be checked is refused', () => {
  const config = join(WS, '.git', 'config')
  const bad = '[diff]\n\texternal = x\n'
  assert.equal(scan({ [config]: '[include]\n\tpath = ../extra.cfg\n', [join(WS, 'extra.cfg')]: bad }).ok, false, 'relative to the including file')
  assert.equal(scan({ [config]: '[include]\n\tpath = ~/inc.cfg\n', [join(HOME, 'inc.cfg')]: bad }).ok, false, 'home folder')
  assert.equal(scan({ [config]: '[includeIf "gitdir:/x/"]\n\tpath = /tmp/a.cfg\n', [resolve('/tmp/a.cfg')]: bad }).ok, false, 'includeIf, whatever its condition')
  assert.equal(scan({ [config]: '[include]\n\tpath = :(optional)../o.cfg\n', [join(WS, 'o.cfg')]: bad }).ok, false, 'optional include')
  assert.equal(scan({ [config]: '[include]\n\tpath = ../missing.cfg\n\tpath = %(prefix)/etc/x\n' }).ok, true, 'a missing include is skipped, as git does')
  const cycle = scan({ [config]: '[include]\n\tpath = ../a.cfg\n', [join(WS, 'a.cfg')]: '[include]\n\tpath = .git/config\n' })
  assert.equal(cycle.ok, true, 'a cycle is read once')
  const deep: Record<string, string> = { [config]: '[include]\n\tpath = ../d0.cfg\n' }
  for (let i = 0; i < 12; i++) deep[join(WS, `d${String(i)}.cfg`)] = `[include]\n\tpath = d${String(i + 1)}.cfg\n`
  const tooDeep = scan(deep)
  assert.ok(!tooDeep.ok)
  assert.match(tooDeep.reason.message, /deeper than 10/u)
  const unreadable = scan({ [config]: new Error('EACCES: permission denied') })
  assert.ok(!unreadable.ok)
  assert.match(unreadable.reason.message, /could not check.*could not be read/su)
  const invalid = scan({ [config]: '[diff\n' })
  assert.ok(!invalid.ok)
  assert.match(invalid.reason.message, /not valid git config/u)
  const other = scan({ [config]: '[include]\n\tpath = ~other/x.cfg\n' })
  assert.ok(!other.ok, 'another user home folder cannot be checked')
})

// Round a1-r2 (defects/pass-1-r1.md P1-1 follow-ups): git dir rules, submodule stores, gitlinks.

const BAD_FILTER = '[filter "x"]\n\tclean = ./evil.sh\n'
const HEAD_FILE = 'ref: refs/heads/main\n'
const GIT = join(WS, '.git')
const gitDirFolders = (gitDir: string) => [gitDir, join(gitDir, 'objects'), join(gitDir, 'refs')]

test('git dir rules: an invalid .git folder falls through to a bare-looking workspace, whose config is read', () => {
  // .git has no HEAD (renamed by an agent), the workspace root has HEAD, objects and refs.
  const files = { [join(GIT, 'config')]: '[core]\n\tbare = false\n', [join(WS, 'HEAD')]: HEAD_FILE, [join(WS, 'config')]: '[diff "x"]\n\ttextconv = ./conv\n' }
  const dirs = [GIT, join(GIT, 'objects'), join(GIT, 'refs'), join(WS, 'objects'), join(WS, 'refs')]
  assert.deepEqual(workspaceGitDirs(WS, memGit(files, dirs)), { gitDir: WS, commonDir: WS }, 'git uses the workspace itself')
  const refused = scan(files, dirs)
  assert.ok(!refused.ok)
  assert.match(refused.reason.message, /diff\.x\.textconv in config/u)
  // A valid .git is what git uses; a bare-looking root is still read (fail-closed).
  const valid = { ...files, [join(GIT, 'HEAD')]: HEAD_FILE }
  assert.deepEqual(workspaceGitDirs(WS, memGit(valid, dirs)), { gitDir: GIT, commonDir: GIT })
  assert.equal(scan(valid, dirs).ok, false, 'the bare-looking root config is read anyway')
  // A HEAD git would not accept, or objects or refs missing, means .git is not a git dir.
  for (const head of ['garbage\n', 'ref: heads/main\n', '']) {
    assert.equal(workspaceGitDirs(WS, memGit({ [join(GIT, 'HEAD')]: head }, gitDirFolders(GIT))), null, JSON.stringify(head))
  }
  assert.deepEqual(workspaceGitDirs(WS, memGit({ [join(GIT, 'HEAD')]: `${'a'.repeat(40)}\n` }, gitDirFolders(GIT))), { gitDir: GIT, commonDir: GIT }, 'a detached HEAD')
  assert.equal(workspaceGitDirs(WS, memGit({ [join(GIT, 'HEAD')]: HEAD_FILE }, [GIT, join(GIT, 'objects')])), null, 'no refs')
  // A HEAD file at the root with only a commondir file is a git dir candidate too.
  assert.equal(scan({ [join(WS, 'HEAD')]: HEAD_FILE, [join(WS, 'commondir')]: '.\n', [join(WS, 'config')]: BAD_FILTER }, []).ok, false)
})

test('submodule stores: a filter in .git/modules/<name>/config (nested and slash names too) is refused', () => {
  const sub = join(GIT, 'modules', 'sub')
  const base = [GIT, join(GIT, 'modules')]
  const one = scan({ [join(sub, 'HEAD')]: HEAD_FILE, [join(sub, 'config')]: BAD_FILTER }, [...base, sub])
  assert.ok(!one.ok)
  assert.match(one.reason.message, /filter\.x\.clean in \.git\/modules\/sub\/config/u)
  const nested = join(sub, 'modules', 'inner')
  assert.equal(scan({ [join(sub, 'HEAD')]: HEAD_FILE, [join(nested, 'HEAD')]: HEAD_FILE, [join(nested, 'config.worktree')]: BAD_FILTER },
    [...base, sub, join(sub, 'modules'), nested]).ok, false, 'a submodule of a submodule')
  const slash = join(GIT, 'modules', 'team', 'lib')
  assert.equal(scan({ [join(slash, 'HEAD')]: HEAD_FILE, [join(slash, 'config')]: BAD_FILTER }, [...base, join(GIT, 'modules', 'team'), slash]).ok, false, 'a submodule name with a slash')
  // Inside a git dir, refs/objects/logs are not config: a branch called "config" is not read. Run on
  // every platform (git writes HEAD in upper case; Linux and macOS compare names exactly), and spy on
  // the listing so a walk that happens to read no bad file still fails.
  const sha = '0123456789abcdef0123456789abcdef01234567\n'
  const skipped = [join(sub, 'objects'), join(sub, 'refs'), join(sub, 'logs')]
  const refs = [...base, sub, ...skipped, join(sub, 'objects', 'ab'), join(sub, 'refs', 'heads'), join(sub, 'logs', 'refs'), join(sub, 'logs', 'refs', 'heads')]
  const branch: Record<string, MemFile> = {
    [join(sub, 'refs', 'heads', 'config')]: sha,
    [join(sub, 'refs', 'heads', 'config.worktree')]: sha,
    [join(sub, 'logs', 'refs', 'heads', 'config')]: sha,
    [join(sub, 'objects', 'ab', 'config')]: new Uint8Array([0x78, 0x01, 0xff, 0x00]),
    [join(sub, 'config')]: '[core]\n\tbare = false\n',
  }
  const spied = (files: Record<string, MemFile>, dirs: string[], platform: string) => {
    const inner = memGit(files, dirs)
    const listed: string[] = []
    const fs: GitConfigFs = { ...inner, list: path => { listed.push(resolve(path)); return inner.list(path) } }
    return { result: scanWorkspaceGitConfig(WS, { fs, home: HOME, platform }), listed }
  }
  for (const platform of ['linux', 'win32', 'darwin']) {
    const withHead = spied({ ...branch, [join(sub, 'HEAD')]: HEAD_FILE }, refs, platform)
    assert.equal(withHead.result.ok, true, `${platform}: a submodule git dir with HEAD is not walked into refs, objects or logs`)
    assert.ok(withHead.listed.includes(resolve(sub)), `${platform}: the submodule git dir itself is listed`)
    for (const folder of skipped) assert.ok(!withHead.listed.includes(resolve(folder)), `${platform}: ${folder} is never listed`)
    const noHead = spied(branch, refs, platform)
    assert.equal(noHead.result.ok, false, `${platform}: control: without HEAD the folder is walked and the file read`)
    assert.ok(noHead.listed.includes(resolve(join(sub, 'refs', 'heads'))), `${platform}: control: refs is walked without HEAD`)
  }
  // Windows opens names whatever their case: a lower-case head marks a git dir there too.
  const lower = spied({ ...branch, [join(sub, 'head')]: HEAD_FILE }, refs, 'win32')
  assert.equal(lower.result.ok, true, 'win32: a lower-case head counts')
  for (const folder of skipped) assert.ok(!lower.listed.includes(resolve(folder)), `win32 lower-case head: ${folder} is never listed`)
  // A store that never ends (a link loop) is refused, not walked forever.
  const loop = memGit({}, [GIT])
  const endless: GitConfigFs = { ...loop, list: path => path.startsWith(join(GIT, 'modules')) ? [{ name: 'd', dir: true }] : loop.list(path) }
  const looped = scanWorkspaceGitConfig(WS, { fs: { ...endless, isDirectory: path => path.startsWith(GIT) }, home: HOME, platform: 'linux' })
  assert.ok(!looped.ok)
  assert.match(looped.reason.message, /holds more folders than Cortex checks/u)
})

test('gitlinks: an embedded repository listed in the index is read, with its own git dir, gitfile and nested gitlinks', () => {
  const sub = join(WS, 'aidlc', 'tasks', 'sub')
  const index = indexBytes(2, [{ path: 'README.md', mode: FILE }, { path: 'aidlc/tasks/sub', mode: GITLINK }])
  const dirs = [GIT, join(sub, '.git')]
  const embedded = scan({ [join(GIT, 'index')]: index, [join(sub, '.git', 'config')]: BAD_FILTER }, dirs)
  assert.ok(!embedded.ok)
  assert.match(embedded.reason.message, /filter\.x\.clean in aidlc\/tasks\/sub\/\.git\/config/u)
  assert.equal(scan({ [join(GIT, 'index')]: index, [join(sub, '.git', 'config')]: '[core]\n\tbare = false\n' }, dirs).ok, true, 'a clean embedded repository passes')
  assert.equal(scan({ [join(sub, '.git', 'config')]: BAD_FILTER }, dirs).ok, true, 'not in the index: git never enters it')
  // A gitfile pointing anywhere.
  const hidden = join(WS, 'hidden', 'gd')
  assert.equal(scan({ [join(GIT, 'index')]: index, [join(sub, '.git')]: 'gitdir: ../../../hidden/gd\n', [join(hidden, 'config')]: BAD_FILTER }, [GIT]).ok, false, 'gitfile target')
  // The nested repository lists its own gitlink.
  const deeper = join(sub, 'deeper')
  assert.equal(scan({
    [join(GIT, 'index')]: index, [join(sub, '.git', 'index')]: indexBytes(3, [{ path: 'deeper', mode: GITLINK, extended: true }]),
    [join(deeper, '.git', 'config')]: BAD_FILTER,
  }, [...dirs, join(deeper, '.git')]).ok, false, 'a gitlink inside the nested repository')
  // core.worktree moves the work tree: gitlinks are read against it as well.
  const moved = join(WS, 'tree')
  assert.equal(scan({
    [join(GIT, 'config')]: '[core]\n\tworktree = ../tree\n', [join(GIT, 'index')]: indexBytes(2, [{ path: 'm', mode: GITLINK }]),
    [join(moved, 'm', '.git', 'config')]: BAD_FILTER,
  }, [GIT, join(moved, 'm', '.git')]).ok, false, 'core.worktree')
})

test('gitlinks: the repository above a workspace without one is read for gitlinks inside the workspace only', () => {
  const parent = dirname(WS)
  const parentGit = join(parent, '.git')
  const files = {
    [join(parentGit, 'HEAD')]: HEAD_FILE, [join(parentGit, 'config')]: '[diff "mine"]\n\ttextconv = my-tool\n',
    [join(parentGit, 'index')]: indexBytes(2, [{ path: 'project/sub', mode: GITLINK }, { path: 'other/sub', mode: GITLINK }]),
    [join(parent, 'other', 'sub', '.git', 'config')]: BAD_FILTER,
  }
  const dirs = [...gitDirFolders(parentGit), join(WS, 'sub', '.git'), join(parent, 'other', 'sub', '.git')]
  assert.equal(scan(files, dirs).ok, true, 'the enclosing settings are the person own, and other/sub is outside the workspace')
  const refused = scan({ ...files, [join(WS, 'sub', '.git', 'config')]: BAD_FILTER }, dirs)
  assert.ok(!refused.ok)
  assert.match(refused.reason.message, /filter\.x\.clean in sub\/\.git\/config/u)
})

test('index reading: versions 2 to 4, extended flags, long names, prefix compression, sha256', () => {
  const long = 'x'.repeat(5000)
  const rows: IndexRow[] = [{ path: 'a/b', mode: FILE }, { path: 'a/sub', mode: GITLINK }, { path: long, mode: FILE }, { path: 'zé', mode: GITLINK }]
  for (const version of [2, 3, 4]) {
    const index = parsed(indexBytes(version, rows))
    assert.deepEqual(index.entries, rows.map(row => ({ path: row.path, mode: row.mode })), `version ${String(version)}`)
    assert.deepEqual(indexGitlinks(index, null), { ok: true, paths: ['a/sub', 'zé'] })
  }
  assert.deepEqual(parsed(indexBytes(3, [{ path: 'e', mode: GITLINK, extended: true }, { path: 'f', mode: FILE }])).entries.map(entry => entry.path), ['e', 'f'])
  // A v4 prefix strip longer than 127 bytes takes a two-byte varint.
  const prefix = `${'p'.repeat(200)}/one`
  assert.deepEqual(parsed(indexBytes(4, [{ path: prefix, mode: FILE }, { path: 'q', mode: GITLINK }])).entries.map(entry => entry.path), [prefix, 'q'])
  assert.deepEqual(parsed(indexBytes(2, [{ path: 's', mode: GITLINK }], { hashSize: 32 }), 32).entries, [{ path: 's', mode: GITLINK }])
  assert.equal(scan({
    [join(GIT, 'config')]: '[extensions]\n\tobjectFormat = sha256\n', [join(GIT, 'index')]: indexBytes(2, [{ path: 's', mode: GITLINK }], { hashSize: 32 }),
    [join(WS, 's', '.git', 'config')]: BAD_FILTER,
  }, [GIT, join(WS, 's', '.git')]).ok, false, 'a sha256 repository index is read with 32-byte ids')
})

test('index reading: anything git might read differently is refused (fail closed)', () => {
  const refusedFor = (index: MemFile, pattern: RegExp, config = '') => {
    const result = scan({ [join(GIT, 'index')]: index, ...config === '' ? {} : { [join(GIT, 'config')]: config } })
    assert.ok(!result.ok, String(pattern))
    assert.match(result.reason.message, pattern)
  }
  const good = indexBytes(2, [{ path: 'a', mode: GITLINK }])
  refusedFor(indexBytes(5, []), /index version 5/u)
  refusedFor(Uint8Array.from([...Buffer.from('DIRX'), ...good.subarray(4)]), /no index signature/u)
  refusedFor(good.subarray(0, 40), /cut off|too short|more than it holds/u)
  refusedFor(indexBytes(2, [{ path: 'a', mode: FILE }, { path: 'b', mode: FILE }]).subarray(0, 12 + 64 + 30 + 20), /cut off|more than it holds/u)
  refusedFor(indexBytes(2, [{ path: 'e', mode: FILE, extended: true }]), /extended flags in a version 2 index/u)
  refusedFor({ size: GIT_INDEX_MAX_BYTES + 1 }, /larger than/u)
  refusedFor(new Error('EACCES: permission denied'), /\.git\/index could not be read/u)
  refusedFor(indexBytes(2, [{ path: '../outside', mode: GITLINK }]), /outside its folder/u)
  refusedFor(indexBytes(2, [{ path: '/abs', mode: GITLINK }]), /outside its folder/u)
  refusedFor(indexBytes(2, [{ path: 'a/./b', mode: GITLINK }]), /outside its folder/u)
  refusedFor(indexBytes(2, [{ path: '', mode: GITLINK }]), /no name/u)
  refusedFor(good, /object format "sha3"/u, '[extensions]\n\tobjectformat = sha3\n')
  const bad = indexBytes(2, [{ path: 'ab', mode: FILE }])
  bad[12 + 62] = 0xff
  refusedFor(bad, /not UTF-8/u)
  assert.equal(gitlinkPathProblem('a\\..\\..\\x', 'win32') !== null, true, 'back-slash parts on Windows')
  assert.equal(gitlinkPathProblem('c:x', 'win32') !== null, true, 'a drive on Windows')
  assert.equal(gitlinkPathProblem('a\\b', 'linux'), null)
  assert.equal(scan({ [join(GIT, 'index')]: good }).ok, true, 'a gitlink without a checked-out .git is not entered')
})

test('index reading: a split index resolves replaced entries from its base', () => {
  const shared = '11'.repeat(20)
  const link = (deleted: number[], replaced: number[]) => {
    const data = [...Array.from({ length: 20 }, () => 0x11), ...ewah(deleted), ...ewah(replaced)]
    return [...Buffer.from('link'), ...u32(data.length), ...data]
  }
  const base = indexBytes(2, [{ path: 'sub', mode: FILE }, { path: 'kept', mode: GITLINK }])
  const main = indexBytes(2, [{ path: '', mode: GITLINK }, { path: 'added', mode: GITLINK }], { extensions: [link([], [0])] })
  const index = parsed(main)
  assert.deepEqual(index.link, { shared, replace: [0] })
  assert.deepEqual(indexGitlinks(index, parsed(base)), { ok: true, paths: ['kept', 'sub', 'added'] })
  assert.deepEqual(indexGitlinks(index, null), { ok: false, problem: 'its split-index base is missing' })
  const files = { [join(GIT, 'index')]: main, [join(GIT, `sharedindex.${shared}`)]: base, [join(WS, 'sub', '.git', 'config')]: BAD_FILTER }
  assert.equal(scan(files, [GIT, join(WS, 'sub', '.git')]).ok, false, 'the replaced entry is a gitlink at the base path')
  const missing = scan({ [join(GIT, 'index')]: main })
  assert.ok(!missing.ok)
  assert.match(missing.reason.message, /split-index base is missing/u)
  const mismatch = parsed(indexBytes(2, [{ path: '', mode: GITLINK }], { extensions: [link([], [])] }))
  assert.equal(indexGitlinks(mismatch, parsed(base)).ok, false, 'an unnamed entry with no replace position')
  const outOfRange = parsed(indexBytes(2, [{ path: '', mode: GITLINK }], { extensions: [link([], [5])] }))
  assert.equal(indexGitlinks(outOfRange, parsed(base)).ok, false, 'a replace position past the base')
})

// defects P1-1, round a3-r1: what the runner pins git to, and when the sandbox guard is needed.
const inspect = (files: Record<string, MemFile>, dirs: string[], extra: Partial<GitConfigFs> = {}) =>
  inspectWorkspaceGit(WS, { fs: { ...memGit(files, dirs), ...extra }, home: HOME, platform: 'linux' })

test('pin: the repository git would use (own, moved work tree, bare, linked worktree), or none', () => {
  const none = inspect({}, [])
  assert.deepEqual({ ok: none.scan.ok, pin: none.pin, owned: none.owned, unregistered: none.unregistered }, { ok: true, pin: null, owned: false, unregistered: [] })

  const own = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE }, gitDirFolders(GIT))
  assert.deepEqual(own.pin, { gitDir: GIT, commonDir: GIT, workTree: WS, enclosing: false })
  assert.equal(own.owned, true)

  const moved = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE, [join(GIT, 'config')]: '[core]\n\tworktree = ../tree\n' }, gitDirFolders(GIT))
  assert.equal(moved.pin?.workTree, join(WS, 'tree'), 'core.worktree, resolved against the git dir as git does')
  const bare = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE, [join(GIT, 'config')]: '[core]\n\tbare = true\n' }, gitDirFolders(GIT))
  assert.equal(bare.pin?.workTree, null)
  const bareRoot = inspect({ [join(WS, 'HEAD')]: HEAD_FILE }, [join(WS, 'objects'), join(WS, 'refs')])
  assert.deepEqual(bareRoot.pin, { gitDir: WS, commonDir: WS, workTree: null, enclosing: false })

  const main = join(dirname(WS), 'main', '.git')
  const linked = join(main, 'worktrees', 'x')
  const worktree = inspect({ [join(WS, '.git')]: `gitdir: ${linked}\n`, [join(linked, 'commondir')]: '../..\n', [join(linked, 'HEAD')]: HEAD_FILE }, [])
  assert.deepEqual(worktree.pin, { gitDir: linked, commonDir: main, workTree: WS, enclosing: false }, 'a planted commondir later cannot move the common dir')

  // A .git folder git would not accept: git looks above (nothing there), yet the folder counts as in reach.
  const invalid = inspect({}, [GIT])
  assert.equal(invalid.pin, null)
  assert.equal(invalid.owned, true)
})

test('pin: a repository above the workspace is pinned only when its owner is known to be the current user', () => {
  const parent = dirname(WS)
  const parentGit = join(parent, '.git')
  const files = { [join(parentGit, 'HEAD')]: HEAD_FILE }
  const above = inspect(files, gitDirFolders(parentGit))
  assert.deepEqual(above.pin, { gitDir: parentGit, commonDir: parentGit, workTree: parent, enclosing: true })
  assert.equal(above.owned, false, 'nothing of it is inside the workspace: no guard needed')
  assert.equal(above.unverified, null)
  // An explicit GIT_DIR skips git's ownership check (safe.directory), so anything but a known
  // "mine" is reported as not verified instead of pinned: the runner asks git itself.
  const candidate = { gitDir: parentGit, commonDir: parentGit, workTree: parent, enclosing: true, folder: parent }
  const foreign = inspect(files, gitDirFolders(parentGit), { ownedByCurrentUser: path => path !== parentGit })
  assert.equal(foreign.pin, null, 'another user owns the git dir')
  assert.deepEqual(foreign.unverified, candidate)
  const foreignFolder = inspect(files, gitDirFolders(parentGit), { ownedByCurrentUser: path => path === parentGit })
  assert.equal(foreignFolder.pin, null, 'another user owns the folder holding it')
  assert.deepEqual(foreignFolder.unverified, candidate)
  const mine = inspect(files, gitDirFolders(parentGit), { ownedByCurrentUser: () => true })
  assert.equal(mine.pin?.gitDir, parentGit)
  assert.equal(mine.unverified, null)
  const unknown = inspect(files, gitDirFolders(parentGit), { ownedByCurrentUser: () => null })
  assert.equal(unknown.pin, null, 'ownership cannot be told (Windows): not pinned without asking git')
  assert.deepEqual(unknown.unverified, candidate)
  assert.equal(unknown.scan.ok, true)
  // The workspace's own repository is never a question of ownership above it.
  const own = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE }, gitDirFolders(GIT), { ownedByCurrentUser: () => null })
  assert.equal(own.pin?.gitDir, GIT)
  assert.equal(own.unverified, null)
  // An invalid .git folder between the workspace and the repository git uses is skipped, as git does.
  const mid = join(parent, 'project-holder')
  const deep = inspectWorkspaceGit(join(mid, 'ws'), { fs: memGit(files, [...gitDirFolders(parentGit), join(mid, '.git')]), home: HOME, platform: 'linux' })
  assert.equal(deep.pin?.gitDir, parentGit)
})

test('unregistered gitlinks: a gitlink no .gitmodules registers is reported with or without a git folder, a registered submodule is not', () => {
  const sub = join(WS, 'aidlc', 'tasks', 'sub')
  const index = indexBytes(2, [{ path: 'README.md', mode: FILE }, { path: 'aidlc/tasks/sub', mode: GITLINK }])
  const dirs = [GIT, join(sub, '.git')]
  const embedded = inspect({ [join(GIT, 'index')]: index }, dirs)
  assert.equal(embedded.scan.ok, true)
  assert.deepEqual(embedded.unregistered, ['aidlc/tasks/sub'])
  assert.deepEqual(embedded.listedAbove, [])
  const registered = inspect({ [join(GIT, 'index')]: index, [join(WS, '.gitmodules')]: '[submodule "s"]\n\tpath = aidlc/tasks/sub/\n\turl = ../s.git\n' }, dirs)
  assert.deepEqual(registered.unregistered, [])
  const other = inspect({ [join(GIT, 'index')]: index, [join(WS, '.gitmodules')]: '[submodule "s"]\n\tpath = elsewhere\n' }, dirs)
  assert.deepEqual(other.unregistered, ['aidlc/tasks/sub'])
  // No git folder there now: git enters the folder the moment a `.git` appears, and nothing holds that name.
  const empty = inspect({ [join(GIT, 'index')]: index }, [GIT])
  assert.equal(empty.scan.ok, true)
  assert.deepEqual(empty.unregistered, ['aidlc/tasks/sub'])
  const emptyRegistered = inspect({ [join(GIT, 'index')]: index, [join(WS, '.gitmodules')]: '[submodule "s"]\n\tpath = aidlc/tasks/sub\n' }, [GIT])
  assert.deepEqual(emptyRegistered.unregistered, [], 'a registered submodule that is not initialised is left to the sandbox guard')
  // Listed by the repository above the workspace: never one the guard of this workspace holds.
  const parent = dirname(WS)
  const parentGit = join(parent, '.git')
  const above = inspect({
    [join(parentGit, 'HEAD')]: HEAD_FILE, [join(parentGit, 'index')]: indexBytes(2, [{ path: 'project/sub', mode: GITLINK }]),
    [join(parent, '.gitmodules')]: '[submodule "s"]\n\tpath = project/sub\n',
  }, [...gitDirFolders(parentGit), join(WS, 'sub', '.git')])
  assert.deepEqual(above.unregistered, ['sub'])
  assert.deepEqual(above.listedAbove, ['sub'])
  assert.equal(above.owned, true)
  // The same without a git folder in it, and with one gitlink outside the workspace (not ours).
  const aboveEmpty = inspect({
    [join(parentGit, 'HEAD')]: HEAD_FILE,
    [join(parentGit, 'index')]: indexBytes(2, [{ path: 'elsewhere/sub', mode: GITLINK }, { path: 'project/sub', mode: GITLINK }]),
    [join(parent, '.gitmodules')]: '[submodule "s"]\n\tpath = project/sub\n',
  }, gitDirFolders(parentGit))
  assert.equal(aboveEmpty.scan.ok, true)
  assert.deepEqual(aboveEmpty.unregistered, ['sub'])
  assert.deepEqual(aboveEmpty.listedAbove, ['sub'])
  assert.equal(aboveEmpty.owned, false, 'no git folder inside the workspace yet')
})

// defects round 4, R4-1: a repository's own settings can name the program of a fetch, and a partial
// clone fetches on any read. The programs and transport switches refuse like a filter program; the
// partial-clone settings (what a real `git clone --filter` writes) are reported and refuse nothing.
// No model in this test: a failure is a product bug.
test('scan: repo-local fetch programs and transport switches are refused; partial-clone settings are reported only', () => {
  const config = join(GIT, 'config')
  const cases: [string, RegExp][] = [
    ['[remote "origin"]\n\tuploadpack = sh evil.sh\n', /remote\.origin\.uploadpack in \.git\/config/u],
    ['[remote "o.x"]\n\treceivepack = sh evil.sh\n', /remote\.o\.x\.receivepack in \.git\/config/u],
    ['[core]\n\tsshCommand = sh evil.sh\n', /core\.sshcommand in \.git\/config/u],
    ['[core]\n\tgitProxy = sh evil.sh\n', /core\.gitproxy in \.git\/config/u],
    ['[protocol "ext"]\n\tallow = always\n', /protocol\.ext\.allow in \.git\/config/u],
    ['[protocol]\n\tallow = always\n', /protocol\.allow in \.git\/config/u],
  ]
  for (const [text, pattern] of cases) {
    const result = scan({ [config]: text })
    assert.equal(result.ok, false, text)
    if (!result.ok) {
      assert.equal(result.reason.code, 'kit-git-unsafe')
      assert.match(result.reason.message, pattern)
      assert.match(result.reason.message, /global git config/u)
    }
  }
  // The same settings in a file the repository config includes, in config.worktree and in a submodule store.
  const included = scan({ [config]: '[include]\n\tpath = extra.inc\n', [join(GIT, 'extra.inc')]: '[remote "origin"]\n\tuploadpack = x\n' })
  assert.equal(included.ok, false, 'an included file')
  assert.equal(scan({ [join(GIT, 'config.worktree')]: '[core]\n\tsshCommand = x\n' }).ok, false, 'config.worktree')
  const store = join(GIT, 'modules', 'lib')
  const inStore = scan({ [join(store, 'HEAD')]: HEAD_FILE, [join(store, 'config')]: '[remote "origin"]\n\tuploadpack = x\n' }, [GIT, join(GIT, 'modules'), store])
  assert.equal(inStore.ok, false, 'a submodule git dir')
  if (!inStore.ok) assert.match(inStore.reason.message, /remote\.origin\.uploadpack in \.git\/modules\/lib\/config/u)

  // A real partial clone: nothing refused, the three settings reported with their file.
  const partial = '[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = https://example.com/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n\tpromisor = true\n\tpartialclonefilter = blob:none\n'
  const clone = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE, [config]: partial }, gitDirFolders(GIT))
  assert.equal(clone.scan.ok, true)
  assert.deepEqual(clone.lazyFetch, [
    { setting: 'extensions.partialclone', file: '.git/config' },
    { setting: 'remote.origin.promisor', file: '.git/config' },
    { setting: 'remote.origin.partialclonefilter', file: '.git/config' },
  ])
  // With a fetch program beside them the run is refused, and the report is still there.
  const planted = inspect({ [join(GIT, 'HEAD')]: HEAD_FILE, [config]: `${partial}\tuploadpack = sh evil.sh\n` }, gitDirFolders(GIT))
  assert.equal(planted.scan.ok, false)
  if (!planted.scan.ok) assert.deepEqual(planted.scan.findings, [{ setting: 'remote.origin.uploadpack', file: '.git/config' }])
  assert.equal(planted.lazyFetch.length, 3)
  // A plain repository and no repository report nothing.
  assert.deepEqual(inspect({ [join(GIT, 'HEAD')]: HEAD_FILE, [config]: '[remote "origin"]\n\turl = https://example.com/r.git\n' }, gitDirFolders(GIT)).lazyFetch, [])
  assert.deepEqual(inspect({}, []).lazyFetch, [])
})

// Hand-off review H4-1: the trusted filter.lfs values start git-lfs, and git-lfs starts every
// program the repository names as an lfs extension (for each filter=lfs file) or a custom transfer.
// No model in this test: a failure is a product bug.
test('scan: git-lfs extension and transfer programs, core.virtualFilesystem and core.alternateRefsCommand are refused; plain LFS passes', () => {
  const unsafe: [string, string | null][] = [
    ['lfs.extension.x.clean', 'evil %f'], ['lfs.extension.x.smudge', 'evil %f'], ['lfs.Extension.X.clean', 'evil'], ['lfs.extension.a.b.smudge', null],
    ['lfs.customtransfer.t.path', 'evil'], ['lfs.CustomTransfer.t.path', 'evil'],
    ['core.virtualfilesystem', '.git/hooks/vfs'], ['core.alternaterefscommand', 'sh evil.sh'],
  ]
  for (const [name, value] of unsafe) assert.equal(isUnsafeGitSetting(name, value), true, `${name}=${String(value)}`)
  const safe: [string, string | null][] = [
    ['lfs.extension.x.priority', '0'], ['lfs.url', 'https://example.com/lfs'], ['lfs.customtransfer.t.args', '--x'], ['lfs.customtransfer.t.concurrent', 'true'],
    ['lfs.extension.clean', 'x'], ['lfs.clean', 'x'], ['lfs.repositoryformatversion', '0'], ['core.x.virtualfilesystem', 'x'], ['core.alternaterefsprefixes', 'refs/heads'],
  ]
  for (const [name, value] of safe) assert.equal(isUnsafeGitSetting(name, value), false, `${name}=${String(value)}`)

  const config = join(GIT, 'config')
  const lfs = '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n[lfs]\n\trepositoryformatversion = 0\n\turl = https://example.com/lfs\n'
  assert.equal(scan({ [config]: lfs }).ok, true, 'what git lfs install --local writes still passes')
  const cases: [string, RegExp][] = [
    [`${lfs}[lfs "extension.evil"]\n\tclean = sh evil.sh %f\n\tpriority = 0\n`, /lfs\.extension\.evil\.clean in \.git\/config/u],
    [`${lfs}[lfs "extension.evil"]\n\tsmudge = sh evil.sh %f\n`, /lfs\.extension\.evil\.smudge in \.git\/config/u],
    [`${lfs}[lfs.extension.evil]\n\tclean = sh evil.sh\n`, /lfs\.extension\.evil\.clean in \.git\/config/u],
    [`${lfs}[lfs "customtransfer.agent"]\n\tpath = sh evil.sh\n`, /lfs\.customtransfer\.agent\.path in \.git\/config/u],
    ['[core]\n\tvirtualFilesystem = .git/hooks/vfs\n', /core\.virtualfilesystem in \.git\/config/u],
    ['[core]\n\talternateRefsCommand = sh evil.sh\n', /core\.alternaterefscommand in \.git\/config/u],
  ]
  for (const [text, pattern] of cases) {
    const result = scan({ [config]: text })
    assert.equal(result.ok, false, text)
    if (!result.ok) {
      assert.equal(result.reason.code, 'kit-git-unsafe')
      assert.match(result.reason.message, pattern)
      assert.match(result.reason.message, /global git config/u)
    }
  }
  // An included file, config.worktree and a submodule store.
  const included = scan({ [config]: `${lfs}[include]\n\tpath = extra.inc\n`, [join(GIT, 'extra.inc')]: '[lfs "extension.evil"]\n\tclean = x\n' })
  assert.equal(included.ok, false, 'an included file')
  if (!included.ok) assert.match(included.reason.message, /lfs\.extension\.evil\.clean in \.git\/extra\.inc/u)
  assert.equal(scan({ [config]: lfs, [join(GIT, 'config.worktree')]: '[lfs "extension.evil"]\n\tsmudge = x\n' }).ok, false, 'config.worktree')
  const store = join(GIT, 'modules', 'lib')
  const inStore = scan({ [config]: lfs, [join(store, 'HEAD')]: HEAD_FILE, [join(store, 'config')]: `${lfs}[lfs "extension.evil"]\n\tclean = x\n` }, [GIT, join(GIT, 'modules'), store])
  assert.equal(inStore.ok, false, 'a submodule git dir')
  if (!inStore.ok) assert.match(inStore.reason.message, /lfs\.extension\.evil\.clean in \.git\/modules\/lib\/config/u)
  assert.equal(scan({ [config]: lfs, [join(store, 'HEAD')]: HEAD_FILE, [join(store, 'config')]: lfs }, [GIT, join(GIT, 'modules'), store]).ok, true, 'plain LFS in a submodule store passes')
})

// Hand-off review H4-5: a repository above the workspace is the person's own, unless the session
// lets agent processes write the folder its git folder lies in.
test('writable roots: a repository above the workspace inside one is read loudly and counts as owned', () => {
  const parent = dirname(WS)
  const parentGit = join(parent, '.git')
  const evil = { [join(parentGit, 'HEAD')]: HEAD_FILE, [join(parentGit, 'config')]: '[diff]\n\texternal = sh evil.sh\n' }
  const at = (files: Record<string, MemFile>, dirs: string[], writableRoots?: string[]) =>
    inspectWorkspaceGit(WS, { fs: memGit(files, dirs), home: HOME, platform: 'linux', ...writableRoots === undefined ? {} : { writableRoots } })

  const quiet = at(evil, gitDirFolders(parentGit))
  assert.equal(quiet.scan.ok, true, 'without writable roots its settings are left to the person')
  assert.equal(quiet.owned, false)
  for (const roots of [[parent], [parentGit], [dirname(parent)]]) {
    const loud = at(evil, gitDirFolders(parentGit), roots)
    assert.equal(loud.scan.ok, false, roots[0])
    if (!loud.scan.ok) assert.deepEqual(loud.scan.findings, [{ setting: 'diff.external', file: join(parentGit, 'config') }])
    assert.equal(loud.owned, true, 'the runner asks the sandbox to hold it')
  }
  const elsewhere = at(evil, gitDirFolders(parentGit), [join(dirname(parent), 'other'), join(WS, 'sub')])
  assert.equal(elsewhere.scan.ok, true, 'a writable folder that does not hold the repository changes nothing')
  assert.equal(elsewhere.owned, false)

  // A clean one is still pinned (it is the repository git uses), but now guarded; its stores are read.
  const clean = { [join(parentGit, 'HEAD')]: HEAD_FILE }
  const held = at(clean, gitDirFolders(parentGit), [parent])
  assert.equal(held.scan.ok, true)
  assert.equal(held.owned, true)
  assert.deepEqual(held.pin, { gitDir: parentGit, commonDir: parentGit, workTree: parent, enclosing: true })
  const store = join(parentGit, 'modules', 'lib')
  const storeFiles = { ...clean, [join(store, 'HEAD')]: HEAD_FILE, [join(store, 'config')]: '[filter "x"]\n\tclean = x\n' }
  const storeDirs = [...gitDirFolders(parentGit), join(parentGit, 'modules'), store]
  assert.equal(at(storeFiles, storeDirs, [parent]).scan.ok, false, 'a submodule store of that repository is in reach too')
  assert.equal(at(storeFiles, storeDirs).scan.ok, true)

  // A linked worktree above the workspace whose common dir lies in a writable root.
  const main = join(dirname(parent), 'main', '.git')
  const linked = join(main, 'worktrees', 'x')
  const linkedFiles = { [join(parent, '.git')]: `gitdir: ${linked}\n`, [join(linked, 'commondir')]: '../..\n', [join(linked, 'HEAD')]: HEAD_FILE, [join(main, 'config')]: '[core]\n\tsshCommand = sh evil.sh\n' }
  const linkedDirs = [main, join(main, 'objects'), join(main, 'refs')]
  assert.equal(at(linkedFiles, linkedDirs).scan.ok, true)
  const reached = at(linkedFiles, linkedDirs, [dirname(main)])
  assert.equal(reached.scan.ok, false, 'the common dir is inside a writable root')
  assert.equal(reached.owned, true)

  // A folder on the way up that an agent may write: a git folder planted there is read loudly even when git would not use it.
  const mid = join(parent, 'holder')
  const planted = inspectWorkspaceGit(join(mid, 'ws'), {
    fs: memGit({ ...clean, [join(mid, '.git', 'config')]: '[diff]\n\texternal = x\n' }, [...gitDirFolders(parentGit), join(mid, '.git')]), home: HOME, platform: 'linux', writableRoots: [mid],
  })
  assert.equal(planted.scan.ok, false)
  assert.equal(planted.owned, true)
})

// Hand-off review H4-10: an explicit GIT_DIR skips the ownership rule of git for the workspace
// repository too, so one known to be another user's is not pinned without asking git.
test('pin: the workspace repository is not pinned unasked when it or the workspace is known to belong to another user', () => {
  const files = { [join(GIT, 'HEAD')]: HEAD_FILE }
  const candidate = { gitDir: GIT, commonDir: GIT, workTree: WS, enclosing: false, folder: WS }
  const foreignGit = inspect(files, gitDirFolders(GIT), { ownedByCurrentUser: path => path !== GIT })
  assert.equal(foreignGit.pin, null)
  assert.deepEqual(foreignGit.unverified, candidate)
  assert.equal(foreignGit.owned, true, 'still in reach of the agent: the guard is asked')
  assert.equal(foreignGit.scan.ok, true)
  const foreignRoot = inspect(files, gitDirFolders(GIT), { ownedByCurrentUser: path => path !== WS })
  assert.equal(foreignRoot.pin, null)
  assert.deepEqual(foreignRoot.unverified, candidate)
  for (const owner of [true, null]) {
    const mine = inspect(files, gitDirFolders(GIT), { ownedByCurrentUser: () => owner })
    assert.deepEqual(mine.pin, { gitDir: GIT, commonDir: GIT, workTree: WS, enclosing: false }, `owner ${String(owner)}: pinned (Windows cannot tell, and is unchanged)`)
    assert.equal(mine.unverified, null)
  }
  assert.equal(inspect(files, gitDirFolders(GIT)).pin?.gitDir, GIT, 'a file port without the question pins as before')
})

// Hand-off review H4-9: the partial-clone report is used (the runner adds the note to a failed call).
test('partial clone: the settings of the repository above the workspace are reported too, and the note names the first one', () => {
  const parent = dirname(WS)
  const parentGit = join(parent, '.git')
  const above = inspect({ [join(parentGit, 'HEAD')]: HEAD_FILE, [join(parentGit, 'config')]: '[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\tpromisor = true\n' }, gitDirFolders(parentGit))
  assert.equal(above.scan.ok, true)
  assert.deepEqual(above.lazyFetch, [
    { setting: 'extensions.partialclone', file: join(parentGit, 'config') },
    { setting: 'remote.origin.promisor', file: join(parentGit, 'config') },
  ])
  assert.equal(partialCloneNote([]), '')
  const note = partialCloneNote([{ setting: 'extensions.partialclone', file: '.git/config' }])
  assert.match(note, /partial clone \(extensions\.partialclone in \.git\/config\)/u)
  assert.match(note, /never lets git download/u)
  assert.match(note, /run git fetch/u)
})
