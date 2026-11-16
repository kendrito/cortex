// Role tags and the team history (MASTER-PLAN E.2 A12): tags from the root's delegations, ends,
// retries, handoffs, moves, the history cap, restarts, the `origin === 'subagent'` rule, and the
// campaign engine's own tags left alone.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CAPS, ROOT_AGENT } from '../../src/contract/index.js'
import { retryOf } from '../../src/host/agents/team.js'
import { activeAgent, flush, setupAgents, tagOf } from './helpers.js'

test('a delegation is tagged the moment its child is catalogued: role, display name, glyph, station, gate, edge', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'c1', 'python-developer: Task 42 add the CSV writer')
  const tag = tagOf(s, root.session, 'c1')
  assert.deepEqual(tag, {
    agentId: 'c1', role: 'python-developer', display: 'Python developer', glyph: 'code', station: 'task:42',
    gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null,
  })
  const team = s.setup.runtime.liveOf(root.session).team
  assert.deepEqual(team.edges.map(edge => [edge.from, edge.to, edge.kind]), [[ROOT_AGENT, 'c1', 'spawned']])
  assert.deepEqual(team.registry, [{ id: 'python-developer', name: 'Python developer', role: 'python-developer' }])
  assert.equal(team.history.length, 1)
  assert.equal(team.history[0]!.outcome, 'running')
  // Every record went through the records service, ignorable.
  assert.ok(s.setup.fake.appended.filter(entry => entry.type === 'plugin:aidlc/agent').length === 1)
  assert.ok(root.session.events.filter(event => event.type === 'plugin:aidlc/agent').every(event => event.ignorable === true))
})

test("the tag waits until the catalog record's commit has returned: no re-entrant append, no record error, each child tagged once", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const call = (callId: string, description: string) => s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 1, callId, name: 'subagent', arguments: JSON.stringify({ description, prompt: 'Do the work.' }) } })
  const catalog = (childId: string, label: string) => s.commit(root.session, { type: 'subagent/catalog', data: { version: 0, childId, childCreatedAt: 1, mode: 'continuable', label } })
  call('d1', 'python-developer: Task 42 writer')
  await s.child(root, 'c1')
  catalog('c1', 'python-developer: Task 42 writer')
  // The subagent manager appends the catalog record to the root; this package hears it while the
  // root still publishes it, so nothing is appended to the root inside that commit.
  assert.equal(tagOf(s, root.session, 'c1'), undefined)
  await flush(1)
  assert.equal(tagOf(s, root.session, 'c1')?.role, 'python-developer')
  assert.equal(s.setup.runtime.counters.recordErrors, 0)
  assert.deepEqual(s.setup.fake.warnings.filter(text => /reenter|could not append|could not tag/u.test(text)), [])
  // Two delegations with the same description; a repeated catalog row of the first child does not
  // take the second child's delegation.
  call('d2', 'tester: Task 42 run the suite')
  call('d3', 'tester: Task 42 run the suite')
  await s.child(root, 'c2')
  await s.child(root, 'c3')
  catalog('c2', 'tester: Task 42 run the suite')
  catalog('c2', 'tester: Task 42 run the suite')
  catalog('c3', 'tester: Task 42 run the suite')
  await flush(1)
  assert.deepEqual([tagOf(s, root.session, 'c2')?.role, tagOf(s, root.session, 'c3')?.role], ['tester', 'tester'])
  assert.equal(s.setup.fake.appended.filter(entry => entry.type === 'plugin:aidlc/agent' && (entry.data as { op?: string }).op === 'tag').length, 3)
  assert.equal(s.setup.runtime.counters.recordErrors, 0)
  // Stopped between the commit and the deferred tag: nothing is appended.
  call('d4', 'planner: Task 45 plan')
  await s.child(root, 'c4')
  catalog('c4', 'planner: Task 45 plan')
  for (const cleanup of s.cleanups) cleanup()
  await flush(1)
  assert.equal(tagOf(s, root.session, 'c4'), undefined)
  assert.equal(s.setup.runtime.counters.recordErrors, 0)
})

test('the suite commits like Session.commit: an append to a session from inside its own event fails, as in production', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  let inside: boolean | undefined
  const off = s.events.on('session/event', (_session, event) => {
    if ((event as { type?: string }).type !== 'probe') return
    assert.equal(s.publishing(root.id), true)
    inside = s.setup.runtime.append(root.session, 'plugin:aidlc/agent', { op: 'end', agentId: 'nobody', outcome: 'done' })
  })
  s.commit(root.session, { type: 'probe', data: {} })
  off()
  assert.equal(inside, false)
  assert.equal(s.publishing(root.id), false)
  assert.equal(s.setup.runtime.counters.recordErrors, 1)
  // Outside the commit the same append goes through.
  assert.equal(s.setup.runtime.append(root.session, 'plugin:aidlc/agent', { op: 'end', agentId: 'nobody', outcome: 'done' }), true)
})

test('children nobody delegated (host-started role agents, workflow members) and external rows are not tagged here', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.child(root, 'w1')
  s.commit(root.session, { type: 'subagent/catalog', data: { version: 0, childId: 'w1', childCreatedAt: 1, mode: 'one-shot', label: 'build child 1' } })
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 1, callId: 'x', name: 'subagent', arguments: JSON.stringify({ description: 'Ask the external agent', prompt: '' }) } })
  s.commit(root.session, { type: 'subagent/catalog', data: { version: 2, childId: 'ext', childCreatedAt: 1, mode: 'external', label: 'Ask the external agent' } })
  await flush(1)
  assert.deepEqual(s.setup.runtime.liveOf(root.session).team.live, [])
  // A session not under AIDLC records nothing.
  const plain = s.setup.fake.makeAgent('plain')
  await s.setup.runtime.agentCreated(plain, 'new')
  await s.delegate(plain, 'pc', 'python-developer: Task 42 x')
  assert.equal(s.setup.fake.appended.filter(entry => entry.session === 'plain').length, 0)
})

test('ends: a completed turn ends done, an error, abort or interrupt ends failed; a continued child is tagged again', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const ok = await s.delegate(root, 'ok', 'test-author: Task 41 parity tests')
  const bad = await s.delegate(root, 'bad', 'python-developer: Task 43 resume after crash')
  const stop = await s.delegate(root, 'stop', 'tester: Task 42 run the suite')
  s.commit(ok.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  s.commit(bad.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } } } })
  s.commit(stop.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: 'user' } } })
  await flush()
  assert.deepEqual(s.setup.runtime.liveOf(root.session).team.live, [])
  // Re-read on every call: liveOf() returns a new object after every fold.
  const outcome = (id: string) => s.setup.runtime.liveOf(root.session).team.history.filter(seg => seg.agentId === id).map(seg => seg.outcome)
  assert.deepEqual([outcome('ok'), outcome('bad'), outcome('stop')], [['done'], ['failed'], ['failed']])
  // The root continues the test author (send_message): a new turn tags it again with the same identity.
  s.commit(ok.session, { type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual(tagOf(s, root.session, 'ok') && { role: tagOf(s, root.session, 'ok')!.role, station: tagOf(s, root.session, 'ok')!.station }, { role: 'test-author', station: 'task:41' })
  assert.deepEqual(outcome('ok'), ['done', 'running'])
  // A fork-seed closer is not an end.
  s.commit(ok.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'forked' } } })
  assert.notEqual(tagOf(s, root.session, 'ok'), undefined)
})

test('retry: the same role at the same task after a failure is attempt 2 with retryOf the failed agent; a success resets it; a parallel sibling is not a retry', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const first = await s.delegate(root, 'm1', 'database-developer: Task 43 cursor migration')
  s.commit(first.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'migration failed', code: 'X' } } } })
  await s.delegate(root, 'm2', 'database-developer: Task 43 cursor migration again')
  assert.deepEqual([tagOf(s, root.session, 'm2')?.attempt, tagOf(s, root.session, 'm2')?.retryOf], [2, 'm1'])
  // A sibling started while m2 is live is attempt 1.
  await s.delegate(root, 'm2b', 'database-developer: Task 43 second migration')
  assert.deepEqual([tagOf(s, root.session, 'm2b')?.attempt, tagOf(s, root.session, 'm2b')?.retryOf], [1, null])
  const m2 = s.setup.fake.agents.get('m2')!
  s.commit(m2.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'again', code: 'X' } } } })
  const m2b = s.setup.fake.agents.get('m2b')!
  s.commit(m2b.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.delegate(root, 'm3', 'database-developer: Task 43 once more')
  assert.deepEqual([tagOf(s, root.session, 'm3')?.attempt, tagOf(s, root.session, 'm3')?.retryOf], [1, null], 'a success since the failures resets the count')
  // Another role at the same task is not a retry.
  await s.delegate(root, 't1', 'tester: Task 43 run the suite')
  assert.equal(tagOf(s, root.session, 't1')?.attempt, 1)
})

test('handoff: the next agent at the task carries handoffFrom; an agent already there gets a handoff record', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const dev = await s.delegate(root, 'dev', 'python-developer: Task 42 writer')
  s.agents.team.onHandoff(root.session, 'dev', 42)
  s.commit(dev.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.delegate(root, 'rev', 'correctness-reviewer: Task 42 review the writer')
  assert.equal(tagOf(s, root.session, 'rev')?.handoffFrom, 'dev')
  let team = s.setup.runtime.liveOf(root.session).team
  assert.deepEqual(team.edges.filter(edge => edge.to === 'rev').map(edge => [edge.from, edge.kind]), [['dev', 'handoff']])
  // An agent already at the task: a handoff record.
  await s.delegate(root, 'tst', 'tester: Task 44 run the limits suite')
  await s.delegate(root, 'dev2', 'python-developer: Task 44 token bucket')
  s.agents.team.onHandoff(root.session, 'dev2', 44)
  team = s.setup.runtime.liveOf(root.session).team
  assert.equal(team.live.find(tag => tag.agentId === 'tst')?.handoffFrom, 'dev2')
  assert.ok(team.edges.some(edge => edge.from === 'dev2' && edge.to === 'tst' && edge.kind === 'handoff'))
  // The handoff waits only once: the agent after the receiver carries none.
  await s.delegate(root, 'sec', 'security-reviewer: Task 42 review')
  assert.equal(tagOf(s, root.session, 'sec')?.handoffFrom, null)
})

test('a root session that is gone takes its waiting handoffs and pending delegations with it; a child that is gone does not (R3-11)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const dev = await s.delegate(root, 'dev', 'python-developer: Task 42 writer')
  s.agents.team.onHandoff(root.session, 'dev', 42)
  s.commit(dev.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  const kept = s.agents.team as unknown as { handoffs: Map<string, unknown>; pending: Map<string, unknown> }
  assert.equal(kept.handoffs.has(root.id), true)
  // The child is disposed: what waits under the root stays.
  s.events.emit('agent/disposed', { agent: dev })
  assert.equal(kept.handoffs.has(root.id), true)
  s.commit(root.session, { type: 'tool/call', data: { turn: 1, step: 9, callId: 'call-open', name: 'subagent', arguments: JSON.stringify({ description: 'tester: Task 43 resume tests', prompt: 'Do the work.' }) } })
  assert.equal(kept.pending.has(root.id), true)
  // The root is disposed: nothing is kept under its id.
  s.events.emit('agent/disposed', { agent: root })
  assert.equal(kept.handoffs.has(root.id), false)
  assert.equal(kept.pending.has(root.id), false)
  s.agents.team.forgetSession('never-seen')
})

test('move: a tagged agent that claims another task moves its station there', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'dev', 'developer: implement the next ready task')
  assert.equal(tagOf(s, root.session, 'dev')?.station, null)
  assert.equal(tagOf(s, root.session, 'dev')?.gate, null)
  s.agents.team.onTaskClaimed(root.session, 'dev', 44)
  assert.equal(tagOf(s, root.session, 'dev')?.station, 'task:44')
  const segments = s.setup.runtime.liveOf(root.session).team.history.filter(seg => seg.agentId === 'dev')
  assert.deepEqual(segments.map(seg => [seg.station, seg.outcome]), [[null, 'moved'], ['task:44', 'running']])
  s.agents.team.onTaskClaimed(root.session, 'dev', 44)
  assert.equal(s.setup.runtime.liveOf(root.session).team.history.filter(seg => seg.agentId === 'dev').length, 2, 'no move to the same station')
})

test('open: an untagged workflow member that opens a task is seated there with the role its label names, else the developer (fix L9-aw1)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const catalog = (childId: string, label: string) => s.commit(root.session, { type: 'subagent/catalog', data: { version: 0, childId, childCreatedAt: 1, mode: 'one-shot', label } })
  const member = await s.child(root, 'w4')
  catalog('w4', 'Tiny lib four helpers child 4')
  await s.child(root, 'w5')
  catalog('w5', 'Review the helpers of child 4')
  await s.child(root, 'w6')
  await flush(1)
  assert.deepEqual(s.setup.runtime.liveOf(root.session).team.live, [], 'workflow members are staff until they open a task')
  // Opening (or writing) task 44 seats each of them on Task 44.
  s.agents.team.onTaskOpened(root.session, 'w4', 44)
  assert.deepEqual(tagOf(s, root.session, 'w4'), {
    agentId: 'w4', role: 'developer', display: 'Developer', glyph: 'code', station: 'task:44',
    gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null,
  })
  s.agents.team.onTaskOpened(root.session, 'w5', 44)
  assert.deepEqual([tagOf(s, root.session, 'w5')?.role, tagOf(s, root.session, 'w5')?.station], ['correctness-reviewer', 'task:44'])
  s.agents.team.onTaskOpened(root.session, 'w6', 45)
  assert.deepEqual([tagOf(s, root.session, 'w6')?.role, tagOf(s, root.session, 'w6')?.station], ['developer', 'task:45'], 'no catalog label: the developer')
  const team = s.setup.runtime.liveOf(root.session).team
  assert.deepEqual(team.edges.filter(edge => edge.to === 'w4').map(edge => [edge.from, edge.kind]), [[ROOT_AGENT, 'spawned']])
  // A tagged agent is not seated again by opening another task; claiming one moves it.
  s.agents.team.onTaskOpened(root.session, 'w4', 45)
  assert.equal(tagOf(s, root.session, 'w4')?.station, 'task:44')
  s.agents.team.onTaskClaimed(root.session, 'w4', 45)
  assert.equal(tagOf(s, root.session, 'w4')?.station, 'task:45')
  // Its turn ends it; a continued turn tags it again where it was.
  s.commit(member.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(tagOf(s, root.session, 'w4'), undefined)
  s.commit(member.session, { type: 'turn/start', data: { turn: 2 } })
  assert.deepEqual([tagOf(s, root.session, 'w4')?.role, tagOf(s, root.session, 'w4')?.station], ['developer', 'task:45'])
  // Never the root, an agent of another root, a bad id, or a session not under AIDLC.
  const tags = () => s.setup.fake.appended.filter(entry => entry.type === 'plugin:aidlc/agent' && (entry.data as { op?: string }).op === 'tag').length
  const before = tags()
  assert.equal(s.agents.team.onTaskOpened(root.session, root.id, 44), undefined)
  const other = s.setup.fake.makeAgent('other')
  s.setup.fake.makeAgent('stray', { parentSession: other.id, origin: 'subagent' })
  assert.equal(s.agents.team.onTaskOpened(root.session, 'stray', 44), undefined)
  assert.equal(s.agents.team.onTaskOpened(root.session, 'nobody', 44), undefined)
  await s.child(root, 'w7')
  assert.equal(s.agents.team.onTaskOpened(root.session, 'w7', 0), undefined)
  const plain = s.setup.fake.makeAgent('plain')
  await s.setup.runtime.agentCreated(plain, 'new')
  await s.child(plain, 'pc')
  assert.equal(s.agents.team.onTaskOpened(plain.session, 'pc', 44), undefined)
  assert.equal(tags(), before)
})

test('open: no seat while a campaign runs (the campaign engine seats its own agents)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.child(root, 'w1')
  assert.equal(s.setup.runtime.append(root.session, 'plugin:aidlc/detect', {
    kind: 'translation', pair: { from: 'python', to: 'go' }, lines: 400, files: 6, score: 0.9, signals: [], reversible: true, at: new Date(s.setup.clock.now()).toISOString(), stopped: false,
  }), true)
  assert.notEqual(s.setup.runtime.liveOf(root.session).campaign, null)
  assert.equal(s.agents.team.onTaskOpened(root.session, 'w1', 44), undefined)
  assert.deepEqual(s.setup.runtime.liveOf(root.session).team.live, [])
})

test('attempts: a segment closed "moved" is neither a failure nor a success (requests A13 item 46)', () => {
  const seg = (agentId: string, outcome: 'running' | 'done' | 'failed' | 'moved') => ({
    agentId, role: 'developer', display: 'Developer', station: 'task:44', from: '2026-11-15T07:00:00Z', to: outcome === 'running' ? null : '2026-11-15T07:01:00Z', outcome, parent: null, retryOf: null,
  })
  assert.deepEqual(retryOf([seg('a', 'moved'), seg('b', 'moved')], 'developer', 'task:44', []), { attempt: 1, retryOf: null })
  assert.deepEqual(retryOf([seg('a', 'failed'), seg('b', 'moved')], 'developer', 'task:44', []), { attempt: 2, retryOf: 'a' }, 'a moved segment does not reset the count')
  assert.deepEqual(retryOf([seg('a', 'failed'), seg('b', 'moved'), seg('c', 'failed')], 'developer', 'task:44', []), { attempt: 3, retryOf: 'c' })
  assert.deepEqual(retryOf([seg('a', 'failed'), seg('b', 'done'), seg('c', 'moved')], 'developer', 'task:44', []), { attempt: 1, retryOf: null })
})

test('history is capped at 300 segments by the fold, live tags never leak, and every record stays under 16 KiB', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  for (let i = 0; i < 330; i++) {
    const id = `a${String(i)}`
    s.agents.team.tag(root.session, id, 'tester', 'task:42')
    s.setup.runtime.append(root.session, 'plugin:aidlc/agent', { op: 'end', agentId: id, outcome: 'done' })
  }
  const team = s.setup.runtime.liveOf(root.session).team
  assert.equal(team.history.length, CAPS.history)
  assert.equal(team.history[team.history.length - 1]!.agentId, 'a329')
  assert.equal(team.live.length, 0)
  assert.ok(team.edges.length <= CAPS.edges)
  for (const entry of s.setup.fake.appended) assert.ok(JSON.stringify(entry.data).length < 16_384)
})

test("restart: when the root's agent is created again, live tags whose agents are gone end as failed; campaign tags are left alone", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'gone', 'python-developer: Task 42 writer')
  await s.delegate(root, 'still', 'tester: Task 42 suite')
  s.setup.runtime.append(root.session, 'plugin:aidlc/agent', {
    op: 'tag', agentId: 'unit7',
    tag: { agentId: 'unit7', role: 'campaign-translator', display: 'Translator', glyph: 'translate', station: 'module:geo', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: 'u7' },
  })
  s.setup.fake.agents.delete('gone')
  await s.setup.runtime.agentCreated(root, 'resume')
  const team = s.setup.runtime.liveOf(root.session).team
  assert.deepEqual(team.live.map(tag => tag.agentId).sort(), ['still', 'unit7'])
  assert.equal(team.history.find(seg => seg.agentId === 'gone')?.outcome, 'failed')
  // A campaign tag's end is the campaign engine's: a turn end of its agent does nothing here.
  const unit = await s.child(root, 'unit7')
  s.commit(unit.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.notEqual(tagOf(s, root.session, 'unit7'), undefined)
})

test("fork: a forked root ends every inherited open tag as moved, not failed (the original's children work on there); no attempt is counted; the original keeps its tags (H1-03, H2-17)", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  await s.delegate(root, 'c2', 'tester: Task 42 suite')
  s.setup.runtime.append(root.session, 'plugin:aidlc/agent', {
    op: 'tag', agentId: 'unit7',
    tag: { agentId: 'unit7', role: 'campaign-translator', display: 'Translator', glyph: 'translate', station: 'module:geo', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: 'u7' },
  })
  // The person forks the conversation mid-run: a seeded session (not a child) with the original's records.
  const fork = s.setup.fake.makeAgent('fork1')
  const header = fork.session.header as Record<string, unknown>
  header.isSeeded = true
  for (const event of root.session.events) fork.session.events.push({ ...event })
  fork.session.seq = root.session.seq
  fork.session.events.push({ type: 'session/end-seed', seq: fork.session.seq + 1, data: { inherited: true } })
  fork.session.seq += 1
  assert.deepEqual(s.setup.runtime.liveOf(fork.session).team.live.map(tag => tag.agentId).sort(), ['c1', 'c2', 'unit7'])
  const rootRecords = s.setup.fake.appended.filter(entry => entry.session === root.id).length
  await s.setup.runtime.agentCreated(fork, 'new')
  const forked = s.setup.runtime.liveOf(fork.session).team
  // Only the campaign tag stays (the campaign engine owns its lifecycle); both inherited agents ended.
  assert.deepEqual(forked.live.map(tag => tag.agentId), ['unit7'])
  assert.equal(forked.history.find(seg => seg.agentId === 'c1')?.outcome, 'moved')
  assert.equal(forked.history.find(seg => seg.agentId === 'c2')?.outcome, 'moved')
  assert.ok(forked.history.filter(seg => seg.agentId === 'c1' || seg.agentId === 'c2').every(seg => seg.to !== null))
  assert.equal(forked.history.filter(seg => seg.outcome === 'failed').length, 0, 'a fork shows no failure that never happened')
  const forkEnds = s.setup.fake.appended.filter(entry => entry.session === 'fork1' && (entry.data as { op?: string }).op === 'end')
  assert.deepEqual(forkEnds.map(entry => (entry.data as { outcome?: string }).outcome), ['moved', 'moved'])
  assert.equal(s.setup.fake.appended.filter(entry => entry.session === root.id).length, rootRecords)
  // The original keeps both live tags, and its children are still alive.
  assert.deepEqual(s.setup.runtime.liveOf(root.session).team.live.map(tag => tag.agentId).sort(), ['c1', 'c2', 'unit7'])
  assert.ok(s.setup.fake.agents.has('c1') && s.setup.fake.agents.has('c2'))
  // A turn end of an original child ends it in the original only; the fork gets no second end.
  const before = fork.session.events.length
  s.commit(s.setup.fake.agents.get('c1')!.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(s.setup.runtime.liveOf(root.session).team.history.find(seg => seg.agentId === 'c1')?.outcome, 'done')
  assert.equal(fork.session.events.length, before)
  // The fork's own delegation is tagged in the fork: the inherited agent is no live sibling and
  // no failed attempt, so the fork's first own agent at that seat is attempt 1.
  const own = await s.delegate(fork, 'f1', 'python-developer: Task 42 writer again')
  assert.deepEqual([tagOf(s, fork.session, 'f1')?.attempt, tagOf(s, fork.session, 'f1')?.retryOf], [1, null])
  assert.equal(tagOf(s, root.session, 'f1'), undefined)
  // Re-created again (resume): its own live child keeps its tag, nothing more ends.
  const ends = s.setup.fake.appended.filter(entry => entry.session === 'fork1' && (entry.data as { op?: string }).op === 'end').length
  await s.setup.runtime.agentCreated(fork, 'resume')
  assert.deepEqual(s.setup.runtime.liveOf(fork.session).team.live.map(tag => tag.agentId).sort(), ['f1', 'unit7'])
  assert.equal(s.setup.fake.appended.filter(entry => entry.session === 'fork1' && (entry.data as { op?: string }).op === 'end').length, ends)
  assert.equal(own.session.header.parentSession, 'fork1')
  // The fork's own worker that is gone at its next re-creation is a failure (a lost worker), and
  // the next agent of that role there is its retry.
  s.setup.fake.agents.delete('f1')
  await s.setup.runtime.agentCreated(fork, 'resume')
  assert.equal(s.setup.runtime.liveOf(fork.session).team.history.filter(seg => seg.agentId === 'f1').pop()?.outcome, 'failed')
  await s.delegate(fork, 'f2', 'python-developer: Task 42 writer once more')
  assert.deepEqual([tagOf(s, fork.session, 'f2')?.attempt, tagOf(s, fork.session, 'f2')?.retryOf], [2, 'f1'])
})

test('fork: an inherited tag whose agent is gone (the original is closed) ends as moved in the fork; in a session that is no fork it ends as failed', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'c1', 'python-developer: Task 42 writer')
  const fork = s.setup.fake.makeAgent('fork2')
  ;(fork.session.header as Record<string, unknown>).isSeeded = true
  for (const event of root.session.events) fork.session.events.push({ ...event })
  fork.session.seq = root.session.seq
  s.setup.fake.agents.delete('c1')
  await s.setup.runtime.agentCreated(fork, 'new')
  assert.equal(s.setup.runtime.liveOf(fork.session).team.history.find(seg => seg.agentId === 'c1')?.outcome, 'moved')
  await s.setup.runtime.agentCreated(root, 'resume')
  assert.equal(s.setup.runtime.liveOf(root.session).team.history.find(seg => seg.agentId === 'c1')?.outcome, 'failed')
})

test("restart: a live tag whose agent is alive but a child of another root ends as moved (it works on elsewhere); the root's own child keeps its tag", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.delegate(root, 'mine', 'python-developer: Task 42 writer')
  const other = s.setup.fake.makeAgent('other')
  const stray = s.setup.fake.makeAgent('stray', { parentSession: other.id, origin: 'subagent' })
  s.setup.runtime.append(root.session, 'plugin:aidlc/agent', {
    op: 'tag', agentId: stray.id,
    tag: { agentId: stray.id, role: 'tester', display: 'Tester', glyph: 'test', station: 'task:42', gate: 'validation', attempt: 1, retryOf: null, handoffFrom: null, unit: null },
  })
  await s.setup.runtime.agentCreated(root, 'resume')
  const team = s.setup.runtime.liveOf(root.session).team
  assert.deepEqual(team.live.map(tag => tag.agentId), ['mine'])
  assert.equal(team.history.find(seg => seg.agentId === 'stray')?.outcome, 'moved')
})

test('a child is a session with origin "subagent" and a parent: a fork (parent, no origin) is its own session', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const fork = s.setup.fake.makeAgent('fork', { parentSession: root.id })
  await s.setup.runtime.agentCreated(fork, 'new')
  assert.equal(s.setup.runtime.isChild(fork.session), false)
  s.commit(fork.session, { type: 'turn/start', data: { turn: 1 } })
  s.commit(fork.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(s.setup.fake.appended.filter(entry => entry.type === 'plugin:aidlc/agent').length, 0)
  // It gets the orchestrator's team section (empty while it is not under AIDLC), never a role section.
  assert.deepEqual(fork.sections.map(section => section.name).filter(name => name.startsWith('aidlc:')).sort(), ['aidlc:guide', 'aidlc:team'])
  assert.equal(fork.sections.find(section => section.name === 'aidlc:team')!.text(), '')
})
