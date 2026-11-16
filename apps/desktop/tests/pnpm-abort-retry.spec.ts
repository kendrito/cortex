import { describe, expect, it } from 'vitest'
import { PnpmExit, WINDOWS_ABORT_EXIT, runPnpmWithAbortRetry } from '../scripts/pnpm-abort-retry.ts'

/** A runner that fails with the given exit codes in order, then succeeds. */
function runner(codes: readonly number[]): { once: (args: readonly string[]) => Promise<void>; calls: string[][] } {
  const calls: string[][] = []
  const left = [...codes]
  return {
    calls,
    once: async (args) => {
      calls.push([...args])
      const code = left.shift()
      if (code !== undefined) throw new PnpmExit(code, null)
    },
  }
}

describe('pnpm abort retry', () => {
  const args = ['install', '--lockfile-only']

  it('runs pnpm once more after one abort on Windows', async () => {
    const pnpm = runner([WINDOWS_ABORT_EXIT])
    const notes: string[] = []
    await runPnpmWithAbortRetry(args, pnpm.once, 'win32', (line) => { notes.push(line) })
    expect(pnpm.calls).toEqual([args, args])
    expect(notes).toEqual(['desktop runtime: pnpm aborted while exiting; running it once more\n'])
  })

  it('fails when pnpm aborts twice', async () => {
    const pnpm = runner([WINDOWS_ABORT_EXIT, WINDOWS_ABORT_EXIT])
    const failure = await runPnpmWithAbortRetry(args, pnpm.once, 'win32', () => {}).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(PnpmExit)
    expect((failure as PnpmExit).code).toBe(WINDOWS_ABORT_EXIT)
    expect(pnpm.calls).toHaveLength(2)
  })

  it('does not repeat any other exit code, or an abort on another platform', async () => {
    const other = runner([1])
    await expect(runPnpmWithAbortRetry(args, other.once, 'win32', () => {})).rejects.toThrow('pnpm exited with 1')
    expect(other.calls).toHaveLength(1)
    const linux = runner([WINDOWS_ABORT_EXIT])
    await expect(runPnpmWithAbortRetry(args, linux.once, 'linux', () => {})).rejects.toBeInstanceOf(PnpmExit)
    expect(linux.calls).toHaveLength(1)
  })

  it('runs pnpm once when it succeeds', async () => {
    const pnpm = runner([])
    await runPnpmWithAbortRetry(args, pnpm.once, 'win32', () => {})
    expect(pnpm.calls).toEqual([args])
  })
})
