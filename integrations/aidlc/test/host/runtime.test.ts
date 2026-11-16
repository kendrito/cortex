// The host core with a fake Cortex context (MASTER-PLAN E.2 A10 acceptance): mid-session activation,
// the plugin-off race, snapshot route (since, full, ring, restart), tools, commands, setup preview,
// lazy routes, guards, cards, and the failure paths (hung kit, missing Python, broken kit).
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
import { applyPatch, applyResponse, UNIT_CHARS, validateBody, validateResponse } from '../../src/contract/index.js'
import type { AidlcBody, Campaign, RequirementDetail, SetupPlan, TaskDetail, UnitState } from '../../src/contract/index.js'
import type { KitOutcome } from '../../src/kit/index.js'
import { activationRecord } from '../../src/host/activation.js'
import { CommandRegistration, commandHint, runCommand } from '../../src/host/commands.js'
import { estimateTokens, GUIDE_TOKEN_CAP } from '../../src/host/guide.js'
import { REVIEW_RECORD_REASON } from '../../src/host/guards.js'
import type { EventLike } from '../../src/host/internal.js'
import { workspaceKey } from '../../src/host/hub.js'
import { AidlcRuntime, PLUGIN_OFF_KEY, writeNotice } from '../../src/host/runtime.js'
import { newestCheckAt } from '../../src/host/scheduler.js'
import { NOW_CARDS } from '../../src/pane/model/copy.js'
import type { EntryModule } from '../../src/host/runtime.js'
import { pythonSetting } from '../../src/host/settings.js'
import { campaignBlock } from '../fixtures/contract/snapshots.js'
import { generalWorkspace, taskPath, TASK_SPECS } from '../fixtures/workspaces/general.js'
import {
  activeAgent, AT, failed, flush, generalAnswer, isRoot, KIT, liveOf, ok, PYTHON, refold, ROOT, setupHost, snapshot,
} from './helpers.js'
import type { HostSetup } from './helpers.js'

/** The D.2 numbers the core measures, served in `counters.extra` of the state route. */
const MEASURED = [
  'watchers', 'kitQueues', 'workspaces', 'kitSpawnsLastMinute', 'kitSpawnsPerMinMax', 'kitHostLastMinute', 'kitHostPerMinMax', 'kitInputBursts', 'patchBytesMedian', 'patchBytesMax', 'patchBytesTotal', 'fetchMsMax', 'fetchMsMedian',
  'fetchBuildMsMax', 'checkResults',
]

const bodyOf = async (setup: Awaited<ReturnType<typeof setupHost>>, agent: { id: string } & Parameters<typeof snapshot>[1]): Promise<AidlcBody> => {
  const answer = await snapshot(setup, agent)
  assert.ok(answer.full !== null)
  const valid = validateBody(answer.full)
  assert.deepEqual(valid.ok ? [] : valid.problems, [])
  return answer.full
}

test('/aidlc on works mid-session: record, card, tools, guide section, first tick; /aidlc off undoes it', async () => {
  const setup = await setupHost()
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  setup.fake.commit(agent.session, { type: 'turn/start', data: {} })
  setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
  assert.equal(agent.sections.length, 1)
  assert.equal(agent.sections[0]!.name, 'aidlc:guide')
  assert.equal(agent.sections[0]!.text(), '', 'no guide while AIDLC is off')
  const on = await runCommand('on', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(on.kind, 'success', on.text)
  await flush()
  assert.ok(setup.fake.appended.some(r => r.type === 'plugin:aidlc/activate' && (r.data as { on: boolean; by: string }).on && (r.data as { by: string }).by === 'user'))
  assert.equal(liveOf(setup, agent).active, true)
  assert.deepEqual([...agent.tools.keys()].sort(), ['aidlc_check', 'aidlc_resume', 'aidlc_status'])
  assert.ok(agent.notices.some(n => n.text.startsWith('AIDLC is on for this session.')))
  const guide = agent.sections[0]!.text()
  assert.match(guide, /# AIDLC lifecycle/u)
  assert.ok(estimateTokens(guide) <= GUIDE_TOKEN_CAP, `${String(estimateTokens(guide))} tokens`)
  assert.equal(agent.sections[0]!.text(), guide, 'the stable section does not change between assemblies')
  assert.ok(!/claude|codex|anthropic|openai/iu.test(guide))
  const ticks = setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick')
  assert.ok(ticks.length >= 1)
  assert.equal(liveOf(setup, agent).rev, (ticks.at(-1)!.data as { rev: number }).rev)

  const off = await runCommand('off', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(off.kind, 'success')
  assert.equal(agent.tools.size, 0)
  assert.ok(agent.notices.some(n => n.text === 'AIDLC is off for this session.'))
  const after = setup.fake.appended.length
  setup.clock.advance(5_000)
  await setup.runtime.refresh(agent.session)
  setup.clock.advance(5_000)
  await flush()
  assert.equal(setup.fake.appended.filter((r, i) => i >= after && r.type === 'plugin:aidlc/tick').length, 0, 'no tick into a session that left AIDLC')
})

test("the guide follows the repo: its adoption mode picks the orchestration text, a workspace not set up waits for the setup click (L1-av1)", async () => {
  // "Process only": the repo config says governance, so the orchestrator does the work.
  const processFiles = generalWorkspace()
  assert.ok(processFiles['aidlc/aidlc.config.toml']!.includes('[adoption]\nmode = "assisted"\n'), 'the fixture is a With agent team repo')
  processFiles['aidlc/aidlc.config.toml'] = processFiles['aidlc/aidlc.config.toml']!.replace('[adoption]\nmode = "assisted"\n', '[adoption]\nmode = "governance"\n')
  const governance = await setupHost({ files: processFiles })
  const plain = await activeAgent(governance)
  await governance.runtime.refresh(plain.session)
  await flush()
  const processOnly = plain.sections[0]!.text()
  assert.match(processOnly, /^## Orchestrating$/mu)
  assert.ok(!processOnly.includes('subagent tool'))

  // "With agent team": the fixture config says assisted, so each task goes to role agents.
  const assisted = await setupHost()
  const lead = await activeAgent(assisted)
  await assisted.runtime.refresh(lead.session)
  await flush()
  const team = lead.sections[0]!.text()
  assert.match(team, /## Orchestrating \(with agent team\)/u)
  assert.match(team, /Do not write or edit the project code or tests yourself in this mode/u)
  assert.ok(estimateTokens(team) <= GUIDE_TOKEN_CAP, `${String(estimateTokens(team))} tokens`)
  assert.equal(lead.sections[0]!.text(), team, 'stable between assemblies')

  // Not set up: the orchestrator is told to wait for "Set up AIDLC" and end its turn.
  const bare = generalWorkspace()
  delete bare['aidlc/aidlc.config.toml']
  const blank = await setupHost({ files: bare })
  const first = blank.fake.makeAgent('s1')
  await blank.runtime.agentCreated(first, 'new')
  const on = await blank.runtime.activate(first, true)
  assert.equal(on.kind, 'success', on.text)
  await flush()
  const waiting = first.sections[0]!.text()
  assert.match(waiting, /waiting for the person to click "Set up AIDLC" in the AIDLC pane/u)
  assert.match(waiting, /Do not start the requested work/u)
  assert.match(waiting, /then end your turn/u)
  assert.ok(!waiting.includes('## Orchestrating'))
  for (const setup of [governance, assisted, blank]) setup.runtime.dispose()
})

test('nothing is ever written into the log of a session that is not using AIDLC', async () => {
  const setup = await setupHost()
  const agent = setup.fake.makeAgent('plain')
  await setup.runtime.agentCreated(agent, 'new')
  await bodyOf(setup, agent)
  setup.fake.commit(agent.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] } })
  setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
  await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'aidlc/reviews/review-1-design.md' }, agent }, async () => ({ kind: 'allow' }))
  setup.clock.advance(10_000)
  await flush()
  assert.deepEqual(setup.fake.appended, [])
  assert.equal(agent.tools.size, 0)
  assert.equal(setup.runner.calls.length, 0, 'no kit process for a session not using AIDLC')
})

test('plugin switched off mid-run: the running session keeps its guards; new activations are refused', async () => {
  const setup = await setupHost({ answer: (ws, call) => call.kind === 'guard' ? { ...ok('guard', '', undefined, 2), stderr: 'Only a person writes reviews.' } : generalAnswer(ws, call) })
  const agent = await activeAgent(setup)
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'implementation', goal: null, note: null })
  setup.settings.enabled = false
  const review = { name: 'write', arguments: { file_path: 'aidlc/reviews/review-41-implementation.md' }, agent }
  assert.equal((await setup.runtime.preExecute(review, async () => ({ kind: 'allow' })) as { kind: string }).kind, 'deny')
  assert.equal(setup.runtime.isActive(agent.session), true)
  const other = setup.fake.makeAgent('s2')
  await setup.runtime.agentCreated(other, 'new')
  assert.equal((await setup.runtime.activate(other, true)).kind, 'error')
  // The run ends: the switch applies again.
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'finished', phase: null, goal: null, note: null })
  assert.equal(setup.runtime.isActive(agent.session), false)
  assert.equal((await setup.runtime.preExecute(review, async () => ({ kind: 'allow' })) as { kind: string }).kind, 'allow')
  assert.equal(agent.tools.size, 0)
})

test('/aidlc off during an open run cancels the run, so nothing resumes it later', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'planning', goal: null, note: null })
  await setup.runtime.activate(agent, false)
  assert.equal(liveOf(setup, agent).run?.state, 'cancelled')
  assert.equal(liveOf(setup, agent).active, false)
})

test('/aidlc off in a session that was never on records the opt-out once, so auto-start can see it (L2-av1)', async () => {
  const setup = await setupHost()
  const agent = setup.fake.makeAgent('never-on')
  await setup.runtime.agentCreated(agent, 'new')
  const activations = () => setup.fake.appended.filter(r => r.session === agent.id && r.type === 'plugin:aidlc/activate').map(r => r.data)

  const off = await runCommand('off', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.deepEqual(off, { kind: 'success', text: 'AIDLC off for this session.' })
  await flush()
  assert.deepEqual(activations(), [activationRecord(false, 'user')])
  assert.deepEqual(setup.fake.appended.map(r => r.type), ['plugin:aidlc/activate'], 'only the opt-out: no tick, no run record')
  assert.equal(liveOf(setup, agent).active, false, 'the fold stays inactive')
  assert.deepEqual(refold(agent.session.events), liveOf(setup, agent))
  assert.equal(setup.runtime.isActive(agent.session), false)
  assert.equal(agent.tools.size, 0)
  assert.equal(agent.sections[0]?.text() ?? '', '', 'no guide')
  assert.equal(setup.runner.calls.length, 0, 'no kit process')
  assert.ok(agent.notices.some(n => n.text === 'AIDLC is off for this session.'))

  // Said again: nothing more is written.
  const again = await setup.runtime.activate(agent, false)
  assert.deepEqual(again, { kind: 'success', text: 'AIDLC is already off for this session.' })
  assert.equal(activations().length, 1)

  // On, then off: the active path records the off; a third off writes nothing.
  assert.equal((await setup.runtime.activate(agent, true)).kind, 'success')
  await flush()
  assert.equal((await setup.runtime.activate(agent, false)).text, 'AIDLC off for this session.')
  assert.deepEqual(activations().map(d => (d as { on: boolean }).on), [false, true, false])
  assert.equal((await setup.runtime.activate(agent, false)).text, 'AIDLC is already off for this session.')
  assert.equal(activations().length, 3)
})

test('the opt-out is recorded with the plugin switched off too, and never in an agent session', async () => {
  const setup = await setupHost()
  setup.settings.enabled = false
  const agent = setup.fake.makeAgent('plugin-off')
  await setup.runtime.agentCreated(agent, 'new')
  const off = await setup.runtime.activate(agent, false)
  assert.equal(off.kind, 'success', off.text)
  assert.deepEqual(setup.fake.appended.map(r => [r.session, r.type, r.data]), [['plugin-off', 'plugin:aidlc/activate', activationRecord(false, 'user')]])

  const child = setup.fake.makeAgent('child', { parentSession: 'plugin-off', origin: 'subagent' })
  await setup.runtime.agentCreated(child, 'new')
  assert.equal((await setup.runtime.activate(child, false)).kind, 'error')
  assert.equal(setup.fake.appended.length, 1, 'nothing written for the agent session')
})

test('an opt-out that cannot be recorded answers an error and is tried again next time', async () => {
  const setup = await setupHost({ refuseRecords: true })
  const agent = setup.fake.makeAgent('refused')
  await setup.runtime.agentCreated(agent, 'new')
  const off = await setup.runtime.activate(agent, false)
  assert.equal(off.kind, 'error')
  assert.match(off.text, /could not record/u)
  assert.equal((await setup.runtime.activate(agent, false)).kind, 'error', 'not marked as recorded')
})

test('snapshot route: full at first paint, empty when current, chained patches after a change, full for another epoch', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const first = await snapshot(setup, agent)
  assert.equal(first.epoch, 'epoch-1')
  assert.ok(first.full !== null && validateResponse(first).ok)
  const held = { epoch: first.epoch, rev: first.rev, body: first.full! }
  const same = await snapshot(setup, agent, first.rev)
  assert.deepEqual(same, { epoch: 'epoch-1', rev: first.rev, full: null, patches: [] })

  const spec = TASK_SPECS.find(s => s.id === 44)!
  setup.fs.write(`${ROOT}/${taskPath(spec)}`, generalWorkspace()[taskPath(spec)]!.replace('## Status:\npending', '## Status:\nin_progress (2026-11-13)'))
  setup.fs.write(`${ROOT}/aidlc/task-tracker.md`, `${generalWorkspace()['aidlc/task-tracker.md']!}\n`)
  await setup.runtime.refresh(agent.session)
  const next = await snapshot(setup, agent, held.rev)
  assert.ok(next.rev > held.rev)
  assert.equal(next.full, null)
  assert.ok(next.patches.length >= 1 && next.patches[0]!.base === held.rev)
  const applied = applyResponse(held, next)
  assert.equal(applied.kind, 'patched')
  const host = setup.runtime.body(agent.session)
  assert.deepEqual((applied as { state: { body: AidlcBody } }).state.body, host)
  assert.ok((await snapshot(setup, agent, held.rev, 'another-epoch')).full !== null)
  assert.equal(setup.runtime.counters.fetchEmpty, 1)
  assert.ok(setup.runtime.counters.fetchPatch >= 1 && setup.runtime.counters.fetchFull >= 2)
})

test('ticks: at most one per second per session, the newest revision, then quiet', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.clock.advance(1_000)
  await flush()
  const before = setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick').length
  for (let i = 0; i < 10; i++) {
    setup.fs.write(`${ROOT}/aidlc/task-tracker.md`, `${generalWorkspace()['aidlc/task-tracker.md']!}\n${'x'.repeat(i + 1)}\n`)
    await setup.runtime.refresh(agent.session)
    setup.clock.advance(50)
  }
  const during = setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick').length - before
  assert.ok(during <= 1, `${String(during)} ticks inside one second`)
  // Let the follow-up status call and the gate checks settle, then every change has been announced.
  for (let i = 0; i < 4; i++) { setup.clock.advance(6_000); await flush(20) }
  const ticks = setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick')
  assert.equal((ticks.at(-1)!.data as { rev: number }).rev, setup.runtime.body(agent.session)!.rev)
  for (const tick of ticks) assert.ok(JSON.stringify(tick.data).length < 200, 'a tick is a small record')
  assert.ok(setup.runtime.counters.ticksCoalesced >= 1, 'coalesced ticks are counted')
})

test('after a restart the revision continues from the folded state and the new epoch gives readers a full body', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.clock.advance(2_000)
  await flush()
  const before = await snapshot(setup, agent)
  setup.runtime.dispose()
  const second = new AidlcRuntime(setup.fake.ctx, () => setup.settings, {
    defineTool: (d: unknown) => d, notice: (text: string, summary: string) => ({ text, summary }),
    runner: setup.runner, python: setup.python, fs: setup.fs, clock: setup.clock, watchFn: null, epoch: 'epoch-2',
    locate: () => KIT, installed: isRoot, sessions: null, realpath: (path: string) => path,
  })
  setup.fake.runtime = second
  await second.registerLive()
  second.mountReadRoutes()
  await second.agentCreated(agent, 'resume')
  await flush()
  const after = await snapshot(setup, agent, before.rev, before.epoch)
  assert.equal(after.epoch, 'epoch-2')
  assert.ok(after.full !== null)
  assert.ok(after.rev > before.rev, `${String(after.rev)} > ${String(before.rev)}`)
  assert.equal(second.isActive(agent.session), true, 'activation survives the restart')
})

test('a session written by this build reopens: its records fold the same from the persisted state', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'planning', goal: 'g1', note: null })
  setup.clock.advance(2_000)
  await flush()
  const live = liveOf(setup, agent)
  const persisted = JSON.parse(JSON.stringify(agent.session.events)) as typeof agent.session.events
  assert.deepEqual(refold(persisted), live)
  const definition = setup.fake.projections.find(p => p.key === 'aidlc')!.definition as { stateSchema: { parse(v: unknown): unknown }; wire: { summary: boolean }; stateVersion: number }
  assert.deepEqual(definition.stateSchema.parse(JSON.parse(JSON.stringify(live))), live)
  assert.equal(definition.wire.summary, false)
  assert.equal(definition.stateVersion, 2)
  // Every record this build wrote is an ignorable plugin record.
  for (const event of agent.session.events.filter(e => e.type.startsWith('plugin:'))) assert.equal(event.ignorable, true)
  assert.ok(agent.session.events.every(e => !e.type.startsWith('aidlc/')))
})

test('tools: aidlc_check takes gate ids or keys and feeds the pane; children get the read tools', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const check = agent.tools.get('aidlc_check')!
  const out = await check.execute({ gate: 'G-PLN' })
  assert.match(out, /"planning"/u)
  const last = setup.runner.calls.at(-1)!.call
  assert.deepEqual(last, { kind: 'check', gate: 'planning' })
  await check.execute({ gate: 'implementation' })
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'check', gate: 'implementation' })
  await assert.rejects(check.execute({ gate: 'G-XYZ' }), /Not a gate/u)
  assert.match(await agent.tools.get('aidlc_status')!.execute({}), /schema_version/u)
  await flush()
  assert.ok(setup.runtime.kitResults(setup.runtime.rootOf(agent.session)).checks?.planning !== undefined)
})

test('/aidlc init shows a preview first and writes only with apply; GET /setup?preview=1 never writes', async () => {
  const files = generalWorkspace()
  delete files['aidlc/aidlc.config.toml']
  const dry = '  create    aidlc/README.md  - governance mode\n  create    aidlc/core/gates.yml\n  keep      docs/README.md\n  note: Claude Code adapter skipped\n'
  const setup = await setupHost({ files, answer: (ws, call) => call.kind === 'init' ? ok('init', call.dryRun === true ? dry : 'installed 250 kit files') : generalAnswer(ws, call) })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const preview = await setup.fake.get('/api/aidlc/setup', { session: agent.id, preview: 1 })
  assert.equal(preview.status, 200)
  const plan = preview.json as SetupPlan
  assert.equal(plan.kind, 'init')
  assert.equal(plan.agent, 'generic')
  assert.equal(plan.profile, 'minimal')
  assert.equal(plan.mode, 'assisted')
  assert.ok(plan.count >= 2)
  assert.ok(plan.notes.every(note => !/claude/iu.test(note)), 'kit notes are neutralised')
  assert.deepEqual(setup.runner.calls.map(c => c.call.kind === 'init' ? `init:${String(c.call.dryRun)}` : c.call.kind), ['init:true'])
  assert.equal((await setup.fake.get('/api/aidlc/setup', { session: agent.id })).status, 400)
  const text = await runCommand('init', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.match(text.text, /Nothing has been written yet/u)
  assert.ok(setup.runner.calls.every(c => c.call.kind !== 'init' || c.call.dryRun === true))
  const applied = await runCommand('init apply', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(applied.kind, 'success')
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'init', target: setup.runtime.rootOf(agent.session), mode: 'assisted', profile: 'minimal' })
})

test("a repo not set up: refreshes, checks and the read tools never call the kit, so its circuit stays closed and setup succeeds", async () => {
  const files = generalWorkspace()
  const config = files['aidlc/aidlc.config.toml']!
  delete files['aidlc/aidlc.config.toml']
  let installed = false
  // The real kit answers "config not found" with a non-zero exit, and the runner opens the
  // workspace circuit after 4 counted failures in a row (INT-w78-a1 failure 2).
  let failures = 0
  const setup = await setupHost({
    files,
    deps: { installed: path => isRoot(path) && installed },
    answer: (ws, call) => {
      if (failures >= 4) return failed(call.kind, 'kit-circuit-open', 'The kit failed 4 times in a row; it is paused for 59 s.')
      if (!installed && (call.kind === 'status' || call.kind === 'resume' || call.kind === 'check')) {
        failures += 1
        return failed(call.kind, 'kit-exit', 'config not found at aidlc/aidlc.config.toml. Run python aidlc/cli init to scaffold.')
      }
      if (call.kind === 'init') return ok('init', call.dryRun === true ? '  create    aidlc/README.md\n' : 'installed 250 kit files')
      return generalAnswer(ws, call)
    },
  })
  const agent = await activeAgent(setup)
  const root = setup.runtime.rootOf(agent.session)
  for (let round = 0; round < 3; round++) {
    await setup.runtime.refresh(agent.session)
    setup.clock.advance(10_000)
    await flush(20)
  }
  await setup.runtime.check(root)
  await setup.runtime.check(root, 'planning')
  await assert.rejects(agent.tools.get('aidlc_status')!.execute({}), /not set up in this workspace yet/u)
  await assert.rejects(agent.tools.get('aidlc_resume')!.execute({}), /not set up in this workspace yet/u)
  await assert.rejects(agent.tools.get('aidlc_check')!.execute({ gate: 'G-PLN' }), /not set up in this workspace yet/u)
  const kinds = (): string[] => setup.runner.calls.map(c => c.call.kind)
  assert.deepEqual(kinds().filter(kind => kind === 'status' || kind === 'resume' || kind === 'check'), [])
  assert.equal(failures, 0)
  assert.equal(setup.runtime.kitBlock(root).ok, true, 'a repo not set up shows the setup card, not a kit problem')
  assert.equal(setup.runtime.problemCard(root), null)
  // The setup click (here the command form) is not refused by an open circuit.
  assert.match((await runCommand('init', agent, setup.runtime.commandOps(), setup.runtime.registries)).text, /Nothing has been written yet/u)
  const applied = await runCommand('init apply', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(applied.kind, 'success', applied.text)
  // Set up: the kit's view comes back on the next refresh.
  setup.fs.write(join(root, 'aidlc/aidlc.config.toml'), config)
  installed = true
  setup.clock.advance(10_000)
  await setup.runtime.refresh(agent.session)
  setup.clock.advance(10_000)
  await flush(20)
  assert.ok(kinds().includes('status') && kinds().includes('resume'))
  assert.ok((setup.runtime.kitResults(root).status ?? null) !== null)
})

test('/aidlc check and status answer in plain words', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const checked = await runCommand('check G-IMP', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(checked.kind, 'success')
  assert.match(checked.text, /G-IMP Implementation: FAIL \(1 finding\)/u)
  const status = await runCommand('status', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.match(status.text, /running under AIDLC/u)
  assert.match((await runCommand('check nope', agent, setup.runtime.commandOps(), setup.runtime.registries)).text, /Not a gate/u)
})

test('lazy routes: task detail with every finding, doc paths confined to the AIDLC and docs folders, requirement text', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  await setup.runtime.check(setup.runtime.rootOf(agent.session))
  await flush()
  const task = await setup.fake.get('/api/aidlc/task', { session: agent.id, id: 43 })
  assert.equal(task.status, 200)
  const detail = task.json as TaskDetail
  assert.equal(detail.id, 43)
  assert.ok(detail.findings.some(f => f.gate === 'implementation'))
  assert.ok(detail.acceptance.length > 0)
  assert.equal((await setup.fake.get('/api/aidlc/task', { session: agent.id, id: 'x' })).status, 400)
  const doc = await setup.fake.get('/api/aidlc/doc', { session: agent.id, path: 'aidlc/task-tracker.md' })
  assert.equal(doc.status, 200)
  assert.match(doc.text, /Task Tracker/u)
  for (const path of ['../secrets.txt', 'src/main.ts', 'C:/Windows/win.ini', '/etc/passwd', 'aidlc/../../x', '']) {
    assert.equal((await setup.fake.get('/api/aidlc/doc', { session: agent.id, path })).status, 403, path)
  }
  const req = await setup.fake.get('/api/aidlc/requirement', { session: agent.id, id: 'REQ-005' })
  assert.equal(req.status, 200)
  assert.match((req.json as { text: string }).text, /REQ-005/u)
  assert.equal((await setup.fake.get('/api/aidlc/task', { session: 'nobody', id: 1 })).status, 404)
})

test('guards: a deny and a fail-open are counted and shown in Health at once; the warning is said once', async () => {
  let mode: 'deny' | 'down' = 'deny'
  const setup = await setupHost({
    answer: (ws, call) => call.kind !== 'guard' ? generalAnswer(ws, call)
      : mode === 'deny' ? { ...ok('guard', '', undefined, 2), stderr: 'Reviews are written by the review command.' } : failed('guard', 'kit-timeout', 'timed out after 20 s'),
  })
  const agent = await activeAgent(setup)
  const write = { name: 'write', arguments: { file_path: 'aidlc/reviews/review-41-implementation.md' }, agent }
  const denied = await setup.runtime.preExecute(write, async () => ({ kind: 'allow' })) as { kind: string; reason: string }
  // The model gets the host sentence, never the kit text (review R2-4).
  assert.deepEqual(denied, { kind: 'deny', reason: REVIEW_RECORD_REASON })
  mode = 'down'
  assert.deepEqual(await setup.runtime.preExecute(write, async () => ({ kind: 'allow' })), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute(write, async () => ({ kind: 'allow' })), { kind: 'allow' })
  await flush()
  const body = setup.runtime.body(agent.session)!
  assert.deepEqual({ ...body.health.guards }, { failOpen: 2, denied: 1, lastDenial: REVIEW_RECORD_REASON })
  assert.equal(agent.notices.filter(n => n.text.startsWith('AIDLC warning')).length, 1)
  // A call the kit cannot judge (prefilter) spawns nothing.
  const spawns = setup.runtime.counters.guardSpawns
  await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: 'src/a.ts' }, agent }, async () => ({ kind: 'allow' }))
  assert.equal(setup.runtime.counters.guardSpawns, spawns)
  assert.ok(setup.runtime.counters.guardPrefiltered >= 1)
})

test("guards: on a repo not set up no kit guard judges a push; once set up the push guard runs where the integration gate may be hard", async () => {
  const files = generalWorkspace()
  const config = files['aidlc/aidlc.config.toml']!
  delete files['aidlc/aidlc.config.toml']
  let installed = false
  // Without a config the kit push guard exits 2 with "config not found", which would read as a deny.
  const setup = await setupHost({
    files,
    deps: { installed: path => isRoot(path) && installed },
    answer: (ws, call) => call.kind === 'guard' && call.which === 'push-guard' && !installed
      ? { ...ok('guard', '', undefined, 2), stderr: 'aidlc review: config not found. Run python aidlc/cli init to scaffold.' }
      : generalAnswer(ws, call),
  })
  const agent = await activeAgent(setup)
  const push = { name: 'bash', arguments: { command: 'git push origin main' }, agent }
  const guardCalls = (): string[] => setup.runner.calls.flatMap(c => c.call.kind === 'guard' ? [c.call.which] : [])
  assert.deepEqual(await setup.runtime.preExecute(push, async () => ({ kind: 'allow' })), { kind: 'allow' })
  assert.deepEqual(guardCalls(), [], 'no guard can act: the approval rule has no push word, the push guard needs a config')
  await flush()
  assert.deepEqual({ ...setup.runtime.body(agent.session)!.health.guards }, { failOpen: 0, denied: 0, lastDenial: null })
  assert.equal(agent.notices.filter(n => n.text.startsWith('AIDLC warning')).length, 0, 'a skipped push guard is no fail-open')
  // Set up (Balanced: the integration gate is hard): the same push reaches the kit push guard.
  const configFile = join(setup.runtime.rootOf(agent.session), 'aidlc/aidlc.config.toml')
  setup.fs.write(configFile, config)
  installed = true
  assert.deepEqual(await setup.runtime.preExecute(push, async () => ({ kind: 'allow' })), { kind: 'allow' })
  assert.deepEqual(guardCalls(), ['push-guard'])
  // Light (minimal, integration auto: off): the kit push guard is a no-op and is not called.
  const light = config.replace('profile = "standard"', 'profile = "minimal"').replace(/^integration\s+= "hard"/mu, 'integration = "auto"')
  assert.ok(!/^integration\s+= "hard"/mu.test(light) && light.includes('profile = "minimal"'))
  setup.fs.write(configFile, light)
  setup.clock.advance(11_000)
  await setup.runtime.preExecute(push, async () => ({ kind: 'allow' }))
  assert.deepEqual(guardCalls(), ['push-guard'])
  // An override can make it hard for the kit (the host does not apply overrides): called again.
  setup.fs.write(configFile, `${light}\n[[overrides]]\npath = "gates.integration"\nfrom = "off"\nto = "hard"\nreason = "release branch"\n`)
  setup.clock.advance(11_000)
  await setup.runtime.preExecute(push, async () => ({ kind: 'allow' }))
  assert.deepEqual(guardCalls(), ['push-guard', 'push-guard'])
  // The approval guard still judges what its own rule could deny, on any repo.
  await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'python aidlc/cli review approve --task 41 --gate design' }, agent }, async () => ({ kind: 'allow' }))
  assert.deepEqual(guardCalls(), ['push-guard', 'push-guard', 'guard'])
})

test('apply_patch: one guard verdict per path, any deny denies the call', async () => {
  const setup = await setupHost({
    answer: (ws, call) => call.kind === 'guard' && call.payload.includes('reviews') ? { ...ok('guard', '', undefined, 2), stderr: 'no review writes' } : generalAnswer(ws, call),
  })
  const agent = await activeAgent(setup)
  const input = '*** Begin Patch\n*** Update File: aidlc/reviews/review-41-implementation.md\n@@\n-a\n+b\n*** Add File: src/x.ts\n+x\n*** End Patch'
  const result = await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input }, agent }, async () => ({ kind: 'allow' })) as { kind: string }
  assert.equal(result.kind, 'deny')
  const guardCalls = setup.runner.calls.filter(c => c.call.kind === 'guard')
  assert.equal(guardCalls.length, 1, 'the src/ path is prefiltered, the review path judged')
})

test('a hung kit never blocks: activation, turn events, status and the first body answer without it', async () => {
  const hang = new Promise<KitOutcome>(() => undefined)
  const setup = await setupHost({ answer: () => hang })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const started = Date.now()
  assert.equal((await setup.runtime.activate(agent, true)).kind, 'success')
  setup.fake.commit(agent.session, { type: 'turn/start', data: {} })
  setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
  const status = await runCommand('status', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(status.kind, 'success')
  const body = await bodyOf(setup, agent)
  assert.ok(Date.now() - started < 2_000)
  assert.ok(body.tasks !== null && body.tasks.length > 0, 'tier 1 data is there')
  assert.equal(body.kit.as_of, null)
  assert.equal(body.health.check.result, 'never')
  // A call that cannot match goes ahead without waiting on the kit.
  assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'npm test' }, agent }, async () => ({ kind: 'allow' })), { kind: 'allow' })
})

test('missing Python: problem card, kit not ok, tier 1 data stays', async () => {
  const setup = await setupHost()
  setup.python.result = { ok: false, reason: { code: 'python-missing', message: 'Python 3.11 or newer was not found. Gate checks and approvals are off until it is installed.' }, tried: [] }
  const agent = await activeAgent(setup)
  await flush()
  const body = await bodyOf(setup, agent)
  assert.equal(body.kit.ok, false)
  assert.equal(body.kit.python, null)
  assert.equal(body.now?.kind, 'problem')
  assert.equal(body.now?.title, 'Python 3.11 or newer was not found')
  assert.deepEqual(body.now?.actions.map(a => a.id), ['retry-kit', 'show-kit'])
  assert.ok(body.tasks !== null && body.tasks.length > 0)
  setup.python.result = { ...PYTHON }
})

test('broken kit: not found, a crash, and a timeout each give the problem card; agents and tasks stay', async () => {
  const missing = await setupHost({ deps: { locate: () => ({ ok: false, source: 'setting', reason: { code: 'kit-missing', message: 'No AIDLC kit at C:/nowhere.' }, tried: [] }) } })
  const a = await activeAgent(missing)
  const notFound = await bodyOf(missing, a)
  assert.equal(notFound.now?.title, 'The AIDLC kit was not found')
  assert.equal(notFound.kit.ok, false)

  const crash = await setupHost({ answer: (ws, call) => call.kind === 'status' ? failed('status', 'kit-exit', 'aidlc status exited 1: Traceback') : generalAnswer(ws, call) })
  const b = await activeAgent(crash)
  await flush()
  const crashed = await bodyOf(crash, b)
  assert.equal(crashed.now?.title, 'The AIDLC kit stopped responding')
  assert.match(crashed.now?.detail ?? '', /aidlc status failed/u)
  assert.match(crashed.now?.detail ?? '', /Guards are failing open/u)
  assert.ok(crashed.tasks !== null && crashed.tasks.length > 0)

  const slow = await setupHost({ answer: (ws, call) => call.kind === 'status' ? failed('status', 'kit-timeout', 'timed out') : generalAnswer(ws, call) })
  const c = await activeAgent(slow)
  await flush()
  const timedOut = await bodyOf(slow, c)
  assert.equal(timedOut.now?.title, 'The AIDLC kit stopped responding')
  assert.match(timedOut.now?.detail ?? '', /aidlc status timed out after 30 s/u)
  // The card does not move between rebuilds (no tick churn).
  slow.clock.advance(5_000)
  slow.runtime.rebuild(c.session)
  assert.equal(slow.runtime.body(c.session)!.now?.at, timedOut.now?.at)
})

test('a records service that refuses never throws into the session; the failure shows in Health', async () => {
  const setup = await setupHost({ refuseRecords: true })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const result = await setup.runtime.activate(agent, true)
  assert.equal(result.kind, 'error')
  assert.equal(setup.runtime.counters.recordErrors, 1)
  const body = await bodyOf(setup, agent)
  assert.ok(body.health.errors.some(e => e.code === 'record'))
})

test('state route: on/off, kit and the host counters', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const state = await setup.fake.get('/api/aidlc/state', { session: agent.id })
  assert.equal(state.status, 200)
  const json = state.json as { ok: boolean; active: boolean; epoch: string; counters: Record<string, number> & { extra: Record<string, number> }; kit: { ok: boolean } }
  assert.equal(json.ok, true)
  assert.equal(json.active, true)
  assert.equal(json.epoch, 'epoch-1')
  assert.equal(typeof json.counters.ticks, 'number')
  assert.equal(json.counters.reminderInjections, 0)
  // Only the measured D.2 numbers (requests A23 item 3) until a wave 8 package counts its own.
  assert.deepEqual(Object.keys(json.counters.extra).sort(), [...MEASURED].sort())
  // Wave 8 counts its own D.2 numbers on the host counters; the state route serves them.
  setup.runtime.counters.reminderInjections += 2
  setup.runtime.counters.extra.campaignWaves = 1
  const again = (await setup.fake.get('/api/aidlc/state', { session: agent.id })).json as typeof json
  assert.equal(again.counters.reminderInjections, 2)
  assert.equal(again.counters.extra.campaignWaves, 1)
  assert.deepEqual(Object.keys(again.counters.extra).sort(), ['campaignWaves', ...MEASURED].sort())
  assert.equal(json.kit.ok, true)
  const kit = await setup.fake.get('/api/aidlc/kit')
  assert.deepEqual((kit.json as { ok: boolean; version: string }).version, '0.2.0', 'the bare kit version')
})

test('the detection record writes the campaign card; a general detection writes none', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const at = '2026-11-13T14:00:00.000Z'
  setup.runtime.append(agent.session, 'plugin:aidlc/detect', { kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: 48_210, files: 312, score: 0.9, signals: ['names two languages'], reversible: true, at, stopped: false })
  assert.ok(agent.notices.some(n => n.text === 'Translation campaign detected: C++ to Rust, 48,210 lines in 312 files. Nothing in the source changes until you approve the design.'))
  const count = agent.notices.length
  setup.runtime.append(agent.session, 'plugin:aidlc/detect', { kind: 'general', pair: null, lines: 0, files: 0, score: 0.8, signals: [], reversible: true, at, stopped: false })
  assert.equal(agent.notices.length, count)
})

const PYTHON_MISSING = { ok: false as const, reason: { code: 'python-missing', message: 'Python 3.11 or newer was not found. Gate checks and approvals are off until it is installed.' }, tried: [] }

test('a child is a subagent session (B19): a fork with a parent but no subagent origin is its own session', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const fork = setup.fake.makeAgent('f1', { parentSession: root.id })
  const child = setup.fake.makeAgent('c1', { parentSession: root.id, origin: 'subagent' })
  const orphan = setup.fake.makeAgent('c2', { origin: 'subagent' })
  assert.equal(setup.runtime.isChild(fork.session), false)
  assert.equal(setup.runtime.isChild(child.session), true)
  assert.equal(setup.runtime.isChild(orphan.session), false)
  await setup.runtime.agentCreated(fork, 'fork')
  await setup.runtime.agentCreated(child, 'subagent')
  assert.equal(setup.runtime.governing(fork.session), undefined)
  assert.equal(fork.tools.size, 0, 'a fork is not governed by the session it came from')
  assert.equal(setup.runtime.governing(child.session)?.id, root.id)
  assert.ok(child.tools.has('aidlc_status'))
})

test('Retry the kit resets the circuit, the Python probe, the kit lookup and the problem time; the card clears', async () => {
  let lookups = 0
  const setup = await setupHost({ deps: { locate: () => { lookups += 1; return KIT } } })
  setup.python.result = PYTHON_MISSING
  const agent = await activeAgent(setup)
  await flush()
  const root = setup.runtime.rootOf(agent.session)
  assert.equal(setup.runtime.body(agent.session)!.now?.kind, 'problem')
  // Python was installed meanwhile: without Retry the cached probe keeps the card.
  setup.python.result = { ...PYTHON }
  setup.runtime.rebuild(agent.session)
  assert.equal(setup.runtime.body(agent.session)!.now?.kind, 'problem')
  const calls = setup.runner.calls.length
  const before = lookups
  await setup.runtime.retryKit(root)
  await flush()
  assert.ok(setup.runner.retried >= 1, 'the circuit is closed')
  assert.equal(setup.python.resets, 1, 'the Python probe is reset')
  assert.ok(lookups > before, 'the kit lookup is read again')
  const after = setup.runner.calls.slice(calls).map(c => c.call.kind === 'check' ? `check:${c.call.gate ?? 'all'}` : c.call.kind)
  assert.ok(after.includes('status') && after.includes('resume') && after.includes('check:all'), after.join(','))
  const body = setup.runtime.body(agent.session)!
  assert.notEqual(body.now?.kind, 'problem')
  assert.equal(body.kit.ok, true)
  assert.equal(body.kit.python, PYTHON.version)
})

test('a changed Python setting is probed again; a problem that left and came back has a new time', async () => {
  const setup = await setupHost()
  setup.python.result = PYTHON_MISSING
  const agent = await activeAgent(setup)
  await flush()
  const first = setup.runtime.body(agent.session)!.now
  assert.equal(first?.kind, 'problem')
  setup.python.result = { ...PYTHON }
  setup.settings.python = 'C:/Python312/python.exe'
  setup.runtime.rebuild(agent.session)
  await flush()
  assert.ok(setup.python.settings.includes(pythonSetting(setup.settings)), 'the new setting was probed')
  assert.notEqual(setup.runtime.body(agent.session)!.now?.kind, 'problem', 'the card left once Python was found')
  // Later the setting points at nothing: the card is back with the time it came back.
  setup.clock.advance(60_000)
  setup.python.result = PYTHON_MISSING
  setup.settings.python = 'C:/nowhere/python.exe'
  setup.runtime.rebuild(agent.session)
  await flush()
  const again = setup.runtime.body(agent.session)!.now
  assert.equal(again?.kind, 'problem')
  assert.ok(again!.at > first!.at, `${again!.at} > ${first!.at}`)
})

test('a root switched on or off re-syncs its live children; the plugin switch applies at the next turn edge', async () => {
  const setup = await setupHost()
  const root = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(root, 'new')
  const child = setup.fake.makeAgent('c1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(child, 'subagent')
  const grandchild = setup.fake.makeAgent('c2', { parentSession: 'c1', origin: 'subagent' })
  await setup.runtime.agentCreated(grandchild, 'subagent')
  assert.equal(child.tools.size, 0)
  assert.equal((await setup.runtime.activate(root, true)).kind, 'success')
  await flush()
  assert.ok(child.tools.has('aidlc_status') && grandchild.tools.has('aidlc_check'), 'children already live get the tools at /aidlc on')
  await setup.runtime.activate(root, false)
  assert.equal(child.tools.size + grandchild.tools.size, 0, 'and lose them at /aidlc off')

  // The plugin switched off on the Plugins page (a volatile setting, no record) with no run open.
  await setup.runtime.activate(root, true)
  await flush()
  setup.settings.enabled = false
  const ticks = (): number => setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick').length
  const before = ticks()
  setup.clock.advance(2_000)
  setup.fs.write(`${ROOT}/aidlc/task-tracker.md`, `${generalWorkspace()['aidlc/task-tracker.md']!}\nchanged\n`)
  await setup.runtime.refresh(root.session)
  setup.clock.advance(2_000)
  await flush()
  assert.equal(ticks(), before, 'no tick once the switch is off, even before a turn edge')
  setup.fake.commit(root.session, { type: 'turn/start', data: {} })
  assert.equal(setup.runtime.governed.has('s1'), false)
  assert.equal(root.tools.size + child.tools.size + grandchild.tools.size, 0)
  setup.settings.enabled = true
  setup.fake.commit(root.session, { type: 'turn/end', data: {} })
  await flush()
  assert.equal(setup.runtime.governed.has('s1'), true)
  assert.ok(root.tools.has('aidlc_status') && child.tools.has('aidlc_status') && grandchild.tools.has('aidlc_status'))
})

test('activity: agents count everyone the run has seen; tokens take the largest provider total', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const tag = (agentId: string) => ({ agentId, role: 'tester', display: 'Tester', glyph: 'test' as const, station: 'task:41', gate: 'validation' as const, attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  setup.runtime.append(agent.session, 'plugin:aidlc/agent', { op: 'tag', agentId: 'c1', tag: tag('c1') })
  setup.runtime.append(agent.session, 'plugin:aidlc/agent', { op: 'tag', agentId: 'c2', tag: tag('c2') })
  setup.runtime.append(agent.session, 'plugin:aidlc/agent', { op: 'end', agentId: 'c1', outcome: 'done' })
  setup.runtime.registries.registerNowProvider(() => ({ activity: { tokens: 12_345 } }))
  setup.runtime.registries.registerNowProvider(() => ({ activity: { tokens: 99 } }))
  await flush()
  assert.equal(liveOf(setup, agent).team.live.length, 1, 'one agent has left')
  const body = (await snapshot(setup, agent)).full!
  assert.equal(body.health.activity.agents, 2)
  assert.equal(body.health.activity.tokens, 12_345)
})

test('a guard rule or write-scope provider that throws is a fail-open: counted, shown at once, warned once', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.runtime.registries.registerGuardRule(() => { throw new Error('rule broke') })
  setup.runtime.registries.registerWriteScope({ id: 'roles', check: () => { throw new Error('scope broke') } })
  const next = async () => ({ kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'src/a.ts' }, agent }, next), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'npm test' }, agent }, next), { kind: 'allow' })
  await flush()
  assert.equal(setup.runtime.body(agent.session)!.health.guards.failOpen, 3, 'write: rule and scope; shell: rule')
  assert.equal(setup.runtime.counters.guardFailOpen, 3)
  assert.equal(agent.notices.filter(n => n.text.startsWith('AIDLC warning')).length, 2, 'one warning per kind')
  assert.ok(setup.fake.warnings.includes('aidlc: a guard rule failed: Error: rule broke'))
  assert.ok(setup.fake.warnings.includes('aidlc: write scope roles failed: Error: scope broke'))
  assert.ok(setup.fake.warnings.every(w => !w.startsWith('aidlc: aidlc:')), 'one log prefix')
  // A deny from another rule still wins, and a denied call is no fail-open.
  setup.runtime.registries.registerGuardRule(call => call.text.includes('deploy') ? { deny: 'No deploys from an agent.' } : undefined)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'deploy now' }, agent }, next), { kind: 'deny', reason: 'No deploys from an agent.' })
  assert.equal(setup.runtime.counters.guardFailOpen, 3)
})

test('guards: writes into a configured review folder with another name reach the kit', async () => {
  const files = generalWorkspace()
  files['aidlc/aidlc.config.toml'] = files['aidlc/aidlc.config.toml']!.replace('[paths]\n', '[paths]\nreviews = "records/approvals/"\n')
  const setup = await setupHost({ files })
  const agent = await activeAgent(setup)
  const next = async () => ({ kind: 'allow' })
  const spawns = setup.runtime.counters.guardSpawns
  await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'records/approvals/review-4-design.md' }, agent }, next)
  assert.equal(setup.runtime.counters.guardSpawns, spawns + 1)
  await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'records/notes.md' }, agent }, next)
  assert.equal(setup.runtime.counters.guardSpawns, spawns + 1, 'a write beside it is prefiltered')
})

test('the configured review folder is used as the kit reads it: as given, not trimmed; empty means the default', async () => {
  const withReviews = (line: string | null): Record<string, string> => {
    const files = generalWorkspace()
    if (line !== null) files['aidlc/aidlc.config.toml'] = files['aidlc/aidlc.config.toml']!.replace('[paths]\n', `[paths]\n${line}\n`)
    return files
  }
  const root = resolve(ROOT)
  const padded = await setupHost({ files: withReviews('reviews = " records/approvals/ "') })
  assert.deepEqual(await padded.runtime.reviewsDirs(ROOT), [resolve(root, ' records/approvals/ ')], 'blanks kept, as the kit keeps them')
  const empty = await setupHost({ files: withReviews('reviews = ""') })
  assert.deepEqual(await empty.runtime.reviewsDirs(ROOT), [resolve(root, 'aidlc/reviews')], 'an empty value falls back to the default')
  const none = await setupHost({ files: withReviews(null) })
  assert.deepEqual(await none.runtime.reviewsDirs(ROOT), [resolve(root, 'aidlc/reviews')])
  for (const setup of [padded, empty, none]) setup.runtime.dispose()
})

test('sessions with a running run open only after the wave 8 entries applied, so their agentCreated hooks see them', async () => {
  const at = Date.parse('2026-11-13T00:00:00.000Z')
  const stored = (id: string): EventLike[] => [
    { type: 'plugin:aidlc/activate', data: activationRecord(true, 'user'), ignorable: true, time: at },
    { type: 'plugin:aidlc/run', data: { id: `run-${id}`, kind: 'general', state: 'running', phase: null, goal: null, note: null }, ignorable: true, time: at + 1000 },
  ]
  let setup: HostSetup | null = null
  const resolved: string[] = []
  const controller = {
    list: async () => ({ items: [{ sessionId: 'r1', updatedAt: 2 }, { sessionId: 'r2', updatedAt: 1 }] }),
    inspect: async (id: string) => ({ meta: {}, events: stored(id) }),
    // What Cortex does: the session's agent is created and `agent/created` reaches the host.
    resolveAgent: async (id: string) => {
      resolved.push(id)
      const agent = setup!.fake.makeAgent(id)
      for (const event of stored(id)) { agent.session.seq += 1; agent.session.events.push({ ...event, seq: agent.session.seq }) }
      await setup!.runtime.agentCreated(agent, 'resume')
      return { agent }
    },
  }
  setup = await setupHost({ deps: { sessions: controller } })
  assert.equal(setup.runtime.openOutcome, null, 'nothing is opened before the entries start')
  const seen: string[] = []
  let gate: () => void = () => undefined
  const entries: EntryModule[] = [
    // A loop entry that awaits before it registers its hook (A11's apply is async).
    { apply: async (_ctx, registries) => { await new Promise<void>(release => { gate = release }); registries.onAgentCreated(agent => { seen.push(agent.id) }) } },
    { apply: () => { throw new Error('a broken entry') } },
    { apply: () => undefined },
  ]
  const started = setup.runtime.startEntries({}, entries)
  await flush()
  assert.deepEqual(resolved, [], 'the opener waits for every entry')
  assert.equal(setup.runtime.openOutcome, null)
  gate()
  await started
  await setup.runtime.openingSettled()
  await flush()
  assert.deepEqual(resolved, ['r1', 'r2'], 'newest first')
  assert.deepEqual(seen, ['r1', 'r2'], 'the entries see the opened agents')
  assert.deepEqual(setup.runtime.openOutcome, { kind: 'opened', ids: ['r1', 'r2'], failed: [], inspected: 2 })
  assert.ok(setup.fake.warnings.some(w => w.includes('a wave 8 entry failed to start')), 'a broken entry is logged and does not stop the others')
  // A child that starts again does not reopen.
  await setup.runtime.startEntries({}, [])
  await setup.runtime.openingSettled()
  assert.deepEqual(resolved, ['r1', 'r2'])
  setup.runtime.dispose()
})

test('agentCreated hooks of the entries see every agent exactly once: live before the start, created while an entry awaits, and again after a child restart', async () => {
  const setup = await setupHost()
  // Live when the plugin starts: index.ts hands it over synchronously, before any entry applied.
  const live = setup.fake.makeAgent('live')
  await setup.runtime.agentCreated(live, 'plugin-start')
  assert.ok(live.sections.some(section => section.name === 'aidlc:guide'), 'the guide is installed at once')
  const first: string[] = []
  const stay: string[] = []
  let gate: () => void = () => undefined
  let releaseFirst: () => unknown = () => undefined
  const started = setup.runtime.startEntries({}, [
    // A11-like: awaits before it registers its hook.
    { apply: async (_ctx, registries) => {
      await new Promise<void>(release => { gate = release })
      releaseFirst = registries.onAgentCreated((agent, info) => { first.push(`${agent.id}:${String(info.source)}`) })
    } },
    // A hook that a child restart leaves in place (it must see nothing twice).
    { apply: (_ctx, registries) => { registries.onAgentCreated((agent, info) => { stay.push(`${agent.id}:${String(info.source)}`) }) } },
  ])
  await flush()
  // Created by Cortex while the first entry is still awaiting.
  const mid = setup.fake.makeAgent('mid')
  await setup.runtime.agentCreated(mid, 'new')
  assert.ok(mid.sections.some(section => section.name === 'aidlc:guide'), 'guide and sync are not deferred')
  assert.deepEqual(first, [])
  assert.deepEqual(stay, [], 'no early, partial emission')
  gate()
  await started
  await flush()
  assert.deepEqual(first, ['live:plugin-start', 'mid:new'], 'both reach the hook registered after the await, once')
  assert.deepEqual(stay, ['live:plugin-start', 'mid:new'])
  // Agents opened later emit normally.
  const after = setup.fake.makeAgent('after')
  await setup.runtime.agentCreated(after, 'new')
  assert.deepEqual(first, ['live:plugin-start', 'mid:new', 'after:new'])
  assert.deepEqual(stay, ['live:plugin-start', 'mid:new', 'after:new'])

  // The WAVE8 child restarts (a service reloaded): its old hook goes, the entry registers again.
  releaseFirst()
  const second: string[] = []
  let gate2: () => void = () => undefined
  const restarted = setup.runtime.startEntries({}, [
    { apply: async (_ctx, registries) => {
      await new Promise<void>(release => { gate2 = release })
      registries.onAgentCreated((agent, info) => { second.push(`${agent.id}:${String(info.source)}`) })
    } },
  ])
  await flush()
  const during = setup.fake.makeAgent('during')
  await setup.runtime.agentCreated(during, 'resume')
  assert.deepEqual(stay, ['live:plugin-start', 'mid:new', 'after:new'], 'deferred while the child restarts')
  gate2()
  await restarted
  await flush()
  assert.deepEqual(second, ['live:plugin-start', 'mid:plugin-start', 'after:plugin-start', 'during:resume'], 'the new hook learns every live agent once')
  assert.deepEqual(stay, ['live:plugin-start', 'mid:new', 'after:new', 'during:resume'], 'the hook that stayed sees only the agent it missed')
  assert.deepEqual(first, ['live:plugin-start', 'mid:new', 'after:new'], 'a released hook is not called')
  setup.runtime.dispose()
})

test('R3-02: an agent created while the run child is down is deferred and reaches the hooks once, with its own source', async () => {
  const setup = await setupHost()
  const stops: (() => void)[] = []
  const child = { effect: (make: () => () => void) => { stops.push(make()) } }
  const stay: string[] = []
  await setup.runtime.startEntries(child, [{ apply: (_ctx, registries) => { registries.onAgentCreated((agent, info) => { stay.push(`${agent.id}:${String(info.source)}`) }) } }])
  assert.equal(setup.runtime.hostFacts().entries, true)
  // A service the child injects goes away: the child stops.
  assert.equal(stops.length, 1)
  stops[0]!()
  assert.equal(setup.runtime.hostFacts().entries, false)
  const fork = setup.fake.makeAgent('fork')
  await setup.runtime.agentCreated(fork, 'resume')
  assert.ok(fork.sections.some(section => section.name === 'aidlc:guide'), 'the guide is not deferred')
  assert.deepEqual(stay, [], 'deferred while the child is down')
  const second: string[] = []
  await setup.runtime.startEntries({}, [{ apply: (_ctx, registries) => { registries.onAgentCreated((agent, info) => { second.push(`${agent.id}:${String(info.source)}`) }) } }])
  await flush()
  assert.deepEqual(second, ['fork:resume'], 'the new hook sees it as a resume, never as plugin-start')
  assert.deepEqual(stay, ['fork:resume'], 'once')
  setup.runtime.dispose()
})

test('lazy routes refuse what a linked folder leads out of the workspace or out of the allowed folders', async () => {
  const root = resolve(ROOT)
  const links: [string, string][] = [
    [resolve(root, 'docs'), resolve('/elsewhere/docs')],
    [resolve(root, 'aidlc/plans'), resolve(root, 'src')],
    [resolve(root, 'aidlc/tasks'), resolve('/elsewhere/tasks')],
  ]
  const realpath = (path: string): string | null => {
    for (const [link, target] of links) if (path === link || path.startsWith(`${link}${sep}`)) return `${target}${path.slice(link.length)}`
    return path
  }
  const setup = await setupHost({ deps: { realpath } })
  const agent = await activeAgent(setup)
  assert.equal((await setup.fake.get('/api/aidlc/doc', { session: agent.id, path: 'aidlc/task-tracker.md' })).status, 200)
  assert.equal((await setup.fake.get('/api/aidlc/doc', { session: agent.id, path: 'docs/requirements/billing.md' })).status, 403, 'docs/ leads out of the workspace')
  assert.equal((await setup.fake.get('/api/aidlc/doc', { session: agent.id, path: 'aidlc/plans/plan-export-v2.md' })).status, 403, 'aidlc/plans leads into src/')
  const task = (await setup.fake.get('/api/aidlc/task', { session: agent.id, id: 43 })).json as TaskDetail
  assert.deepEqual(task.acceptance, [], 'a task file behind a link is not read')
  assert.equal(task.overview, null)
  const req = (await setup.fake.get('/api/aidlc/requirement', { session: agent.id, id: 'REQ-005' })).json as RequirementDetail
  assert.equal(req.text, '', 'a requirement file behind a link is not read')
})

test('a governed session that moves to another root leaves the old hub and joins the new one', async () => {
  // The new root is set up too, so it gets its kit status call.
  const other = resolve('/work/other')
  const setup = await setupHost({ deps: { installed: path => isRoot(path) || resolve(path) === other } })
  const agent = await activeAgent(setup)
  const first = setup.runtime.rootOf(agent.session)
  assert.ok(setup.runtime.hubs.get(first)?.sessions.has(agent.id))
  ;(setup.fake.ctx as unknown as { workingDirectory: unknown }).workingDirectory = { get: () => other }
  await setup.runtime.refresh(agent.session)
  await flush()
  assert.equal(setup.runtime.rootOf(agent.session), other)
  assert.equal(setup.runtime.hubs.has(first), false, 'the old hub is released once empty')
  assert.ok(setup.runtime.hubs.get(other)?.sessions.has(agent.id), 'the new root has the session')
  assert.equal(setup.runtime.publishers.get(agent.id)?.root, other)
  assert.ok(setup.runner.calls.some(c => c.call.kind === 'status' && resolve(c.workspace) === other), 'the new root gets its kit queue')
})

test("a governed session that moves to a root that is not set up still moves, and that root gets no kit call", async () => {
  const other = resolve('/work/other')
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const first = setup.runtime.rootOf(agent.session)
  assert.ok(setup.runtime.hubs.get(first)?.sessions.has(agent.id))
  ;(setup.fake.ctx as unknown as { workingDirectory: unknown }).workingDirectory = { get: () => other }
  await setup.runtime.refresh(agent.session)
  await flush()
  // Let any status spacing and the quiet check drain run out.
  setup.clock.advance(60_000)
  await flush(20)
  assert.equal(setup.runtime.rootOf(agent.session), other)
  assert.equal(setup.runtime.hubs.has(first), false, 'the old hub is released once empty')
  const hub = setup.runtime.hubs.get(other)
  assert.ok(hub?.sessions.has(agent.id), 'the new root has the session')
  assert.equal(setup.runtime.publishers.get(agent.id)?.root, other)
  const kitCalls = setup.runner.calls.filter(c => resolve(c.workspace) === other && (c.call.kind === 'status' || c.call.kind === 'resume' || c.call.kind === 'check'))
  assert.deepEqual(kitCalls.map(c => c.call.kind), [], 'no status, resume or check on a root that is not set up')
  assert.ok(hub!.scheduler.counts.skippedNotSetUp > 0, 'the new queue skipped its kit calls')
})

test('the /aidlc command is registered again when the verbs change, so its hint lists them', async () => {
  const setup = await setupHost()
  const registered: string[] = []
  let released = 0
  const command = new CommandRegistration(hint => { registered.push(hint); return () => { released += 1 } }, () => commandHint(setup.runtime.registries), setup.runtime.logger)
  command.refresh()
  const stop = setup.runtime.onVerbsChanged(() => command.refresh())
  assert.equal(registered.length, 1)
  assert.ok(!registered[0]!.includes('resume'))
  const handler = () => ({ kind: 'success' as const, text: '' })
  const dropResume = setup.runtime.registries.registerVerb({ verb: 'resume', handler })
  setup.runtime.registries.registerVerb({ verb: 'campaign on', hint: 'campaign on|off', handler })
  assert.equal(registered.length, 3)
  assert.equal(released, 2, 'the old registration is released first')
  assert.match(command.current!, /resume/u)
  assert.match(command.current!, /campaign on\|off/u)
  dropResume()
  assert.ok(!command.current!.includes('resume'))
  command.refresh()
  assert.equal(registered.length, 4, 'an unchanged hint is not registered again')
  stop()
  command.dispose()
  assert.equal(released, 4)
})

// ---- D.2 measured counters and campaign results (requests A23 item 3, A13 item 8) -----------------

type Extra = Record<string, number>
const extraOf = async (setup: HostSetup, session: string): Promise<Extra> =>
  ((await setup.fake.get('/api/aidlc/state', { session })).json as { counters: { extra: Extra } }).counters.extra

test('workspace key: one folder spelled two ways is one workspace where the file system folds case', () => {
  assert.equal(workspaceKey('C:\\Work\\Invoices\\', 'win32'), workspaceKey('c:/work/invoices', 'win32'))
  assert.equal(workspaceKey('/Users/Me/Repo/', 'darwin'), workspaceKey('/users/me/repo', 'darwin'))
  assert.notEqual(workspaceKey('/srv/Repo', 'linux'), workspaceKey('/srv/repo', 'linux'))
  assert.ok(!workspaceKey('C:\\Work\\Invoices\\', 'win32').includes('\\'))
})

test('state route: one watcher set and one kit queue for two sessions on one workspace', async () => {
  let watches = 0
  const setup = await setupHost({ deps: { watchFn: () => { watches += 1; return { close: () => {} } } } })
  const first = await activeAgent(setup, 's1')
  const second = await activeAgent(setup, 's2')
  await flush()
  assert.ok(watches >= 1, 'the watcher set is armed')
  for (const agent of [first, second]) {
    const extra = await extraOf(setup, agent.id)
    assert.deepEqual([extra.watchers, extra.kitQueues, extra.workspaces], [1, 1, 1])
  }
  await setup.runtime.activate(second, false)
  await setup.runtime.activate(first, false)
  await flush()
  const off = await extraOf(setup, first.id)
  assert.deepEqual([off.watchers, off.kitQueues, off.workspaces], [0, 0, 0], 'the last session to leave closes the hub')
})

test('state route: patch sizes and fetch times, a fetch from memory apart from one that built the body', async () => {
  let t = 0
  let step = 1.5
  const setup = await setupHost({ deps: { perfNow: () => (t += step) } })
  const agent = await activeAgent(setup)
  const zero = await extraOf(setup, agent.id)
  assert.deepEqual([zero.patchBytesMedian, zero.patchBytesTotal, zero.fetchMsMax, zero.fetchBuildMsMax], [0, 0, 0, 0])
  const first = await snapshot(setup, agent)
  assert.ok(first.full !== null)
  // A change the builder sees (task 44 starts), so the refresh gives a patch.
  const spec = TASK_SPECS.find(s => s.id === 44)!
  setup.fs.write(`${ROOT}/${taskPath(spec)}`, generalWorkspace()[taskPath(spec)]!.replace('## Status:\npending', '## Status:\nin_progress (2026-11-13)'))
  await setup.runtime.refresh(agent.session)
  const next = await snapshot(setup, agent, first.rev)
  assert.ok(next.patches.length >= 1)
  const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8')
  const measured = await extraOf(setup, agent.id)
  assert.equal(measured.patchBytesMedian, bytes)
  assert.equal(measured.patchBytesMax, bytes)
  assert.equal(measured.patchBytesTotal, bytes)
  assert.equal(measured.fetchMsMax, 1.5, 'both fetches answered from memory')
  assert.equal(measured.fetchMsMedian, 1.5)
  assert.equal(measured.fetchBuildMsMax, 0)
  // A session that is not using AIDLC: its first paint re-reads the files (a build, counted apart).
  step = 7
  const other = setup.fake.makeAgent('s9')
  await setup.runtime.agentCreated(other, 'new')
  await snapshot(setup, other)
  const after = await extraOf(setup, agent.id)
  assert.equal(after.fetchBuildMsMax, 7)
  assert.equal(after.fetchMsMax, 1.5)
})

test('a campaign the session runs adds its JUnit files to the validation check; none once it is cancelled', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const checks = (): { gate: string; results: string | null }[] => setup.runner.calls.flatMap(c => c.call.kind === 'check' ? [{ gate: c.call.gate ?? 'all', results: c.call.results ?? null }] : [])
  assert.equal((await runCommand('check G-VAL', agent, setup.runtime.commandOps(), setup.runtime.registries)).kind, 'success')
  assert.deepEqual(checks().at(-1), { gate: 'validation', results: null }, 'no campaign: the kit reads its own setting')

  let block: ReturnType<typeof campaignBlock> | null = campaignBlock()
  setup.runtime.registries.registerNowProvider(input => input.session.id === agent.session.id ? { campaign: block } : null)
  await flush()
  await snapshot(setup, agent)
  const checked = await runCommand('check G-VAL', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(checked.kind, 'success', checked.text)
  assert.deepEqual(checks().at(-1), { gate: 'validation', results: `.cortex/aidlc/campaigns/${block.id}/junit/*.xml` })
  await runCommand('check G-IMP', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.deepEqual(checks().at(-1), { gate: 'implementation', results: null })
  assert.equal((await extraOf(setup, agent.id)).checkResults, 1)

  block = null
  await setup.runtime.refresh(agent.session)
  await runCommand('check G-VAL', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.deepEqual(checks().at(-1), { gate: 'validation', results: null })
})

// ---- transcript cards on a live agent (requests/A23.md item 27) --------------------------------

type Logged = { type: string; data: { text: string; summary: string }; intent: unknown }

/**
 * A Cortex-like agent: a status and a session log that refuses an append while another event is
 * being published, as `Session.append` does (the activation record is published when its card is asked for).
 */
function liveAgent(setup: HostSetup, id: string, status: 'idle' | 'running', refuse = false): { agent: ReturnType<HostSetup['fake']['makeAgent']>; logged: Logged[] } {
  const agent = setup.fake.makeAgent(id)
  const logged: Logged[] = []
  let publishing = 0
  const commit = setup.fake.commit.bind(setup.fake)
  setup.fake.commit = (session, event) => {
    publishing += 1
    try { commit(session, event) } finally { publishing -= 1 }
  }
  Object.assign(agent, { status })
  Object.assign(agent.session, {
    append(type: string, data: { text: string; summary: string }, intent: unknown) {
      if (refuse) throw new Error('session closed')
      if (publishing > 0) throw new Error('session append cannot reenter while another append is being published')
      logged.push({ type, data, intent })
      setup.fake.commit(agent.session, { type, data })
    },
  })
  return { agent, logged }
}

test('cards: an idle agent gets the card in its session log at once (no inbox, no wake); in a turn it is injected', async () => {
  const setup = await setupHost()
  const idle = liveAgent(setup, 's1', 'idle')
  await setup.runtime.agentCreated(idle.agent, 'new')
  const cards = setup.runtime.counters.cards
  setup.runtime.card(idle.agent.session, 'AIDLC settings changed: Validation off.', 'AIDLC settings changed')
  assert.deepEqual(idle.logged, [{ type: 'user/message', data: { text: 'AIDLC settings changed: Validation off.', summary: 'AIDLC settings changed' }, intent: { surfaceOp: 'append' } }])
  assert.equal(idle.agent.notices.length, 0, 'not spliced into the inbox')
  assert.equal(setup.runtime.counters.cards, cards + 1)
  assert.ok(idle.agent.session.events.some(e => e.type === 'user/message'), 'committed to the session log')
  assert.ok(!idle.agent.session.events.some(e => e.type === 'turn/start'), 'no turn started')

  Object.assign(idle.agent, { status: 'running' })
  setup.runtime.card(idle.agent.session, 'AIDLC run paused.', 'AIDLC run paused')
  assert.equal(idle.logged.length, 1, 'in a turn nothing is appended directly')
  assert.deepEqual(idle.agent.notices, [{ text: 'AIDLC run paused.', summary: 'AIDLC run paused' }])
  assert.equal(setup.runtime.counters.cards, cards + 2)
})

test('cards: the activation card asked for while its record is published is logged once right after it', async () => {
  const setup = await setupHost()
  const live = liveAgent(setup, 's1', 'idle')
  await setup.runtime.agentCreated(live.agent, 'new')
  const on = await runCommand('on', live.agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(on.kind, 'success', on.text)
  await flush()
  const activation = live.logged.filter(e => e.data.text.startsWith('AIDLC is on for this session.'))
  assert.equal(activation.length, 1)
  assert.equal(activation[0]!.type, 'user/message')
  assert.equal(live.agent.notices.length, 0)
  assert.ok(!setup.fake.warnings.some(w => w.includes('could not write')), setup.fake.warnings.join('\n'))
  const record = live.agent.session.events.findIndex(e => e.type === 'plugin:aidlc/activate')
  const card = live.agent.session.events.findIndex(e => e.type === 'user/message')
  assert.ok(record >= 0 && card > record, 'the card follows its record')
})

test('cards: a log that refuses the card twice gives one warning and no count', async () => {
  const setup = await setupHost()
  const broken = liveAgent(setup, 's1', 'idle', true)
  await setup.runtime.agentCreated(broken.agent, 'new')
  const cards = setup.runtime.counters.cards
  setup.runtime.card(broken.agent.session, 'AIDLC set up.', 'AIDLC set up')
  await flush()
  assert.equal(setup.runtime.counters.cards, cards)
  assert.equal(broken.agent.notices.length, 0)
  assert.equal(setup.fake.warnings.filter(w => w.includes('could not write a transcript card') && w.includes('session closed')).length, 1)
})

test('writeNotice: an agent without a status or a log keeps inject', () => {
  const notices: unknown[] = []
  const agent = { id: 'a', session: { id: 'a', header: {} }, ctx: {}, inject: (m: unknown) => { notices.push(m) }, steer: () => { /* unused */ } }
  assert.equal(writeNotice(agent, { text: 'x' }), 'injected')
  assert.equal(writeNotice({ ...agent, status: 'idle' } as typeof agent, { text: 'y' }), 'injected', 'no session log: inject')
  assert.deepEqual(notices, [{ text: 'x' }, { text: 'y' }])
})

// ---- adversarial round 1 (S2-6, S2-7, S2-10, D.2 kit calls and patches, problem card times) ---------

const tickRevs = (setup: HostSetup): number[] => setup.fake.appended.filter(r => r.type === 'plugin:aidlc/tick').map(r => (r.data as { rev: number }).rev)

test('a disposed agent writes its pending tick, and a publisher made again starts above every revision of this host start (S2-6)', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  let tokens = 1
  setup.runtime.registries.registerNowProvider(() => ({ activity: { tokens } }))
  setup.clock.advance(2_000)
  await flush()
  tokens = 2
  setup.runtime.rebuild(agent.session)
  tokens = 3
  setup.runtime.rebuild(agent.session)
  const rev = setup.runtime.body(agent.session)!.rev
  assert.ok(tickRevs(setup).at(-1)! < rev, 'the newest change waits for its tick inside the second')
  // The agent leaves the registry before its session detaches: the tick is written then.
  setup.runtime.agentDisposed(agent)
  assert.equal(tickRevs(setup).at(-1), rev)
  assert.equal(liveOf(setup, agent).rev, rev)
  // The same session gets an agent again (a resume): its body goes on above that revision.
  const again = setup.fake.makeAgent('s1')
  Object.assign(again, { session: agent.session })
  await setup.runtime.agentCreated(again, 'resume')
  await flush()
  assert.ok(setup.runtime.body(agent.session)!.rev > rev)

  // A session not using AIDLC never ticks; its pane body still never reuses a revision.
  const other = setup.fake.makeAgent('s9')
  await setup.runtime.agentCreated(other, 'new')
  const first = await snapshot(setup, other)
  const spec = TASK_SPECS.find(s => s.id === 44)!
  setup.fs.write(`${ROOT}/${taskPath(spec)}`, generalWorkspace()[taskPath(spec)]!.replace('## Status:\npending', '## Status:\nin_progress (2026-11-13)'))
  await setup.runtime.refresh(other.session)
  const changed = setup.runtime.body(other.session)!.rev
  assert.ok(changed > first.rev)
  setup.runtime.agentDisposed(other)
  const back = setup.fake.makeAgent('s9')
  Object.assign(back, { session: other.session })
  await setup.runtime.agentCreated(back, 'resume')
  const reopened = await snapshot(setup, back)
  assert.ok(reopened.rev > changed, `${String(reopened.rev)} > ${String(changed)}: one (epoch, rev) names one body`)
})

test('two sessions on one folder spelled in another case share one hub, watcher set and kit queue (S2-7)', async () => {
  const setup = await setupHost({ deps: { watchFn: () => ({ close: () => { /* nothing */ } }) } })
  const upper = ROOT.toUpperCase()
  assert.notEqual(upper, ROOT)
  setup.fake.ctx.workingDirectory = { get: (session: { id: string }) => (session.id === 's2' ? upper : ROOT) }
  const first = await activeAgent(setup, 's1')
  await activeAgent(setup, 's2')
  await flush(20)
  if (process.platform === 'win32' || process.platform === 'darwin') {
    assert.equal(setup.runtime.hubs.size, 1)
    const hub = setup.runtime.hubs.get(upper)!
    assert.equal(hub, setup.runtime.hubs.get(ROOT))
    assert.deepEqual([...hub.sessions].sort(), ['s1', 's2'])
    assert.equal(hub.root, setup.runtime.rootOf(first.session), 'the first spelling')
    const extra = await extraOf(setup, 's2')
    assert.deepEqual([extra.watchers, extra.kitQueues, extra.workspaces], [1, 1, 1])
    // Every kit call of the workspace uses that one spelling (one circuit, one queue).
    assert.deepEqual([...new Set(setup.runner.calls.map(c => c.workspace))], [hub.root])
  } else {
    assert.equal(setup.runtime.hubs.size, 2, 'a case-sensitive file system: two folders')
  }
})

test('plugin switched off with the run ended: the body says so with its own card and one last tick (S2-10)', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'implementation', goal: null, note: null })
  setup.clock.advance(2_000)
  await flush()
  setup.settings.enabled = false
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'finished', phase: null, goal: null, note: null })
  await flush()
  assert.equal(setup.runtime.governed.has('s1'), false)
  assert.equal(liveOf(setup, agent).active, true, 'still on for the session itself')
  const body = setup.runtime.body(agent.session)!
  assert.equal(body.now?.key, PLUGIN_OFF_KEY)
  assert.equal(body.now?.kind, 'paused')
  assert.equal(body.now?.title, 'AIDLC is switched off')
  assert.deepEqual(body.now?.actions, [])
  assert.equal(tickRevs(setup).at(-1), body.rev, 'the last change is ticked, so a reader fetches it')
  assert.equal(liveOf(setup, agent).rev, body.rev)
  assert.equal((await bodyOf(setup, agent)).now?.key, PLUGIN_OFF_KEY)
  // The card keeps its time across rebuilds, and nothing more is ticked.
  const ticks = tickRevs(setup).length
  setup.clock.advance(5_000)
  setup.runtime.rebuild(agent.session)
  await flush()
  assert.equal(setup.runtime.body(agent.session)!.now?.at, body.now?.at)
  assert.equal(tickRevs(setup).length, ticks)
  // Switched on again: the next turn edge governs the session and the card goes.
  setup.settings.enabled = true
  setup.fake.commit(agent.session, { type: 'turn/start', data: {} })
  await flush()
  assert.equal(setup.runtime.governed.has('s1'), true)
  assert.notEqual(setup.runtime.body(agent.session)!.now?.key, PLUGIN_OFF_KEY)
})

test('plugin switched off with no run open and no turn edge: the next pane read releases the session and serves the plugin-off card (S2-10)', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup, 's1')
  const other = await activeAgent(setup, 's2')
  setup.clock.advance(2_000)
  await flush()
  const first = await snapshot(setup, agent)
  assert.notEqual(first.full?.now?.key, PLUGIN_OFF_KEY)
  // Switched off on the Plugins page: a setting with no event, and both sessions are idle.
  setup.settings.enabled = false
  await flush()
  assert.equal(setup.runtime.governed.has('s1'), true, 'nothing has told the core yet')
  assert.equal(setup.runtime.governed.has('s2'), true)
  // The pane polls with its revision: the answer carries the plugin-off card.
  const polled = await snapshot(setup, agent, first.rev, first.epoch)
  assert.equal(setup.runtime.governed.has('s1'), false)
  assert.ok(polled.rev > first.rev, 'a newer body')
  const body = setup.runtime.body(agent.session)!
  assert.equal(body.rev, polled.rev)
  assert.equal(body.now?.key, PLUGIN_OFF_KEY)
  const served = polled.full ?? polled.patches.reduce((held, patch) => applyPatch(held, patch), first.full!)
  assert.equal(served.now?.key, PLUGIN_OFF_KEY)
  assert.equal(tickRevs(setup).at(-1), body.rev, 'its last change is ticked')
  // A full read (pane opened or reloaded) shows the card too.
  assert.equal((await bodyOf(setup, agent)).now?.key, PLUGIN_OFF_KEY)
  assert.equal(liveOf(setup, agent).active, true, 'still on for the session itself')
  // The state route releases the session it reads as well.
  const state = (await setup.fake.get('/api/aidlc/state', { session: other.id })).json as { active: boolean }
  assert.equal(state.active, false)
  assert.equal(setup.runtime.governed.has('s2'), false)
  await flush()
  assert.equal(setup.runtime.body(other.session)!.now?.key, PLUGIN_OFF_KEY)
  // A read of a session that stays governed changes nothing.
  setup.settings.enabled = true
  setup.fake.commit(agent.session, { type: 'turn/start', data: {} })
  await flush()
  assert.equal(setup.runtime.governed.has('s1'), true)
  await snapshot(setup, agent)
  assert.equal(setup.runtime.governed.has('s1'), true)
  assert.notEqual(setup.runtime.body(agent.session)!.now?.key, PLUGIN_OFF_KEY)
})

test('kit problem cards name the time of the newest gate result, never the time of a status refresh', async () => {
  let checks: 'ok' | 'timeout' = 'ok'
  const setup = await setupHost({ answer: (ws, call) => call.kind === 'check' && checks === 'timeout' ? failed('check', 'kit-timeout', 'timed out') : generalAnswer(ws, call) })
  const agent = await activeAgent(setup)
  const root = setup.runtime.rootOf(agent.session)
  const hub = setup.runtime.hubs.get(root)!
  await hub.scheduler.check('planning')
  setup.clock.advance(10 * 60_000)
  await flush(40)
  const gateResults = newestCheckAt(hub.kit.checks)!
  assert.ok(gateResults !== null)
  setup.clock.advance(60_000)
  await hub.scheduler.refreshStatus()
  assert.ok(Date.parse(hub.scheduler.state.asOf!) > Date.parse(gateResults), 'a status refresh is newer than any gate result')
  checks = 'timeout'
  setup.clock.advance(60_000)
  await hub.scheduler.check('planning')
  const state = hub.scheduler.state
  assert.equal(state.reason?.code, 'kit-timeout')
  const card = setup.runtime.problemCard(root)!
  const expected = NOW_CARDS.kitTimeout({ key: 'kit:timeout', at: state.failedAt!, command: 'aidlc check --gate planning', seconds: state.failedSeconds!, since: state.failedAt!, asOf: gateResults })
  assert.equal(card.detail, expected.detail)

  // The generic card says "from before that time" only when there are gate results.
  const crash = await setupHost({ answer: (ws, call) => call.kind === 'status' ? failed('status', 'kit-exit', 'aidlc status exited 1') : generalAnswer(ws, call) })
  const b = await activeAgent(crash)
  await flush()
  const crashRoot = crash.runtime.rootOf(b.session)
  assert.doesNotMatch(crash.runtime.problemCard(crashRoot)!.detail, /from before that time/u, 'no gate result yet')
  await crash.runtime.hubs.get(crashRoot)!.scheduler.check('planning')
  crash.clock.advance(60_000)
  crash.runner.answer = (ws, call) => call.kind === 'status' ? failed('status', 'kit-exit', 'aidlc status exited 1 again') : generalAnswer(ws, call)
  await crash.runtime.hubs.get(crashRoot)!.scheduler.refreshStatus()
  assert.match(crash.runtime.problemCard(crashRoot)!.detail, /Gate results below are from before that time/u)
})

/** A campaign block of 1,800 units in 60 modules of 30, from one state per unit. */
function bigCampaign(states: readonly UnitState[], at: string): Campaign {
  const base = campaignBlock()
  const per = 30
  const count = (list: readonly UnitState[], ...wanted: UnitState[]): number => list.filter(state => wanted.includes(state)).length
  const modules = Array.from({ length: 60 }, (_, m) => {
    const list = states.slice(m * per, (m + 1) * per)
    const counts: Partial<Record<UnitState, number>> = {}
    for (const state of list) counts[state] = (counts[state] ?? 0) + 1
    const id = `mod${String(m).padStart(2, '0')}`
    return {
      id, name: id, order: m, total: per, verified: count(list, 'verified', 'integrated'), parked: count(list, 'parked'),
      in_flight: count(list, 'captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed'), counts,
    }
  })
  return {
    ...base, modules, units: states.map(state => UNIT_CHARS[state]).join(''), unit_index: modules.map(m => ({ module: m.id, count: per })),
    active: [], parked: [], evidence: { ...base.evidence, mismatches: [] }, as_of: at,
    totals: {
      queued: count(states, 'queued'), captured: count(states, 'captured'), in_progress: count(states, 'translating', 'compiling', 'equivalence', 'reviewing'),
      verified: count(states, 'verified'), integrated: count(states, 'integrated'), parked: count(states, 'parked'), failed: count(states, 'failed'), stale: count(states, 'stale'),
    },
  }
}

test('campaign changes ship as campaign patches under 4 KB, and untouched modules keep their identity for the reader (D.1, D.2)', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const states: UnitState[] = Array.from({ length: 1_800 }, () => 'queued' as UnitState)
  let block = bigCampaign(states, AT)
  setup.runtime.registries.registerNowProvider(input => input.session.id === agent.session.id ? { campaign: block } : null)
  await flush()
  const first = await snapshot(setup, agent)
  assert.equal(first.full!.campaign!.units!.length, 1_800)
  assert.ok(Buffer.byteLength(JSON.stringify(first.full!.campaign), 'utf8') > 8_192, 'the whole block is large')
  let held = { epoch: first.epoch, rev: first.rev, body: first.full! }
  for (const [i, step] of (['captured', 'translating', 'compiling'] as const).entries()) {
    states[0] = step
    block = bigCampaign(states, new Date(Date.parse(AT) + (i + 1) * 1_000).toISOString())
    setup.runtime.rebuild(agent.session)
    const next = await snapshot(setup, agent, held.rev)
    assert.equal(next.full, null)
    assert.ok(next.patches.length >= 1)
    for (const patch of next.patches) {
      assert.ok(patch.campaign !== undefined && patch.campaign !== null)
      assert.equal(patch.campaign.replace, undefined, 'an edit of the block, not the whole block')
    }
    const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8')
    assert.ok(bytes < 4_096, `${String(bytes)} bytes`)
    const applied = applyResponse(held, next)
    assert.equal(applied.kind, 'patched')
    const body = (applied as { state: { body: AidlcBody } }).state.body
    assert.deepEqual(body, setup.runtime.body(agent.session))
    for (let m = 1; m < 60; m++) assert.equal(body.campaign!.modules[m], held.body.campaign!.modules[m], `module ${String(m)} keeps its identity`)
    assert.notEqual(body.campaign!.modules[0], held.body.campaign!.modules[0])
    held = { epoch: next.epoch, rev: next.rev, body }
  }
})

test('a backstop re-reads each body of the workspace once', async () => {
  const setup = await setupHost()
  const first = await activeAgent(setup, 's1')
  await activeAgent(setup, 's2')
  await flush(40)
  const builds = (id: string): number => setup.runtime.publishers.get(id)!.rebuilds
  const [a, b] = [builds('s1'), builds('s2')]
  await setup.runtime.refresh(first.session)
  await flush(20)
  assert.equal(builds('s1') - a, 1, 'the caller once')
  assert.equal(builds('s2') - b, 1, 'the other session once')
})

test('state route: kit calls other than guards in the last minute and the most in any minute (D.2 kit calls)', async () => {
  const stamps: number[] = []
  let clock: { now(): number } | null = null
  const setup = await setupHost({ answer: (ws, call) => { if (call.kind !== 'guard') stamps.push(clock?.now() ?? 0); return generalAnswer(ws, call) } })
  clock = setup.clock
  const agent = await activeAgent(setup)
  for (let i = 0; i < 6; i++) {
    setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
    setup.clock.advance(15_000)
    await flush(20)
  }
  const guards = setup.runner.calls.filter(c => c.call.kind === 'guard').length
  await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'aidlc/reviews/review-41-implementation.md' }, agent }, async () => ({ kind: 'allow' }))
  assert.equal(setup.runner.calls.filter(c => c.call.kind === 'guard').length, guards + 1)
  const inWindow = (end: number): number => stamps.filter(t => t > end - 60_000 && t <= end).length
  const extra = await extraOf(setup, agent.id)
  assert.ok(stamps.length > 0)
  assert.equal(extra.kitSpawnsLastMinute, inWindow(setup.clock.now()))
  assert.equal(extra.kitSpawnsPerMinMax, Math.max(...stamps.map(inWindow)))
  setup.clock.advance(120_000)
  await flush(20)
  const later = await extraOf(setup, agent.id)
  assert.equal(later.kitSpawnsLastMinute, inWindow(setup.clock.now()))
  assert.equal(later.kitSpawnsPerMinMax, Math.max(...stamps.map(inWindow)), 'the most stays')
})

test('N4: 30 backstops and two root turn ends with a reply in 60 s, no file change: at most 6 host-initiated kit calls; tool calls move only the total', async () => {
  const stamps: number[] = []
  let clock: { now(): number } | null = null
  const listeners = new Map<string, (event: string, file: string | null) => void>()
  const setup = await setupHost({
    answer: (ws, call) => { if (call.kind !== 'guard') stamps.push(clock?.now() ?? 0); return generalAnswer(ws, call) },
    deps: { watchFn: (path, _options, listener) => { listeners.set(path.replace(/\\/gu, '/').replace(/\/+$/u, ''), listener); return { close: () => { /* nothing */ } } } },
  })
  clock = setup.clock
  const agent = await activeAgent(setup)
  const root = setup.runtime.rootOf(agent.session)
  assert.equal(setup.runtime.hubs.get(root)!.watcher!.reliable, true)
  // Settle: the first gate checks run and keep their prints, and the status spacing runs out.
  for (let i = 0; i < 2; i++) {
    setup.clock.advance(10_000)
    await flush(80)
    setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
    await flush(40)
  }
  setup.clock.advance(90_000)
  await flush(80)
  const idle = await extraOf(setup, agent.id)
  assert.equal(idle.kitHostLastMinute, 0, 'idle: the host starts nothing')
  // The first gate checks of the settle phase moved the marker: the steady minute is judged on its delta.
  const marker = idle.kitInputBursts ?? 0
  assert.ok(marker > 0, 'the settle phase checks moved the marker')
  // One steady minute: a root turn ends every 2 s (each a backstop), two of them with a reply.
  const start = setup.clock.now()
  const calls = setup.runner.calls.length
  for (let i = 0; i < 30; i++) {
    if (i === 3 || i === 17) setup.fake.commit(agent.session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: `Done with step ${String(i)}.` }] } } })
    setup.fake.commit(agent.session, { type: 'turn/end', data: {} })
    setup.clock.advance(2_000)
    await flush(40)
  }
  const minute = setup.runner.calls.slice(calls).map(c => c.call.kind)
  assert.equal(minute.filter(kind => kind === 'log').length, 2, 'the two replies were logged')
  assert.ok(minute.filter(kind => kind === 'status').length >= 2, 'resume stays fresh')
  assert.equal(minute.filter(kind => kind === 'check').length, 0, 'nothing changed: every gate skipped by its print')
  const inWindow = (end: number): number => stamps.filter(t => t > end - 60_000 && t <= end).length
  const steady = await extraOf(setup, agent.id)
  assert.equal(steady.kitHostLastMinute, inWindow(setup.clock.now()), 'every call of this minute was the host')
  assert.ok(steady.kitHostLastMinute <= 6, `${String(steady.kitHostLastMinute)} host-initiated kit calls in the minute`)
  for (const t of stamps.filter(at => at >= start)) assert.ok(inWindow(t) <= 6, `${String(inWindow(t))} kit calls in the minute that ends ${String(t - start)} ms in`)
  assert.equal(steady.kitSpawnsLastMinute, steady.kitHostLastMinute)
  assert.equal((steady.kitInputBursts ?? 0) - marker, 0, 'no watcher burst and no check: a steady minute')
  // The model pulls with its tools: the total moves, the host count does not.
  await agent.tools.get('aidlc_status')!.execute({})
  await agent.tools.get('aidlc_resume')!.execute({})
  await agent.tools.get('aidlc_check')!.execute({ gate: 'planning' })
  const pulled = await extraOf(setup, agent.id)
  assert.equal(pulled.kitSpawnsLastMinute, steady.kitSpawnsLastMinute + 3)
  assert.equal(pulled.kitHostLastMinute, steady.kitHostLastMinute)
  assert.ok((pulled.kitSpawnsPerMinMax ?? 0) >= (pulled.kitHostPerMinMax ?? 0))
  assert.equal((pulled.kitInputBursts ?? 0) - marker, 0, 'a check the model asked for does not move the marker')
  // An accepted tool result keeps the prints of every gate its answer judged (R4-3): nothing changed,
  // so the next drains ask the kit nothing and the marker stays.
  const checksBefore = setup.runner.calls.filter(c => c.call.kind === 'check').length
  for (let i = 0; i < 2; i++) { setup.clock.advance(5_000); await flush(80) }
  assert.equal(setup.runner.calls.filter(c => c.call.kind === 'check').length - checksBefore, 0, 'the gates of the tool result are not asked again')
  const settled = (await extraOf(setup, agent.id)).kitInputBursts ?? 0
  assert.equal(settled, marker, 'the drains after the tool result left the marker where it was')
  // A watcher burst in the prompt log is not a kit input; a task file is.
  const entry = [...listeners].find(([path]) => path.endsWith('/aidlc'))
  assert.ok(entry !== undefined)
  entry[1]('change', 'prompt/responses/0001.md')
  setup.clock.advance(1_000)
  await flush(20)
  assert.equal(((await extraOf(setup, agent.id)).kitInputBursts ?? 0) - settled, 0, 'the prompt log is not a kit input')
  // Read 1 s after the burst, before the 5 s quiet of the gates it touched runs out (no check yet).
  entry[1]('change', 'tasks/task-41-x.md')
  setup.clock.advance(1_000)
  await flush(20)
  assert.equal(((await extraOf(setup, agent.id)).kitInputBursts ?? 0) - settled, 1, 'a task file is')
})

test('guards: a shell line the approval guard could not read gets a script-file reason and is counted apart from human-approval denials (L1 w1)', async () => {
  // The kit stderr of the L1 w1 run, prefix included as kit review/guards.py prints it, for lines that hold neither word.
  const kitText = (pair: string): string => `AIDLC policy denied this tool call: \`${pair}\` names, or may expand to, a command that creates or seals a human approval, which an AI agent never runs. Ask the human to run the command themselves: \`! <the command>\` in Claude Code, or in their own terminal (ADR-008 decision 4). Text that only mentions such a command goes through the editor tools or a file, never a shell command line.\n`
  const setup = await setupHost({
    answer: (ws, call) => call.kind === 'guard' && call.which === 'guard' ? { ...ok('guard', '', undefined, 2), stderr: kitText('review approve') } : generalAnswer(ws, call),
  })
  const agent = await activeAgent(setup)
  const next = async (): Promise<unknown> => ({ kind: 'allow' })
  const guardsOf = (): object => ({ ...setup.runtime.body(agent.session)!.health.guards })
  const recorded = [
    'node -e "console.log(JSON.stringify(e.formatSummary([{month:1}])))"',
    'node -e "console.log(JSON.stringify(e.monthTotals([{month:2}])))"',
  ]
  for (const command of recorded) {
    const denied = await setup.runtime.preExecute({ name: 'pwsh', arguments: { command }, agent }, next) as { kind: string; reason: string }
    assert.equal(denied.kind, 'deny', command)
    assert.match(denied.reason, /cannot judge inline code with brackets, braces or wildcards on a command line/u)
    assert.match(denied.reason, /Write the code to a script file inside the workspace/u)
    assert.match(denied.reason, /If your role writes no files, do not use inline code/u)
    assert.ok(!/claude|ADR-008|review approve|names, or may expand to|policy denied this tool call/iu.test(denied.reason), denied.reason)
  }
  await flush()
  // Still denied, but no human-approval denial: the Guards fact and the last denial stay clean.
  assert.deepEqual(guardsOf(), { failOpen: 0, denied: 0, lastDenial: null })
  assert.equal(setup.runtime.counters.guardUnjudged, recorded.length)
  assert.equal(setup.runtime.counters.guardDenied, 0)
  const valid = validateBody(setup.runtime.body(agent.session))
  assert.deepEqual(valid.ok ? [] : valid.problems, [])
  // A line that names the command is a human-approval denial: counted, shown, and said without the kit wording.
  const real = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'python -m aidlc review approve --task 3' }, agent }, next) as { kind: string; reason: string }
  assert.equal(real.kind, 'deny')
  assert.match(real.reason, /^`review approve` creates or seals a human approval, which an AI agent never runs\./u)
  assert.ok(!/claude/iu.test(real.reason))
  await flush()
  assert.deepEqual(guardsOf(), { failOpen: 0, denied: 1, lastDenial: real.reason })
  assert.equal(setup.runtime.counters.guardUnjudged, recorded.length)
  assert.equal(setup.runtime.counters.guardDenied, 1)
})

test('guards: any other kit denial reaches the model without a maker name', async () => {
  const setup = await setupHost({
    answer: (ws, call) => call.kind === 'guard' ? { ...ok('guard', '', undefined, 2), stderr: 'Review files are written by the review command; ask the human to run it in Claude Code.' } : generalAnswer(ws, call),
  })
  const agent = await activeAgent(setup)
  // A shell line the kit denies with a text of its own (not its human-approval sentence): neutralised.
  const denied = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'python -m aidlc review approve --task 1' }, agent }, async () => ({ kind: 'allow' })) as { kind: string; reason: string }
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /^Review files are written by the review command/u)
  assert.ok(!/claude/iu.test(denied.reason), denied.reason)
  // A write under the review records gets the host sentence, whatever the kit says.
  const write = await setup.runtime.preExecute({ name: 'write', arguments: { file_path: 'aidlc/reviews/review-41-implementation.md' }, agent }, async () => ({ kind: 'allow' })) as { kind: string; reason: string }
  assert.deepEqual(write, { kind: 'deny', reason: REVIEW_RECORD_REASON })
  assert.equal(setup.runtime.counters.guardDenied, 2)
  assert.equal(setup.runtime.counters.guardUnjudged, 0)
})
