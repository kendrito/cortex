// The agents entry inside the real host core (MASTER-PLAN E.5): what it registers, the
// orchestrator's and the children's guidance sections, the run's token total in Health, and a
// clean release with its child context.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcHost } from '../../src/host/internal.js'
import { ACTIVITY_KEY } from '../../src/host/agents/activity.js'
import { ROLE_SECTION, TEAM_SECTION, apply } from '../../src/host/agents/index.js'
import type { AgentsRuntime } from '../../src/host/agents/index.js'
import { teamSectionText } from '../../src/host/agents/roles.js'
import { ENGINE_ID } from '../../src/host/agents/scope.js'
import { AGENT_TOOL_NAMES } from '../../src/host/agents/tools.js'
import { activeAgent, setupAgents } from './helpers.js'

test('the entry registers the agentActivity projection, the engine, one guard rule, three tools, two hooks and a provider', async () => {
  const s = await setupAgents()
  const r = s.setup.runtime.registries
  assert.ok(s.setup.fake.projections.some(entry => entry.key === ACTIVITY_KEY))
  const definition = s.setup.fake.projections.find(entry => entry.key === ACTIVITY_KEY)!.definition as { wire?: { summary?: boolean } }
  assert.equal(definition.wire?.summary, false)
  assert.notEqual(s.agents.handle, null, 'the awaited handle is retained')
  assert.deepEqual(r.writeScopes.all.map(provider => provider.id), [ENGINE_ID])
  assert.equal(r.guardRules.all.length, 1)
  assert.deepEqual(r.tools.all.map(tool => tool.name).sort(), [...AGENT_TOOL_NAMES].sort())
  assert.equal(r.agentCreated.all.length, 1)
  assert.equal(r.turnEnd.all.length, 1)
  assert.equal(r.nowProviders.all.length, 1)
  assert.equal(s.events.count('session/event'), 1)
  assert.equal(s.events.count('agent/inbox/inserted'), 1)
  // Released with its child context: every registration and listener goes.
  for (const cleanup of s.cleanups) cleanup()
  assert.equal(r.writeScopes.all.length + r.guardRules.all.length + r.tools.all.length + r.agentCreated.all.length + r.turnEnd.all.length + r.nowProviders.all.length, 0)
  assert.equal(s.events.count('session/event') + s.events.count('agent/inbox/inserted'), 0)
  assert.equal(s.agents.handle, null)
})

test("guidance: the orchestrator's team section while AIDLC is on; a child's role section from its tag, kept after its tag ends", async () => {
  const s = await setupAgents()
  const root = s.setup.fake.makeAgent('s1')
  await s.setup.runtime.agentCreated(root, 'new')
  const team = () => root.sections.find(section => section.name === TEAM_SECTION.name)
  assert.equal(team()?.order, TEAM_SECTION.order)
  assert.equal(team()!.text(), '', 'nothing before AIDLC is on')
  await s.setup.runtime.activate(root, true)
  assert.equal(team()!.text(), teamSectionText())
  const child = await s.delegate(root, 'c1', 'test-author: Task 41 parity tests')
  const role = () => child.sections.find(section => section.name === ROLE_SECTION.name)
  assert.equal(role()?.order, ROLE_SECTION.order)
  assert.equal(child.sections.some(section => section.name === TEAM_SECTION.name), false)
  const text = role()!.text()
  assert.match(text, /^## Your role: Test author\n/u)
  assert.match(text, /You may write test files/u)
  assert.match(text, /aidlc_handoff/u)
  assert.match(text, /of Task 41/u)
  // The core's guide names the role too (it reads the tag's display name).
  assert.match(child.sections.find(section => section.name === 'aidlc:guide')!.text(), /the Test author agent/u)
  s.commit(child.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(role()!.text(), text, 'stable across the end of its turn (prompt cache)')
  // Created twice (a compaction or reload): one section, not two.
  await s.setup.runtime.agentCreated(child, 'compact')
  assert.equal(child.sections.filter(section => section.name === ROLE_SECTION.name).length, 1)
})

test('the guidance sections go with the package and come back once when it applies again', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const child = await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  const count = (agent: typeof root, name: string) => agent.sections.filter(section => section.name === name).length
  assert.equal(count(root, TEAM_SECTION.name), 1)
  assert.equal(count(child, ROLE_SECTION.name), 1)
  // Plugin off, or the child context restarting: no section keeps calling the disposed runtime.
  for (const cleanup of s.cleanups.splice(0)) cleanup()
  for (const agent of [root, child]) {
    assert.equal(count(agent, TEAM_SECTION.name) + count(agent, ROLE_SECTION.name), 0)
  }
  // Applied again (startEntries replays every live agent to the new hooks): exactly one of each.
  let again: AgentsRuntime | undefined
  await s.setup.runtime.startEntries({ on: s.events.on, agents: s.setup.fake.ctx.agents, effect(fn: () => unknown) { const cleanup = fn(); if (typeof cleanup === 'function') s.cleanups.push(cleanup as () => void) } }, [{
    apply: async (ctx, registries) => { again = await apply(ctx, registries, { fs: s.fs, now: () => s.setup.clock.now() }) },
  }])
  assert.notEqual(again, undefined)
  assert.equal(count(root, TEAM_SECTION.name), 1)
  assert.equal(count(root, ROLE_SECTION.name), 0)
  assert.equal(count(child, ROLE_SECTION.name), 1)
  assert.equal(count(child, TEAM_SECTION.name), 0)
  assert.equal(root.sections.find(section => section.name === TEAM_SECTION.name)!.text(), teamSectionText())
  // An agent that is disposed: its section is released then, with no later agent created (R2-08).
  const gone = await s.delegate(root, 'c2', 'tester: Task 42 run the suite')
  assert.equal(count(gone, ROLE_SECTION.name), 1)
  assert.equal(s.events.count('agent/disposed'), 1, 'one listener on the child context')
  s.setup.fake.agents.delete('c2')
  s.events.emit('agent/disposed', { agent: gone })
  assert.equal(count(gone, ROLE_SECTION.name), 0)
  assert.equal(count(child, ROLE_SECTION.name), 1, 'live agents keep theirs')
  assert.equal(count(root, TEAM_SECTION.name), 1)
  // A payload without an agent, or an agent the package never saw, changes nothing.
  s.events.emit('agent/disposed', undefined)
  s.events.emit('agent/disposed', { agent: s.setup.fake.makeAgent('stranger') })
  assert.equal(count(child, ROLE_SECTION.name), 1)
  for (const cleanup of s.cleanups.splice(0)) cleanup()
})

test("the run's token total reaches Health: the root and its agents, an agent that left keeps counting", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const child = await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  s.commit(root.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 30_000, cacheWriteTokens: 0 } } })
  s.commit(child.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 500, outputTokens: 400 } } })
  s.setup.runtime.rebuild(root.session)
  assert.equal(s.setup.runtime.body(root.session)!.health.activity.tokens, 32_100)
  s.setup.fake.agents.delete('c1')
  s.setup.runtime.rebuild(root.session)
  assert.equal(s.setup.runtime.body(root.session)!.health.activity.tokens, 32_100, 'a total never drops while agents come and go')
  assert.ok(s.setup.runtime.body(root.session)!.health.activity.agents >= 1)
})

test('the token total does not fall across a restart: the memo is seeded from the totals the core kept, every change is reported, and a root that left is dropped (H1-12)', async () => {
  // What the core keeps with its other kept facts (persist.ts), here in memory across two hosts.
  const kept = new Map<string, Record<string, number>>()
  const keeping = (host: AidlcHost): void => {
    host.keptTokens = rootId => kept.get(rootId) ?? {}
    host.keepTokens = (rootId, tokens) => { kept.set(rootId, { ...tokens }) }
  }
  const s = await setupAgents()
  keeping(s.setup.runtime)
  const root = await activeAgent(s.setup)
  const child = await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  s.commit(root.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 30_000, cacheWriteTokens: 0 } } })
  s.commit(child.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 500, outputTokens: 400 } } })
  s.setup.runtime.rebuild(root.session)
  assert.equal(s.setup.runtime.body(root.session)!.health.activity.tokens, 32_100)
  assert.deepEqual(kept.get(root.id), { [root.id]: 31_200, c1: 900 }, 'every change is reported with each agent of the root')
  for (const cleanup of s.cleanups.splice(0)) cleanup()
  // The restart: a new host and a new package, the same root session, the child is gone and the
  // session projections start empty.
  const again = await setupAgents()
  keeping(again.setup.runtime)
  const back = await activeAgent(again.setup)
  assert.equal(back.id, root.id)
  again.setup.runtime.rebuild(back.session)
  assert.equal(again.setup.runtime.body(back.session)!.health.activity.tokens, 32_100, 'the total did not fall')
  // New use adds to what was kept (each agent at the highest total seen).
  again.commit(back.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 40_000, outputTokens: 0 } } })
  again.setup.runtime.rebuild(back.session)
  assert.equal(again.setup.runtime.body(back.session)!.health.activity.tokens, 40_900)
  assert.deepEqual(kept.get(root.id), { [root.id]: 40_000, c1: 900 })
  // A root whose agent is disposed: its memo is dropped then (no later agent is created, R2-08),
  // and seeded again from the kept totals when it comes back.
  const memo = (again.agents as unknown as { tokens: Map<string, unknown> }).tokens
  assert.equal(memo.has(root.id), true)
  again.setup.fake.agents.delete(back.id)
  again.events.emit('agent/disposed', { agent: back })
  assert.equal(memo.has(root.id), false)
  assert.deepEqual(kept.get(root.id), { [root.id]: 40_000, c1: 900 }, 'the kept totals stay')
  // A host that keeps no totals never gets a memo back, so it stays when the agent goes.
  const plain = await setupAgents()
  const lone = await activeAgent(plain.setup)
  plain.setup.runtime.keptTokens = undefined as never
  plain.setup.runtime.keepTokens = undefined as never
  plain.commit(lone.session, { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 700, outputTokens: 0 } } })
  plain.setup.runtime.rebuild(lone.session)
  const plainMemo = (plain.agents as unknown as { tokens: Map<string, unknown> }).tokens
  assert.equal(plainMemo.has(lone.id), true)
  plain.events.emit('agent/disposed', { agent: lone })
  assert.equal(plainMemo.has(lone.id), true)
})
