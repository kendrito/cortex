import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TIER_LABELS } from '../../src/campaign/types.js'
import { CAPS, ROOT_AGENT, validatePaneInput } from '../../src/contract/index.js'
import { PERMISSION_NEEDS } from '../../src/host/loop/cards.js'
import { DEMO_LINGER, DEV_INDEX_TIER_LABEL, DEV_SESSION_ID, DevSource, etaMinutes, formatParams, historySegs, lastStamp, parseParams, Player, stepStates, uncountedFold } from '../../src/pane/dev/index.js'
import type { Options, ScenarioName } from '../../src/pane/dev/index.js'
import { derive } from '../../src/pane/model/index.js'
import type { ModelMemo, PaneUi } from '../../src/pane/model/index.js'
import { FakeTimers, inputOf, playAll, problems } from './helpers.js'

const state = (name: ScenarioName, opts: Partial<Options> = {}) => { const p = new Player(opts); p.start(name); return { p, ...inputOf(p) } }
const at = (kind: 'general' | 'translation', n: number, opts: Partial<Options> = {}) => { const p = new Player(opts); p.start(kind); p.fastForward(n, true); return { p, ...inputOf(p) } }

test('design approval card: the mockup texts, both actions, the command kept for the no-route case', () => {
  const { snapshot } = at('general', 10)
  const now = snapshot!.now!
  assert.equal(now.title, 'The design is ready for your approval')
  assert.equal(now.detail, 'Planning starts once you approve. Read the three documents the planner wrote; nothing is built before your approval.')
  assert.deepEqual(now.actions.map(a => [a.id, a.label, a.primary]), [['approve', 'Approve design', true], ['request-changes', 'Request changes', false]])
  assert.deepEqual(now.refs.map(r => r.path), ['docs/design/hld/export-pipeline.md', 'docs/architecture/ADR-014-parquet-row-groups.md', 'docs/design/lld/audit-log.md'])
  assert.equal(now.ask, 'approve the design or ask for changes.')
  assert.equal(snapshot!.approvals[0]!.command, 'aidlc review approve --gate design')
  assert.equal(now.actions[0]!.approval, snapshot!.approvals[0]!.id)
  assert.equal(snapshot!.run!.state, 'waiting_human'); assert.equal(snapshot!.run!.phase, 'approval')
  const nr = at('general', 10, { noRoute: true }).snapshot!
  assert.deepEqual(nr.now!.actions.map(a => a.id), ['request-changes'], 'no approve action when the route is missing')
  assert.equal(nr.now!.ask, 'run the approval command, or ask for changes.')
  assert.equal(nr.approvals[0]!.command, 'aidlc review approve --gate design')
})

test('permission state: the host permission card and approval for a request of the developer on Task 44 (requests/A11.md item 46)', () => {
  const pm = state('question', { permission: true })
  assert.deepEqual(problems(validatePaneInput(inputOf(pm.p))), [], 'the permission state is a valid pane input')
  const now = pm.snapshot!.now!
  assert.equal(now.kind, 'question')
  assert.equal(now.title, 'The Python developer agent asks to run pwsh: ./scripts/load-test-export.ps1')
  assert.equal(now.ask, PERMISSION_NEEDS)
  assert.equal(now.detail, 'That agent waits until you allow or reject it in the chat. Other tasks keep running.')
  assert.deepEqual(now.actions.map(a => [a.id, a.label, a.primary]), [['answer', 'Answer in chat', true]])
  assert.equal(pm.snapshot!.approvals.length, 1)
  assert.equal(pm.snapshot!.approvals[0]!.kind, 'question')
  assert.equal(now.actions[0]!.approval, pm.snapshot!.approvals[0]!.id, 'the action names the approval entry')
  assert.equal(pm.snapshot!.run!.state, 'waiting_human')
  assert.equal(pm.tree!.children.find(c => c.id === 'd4')!.status, 'waiting')
  // only scn=permission boots it (no separate flag: perm=1 and perm=0 change nothing); formatParams round-trips it
  assert.deepEqual([parseParams('scn=permission').scenario, parseParams('scn=permission').permission], ['question', true])
  assert.equal(parseParams('scn=question&perm=1').permission, false)
  assert.equal(parseParams('scn=question&perm=0').permission, false)
  assert.equal(parseParams('scn=question').permission, false)
  assert.equal(formatParams({ scenario: 'question', permission: true }), 'scn=permission')
  const pp = parseParams('scn=permission&mode=full')
  assert.deepEqual(parseParams(formatParams(pp)), pp)
  // the chat settles it in the harness (the fixture host answers questions), and the card leaves
  pm.p.answerQuestion('Allow it')
  assert.notEqual(inputOf(pm.p).snapshot!.now!.kind, 'question')
  assert.equal(inputOf(pm.p).snapshot!.approvals.length, 0)
})

test('whole-pane state cards carry the mockup copy', () => {
  const held = state('held')
  assert.equal(held.snapshot!.now!.title, 'Held open: Task 43 has no review record')
  assert.deepEqual(held.snapshot!.now!.actions.map(a => a.id), ['show-task'])
  assert.equal(held.snapshot!.run!.state, 'held'); assert.equal(held.snapshot!.team.live.length, 0, 'the turn ended: no agent is live')
  assert.equal(held.snapshot!.tasks!.find(t => t.id === 43)!.reviews.length, 0)
  // the held turn ended every agent: the tree holds none (no agent rows); the history keeps only the counted folds
  // on unfinished tasks ("1 done": t1 on 42, c1 on 43); the agents the held turn stopped have no segment on a task
  assert.equal(held.tree!.children.length, 0)
  const histOn = (id: number) => [...new Set(held.snapshot!.team.history.filter(h => h.station === `task:${String(id)}`).map(h => h.agentId))]
  assert.deepEqual([histOn(42), histOn(43)], [['t1'], ['c1']])
  assert.ok(held.snapshot!.team.history.every(h => h.station === null || held.p.run!.agents.find(a => a.id === h.agentId)!.counted === true), 'no stopped agent on a task')
  assert.deepEqual([42, 43].map(id => held.p.run!.tasks.find(t => t.id === id)!.finished), [1, 1])
  // the held task reads "Waiting for you" (mockup statusWord): the contract names the person it waits on
  assert.deepEqual(held.snapshot!.tasks!.find(t => t.id === 43)!.blocking, { gate: 'implementation', message: 'No review record', human_step: true })
  assert.equal(held.snapshot!.tasks!.find(t => t.id === 42)!.blocking, null)

  const paused = state('paused')
  assert.equal(paused.snapshot!.now!.title, 'Paused after an error')
  assert.equal(paused.snapshot!.now!.detail, 'The run loop stopped after the session restarted. Agents in flight were stopped; their work so far is kept.')
  assert.deepEqual(paused.snapshot!.now!.actions.map(a => a.id), ['resume', 'show-error'])
  assert.ok(paused.tree!.children.every(c => c.status !== 'running'), 'no agent runs while paused')
  // a paused agent keeps its own activity text (mockup agent table: "Paused" is the status column, the pane's word for `interrupted`)
  const interrupted = paused.tree!.children.filter(c => c.status === 'interrupted')
  assert.ok(interrupted.length > 0)
  for (const c of interrupted) assert.equal(c.activity!.text, paused.p.run!.agents.find(a => a.id === c.id)!.activity, `${c.id} keeps its text`)
  assert.ok(interrupted.every(c => c.activity!.text !== 'Paused'))
  assert.ok(interrupted.some(c => c.activity!.text === 'Re-running tests/backfill (attempt 2)'), 'the database developer row of the mockup table')
  assert.ok(!paused.tree!.children.some(c => c.id === 't1'), 'the folded test author left the tree')
  const t1seg = paused.snapshot!.team.history.filter(h => h.agentId === 't1').at(-1)!
  assert.deepEqual([t1seg.station, t1seg.outcome], ['task:42', 'done'], 'its newest segment makes it count on Task 42')

  const kit = state('kit')
  assert.equal(kit.snapshot!.kit.ok, false); assert.equal(kit.snapshot!.now!.kind, 'problem')
  assert.equal(kit.snapshot!.now!.title, 'The AIDLC kit stopped responding')
  assert.deepEqual(kit.snapshot!.now!.actions.map(a => a.label), ['Retry the kit', 'Show kit path'])
  assert.ok(kit.snapshot!.tasks!.every(t => t.gates.every(g => g.status !== 'running')), 'no task claims a check nobody runs')
  assert.equal(kit.snapshot!.health.guards.failOpen, 1)

  const q = state('question')
  assert.equal(q.snapshot!.now!.title, 'Should internal service accounts share the 10 per minute export limit?')
  assert.ok(q.snapshot!.now!.detail.endsWith('Other tasks keep running.'))
  assert.equal(q.snapshot!.approvals[0]!.kind, 'question')
  assert.equal(q.tree!.children.find(c => c.id === 'd4')!.status, 'waiting')

  assert.equal(state('stale').snapshot!.health.check.result, 'stale')

  const fin = state('finished')
  assert.equal(fin.snapshot!.now!.title, 'Every hard gate passed. The plan is complete.', 'warnings make the title honest (r2)')
  assert.equal(fin.snapshot!.now!.detail, 'Design and Validation passed with a warning; Task 44 has no deploy readiness result. REQ-008 has static coverage only.')
  assert.deepEqual(fin.snapshot!.now!.stats.map(s => s.label), ['tasks closed', 'requirements covered', 'agents used', 'elapsed'])
  assert.equal(fin.snapshot!.now!.stats[0]!.value, '6')
  assert.equal(fin.snapshot!.run!.state, 'finished'); assert.equal(fin.snapshot!.done_count, 6); assert.equal(fin.snapshot!.team.live.length, 0)
  assert.equal(fin.tree!.children.length, 0, 'the run ended every agent')
  const finTaskSegs = fin.snapshot!.team.history.filter(h => h.station !== null)
  assert.ok(finTaskSegs.length > 0 && finTaskSegs.every(h => fin.p.run!.agents.find(a => a.id === h.agentId)!.counted === true), 'on tasks, only the agents the closed tasks counted')

  const off = state('off')
  assert.equal(off.snapshot!.session.active, false); assert.equal(off.snapshot!.run, null); assert.equal(off.tree, null)
  const ni = state('notinit')
  assert.equal(ni.snapshot!.workspace.installed, false); assert.equal(ni.snapshot!.workspace.name, 'billing-service')
  assert.equal(ni.snapshot!.approvals[0]!.kind, 'setup'); assert.equal(ni.snapshot!.config, null)
  assert.equal(state('loading').snapshot, null)
})

test('plan, tasks and requirements follow the script; the plan lists every planned id while task files arrive', () => {
  const mid = at('general', 13).snapshot!
  assert.equal(mid.plan!.progress.members, 6); assert.equal(mid.tasks!.length, 2)
  assert.deepEqual(mid.plan!.milestones.map(m => [m.name, m.tasks]), [['Wave 1', [41, 42, 43]], ['Wave 2', [44, 45, 46]]])
  const pre = at('general', 5).snapshot!
  // no plan yet is not "not available": the pane says "Tasks appear here once the plan is written."
  assert.equal(pre.tasks, null); assert.equal(pre.plan, null); assert.equal(pre.requirements!.length, 9)
  assert.deepEqual(pre.health.unavailable, {})
  const pad = at('general', 24, { tasksPad: 14 }).snapshot!
  assert.equal(pad.plan!.progress.members, 14); assert.equal(pad.plan!.milestones.at(-1)!.name, 'Wave 3'); assert.equal(pad.tasks!.length, 14)
  const g28 = at('general', 28).snapshot!
  const t43 = g28.tasks!.find(t => t.id === 43)!
  const imp = t43.gates.find(g => g.key === 'implementation')!
  assert.equal(imp.status, 'fail'); assert.equal(imp.top!.level, 'error')
  assert.equal(t43.blocking!.gate, 'implementation'); assert.equal(g28.health.check.result, 'failed')
  const g31 = at('general', 31).snapshot!
  const imp31 = g31.tasks!.find(t => t.id === 43)!.gates.find(g => g.key === 'implementation')!
  assert.equal(imp31.status, 'running'); assert.equal(imp31.attempt, 2, 'the retried gate says attempt 2')
  assert.equal(imp31.previous[0]!.message, 'test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88')
})

test('team: tags, history and edges come from the run; the tree root is the session', () => {
  const { snapshot, tree } = at('general', 31)
  assert.equal(tree!.id, DEV_SESSION_ID); assert.equal(tree!.label, 'Orchestrator')
  const d2 = snapshot!.team.live.find(t => t.agentId === 'd2')!
  assert.equal(d2.attempt, 2); assert.equal(d2.retryOf, 'd2'); assert.equal(d2.handoffFrom, 'c1'); assert.equal(d2.station, 'task:43')
  assert.ok(snapshot!.team.edges.some(e => e.from === ROOT_AGENT && e.to === 'p1' && e.kind === 'spawned'))
  assert.ok(snapshot!.team.edges.some(e => e.from === 't1' && e.to === 'd3' && e.kind === 'handoff'))
  assert.ok(snapshot!.team.history.some(s => s.agentId === 'd2' && s.outcome === 'failed'))
  const liveIds = new Set(snapshot!.team.live.map(t => t.agentId))
  assert.ok([...liveIds].every(id => tree!.children.some(c => c.id === id)), 'every live agent is in the tree')
  assert.deepEqual(tree!.children.map(c => c.id).sort(), [...liveIds].sort(), 'the tree holds exactly the agents the mockup still draws')
  for (const [id, task] of [['d1', 41], ['t1', 42]] as const) {
    const seg = snapshot!.team.history.filter(h => h.agentId === id).at(-1)!
    assert.deepEqual([seg.station, seg.outcome], [`task:${String(task)}`, 'done'], `${id} folded and counted: its newest segment stays in the history`)
  }
  const crowd = at('general', 23, { crowd: 20 })
  assert.ok(crowd.tree!.children.length >= 23)
})

test('milestones: a date when the mockup label has none, a time when it has one; overdue from the number', () => {
  const plan = at('general', 27).snapshot!.plan!
  const w1 = plan.milestones.find(m => m.name === 'Wave 1')!, w2 = plan.milestones.find(m => m.name === 'Wave 2')!
  assert.equal(w1.due, new Date(2026, 10, 12, 14, 20).toISOString(), 'Wave 1, due Nov 12, 14:20')
  assert.equal(w2.due, '2026-11-20', 'Wave 2, due Nov 20 (no time)')
  assert.deepEqual(plan.next_milestone, { name: 'Wave 1', due: w1.due })
  assert.equal(at('general', 24, { tasksPad: 14 }).snapshot!.plan!.milestones.find(m => m.name === 'Wave 3')!.due, '2026-11-27')
  assert.equal(w2.overdue, false)
  assert.equal(at('general', 42).snapshot!.plan!.next_milestone!.due, '2026-11-20')
})

test('linger: the source folds; the tree holds what the mockup draws, the history what it counts', () => {
  // non-finite windows: the pane never folds by time, it folds what the source dropped
  assert.equal(Number.isFinite(DEMO_LINGER.doneMs), false); assert.equal(Number.isFinite(DEMO_LINGER.failedMs), false)
  // step 27: the test author (step 24) and the Python developer (step 25) still linger in the mockup: both in the tree, no "1 done"
  const g27 = at('general', 27)
  for (const id of ['t1', 'd1']) {
    assert.equal(g27.tree!.children.find(c => c.id === id)!.status, 'completed', `${id} lingers`)
    assert.notEqual(g27.p.run!.agents.find(a => a.id === id)!.gone, true, `${id} lingers in the mockup`)
  }
  assert.deepEqual([41, 42].map(id => g27.p.run!.tasks.find(t => t.id === id)!.finished), [0, 0])
  // step 31: both folded in the mockup and counted ("In review, 1 done" on 41, "In progress, 1 done" on 42):
  // out of the tree and the live tags, their newest segment (done, on their task) in the history
  const g31 = at('general', 31)
  for (const [id, task] of [['t1', 42], ['d1', 41]] as const) {
    assert.equal(g31.tree!.children.some(c => c.id === id), false, `${id} folded`)
    assert.equal(g31.snapshot!.team.live.some(t => t.agentId === id), false)
    const seg = g31.snapshot!.team.history.filter(h => h.agentId === id).at(-1)!
    assert.deepEqual([seg.station, seg.outcome], [`task:${String(task)}`, 'done'])
  }
  assert.deepEqual([41, 42].map(id => g31.p.run!.tasks.find(t => t.id === id)!.finished), [1, 1])
  // a stopped campaign ends its agents without counting them: they leave the tree at once (modules never count)
  const tr = at('translation', 30); assert.ok(tr.tree!.children.length > 0)
  assert.equal(tr.p.stopCampaign(), true); assert.equal(inputOf(tr.p).tree!.children.length, 0)
})

test('history cut: the newest segment of every counted fold survives CAPS.history; uncounted folds on a task have none', () => {
  const p = new Player({ crowd: 40 }); p.start('general'); p.fastForward(40)
  const r = p.run!
  // push the run past the cap with segments of a busy agent (station moves), as a long run would
  const busy = r.agents.find(a => a.gone !== true)!
  for (let i = 0; i < CAPS.history + 50; i++) r.segs.push({ a: busy.id, st: busy.station, t0: r.clock, t1: r.clock, att: 1, outcome: 'moved' })
  const byId = new Map(r.agents.map(a => [a.id, a]))
  const segs = historySegs(r, byId)
  assert.equal(segs.length, CAPS.history)
  for (const a of r.agents) if (a.gone === true && a.counted === true) assert.ok(segs.includes(r.segs.filter(s => s.a === a.id).at(-1)!), `${a.id} keeps its newest segment`)
  for (const s of segs) assert.equal(uncountedFold(r, byId.get(s.a)!), false)
  const idx = segs.map(s => r.segs.indexOf(s)); assert.ok(idx.every((v, i) => i === 0 || v > idx[i - 1]!), 'oldest first, in run order')
  // the snapshot carries the same cut
  assert.equal(inputOf(p).snapshot!.team.history.length, CAPS.history)
})

test('times: the snapshot is dated at the newest event it holds, and the pane clock is never behind it', () => {
  const times = (input: ReturnType<typeof inputOf>): number[] => {
    const s = input.snapshot!; const out: number[] = []
    const add = (v: string | null | undefined) => { if (v !== null && v !== undefined) out.push(Date.parse(v)) }
    add(s.now?.at); add(s.kit.as_of); add(s.health.check.as_of); add(s.campaign?.as_of); add(s.detect?.at)
    for (const h of s.team.history) { add(h.from); add(h.to) }
    for (const e of s.team.edges) add(e.at)
    for (const t of s.tasks ?? []) { add(t.since); for (const g of t.gates) { add(g.as_of); for (const pr of g.previous) add(pr.at) } for (const v of t.reviews) add(v.sealed_at) }
    const tree = input.tree
    if (tree !== null) for (const n of [tree, ...tree.children]) { out.push(n.startedAt); if (n.endedAt !== null) out.push(n.endedAt); if (n.activity !== null) out.push(n.activity.since); for (const e of n.recent) out.push(e.at) }
    return out
  }
  const check = (p: Player, label: string) => {
    const input = inputOf(p); const at = Date.parse(input.snapshot!.at)
    assert.equal(at, lastStamp(p.run!), `${label}: dated at the step's newest event`)
    for (const t of times(input)) assert.ok(t <= at, `${label}: ${new Date(t).toISOString()} is not newer than the snapshot ${input.snapshot!.at}`)
    assert.ok(p.liveClock() >= at, `${label}: the pane clock is not behind the snapshot`)
  }
  for (const n of [10, 24, 27, 31, 40]) check(at('general', n).p, `general ${String(n)}`)   // 10: frozen at the approval
  for (const n of [9, 30, 60]) check(at('translation', n).p, `translation ${String(n)}`)
  for (const name of ['held', 'paused', 'kit', 'question', 'finished'] as const) check(state(name).p, name)
  // live play: right after a step (no wall time yet) the interpolated clock starts at the step's newest event
  const live = new Player(); live.start('general'); live.fastForward(23); live.setNow(1000); live.applyStep(); check(live, 'live step 24')
})

test('events of one step keep their order: increasing times, the handoff after the start, the approval card last', () => {
  const p = new Player(); p.start('general')
  playAll(p, () => {
    const log = p.run!.log
    for (let i = 1; i < log.length; i++) assert.ok(log[i - 1]!.t > log[i]!.t, `"${log[i - 1]!.text}" is newer than "${log[i]!.text}"`)
    assert.ok(log.every(e => e.t - p.run!.clock < 1000), 'never past the step\'s second')
  })
  // general-24: "Test author handed off to Python developer" above "Python developer started on Task 42"
  const g24 = at('general', 24).snapshot!
  const d3 = g24.team.history.find(h => h.agentId === 'd3')!
  const hand = g24.team.edges.find(e => e.from === 't1' && e.to === 'd3' && e.kind === 'handoff')!
  assert.ok(Date.parse(hand.at) > Date.parse(d3.from))
  assert.ok(Date.parse(g24.team.history.find(h => h.agentId === 't1')!.to!) < Date.parse(d3.from), 'the test author finished before the developer started')
  // general-27: "Task 41: Validation passed" above "Task 43: checking Implementation" (the script checks 43 first)
  const g27 = at('general', 27).snapshot!
  const imp43 = g27.tasks!.find(t => t.id === 43)!.gates.find(g => g.key === 'implementation')!
  const val41 = g27.tasks!.find(t => t.id === 41)!.gates.find(g => g.key === 'validation')!
  assert.ok(Date.parse(imp43.as_of!) < Date.parse(val41.as_of!))
  // the approval request is the newest event of its step
  const appr = at('general', 10)
  assert.equal(Date.parse(appr.snapshot!.now!.at), lastStamp(appr.p.run!)); assert.ok(lastStamp(appr.p.run!) > appr.p.run!.clock)
  assert.ok(appr.snapshot!.team.history.every(h => Date.parse(h.to ?? h.from) < Date.parse(appr.snapshot!.now!.at)))
})

test('campaign block: totals, unit string, bench list, evidence and the not-verified flag', () => {
  const { snapshot } = at('translation', 30)
  const c = snapshot!.campaign!
  assert.equal(c.units!.length, 214); assert.equal(c.unit_index.reduce((s, m) => s + m.count, 0), 214)
  assert.equal(Object.values(c.totals).reduce((s, n) => s + n, 0), 214)
  assert.ok(c.active.length > 0 && c.active.every(a => a.state_by_step.length === 5))
  assert.equal(c.live_verified, true)
  // the index tier line uses the host label (src/campaign/types.ts), so the harness shows what the app shows
  assert.equal(DEV_INDEX_TIER_LABEL, TIER_LABELS[2])
  assert.deepEqual(c.index_tier, { tier: 2, label: TIER_LABELS[2] })
  assert.deepEqual(at('translation', 3).snapshot!.campaign!.index_tier, { tier: 2, label: 'Parser (tree-sitter)' })
  assert.equal(at('translation', 30, {}).snapshot!.session.campaign, 'translation')
  assert.deepEqual(stepStates({ state: 'queued', agent: 'ta1' }), ['running', 'pending', 'pending', 'pending', 'pending'])
  assert.deepEqual(stepStates({ state: 'parked', agent: null }), ['pass', 'pass', 'waiting', 'pending', 'pending'])
  const p = new Player(); p.start('translation'); p.fastForward(20, true)
  const eta = etaMinutes(p.run!.campaign!)
  assert.ok(eta !== null && eta >= 5 && eta % 5 === 0)
  const tf = new Player(); tf.start('translation'); tf.fastForward(200)
  const done = inputOf(tf).snapshot!
  assert.equal(done.now!.kind, 'done'); assert.match(done.now!.title, /^Translation verified\. \d+ of 214 units are in Rust\.$/u)
  assert.equal(done.campaign!.parked.length, 1); assert.equal(done.campaign!.parked[0]!.name, 'simplify::douglas_peucker_rec')
})

test('the Now card follows the script: wave 1 closes, the campaign runs its final audit (mockup 04:41)', () => {
  const until = (kind: 'general' | 'translation', pred: (p: Player) => boolean) => { const p = new Player(); p.start(kind); p.ffUntil(() => pred(p)); return { p, ...inputOf(p) } }
  const w1 = until('general', p => p.run!.tasks.find(t => t.id === 42)?.status === 'complete')
  assert.equal(w1.snapshot!.now!.title, 'Wave 1 is complete')
  assert.equal(w1.snapshot!.now!.detail, 'Tasks 41, 42 and 43 are closed. Wave 2 continues with rate limiting and the audit log.')
  assert.equal(w1.p.run!.tasks.find(t => t.id === 43)!.status, 'complete')
  // (r4) honest close line: Task 42 passed every gate, Task 44 has no deploy readiness result
  assert.ok(w1.p.run!.log.some(e => e.text === 'Task 42 closed with every gate passed'))
  const t44 = until('general', p => p.run!.tasks.find(t => t.id === 44)?.status === 'complete')
  assert.ok(t44.p.run!.log.some(e => e.text === 'Task 44 closed, every hard gate passed'))
  assert.ok(!t44.p.run!.log.some(e => e.text === 'Task 44 closed with every gate passed'))

  const audit = until('translation', p => p.run!.agents.find(a => a.id === 'in1')?.status === 'done')
  const now = audit.snapshot!.now!
  assert.equal(now.kind, 'working')
  assert.equal(now.title, 'Running the final audit')
  assert.equal(now.detail, 'The units are integrated and all 2,400 whole-program outputs match. The audit checks the records next.')
  assert.equal(audit.tree!.activity!.text, 'Running the final audit')
  assert.ok(!audit.p.run!.campaign!.units.some(u => u.state === 'verified'), 'every verified unit is integrated')
})

test('agents spawned in one step share the step clock as startedAt; only their events are 1 ms apart (crowd seats: see the next test)', () => {
  const { p, tree, snapshot } = at('general', 24, { crowd: 20 })
  const crowd = tree!.children.filter(c => /^x\d+$/u.test(c.id))
  assert.equal(crowd.length, 20)
  assert.deepEqual([...new Set(crowd.map(c => c.startedAt))], [p.run!.agents.find(a => a.id === 'x0')!.startedAt], 'one tie')
  assert.ok(crowd.every(c => c.startedAt <= Date.parse(snapshot!.at)))
  // the events keep the order the script made them in: x0 first, then x1, ... (segments, edges)
  const froms = snapshot!.team.history.filter(h => /^x\d+$/u.test(h.agentId)).map(h => Date.parse(h.from))
  assert.equal(froms.length, 20)
  for (let i = 1; i < froms.length; i++) assert.ok(froms[i]! > froms[i - 1]!, 'segment starts increase in spawn order')
})

/**
 * The crowd20-full picture (`parity/shots.cjs`: scn=general&at=24&speed=0.5&mode=full&crowd=20 at 1440x900,
 * taken 1.3 s after boot) through A03's real `derive` (its `assignSeats`). The map box is the one both
 * pictures draw at 1440x900 (round-3 crowd20-full: orchestrator at x 96, agent column at x 521, stations
 * 41 to 46 at y 113.5 to 608.5, 14 seats from y 75, pitch 44). What the mockup shows, top to bottom:
 * shard 1, the Python developer of 41 ("Running pytest tests/export -q"), shards 11 and 20, shard 2, the
 * Database developer of 43 ("Adding migration 0031_backfill_cursor"), shards 12 to 19, then "+9 more
 * working" (shards 3 to 10 and the Python developer the Test author handed 42 to). The crowd of one step
 * ties on startedAt, so assignment runs in id string order (x0, x1, x10 ... x19, x2 ... x9), each taking
 * the free seat nearest its station; the lingering Test author folds at once when the column is full.
 */
test('crowd20-full: the seat column the mockup shows (shards 1, 2, 11 to 20 seated in its order, 3 to 10 overflow)', () => {
  const timers = new FakeTimers()
  const src = new DevSource({ params: parseParams('scn=general&at=24&speed=0.5&mode=full&crowd=20'), timers })
  timers.advance(1300)
  const input = src.get()
  assert.equal(input.host.fullscreen, true)
  const ui: Partial<PaneUi> = { paneWidth: 1440, mapBox: { w: 764, h: 714 }, lingerMs: DEMO_LINGER.doneMs, failedLingerMs: DEMO_LINGER.failedMs }
  const expectSeats = (memo: ModelMemo, label: string): void => {
    const seats = memo.seats.seats
    const column = [...seats].filter(([, k]) => k >= 0).sort((a, b) => a[1] - b[1])
    assert.deepEqual(column.map(([, k]) => k), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], `${label}: 14 seats, all taken`)
    assert.deepEqual(column.map(([id]) => id), ['x0', 'd1', 'x10', 'x19', 'x1', 'd2', 'x11', 'x12', 'x13', 'x14', 'x15', 'x16', 'x17', 'x18'], `${label}: the mockup seat order`)
    const unseated = Array.from({ length: 20 }, (_, i) => 'x' + String(i)).filter(id => !((seats.get(id) ?? -1) >= 0))
    assert.deepEqual(unseated, ['x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9'], `${label}: shards 3 to 10 overflow`)
    assert.ok(!((seats.get('t1') ?? -1) >= 0) && !((seats.get('d3') ?? -1) >= 0), `${label}: the Test author folded, the Python developer of 42 has no seat`)
  }
  // the first paint with no replay (a fresh memo, as the mockup renders after its fast-forward)
  const fresh = derive(input, ui, src.clock(), null)
  expectSeats(fresh.memo, 'fresh')
  const nodes = fresh.view.map!.nodes
  const agentNode = (id: string) => nodes.find(n => n.kind === 'agent' && n.agentId === id)
  const d1 = agentNode('d1'); const d2 = agentNode('d2')
  assert.ok(d1 !== undefined && d1.kind === 'agent' && d1.name === 'Python developer' && d1.activity === 'Running pytest tests/export -q', 'seat 2: the Python developer of 41')
  assert.ok(d2 !== undefined && d2.kind === 'agent' && d2.name === 'Database developer' && d2.activity === 'Adding migration 0031_backfill_cursor', 'seat 6: the Database developer of 43')
  for (let i = 0; i < 20; i++) {
    const n = agentNode('x' + String(i))
    if (n !== undefined && n.kind === 'agent') assert.equal(n.activity, `Running test shard ${String(i + 1)} of 20`)
  }
  const chip = nodes.find(n => n.kind === 'chip' && n.key === 'chip:more')
  assert.ok(chip !== undefined && chip.kind === 'chip' && chip.text === '+9 more working', 'the overflow chip')
  // the first paint as the pane draws it with the replay (requests/A04.md item 14): the frames folded first, with the same interface state
  let memo: ModelMemo | null = null
  for (const f of src.replay().frames) memo = derive(f.input, ui, f.clock, memo).memo
  expectSeats(derive(input, ui, src.clock(), memo).memo, 'after the replay')
  src.dispose()
})
