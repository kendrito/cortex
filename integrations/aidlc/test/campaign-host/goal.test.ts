// B.4a: the campaign and the goal driver. A counting goal service with the real phase rules plays
// the round driver (`tick`: an active, armed goal of an idle agent gets one round).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CampaignRun } from '../../src/host/campaign/engine.js'
import { CampaignGoal, DESIGN_GATE_MESSAGE, ENGINE_BLOCK, ENGINE_MESSAGES, GATE_BLOCK, TOOLCHAIN_BLOCK, engineHolds, roundCap, engineOwned } from '../../src/host/campaign/goal.js'
import { CampaignHost } from '../../src/host/campaign/host.js'
import type { ActivationResultLike } from '../../src/host/campaign/ports.js'
import { BuildLock } from '../../src/host/campaign/spawn.js'
import { TOOL_EXISTS, FakeGoals, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, syntheticPlan, TEST_SIGN } from './helpers.js'
import type { Rig } from './helpers.js'

const goalMessage = (r: Rig): void => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } })

test('no root round is queued while engine-owned units are in flight (50 unit completions, agent idle)', async () => {
  // Each role agent answers on a later turn of the event loop, so the units finish across many ticks.
  const r = rig({ respond: async (spec, n) => { await new Promise<void>(resolve => setImmediate(resolve)); return defaultResponder(spec, n) } })
  const run = await runningCampaign(r, syntheticPlan(50))
  assert.equal(await run.startUnits(r.root), null)
  const view = r.goals.get(r.root)!
  assert.equal(view.phase, 'blocked')
  assert.equal(view.blockedReason?.code, ENGINE_BLOCK)
  const before = view.roundsStarted
  let ticks = 0
  let roundsInFlight = 0
  for (let i = 0; i < 2000 && !run.allSettled(); i++) {
    await settle(1)
    ticks++
    if (!run.allSettled() && r.goals.tick(r.root, () => goalMessage(r))) roundsInFlight++
  }
  assert.ok(run.allSettled(), 'every unit settled')
  assert.ok(ticks > 50)
  assert.equal(roundsInFlight, 0, 'no round while the engine owned the loop')
  assert.equal(r.goals.get(r.root)!.roundsStarted, before)
  const verified = syntheticPlan(50).units.filter(u => ['verified', 'integrated'].includes(run.stateOf(u.id))).length
  assert.equal(verified, 51, '50 body units and the skeleton verified')
  // The root's tokens do not grow: the engine never wrote to the root agent during the loop.
  assert.equal(r.root.injected, 0)
})

test('exactly one decision round per trigger; triggers queue, never two rounds at once', () => {
  const goals = new FakeGoals()
  const agent = { id: 'a', session: { id: 'a', header: {} }, ctx: {}, inject() {}, steer() {} }
  const goal = new CampaignGoal(goals, () => 512)
  goals.create(agent, { objective: 'x', maxGoalRounds: 64 })
  assert.equal(goal.holdForEngine(agent, '3 units in flight').ok, true)
  assert.equal(goals.tick(agent), false)
  goal.requestDecision(agent, 'Module geom finished')
  goal.requestDecision(agent, '10 units parked')
  assert.equal(goal.pendingDecisions, 2)
  let admitted = 0
  const round = (): boolean => goals.tick(agent, () => { admitted++; goal.roundAdmitted(agent, '3 units in flight') })
  assert.equal(round(), true, 'first trigger: one round')
  assert.ok(engineHolds(goals.get(agent)), 'held again at once')
  assert.equal(round(), false, 'no second round in the same decision')
  goal.turnEnded(agent)
  assert.equal(round(), true, 'second trigger: its round')
  assert.equal(round(), false)
  goal.turnEnded(agent)
  assert.equal(round(), false, 'nothing queued: nothing more')
  assert.equal(admitted, 2)
  assert.equal(goals.get(agent)!.roundsStarted, 2)
  assert.equal(goal.decisions, 2)
})

test('a decision at the round cap raises the cap within maxRounds, never past it', () => {
  const goals = new FakeGoals()
  const agent = { id: 'a', session: { id: 'a', header: {} }, ctx: {}, inject() {}, steer() {} }
  const goal = new CampaignGoal(goals, () => 3)
  goals.create(agent, { objective: 'x', maxGoalRounds: 2 })
  for (let i = 0; i < 2; i++) assert.equal(goals.tick(agent), true)
  goal.holdForEngine(agent, 'units')
  goal.requestDecision(agent, 'one')
  assert.equal(goals.get(agent)!.maxGoalRounds, 3, 'raised to the setting')
  assert.equal(goals.tick(agent, () => goal.roundAdmitted(agent, 'units')), true)
  goal.turnEnded(agent)
  goal.requestDecision(agent, 'two')
  assert.equal(goals.get(agent)!.phase, 'blocked', 'at the setting: no resume, no silent raise')
  assert.equal(goals.get(agent)!.maxGoalRounds, 3)
})

test("pause and resume re-block, driven by the run records of a person's pause and resume", async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(6))
  await run.startUnits(r.root)
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)
  const goalId = r.goals.get(r.root)!.id
  const record = async (state: 'paused' | 'running'): Promise<void> => {
    r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state, phase: 'implementation', goal: goalId, note: null })
    await r.campaigns.idle()
  }
  // The person's pause (A11 writes the paused record): claims stop and the engine hold becomes paused.
  await record('paused')
  assert.equal(run.isPaused, true)
  assert.equal(r.goals.get(r.root)!.phase, 'paused', 'the goal moved to paused, not left blocked by the engine')
  await drain(run)
  assert.equal(run.isClaiming, false)
  const states = syntheticPlan(6).units.map(u => run.stateOf(u.id))
  assert.ok(states.every(s => ['queued', 'captured', 'verified', 'integrated', 'parked', 'failed', 'stale'].includes(s)), 'in-flight units returned to durable states')
  assert.equal(r.goals.tick(r.root), false, 'paused: no round')
  // The person's resume: the goal is resumed and held again by the engine; the engine claims again.
  await record('running')
  const view = r.goals.get(r.root)!
  assert.equal(view.phase, 'blocked')
  assert.equal(view.blockedReason?.code, ENGINE_BLOCK)
  assert.equal(run.isPaused, false)
  assert.equal(r.goals.tick(r.root), false)
  await drain(run)
  assert.ok(run.allSettled() || run.stage === 'integrating')
})

test("a decision round waits for the in-flight units (the engine's activations count as the root's children); nothing new is claimed until it is admitted", async () => {
  const pending: (() => void)[] = []
  const r = rig({ settings: { campaignWorkers: 2 } })
  r.subagents.respond = spec => (spec.label.startsWith('Translator')
    ? new Promise<ActivationResultLike>(resolve => { pending.push(() => resolve(defaultResponder(spec, 0))) })
    : defaultResponder(spec, 0))
  const releaseAll = (): void => { for (const go of pending.splice(0)) go() }
  const run = await runningCampaign(r, syntheticPlan(8))
  const running = (): string[] => [...(run as unknown as { running: Map<string, unknown> }).running.keys()]
  await run.startUnits(r.root)
  // Two body units in flight: one translating (its translator waits here), one waiting for the shared target file.
  for (let i = 0; i < 200 && !(run.stateOf('src/mod0::(skeleton)') === 'verified' && running().length === 2 && pending.length >= 1); i++) {
    if (run.stateOf('src/mod0::(skeleton)') !== 'verified') releaseAll()
    await settle(2)
  }
  const inFlight = new Set(running())
  assert.equal(inFlight.size, 2, 'two units in flight at capacity')
  const goal = r.campaigns.goalOf(r.root.id)
  const specsBefore = r.subagents.specs.length
  goal.requestDecision(r.root, 'Check the plan')
  assert.equal(r.goals.get(r.root)!.phase, 'active', 'resumed for one round')
  assert.equal(goal.awaitingAdmission(r.root), true)
  // The round driver waits for the root's children, and the engine's role agents are among them.
  assert.ok(r.subagents.live > 0)
  assert.equal(r.goals.tick(r.root), false)
  assert.ok(r.goals.waited > 0, 'host-started activations count as children of the root')
  // Set inside the round driver's callback (the cast keeps the type wider than the null it starts with).
  let atAdmission = null as { specs: number; states: string[] } | null
  for (let i = 0; i < 400 && atAdmission === null; i++) {
    releaseAll()
    await settle(3)
    r.goals.tick(r.root, () => {
      atAdmission = { specs: r.subagents.specs.length, states: syntheticPlan(8).units.map(u => run.stateOf(u.id)) }
      r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } })
    })
  }
  assert.ok(atAdmission !== null, 'the decision round started once the in-flight units finished')
  const admitted = atAdmission!
  const between = r.subagents.specs.slice(specsBefore, admitted.specs).map(spec => spec.label.slice(spec.label.indexOf(': ') + 2))
  assert.ok(between.every(unit => inFlight.has(unit)), `no new unit was claimed while the round waited: ${JSON.stringify(between)}`)
  const units = syntheticPlan(8).units
  units.forEach((u, i) => {
    if (inFlight.has(u.id)) assert.equal(admitted.states[i], 'verified', `${u.id} finished`)
    else if (u.kind === 'body') assert.equal(admitted.states[i], 'queued', `${u.id} not claimed`)
  })
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK, 'held again at admission')
  await settle(5)
  assert.ok(running().some(id => !inFlight.has(id)), 'the engine claims again after the admission')
  r.campaigns.turnEnded(r.root.session, r.root)
  for (let i = 0; i < 400 && !run.allSettled(); i++) { releaseAll(); await settle(3) }
  await drain(run)
  assert.ok(run.allSettled())
})

test('a restart during the inventory runs it again, writes the design run record and releases the indexing hold', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  const deps = {
    host: r.host.face, goal: r.campaigns.goalOf('s1'), subagents: r.subagents, runner: r.kit.runner, lock: new BuildLock(), files: r.files,
    now: () => r.clock.now += 1000, changed: () => undefined, logger: r.host.face.logger,
  }
  const run = CampaignRun.fresh(r.root.session, ROOT, detectFor({ from: 'JavaScript', to: 'TypeScript' }), 4, deps)!
  await run.open()
  assert.equal(run.stage, 'inventory')
  r.goals.create(r.root, { objective: 'run', maxGoalRounds: 64 })
  r.campaigns.goalOf('s1').holdForEngine(r.root, ENGINE_MESSAGES.indexing)
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'intake', goal: r.goals.get(r.root)!.id, note: null })
  // The server stops mid-inventory; a new host opens the session.
  const host2 = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  r.host.listeners.length = 0
  r.host.listeners.push((session, event) => host2.onEvent(session, event))
  await host2.agentCreated(r.root)
  await host2.idle()
  const loaded = host2.campaigns.get('s1')!
  assert.equal(loaded.stage, 'design', 'the inventory ran again')
  assert.ok(r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`) !== undefined)
  const runs = r.host.records('plugin:aidlc/run') as { phase: string; state: string }[]
  assert.equal(runs.at(-1)!.phase, 'design', 'the design run record is written')
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE, 'the indexing hold becomes the design gate: no root round runs before the approval')
})

test('restart mid-unit resumes the units without a goal resume', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(8))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: r.goals.get(r.root)!.id, note: null })
  // The translators never answer: units hang in flight, then the "server" stops (the old run is gone).
  r.subagents.respond = spec => (spec.label.startsWith('Translator') ? new Promise<never>(() => undefined) : { stopReason: 'completed', output: [], structured: { ok: true, findings: [], pairs: 0 } })
  await run.startUnits(r.root)
  await settle(20)
  const transient = syntheticPlan(8).units.filter(u => ['translating', 'compiling'].includes(run.stateOf(u.id)))
  assert.ok(transient.length > 0, 'a unit is mid-flight')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)

  // Restart: a new host over the same files, goals and session log; the blocked goal keeps its phase.
  const calls = r.goals.calls.length
  const host2 = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  r.host.listeners.length = 0
  r.host.listeners.push((session, event) => host2.onEvent(session, event))
  r.subagents.respond = async spec => ({ stopReason: 'completed', output: [], structured: spec.label.startsWith('Translator') ? { files: [] } : { pairs: 0, ok: true, findings: [] } })
  const before = (r.host.records('plugin:aidlc/agent') as { op: string; agentId: string }[])
  const lost = before.filter(x => x.op === 'tag' && !before.some(y => y.op === 'end' && y.agentId === x.agentId)).map(x => x.agentId)
  assert.ok(lost.length > 0, 'role agents were live when the server stopped')
  await host2.agentCreated(r.root)
  const loaded = host2.campaigns.get(r.root.id)!
  assert.ok(loaded !== undefined)
  // S2-4: the agents of the old run are gone; their tags end as failed before new ones start.
  const ends = (r.host.records('plugin:aidlc/agent') as { op: string; agentId: string; outcome?: string }[]).filter(x => x.op === 'end')
  for (const id of lost) assert.ok(ends.some(e => e.agentId === id && e.outcome === 'failed'), `${id} ended`)
  const liveTags = r.host.live(r.root.session).team.live.map(tag => tag.agentId)
  assert.ok(lost.every(id => !liveTags.includes(id)), 'no tag of the old run stays live')
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`) ?? ''
  assert.match(ledger, /Returned after a restart/u)
  assert.ok(!r.goals.calls.slice(calls).includes('resume'), 'no goal resume on the restart path')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK, 'the goal kept its engine hold')
  assert.equal(loaded.isClaiming, true, 'the engine claims again by itself')
  await drain(loaded)
  assert.ok(loaded.allSettled(), 'every unit settled after the restart')
})

test('self-healing ignores a goal the engine or a missing toolchain holds; a human gate is not ignored', () => {
  const base = { id: 'g', revision: 1, objective: 'x', maxGoalRounds: 64, roundsStarted: 0, activation: 'disarmed' as const }
  assert.equal(engineOwned({ ...base, phase: 'blocked', blockedReason: { code: ENGINE_BLOCK, message: '3 units in flight' } }), true)
  assert.equal(engineOwned({ ...base, phase: 'blocked', blockedReason: { code: TOOLCHAIN_BLOCK, message: 'cargo missing' } }), true)
  assert.equal(engineOwned({ ...base, phase: 'blocked', blockedReason: { code: GATE_BLOCK, message: 'design' } }), false)
  assert.equal(engineOwned({ ...base, phase: 'active' }), false)
  assert.equal(engineOwned({ ...base, phase: 'paused' }), false)
  assert.equal(engineOwned(undefined), false)
})

test('the campaign never lifts a human gate or a person pause; a released engine hold resumes', () => {
  const goals = new FakeGoals()
  const agent = { id: 'a', session: { id: 'a', header: {} }, ctx: {}, inject() {}, steer() {} }
  const goal = new CampaignGoal(goals, () => 512)
  const v = goals.create(agent, { objective: 'x' })
  goals.block(agent, v, { code: GATE_BLOCK, message: 'design approval' })
  assert.equal(goal.release(agent).ok, false)
  assert.equal(goal.holdForEngine(agent, 'x').ok, true)
  assert.equal(goals.get(agent)!.blockedReason?.code, GATE_BLOCK, 'the gate stays')
  const g = goals.goals.get('a')!
  g.phase = 'active'; g.activation = 'armed'; delete g.blockedReason
  goal.holdForEngine(agent, 'indexing')
  assert.equal(goal.release(agent).ok, true)
  assert.equal(goals.get(agent)!.phase, 'active')
  goal.pause(agent)
  assert.equal(goals.get(agent)!.phase, 'paused')
  assert.equal(goal.release(agent).ok, false, 'a person pause is never lifted by the engine')
  assert.equal(roundCap(2, 512), 64)
  assert.equal(roundCap(40, 512), 480)
  assert.equal(roundCap(100, 512), 512)
})

test('the announcement round is the only round before the inventory hold', () => {
  const goals = new FakeGoals()
  const agent = { id: 'a', session: { id: 'a', header: {} }, ctx: {}, inject() {}, steer() {} }
  const goal = new CampaignGoal(goals, () => 512)
  assert.equal(goal.ensure(agent).ok, true)
  goal.holdAfterNextRound(agent, 'The campaign was detected')
  assert.equal(goals.tick(agent, () => goal.roundAdmitted(agent, 'The campaign engine is indexing')), true)
  assert.equal(goals.get(agent)!.blockedReason?.message, 'The campaign engine is indexing')
  assert.equal(goals.tick(agent), false)
  const again = goal.ensure(agent)
  assert.ok(again.ok && again.adopted === true, 'an existing goal is adopted, never a second driver')
  assert.equal(goals.calls.filter(c => c === 'create').length, 1)
})
