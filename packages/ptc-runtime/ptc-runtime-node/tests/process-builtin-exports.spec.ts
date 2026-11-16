import { Duplex, PassThrough } from 'node:stream'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JsonChannel } from '../src/channel.ts'
import { runNodeMain } from '../src/process.ts'
import type { ProgramProcess } from '../src/process.ts'

const observed = vi.hoisted(() => ({ syncs: [] as Array<() => void> }))

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    syncBuiltinESMExports: () => {
      for (const listener of observed.syncs) listener()
    },
  }
})

it('refreshes built-in ESM exports after replacing the program environment', async () => {
  const first = new PassThrough()
  const second = new PassThrough()
  const child = Duplex.from({ readable: first, writable: second })
  const host = Duplex.from({ readable: second, writable: first })
  child.on('error', () => {})
  host.on('error', () => {})
  onTestFinished(() => { child.destroy(); host.destroy() })
  const native: NodeJS.ProcessEnv = { FIXTURE_SECRET: 'test', PATH: '/native/bin' }
  const state: ProgramProcess = { env: native, stdout: { write: () => true }, stderr: { write: () => true }, exitCode: undefined }
  const environments: NodeJS.ProcessEnv[] = []
  observed.syncs.push(() => { environments.push(state.env) })
  onTestFinished(() => { observed.syncs.length = 0 })
  const peer = new JsonChannel(host, 4096, (raw) => {
    const message = raw as Record<string, unknown>
    if (message.type === 'ready') void peer.send({ type: 'boot', data: { code: 'return 1;', namespaces: [], maxOutputBytes: 1024 } })
    if (message.type === 'done') host.end()
  }, () => {})
  onTestFinished(() => { peer.close() })
  await runNodeMain(child, 4096, state)
  expect(environments).toHaveLength(1)
  expect(environments[0]).toBe(state.env)
  expect(environments[0]).not.toBe(native)
  expect(environments[0]).toEqual({})
})
