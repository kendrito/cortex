/** apply_patch calls are captured like write/edit calls, one capture per named path, without depending on git. */
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@cortex/cordis'
import type {} from '@cortex/agent'
import SessionStore, { SessionId } from '@cortex/session'
import LocalSubprocessRuntime from '@cortex/subprocess-local'
import * as captures from '../src/capture.ts'
import * as WorkspaceChanges from '../src/index.ts'
import { changes, endTurn, mutate, scratchDir, settle, startTurn } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const signal = new AbortController().signal
const patch = (...lines: string[]) => ({ input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') })

async function boot() {
  const cwd = await scratchDir('cortex-workspace-changes-patch-', cleanups)
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(WorkspaceChanges)
  const session = ctx.sessions.create(SessionId('patch'), { meta: { cwd } })
  return { ctx, cwd, session }
}

describe('workspace-changes with apply_patch', () => {
  it('lists the add, update, delete, and both move ends of one patch as net changes', async () => {
    const { ctx, cwd, session } = await boot()
    await writeFile(join(cwd, 'a.txt'), 'old\n')
    await writeFile(join(cwd, 'gone.txt'), 'gone\n')
    await writeFile(join(cwd, 'source.txt'), 'moved\n')
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'apply_patch', patch(
      '*** Add File: new.txt', '+created',
      '*** Update File: a.txt', '@@', '-old', '+new',
      '*** Delete File: gone.txt',
      '*** Update File: source.txt', '*** Move to: nested/target.txt', '@@', ' moved',
    ), async () => {
      await writeFile(join(cwd, 'new.txt'), 'created\n')
      await writeFile(join(cwd, 'a.txt'), 'new\n')
      await rm(join(cwd, 'gone.txt'))
      await mkdir(join(cwd, 'nested'))
      await rename(join(cwd, 'source.txt'), join(cwd, 'nested/target.txt'))
    })
    endTurn(session, 1)
    await settle(ctx, session)
    const [summary] = changes(ctx, session)
    expect(summary?.files).toEqual([
      { path: 'a.txt', display: 'a.txt', added: 1, deleted: 1 },
      { path: 'gone.txt', display: 'gone.txt', added: 0, deleted: 1 },
      { path: 'nested/target.txt', display: 'nested/target.txt', added: 1, deleted: 0 },
      { path: 'new.txt', display: 'new.txt', added: 1, deleted: 0 },
      { path: 'source.txt', display: 'source.txt', added: 0, deleted: 1 },
    ])
    const seq = session.snapshotEvents().filter(event => event.type === 'workspace/changes').at(-1)!.seq
    expect(await ctx.workspaceChanges.diff(session.id, seq, 1, signal)).toMatchObject({
      kind: 'text', path: 'gone.txt', before: true, after: false, hunks: [{ lines: ['-gone'] }],
    })
  })

  it('keeps the first baseline across two patches of one file', async () => {
    const { ctx, cwd, session } = await boot()
    await writeFile(join(cwd, 'a.txt'), 'old\n')
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'apply_patch', patch('*** Update File: a.txt', '@@', '-old', '+new'),
      () => writeFile(join(cwd, 'a.txt'), 'new\n'))
    await mutate(ctx, session, 1, 'apply_patch', patch('*** Update File: ./a.txt', '@@', '-new', '+final'),
      () => writeFile(join(cwd, 'a.txt'), 'final\n'))
    endTurn(session, 1)
    await settle(ctx, session)
    expect(changes(ctx, session)[0]?.files).toEqual([{ path: 'a.txt', display: 'a.txt', added: 1, deleted: 1 }])
  })

  it('captures nothing for a patch the tool parser rejects', async () => {
    const { ctx, session } = await boot()
    const capture = vi.spyOn(captures, 'captureFile')
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'apply_patch', { input: 'invalid' }, () => Promise.resolve(), { isError: true })
    endTurn(session, 1)
    await settle(ctx, session)
    expect(capture).not.toHaveBeenCalled()
    expect(changes(ctx, session)).toEqual([])
  })
})
