/**
 * Real Loader composition for the workflow-effort guidance: a test-only
 * `cordis.yml` mounts the real prompt, tool, session, projection, Agent, and
 * loop services beside `@cortex/tool-workflow` and this plugin. Only the model
 * is scripted. The logged system prompt — not a hand-assembled registry — carries
 * the workflow-first policy, and only while the durable model selection names the
 * `workflows` effort.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@cortex/cordis'
import Loader from '@cortex/cordis-plugin-loader'
import Include from '@cortex/cordis-plugin-include'
import * as llmPlugin from '@cortex/llm'
import { ReasoningEffortId, createUserMessage, type LlmModelReasoningInfo } from '@cortex/llm'
import * as sessionPlugin from '@cortex/session'
import { SessionId } from '@cortex/session'
import type { SessionEvent } from '@cortex/session'
import * as sessionProjectionPlugin from '@cortex/session-projection'
import * as systemPromptPlugin from '@cortex/system-prompt'
import * as toolsPlugin from '@cortex/tools'
import * as agentPlugin from '@cortex/agent'
import type { Agent } from '@cortex/agent'
import * as agentLoopPlugin from '@cortex/agent-loop'
import * as toolWorkflowPlugin from '@cortex/tool-workflow'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as guidancePlugin from '../src/index.ts'
import * as modelSelectionFixture from './fixtures/model-selection.ts'
import * as workflowEngineFixture from './fixtures/workflow-engine.ts'

/** Stable fragment of the model-facing policy text. */
const MARKER = 'configured for workflow-first execution'
/** Stable fragment of the real workflow tool's own explicit-ask guidance. */
const TOOL_MARKER = 'ONLY when the user explicitly asks for a workflow'
/** Model-facing workflow tool name registered by `@cortex/tool-workflow`. */
const WORKFLOW_TOOL = 'workflow'
/**
 * Reasoning metadata of the scripted route: the loop sends the recorded
 * selection's effort, which the LLM runtime admits only when the model declares it.
 */
const MOCK_REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: ReasoningEffortId('high'), name: 'High' },
    { id: ReasoningEffortId(guidancePlugin.WORKFLOWS_EFFORT), name: 'Workflows' },
  ],
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Write the test-only `cordis.yml`, boot it through the Loader with the real
 * plugin modules, and return the settled composition.
 * @returns the loaded context.
 */
async function loadComposition(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'cortex-workflow-effort-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@cortex/llm'",
    "- name: '@cortex/session'",
    "- name: '@cortex/session-projection'",
    "- name: '@cortex/system-prompt'",
    "- name: '@cortex/tools'",
    "- name: '@cortex/agent'",
    "- name: '@cortex/agent-loop'",
    '  config:',
    '    agents: []',
    "- name: './fixtures/workflow-engine.ts'",
    "- name: '@cortex/tool-workflow'",
    "- name: './fixtures/model-selection.ts'",
    "- name: '@cortex/workflow-effort-guidance'",
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@cortex/llm', llmPlugin],
    ['@cortex/session', sessionPlugin],
    ['@cortex/session-projection', sessionProjectionPlugin],
    ['@cortex/system-prompt', systemPromptPlugin],
    ['@cortex/tools', toolsPlugin],
    ['@cortex/agent', agentPlugin],
    ['@cortex/agent-loop', agentLoopPlugin],
    ['@cortex/tool-workflow', toolWorkflowPlugin],
    ['./fixtures/workflow-engine.ts', workflowEngineFixture],
    ['./fixtures/model-selection.ts', modelSelectionFixture],
    ['@cortex/workflow-effort-guidance', guidancePlugin],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as never
  await ctx.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await ctx.loader.await()
  return ctx
}

/** Read the leading system message text of one request. */
function requestSystem(options: { messages: readonly { role: string; content: readonly unknown[] }[] }): string {
  const head = options.messages[0]
  if (head?.role !== 'system') throw new Error('the scripted request does not lead with a system message')
  return head.content
    .filter((block): block is { type: 'text'; text: string } => (
      block !== null && typeof block === 'object' && 'type' in block && block.type === 'text'
      && 'text' in block && typeof block.text === 'string'
    ))
    .map(block => block.text)
    .join('')
}

/** Text of the latest logged system message. */
function loggedSystem(agent: Agent): string {
  const events = agent.session.snapshotEvents().filter((event): event is Extract<SessionEvent, { type: 'system/message' }> =>
    event.type === 'system/message')
  const last = events.at(-1)
  if (last === undefined) throw new Error('the Session log has no system/message event')
  return last.data.message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

/** Wait for the driver to reach idle after one follow-up. */
function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

/** Run one scripted turn after recording the durable model selection. */
async function runTurn(ctx: Context, adapter: MockAdapter, effort: string): Promise<{ agent: Agent; request: string }> {
  const agent = await ctx.agentLoop.create(SessionId(`workflow-effort-${effort}`), { provider: 'mock', model: 'mock' })
  agent.session.append('model/selection', {
    provider: 'mock',
    model: 'mock',
    reasoningEffort: ReasoningEffortId(effort),
  })
  const idle = waitForIdle(ctx, agent)
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'audit every package for stale exports' }],
    source: { kind: 'user' },
  }))
  await idle
  const request = adapter.requests.at(-1)
  if (request === undefined) throw new Error('the scripted model received no request')
  return { agent, request: requestSystem(request) }
}

describe('workflow-effort guidance Loader composition', () => {
  it('loads every entry of the test composition', async () => {
    const ctx = await loadComposition()
    const unloaded = [...ctx.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])
  })

  it('logs the workflow-first policy in the system prompt only while the durable selection names the workflows effort', async () => {
    const ctx = await loadComposition()
    const adapter = new MockAdapter([textResponse('Orchestrating.'), textResponse('Direct answer.')], MOCK_REASONING)
    ctx.llm.registerAdapter(['mock'], adapter)

    const selected = await runTurn(ctx, adapter, guidancePlugin.WORKFLOWS_EFFORT)
    const logged = loggedSystem(selected.agent)
    // The model read the policy, and the durable system node carries exactly
    // what it read.
    expect(selected.request).toContain(MARKER)
    expect(logged).toBe(selected.request)
    // The real workflow tool's explicit-ask section renders before the policy
    // that overrides it, so the model sees the exception after the rule.
    expect(logged.indexOf(TOOL_MARKER)).toBeGreaterThanOrEqual(0)
    expect(logged.indexOf(TOOL_MARKER)).toBeLessThan(logged.indexOf(MARKER))
    // The guidance names a tool this assembled request actually offers.
    const firstRequest = adapter.requests[0]
    expect(firstRequest?.tools?.map(tool => tool.name)).toContain(WORKFLOW_TOOL)

    const other = await runTurn(ctx, adapter, 'high')
    expect(other.request).not.toContain(MARKER)
    expect(loggedSystem(other.agent)).not.toContain(MARKER)
  })
})
