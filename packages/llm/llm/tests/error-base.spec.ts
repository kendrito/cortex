import { describe, expect, it } from 'vitest'
import { HarnessError as BaseHarnessError } from '@cortex/error'
import { HarnessError, LlmError } from '@cortex/llm'

describe('HarnessError re-export', () => {
  it('names the dependency-free base class, so instanceof agrees across both import paths', () => {
    expect(HarnessError).toBe(BaseHarnessError)
    const error = new LlmError('rate limited', 'RATE_LIMIT')
    expect(error).toBeInstanceOf(BaseHarnessError)
    expect(error).toMatchObject({ code: 'RATE_LIMIT' })
  })
})
