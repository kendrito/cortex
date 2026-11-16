/**
 * Fresh child route recording (manager `recordChildRoute`). A forked child
 * inherits the parent's request headers, and since Agent-owned model selection
 * the latest inherited header decides the next request's route. A fork created
 * on another provider, model, or effort therefore records its resolved route
 * once before publication, and its first request uses that route. A spawned
 * child (no inherited request) and a fork on the parent's own route record
 * nothing, including a fork whose effort the adapter defaulted on the parent's
 * latest request: the fork keeps following that default.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@cortex/cordis'
import type { Agent } from '@cortex/agent'
import AgentLoop from '@cortex/agent-loop'
import { mountAgentLoopTestDependencies } from '@cortex/agent-loop-testkit'
import { ReasoningEffortId, createUserMessage, type LlmModelReasoningInfo } from '@cortex/llm'
import { SessionId, type SessionEvent } from '@cortex/session'
import * as JsonlSessionPersistence from '@cortex/session-persistence-jsonl'
import * as SubagentFork from '@cortex/subagent-fork-in-process'
import * as SubagentSpawn from '@cortex/subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import type { ChildAgentOptions } from '../src/types.ts'
import { loadStoredSession } from './persistence-helpers.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

type Script = ConstructorParameters<typeof MockAdapter>[0]

/** Efforts the alternate route declares; the parent's `mock` route declares none. */
const ALT_REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: ReasoningEffortId('low'), name: 'Low' },
    { id: ReasoningEffortId('high'), name: 'High' },
  ],
}

/** Reasoning route whose adapter materializes `high` when the caller names no effort. */
const DEFAULTED_REASONING: LlmModelReasoningInfo = { ...ALT_REASONING, defaultEffort: ReasoningEffortId('high') }

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * Boot persistence, the loop, both in-process providers, and two scripted routes.
 * @param parentScript - responses of the parent's `mock` route.
 * @param altScript - responses of the reasoning-capable `alt` route.
 * @param parentReasoning - reasoning the `mock` route declares; none by default.
 */
async function setup(parentScript: Script, altScript: Script = [], parentReasoning?: LlmModelReasoningInfo) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const root = mkdtempSync(join(tmpdir(), 'cortex-child-route-'))
  roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  const parentAdapter = new MockAdapter(parentScript, parentReasoning)
  const altAdapter = new MockAdapter(altScript, ALT_REASONING)
  ctx.llm.registerAdapter(['mock'], parentAdapter)
  ctx.llm.registerAdapter(['alt'], altAdapter)
  const parent = await ctx.agentLoop.create(SessionId('route-parent'), { provider: 'mock', model: 'mock' })
  return { ctx, parent, parentAdapter, altAdapter }
}

/** Give the parent one recorded request so a fork inherits a request header. */
async function runParentTurn(parent: Agent): Promise<void> {
  parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent work' }], source: { kind: 'user' } }))
  await parent.whenIdle()
  expect(parent.session.requestHeader()?.config).toMatchObject({ provider: 'mock', model: 'mock' })
}

/** Run one caller-delivered child to completion and return its own (non-inherited) stored events. */
async function runChild(
  ctx: Context,
  parent: Agent,
  provider: 'spawn' | 'fork',
  agentOptions?: ChildAgentOptions,
): Promise<readonly SessionEvent[]> {
  const started = await ctx.subagents.startActivation({
    provider,
    label: 'child task',
    request: {
      prompt: [{ type: 'text', text: 'child task' }],
      parent,
      ...agentOptions === undefined ? {} : { agentOptions },
    },
    signal: new AbortController().signal,
    delivery: 'caller',
  })
  expect(await started.result).toMatchObject({ stopReason: 'completed' })
  await started.dispose()
  await vi.waitFor(() => { expect(ctx.agents.get(started.childId)).toBeUndefined() }, { timeout: 15_000 })
  const stored = await loadStoredSession(ctx.sessionPersistence, started.childId)
  return stored.events.slice(stored.inheritedEventCount)
}

function selections(events: readonly SessionEvent[]) {
  return events.filter(event => event.type === 'model/selection').map(event => event.data)
}

function requestRoutes(events: readonly SessionEvent[]) {
  return events.flatMap(event => event.type === 'request/header' ? [event.data.header.config] : [])
}

function requestHeaders(events: readonly SessionEvent[]) {
  return events.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
}

describe('fresh child route recording', () => {
  it('records the resolved route once for a fork started on another provider, model, and effort', { timeout: 20_000 }, async () => {
    const { ctx, parent, parentAdapter, altAdapter } = await setup(
      [textResponse('parent done')],
      [textResponse('forked child done')],
    )
    await runParentTurn(parent)

    const own = await runChild(ctx, parent, 'fork', {
      provider: 'alt', model: 'alt-model', reasoningEffort: ReasoningEffortId('high'),
    })

    expect(selections(own)).toEqual([{ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' }])
    expect(requestRoutes(own)[0]).toMatchObject({ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' })
    expect(altAdapter.requests).toHaveLength(1)
    expect(altAdapter.requests[0]).toMatchObject({ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' })
    // The inherited parent route served only the parent's own request.
    expect(parentAdapter.requests).toHaveLength(1)
  })

  it('records an effort-only change for a fork on the parent provider and model', { timeout: 20_000 }, async () => {
    const { ctx, parent, altAdapter } = await setup([], [textResponse('parent done'), textResponse('forked child done')])
    // Re-home the parent on the reasoning-capable route so an effort-only change is admissible.
    parent.model.select({ provider: 'alt', model: 'alt-model', reasoningEffort: ReasoningEffortId('low') })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent work' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    expect(parent.session.requestHeader()?.config).toMatchObject({ provider: 'alt', model: 'alt-model', reasoningEffort: 'low' })

    const own = await runChild(ctx, parent, 'fork', { reasoningEffort: ReasoningEffortId('high') })

    expect(selections(own)).toEqual([{ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' }])
    expect(altAdapter.requests).toHaveLength(2)
    expect(altAdapter.requests[1]).toMatchObject({ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' })
  })

  it('records nothing for a spawned child, even on another route', { timeout: 20_000 }, async () => {
    const { ctx, parent, altAdapter } = await setup(
      [textResponse('parent done')],
      [textResponse('spawned child done')],
    )
    await runParentTurn(parent)

    const own = await runChild(ctx, parent, 'spawn', {
      provider: 'alt', model: 'alt-model', reasoningEffort: ReasoningEffortId('high'),
    })

    expect(selections(own)).toEqual([])
    expect(requestRoutes(own)[0]).toMatchObject({ provider: 'alt', model: 'alt-model', reasoningEffort: 'high' })
    expect(altAdapter.requests).toHaveLength(1)
  })

  it('records nothing for a fork on the parent route', { timeout: 20_000 }, async () => {
    const { ctx, parent, parentAdapter, altAdapter } = await setup(
      [textResponse('parent done'), textResponse('forked child done')],
    )
    await runParentTurn(parent)

    const own = await runChild(ctx, parent, 'fork')

    expect(selections(own)).toEqual([])
    expect(requestRoutes(own)[0]).toMatchObject({ provider: 'mock', model: 'mock' })
    expect(requestRoutes(own)[0]?.reasoningEffort).toBeUndefined()
    expect(parentAdapter.requests).toHaveLength(2)
    expect(altAdapter.requests).toHaveLength(0)
  })

  it('records nothing for a fork on a parent route whose effort the adapter defaulted', { timeout: 20_000 }, async () => {
    const { ctx, parent, parentAdapter, altAdapter } = await setup(
      [textResponse('parent done'), textResponse('forked child done')],
      [],
      DEFAULTED_REASONING,
    )
    // The parent selects no effort; the adapter materializes its default.
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent work' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentHeader = parent.session.requestHeader()
    expect(parentHeader?.config).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
    expect(parentHeader?.adapterDefaults?.reasoningEffort).toBe(true)

    const own = await runChild(ctx, parent, 'fork')

    expect(selections(own)).toEqual([])
    const childHeader = requestHeaders(own)[0]
    expect(childHeader?.config).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
    expect(childHeader?.adapterDefaults?.reasoningEffort).toBe(true)
    expect(parentAdapter.requests).toHaveLength(2)
    expect(parentAdapter.requests[1]).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'high' })
    expect(altAdapter.requests).toHaveLength(0)
  })
})
