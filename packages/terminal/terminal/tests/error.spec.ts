import { describe, expect, it } from 'vitest'
import { HarnessError } from '@cortex/error'
import { TerminalError } from '@cortex/terminal'

describe('TerminalError', () => {
  it('is a HarnessError whose name and code the tool registry records', () => {
    const error = new TerminalError('another send is active', 'SEND_ACTIVE')

    expect(error).toBeInstanceOf(TerminalError)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ name: 'TerminalError', code: 'SEND_ACTIVE', message: 'another send is active' })
  })
})
