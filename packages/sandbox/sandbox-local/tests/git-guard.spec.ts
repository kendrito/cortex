/**
 * The repository-metadata guard through every LocalSandboxProvider dialect:
 * bwrap mounts (every git folder and guarded file as a read-only bind, every
 * anchor folder on the way to one as a mount point of its own), Seatbelt
 * case-folding name denies, Landlock partial enforcement, gaps that
 * make bwrap and windows-acl partial, and the windows-acl
 * rung (seam-managed guard per call, runner flags for agentless calls, and
 * the host pre-run `guardRepositoryMetadata`). The Win32 grant surface is
 * mocked here; native access checks live in git-guard-acl.spec.ts.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@cortex/cordis'
import { SandboxPreparationError } from '@cortex/sandbox'
import type { SandboxPolicy } from '@cortex/sandbox'
import { SessionId } from '@cortex/session'
import { LocalSandboxProvider } from '@cortex/sandbox-local'
import type { Config } from '@cortex/sandbox-local'
import { bwrapProfileArgs, gitGuardHeldByObjects, gitGuardProbeFiles, materialGitGuards, seatbeltProfileArgs } from '../src/profiles.ts'

const mockState = vi.hoisted(() => ({
  grants: [] as Array<{
    writeSid: string
    added: string[]
    guarded: Array<{ entries: Array<{ path: string; kind: string }>; probeWriters: boolean; probeFiles: string[] }>
    disposed: boolean
  }>,
  guardFailure: undefined as Error | undefined,
  createFailure: undefined as Error | undefined,
  disposeFailure: undefined as Error | undefined,
  /** Runs after each recorded guard apply (a child acting between the read and the deny entries). */
  afterGuard: undefined as (() => void) | undefined,
}))

vi.mock('@cortex/sandbox-windows-acl', () => {
  class MockAclWriteGrant {
    readonly writeSid: string
    readonly added: string[] = []
    readonly guarded: Array<{ entries: Array<{ path: string; kind: string }>; probeWriters: boolean; probeFiles: string[] }> = []
    disposed = false
    constructor(writeSid: string) {
      this.writeSid = writeSid
      mockState.grants.push(this)
    }
    static create(writeSid: string): MockAclWriteGrant {
      if (mockState.createFailure !== undefined) throw mockState.createFailure
      return new MockAclWriteGrant(writeSid)
    }
    add(path: string): void {
      this.added.push(path)
    }
    guard(
      entries: ReadonlyArray<{ path: string; kind: string }>,
      options: { probeWriters?: boolean; probeFiles?: readonly string[] } = {},
    ): void {
      this.guarded.push({
        entries: entries.map(entry => ({ path: entry.path, kind: entry.kind })),
        probeWriters: options.probeWriters === true,
        probeFiles: [...options.probeFiles ?? []],
      })
      if (mockState.guardFailure !== undefined) throw mockState.guardFailure
      mockState.afterGuard?.()
    }
    dispose(): void {
      this.disposed = true
      if (mockState.disposeFailure !== undefined) throw mockState.disposeFailure
    }
  }
  return {
    registerAclDiagnosisSkill: vi.fn(),
    AclWriteGrant: MockAclWriteGrant,
    isTempRootInsideWorkspace: () => false,
    workspaceWriteSid: () => 'S-1-4-42-42',
    tempWriteSid: (path: string) => `TEMP:${path}`,
  }
})

const scratch: string[] = []
const contexts: Context[] = []

beforeEach(() => {
  mockState.grants = []
  mockState.guardFailure = undefined
  mockState.createFailure = undefined
  mockState.disposeFailure = undefined
  mockState.afterGuard = undefined
})

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A canonical temp workspace holding a git folder with settings, hooks and info. */
function repository(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cortex-local-git-guard-')))
  scratch.push(root)
  for (const folder of ['objects', 'refs', 'hooks', 'info']) mkdirSync(join(root, '.git', folder), { recursive: true })
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(root, '.git', 'config'), '[core]\n\tbare = false\n')
  return root
}

/** A repository whose settings include `cfg/team.cfg`, which makes the `cfg` folder an anchor. */
function repositoryWithInclude(): string {
  const root = repository()
  writeFileSync(join(root, '.git', 'config'), '[include]\n\tpath = ../cfg/team.cfg\n')
  mkdirSync(join(root, 'cfg'))
  writeFileSync(join(root, 'cfg', 'team.cfg'), '[core]\n')
  return root
}

/** A repository whose included settings file is reached through a linked `cfg` folder. */
function repositoryWithLinkedInclude(): string {
  const root = repository()
  writeFileSync(join(root, '.git', 'config'), '[include]\n\tpath = ../cfg/team.cfg\n')
  mkdirSync(join(root, 'store', 'real-cfg'), { recursive: true })
  writeFileSync(join(root, 'store', 'real-cfg', 'team.cfg'), '[core]\n')
  symlinkSync(join(root, 'store', 'real-cfg'), join(root, 'cfg'), process.platform === 'win32' ? 'junction' : 'dir')
  return root
}

/** A canonical temp workspace that git reads as a bare repository (HEAD, objects, refs and config at the root). */
function bareWorkspace(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cortex-local-bare-')))
  scratch.push(root)
  for (const folder of ['objects', 'refs']) mkdirSync(join(root, folder))
  writeFileSync(join(root, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(root, 'config'), '[core]\n\tbare = true\n')
  return root
}

/** A repository workspace in a sub folder with the given name (regex characters in the path). */
function repositoryIn(name: string): string {
  const ws = join(plainWorkspace(), name)
  mkdirSync(join(ws, '.git'), { recursive: true })
  writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  return realpathSync.native(ws)
}

/** Escape regex characters the way the Seatbelt profile does. */
function re(text: string): string {
  return text.replace(/[.[\]()*+?{}|^$\\]/gu, String.raw`\$&`)
}

function plainWorkspace(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cortex-local-no-git-')))
  scratch.push(root)
  return root
}

async function provider(internals: LocalSandboxProvider['internals'], config: Config = {}): Promise<LocalSandboxProvider> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalSandboxProvider, config)
  const sandbox = ctx.sandbox as LocalSandboxProvider
  sandbox.internals = internals
  return sandbox
}

describe('repository-metadata guard: profile dialects', () => {
  it('bwrap binds every git folder read-only after the workspace bind', () => {
    const ws = repository()
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })
    const workspaceBind = args.indexOf('--bind')
    expect(args.slice(workspaceBind, workspaceBind + 3)).toEqual(['--bind', ws, ws])
    expect(args.slice(workspaceBind + 3)).toEqual(['--ro-bind', join(ws, '.git'), join(ws, '.git')])
  })

  it('bwrap binds existing settings files outside the git folder; a missing one is a gap it cannot hold', () => {
    const ws = repository()
    writeFileSync(join(ws, '.git', 'config'), '[include]\n\tpath = ../team.cfg\n\tpath = ../missing.cfg\n')
    writeFileSync(join(ws, 'team.cfg'), '[core]\n')
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })
    expect(args.slice(-3)).toEqual(['--ro-bind', join(ws, 'team.cfg'), join(ws, 'team.cfg')])
    expect(args).not.toContain(join(ws, 'missing.cfg'))
    expect(gitGuardHeldByObjects([ws])).toBe(false)
    expect(gitGuardHeldByObjects([repository()])).toBe(true)
    // A root without a repository: nothing exists that could refuse a new root-level .git or HEAD.
    expect(gitGuardHeldByObjects([plainWorkspace()])).toBe(false)
  })

  it('a per-call read-only path is bound read-only after its anchors; a missing one is a gap', () => {
    const ws = repository()
    mkdirSync(join(ws, '.cortex', 'campaigns'), { recursive: true })
    const records = join(ws, '.cortex', 'campaigns')
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [records] }
    const args = bwrapProfileArgs(policy)
    const workspaceBind = args.indexOf('--bind')
    expect(args.slice(workspaceBind + 3)).toEqual([
      '--ro-bind', join(ws, '.git'), join(ws, '.git'),
      '--bind', join(ws, '.cortex'), join(ws, '.cortex'),
      '--ro-bind', records, records,
    ])
    expect(gitGuardHeldByObjects([ws], [records])).toBe(true)
    expect(gitGuardHeldByObjects([ws], [join(ws, '.cortex', 'not-yet')])).toBe(false)
    expect(materialGitGuards([ws], [join(ws, '.cortex', 'not-yet')]).map(entry => entry.path)).toEqual([join(ws, '.git'), join(ws, '.cortex')])
    // Read-only mode writes nothing: no binds, and the paths are not consulted.
    expect(bwrapProfileArgs({ ...policy, mode: 'read-only' })).not.toContain(records)
  })

  it('seatbelt denies a per-call read-only path by name with everything below it, present or not', () => {
    const ws = repository()
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [join(ws, 'state', 'ledger')] })[1] ?? ''
    const denyAt = profile.lastIndexOf('(deny file-write* ')
    expect(profile.slice(denyAt)).toBe(
      `(deny file-write* (regex #"^${re(ws)}${re(sep)}\\.[gG][iI][tT](/.*)?$") (regex #"^${re(ws)}${re(sep)}[sS][tT][aA][tT][eE]$") `
      + `(regex #"^${re(ws)}${re(sep)}[sS][tT][aA][tT][eE]${re(sep)}[lL][eE][dD][gG][eE][rR](/.*)?$"))`,
    )
  })

  it('bwrap makes every folder on the way to a guarded path a mount point of its own (a writable bind), parents first', () => {
    const ws = repositoryWithInclude()
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })
    const workspaceBind = args.indexOf('--bind')
    expect(args.slice(workspaceBind + 3)).toEqual([
      '--bind', join(ws, 'cfg'), join(ws, 'cfg'),
      '--ro-bind', join(ws, '.git'), join(ws, '.git'),
      '--ro-bind', join(ws, 'cfg', 'team.cfg'), join(ws, 'cfg', 'team.cfg'),
    ])
    expect(gitGuardHeldByObjects([ws])).toBe(true)
  })

  it('a linked folder on the way to a guarded path cannot be held by a mount: it gets no bind and counts as a gap', () => {
    const ws = repositoryWithLinkedInclude()
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })
    expect(args).not.toContain(join(ws, 'cfg'))
    const workspaceBind = args.indexOf('--bind')
    expect(args.slice(workspaceBind + 3)).toEqual([
      '--ro-bind', join(ws, '.git'), join(ws, '.git'),
      '--bind', join(ws, 'store'), join(ws, 'store'),
      '--bind', join(ws, 'store', 'real-cfg'), join(ws, 'store', 'real-cfg'),
      '--ro-bind', join(ws, 'store', 'real-cfg', 'team.cfg'), join(ws, 'store', 'real-cfg', 'team.cfg'),
    ])
    expect(gitGuardHeldByObjects([ws])).toBe(false)
  })

  it('gitGuardProbeFiles lists the settings files present in guarded git folders', () => {
    const ws = repository()
    writeFileSync(join(ws, '.git', 'config.worktree'), '[core]\n')
    expect(gitGuardProbeFiles(materialGitGuards([ws]))).toEqual([join(ws, '.git', 'config'), join(ws, '.git', 'config.worktree')])
    expect(gitGuardProbeFiles([{ path: join(ws, '.git', 'config'), kind: 'file', exists: true, link: false }])).toEqual([])
  })
  it('bwrap read-only and a workspace without a repository get no guard binds (missing names cannot be bound)', () => {
    const ws = repository()
    expect(bwrapProfileArgs({ mode: 'read-only', workspaceRoot: ws })).not.toContain(join(ws, '.git'))
    const plain = plainWorkspace()
    expect(bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: plain }).filter(arg => arg === '--ro-bind')).toHaveLength(1)
  })

  it('a root-level folder named HEAD in a workspace without a repository is an anchor: bwrap binds it writable, never read-only', () => {
    const ws = plainWorkspace()
    mkdirSync(join(ws, 'HEAD'))
    const head = join(ws, 'HEAD')
    expect(materialGitGuards([ws]).map(entry => ({ path: entry.path, kind: entry.kind }))).toEqual([{ path: head, kind: 'anchor' }])
    const args = bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })
    const at = args.indexOf(head)
    expect(args.slice(at - 1, at + 2)).toEqual(['--bind', head, head])
    // Only the base profile's read-only bind of the file system: the folder stays writable inside.
    expect(args.filter(arg => arg === '--ro-bind')).toHaveLength(1)
    // The missing .git is still a gap, so the wrap stays partial.
    expect(gitGuardHeldByObjects([ws])).toBe(false)
  })

  it('materialGitGuards keeps existing, non-link entries only', () => {
    const ws = repository()
    expect(materialGitGuards([ws]).map(entry => entry.path)).not.toContain(join(ws, '.git', 'config.worktree'))
    expect(materialGitGuards([ws]).every(entry => entry.exists && !entry.link)).toBe(true)
  })

  it('seatbelt denies the guarded names after the allow with case-folding regexes, including names that do not exist yet', () => {
    const ws = repository()
    writeFileSync(join(ws, '.git', 'config'), '[include]\n\tpath = ../TEAM.cfg\n')
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })[1] ?? ''
    const allowAt = profile.indexOf('(allow file-write* (subpath')
    const denyAt = profile.lastIndexOf('(deny file-write* ')
    expect(allowAt).toBeGreaterThan(0)
    expect(denyAt).toBeGreaterThan(allowAt)
    expect(profile.slice(denyAt)).toBe(
      `(deny file-write* (regex #"^${re(ws)}${re(sep)}\\.[gG][iI][tT](/.*)?$") (regex #"^${re(ws)}${re(sep)}[tT][eE][aA][mM]\\.[cC][fF][gG]$"))`,
    )
    expect(profile).not.toContain(`(literal ${JSON.stringify(join(ws, '.git'))})`)
  })

  it('seatbelt denies an anchor by its exact name only, so what is inside it stays writable', () => {
    const ws = repositoryWithInclude()
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })[1] ?? ''
    const denyAt = profile.lastIndexOf('(deny file-write* ')
    expect(profile.slice(denyAt)).toBe(
      `(deny file-write* (regex #"^${re(ws)}${re(sep)}[cC][fF][gG]$") (regex #"^${re(ws)}${re(sep)}\\.[gG][iI][tT](/.*)?$") `
      + `(regex #"^${re(ws)}${re(sep)}[cC][fF][gG]${re(sep)}[tT][eE][aA][mM]\\.[cC][fF][gG]$"))`,
    )
  })

  it('seatbelt escapes regex characters of the root and keeps its spelling', () => {
    const ws = repositoryIn('A+b (x)')
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })[1] ?? ''
    expect(re(ws)).toContain(String.raw`A\+b \(x\)`)
    expect(profile).toContain(`(regex #"^${re(ws)}${re(sep)}\\.[gG][iI][tT](/.*)?$")`)
  })

  it('seatbelt folds case only below the deepest root holding the entry', () => {
    const outer = repositoryIn('Outer')
    const inner = join(outer, 'Inner')
    mkdirSync(join(inner, '.git'), { recursive: true })
    writeFileSync(join(inner, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: plainWorkspace(), additionalWritableRoots: [inner, outer] })[1] ?? ''
    expect(profile).toContain(`(regex #"^${re(outer)}${re(sep)}\\.[gG][iI][tT](/.*)?$")`)
    expect(profile).toContain(`(regex #"^${re(inner)}${re(sep)}\\.[gG][iI][tT](/.*)?$")`)
    // The nested root is anchored in the outer one (the outer root could move
    // it aside): one exact-name rule, folded below the outer root only.
    expect(profile).toContain(`(regex #"^${re(outer)}${re(sep)}[iI][nN][nN][eE][rR]$")`)
    expect(profile.split('[iI][nN][nN][eE][rR]')).toHaveLength(2)
  })

  it('seatbelt pins a root without a repository that is nested in another writable root by its exact name', () => {
    const outer = plainWorkspace()
    const inner = join(outer, 'app')
    mkdirSync(inner)
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: inner, additionalWritableRoots: [outer] })[1] ?? ''
    const deny = profile.slice(profile.lastIndexOf('(deny file-write* '))
    // Without this rule a child could move `app` aside and move a folder
    // holding a .git of its own into its place: neither rename would touch a
    // denied name. The rule is the exact name, so files in `app` stay writable.
    expect(deny).toContain(`(regex #"^${re(outer)}${re(sep)}[aA][pP][pP]$")`)
    expect(deny).toContain(`(regex #"^${re(inner)}${re(sep)}\\.[gG][iI][tT](/.*)?$")`)
    expect(deny).toContain(`(regex #"^${re(inner)}${re(sep)}[hH][eE][aA][dD]$")`)
    expect(deny).toContain(`(regex #"^${re(outer)}${re(sep)}\\.[gG][iI][tT](/.*)?$")`)
    // A root that is not nested needs no anchor: nothing above it is writable.
    const alone = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: inner })[1] ?? ''
    expect(alone).not.toContain('[aA][pP][pP]$')
  })

  it('seatbelt without a repository denies the root names that would create one, and nothing else', () => {
    const ws = plainWorkspace()
    const profile = seatbeltProfileArgs({ mode: 'workspace-write', workspaceRoot: ws })[1] ?? ''
    expect(profile.match(/\(deny file-write\*/gu)).toHaveLength(2)
    expect(profile.slice(profile.lastIndexOf('(deny file-write* '))).toBe(
      `(deny file-write* (regex #"^${re(ws)}${re(sep)}\\.[gG][iI][tT](/.*)?$") (regex #"^${re(ws)}${re(sep)}[hH][eE][aA][dD]$"))`,
    )
    // Read-only mode has no writable root, so there is nothing to carve out.
    expect((seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: ws })[1] ?? '').match(/\(deny file-write\*/gu)).toHaveLength(1)
  })
})

describe('repository-metadata guard: Landlock and the POSIX rungs', () => {
  const launcher = { landlockLauncher: 'landlock-run' }

  it('a Landlock wrap of a workspace holding a repository reports partial enforcement', async () => {
    const sandbox = await provider({ chain: ['landlock'], ...launcher })
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: repository() }
    expect((await sandbox.confine(['true'], policy)).enforcement).toBe('partial')
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
  })

  it('a Landlock wrap without a repository is partial too (a new root .git cannot be refused); read-only keeps full enforcement', async () => {
    const sandbox = await provider({ chain: ['landlock'], ...launcher })
    expect((await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: plainWorkspace() })).enforcement).toBe('partial')
    expect((await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: repository() })).enforcement).toBe('full')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'read-only', workspaceRoot: repository() })).resolves.toBe('full')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: plainWorkspace() })).resolves.toBe('partial')
  })

  it('a root without a repository: bwrap and an operator runner answer partial, Seatbelt holds the names and stays full', async () => {
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: plainWorkspace() }
    const bwrap = await provider({ chain: ['bwrap'] })
    expect((await bwrap.confine(['true'], policy)).enforcement).toBe('partial')
    await expect(bwrap.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    const commandRunner = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    expect((await commandRunner.confine(['true'], policy)).enforcement).toBe('partial')
    await expect(commandRunner.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    const seatbelt = await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' })
    expect((await seatbelt.confine(['true'], policy)).enforcement).toBe('full')
    await expect(seatbelt.guardRepositoryMetadata(policy)).resolves.toBe('full')
  })

  it('a missing per-call read-only path makes the wrap partial on bwrap and an operator runner, never the repository answer', async () => {
    const ws = repository()
    mkdirSync(join(ws, 'records'))
    const held: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [join(ws, 'records')] }
    const missing: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [join(ws, 'not-yet')] }
    const bwrap = await provider({ chain: ['bwrap'] })
    const confined = await bwrap.confine(['true'], held)
    expect(confined.enforcement).toBe('full')
    expect(confined.argv.join(' ')).toContain(`--ro-bind ${join(ws, 'records')} ${join(ws, 'records')}`)
    expect((await bwrap.confine(['true'], missing)).enforcement).toBe('partial')
    await expect(bwrap.guardRepositoryMetadata(missing)).resolves.toBe('full')
    const commandRunner = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    expect((await commandRunner.confine(['true'], held)).enforcement).toBe('full')
    expect((await commandRunner.confine(['true'], missing)).enforcement).toBe('partial')
    await expect(commandRunner.guardRepositoryMetadata(missing)).resolves.toBe('full')
    const seatbelt = await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' })
    expect((await seatbelt.confine(['true'], missing)).enforcement).toBe('full')
    await expect(bwrap.confine(['true'], { ...held, readOnlyPaths: ['records'] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
  })

  it('an invalid per-call read-only path stops the call on a Landlock rung that is already partial (older ABI), where no entries are derived', async () => {
    const ws = repository()
    const sandbox = await provider({ chain: ['landlock', 'bwrap'], ...launcher, probeLandlock: () => 'partial' })
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
    await expect(sandbox.confine(['true'], { ...policy, readOnlyPaths: ['records'] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    await expect(sandbox.confine(['true'], { ...policy, readOnlyPaths: [ws] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    // A valid path runs (Landlock cannot hold it: partial), and so does a path outside every root.
    const confined = await sandbox.confine(['true'], { ...policy, readOnlyPaths: [join(ws, 'records'), join(plainWorkspace(), 'elsewhere')] })
    expect(confined.enforcement).toBe('partial')
    expect(confined.argv[0]).toBe('landlock-run')
    // The paths add nothing under read-only, so they are not checked there.
    expect((await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: ws, readOnlyPaths: ['records'] })).enforcement).toBe('partial')
  })

  it('an invalid per-call read-only path stops the call on an operator runner and on a full Landlock rung too', async () => {
    const ws = repository()
    const commandRunner = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    await expect(commandRunner.confine(['true'], { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [ws] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    const landlock = await provider({ chain: ['landlock'], ...launcher })
    await expect(landlock.confine(['true'], { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: ['records'] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
  })

  it('an operator runnerCommand speaks the bwrap profile, so the guard is in every wrap; gaps make it partial', async () => {
    const sandbox = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    const ws = repository()
    const confined = await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: ws })
    expect(confined.argv).toContain('--ro-bind')
    expect(confined.argv).toContain(join(ws, '.git'))
    expect(confined.enforcement).toBe('full')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
    const bare = bareWorkspace()
    expect((await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: bare })).enforcement).toBe('partial')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: bare })).resolves.toBe('partial')
    expect((await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: bare })).enforcement).toBe('full')
  })

  it('bwrap reports partial for a workspace whose guard has gaps (a bare-looking root), for the wrap and the host pre-run', async () => {
    const sandbox = await provider({ chain: ['bwrap'] })
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: bareWorkspace() }
    expect((await sandbox.confine(['true'], policy)).enforcement).toBe('partial')
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    expect((await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: repository() })).enforcement).toBe('full')
  })

  it('a linked folder on the way to a guarded path makes bwrap partial; Seatbelt holds the link by name and stays full', async () => {
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: repositoryWithLinkedInclude() }
    const bwrap = await provider({ chain: ['bwrap'] })
    expect((await bwrap.confine(['true'], policy)).enforcement).toBe('partial')
    await expect(bwrap.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    const seatbelt = await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' })
    expect((await seatbelt.confine(['true'], policy)).enforcement).toBe('full')
    await expect(seatbelt.guardRepositoryMetadata(policy)).resolves.toBe('full')
    const anchored: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: repositoryWithInclude() }
    expect((await bwrap.confine(['true'], anchored)).enforcement).toBe('full')
    await expect(bwrap.guardRepositoryMetadata(anchored)).resolves.toBe('full')
  })

  it('read-only is full and danger-full-access is partial on every rung', async () => {
    const rungs: Array<LocalSandboxProvider['internals']> = [
      { chain: ['bwrap'] },
      { chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' },
      { chain: ['landlock'], landlockLauncher: 'landlock-run' },
      { platform: 'win32', windowsAclRunnerArgs: ['node', 'windows-acl-runner.js'] },
    ]
    for (const internals of rungs) {
      const sandbox = await provider(internals)
      await expect(sandbox.guardRepositoryMetadata({ mode: 'read-only', workspaceRoot: repository() })).resolves.toBe('full')
      await expect(sandbox.guardRepositoryMetadata({ mode: 'danger-full-access', workspaceRoot: repository() })).resolves.toBe('partial')
    }
    const commandRunner = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    await expect(commandRunner.guardRepositoryMetadata({ mode: 'danger-full-access', workspaceRoot: repository() })).resolves.toBe('partial')
    expect(mockState.grants).toEqual([])
  })
  it('honours cancellation and the closed runner union', async () => {
    const sandbox = await provider({ chain: ['bwrap'] })
    const reason = new Error('stop')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: repository() }, AbortSignal.abort(reason))).rejects.toBe(reason)
    ;(sandbox as unknown as { selectedRunner: unknown }).selectedRunner = { runner: 'chroot', enforcement: 'full' }
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: repository() })).rejects.toThrow('unreachable variant')
  })

  it('bwrap and Seatbelt guard in every wrap: nothing to redo before a host git run', async () => {
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: repository() }
    await expect((await provider({ chain: ['bwrap'] })).guardRepositoryMetadata(policy)).resolves.toBe('full')
    await expect((await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' })).guardRepositoryMetadata(policy)).resolves.toBe('full')
  })
})

describe('repository-metadata guard: windows-acl rung (mocked grants)', () => {
  const runner = { platform: 'win32', windowsAclRunnerArgs: ['node', 'windows-acl-runner.js'] }

  it('a session confine guards the workspace git paths with the standing workspace grant, on every call', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('guard-1') }
    const confined = await sandbox.confine(['pwsh'], policy)
    await sandbox.confine(['pwsh'], policy)
    expect(confined.argv.some(arg => arg.startsWith('--guard-'))).toBe(false)
    const workspaceGrant = mockState.grants.find(grant => grant.writeSid === 'S-1-4-42-42')
    expect(workspaceGrant?.added).toEqual([ws])
    expect(workspaceGrant?.guarded).toHaveLength(2)
    expect(workspaceGrant?.guarded[0]).toEqual({
      probeWriters: false,
      probeFiles: [],
      entries: [{ path: join(ws, '.git'), kind: 'tree' }],
    })
    expect(confined.enforcement).toBe('partial')
  })

  it('an agentless workspace-write call hands the guard paths to the runner, which owns the DACLs then', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    const confined = await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws })
    expect(confined.argv).toEqual([
      'node', 'windows-acl-runner.js',
      '--workspace', ws, '--temp', tmpdir(), '--mode', 'workspace-write',
      '--guard-tree', join(ws, '.git'),
      '--', 'pwsh',
    ])
    expect(mockState.grants).toEqual([])
  })

  it('anchors reach the runner and the grant as their own kind, parents first', async () => {
    const ws = repositoryWithInclude()
    const sandbox = await provider(runner)
    const confined = await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws })
    expect(confined.argv.slice(confined.argv.indexOf('--guard-anchor'), confined.argv.indexOf('--'))).toEqual([
      '--guard-anchor', join(ws, 'cfg'),
      '--guard-tree', join(ws, '.git'),
      '--guard-file', join(ws, 'cfg', 'team.cfg'),
    ])
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
    expect(mockState.grants[0]?.guarded[0]?.entries).toEqual([
      { path: join(ws, 'cfg'), kind: 'anchor' },
      { path: join(ws, '.git'), kind: 'tree' },
      { path: join(ws, 'cfg', 'team.cfg'), kind: 'file' },
    ])
  })

  it('a linked folder on the way to a guarded path is reported partial by the host pre-run guard', async () => {
    const ws = repositoryWithLinkedInclude()
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    expect(mockState.grants[0]?.guarded[0]?.entries.map(entry => entry.path)).not.toContain(join(ws, 'cfg'))
  })

  it('read-only calls carry no guard flags and apply no guard', async () => {
    const sandbox = await provider(runner)
    const confined = await sandbox.confine(['pwsh'], { mode: 'read-only', workspaceRoot: repository() })
    expect(confined.argv.some(arg => arg.startsWith('--guard-'))).toBe(false)
    expect(mockState.grants).toEqual([])
  })

  it('guardRepositoryMetadata re-applies the guard and probes for held writers, with a transient SID handle when no grant stands', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
    expect(mockState.grants).toHaveLength(1)
    expect(mockState.grants[0]?.added).toEqual([])
    expect(mockState.grants[0]?.guarded[0]?.probeWriters).toBe(true)
    expect(mockState.grants[0]?.guarded[0]?.probeFiles).toEqual([join(ws, '.git', 'config')])
    expect(mockState.grants[0]?.disposed).toBe(true)
  })

  it('guardRepositoryMetadata uses the standing workspace grant once a session confined there', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('guard-2') })
    const before = mockState.grants.length
    await sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })
    expect(mockState.grants).toHaveLength(before)
    const workspaceGrant = mockState.grants.find(grant => grant.writeSid === 'S-1-4-42-42')
    expect(workspaceGrant?.guarded.at(-1)?.probeWriters).toBe(true)
    expect(workspaceGrant?.disposed).toBe(false)
  })

  it('a workspace whose guard has gaps is guarded as far as possible and reported partial', async () => {
    const ws = bareWorkspace()
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    expect(mockState.grants[0]?.guarded[0]?.entries).toEqual([
      { path: join(ws, 'HEAD'), kind: 'file' },
      { path: join(ws, 'config'), kind: 'file' },
    ])
    expect(mockState.grants[0]?.guarded[0]?.probeFiles).toEqual([])
  })

  it('a workspace without a repository has nothing to guard yet and is reported partial (a new root .git cannot be refused)', async () => {
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: plainWorkspace() })).resolves.toBe('partial')
    expect(mockState.grants).toEqual([])
  })

  it('a folder named head in a workspace without a repository reaches the grant and the runner as an anchor, and the host pre-run answers partial', async () => {
    const ws = plainWorkspace()
    // Lower case where the file system folds case: there it is the name HEAD.
    mkdirSync(join(ws, process.platform === 'win32' ? 'head' : 'HEAD'))
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    expect(mockState.grants[0]?.guarded[0]?.entries).toEqual([{ path: join(ws, 'HEAD'), kind: 'anchor' }])
    const agentless = await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws })
    expect(agentless.argv.slice(agentless.argv.indexOf('--mode') + 2, agentless.argv.indexOf('--'))).toEqual(['--guard-anchor', join(ws, 'HEAD')])
  })

  it('per-call read-only paths reach the standing grant (session call) and the runner flags (agentless call), not the host pre-run guard', async () => {
    const ws = repository()
    mkdirSync(join(ws, '.cortex', 'campaigns'), { recursive: true })
    const records = join(ws, '.cortex', 'campaigns')
    const sandbox = await provider(runner)
    await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('guard-ro'), readOnlyPaths: [records] })
    const workspaceGrant = mockState.grants.find(grant => grant.writeSid === 'S-1-4-42-42')
    expect(workspaceGrant?.guarded[0]).toEqual({
      probeWriters: false,
      probeFiles: [],
      entries: [{ path: join(ws, '.git'), kind: 'tree' }, { path: join(ws, '.cortex'), kind: 'anchor' }, { path: records, kind: 'tree' }],
    })
    const agentless = await sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [records, join(ws, 'not-yet')] })
    expect(agentless.argv.slice(agentless.argv.indexOf('--guard-tree'), agentless.argv.indexOf('--'))).toEqual([
      '--guard-tree', join(ws, '.git'),
      '--guard-anchor', join(ws, '.cortex'),
      '--guard-tree', records,
    ])
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [records] })).resolves.toBe('full')
    expect(workspaceGrant?.guarded.at(-1)?.entries).toEqual([{ path: join(ws, '.git'), kind: 'tree' }])
    const readOnly = await sandbox.confine(['pwsh'], { mode: 'read-only', workspaceRoot: ws, readOnlyPaths: [records] })
    expect(readOnly.argv.some(arg => arg.startsWith('--guard-'))).toBe(false)
  })

  it('extra writable roots are never inspected on the windows-acl rung, and read-only paths keep their rules beside them', async () => {
    const ws = repository()
    mkdirSync(join(ws, 'records'))
    const records = join(ws, 'records')
    const extra = plainWorkspace()
    const file = join(extra, 'file.txt')
    writeFileSync(file, 'file')
    const additionalWritableRoots = [extra, join(extra, 'missing'), file]
    const sandbox = await provider(runner)
    const agentless: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
    const session: SandboxPolicy = { ...agentless, sessionId: SessionId('guard-extra') }
    // (a) No read-only paths: the call resolves and the runner arguments are the ones without extra roots.
    for (const policy of [agentless, session]) {
      const original = await sandbox.confine(['pwsh'], policy)
      await expect(sandbox.confine(['pwsh'], { ...policy, additionalWritableRoots })).resolves.toEqual(original)
    }
    // (b) A valid read-only path inside the workspace is still guarded: runner flag (agentless), standing grant (session).
    const flagged = await sandbox.confine(['pwsh'], { ...agentless, additionalWritableRoots, readOnlyPaths: [records] })
    expect(flagged.argv.slice(flagged.argv.indexOf('--guard-tree'), flagged.argv.indexOf('--'))).toEqual([
      '--guard-tree', join(ws, '.git'),
      '--guard-tree', records,
    ])
    await sandbox.confine(['pwsh'], { ...session, additionalWritableRoots, readOnlyPaths: [records] })
    const workspaceGrant = mockState.grants.find(grant => grant.writeSid === 'S-1-4-42-42')
    expect(workspaceGrant?.guarded.at(-1)?.entries).toEqual([{ path: join(ws, '.git'), kind: 'tree' }, { path: records, kind: 'tree' }])
    // A read-only path naming an extra root itself is skipped: this rung grants no extra root to processes.
    const plain = await sandbox.confine(['pwsh'], agentless)
    await expect(sandbox.confine(['pwsh'], { ...agentless, additionalWritableRoots, readOnlyPaths: [extra] })).resolves.toEqual(plain)
    // (c) An invalid read-only path still stops the call, with or without extra roots, before anything is guarded.
    const guardsBefore = workspaceGrant?.guarded.length
    for (const policy of [agentless, session, { ...agentless, additionalWritableRoots }, { ...session, additionalWritableRoots }]) {
      await expect(sandbox.confine(['pwsh'], { ...policy, readOnlyPaths: ['records'] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
      await expect(sandbox.confine(['pwsh'], { ...policy, readOnlyPaths: [ws] })).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    }
    expect(workspaceGrant?.guarded.length).toBe(guardsBefore)
    // Read-only mode checks neither.
    await expect(sandbox.confine(['pwsh'], { mode: 'read-only', workspaceRoot: ws, additionalWritableRoots, readOnlyPaths: ['records'] })).resolves.toMatchObject({ enforcement: 'partial' })
  })

  it('guardRepositoryMetadata holds an existing .gitmodules as a file and reads its registrations', async () => {
    const ws = repository()
    mkdirSync(join(ws, 'lib', '.git'), { recursive: true })
    writeFileSync(join(ws, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
    expect(mockState.grants[0]?.guarded[0]?.entries).toEqual([
      { path: join(ws, 'lib'), kind: 'anchor' },
      { path: join(ws, '.git'), kind: 'tree' },
      { path: join(ws, 'lib', '.git'), kind: 'tree' },
      { path: join(ws, '.gitmodules'), kind: 'file' },
    ])
    expect(mockState.grants[0]?.guarded).toHaveLength(1)
  })

  it('guardRepositoryMetadata answers partial for a registered checkout that is no folder yet: its .git name cannot be held by an ACL', async () => {
    const ws = repository()
    writeFileSync(join(ws, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    const sandbox = await provider(runner)
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    expect(mockState.grants[0]?.guarded).toHaveLength(1)
    expect(mockState.grants[0]?.guarded[0]?.entries).toEqual([
      { path: join(ws, '.git'), kind: 'tree' },
      { path: join(ws, '.gitmodules'), kind: 'file' },
    ])
  })

  it('guardRepositoryMetadata derives the entries again after applying them, and guards what a .gitmodules replaced before the deny entries landed registers', async () => {
    const ws = repository()
    writeFileSync(join(ws, '.gitmodules'), '[submodule "none"]\n')
    mkdirSync(join(ws, 'planted', '.git'), { recursive: true })
    const sandbox = await provider(runner)
    let applies = 0
    mockState.afterGuard = () => {
      applies++
      // The child swaps the file between the read and the apply: the deny
      // entries land by path, on the replacement, which registers a checkout
      // the first derivation never saw.
      if (applies === 1) writeFileSync(join(ws, '.gitmodules'), '[submodule "planted"]\n\tpath = planted\n')
    }
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
    const guarded = mockState.grants.flatMap(grant => grant.guarded)
    expect(guarded).toHaveLength(2)
    expect(guarded[0]?.entries.map(entry => entry.path)).not.toContain(join(ws, 'planted', '.git'))
    expect(guarded[1]?.entries).toContainEqual({ path: join(ws, 'planted', '.git'), kind: 'tree' })
    expect(guarded.every(apply => apply.probeWriters)).toBe(true)
  })

  it('guardRepositoryMetadata answers partial when the entries still change after four applies', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    let applies = 0
    mockState.afterGuard = () => {
      applies++
      mkdirSync(join(ws, `m${String(applies)}`, '.git'), { recursive: true })
      writeFileSync(join(ws, '.gitmodules'), Array.from({ length: applies }, (_, index) => `[submodule "m${String(index + 1)}"]\n\tpath = m${String(index + 1)}\n`).join(''))
    }
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    expect(applies).toBe(4)
  })

  it('a transient SID handle that cannot be created, or whose cleanup fails, fails closed', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    mockState.createFailure = new Error('no SID')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).rejects.toThrow(/repository metadata guard failed: Error: no SID/u)
    mockState.createFailure = undefined
    mockState.guardFailure = new Error('held open for writing')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).rejects.toThrow(/repository metadata guard failed: Error: held open for writing/u)
    expect(mockState.grants.at(-1)?.disposed).toBe(true)
    mockState.guardFailure = undefined
    mockState.disposeFailure = new Error('free failed')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).rejects.toThrow(/repository metadata guard cleanup failed/u)
    mockState.guardFailure = new Error('held open for writing')
    const failing = sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })
    await expect(failing).rejects.toBeInstanceOf(SandboxPreparationError)
    await expect(failing).rejects.toThrow(/its cleanup also failed/u)
  })

  it('a failed guard fails closed with SANDBOX_PREPARATION_FAILED, for the confine and for the host pre-run', async () => {
    const ws = repository()
    const sandbox = await provider(runner)
    mockState.guardFailure = new Error('held open for writing')
    const confining = sandbox.confine(['pwsh'], { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('guard-3') })
    await expect(confining).rejects.toBeInstanceOf(SandboxPreparationError)
    await expect(confining).rejects.toMatchObject({ code: 'SANDBOX_PREPARATION_FAILED' })
    await expect(confining).rejects.toThrow(/repository metadata guard/u)
    const before = mockState.grants.length
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).rejects.toThrow(/held open for writing/u)
    expect(mockState.grants.length).toBe(before)
  })
})

describe('repository-metadata guard: a repository above the workspace (repositoryRoot)', () => {
  const acl = { platform: 'win32', windowsAclRunnerArgs: ['node', 'windows-acl-runner.js'] }

  /** A repository with the workspace two folders below it (the monorepo layout). */
  function monorepo(): { repo: string; ws: string } {
    const repo = repository()
    const ws = join(repo, 'packages', 'app')
    mkdirSync(ws, { recursive: true })
    return { repo, ws }
  }

  it('windows-acl answers full for a repository outside the workspace root, with or without an extra root over it, and applies nothing', async () => {
    const { repo, ws } = monorepo()
    const sandbox = await provider(acl)
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [repo] }
    // The workspace root itself holds no repository: the answer about it stays partial.
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    await expect(sandbox.guardRepositoryMetadata(policy, undefined, ws)).resolves.toBe('partial')
    await expect(sandbox.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws }, undefined, repo)).resolves.toBe('full')
    expect(mockState.grants).toEqual([])
    await expect(sandbox.guardRepositoryMetadata({ ...policy, mode: 'read-only' }, undefined, repo)).resolves.toBe('full')
    await expect(sandbox.guardRepositoryMetadata({ ...policy, mode: 'danger-full-access' }, undefined, repo)).resolves.toBe('partial')
  })

  it('windows-acl holds what that repository registers inside the workspace root, and a gap there is partial', async () => {
    const { repo, ws } = monorepo()
    writeFileSync(join(repo, '.gitmodules'), '[submodule "lib"]\n\tpath = packages/app/lib\n')
    const sandbox = await provider(acl)
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [repo] }
    // The registered checkout has no folder yet: its .git name cannot be held by an ACL.
    await expect(sandbox.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('partial')
    mkdirSync(join(ws, 'lib', '.git'), { recursive: true })
    writeFileSync(join(ws, 'lib', '.git', 'HEAD'), 'ref: refs/heads/main\n')
    mockState.grants = []
    await expect(sandbox.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
    const applied = mockState.grants.flatMap(grant => grant.guarded.flatMap(apply => apply.entries))
    expect(applied).toContainEqual({ path: join(ws, 'lib', '.git'), kind: 'tree' })
    // Nothing outside the workspace root gets an ACL: confined commands cannot write there.
    expect(applied.every(entry => entry.path === ws || entry.path.startsWith(`${ws}${sep}`))).toBe(true)
    // Without the extra root the fence does not know that checkout (the registration is outside its roots).
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws }, undefined, repo)).resolves.toBe('partial')
  })

  it('bwrap, an operator runner and Seatbelt answer by that repository alone; Landlock stays partial', async () => {
    const { repo, ws } = monorepo()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [repo] }
    const bwrap = await provider({ chain: ['bwrap'] })
    // As a whole the roots have a gap (a new .git at the workspace root); the repository asked about has none.
    await expect(bwrap.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    await expect(bwrap.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
    const commandRunner = await provider({}, { runnerCommand: ['my-runner'], runnerFailureSignatures: ['my-runner: '] })
    await expect(commandRunner.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
    const seatbelt = await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' })
    await expect(seatbelt.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
    const landlock = await provider({ chain: ['landlock'], landlockLauncher: 'landlock-run' })
    await expect(landlock.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('partial')
    // No root reaches the repository: nothing of it is writable on any rung.
    const alone: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
    await expect(bwrap.guardRepositoryMetadata(alone, undefined, repo)).resolves.toBe('full')
    await expect(landlock.guardRepositoryMetadata(alone, undefined, repo)).resolves.toBe('full')
    // A gap of that repository (a settings file it includes does not exist yet) is partial on bwrap, held by name on Seatbelt.
    writeFileSync(join(repo, '.git', 'config'), '[include]\n\tpath = ../team.cfg\n')
    await expect(bwrap.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('partial')
    await expect(seatbelt.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('full')
  })

  it('a repository inside a writable root that is not a root itself is held by no wrap and no fence: partial on every rung', async () => {
    const parent = plainWorkspace()
    const repo = join(parent, 'repo')
    mkdirSync(join(repo, '.git', 'objects'), { recursive: true })
    mkdirSync(join(repo, '.git', 'refs'))
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const ws = join(repo, 'packages', 'app')
    mkdirSync(ws, { recursive: true })
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, additionalWritableRoots: [parent] }
    for (const sandbox of [
      await provider(acl),
      await provider({ chain: ['bwrap'] }),
      await provider({ chain: ['seatbelt'], seatbeltExec: 'sandbox-exec' }),
      await provider({ chain: ['landlock'], landlockLauncher: 'landlock-run' }),
    ]) {
      await expect(sandbox.guardRepositoryMetadata(policy, undefined, repo)).resolves.toBe('partial')
    }
  })
})
