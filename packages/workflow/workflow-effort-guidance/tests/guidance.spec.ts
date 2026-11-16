/**
 * Behavior of the workflow-first policy section: it appears exactly while the
 * selection the step uses (else the Session's durable model selection) names
 * the `workflows` effort and the workflow tool is visible, it reaches the
 * model only through the logged system prompt, and disposal removes it.
 */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@cortex/cordis'
import LlmRuntime, { ReasoningEffortId, createUserMessage, type GenerateOptions, type LlmModelReasoningInfo, type Message } from '@cortex/llm'
import SessionStore, { SESSION_FORMAT_VERSION, Session, SessionId, type SessionEvent, type SessionHeader } from '@cortex/session'
import SessionProjectionRegistry from '@cortex/session-projection'
import SystemPrompt, { renderPrompt } from '@cortex/system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@cortex/tools'
import AgentRegistry, { assembleContextFor, type Agent } from '@cortex/agent'
import AgentLoop from '@cortex/agent-loop'
import { unsupportedInbox, unsupportedModel } from '@cortex/agent-loop-testkit'
import * as modelSelectionOwner from './fixtures/model-selection.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as guidance from '../src/index.ts'

const POLICY_SECTION = 'workflow-effort:policy'
/** Stable fragment of the model-facing guidance text. */
const MARKER = 'configured for workflow-first execution'
const WORKFLOW_TOOL = 'workflow'
/**
 * Reasoning metadata of the scripted route. The Agent loop applies the step's
 * recorded selection, effort included, to the request, and the LLM runtime
 * rejects an effort the model does not declare; the real adapter declares the
 * synthetic `workflows` tier beside its ordinary efforts.
 */
const MOCK_REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: ReasoningEffortId('high'), name: 'High' },
    { id: ReasoningEffortId(guidance.WORKFLOWS_EFFORT), name: 'Workflows' },
  ],
}

interface HarnessOptions {
  /** Compose the API Session Controller's model-selection owner (projection plus reader). */
  readonly modelSelectionProjection?: boolean
  /** Register the `workflow` tool definition. */
  readonly workflowTool?: boolean
  /** Plugin config override. */
  readonly config?: { toolName?: string }
  /** Adapter script for loop-driven tests. */
  readonly adapter?: MockAdapter
}

interface Harness {
  readonly ctx: Context
  readonly fiber: { dispose: () => Promise<void> }
  readonly requests: () => GenerateOptions[]
}

/**
 * Compose the real services an Agent needs, plus this plugin. Only the model is
 * mocked; the loop, session log, projection registry, and prompt registry are
 * real.
 */
async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  if (options.modelSelectionProjection ?? true) await ctx.plugin(modelSelectionOwner)
  if (options.workflowTool ?? true) {
    ctx.tools.register(defineContentToolFixture({
      name: options.config?.toolName ?? WORKFLOW_TOOL,
      description: 'test workflow tool',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'workflow ran' }]),
    }))
  }
  const fiber = await ctx.plugin(guidance, options.config ?? {})
  if (options.adapter !== undefined) ctx.llm.registerAdapter(['mock'], options.adapter)
  return { ctx, fiber, requests: () => options.adapter?.requests ?? [] }
}

/** Read one event type from a log; throws when absent. */
function findEvent<T extends SessionEvent['type']>(
  log: readonly SessionEvent[],
  type: T,
  position: 'first' | 'last' = 'first',
): Extract<SessionEvent, { type: T }> {
  const found = position === 'first'
    ? log.find(event => event.type === type)
    : log.findLast(event => event.type === type)
  if (found === undefined) throw new Error(`no ${type} event in the session log`)
  return found as Extract<SessionEvent, { type: T }>
}

/** Join the text blocks of one message. */
function textOf(message: Message): string {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

/** Text of the session's current system node. */
function systemText(agent: Agent): string {
  const head = agent.session.deriveMessages()[0]
  if (head?.role !== 'system') throw new Error('surface node 0 is not a system message')
  return textOf(head)
}

/** Text of the leading system message of one loop-built request. */
function requestSystem(options: GenerateOptions | undefined): string {
  const head = options?.messages[0]
  if (head?.role !== 'system') throw new Error('the request does not lead with a system message')
  return textOf(head)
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

/** Append a complete durable model selection event. */
function selectEffort(agent: Agent, effort: string): void {
  agent.session.append('model/selection', {
    provider: 'mock',
    model: 'mock',
    reasoningEffort: ReasoningEffortId(effort),
  })
}

/** Render the assembled prompt for one Agent through the registered sections. */
async function renderedPrompt(ctx: Context, agent: Agent): Promise<string> {
  return renderPrompt(await ctx.systemPrompt.assemble(assembleContextFor(agent)))
}

/** A Session-backed Agent stand-in for compositions without the Agent driver. */
function fabricatedAgent(ctx: Context, session: Session): Agent {
  return {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx,
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel: () => {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

describe('workflow effort guidance', () => {
  it('tells the model to use the workflow tool when the durable selection is the workflows effort, and logs the same text', async () => {
    const adapter = new MockAdapter([textResponse('Orchestrating.')], MOCK_REASONING)
    const bench = await harness({ adapter })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-projection'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)

    const idle = waitForIdle(bench.ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'do a broad audit' }], source: { kind: 'user' } }))
    await idle

    // Model-visible: the request's system prompt carries the policy.
    expect(requestSystem(bench.requests()[0])).toContain(MARKER)
    // The policy is mandatory for multi-step work and treats the plan as disposable.
    expect(requestSystem(bench.requests()[0])).toContain('multi-file or multi-tool-call task MUST start with one workflow tool call')
    expect(requestSystem(bench.requests()[0])).toContain('The workflow plan is disposable')
    expect(requestSystem(bench.requests()[0])).toContain('rewrite the script and run it again')
    // Logged: the durable system node carries exactly what the model read.
    const systemNode = findEvent(agent.session.snapshotEvents(), 'system/message')
    const logged = systemNode.data.message.content
      .filter(block => block.type === 'text').map(block => block.text).join('')
    expect(logged).toContain(MARKER)
    expect(logged).toBe(requestSystem(bench.requests()[0]))
    expect(systemText(agent)).toContain(MARKER)
    // The tool the guidance names is visible to the model.
    expect(bench.requests()[0]?.tools?.map(tool => tool.name)).toContain(WORKFLOW_TOOL)
  })

  it('adds nothing for another effort, including when the selection still records the previous route', async () => {
    const adapter = new MockAdapter([textResponse('Direct answer.')], MOCK_REASONING)
    const bench = await harness({ adapter })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-other-effort'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, 'high')

    const idle = waitForIdle(bench.ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await idle

    expect(requestSystem(bench.requests()[0])).not.toContain(MARKER)
    expect(systemText(agent)).not.toContain(MARKER)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'system/message')).toHaveLength(1)
  })

  it('reads the step-fixed selection on a first step whose effort comes only from the live default options', async () => {
    const adapter = new MockAdapter([textResponse('Orchestrating.')], MOCK_REASONING)
    const bench = await harness({ adapter })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-live-default'), {
      provider: 'mock',
      model: 'mock',
      reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT),
    })
    // Nothing is recorded yet: no durable selection and no request header.
    expect(bench.ctx.sessionController.modelSelectionOf(agent.session)).toEqual({ lastUsed: null, pending: null })
    expect(agent.session.requestHeader()).toBeUndefined()

    const idle = waitForIdle(bench.ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'do a broad audit' }], source: { kind: 'user' } }))
    await idle

    // The first request already carries the guidance its own effort selects.
    expect(requestSystem(bench.requests()[0])).toContain(MARKER)
    expect(systemText(agent)).toContain(MARKER)
    expect(agent.session.snapshotEvents().some(event => event.type === 'model/selection')).toBe(false)
  })

  it('prefers the step-fixed selection over the durable selection and the logged header', async () => {
    const bench = await harness()
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-step-first'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)
    agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) } },
      reason: 'initial',
    })
    const stepPrompt = async (reasoningEffort?: string): Promise<string> => renderPrompt(await bench.ctx.systemPrompt.assemble({
      ...assembleContextFor(agent),
      modelSelection: reasoningEffort === undefined
        ? { provider: 'mock', model: 'mock' }
        : { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(reasoningEffort) },
    }))

    // Durable selection and header both name workflows; the step uses another effort.
    expect(await stepPrompt('high')).not.toContain(MARKER)
    // A step whose effort is left to the adapter reads no conversation choice.
    expect(await stepPrompt()).not.toContain(MARKER)
    expect(await stepPrompt(guidance.WORKFLOWS_EFFORT)).toContain(MARKER)

    // The reverse: the durable selection moved on, the step still uses workflows.
    selectEffort(agent, 'high')
    expect(await renderedPrompt(bench.ctx, agent)).not.toContain(MARKER)
    expect(await stepPrompt(guidance.WORKFLOWS_EFFORT)).toContain(MARKER)
  })

  it('reads a request header as the fallback when the model-selection projection is not composed', async () => {
    const bench = await harness({ modelSelectionProjection: false })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-header'), { provider: 'mock', model: 'mock' })
    expect(await renderedPrompt(bench.ctx, agent)).not.toContain(MARKER)

    agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) } },
      reason: 'change',
    })
    expect(await renderedPrompt(bench.ctx, agent)).toContain(MARKER)

    // An adapter-defaulted effort is not a conversation choice.
    agent.session.append('request/header', {
      header: {
        config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) },
        adapterDefaults: { reasoningEffort: true },
      },
      reason: 'change',
    })
    expect(await renderedPrompt(bench.ctx, agent)).not.toContain(MARKER)
  })

  it('follows a consumed selection: pending and lastUsed both name the workflows effort', async () => {
    const bench = await harness()
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-consumed'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)
    agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) } },
      reason: 'initial',
    })

    const state = bench.ctx.sessionController.modelSelectionOf(agent.session)
    expect(state).toEqual({
      lastUsed: { provider: 'mock', model: 'mock', reasoningEffort: guidance.WORKFLOWS_EFFORT },
      pending: null,
    })
    expect(await renderedPrompt(bench.ctx, agent)).toContain(MARKER)
  })

  it('omits the guidance when the workflow tool is not visible in the assembly scope', async () => {
    const bench = await harness({ workflowTool: false })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-no-tool'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)

    expect(await renderedPrompt(bench.ctx, agent)).not.toContain(MARKER)
  })

  it('honors a configured tool name', async () => {
    const bench = await harness({ config: { toolName: 'orchestrate' } })
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-renamed-tool'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)

    expect(await renderedPrompt(bench.ctx, agent)).toContain(MARKER)
  })

  it('falls back to the logged header when the projection registry is not composed at all', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    ctx.tools.register(defineContentToolFixture({
      name: WORKFLOW_TOOL,
      description: 'test workflow tool',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'workflow ran' }]),
    }))
    await ctx.plugin(guidance, {})
    const session = Session.create(SessionId('wf-no-registry'))
    session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) } },
      reason: 'change',
    })
    const agent = fabricatedAgent(ctx, session)

    expect(renderPrompt(await ctx.systemPrompt.assemble({ agent, scope: agent }))).toContain(MARKER)
  })

  it('keeps delegated children out of the policy although they inherit the workflows effort', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    ctx.tools.register(defineContentToolFixture({
      name: WORKFLOW_TOOL,
      description: 'test workflow tool',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'workflow ran' }]),
    }))
    await ctx.plugin(guidance, {})
    // A workflow member or subagent inherits its parent's route, effort
    // included, and still sees the workflow tool; it executes one unit and
    // must not be told to open a workflow of its own.
    const prompt = async (header: Partial<SessionHeader>): Promise<string> => {
      const id = SessionId(`wf-depth-${String(header.delegationDepth ?? 0)}-${header.origin ?? 'root'}`)
      const session = Session.create(id, undefined, {
        version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, ...header,
      })
      session.append('request/header', {
        header: { config: { provider: 'mock', model: 'mock', reasoningEffort: ReasoningEffortId(guidance.WORKFLOWS_EFFORT) } },
        reason: 'initial',
      })
      const agent = fabricatedAgent(ctx, session)
      return renderPrompt(await ctx.systemPrompt.assemble({ agent, scope: agent }))
    }

    expect(await prompt({})).toContain(MARKER)
    expect(await prompt({ origin: 'subagent', delegationDepth: 1, parentSession: SessionId('root') })).not.toContain(MARKER)
    expect(await prompt({ delegationDepth: 2 })).not.toContain(MARKER)
  })

  it('contributes nothing without an agent context and nothing after disposal', async () => {
    const bench = await harness()
    const agent = await bench.ctx.agentLoop.create(SessionId('wf-dispose'), { provider: 'mock', model: 'mock' })
    selectEffort(agent, guidance.WORKFLOWS_EFFORT)
    expect(await renderedPrompt(bench.ctx, agent)).toContain(MARKER)

    // Diagnostics assemble without an Agent; the section resolves to empty.
    const anonymous = await bench.ctx.systemPrompt.assemble()
    expect(activeSectionText(anonymous.sections)).toBe('')

    await bench.fiber.dispose()

    const after = await bench.ctx.systemPrompt.assemble(assembleContextFor(agent))
    expect(after.sections.map(section => section.name)).not.toContain(POLICY_SECTION)
    expect(renderPrompt(after)).not.toContain(MARKER)
  })
})

/** Text of the policy section in one assembled section list, or `''` when absent. */
function activeSectionText(sections: readonly { name: string; text: string }[]): string {
  return sections.find(section => section.name === POLICY_SECTION)?.text ?? ''
}
