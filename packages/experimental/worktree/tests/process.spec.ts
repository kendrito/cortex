import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@cortex/cordis'
import type { SandboxExecutionPolicy } from '@cortex/sandbox'
import { runCommand } from '../src/process.ts'

/** A subprocess provider double that records each spawn specification. */
function fakeContext() {
  const spawn = vi.fn((_spec: { env: NodeJS.ProcessEnv; argv: readonly string[] }) => ({
    done: Promise.resolve({ exitCode: 0, signal: null }),
    collected: {
      stdout: { readFrom: () => ({ text: 'ok', lossy: false }) },
      stderr: { readFrom: () => ({ text: '', lossy: false }) },
    },
    terminate: () => {},
    waitForExit: () => Promise.resolve(),
  }))
  const ctx = { subprocess: { resolveExecutable: (command: string) => Promise.resolve(command), spawn } } as unknown as Context
  return { ctx, spawn }
}

const config = { timeoutMs: 5_000, graceMs: 100, maxOutputBytes: 1024 }
const policy = { mode: 'danger-full-access' } as SandboxExecutionPolicy

describe('worktree command environment', () => {
  it('forces GIT_NO_LAZY_FETCH after caller overrides and keeps the argv intact', async () => {
    const { ctx, spawn } = fakeContext()
    const argv = ['git', '--no-lazy-fetch', 'status'] as const
    await expect(runCommand(ctx, config, policy, '/repo', argv, new AbortController().signal, [0], {
      GIT_NO_LAZY_FETCH: '0', GIT_LFS_SKIP_SMUDGE: '0',
    })).resolves.toEqual({ stdout: 'ok', exitCode: 0 })
    const spec = spawn.mock.calls[0]![0]
    expect(spec.env['GIT_NO_LAZY_FETCH']).toBe('1')
    // Ordinary overrides still apply; only the lazy-fetch switch is pinned.
    expect(spec.env['GIT_LFS_SKIP_SMUDGE']).toBe('0')
    expect(spec.env['GIT_DIR']).toBeUndefined()
    expect(spec.argv).toEqual(['git', '--no-lazy-fetch', 'status'])
  })

  it('sets GIT_NO_LAZY_FETCH without caller overrides', async () => {
    const { ctx, spawn } = fakeContext()
    await runCommand(ctx, config, policy, '/repo', ['git', '--no-lazy-fetch', 'rev-parse', 'HEAD'], new AbortController().signal)
    expect(spawn.mock.calls[0]![0].env['GIT_NO_LAZY_FETCH']).toBe('1')
  })
})
