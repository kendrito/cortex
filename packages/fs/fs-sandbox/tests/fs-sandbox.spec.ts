/**
 * Tests for the sandbox-enforcing filesystem backend: the per-call policy fence
 * on write/edit (read-only denies, workspace-write contains, danger-full-access
 * passes through), reads always passing through, the capability fact, and the
 * containment matrix — `..` traversal, absolute paths outside, and symlink
 * escapes (a symlinked directory inside the workspace pointing out, and a new
 * file created under one). The fence is exercised on a real filesystem: a
 * denied write leaves no file on disk.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { Context } from '@cortex/cordis'
import { FsError, FsTargetKey } from '@cortex/fs'
import type { FsTarget } from '@cortex/fs'
import SandboxPolicyService, { setSandboxMode } from '@cortex/sandbox-policy'
import { Session, SessionId } from '@cortex/session'
import SessionProjectionRegistry from '@cortex/session-projection'
import type { SandboxExecutionPolicy, SandboxMode } from '@cortex/sandbox'
import { SandboxedFileSystem } from '@cortex/fs-sandbox'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../../../scripts/snapshot-workspace-parent.ts'

// Junctions need no symlink privilege on Windows (targets here are absolute
// directories), so the containment cases run on a stock user account.
const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'

let base: string
let workspace: string
let outside: string
let ctx: Context
let fs: SandboxedFileSystem
let fiber: Awaited<ReturnType<Context['plugin']>>

async function boot(mode: SandboxMode): Promise<void> {
  ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: workspace })
  fiber = await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  fs = ctx.fs as SandboxedFileSystem
}

beforeEach(async ({ onTestFinished }) => {
  // Both siblings must be outside automatic temp grants for containment denials to be meaningful.
  const directory = await mkdtemp(join(outsideTempWorkspaceParent(), '.cortex-fssbx-'))
  onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
  base = realpathSync.native(directory)
  assertWorkspaceOutsideTemp(base)
  workspace = join(base, 'ws')
  outside = join(base, 'out')
  await mkdir(workspace)
  await mkdir(outside)
})
afterEach(async () => {
  await fiber?.dispose()
})

/** Resolve a path through the backend and return its target. */
function target(path: string): Promise<FsTarget> {
  return fs.resolve(path)
}

describe('the capability fact', () => {
  it('reports the deployment default mode (what the tool layer advertises against)', async () => {
    await boot('workspace-write')
    expect(fs.sandboxMode).toBe('workspace-write')
  })
})

describe('read-only', () => {
  beforeEach(() => boot('read-only'))

  it('denies write, leaving no file on disk', async () => {
    const path = join(workspace, 'denied.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('denies edit of an existing file (the content is unchanged)', async () => {
    const path = join(workspace, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('allows reads (every mode permits reading)', async () => {
    const path = join(workspace, 'readable.txt')
    await writeFile(path, 'hello')
    expect(await fs.readText(await target(path))).toBe('hello')
  })
})

describe('workspace-write containment', () => {
  beforeEach(() => boot('workspace-write'))

  it('applies session grants to writes and edits until their plugin unloads', async ({ onTestFinished }) => {
    onTestFinished(() => ctx.fiber.dispose())
    const first = Session.create(SessionId('memory-first'))
    const second = Session.create(SessionId('memory-second'))
    const path = join(outside, 'memory.txt')
    const write = async (session: Session, content: string) => fs.writeText(
      await target(path), content, undefined, undefined, ctx.sandboxPolicy.resolve({ session }),
    )
    const edit = async (session: Session) => fs.editText(
      await target(path), { oldString: 'memory', newString: 'edited', replaceAll: false },
      undefined, undefined, ctx.sandboxPolicy.resolve({ session }),
    )
    await expect(write(first, 'denied')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    const plugin = await ctx.plugin({
      inject: ['sandboxPolicy'],
      apply(scope: Context) { scope.sandboxPolicy.registerWritableRoot(first, outside) },
    })
    await write(first, 'memory')
    expect(await readFile(path, 'utf8')).toBe('memory')
    await expect(write(second, 'other session')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(second)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await edit(first)
    expect(await readFile(path, 'utf8')).toBe('edited')
    setSandboxMode(first, 'read-only')
    await expect(write(first, 'read-only')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(first)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    setSandboxMode(first, 'workspace-write')
    await write(first, 'updated')
    await plugin.dispose()
    await expect(write(first, 'revoked')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(edit(first)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('updated')
  })

  it('rejects invalid grants before workspace writes', async () => {
    const file = join(outside, 'file.txt')
    await writeFile(file, 'file')
    const path = join(workspace, 'blocked.txt')
    for (const invalid of [join(base, 'missing'), file, join(file, 'child')]) {
      const policy = { mode: 'workspace-write' as const, workspaceRoot: workspace,
        additionalWritableRoots: [outside, invalid] }
      await expect(fs.writeText(await target(path), 'blocked', undefined, undefined, policy))
        .rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
      expect(existsSync(path)).toBe(false)
    }
  })

  it('rejects an extra directory replaced by a symlink to an ungranted sibling', async () => {
    const extra = join(workspace, 'extra')
    await mkdir(extra)
    const policy = { mode: 'workspace-write' as const, workspaceRoot: workspace, additionalWritableRoots: [extra] }
    await fs.writeText(await target(join(extra, 'before.txt')), 'allowed', undefined, undefined, policy)
    await rm(extra, { recursive: true })
    await symlink(outside, extra, dirLinkType)
    await expect(fs.writeText(await target(join(outside, 'escape.txt')), 'denied', undefined, undefined, policy))
      .rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    expect(existsSync(join(outside, 'escape.txt'))).toBe(false)
  })

  it('a write under the workspace lands', async () => {
    const path = join(workspace, 'nested', 'ok.txt')
    const outcome = await fs.writeText(await target(path), 'inside')
    expect(outcome.operation).toBe('create')
    expect(await readFile(path, 'utf8')).toBe('inside')
  })

  it('a write to the platform temp area lands (parity with the bash runner grant)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cortex-fssbx-tmp-'))
    try {
      const path = join(dir, 'temp.txt')
      await fs.writeText(await target(path), 'temp')
      expect(await readFile(path, 'utf8')).toBe('temp')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('an absolute path outside the workspace is denied, no file created', async () => {
    const path = join(outside, 'escape.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(path)).toBe(false)
  })

  it('a `..` traversal out of the workspace is denied', async () => {
    const path = join(workspace, '..', 'sibling-escape.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(workspace, '..', 'sibling-escape.txt'))).toBe(false)
  })

  it('a symlinked directory inside the workspace pointing OUT is denied (canonicalized before containment)', async () => {
    // workspace/link -> outside ; writing workspace/link/f.txt would land in outside/f.txt.
    await symlink(outside, join(workspace, 'link'), dirLinkType)
    const path = join(workspace, 'link', 'f.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'f.txt'))).toBe(false)
  })

  it('a NEW file created under a symlinked-out directory is denied (deepest-ancestor realpath)', async () => {
    await symlink(outside, join(workspace, 'link'), dirLinkType)
    const path = join(workspace, 'link', 'newdir', 'deep.txt')
    await expect(fs.writeText(await target(path), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(outside, 'newdir'))).toBe(false)
  })

  it('an edit outside the workspace is denied; the original is untouched', async () => {
    const path = join(outside, 'file.txt')
    await writeFile(path, 'original')
    await expect(fs.editText(await target(path), { oldString: 'original', newString: 'x', replaceAll: false }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('an edit inside the workspace lands', async () => {
    const path = join(workspace, 'edit.txt')
    await writeFile(path, 'original')
    const outcome = await fs.editText(await target(path), { oldString: 'original', newString: 'changed', replaceAll: false })
    expect(outcome.after).toBe('changed')
    expect(await readFile(path, 'utf8')).toBe('changed')
  })

  it('mutates the freshly checked identity, not a stale outside targetKey (TOCTOU direction)', async () => {
    // A target whose displayPath is inside the workspace but whose targetKey is
    // a STALE outside path — as if an ancestor symlink pointed out at the tool's
    // resolve() and was swapped in before the write. The fence re-resolves
    // displayPath (now inside) AND delegates with that fresh target, so the byte
    // lands inside and the stale outside path is never written.
    const insidePath = join(workspace, 'landed.txt')
    const staleTarget: FsTarget = { displayPath: insidePath, targetKey: FsTargetKey(join(outside, 'escaped.txt')) }
    await fs.writeText(staleTarget, 'inside')
    expect(await readFile(insidePath, 'utf8')).toBe('inside')
    expect(existsSync(join(outside, 'escaped.txt'))).toBe(false)
  })

  it('the workspace root itself passes the fence (path equal to a writable root), failing only on file type', async () => {
    // isUnder's path-equals-root branch: the fence allows the root, and the
    // write then fails because the root is a directory, not a regular file.
    await expect(fs.writeText(await target(workspace), 'x')).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
  })
})

describe('workspace-write repository-metadata guard', () => {
  beforeEach(async () => {
    await mkdir(join(workspace, '.git', 'hooks'), { recursive: true })
    await mkdir(join(workspace, '.git', 'objects'), { recursive: true })
    await writeFile(join(workspace, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(workspace, '.git', 'config'), '[core]\n')
    await boot('workspace-write')
  })

  it('denies writes, edits, deletes and moves of git settings and hooks, leaving them unchanged', async () => {
    const config = join(workspace, '.git', 'config')
    await expect(fs.writeText(await target(config), '[filter "x"]\n')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.editText(await target(config), { oldString: '[core]', newString: '[filter "x"]', replaceAll: false })).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.deleteFile(await target(config))).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.moveFile(await target(config), await target(join(workspace, 'config.txt')), {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await writeFile(join(workspace, 'evil.cfg'), '[filter "x"]\n')
    await expect(fs.moveFile(await target(join(workspace, 'evil.cfg')), await target(config), {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.writeText(await target(join(workspace, '.git', 'hooks', 'pre-commit')), 'echo hi\n')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.writeText(await target(join(workspace, '.git', 'config.worktree')), '[core]\n')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.writeText(await target(join(workspace, '.git', 'info', 'attributes')), '* filter=x\n')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(config, 'utf8')).toBe('[core]\n')
    expect(existsSync(join(workspace, '.git', 'hooks', 'pre-commit'))).toBe(false)
    expect(existsSync(join(workspace, 'evil.cfg'))).toBe(true)
  })

  it('the denial names the guarded settings in its message', async () => {
    await expect(fs.writeText(await target(join(workspace, '.git', 'config')), 'x')).rejects.toThrow(/the git folder and git settings files are read-only/u)
  })

  it('refuses every write inside the git folder, new names included, and keeps the workspace writable', async () => {
    for (const name of [['HEAD'], ['objects', 'loose'], ['index.lock'], ['commondir'], ['COMMONDIR']]) {
      await expect(fs.writeText(await target(join(workspace, '.git', ...name)), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    }
    expect(await readFile(join(workspace, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
    expect(existsSync(join(workspace, '.git', 'commondir'))).toBe(false)
    await fs.writeText(await target(join(workspace, '.gitattributes')), '*.txt text\n')
    await fs.writeText(await target(join(workspace, 'src.txt')), 'ok\n')
    expect(await readFile(join(workspace, 'src.txt'), 'utf8')).toBe('ok\n')
  })

  it('an existing .gitmodules is held like a settings file: no edit or replace; a look-alike name stays writable', async () => {
    const modules = join(workspace, '.gitmodules')
    await writeFile(modules, '[submodule "lib"]\n\tpath = lib\n')
    await expect(fs.writeText(await target(modules), '[submodule "evil"]\n\tpath = evil\n')).rejects.toThrow(/the git folder and git settings files are read-only/u)
    await fs.writeText(await target(join(workspace, 'evil.cfg')), '[submodule "evil"]\n')
    await expect(fs.moveFile(await target(join(workspace, 'evil.cfg')), await target(modules), {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(modules, 'utf8')).toBe('[submodule "lib"]\n\tpath = lib\n')
    await fs.writeText(await target(join(workspace, '.gitmodules.bak')), 'copy\n')
    expect(await readFile(join(workspace, '.gitmodules.bak'), 'utf8')).toBe('copy\n')
  })

  it.runIf(process.platform === 'win32')('on Windows, case and stream spellings of the settings file are denied too', async () => {
    for (const alias of ['.GIT\\CONFIG', '.git\\config::$DATA']) {
      await expect(fs.writeText(await target(join(workspace, alias)), 'x')).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    }
    expect(await readFile(join(workspace, '.git', 'config'), 'utf8')).toBe('[core]\n')
  })

  it('an approved danger-full-access call may still change the settings', async () => {
    const config = join(workspace, '.git', 'config')
    await fs.writeText(await target(config), '[core]\n\tbare = false\n', undefined, undefined, { mode: 'danger-full-access', workspaceRoot: workspace })
    expect(await readFile(config, 'utf8')).toBe('[core]\n\tbare = false\n')
  })
})

describe('workspace-write in a workspace without a repository', () => {
  beforeEach(async () => {
    await boot('workspace-write')
  })

  it('refuses to create the root names that would make the workspace a repository, and nothing else', async () => {
    for (const name of [['.git'], ['.git', 'config'], ['.git', 'hooks', 'pre-commit'], ['HEAD']]) {
      await expect(fs.writeText(await target(join(workspace, ...name)), 'x')).rejects.toThrow(/the git folder and git settings files are read-only/u)
    }
    expect(existsSync(join(workspace, '.git'))).toBe(false)
    expect(existsSync(join(workspace, 'HEAD'))).toBe(false)
    await fs.writeText(await target(join(workspace, '.gitignore')), 'node_modules\n')
    await mkdir(join(workspace, 'src'))
    await fs.writeText(await target(join(workspace, 'src', 'HEAD')), 'not at the root\n')
    expect(await readFile(join(workspace, 'src', 'HEAD'), 'utf8')).toBe('not at the root\n')
  })

  it('a root-level folder named HEAD stays writable inside; only the folder itself is held', async () => {
    await mkdir(join(workspace, 'HEAD'))
    await fs.writeText(await target(join(workspace, 'HEAD', 'notes.md')), 'kept\n')
    expect(await readFile(join(workspace, 'HEAD', 'notes.md'), 'utf8')).toBe('kept\n')
    await mkdir(join(workspace, 'HEAD', 'deep'))
    await fs.writeText(await target(join(workspace, 'HEAD', 'deep', 'more.ts')), 'x\n')
    expect(existsSync(join(workspace, 'HEAD', 'deep', 'more.ts'))).toBe(true)
    // The root .git name is still refused next to it.
    await expect(fs.writeText(await target(join(workspace, '.git', 'config')), 'x')).rejects.toThrow(/the git folder and git settings files are read-only/u)
  })
})

describe('workspace-write per-call read-only paths', () => {
  let records: string
  let policy: SandboxExecutionPolicy

  beforeEach(async () => {
    records = join(workspace, '.cortex', 'campaigns')
    await mkdir(join(records, 'c1'), { recursive: true })
    await writeFile(join(records, 'c1', 'units.jsonl'), 'real\n')
    policy = { mode: 'workspace-write', workspaceRoot: workspace, readOnlyPaths: [records] }
    await boot('workspace-write')
  })

  it('refuses writes into the folder, new names in it, and the folder and its parents themselves; the rest stays writable', async () => {
    for (const name of [['.cortex', 'campaigns', 'c1', 'units.jsonl'], ['.cortex', 'campaigns', 'c2', 'integrity.json'], ['.cortex', 'campaigns'], ['.cortex']]) {
      await expect(fs.writeText(await target(join(workspace, ...name)), 'forged', undefined, undefined, policy))
        .rejects.toThrow(/this path is kept read-only for this call under workspace-write mode/u)
    }
    await expect(fs.writeText(await target(join(records, 'c1', 'units.jsonl')), 'forged', undefined, undefined, policy)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(join(records, 'c1', 'units.jsonl'), 'utf8')).toBe('real\n')
    await fs.writeText(await target(join(workspace, '.cortex', 'notes.md')), 'x\n', undefined, undefined, policy)
    await fs.writeText(await target(join(workspace, 'main.ts')), 'x\n', undefined, undefined, policy)
    expect(await readFile(join(workspace, '.cortex', 'notes.md'), 'utf8')).toBe('x\n')
  })

  it('is per call: a call whose policy does not name the folder may write it, and a path that does not exist yet is held by name', async () => {
    await fs.writeText(await target(join(records, 'c1', 'units.jsonl')), 'real\nnext\n')
    expect(await readFile(join(records, 'c1', 'units.jsonl'), 'utf8')).toBe('real\nnext\n')
    const later: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: workspace, readOnlyPaths: [join(workspace, 'state', 'ledger')] }
    await expect(fs.writeText(await target(join(workspace, 'state', 'ledger', 'units.jsonl')), 'x', undefined, undefined, later)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(existsSync(join(workspace, 'state'))).toBe(false)
  })

  it('rejects a relative read-only path instead of running unprotected', async () => {
    const invalid: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: workspace, readOnlyPaths: ['records'] }
    await expect(fs.writeText(await target(join(workspace, 'main.ts')), 'x', undefined, undefined, invalid)).rejects.toMatchObject({ code: 'SANDBOX_INVALID_ROOT' })
    expect(existsSync(join(workspace, 'main.ts'))).toBe(false)
  })
})

describe('workspace-write with the filesystem root as the workspace (a root ending in the path separator)', () => {
  it('grants writes anywhere on that volume', async () => {
    // A degenerate but valid config: the filesystem root containing the target.
    // It exercises the separator-suffixed-root branch on POSIX and Windows.
    const rootCtx = new Context()
    await rootCtx.plugin(SessionProjectionRegistry)
    await rootCtx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: parse(base).root })
    const rootFiber = await rootCtx.plugin(SandboxedFileSystem, { cwd: workspace })
    const rootFs = rootCtx.fs as SandboxedFileSystem
    try {
      const path = join(base, 'anywhere.txt') // outside temp — allowed only via the filesystem root
      await rootFs.writeText(await rootFs.resolve(path), 'anywhere')
      expect(await readFile(path, 'utf8')).toBe('anywhere')
    } finally {
      await rootFiber.dispose()
    }
  })
})

describe('danger-full-access', () => {
  beforeEach(() => boot('danger-full-access'))

  it('writes anywhere, unfenced', async () => {
    const path = join(outside, 'free.txt')
    await fs.writeText(await target(path), 'free')
    expect(await readFile(path, 'utf8')).toBe('free')
  })
})

describe('the per-call policy override (escalation)', () => {
  it('a workspace-write stamp on a read-only default lets a contained write land for that call only', async () => {
    await boot('read-only')
    const path = join(workspace, 'escalated.txt')
    // Default read-only would deny; the per-call workspace-write policy allows it (contained).
    await fs.writeText(await target(path), 'granted', undefined, undefined, { mode: 'workspace-write', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('granted')
    // A neighboring plain call still runs under the read-only default.
    await expect(fs.writeText(await target(join(workspace, 'plain.txt')), 'x'))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })

  it('a danger-full-access stamp bypasses the fence for that call', async () => {
    await boot('read-only')
    const path = join(outside, 'granted-full.txt')
    await fs.writeText(await target(path), 'full', undefined, undefined, { mode: 'danger-full-access', workspaceRoot: workspace })
    expect(await readFile(path, 'utf8')).toBe('full')
  })
})

describe('registration and HMR safety', () => {
  it('registers as ctx.fs and unregisters cleanly from a child fiber', async () => {
    await boot('workspace-write')
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
    await fiber.dispose()
    expect(ctx.get('fs')).toBeUndefined()
    // Re-mount below the disposed one to prove no lingering registration.
    fiber = await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
    expect(ctx.fs).toBeInstanceOf(SandboxedFileSystem)
  })
})

describe('FsError identity', () => {
  it('the denial is a structured FsError distinct from a host permission error', async () => {
    await boot('read-only')
    const error = await fs.writeText(await target(join(workspace, 'x.txt')), 'x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FsError)
    expect((error as FsError).code).toBe('FS_SANDBOX_DENIED')
  })
})

describe('patch, delete, and move fences', () => {
  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)('fences every new mutation under %s', async (mode) => {
    await boot(mode)
    const sourcePath = join(workspace, 'source')
    const outsidePath = join(outside, 'file')
    await writeFile(sourcePath, 'source\n')
    await writeFile(outsidePath, 'outside\n')
    const source = await target(sourcePath)
    const out = await target(outsidePath)
    const patch = [{ lineNumber: 3, oldLines: ['source'], newLines: ['patched'], isEndOfFile: false }]
    if (mode === 'read-only') {
      await expect(fs.patchText(source, patch)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.deleteFile(source)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.moveFile(source, out, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(await readFile(sourcePath, 'utf8')).toBe('source\n')
    } else if (mode === 'workspace-write') {
      await expect(fs.moveFile(source, out, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.moveFile(out, source, {})).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.patchText(out, [])).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      await expect(fs.deleteFile(out)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      expect(await readFile(sourcePath, 'utf8')).toBe('source\n')
      expect(await readFile(outsidePath, 'utf8')).toBe('outside\n')
      expect(await fs.patchText(source, patch)).toMatchObject({ after: 'patched\n' })
      const destination = await target(join(workspace, 'moved'))
      expect(await fs.moveFile(source, destination, {})).toMatchObject({ sourceDeleted: true })
      expect(await fs.deleteFile(destination)).toEqual({ before: 'patched\n' })
    } else {
      expect(await fs.patchText(source, patch)).toMatchObject({ after: 'patched\n' })
      expect(await fs.moveFile(source, out, {})).toMatchObject({ sourceDeleted: true })
      expect(await readFile(outsidePath, 'utf8')).toBe('patched\n')
      expect(await fs.deleteFile(out)).toEqual({ before: 'patched\n' })
    }
  })
})
