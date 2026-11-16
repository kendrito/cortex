// Every extension point wave 8 plugs into, each with a stub plugin that registers and is called
// (MASTER-PLAN E.2 A10 items 1 to 9, E.5), plus the contract of the three wave 8 entries.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcLive, NowCard } from '../../src/contract/index.js'
import { apply as agentsApply } from '../../src/host/agents/index.js'
import { apply as campaignApply } from '../../src/host/campaign/index.js'
import type { BodyContribution, GuardCall, WriteCall } from '../../src/host/internal.js'
import { apply as loopApply } from '../../src/host/loop/index.js'
import { runCommand } from '../../src/host/commands.js'
import { activeAgent, AT, flush, setupHost, snapshot } from './helpers.js'

const card = (title: string): NowCard => ({ key: `stub:${title}`, kind: 'approval', title, detail: 'stub', ask: null, at: AT, refs: [], actions: [], stats: [] })

test('(1) routes: a stub GET and POST route are mounted, called with the named session, and the POST is origin-fenced', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const seen: string[] = []
  const r = setup.runtime.registries
  r.registerRoute('POST', '/api/aidlc/setup', request => { seen.push(`POST ${request.agent?.id ?? '-'} ${String(request.body.note)}`); return setup.runtime.json(200, { ok: true, rev: 1 }) })
  const dispose = r.registerRoute('GET', '/api/aidlc/campaign/unit', request => { seen.push(`GET ${request.agent?.id ?? '-'}`); return setup.runtime.json(200, {}) })
  assert.equal((await setup.fake.post('/api/aidlc/setup', { session: agent.id, note: 'go' })).status, 200)
  assert.equal((await setup.fake.get('/api/aidlc/campaign/unit', { session: agent.id })).status, 200)
  // The core's GET on the same path still answers.
  assert.equal((await setup.fake.get('/api/aidlc/setup', { session: agent.id })).status, 400)
  const foreign = await setup.fake.post('/api/aidlc/setup', { session: agent.id }, { origin: 'http://evil.example' })
  assert.equal(foreign.status, 403)
  assert.equal((await setup.fake.post('/api/aidlc/setup', { session: agent.id }, { origin: 'null' })).status, 403)
  assert.deepEqual(seen, [`POST ${agent.id} go`, `GET ${agent.id}`])
  dispose()
  assert.equal(setup.fake.routes.has('/api/aidlc/campaign/unit'), false)
  assert.throws(() => r.registerRoute('GET', '/api/aidlc/snapshot', () => setup.runtime.json(200, {})), /already registered/u)
  assert.throws(() => r.registerRoute('GET', '/api/other', () => setup.runtime.json(200, {})), /under \/api\/aidlc/u)
})

test('(2) guard rules: a stub rule sees every call of a governed agent and its deny wins', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const calls: GuardCall[] = []
  setup.runtime.registries.registerGuardRule(call => {
    calls.push(call)
    return call.text.includes('/api/aidlc/approve') ? { deny: 'Agents cannot call the approval routes.' } : undefined
  })
  let ran = 0
  const next = async () => { ran += 1; return { kind: 'allow' } }
  const denied = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'curl -X POST http://127.0.0.1:3090/api/aidlc/approve' }, agent }, next)
  assert.deepEqual(denied, { kind: 'deny', reason: 'Agents cannot call the approval routes.' })
  await setup.runtime.preExecute({ name: 'read', arguments: { file_path: 'x.md' }, agent }, next)
  assert.equal(ran, 1)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.reads.length, 1)
  assert.equal(calls[0]!.governing.id, agent.id)
})

test('(3) model tools: a stub tool is attached to governed agents by scope, removed on dispose', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const child = setup.fake.makeAgent('c1', { parentSession: root.id, origin: 'subagent' })
  await setup.runtime.agentCreated(child, 'subagent')
  const outsider = setup.fake.makeAgent('other')
  await setup.runtime.agentCreated(outsider, 'new')
  let called = 0
  const dispose = setup.runtime.registries.registerTool({
    name: 'aidlc_task', scope: 'all',
    define: () => ({ name: 'aidlc_task', execute: async () => { called += 1; return '{}' } }),
  })
  setup.runtime.registries.registerTool({ name: 'aidlc_handoff', scope: 'child', define: () => ({ name: 'aidlc_handoff', execute: async () => '{}' }) })
  assert.ok(root.tools.has('aidlc_task') && child.tools.has('aidlc_task'))
  assert.ok(!outsider.tools.has('aidlc_task'))
  assert.ok(child.tools.has('aidlc_handoff') && !root.tools.has('aidlc_handoff'))
  assert.ok(child.tools.has('aidlc_status'), 'children get the core read tools')
  await child.tools.get('aidlc_task')!.execute({})
  assert.equal(called, 1)
  dispose()
  assert.ok(!root.tools.has('aidlc_task') && !child.tools.has('aidlc_task'))
  assert.throws(() => setup.runtime.registries.registerTool({ name: 'aidlc_handoff', define: () => ({}) }), /already registered/u)
})

test('(4) command verbs: `/aidlc resume` and `/aidlc campaign on` reach their stubs; core verbs are reserved', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const seen: string[] = []
  const r = setup.runtime.registries
  r.registerVerb({ verb: 'resume', handler: ({ args }) => { seen.push(`resume:${args}`); return { kind: 'success', text: 'resumed' } } })
  r.registerVerb({ verb: 'campaign on', handler: ({ args }) => { seen.push(`campaign on:${args}`); return { kind: 'success', text: 'on' } } })
  r.registerVerb({ verb: 'campaign off', handler: () => { seen.push('campaign off'); return { kind: 'success', text: 'off' } } })
  const ops = setup.runtime.commandOps()
  assert.equal((await runCommand('resume now', agent, ops, r)).text, 'resumed')
  assert.equal((await runCommand('Campaign ON', agent, ops, r)).text, 'on')
  assert.equal((await runCommand('campaign off', agent, ops, r)).text, 'off')
  assert.equal((await runCommand('bogus', agent, ops, r)).kind, 'error')
  assert.deepEqual(seen, ['resume:now', 'campaign on:', 'campaign off'])
  assert.throws(() => r.registerVerb({ verb: 'on', handler: () => ({ kind: 'success', text: '' }) }), /already registered/u)
})

test('(5) write scopes: a stub provider judges writes with the caller\'s role and gives its scope table', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const child = setup.fake.makeAgent('c1', { parentSession: root.id, origin: 'subagent' })
  await setup.runtime.agentCreated(child, 'subagent')
  setup.runtime.append(root.session, 'plugin:aidlc/agent', {
    op: 'tag', agentId: 'c1', tag: { agentId: 'c1', role: 'tester', display: 'Tester', glyph: 'test', station: 'task:41', gate: 'validation', attempt: 1, retryOf: null, handoffFrom: null, unit: null },
  })
  const seen: WriteCall[] = []
  setup.runtime.registries.registerWriteScope({
    id: 'stub-roles',
    scopes: role => role === 'tester' ? ['tests/**'] : undefined,
    check: call => { seen.push(call); return call.writes.some(path => !path.replace(/\\/gu, '/').includes('/tests/')) ? { deny: `A ${call.role ?? 'agent'} writes only tests.` } : undefined },
  })
  const next = async () => ({ kind: 'allow' })
  const denied = await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'src/main.ts' }, agent: child }, next)
  assert.deepEqual(denied, { kind: 'deny', reason: 'A tester writes only tests.' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'tests/a.test.ts' }, agent: child }, next), { kind: 'allow' })
  assert.equal(seen[0]!.role, 'tester')
  assert.deepEqual(setup.runtime.registries.scopesFor('tester', seen[0]!), ['tests/**'])
  assert.equal(setup.runtime.registries.scopesFor('planner', seen[0]!), undefined)
  assert.equal(setup.runtime.registries.writeScopeProviders().length, 1)
})

test('(6) refresh hooks: turn end, agent created and body changed reach their stubs', async () => {
  const setup = await setupHost()
  const events: string[] = []
  const r = setup.runtime.registries
  // agentCreated hooks come from the wave 8 entries; they are called once the entries applied.
  await setup.runtime.startEntries({}, [{ apply: (_ctx, registries) => { registries.onAgentCreated((agent, info) => { events.push(`created:${agent.id}:${info.governing?.id ?? '-'}`) }) } }])
  r.onBodyChanged((session, change) => { events.push(`body:${session.id}:${change.blocks.length > 0 ? 'blocks' : 'none'}`) })
  r.onTurnEnd(session => { events.push(`turn:${session.id}`) })
  const agent = await activeAgent(setup)
  setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
  await flush()
  assert.ok(events.includes(`created:${agent.id}:-`))
  assert.ok(events.includes(`body:${agent.id}:blocks`))
  assert.ok(events.includes(`turn:${agent.id}`))
})

test('(7) projections: a stub projection is registered through the core and its handle is awaited; the aidlc key is refused', async () => {
  const setup = await setupHost()
  const handle = await setup.runtime.registries.registerProjection({
    key: 'agentActivity', stateSchema: { parse: v => v as number }, init: () => 0,
    apply: (state, event) => event.type === 'tool/call' ? state + 1 : state, wire: { viewSchema: { parse: v => v }, view: s => s, summary: false }, stateVersion: 1,
  })
  const agent = setup.fake.makeAgent('s9')
  setup.fake.commit(agent.session, { type: 'tool/call', data: {} })
  assert.equal(handle.stateOf(agent.session), 1)
  assert.ok(setup.fake.projections.some(p => p.key === 'agentActivity'))
  await assert.rejects(setup.runtime.registries.registerProjection({ key: 'aidlc', stateSchema: { parse: v => v }, init: () => 0, apply: s => s, stateVersion: 1 }))
})

test('(8) Now card and approval providers: the highest priority card wins and approvals carry host-only nonces', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const inputs: { live: AidlcLive; kitOk: boolean }[] = []
  setup.runtime.registries.registerNowProvider(input => {
    inputs.push({ live: input.live, kitOk: input.kitOk })
    const contribution: BodyContribution = {
      now: { card: card('Approve the design'), priority: 80 },
      approvals: [{ id: 'appr-setup', nonce: '', kind: 'setup', task: null, gate: null, run: null, node: null, question: null, options: [], command: null }],
      stopHeld: 'held for a test',
    }
    return contribution
  })
  setup.runtime.registries.registerNowProvider(() => ({ now: { card: card('Lower'), priority: 10 } }))
  await flush()
  const body = (await snapshot(setup, agent)).full!
  assert.equal(body.now?.title, 'Approve the design')
  const approval = body.approvals.find(a => a.id === 'appr-setup')
  assert.ok(approval !== undefined && approval.nonce.length > 10)
  assert.equal(setup.runtime.nonces.verify('appr-setup', approval.nonce, setup.runtime.rootOf(agent.session)), true)
  assert.equal(body.health.stopHeld, 'held for a test')
  assert.ok(inputs.length > 0 && inputs.at(-1)!.live.active)
  // The kit's own approvals (task 42's design, the run question) are there too, with nonces.
  assert.ok(body.approvals.length >= 2)
})

test('(9) state reminder parts: joined in order, empty parts left out, a failing part logged', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const r = setup.runtime.registries
  r.registerStateReminder({ id: 'campaign', order: 20, text: () => 'Campaign: capturing 12 units.' })
  r.registerStateReminder({ id: 'loop', order: 10, text: session => `AIDLC state for ${session.id}: next ready task 44.` })
  r.registerStateReminder({ id: 'empty', order: 30, text: () => null })
  r.registerStateReminder({ id: 'broken', order: 40, text: () => { throw new Error('boom') } })
  assert.equal(setup.runtime.reminder(agent.session), `AIDLC state for ${agent.id}: next ready task 44.\nCampaign: capturing 12 units.`)
  assert.ok(setup.fake.warnings.some(w => w.includes('reminder part broken')))
})

test('the wave 8 entries take (ctx, registries), do not throw, and every registration lands in the registries', async () => {
  // Post wave 8 (A11, A12, A13 filled their entries): an entry may register, so no count is
  // asserted; whatever it registers must go through the registries it was given.
  const setup = await setupHost()
  const r = setup.runtime.registries
  const lists = [r.routes, r.guardRules, r.tools, r.verbs, r.writeScopes, r.turnEnd, r.agentCreated, r.bodyChanged, r.nowProviders, r.reminders]
  const total = (): number => lists.reduce((sum, list) => sum + list.all.length, 0)
  const made = new Map<string, number>()
  const counting = new Proxy(r, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown
      if (typeof value !== 'function') return value
      const name = String(prop)
      const counted = /^(register|on)[A-Z]/u.test(name) && name !== 'registerProjection'
      return (...args: unknown[]) => {
        if (counted) made.set(name, (made.get(name) ?? 0) + 1)
        return (value as (...a: unknown[]) => unknown).apply(target, args)
      }
    },
  })
  for (const [name, apply] of [['loop', loopApply], ['agents', agentsApply], ['campaign', campaignApply]] as const) {
    made.clear()
    const before = total()
    let result: unknown
    assert.doesNotThrow(() => { result = (apply as unknown as (ctx: unknown, registries: unknown) => unknown)({}, counting) }, `${name} entry`)
    const settled = await Promise.resolve(result)
    const calls = [...made.values()].reduce((sum, count) => sum + count, 0)
    assert.equal(total() - before, calls, `${name}: every registration is in the registries (${JSON.stringify(Object.fromEntries(made))})`)
    const runtime = settled as { dispose?: () => unknown } | undefined
    if (typeof runtime?.dispose === 'function') runtime.dispose()
  }
})
