/**
 * Tests for the repository-metadata guard derivation (`gitGuardEntries`) and
 * the name match the fs fence uses (`gitGuardCovers`). Every backend derives
 * its guard from these entries, so the list is pinned here once: every git
 * folder as a whole tree, the pointer files and included settings outside
 * them, the bare-root names, the anchors (every folder on the way from a root
 * to an entry), and the gaps a backend that protects existing file objects
 * cannot hold.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@cortex/cordis'
import { SandboxInvalidRootError, SandboxProvider, assertReadOnlyPaths, gitGuardComparablePath, gitGuardCovers, gitGuardEntries, gitGuardGaps, gitIncludeTargets } from '@cortex/sandbox'
import type { ConfinedArgv, GitGuardEntry } from '@cortex/sandbox'

const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
/** Every temp root created by this file, removed after each test. */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A fresh canonical temp root. */
function tempRoot(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cortex-git-guard-')))
  roots.push(root)
  return root
}

/** A minimal git folder: HEAD, objects, refs, config, plus the given optional folders. */
function gitFolder(path: string, options: { config?: string; folders?: readonly string[] } = {}): void {
  mkdirSync(join(path, 'objects'), { recursive: true })
  mkdirSync(join(path, 'refs'), { recursive: true })
  writeFileSync(join(path, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(path, 'config'), options.config ?? '[core]\n\trepositoryformatversion = 0\n')
  for (const folder of options.folders ?? []) mkdirSync(join(path, folder), { recursive: true })
}

/**
 * A git index as git writes it: the header, one entry per mode (paths `e0`,
 * `e1`, ... or one long path), the given extensions (signature and data
 * size), then a zero checksum (as with `index.skipHash`).
 */
function indexBytes(options: {
  version?: number
  hashSize?: number
  modes?: readonly number[]
  extended?: boolean
  longName?: boolean
  varint?: readonly number[]
  extensions?: ReadonlyArray<readonly [string, number]>
} = {}): Buffer {
  const { version = 2, hashSize = 20, modes = [0o100644], extended = false, longName = false, varint = [0], extensions = [] } = options
  const parts = [indexHeader(modes.length, version)]
  modes.forEach((mode, index) => {
    const path = Buffer.from(longName ? 'p'.repeat(0x1000) : `e${String(index)}`, 'latin1')
    const fixed = Buffer.alloc(40 + hashSize + (extended ? 4 : 2))
    fixed.writeUInt32BE(mode, 24)
    fixed.writeUInt16BE((extended ? 0x4000 : 0) | Math.min(path.length, 0x0fff), 40 + hashSize)
    if (version === 4) {
      // How much of the previous path to drop (a varint, 0 by default), then the path and its NUL.
      parts.push(fixed, Buffer.from(varint), path, Buffer.from([0]))
    } else {
      const length = fixed.length + path.length
      parts.push(fixed, path, Buffer.alloc(((length + 8) & ~7) - length))
    }
  })
  for (const [signature, size] of extensions) {
    const extension = Buffer.alloc(8 + size)
    extension.write(signature, 0, 'latin1')
    extension.writeUInt32BE(size, 4)
    parts.push(extension)
  }
  parts.push(Buffer.alloc(hashSize))
  return Buffer.concat(parts)
}

/** A git index entry header (stat data, a zero object name, flags) with no path after it. */
function entryHeader(flags: number, mode = 0o100644, hashSize = 20): Buffer {
  const fixed = Buffer.alloc(40 + hashSize + 2)
  fixed.writeUInt32BE(mode, 24)
  fixed.writeUInt16BE(flags, 40 + hashSize)
  return fixed
}

/** An index header for `count` entries of `version`. */
function indexHeader(count: number, version = 2): Buffer {
  const header = Buffer.alloc(12)
  header.write('DIRC', 0, 'latin1')
  header.writeUInt32BE(version, 4)
  header.writeUInt32BE(count, 8)
  return header
}

/** The entries as `kind path exists` lines relative to `root`, for readable assertions. */
function shape(entries: readonly GitGuardEntry[], root: string): string[] {
  return entries.map(entry => `${entry.kind} ${entry.path.slice(root.length + 1).replaceAll('\\', '/')} ${entry.exists ? 'present' : 'missing'}`)
}

describe('gitGuardEntries', () => {
  it('a workspace without a repository lists the root names that would make it one, as missing entries', () => {
    const root = tempRoot()
    writeFileSync(join(root, 'readme.md'), 'x')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git missing', 'file HEAD missing'])
    expect(entries.every(entry => !entry.link)).toBe(true)
    // Nothing exists to protect, so a backend that holds file objects cannot refuse either name.
    expect(gitGuardGaps(entries)).toEqual(entries)
    // The name match (fence, Seatbelt) refuses to create them, and nothing else.
    const covered = (path: string) => gitGuardCovers(entries, join(root, path), [root])
    for (const path of ['.git', '.git/config', '.git/hooks/pre-commit', 'HEAD']) expect(covered(path), path).toBe(true)
    for (const path of ['readme.md', 'src/.git', 'src/HEAD', '.gitignore', 'HEAD.md']) expect(covered(path), path).toBe(false)
    expect(gitGuardCovers(entries, root, [root])).toBe(false)
  })

  it('a root without a repository nested in another one is anchored, whether or not its root names exist', () => {
    const outer = tempRoot()
    const inner = join(outer, 'packages', 'inner')
    mkdirSync(inner, { recursive: true })
    // Missing names hold by name only while the folders above them stay in
    // place: without the anchors a child could move `inner` aside and move a
    // folder with a .git of its own into its place.
    const entries = gitGuardEntries([outer, inner])
    expect(shape(entries, outer)).toEqual([
      'tree .git missing',
      'file HEAD missing',
      'anchor packages present',
      'anchor packages/inner present',
      'tree packages/inner/.git missing',
      'file packages/inner/HEAD missing',
    ])
    const covered = (path: string) => gitGuardCovers(entries, join(outer, path), [outer, inner])
    for (const path of ['packages', 'packages/inner', 'packages/inner/.git', 'packages/inner/HEAD']) expect(covered(path), path).toBe(true)
    for (const path of ['packages/inner/main.ts', 'packages/other', 'packages/notes.md']) expect(covered(path), path).toBe(false)
    // A root that is not nested gets no anchor: nothing above it is writable.
    expect(shape(gitGuardEntries([inner]), inner)).toEqual(['tree .git missing', 'file HEAD missing'])
    writeFileSync(join(inner, 'HEAD'), 'not a ref')
    expect(shape(gitGuardEntries([outer, inner]), outer)).toEqual([
      'tree .git missing',
      'file HEAD missing',
      'anchor packages present',
      'anchor packages/inner present',
      'tree packages/inner/.git missing',
      'file packages/inner/HEAD present',
    ])
  })

  it('a .git folder is one tree: settings, hooks, info, index, objects and refs all inside it', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { folders: ['hooks', 'info'] })
    writeFileSync(join(root, '.git', 'index'), indexBytes({ modes: [] }))
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present'])
    expect(gitGuardGaps(entries)).toEqual([])
  })

  it('orders parents before children so mount and descriptor backends apply parents first', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { config: '[include]\n\tpath = ../settings/team.cfg\n' })
    mkdirSync(join(root, 'settings'))
    writeFileSync(join(root, 'settings', 'team.cfg'), '[core]\n')
    const paths = gitGuardEntries([root]).map(entry => entry.path)
    expect(paths).toEqual([join(root, '.git'), join(root, 'settings'), join(root, 'settings', 'team.cfg')])
  })

  it('a gitdir file: the file itself plus the git folder it names inside the root, as a tree', () => {
    const root = tempRoot()
    gitFolder(join(root, '.bare'))
    writeFileSync(join(root, '.git'), 'gitdir: .bare\n')
    expect(shape(gitGuardEntries([root]), root)).toEqual(['file .git present', 'tree .bare present'])
  })

  it('a gitdir file naming a folder outside every root guards only the file', () => {
    const root = tempRoot()
    const outside = tempRoot()
    gitFolder(join(outside, 'repo.git'))
    writeFileSync(join(root, '.git'), `gitdir: ${join(outside, 'repo.git')}\n`)
    expect(shape(gitGuardEntries([root]), root)).toEqual(['file .git present'])
  })

  it('a linked worktree: the common folder named in commondir is a tree that covers the worktree folder', () => {
    const root = tempRoot()
    gitFolder(join(root, 'main.git'))
    gitFolder(join(root, 'main.git', 'worktrees', 'wt'))
    writeFileSync(join(root, 'main.git', 'worktrees', 'wt', 'commondir'), '../..\n')
    writeFileSync(join(root, '.git'), 'gitdir: main.git/worktrees/wt\n')
    expect(shape(gitGuardEntries([root]), root)).toEqual(['file .git present', 'tree main.git present'])
  })

  it('a common folder elsewhere in the root is guarded as its own tree', () => {
    const root = tempRoot()
    gitFolder(join(root, 'shared.git'))
    gitFolder(join(root, '.git'))
    writeFileSync(join(root, '.git', 'commondir'), '../shared.git\n')
    expect(shape(gitGuardEntries([root]), root)).toEqual(['tree .git present', 'tree shared.git present'])
  })

  it('included settings files inside a root are guarded, chains are followed, files outside are not', () => {
    const root = tempRoot()
    const outside = tempRoot()
    writeFileSync(join(outside, 'global.cfg'), '[include]\n\tpath = never-read.cfg\n')
    gitFolder(join(root, '.git'), {
      config: [
        '[core]',
        '\tbare = false',
        '[include]',
        '\tpath = shared.cfg ; comment',
        '[includeIf "gitdir:**/x/"]',
        '\tpath = "../team settings.cfg"',
        `[include] path = ${join(outside, 'global.cfg').replaceAll('\\', '/')}`,
      ].join('\n'),
    })
    writeFileSync(join(root, '.git', 'shared.cfg'), '[include]\n\tpath = ../nested.cfg\n')
    writeFileSync(join(root, 'team settings.cfg'), '[filter "x"]\n')
    const entries = gitGuardEntries([root])
    const lines = shape(entries, root)
    expect(lines).toContain('tree .git present')
    expect(lines).toContain('file team settings.cfg present')
    expect(lines).toContain('file nested.cfg missing')
    expect(lines.some(line => line.includes('shared.cfg'))).toBe(false)
    expect(lines.some(line => line.includes('global.cfg') || line.includes('never-read'))).toBe(false)
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'nested.cfg')])
  })

  it('submodule git folders under modules are inside the tree; their own includes are still followed', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    gitFolder(join(root, '.git', 'modules', 'lib'), { folders: ['hooks'] })
    gitFolder(join(root, '.git', 'modules', 'vendor', 'deep'), { config: '[include]\n\tpath = ../../../../deep.cfg\n' })
    gitFolder(join(root, '.git', 'modules', 'lib', 'modules', 'inner'), { config: '[include]\n\tpath = ../../../../../inner.cfg\n' })
    expect(shape(gitGuardEntries([root]), root)).toEqual(['tree .git present', 'file deep.cfg missing', 'file inner.cfg missing'])
  })

  it('the .git entries of submodule checkouts that .gitmodules registers are guarded too', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    gitFolder(join(root, '.git', 'modules', 'lib'))
    mkdirSync(join(root, 'lib'))
    writeFileSync(join(root, 'lib', '.git'), 'gitdir: ../.git/modules/lib\n')
    gitFolder(join(root, 'vendor', 'embedded', '.git'))
    mkdirSync(join(root, 'unlisted'))
    gitFolder(join(root, 'unlisted', '.git'))
    writeFileSync(join(root, '.gitmodules'), [
      '[submodule "lib"]',
      '\tpath = lib',
      '\turl = https://example.invalid/lib.git',
      '[submodule "embedded"]',
      '\tpath = "vendor/embedded"',
      '[submodule "outside"]',
      '\tpath = ../escape',
    ].join('\r\n'))
    expect(shape(gitGuardEntries([root]), root)).toEqual([
      'anchor lib present',
      'tree .git present',
      'anchor vendor present',
      'file lib/.git present',
      'file .gitmodules present',
      'anchor vendor/embedded present',
      'tree vendor/embedded/.git present',
    ])
  })

  it('a registered submodule checkout without a .git entry yet: the name is guarded (a gap) and the checkout anchored', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(root, 'deps', 'lib'), { recursive: true })
    writeFileSync(join(root, '.gitmodules'), '[submodule "lib"]\n\tpath = deps/lib\n')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present', 'anchor deps present', 'anchor deps/lib present', 'file .gitmodules present', 'file deps/lib/.git missing'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'deps', 'lib', '.git')])
  })

  it('a root that git reads as a bare repository: HEAD, settings and git folders by name, with gaps for object backends', () => {
    const root = tempRoot()
    gitFolder(root)
    const entries = gitGuardEntries([root])
    expect(shape(entries, root).sort()).toEqual([
      'file HEAD present',
      'file commondir missing',
      'file config present',
      'file config.worktree missing',
      'tree .git missing',
      'tree hooks missing',
      'tree info missing',
      'tree modules missing',
      'tree worktrees missing',
    ])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toContain(join(root, 'commondir'))
  })

  it('a root-level HEAD without a repository is guarded so it cannot be made a valid one', () => {
    const root = tempRoot()
    writeFileSync(join(root, 'HEAD'), 'not a ref')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git missing', 'file HEAD present'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, '.git')])
  })

  it('a root-level folder named HEAD without a repository is an anchor: it cannot become a HEAD file, its contents stay writable', () => {
    const root = tempRoot()
    mkdirSync(join(root, 'HEAD'))
    writeFileSync(join(root, 'HEAD', 'notes.md'), 'x')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git missing', 'anchor HEAD present'])
    // The folder is a real file object, so only the missing .git is a gap.
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, '.git')])
    const covered = (path: string) => gitGuardCovers(entries, join(root, path), [root])
    expect(covered('HEAD')).toBe(true)
    for (const path of ['HEAD/x.ts', 'HEAD/notes.md', 'HEAD/deep/more.ts']) expect(covered(path), path).toBe(false)
    // A HEAD folder next to objects and refs is still not a bare repository.
    mkdirSync(join(root, 'objects'))
    mkdirSync(join(root, 'refs'))
    expect(shape(gitGuardEntries([root]), root)).toEqual(['tree .git missing', 'anchor HEAD present'])
  })

  it('a linked .git folder: the link is listed by name (a gap) and the folder it names is a tree', () => {
    const root = tempRoot()
    gitFolder(join(root, 'real-git'))
    symlinkSync(join(root, 'real-git'), join(root, '.git'), dirLinkType)
    const entries = gitGuardEntries([root])
    const link = entries.find(entry => entry.path === join(root, '.git'))
    expect(link).toMatchObject({ kind: 'file', exists: true, link: true })
    expect(shape(entries, root)).toContain('tree real-git present')
    expect(gitGuardGaps(entries)).toEqual([link])
  })

  it('a linked hook folder inside a git folder: its target inside the root is a tree too', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(root, 'tools', 'hooks'), { recursive: true })
    symlinkSync(join(root, 'tools', 'hooks'), join(root, '.git', 'hooks'), dirLinkType)
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present', 'anchor tools present', 'tree tools/hooks present'])
    expect(gitGuardGaps(entries)).toEqual([])
  })

  it('a linked hook folder whose target lies outside every root adds no entry for the target', () => {
    const root = tempRoot()
    const outside = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(outside, 'hooks'))
    symlinkSync(join(outside, 'hooks'), join(root, '.git', 'hooks'), dirLinkType)
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present'])
    expect(entries.some(entry => gitGuardComparablePath(entry.path).startsWith(gitGuardComparablePath(outside)))).toBe(false)
  })

  it('covers every root it is given and lists a shared git folder once', () => {
    const root = tempRoot()
    const extra = tempRoot()
    gitFolder(join(root, '.git'))
    gitFolder(join(extra, '.git'))
    const entries = gitGuardEntries([root, extra, root])
    expect(entries.filter(entry => entry.kind === 'tree').map(entry => entry.path).sort()).toEqual([join(extra, '.git'), join(root, '.git')].sort())
    expect(new Set(entries.map(entry => entry.path)).size).toBe(entries.length)
  })
})

describe('gitGuardEntries anchors', () => {
  it('anchors every folder between the root and a gitdir target, a common folder and an include target', () => {
    const root = tempRoot()
    gitFolder(join(root, 'work', 'store', 'repo.git'), { config: '[include]\n\tpath = ../../../cfg/deep/team.cfg\n' })
    writeFileSync(join(root, '.git'), 'gitdir: work/store/repo.git\n')
    mkdirSync(join(root, 'cfg', 'deep'), { recursive: true })
    writeFileSync(join(root, 'cfg', 'deep', 'team.cfg'), '[core]\n')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual([
      'anchor cfg present',
      'file .git present',
      'anchor work present',
      'anchor cfg/deep present',
      'anchor work/store present',
      'file cfg/deep/team.cfg present',
      'tree work/store/repo.git present',
    ])
    expect(gitGuardGaps(entries)).toEqual([])
  })

  it('a missing include target still anchors the folders on the way to it, present or not', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { config: '[include]\n\tpath = ../cfg/later/team.cfg\n' })
    mkdirSync(join(root, 'cfg'))
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['anchor cfg present', 'tree .git present', 'anchor cfg/later missing', 'file cfg/later/team.cfg missing'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'cfg', 'later'), join(root, 'cfg', 'later', 'team.cfg')])
  })

  it('a linked folder on the way to an include target: the link and the folder it names are anchors, the link a gap', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { config: '[include]\n\tpath = ../cfg/team.cfg\n' })
    mkdirSync(join(root, 'store', 'real-cfg'), { recursive: true })
    writeFileSync(join(root, 'store', 'real-cfg', 'team.cfg'), '[core]\n')
    symlinkSync(join(root, 'store', 'real-cfg'), join(root, 'cfg'), dirLinkType)
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual([
      'anchor cfg present',
      'tree .git present',
      'anchor store present',
      'anchor store/real-cfg present',
      'file store/real-cfg/team.cfg present',
    ])
    const link = entries.find(entry => entry.path === join(root, 'cfg'))
    expect(link).toMatchObject({ kind: 'anchor', link: true })
    expect(gitGuardGaps(entries)).toEqual([link])
  })

  it('a gitdir target whose own name is a link: the link is guarded by name and the folder it names is a tree', () => {
    const root = tempRoot()
    gitFolder(join(root, 'real.git'))
    symlinkSync(join(root, 'real.git'), join(root, 'linked'), dirLinkType)
    writeFileSync(join(root, '.git'), 'gitdir: linked\n')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['file .git present', 'file linked present', 'tree real.git present'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'linked')])
  })

  it.each(['outer first', 'inner first'])('a root nested in another root is anchored when it is on the way to an entry (%s)', (order) => {
    const outer = tempRoot()
    const inner = join(outer, 'packages', 'inner')
    gitFolder(join(inner, '.git'))
    const entries = gitGuardEntries(order === 'outer first' ? [outer, inner] : [inner, outer])
    expect(shape(entries, outer)).toEqual([
      'tree .git missing',
      'file HEAD missing',
      'anchor packages present',
      'anchor packages/inner present',
      'tree packages/inner/.git present',
    ])
    // Alone, the inner root has nothing above it to anchor.
    expect(shape(gitGuardEntries([inner]), inner)).toEqual(['tree .git present'])
  })
})

describe('gitGuardEntries read-only paths', () => {
  it('lists an existing folder as a tree and a file as a file, with the folders on the way anchored', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(root, '.cortex', 'aidlc', 'campaigns', 'c1'), { recursive: true })
    writeFileSync(join(root, '.cortex', 'aidlc', 'campaigns', 'c1', 'units.jsonl'), '')
    writeFileSync(join(root, '.cortex', 'settings.json'), '{}')
    const entries = gitGuardEntries([root], [join(root, '.cortex', 'aidlc', 'campaigns'), join(root, '.cortex', 'settings.json')])
    expect(shape(entries, root)).toEqual([
      'tree .git present',
      'anchor .cortex present',
      'anchor .cortex/aidlc present',
      'file .cortex/settings.json present',
      'tree .cortex/aidlc/campaigns present',
    ])
    expect(gitGuardGaps(entries)).toEqual([])
    const covered = (path: string) => gitGuardCovers(entries, join(root, path), [root])
    for (const path of ['.cortex', '.cortex/aidlc', '.cortex/aidlc/campaigns', '.cortex/aidlc/campaigns/c1/units.jsonl', '.cortex/aidlc/campaigns/new/integrity.json', '.cortex/settings.json']) {
      expect(covered(path), path).toBe(true)
    }
    for (const path of ['.cortex/notes.md', '.cortex/aidlc/kit.json', 'src/main.ts']) expect(covered(path), path).toBe(false)
  })

  it('a path that does not exist yet is a missing tree (a gap for object backends), its missing folders anchored by name', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    const entries = gitGuardEntries([root], [join(root, 'state', 'ledger')])
    expect(shape(entries, root)).toEqual(['tree .git present', 'anchor state missing', 'tree state/ledger missing'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'state'), join(root, 'state', 'ledger')])
    expect(gitGuardCovers(entries, join(root, 'state', 'ledger', 'units.jsonl'), [root])).toBe(true)
  })

  it('skips a path outside every root, lists a path once, and leaves a path inside a git folder to its tree', () => {
    const root = tempRoot()
    const outside = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(root, 'records'))
    const entries = gitGuardEntries([root], [join(outside, 'records'), join(root, 'records'), join(root, 'records'), join(root, '.git', 'hooks')])
    expect(shape(entries, root)).toEqual(['tree .git present', 'tree records present'])
    expect(gitGuardEntries([], [join(outside, 'records')])).toEqual([])
  })

  it('a linked read-only folder: the link is listed by name (a gap) and the folder it names inside the root is a tree', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    mkdirSync(join(root, 'store', 'records'), { recursive: true })
    symlinkSync(join(root, 'store', 'records'), join(root, 'records'), dirLinkType)
    const entries = gitGuardEntries([root], [join(root, 'records')])
    expect(shape(entries, root)).toEqual(['tree .git present', 'anchor store present', 'file records present', 'tree store/records present'])
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, 'records')])
  })

  it('rejects a relative path and a writable root itself, so the call cannot run unprotected', () => {
    const root = tempRoot()
    expect(() => gitGuardEntries([root], ['records'])).toThrow(SandboxInvalidRootError)
    expect(() => gitGuardEntries([root], ['records'])).toThrow(/Invalid read-only path "records": expected an absolute path/u)
    expect(() => gitGuardEntries([root], [root])).toThrow(/a writable root cannot be read-only as a whole/u)
  })

  it('assertReadOnlyPaths makes the same refusals without deriving entries, and accepts every other path', () => {
    const root = tempRoot()
    expect(() => assertReadOnlyPaths([root], ['records'])).toThrow(/Invalid read-only path "records": expected an absolute path/u)
    expect(() => assertReadOnlyPaths([root], [join(root, 'records'), root])).toThrow(SandboxInvalidRootError)
    expect(() => assertReadOnlyPaths([root], [join(root, 'records'), join(root, 'missing', 'deep'), join(tempRoot(), 'elsewhere')])).not.toThrow()
    expect(() => assertReadOnlyPaths([root], [])).not.toThrow()
    expect(() => assertReadOnlyPaths([root])).not.toThrow()
  })
})

describe('gitIncludeTargets', () => {
  it('reads include and includeIf paths only, with quotes, comments, optional prefix and home expansion', () => {
    const file = join(tmpdir(), 'repo', '.git', 'config')
    const text = [
      '[user]',
      '\tpath = not-an-include',
      '[Include]',
      '\tPATH = a.cfg # trailing',
      '\tpath = "quoted name.cfg"',
      '\tpath = :(optional)maybe.cfg',
      '[broken header',
      '\tpath =',
      '\tpath = "unterminated.cfg',
      '\tpath = ~',
      '; path = commented.cfg',
      '[includeIf "onbranch:main"] path = ~/home.cfg',
      '[core]',
      '\tpath = also-not',
    ].join('\n')
    expect(gitIncludeTargets(text, file)).toEqual([
      join(tmpdir(), 'repo', '.git', 'a.cfg'),
      join(tmpdir(), 'repo', '.git', 'quoted name.cfg'),
      join(tmpdir(), 'repo', '.git', 'maybe.cfg'),
      join(tmpdir(), 'repo', '.git', 'unterminated.cfg'),
      homedir(),
      join(homedir(), 'home.cfg'),
    ])
  })

  it('lexes settings as git does: escapes, continuation lines, quoted segments, comments, header shapes, and malformed lines read on', () => {
    const file = join(tmpdir(), 'repo', '.git', 'config')
    const at = (name: string) => join(tmpdir(), 'repo', '.git', name)
    const text = `﻿${[
      '[include]',
      '\tpath = a\\tb\\bc\\nd\\\\e\\"f\\qg.cfg',
      '\tpath = con\\',
      'tinued.cfg  ',
      '\tpath = "spaced ; kept.cfg"  # comment',
      '\tpath = mixed" quoted "part.cfg',
      '\tpath\t=  inner  space.cfg',
      '\tpath',
      '\tpath x = skipped.cfg',
      '1path = skipped.cfg',
      '# path = skipped.cfg',
      '[bad!name] path = skipped.cfg',
      '\tpath = after-bad-header.cfg',
      '[include "x\\"y"] path = escaped-subsection.cfg',
      '[include "open',
      '\tpath = after-open.cfg',
      '[include "x\\',
      '\tpath = after-backslash.cfg',
      '[include "x" ] path = skipped.cfg',
      '[include "x"',
      '\tpath = after-unclosed.cfg',
      '[core',
      '\tpath = still-include.cfg',
      '[core]',
      '\tpath = not-included.cfg',
      '[include]',
      '\tpath = "unterminated',
      'path = last.cfg',
      '\tpath',
    ].join('\n')}`
    expect(gitIncludeTargets(text, file)).toEqual([
      at('a\tb\bc\nd\\e"fqg.cfg'),
      at('continued.cfg'),
      at('spaced ; kept.cfg'),
      at('mixed quoted part.cfg'),
      at('inner  space.cfg'),
      at('after-bad-header.cfg'),
      at('escaped-subsection.cfg'),
      at('after-open.cfg'),
      at('after-backslash.cfg'),
      at('after-unclosed.cfg'),
      at('still-include.cfg'),
      at('unterminated'),
      at('last.cfg'),
    ])
    expect(gitIncludeTargets('[include]\r\n\tpath = crlf.cfg\r\n', file)).toEqual([at('crlf.cfg')])
  })
})

describe('gitGuardCovers', () => {
  it('refuses the whole git folder, its contents and folders holding it; allows the rest of the root', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { folders: ['hooks'] })
    const entries = gitGuardEntries([root])
    const covered = (path: string) => gitGuardCovers(entries, join(root, path))
    for (const path of ['.git/config', '.git/config.worktree', '.git/commondir', '.git/hooks/pre-commit', '.git/info/attributes', '.git', '.git/index', '.git/index.lock', '.git/objects/ab/cdef', '.git/HEAD', '.']) {
      expect(covered(path), path).toBe(true)
    }
    expect(gitGuardCovers(entries, root, [root])).toBe(false)
    expect(covered('src/main.ts')).toBe(false)
    expect(covered('.gitattributes')).toBe(false)
    expect(covered('.git-old')).toBe(false)
  })

  it('an anchor refuses its own name and a folder holding it, never what is inside it', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { config: '[include]\n\tpath = ../cfg/deep/team.cfg\n' })
    mkdirSync(join(root, 'cfg', 'deep'), { recursive: true })
    writeFileSync(join(root, 'cfg', 'deep', 'team.cfg'), '[core]\n')
    const entries = gitGuardEntries([root])
    const covered = (path: string) => gitGuardCovers(entries, join(root, path), [root])
    for (const path of ['cfg', 'cfg/deep', 'cfg/deep/team.cfg', 'cfg/deep/team.cfg/below']) expect(covered(path), path).toBe(true)
    for (const path of ['cfg/notes.md', 'cfg/deep/notes.md', 'cfg/other/team.cfg', 'cfg-old', 'src/main.ts']) expect(covered(path), path).toBe(false)
  })

  it('a guarded file also covers names below it (a .git file cannot become a folder)', () => {
    const root = tempRoot()
    writeFileSync(join(root, '.git'), 'gitdir: elsewhere\n')
    const entries = gitGuardEntries([root])
    expect(gitGuardCovers(entries, join(root, '.git', 'config'))).toBe(true)
  })

  it.runIf(process.platform === 'win32')('on Windows, case, trailing dots and spaces, and stream suffixes name the same file', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    const entries = gitGuardEntries([root])
    for (const alias of ['.GIT\\Config', '.git\\config.', '.git\\config ', '.git\\config::$DATA', '.git\\config:evil', '.git.\\config']) {
      expect(gitGuardCovers(entries, join(root, alias)), alias).toBe(true)
    }
    expect(gitGuardComparablePath('C:\\Work\\Repo\\.Git\\CONFIG::$DATA')).toBe('c:\\work\\repo\\.git\\config')
  })

  it('spells comparable paths per platform rules', () => {
    expect(gitGuardComparablePath('C:\\Work\\.Git\\CONFIG. ', 'win32')).toBe('c:\\work\\.git\\config')
    expect(gitGuardComparablePath('/Work/.Git/Config', 'darwin')).toBe('/work/.git/config')
    expect(gitGuardComparablePath('/Work/.Git/Config', 'linux')).toBe('/Work/.Git/Config')
  })

  it('a guarded tree at a filesystem root covers everything below it (separator-suffixed base)', () => {
    const fsRoot = parse(tmpdir()).root
    const entries: GitGuardEntry[] = [{ path: fsRoot, kind: 'tree', exists: true, link: false }]
    expect(gitGuardCovers(entries, join(fsRoot, 'anything'))).toBe(true)
  })
})

describe('gitGuardEntries edge cases', () => {
  it('pointer files without a usable target: no pointer guards the file alone, a missing target is held by name, a file target as a file', () => {
    const garbage = tempRoot()
    writeFileSync(join(garbage, '.git'), 'not a pointer\n')
    const empty = tempRoot()
    writeFileSync(join(empty, '.git'), 'gitdir:   \n')
    for (const root of [garbage, empty]) expect(shape(gitGuardEntries([root]), root)).toEqual(['file .git present'])
    // A child that created the folder would choose what git reads there: a
    // missing tree (a gap for object backends), and no .gitmodules entry,
    // since there is no git folder (and so no index) yet.
    const missing = tempRoot()
    writeFileSync(join(missing, '.git'), 'gitdir: nowhere\n')
    const missingEntries = gitGuardEntries([missing])
    expect(shape(missingEntries, missing)).toEqual(['file .git present', 'tree nowhere missing'])
    expect(gitGuardGaps(missingEntries).map(entry => entry.path)).toEqual([join(missing, 'nowhere')])
    expect(gitGuardCovers(missingEntries, join(missing, 'nowhere', 'config'), [missing])).toBe(true)
    // A file in its place cannot be swapped for a folder either.
    const file = tempRoot()
    writeFileSync(join(file, 'plain'), 'x')
    writeFileSync(join(file, '.git'), 'gitdir: plain\n')
    expect(shape(gitGuardEntries([file]), file)).toEqual(['file .git present', 'file plain present'])
    // A dangling link in its place is held by name as a link (a gap), like a linked .git.
    const dangling = tempRoot()
    mkdirSync(join(dangling, 'gone'))
    symlinkSync(join(dangling, 'gone'), join(dangling, 'store'), dirLinkType)
    rmSync(join(dangling, 'gone'), { recursive: true, force: true })
    writeFileSync(join(dangling, '.git'), 'gitdir: store\n')
    const danglingEntries = gitGuardEntries([dangling])
    expect(danglingEntries.find(entry => entry.path === join(dangling, 'store'))).toMatchObject({ kind: 'file', link: true })
    expect(gitGuardGaps(danglingEntries).map(entry => entry.path)).toContain(join(dangling, 'store'))
    const common = tempRoot()
    gitFolder(join(common, '.git'))
    writeFileSync(join(common, '.git', 'commondir'), 'gone\n')
    expect(shape(gitGuardEntries([common]), common)).toEqual(['tree .git present'])
  })

  it('a dangling .git link is guarded by name only', () => {
    const root = tempRoot()
    mkdirSync(join(root, 'gone'))
    symlinkSync(join(root, 'gone'), join(root, '.git'), dirLinkType)
    rmSync(join(root, 'gone'), { recursive: true, force: true })
    const entries = gitGuardEntries([root])
    expect(entries.find(entry => entry.path === join(root, '.git'))).toMatchObject({ kind: 'file', link: true })
    expect(entries.some(entry => entry.kind === 'tree')).toBe(false)
  })

  it('a root with HEAD and objects but no refs is not a bare repository', () => {
    const root = tempRoot()
    writeFileSync(join(root, 'HEAD'), 'ref: refs/heads/main\n')
    mkdirSync(join(root, 'objects'))
    expect(shape(gitGuardEntries([root]), root)).toEqual(['tree .git missing', 'file HEAD present'])
  })

  it('include chains stop at the git depth limit, repeats are scanned once, and the root itself is never listed', () => {
    const root = tempRoot()
    gitFolder(join(root, '.git'), { config: '[include]\n\tpath = ../chain-1.cfg\n\tpath = ../chain-1.cfg\n\tpath = ..\n' })
    for (let index = 1; index <= 12; index++) {
      writeFileSync(join(root, `chain-${String(index)}.cfg`), `[include]\n\tpath = chain-${String(index + 1)}.cfg\n`)
    }
    const entries = gitGuardEntries([root])
    const lines = shape(entries, root)
    expect(lines).toContain('file chain-10.cfg present')
    expect(lines).not.toContain('file chain-11.cfg present')
    expect(lines.filter(line => line === 'file chain-1.cfg present')).toHaveLength(1)
    expect(entries.some(entry => entry.path === root)).toBe(false)
  })

  it('the modules walk skips files, stops at its depth limit and at its folder budget', () => {
    const deep = tempRoot()
    gitFolder(join(deep, '.git'))
    mkdirSync(join(deep, '.git', 'modules'))
    writeFileSync(join(deep, '.git', 'modules', 'stray-file'), 'x')
    const nested = join(deep, '.git', 'modules', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i')
    gitFolder(nested, { config: `[include]\n\tpath = ${join(deep, 'too-deep.cfg').replaceAll('\\', '/')}\n` })
    gitFolder(join(deep, '.git', 'modules', 'a', 'b', 'c', 'shallow'), { config: `[include]\n\tpath = ${join(deep, 'shallow.cfg').replaceAll('\\', '/')}\n` })
    const deepPaths = gitGuardEntries([deep]).map(entry => entry.path)
    expect(deepPaths).toContain(join(deep, 'shallow.cfg'))
    expect(deepPaths).not.toContain(join(deep, 'too-deep.cfg'))

    const wide = tempRoot()
    gitFolder(join(wide, '.git'))
    for (let index = 0; index < 520; index++) mkdirSync(join(wide, '.git', 'modules', `m${String(index)}`), { recursive: true })
    mkdirSync(join(wide, 'sub', '.git'), { recursive: true })
    writeFileSync(join(wide, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n')
    expect(gitGuardEntries([wide]).some(entry => entry.path === join(wide, 'sub', '.git'))).toBe(false)
  })

  it('.gitmodules paths that are empty, the root itself, or nested deeper than the limit add nothing; a missing one holds only its .git name', () => {
    const root = tempRoot()
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, '.gitmodules'), '\tpath = ""\n\tpath = .\n\tpath = missing\n\tpath = s1\n')
    let dir = root
    for (let index = 1; index <= 10; index++) {
      dir = join(dir, `s${String(index)}`)
      mkdirSync(join(dir, '.git'), { recursive: true })
      writeFileSync(join(dir, '.gitmodules'), `\tpath = s${String(index + 1)}\n`)
    }
    const trees = gitGuardEntries([root]).filter(entry => entry.kind === 'tree').map(entry => entry.path)
    expect(trees).toContain(join(root, '.git'))
    expect(trees.some(path => path.endsWith(join('s8', '.git')))).toBe(true)
    expect(trees.some(path => path.endsWith(join('s9', '.git')))).toBe(false)
    expect(trees.some(path => path.includes('missing'))).toBe(false)
    expect(shape(gitGuardEntries([root]), root)).toContain('file missing/.git missing')
  })
})

describe('gitGuardEntries .gitmodules', () => {
  /** A repository at a fresh root whose git folder holds `index` (or none). */
  function repositoryWithIndex(index?: Buffer): string {
    const root = tempRoot()
    gitFolder(join(root, '.git'))
    if (index !== undefined) writeFileSync(join(root, '.git', 'index'), index)
    return root
  }
  const listsModules = (root: string): string | undefined => shape(gitGuardEntries([root]), root).find(line => line.includes('.gitmodules'))

  it('an existing .gitmodules is held as a settings file: no gap, and the name match refuses every write to it', () => {
    const root = repositoryWithIndex(indexBytes())
    writeFileSync(join(root, '.gitmodules'), '[submodule "none"]\n')
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present', 'file .gitmodules present'])
    expect(gitGuardGaps(entries)).toEqual([])
    const covered = (path: string) => gitGuardCovers(entries, join(root, path), [root])
    for (const path of ['.gitmodules', '.gitmodules/below']) expect(covered(path), path).toBe(true)
    for (const path of ['.gitmodules.bak', 'src/.gitmodules', '.gitattributes']) expect(covered(path), path).toBe(false)
  })

  it('a registered checkout with a .gitmodules of its own holds that file too', () => {
    const root = repositoryWithIndex()
    gitFolder(join(root, 'lib', '.git'))
    writeFileSync(join(root, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    writeFileSync(join(root, 'lib', '.gitmodules'), '[submodule "inner"]\n\tpath = inner\n')
    expect(shape(gitGuardEntries([root]), root)).toContain('file lib/.gitmodules present')
  })

  it('a missing .gitmodules is not listed when the index cannot list a gitlink: no index, or only files, in every index version and hash size', () => {
    expect(listsModules(repositoryWithIndex())).toBeUndefined()
    const indexes = [
      indexBytes({ modes: [] }),
      indexBytes({ modes: [0o100644, 0o100755, 0o120000] }),
      indexBytes({ version: 3, extended: true, modes: [0o100644, 0o100644] }),
      indexBytes({ version: 4, modes: [0o100644, 0o100644] }),
      indexBytes({ hashSize: 32, modes: [0o100644] }),
      indexBytes({ version: 4, hashSize: 32, modes: [0o100644] }),
      indexBytes({ longName: true }),
      indexBytes({ extensions: [['TREE', 25], ['EOIE', 12]] }),
    ]
    for (const [index, bytes] of indexes.entries()) {
      const root = repositoryWithIndex(bytes)
      expect(listsModules(root), `index ${String(index)}`).toBeUndefined()
      expect(gitGuardGaps(gitGuardEntries([root])), `index ${String(index)}`).toEqual([])
    }
  })

  it('a missing .gitmodules is a guarded name (a gap for object backends) when the index lists a gitlink, in every index version and hash size', () => {
    const indexes = [
      indexBytes({ modes: [0o100644, 0o160000] }),
      indexBytes({ version: 3, extended: true, modes: [0o160000] }),
      indexBytes({ version: 4, modes: [0o100644, 0o160000], varint: [0x81, 0x00] }),
      indexBytes({ hashSize: 32, modes: [0o160000] }),
      indexBytes({ version: 4, hashSize: 32, modes: [0o100644, 0o160000] }),
    ]
    for (const [index, bytes] of indexes.entries()) {
      const root = repositoryWithIndex(bytes)
      const entries = gitGuardEntries([root])
      expect(shape(entries, root), `index ${String(index)}`).toEqual(['tree .git present', 'file .gitmodules missing'])
      expect(gitGuardGaps(entries).map(entry => entry.path), `index ${String(index)}`).toEqual([join(root, '.gitmodules')])
      expect(gitGuardCovers(entries, join(root, '.gitmodules'), [root])).toBe(true)
    }
  })

  it('an index that may hide a gitlink, or that cannot be read completely, counts as listing one', () => {
    const cases: Record<string, Buffer> = {
      'sparse folder entry': indexBytes({ modes: [0o100644, 0o040000] }),
      'split index': indexBytes({ extensions: [['link', 20]] }),
      'too short': Buffer.from('x'),
      'no signature': Buffer.concat([Buffer.from('XXXX'), Buffer.alloc(40)]),
      'unknown version': Buffer.concat([indexHeader(0, 5), Buffer.alloc(20)]),
      'fewer entries than counted': Buffer.concat([indexHeader(2), indexBytes().subarray(12)]),
      'extended flags past the end': Buffer.concat([indexHeader(1), entryHeader(0x4000), Buffer.alloc(20)]),
      'v4 path without its NUL': Buffer.concat([indexHeader(1, 4), entryHeader(0), Buffer.from([0]), Buffer.from('abc'), Buffer.alloc(20)]),
      'long path without its NUL': Buffer.concat([indexHeader(1), entryHeader(0x0fff), Buffer.from('abc'), Buffer.alloc(20)]),
      'path longer than the file': Buffer.concat([indexHeader(1), entryHeader(100), Buffer.from('abc'), Buffer.alloc(20)]),
      'extension past the end': Buffer.concat([indexBytes().subarray(0, -20), Buffer.from('TREE'), Buffer.from([0, 0, 3, 232]), Buffer.alloc(20)]),
    }
    for (const [name, bytes] of Object.entries(cases)) {
      expect(listsModules(repositoryWithIndex(bytes)), name).toBe('file .gitmodules missing')
    }
    const folder = repositoryWithIndex()
    mkdirSync(join(folder, '.git', 'index'))
    expect(listsModules(folder)).toBe('file .gitmodules missing')
  })

  it('a git folder that is itself a writable root holds its index by no name, so a missing .gitmodules of its work tree is listed', () => {
    const work = tempRoot()
    const store = tempRoot()
    gitFolder(store)
    writeFileSync(join(work, '.git'), `gitdir: ${store.replaceAll('\\', '/')}\n`)
    expect(shape(gitGuardEntries([work, store]), work)).toContain('file .gitmodules missing')
  })

  it('reads .gitmodules as git and the kit runner do: an inline # or ; comment, the key on the header line and a continuation line each register lib', () => {
    const texts = [
      '[submodule "lib"]\n\tpath = lib # vendored\n',
      '[submodule "lib"]\n\tpath = "lib" ; checked out by hand\n',
      '[submodule "lib"] path = lib\n',
      '[submodule "lib"]\n\tpath\n\tpath = l\\\nib/\n',
    ]
    for (const text of texts) {
      const root = repositoryWithIndex()
      gitFolder(join(root, 'lib', '.git'))
      writeFileSync(join(root, '.gitmodules'), text)
      expect(shape(gitGuardEntries([root]), root), text).toEqual(['anchor lib present', 'tree .git present', 'tree lib/.git present', 'file .gitmodules present'])
    }
  })

  it('a registered checkout that is no folder now (missing, a file, or a link) still holds its .git name: missing, a gap, the checkout name anchored', () => {
    const missing = repositoryWithIndex()
    writeFileSync(join(missing, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    const missingEntries = gitGuardEntries([missing])
    expect(shape(missingEntries, missing)).toEqual(['anchor lib missing', 'tree .git present', 'file lib/.git missing', 'file .gitmodules present'])
    expect(missingEntries.find(entry => entry.path === join(missing, 'lib', '.git'))).toMatchObject({ kind: 'file', exists: false, link: false })
    expect(gitGuardGaps(missingEntries).map(entry => entry.path)).toEqual([join(missing, 'lib'), join(missing, 'lib', '.git')])
    expect(gitGuardCovers(missingEntries, join(missing, 'lib', '.git'), [missing])).toBe(true)
    expect(gitGuardCovers(missingEntries, join(missing, 'lib', '.git', 'config'), [missing])).toBe(true)

    const file = repositoryWithIndex()
    writeFileSync(join(file, 'lib'), 'not a folder\n')
    writeFileSync(join(file, '.gitmodules'), '[submodule "lib"]\n\tpath = lib/\n')
    const fileEntries = gitGuardEntries([file])
    expect(shape(fileEntries, file)).toEqual(['anchor lib present', 'tree .git present', 'file lib/.git missing', 'file .gitmodules present'])
    expect(gitGuardGaps(fileEntries).map(entry => entry.path)).toEqual([join(file, 'lib', '.git')])

    // A link to a folder outside every root: the link is held by name (a gap), nothing outside is listed.
    const linked = repositoryWithIndex()
    const elsewhere = tempRoot()
    gitFolder(join(elsewhere, '.git'))
    symlinkSync(elsewhere, join(linked, 'lib'), dirLinkType)
    writeFileSync(join(linked, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    const linkedEntries = gitGuardEntries([linked])
    expect(linkedEntries.find(entry => entry.path === join(linked, 'lib'))).toMatchObject({ kind: 'anchor', link: true })
    expect(linkedEntries.some(entry => entry.path.startsWith(elsewhere))).toBe(false)
    expect(gitGuardGaps(linkedEntries).map(entry => entry.path)).toEqual([join(linked, 'lib')])
  })

  it('a folder named .gitmodules, or a link to one, is an anchor: it cannot be swapped for a file', () => {
    const root = repositoryWithIndex(indexBytes({ modes: [0o160000] }))
    mkdirSync(join(root, '.gitmodules'))
    const entries = gitGuardEntries([root])
    expect(shape(entries, root)).toEqual(['tree .git present', 'anchor .gitmodules present'])
    expect(gitGuardGaps(entries)).toEqual([])
    expect(gitGuardCovers(entries, join(root, '.gitmodules', 'notes.md'), [root])).toBe(false)

    const linked = repositoryWithIndex()
    mkdirSync(join(linked, 'store'))
    symlinkSync(join(linked, 'store'), join(linked, '.gitmodules'), dirLinkType)
    const linkedEntries = gitGuardEntries([linked])
    expect(linkedEntries.find(entry => entry.path === join(linked, '.gitmodules'))).toMatchObject({ kind: 'anchor', link: true })
    expect(shape(linkedEntries, linked)).toContain('anchor store present')
    expect(gitGuardGaps(linkedEntries).map(entry => entry.path)).toEqual([join(linked, '.gitmodules')])
  })

  it.skipIf(process.platform === 'win32')('a linked .gitmodules is held by name (a gap) with its target, and its registrations are read through it', () => {
    const root = repositoryWithIndex()
    gitFolder(join(root, 'lib', '.git'))
    mkdirSync(join(root, 'settings'))
    writeFileSync(join(root, 'settings', 'modules.cfg'), '[submodule "lib"]\n\tpath = lib\n')
    symlinkSync(join(root, 'settings', 'modules.cfg'), join(root, '.gitmodules'))
    const entries = gitGuardEntries([root])
    expect(entries.find(entry => entry.path === join(root, '.gitmodules'))).toMatchObject({ kind: 'file', link: true })
    const lines = shape(entries, root)
    expect(lines).toContain('file settings/modules.cfg present')
    expect(lines).toContain('tree lib/.git present')
    expect(gitGuardGaps(entries).map(entry => entry.path)).toEqual([join(root, '.gitmodules')])
  })
})

describe('SandboxProvider.guardRepositoryMetadata (seam default)', () => {
  class ConfineOnly extends SandboxProvider {
    async confine(argv: readonly string[]): Promise<ConfinedArgv> {
      return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
    }
  }

  it('guards nothing: partial for workspace-write and danger-full-access, full for read-only, and honours cancellation', async () => {
    const ctx = new Context()
    await ctx.plugin(ConfineOnly)
    const provider = ctx.sandbox
    await expect(provider.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: tmpdir() })).resolves.toBe('partial')
    await expect(provider.guardRepositoryMetadata({ mode: 'read-only', workspaceRoot: tmpdir() })).resolves.toBe('full')
    await expect(provider.guardRepositoryMetadata({ mode: 'danger-full-access', workspaceRoot: tmpdir() })).resolves.toBe('partial')
    const reason = new Error('stop')
    await expect(provider.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: tmpdir() }, AbortSignal.abort(reason))).rejects.toBe(reason)
  })
})
