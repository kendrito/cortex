// Round r5-r1 (2026-11-15) of the host core: the live re-judge fixes L3-aw1 (row dot, opening at
// start, facts kept over a restart), L4-aw1 (kit problem above approvals, "as of", the open pane after
// restarts), L9-aw1 (agents used), L2-aw1 (git writes, self-approval) and pass-1-r4 P1-1 (repository hold).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateBody } from '../../src/contract/index.js'
import type { AidlcBody, NowCard } from '../../src/contract/index.js'
import { activationRecord } from '../../src/host/activation.js'
import { gitWriteReason, SELF_APPROVAL_REASON } from '../../src/host/guards.js'
import type { EventLike } from '../../src/host/internal.js'
import { NOW_PRIORITY } from '../../src/host/internal.js'
import { memoryStateStore, readSaved } from '../../src/host/persist.js'
import { foldRunSummary, INITIAL_RUN_SUMMARY, normalizeRunSummary, RUN_SUMMARY_KEY, runSummaryView } from '../../src/host/projections.js'
import type { RuntimeDeps } from '../../src/host/runtime.js'
import { newestCheckAt } from '../../src/host/scheduler.js'
import { activeAgent, AT, flush, ROOT, setupHost, snapshot } from './helpers.js'
import type { HostSetup } from './helpers.js'

const bodyOf = async (setup: HostSetup, agent: Parameters<typeof snapshot>[1]): Promise<AidlcBody> => {
  const answer = await snapshot(setup, agent)
  assert.ok(answer.full !== null)
  const valid = validateBody(answer.full)
  assert.deepEqual(valid.ok ? [] : valid.problems, [])
  return answer.full
}

const allow = async (): Promise<unknown> => ({ kind: 'allow' })
const runRecord = (id: string, state: string, at: number): EventLike => ({ type: 'plugin:aidlc/run', data: { id, kind: 'general', state, phase: null, goal: null, note: null }, ignorable: true, time: at })
const notFoundKit: Partial<RuntimeDeps> = {
  locate: () => ({ ok: false, source: 'setting', reason: { code: 'kit-missing', message: 'No AIDLC kit at C:/nowhere.' }, tried: [] }) as unknown as ReturnType<NonNullable<RuntimeDeps['locate']>>,
}

/** A Session Controller over stored logs; `resolveAgent` makes the agent in the current host, as Cortex does. */
function storedController(stored: Record<string, EventLike[]>, host: () => HostSetup) {
  const inspected: string[] = []
  const resolved: string[] = []
  return {
    inspected, resolved,
    list: async () => ({ items: Object.keys(stored).map((sessionId, i) => ({ sessionId, updatedAt: 100 - i })) }),
    inspect: async (id: string) => { inspected.push(id); return { meta: {}, events: stored[id] ?? [] } },
    resolveAgent: async (id: string) => {
      resolved.push(id)
      const setup = host()
      const agent = setup.fake.makeAgent(id)
      for (const event of stored[id] ?? []) { agent.session.seq += 1; agent.session.events.push({ ...event, seq: agent.session.seq }) }
      await setup.runtime.agentCreated(agent, 'resume')
      return { agent }
    },
  }
}

test('L4-aw1: while the kit is not found its problem card stays the Now card above a pending design approval', async () => {
  const approve: NowCard = { key: 'approval:design:42', kind: 'approval', title: 'Approve design', detail: 'Task 42 waits for its design approval.', ask: 'approve the design.', at: AT, refs: [], actions: [], stats: [] }
  const down = await setupHost({ deps: notFoundKit })
  const a = await activeAgent(down)
  down.runtime.registries.registerNowProvider(() => ({ now: { card: approve, priority: NOW_PRIORITY.approval } }))
  await flush()
  const body = await bodyOf(down, a)
  assert.equal(body.kit.ok, false)
  assert.equal(body.now?.kind, 'problem')
  assert.equal(body.now?.title, 'The AIDLC kit was not found')
  // A working kit: the approval is the Now card.
  const up = await setupHost()
  const b = await activeAgent(up)
  up.runtime.registries.registerNowProvider(() => ({ now: { card: approve, priority: NOW_PRIORITY.approval } }))
  await flush()
  assert.equal((await bodyOf(up, b)).now?.title, 'Approve design')
})

test('L4-aw1: kit.as_of is the newest real gate check; a status refresh alone leaves it null', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const root = setup.runtime.rootOf(agent.session)
  const hub = setup.runtime.hubs.get(root)!
  await hub.scheduler.refreshStatus()
  await flush()
  assert.ok(hub.scheduler.state.asOf !== null, 'the status refresh has its own time')
  assert.equal(setup.runtime.kitBlock(root).as_of, null, 'no gate check ran')
  await hub.scheduler.check('planning')
  assert.equal(setup.runtime.kitBlock(root).as_of, newestCheckAt(hub.kit.checks))
  assert.ok(setup.runtime.kitBlock(root).as_of !== null)
})

test('L4-aw1: after each of two restarts in a row the open pane gets its stored AIDLC session back; a session without AIDLC answers 404 and is read once', async () => {
  const at = Date.parse('2026-11-15T06:00:00.000Z')
  const stored: Record<string, EventLike[]> = {
    // Paused by the restart (or by a kit that was down): not opened at start, but the pane has it open.
    r1: [{ type: 'plugin:aidlc/activate', data: activationRecord(true, 'user'), ignorable: true, time: at }, runRecord('run-r1', 'paused', at + 1000)],
    plain: [{ type: 'user/message', data: { content: [] }, time: at }],
  }
  for (const restart of [1, 2]) {
    let setup: HostSetup | null = null
    const controller = storedController(stored, () => setup!)
    setup = await setupHost({ deps: { sessions: controller } })
    await setup.runtime.startEntries({}, [])
    await setup.runtime.openingSettled()
    const outcome = { kind: 'opened', ids: [], failed: [], inspected: 2 }
    assert.deepEqual(setup.runtime.openOutcome, outcome, `restart ${String(restart)}: a paused run is not opened at start`)
    const snap = await setup.fake.get('/api/aidlc/snapshot', { session: 'r1', since: -1 })
    assert.equal(snap.status, 200, `restart ${String(restart)}: ${snap.text}`)
    assert.deepEqual(controller.resolved, ['r1'])
    const state = await setup.fake.get('/api/aidlc/state', { session: 'r1' })
    assert.equal(state.status, 200)
    assert.equal((state.json as { active: boolean }).active, true)
    const before = controller.inspected.length
    for (let i = 0; i < 2; i++) assert.equal((await setup.fake.get('/api/aidlc/state', { session: 'plain' })).status, 404)
    assert.equal(controller.inspected.length - before, 1, 'a stored session without AIDLC is read once per 30 s')
    // The opening at start is readable with no session open, and with a 404.
    const facts = await setup.fake.get('/api/aidlc/state')
    assert.equal(facts.status, 200)
    assert.deepEqual((facts.json as { openAtStart: unknown }).openAtStart, outcome)
    const missing = await setup.fake.get('/api/aidlc/state', { session: 'nobody' })
    assert.equal(missing.status, 404)
    assert.deepEqual((missing.json as { openAtStart: unknown }).openAtStart, outcome)
    setup.runtime.dispose()
  }
})

test('L3-aw1: the opening at start waits for a Session Controller that arrives after the entries', async () => {
  const at = Date.parse('2026-11-15T06:00:00.000Z')
  const stored: Record<string, EventLike[]> = { r1: [{ type: 'plugin:aidlc/activate', data: activationRecord(true, 'user'), ignorable: true, time: at }, runRecord('run-r1', 'running', at + 1000)] }
  let setup: HostSetup | null = null
  const controller = storedController(stored, () => setup!)
  setup = await setupHost({ deps: { sessions: undefined } })
  await setup.runtime.startEntries({}, [])
  assert.deepEqual(setup.runtime.openOutcome, { kind: 'unavailable' }, 'no controller yet: the paused-dot fallback')
  setup.runtime.setSessionController(controller)
  await setup.runtime.openingSettled()
  assert.deepEqual(setup.runtime.openOutcome, { kind: 'opened', ids: ['r1'], failed: [], inspected: 1 })
  assert.ok(setup.runtime.agentOf('r1') !== undefined)
  setup.runtime.dispose()
})

test('L3-aw1: the row projection aidlcRun is a summary unit with the run state of a session that has AIDLC on', async () => {
  const setup = await setupHost()
  const entry = setup.fake.projections.find(p => p.key === RUN_SUMMARY_KEY)
  assert.ok(entry !== undefined)
  assert.equal((entry.definition as { wire: { summary: boolean } }).wire.summary, true)
  const at = Date.parse(AT)
  let state = INITIAL_RUN_SUMMARY
  assert.equal(runSummaryView(state), null)
  state = foldRunSummary(state, runRecord('run-1', 'running', at))
  assert.equal(runSummaryView(state), null, 'AIDLC not on: no dot')
  state = foldRunSummary(state, { type: 'plugin:aidlc/activate', data: activationRecord(true, 'auto'), ignorable: true, time: at })
  const running = runSummaryView(state)
  assert.deepEqual(running, { state: 'running' })
  // Unrelated events keep the same state object, and one state always gives the same view object.
  const same = foldRunSummary(state, { type: 'assistant/message', data: {}, time: at })
  assert.equal(same, state)
  assert.equal(runSummaryView(foldRunSummary(state, runRecord('run-1', 'running', at + 5))), running)
  state = foldRunSummary(state, runRecord('run-1', 'paused', at + 10))
  assert.deepEqual(runSummaryView(state), { state: 'paused' })
  // A stored state reads back; junk becomes the initial state.
  assert.deepEqual(normalizeRunSummary(JSON.parse(JSON.stringify(state))), state)
  assert.deepEqual(normalizeRunSummary('junk'), INITIAL_RUN_SUMMARY)
})

test('L3-aw1: gate results and guard counters are kept over a restart', async () => {
  const store = memoryStateStore()
  const first = await setupHost({ deps: { store } })
  const a = await activeAgent(first)
  const root = first.runtime.rootOf(a.session)
  await first.runtime.hubs.get(root)!.scheduler.check('planning')
  const checkedAt = newestCheckAt(first.runtime.hubs.get(root)!.kit.checks)
  assert.ok(checkedAt !== null)
  const denied = await first.runtime.preExecute({ name: 'pwsh', arguments: { command: 'git add -A' }, agent: a }, allow) as { kind: string }
  assert.equal(denied.kind, 'deny')
  first.clock.advance(5_000)
  await flush(40)
  first.runtime.dispose()
  await flush(40)
  assert.equal(store.files.size, 1)
  const saved = readSaved([...store.files.values()][0])
  assert.ok(saved !== null && saved.checks.planning !== undefined && saved.guards.s1?.denied === 1)
  // The next host start reads them back for the same session.
  const second = await setupHost({ deps: { store } })
  const b = await activeAgent(second)
  await flush(40)
  const body = await bodyOf(second, b)
  assert.equal(body.kit.as_of, checkedAt, 'the last gate check keeps its time')
  assert.notEqual(body.health.check.result, 'never')
  assert.equal(body.health.guards.denied, 1, 'the blocked action is still counted')
  assert.match(body.health.guards.lastDenial ?? '', /git commands that write the repository/u)
  // Junk in the file is skipped.
  assert.equal(readSaved({ v: 2 }), null)
  assert.deepEqual(readSaved({ v: 1, checks: { planning: { status: 'NOPE' } }, guards: { s1: { denied: -3 } } }), { v: 1, checks: {}, prints: {}, guards: { s1: { failOpen: 0, denied: 0, lastDenial: null, unjudged: 0 } } })
  second.runtime.dispose()
})

test('L2-aw1: a git write in the shell is refused before the sandbox, with the task tool named; read-only git goes ahead', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  for (const command of ['git add -A; git commit -m "Initial commit" | Out-String; git log --oneline -1', 'git checkout -b f/task-1-inventory-model']) {
    const answer = await setup.runtime.preExecute({ name: 'pwsh', arguments: { command }, agent }, allow) as { kind: string; reason?: string }
    assert.equal(answer.kind, 'deny', command)
    assert.equal(answer.reason, gitWriteReason(agent.tools.has('aidlc_task_write')))
  }
  const escalation = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'git commit -m x', sandbox_permissions: 'danger-full-access', justification: 'commit' }, agent }, allow) as { kind: string }
  assert.equal(escalation.kind, 'deny')
  assert.deepEqual(await setup.runtime.preExecute({ name: 'pwsh', arguments: { command: 'git status' }, agent }, allow), { kind: 'allow' })
  // Full access: git writes are the person's own choice.
  const full = await setupHost({ deps: { sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) } } })
  const f = await activeAgent(full)
  assert.deepEqual(await full.runtime.preExecute({ name: 'pwsh', arguments: { command: 'git add -A' }, agent: f }, allow), { kind: 'allow' })
})

test('A12 unprotected: where the sandbox cannot hold .git the shell commit goes ahead; a full hold and every escalation are refused', async () => {
  const command = 'git add -A; git commit -m "Task 1: x"'
  const escalated = { command: 'git commit -m "Task 1: x"', sandbox_permissions: 'danger-full-access', justification: 'commit' }
  for (const answer of ['partial', 'full']) {
    let asked = 0
    const sandbox = { guardRepositoryMetadata: async () => { asked += 1; return answer } }
    const setup = await setupHost({ deps: { sandbox, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } } })
    const agent = await activeAgent(setup)
    const first = await setup.runtime.preExecute({ name: 'pwsh', arguments: { command }, agent }, allow) as { kind: string; reason?: string }
    const again = await setup.runtime.preExecute({ name: 'pwsh', arguments: { command }, agent }, allow) as { kind: string }
    if (answer === 'partial') {
      assert.equal(first.kind, 'allow')
      assert.equal(again.kind, 'allow')
    } else {
      assert.equal(first.kind, 'deny')
      assert.equal(first.reason, gitWriteReason(agent.tools.has('aidlc_task_write')))
    }
    assert.equal(asked, 1, 'the hold is asked once and kept')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'pwsh', arguments: { command: 'git status' }, agent }, allow), { kind: 'allow' })
    assert.equal(asked, 1, 'a read-only git line does not ask')
    const escalation = await setup.runtime.preExecute({ name: 'bash', arguments: escalated, agent }, allow) as { kind: string }
    assert.equal(escalation.kind, 'deny', answer)
  }
  // A sandbox that throws keeps the refusal.
  const broken = await setupHost({ deps: { sandbox: { guardRepositoryMetadata: async () => { throw new Error('cannot hold .git') } }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } } })
  const b = await activeAgent(broken)
  assert.equal((await broken.runtime.preExecute({ name: 'pwsh', arguments: { command }, agent: b }, allow) as { kind: string }).kind, 'deny')
})

test('L2-aw1: an agent cannot write its own design approval; Draft and an approval a person wrote stay writable', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const hld = `${ROOT}/docs/design/hld/DES-INVENTORY-HLD.md`
  const approved = '# Inventory HLD\n\n**Status:** Approved\n'
  const refused = { kind: 'deny', reason: SELF_APPROVAL_REASON }
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: hld, content: approved }, agent }, allow), refused)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/docs/requirements/REQS.md`, content: 'Status: Accepted\n' }, agent }, allow), refused)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: hld, old_string: '**Status:** Draft', new_string: '**Status:** Approved' }, agent }, allow), refused)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: hld, content: '# Inventory HLD\n\n**Status:** Draft\n' }, agent }, allow), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/src/notes.md`, content: approved }, agent }, allow), { kind: 'allow' }, 'outside the design and requirements folders')
  // A person approved it already: the agent may rewrite the file with that line kept.
  setup.fs.write(hld, approved)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: hld, content: `${approved}\nMore text.\n` }, agent }, allow), { kind: 'allow' })
  // A shell write into the design folder that sets the status.
  const command = ['cat > docs/design/hld/X.md <<END', 'Status: Approved', 'END'].join('\n')
  const shell = await setup.runtime.preExecute({ name: 'bash', arguments: { command }, agent }, allow) as { kind: string }
  assert.equal(shell.kind, 'deny')
})

test('L9-aw1: every child agent of the root counts as an agent used, tagged or not', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  for (const id of ['w1', 'w2', 'w3', 'w4']) await setup.runtime.agentCreated(setup.fake.makeAgent(id, { parentSession: 's1', origin: 'subagent' }), 'subagent')
  // A grandchild (an agent a workflow member started) counts too; a fork is its own session.
  await setup.runtime.agentCreated(setup.fake.makeAgent('w5', { parentSession: 'w1', origin: 'subagent' }), 'subagent')
  await setup.runtime.agentCreated(setup.fake.makeAgent('fork', { parentSession: 's1' }), 'fork')
  await setup.runtime.refresh(agent.session)
  await flush()
  assert.equal((await bodyOf(setup, agent)).health.activity.agents, 5)
})

test('P1-1: the repository hold the kit runner asks for follows the agent policies of the workspace', async () => {
  const signal = new AbortController().signal
  const asked: Record<string, unknown>[] = []
  let answer = 'full'
  let mode = 'workspace-write'
  const sandbox = { guardRepositoryMetadata: async (policy: Record<string, unknown>) => { asked.push(policy); return answer } }
  const sandboxPolicy = { resolve: () => ({ mode, workspaceRoot: 'C:/elsewhere' }) }
  const setup = await setupHost({ deps: { sandbox, sandboxPolicy } })
  await activeAgent(setup)
  assert.equal(await setup.runtime.guardRepository(ROOT, signal), 'full')
  assert.equal(asked.at(-1)?.workspaceRoot, ROOT, 'the repository held is the one the kit runs in')
  answer = 'partial'
  assert.equal(await setup.runtime.guardRepository(ROOT, signal), 'partial')
  for (const unconfined of ['danger-full-access', 'read-only']) {
    mode = unconfined
    const before = asked.length
    assert.equal(await setup.runtime.guardRepository(ROOT, signal), 'not-needed', unconfined)
    assert.equal(asked.length, before, 'the sandbox is not asked')
  }
  mode = 'workspace-write'
  // A policy but no sandbox guard: refused. No sandbox services at all: nothing confines the agents.
  const noGuard = await setupHost({ deps: { sandbox: null, sandboxPolicy } })
  assert.equal(await noGuard.runtime.guardRepository(ROOT, signal), 'partial')
  const none = await setupHost({ deps: { sandbox: null, sandboxPolicy: null } })
  assert.equal(await none.runtime.guardRepository(ROOT, signal), 'not-needed')
  // A sandbox that throws: the runner refuses with its message.
  const broken = await setupHost({ deps: { sandbox: { guardRepositoryMetadata: async () => { throw new Error('cannot hold .git') } }, sandboxPolicy } })
  await assert.rejects(broken.runtime.guardRepository(ROOT, signal), /cannot hold/u)
})
