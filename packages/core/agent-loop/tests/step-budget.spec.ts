import { describe, expect, it, vi } from 'vitest'
import { Context } from '@cortex/cordis'
import AgentRegistry from '@cortex/agent'
import AgentLoop, { MODEL_STEP_TIMEOUT_CODE } from '@cortex/agent-loop'
import SessionProjectionRegistry from '@cortex/session-projection'
import LlmRuntime, { createUserMessage, LlmError } from '@cortex/llm'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@cortex/llm'
import SessionStore, { SessionId } from '@cortex/session'
import type { SessionEvent } from '@cortex/session'
import SystemPrompt from '@cortex/system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@cortex/tools'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

/** Streams reasoning text every few milliseconds until the consumer stops reading. */
class EndlessAdapter extends MockAdapter {
  closed = false

  constructor() {
    super([])
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    try {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      while (true) {
        await new Promise(resolve => setTimeout(resolve, 2))
        yield { type: 'reasoning-delta', index: 0, text: 'thinking ' }
      }
    } finally {
      this.closed = true
    }
  }
}

/** Starts a stream, then fails its pending read some time after the consumer may have stopped waiting. */
class LateFailureAdapter extends MockAdapter {
  failed = false

  constructor(private readonly delayMs: number) {
    super([])
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    await new Promise(resolve => setTimeout(resolve, this.delayMs))
    this.failed = true
    throw new Error('late transport failure')
  }
}

async function harness(
  adapter: MockAdapter,
  limits: { modelStepTimeoutMs?: number; maxStepAttempts?: number },
): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [], ...limits })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function fail(message: string, code: string): () => never {
  return () => {
    throw LlmError.fromFailure({ message, code })
  }
}

function go(text = 'go'): ReturnType<typeof createUserMessage> {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function attempts(events: readonly SessionEvent[]): SessionEvent<'assistant/attempt'>[] {
  return events.filter((event): event is SessionEvent<'assistant/attempt'> => event.type === 'assistant/attempt')
}

describe('model step budget', () => {
  it('ends a step whose stream keeps sending tokens past the wall-clock limit', async () => {
    const adapter = new EndlessAdapter()
    const ctx = await harness(adapter, { modelStepTimeoutMs: 60 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-endless'), { provider: 'mock', model: 'mock' })

    agent.followup(go())
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(adapter.requests).toHaveLength(1)
    // The abandoned read settles on the next tick; closing then stops the provider stream.
    await vi.waitFor(() => { expect(adapter.closed).toBe(true) })
    expect(events.some(event => event.type === 'assistant/message')).toBe(false)
    const [attempt] = attempts(events)
    expect(attempt?.data).toMatchObject({
      turn: 1, step: 1, attempt: 1, reason: { code: MODEL_STEP_TIMEOUT_CODE },
    })
    expect(attempt?.data.streamedChars).toBeGreaterThan(0)
    expect(attempt?.data.elapsedMs).toBeGreaterThanOrEqual(50)
    expect(events.find(event => event.type === 'step/end')).toMatchObject({ data: { turn: 1, step: 1 } })
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: MODEL_STEP_TIMEOUT_CODE } } },
    })
  })

  it('ends a step whose stream hangs without waiting for the adapter', async () => {
    const adapter = new MockAdapter(['hang'])
    const ctx = await harness(adapter, { modelStepTimeoutMs: 40 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-hang'), { provider: 'mock', model: 'mock' })

    agent.followup(go())
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(attempts(events).map(event => event.data.reason?.code)).toEqual([MODEL_STEP_TIMEOUT_CODE])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: MODEL_STEP_TIMEOUT_CODE } } },
    })
  })

  it('absorbs a stream read that rejects after the limit ended the step', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const adapter = new LateFailureAdapter(200)
      const ctx = await harness(adapter, { modelStepTimeoutMs: 30 })
      const agent = await ctx.agentLoop.create(SessionId('step-budget-late-reject'), { provider: 'mock', model: 'mock' })

      agent.followup(go())
      await agent.whenIdle()
      expect(adapter.failed).toBe(false)
      // The abandoned read rejects later; give any unhandled rejection a turn to be reported.
      await vi.waitFor(() => { expect(adapter.failed).toBe(true) })
      await new Promise(resolve => setTimeout(resolve, 20))

      const events = agent.session.snapshotEvents()
      expect(attempts(events).map(event => event.data.reason?.code)).toEqual([MODEL_STEP_TIMEOUT_CODE])
      expect(events.find(event => event.type === 'turn/end')).toMatchObject({
        data: { reason: { kind: 'error', error: { code: MODEL_STEP_TIMEOUT_CODE } } },
      })
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('stops retrying at the attempt limit and records every failed attempt', async () => {
    const adapter = new MockAdapter([
      fail('down one', 'SERVER'),
      fail('down two', 'SERVER'),
      fail('down three', 'SERVER'),
      textResponse('unused'),
    ])
    const ctx = await harness(adapter, { maxStepAttempts: 3 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-attempts'), { provider: 'mock', model: 'mock' })
    let recoveries = 0
    ctx.on('agent/request-error', async () => {
      recoveries += 1
      return { kind: 'retry' }
    })

    agent.followup(go())
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(adapter.requests).toHaveLength(3)
    expect(recoveries).toBe(2)
    expect(attempts(events).map(event => ({
      step: event.data.step, attempt: event.data.attempt, code: event.data.reason?.code,
    }))).toEqual([
      { step: 1, attempt: 1, code: 'SERVER' },
      { step: 1, attempt: 2, code: 'SERVER' },
      { step: 1, attempt: 3, code: 'SERVER' },
    ])
    const end = events.find(event => event.type === 'turn/end')
    expect(end).toMatchObject({ data: { reason: { kind: 'error', error: { code: 'SERVER' } } } })
    expect(end?.type === 'turn/end' && end.data.reason.kind === 'error' ? end.data.reason.error.message : '')
      .toContain('stopped after 3 attempts')
  })

  it('records the tokens and characters spent so far on each retried attempt', async () => {
    const failedWithUsage = (text: string, usage: TokenUsage): StreamChunk[] => [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'usage', usage },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: 'closed' } } },
    ]
    const adapter = new MockAdapter([
      failedWithUsage('abc', { inputTokens: 100, outputTokens: 2, totalTokens: 102, cacheReadTokens: 50 }),
      failedWithUsage('de', { inputTokens: 120, outputTokens: 2, totalTokens: 122, reasoningTokens: 1 }),
      textResponse('ok'),
    ])
    const ctx = await harness(adapter, {})
    const agent = await ctx.agentLoop.create(SessionId('step-budget-usage'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-error', async () => ({ kind: 'retry' }))

    agent.followup(go())
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(attempts(events).map(event => ({
      attempt: event.data.attempt,
      code: event.data.reason?.code,
      stepUsage: event.data.stepUsage,
      streamedChars: event.data.streamedChars,
    }))).toEqual([
      {
        attempt: 1,
        code: 'STREAM_CLOSED',
        stepUsage: { inputTokens: 100, outputTokens: 2, totalTokens: 102, cacheReadTokens: 50 },
        streamedChars: 3,
      },
      {
        attempt: 2,
        code: 'STREAM_CLOSED',
        stepUsage: { inputTokens: 220, outputTokens: 4, totalTokens: 224, cacheReadTokens: 50, reasoningTokens: 1 },
        streamedChars: 5,
      },
    ])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({ data: { reason: { kind: 'completed' } } })
  })

  it('ends the step when a recovery wait outlives the limit instead of starting another attempt', async () => {
    const adapter = new MockAdapter([fail('busy', 'RATE_LIMIT'), textResponse('unused')])
    const ctx = await harness(adapter, { modelStepTimeoutMs: 30 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-wait'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-error', async () => {
      await new Promise(resolve => setTimeout(resolve, 80))
      return { kind: 'retry' }
    })

    agent.followup(go())
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: MODEL_STEP_TIMEOUT_CODE } } },
    })
  })

  it('ends the step before a request when its preparation outlived the limit, keeping the input', async () => {
    const adapter = new MockAdapter([textResponse('unused')])
    const ctx = await harness(adapter, { modelStepTimeoutMs: 30 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-prepare'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request', async (_payload, next) => {
      await new Promise(resolve => setTimeout(resolve, 80))
      return next()
    })

    agent.followup(go('kept'))
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(adapter.requests).toHaveLength(0)
    expect(attempts(events)).toEqual([])
    expect(agent.session.deriveMessages().some(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && block.text === 'kept'))).toBe(true)
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: MODEL_STEP_TIMEOUT_CODE } } },
    })
  })

  it('records why a stream that threw committed no message', async () => {
    const cases = [
      { id: 'plain', failure: new Error('transport broke'), code: 'UNKNOWN', message: 'transport broke' },
      {
        id: 'typed',
        failure: LlmError.fromFailure({ code: 'TRANSPORT', message: 'connection reset' }),
        code: 'TRANSPORT',
        message: 'connection reset',
      },
    ]
    for (const { id, failure, code, message } of cases) {
      const adapter = new MockAdapter([textResponse('partial text')])
      const ctx = await harness(adapter, {})
      ctx.on('llm/stream', async function* (_options, next) {
        for await (const chunk of next()) {
          yield chunk
          if (chunk.type === 'text-delta') throw failure
        }
      })
      const agent = await ctx.agentLoop.create(SessionId(`step-budget-throw-${id}`), { provider: 'mock', model: 'mock' })

      agent.followup(go())
      await agent.whenIdle()

      const [attempt] = attempts(agent.session.snapshotEvents())
      expect(attempt?.data).toMatchObject({ attempt: 1, reason: { code }, streamedChars: 1 })
      expect(attempt?.data.reason?.message).toContain(message)
    }
  })

  it('does not count tool execution against the limit', async () => {
    const adapter = new MockAdapter([toolCallResponse('call-1', 'slow', {}), textResponse('done')])
    const ctx = await harness(adapter, { modelStepTimeoutMs: 40 })
    ctx.tools.register(defineContentToolFixture({
      name: 'slow',
      description: 'takes longer than the model step limit',
      parameters: {},
      execute: async () => {
        await new Promise(resolve => setTimeout(resolve, 100))
        return [{ type: 'text', text: 'slow result' }]
      },
    }))
    const agent = await ctx.agentLoop.create(SessionId('step-budget-tools'), { provider: 'mock', model: 'mock' })

    agent.followup(go())
    await agent.whenIdle()

    const events = agent.session.snapshotEvents()
    expect(adapter.requests).toHaveLength(2)
    expect(attempts(events)).toEqual([])
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({ data: { reason: { kind: 'completed' } } })
  })

  it('turns both limits off at zero', async () => {
    const adapter = new MockAdapter([
      ...Array.from({ length: 10 }, (_, index) => fail(`down ${String(index)}`, 'SERVER')),
      textResponse('recovered'),
    ])
    const ctx = await harness(adapter, { modelStepTimeoutMs: 0, maxStepAttempts: 0 })
    const agent = await ctx.agentLoop.create(SessionId('step-budget-off'), { provider: 'mock', model: 'mock' })
    ctx.on('agent/request-error', async () => ({ kind: 'retry' }))

    agent.followup(go())
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(11)
    expect(agent.session.snapshotEvents().find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'completed' } },
    })
  })
})
