import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@cortex/cordis'
import { SandboxUnavailableError } from '@cortex/sandbox'
import LocalSandbox from '@cortex/sandbox-local'
import { worktreeNeedsFullAccess } from '../src/index.ts'
import { git, harness, repository, testAgent } from './harness.ts'

let ctx: Context | undefined
let root: string | undefined

const sandboxUsable = await (async () => {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return false
  const probe = new Context()
  try {
    await probe.plugin(LocalSandbox)
    await probe.sandbox.confine([process.execPath, '--version'], { mode: 'read-only', workspaceRoot: process.cwd() })
    return true
  } catch (error: unknown) {
    if (error instanceof SandboxUnavailableError) return false
    throw error
  } finally {
    await probe.fiber.dispose()
  }
})()

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

// With the real POSIX kernel sandbox mounted: the repository guard keeps .git read-only for every
// confined command, so a sandboxed Session is refused before the sandbox or Git is asked at all.
// Source-tree repositories stay outside the temporary directories independently writable under workspace-write.
describe.skipIf(!sandboxUsable)('worktree standing sandbox policy', () => {
  it.each(['read-only', 'workspace-write'] as const)('refuses creation under %s policy without touching the repository or the Session directory', async (mode) => {
    root = await repository(process.cwd())
    const pool = join(root, '.agents', 'worktrees')
    await mkdir(pool, { recursive: true })
    ctx = await harness(root, {}, mode)
    const agent = testAgent(ctx, root)
    const confine = vi.spyOn(ctx.sandbox, 'confine')
    await expect(ctx.worktrees.create(agent, { name: 'denied' })).rejects.toThrow(worktreeNeedsFullAccess(mode))
    expect(await readdir(pool)).toEqual([])
    expect(ctx.workingDirectory.get(agent.session)).toBe(root)
    expect(await git(root, 'branch', '--list', 'denied')).toBe('')
    expect(confine).not.toHaveBeenCalled()
  })

  it('does not widen a linked-checkout grant to the shared Git administration directory', async () => {
    root = await repository(process.cwd())
    const linked = join(root, 'linked')
    await git(root, 'worktree', 'add', '-b', 'linked', linked)
    ctx = await harness(linked, {}, 'workspace-write')
    const agent = testAgent(ctx, linked)
    const confine = vi.spyOn(ctx.sandbox, 'confine')
    await expect(ctx.worktrees.create(agent, { name: 'denied-admin' })).rejects.toThrow(worktreeNeedsFullAccess('workspace-write'))
    expect(ctx.workingDirectory.get(agent.session)).toBe(linked)
    expect(await git(root, 'branch', '--list', 'denied-admin')).toBe('')
    expect(confine).not.toHaveBeenCalled()
  })
})
