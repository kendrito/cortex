/**
 * InputActions delivery entries for surfaces outside the composer bar: submitEnter follows the
 * composer Enter rule supplied by the hub, submitAs takes an explicit mode, submit stays 'queue'.
 */
import { Context } from '@cortex/cordis'
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { InputSubmitMode } from '../src/client/contract/composer-submission.ts'
import { SessionInputShell, type SessionInputDeps } from '../src/client/input/facade.ts'

function bench(enterMode?: () => InputSubmitMode): {
  shell: SessionInputShell
  sink: Mock<SessionInputDeps['defaultSink']>
} {
  const sink = vi.fn<SessionInputDeps['defaultSink']>(() => Promise.resolve({ kind: 'success' }))
  const shell = new SessionInputShell({
    actx: new Context(),
    defaultSink: sink,
    ...enterMode === undefined ? {} : { enterMode },
    commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: () => '' },
  })
  return { shell, sink }
}

describe('InputActions delivery entries', () => {
  it.each(['queue', 'steer'] as const)('submitEnter delivers the composer Enter mode (%s)', async (mode) => {
    const enterMode = vi.fn(() => mode)
    const { shell, sink } = bench(enterMode)
    try {
      shell.setDraft('Exempt service accounts')
      shell.actions.submitEnter?.()
      await vi.waitFor(() => {
        expect(sink).toHaveBeenCalledWith('Exempt service accounts', [], mode, expect.any(AbortSignal))
      })
      expect(enterMode).toHaveBeenCalledTimes(1)
      expect(sink).toHaveBeenCalledTimes(1)
    } finally { shell.dispose() }
  })

  it('reads the Enter mode at submit time, not at construction', async () => {
    let current: InputSubmitMode = 'queue'
    const { shell, sink } = bench(() => current)
    try {
      current = 'steer'
      shell.setDraft('first')
      shell.actions.submitEnter?.()
      await vi.waitFor(() => { expect(sink).toHaveBeenNthCalledWith(1, 'first', [], 'steer', expect.any(AbortSignal)) })
      current = 'queue'
      shell.setDraft('second')
      shell.actions.submitEnter?.()
      await vi.waitFor(() => { expect(sink).toHaveBeenNthCalledWith(2, 'second', [], 'queue', expect.any(AbortSignal)) })
    } finally { shell.dispose() }
  })

  it('falls back to queue without an Enter rule or when the rule throws', async () => {
    const plain = bench()
    const broken = bench(() => { throw new Error('session gone') })
    try {
      plain.shell.setDraft('no rule')
      plain.shell.actions.submitEnter?.()
      broken.shell.setDraft('broken rule')
      broken.shell.actions.submitEnter?.()
      await vi.waitFor(() => {
        expect(plain.sink).toHaveBeenCalledWith('no rule', [], 'queue', expect.any(AbortSignal))
        expect(broken.sink).toHaveBeenCalledWith('broken rule', [], 'queue', expect.any(AbortSignal))
      })
    } finally {
      plain.shell.dispose()
      broken.shell.dispose()
    }
  })

  it('submitAs passes the explicit mode and submit stays queue', async () => {
    const enterMode = vi.fn((): InputSubmitMode => 'steer')
    const { shell, sink } = bench(enterMode)
    try {
      shell.setDraft('steer this')
      shell.actions.submitAs?.('steer')
      await vi.waitFor(() => { expect(sink).toHaveBeenNthCalledWith(1, 'steer this', [], 'steer', expect.any(AbortSignal)) })
      shell.setDraft('queue this')
      shell.actions.submitAs?.('queue')
      await vi.waitFor(() => { expect(sink).toHaveBeenNthCalledWith(2, 'queue this', [], 'queue', expect.any(AbortSignal)) })
      shell.setDraft('plain submit')
      shell.actions.submit()
      await vi.waitFor(() => { expect(sink).toHaveBeenNthCalledWith(3, 'plain submit', [], 'queue', expect.any(AbortSignal)) })
      expect(enterMode).not.toHaveBeenCalled()
    } finally { shell.dispose() }
  })
})
