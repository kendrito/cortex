process.env.TZ = 'UTC'
/**
 * A03 round r5-r1 (live wave 9 aw1 and the open fix lists of 2026-11-15):
 * L3-aw1 an agent interrupted by an EARLIER restart stays folded at the next pause; L7-aw1 a
 * workspace with no tasks is never past Planning and a stopped campaign without a host card still
 * shows the stopped card; L2-aw1 the Approval diamond is drawn passed only when no open task needs a
 * design approval; the orchestrator line while the kit is down and for an interrupted root; the
 * copy keys other packages asked for; a campaign paused after approval keeps its evidence.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentNode, AidlcSnapshot, PaneInput, Review, Task } from '../../src/contract/index.js'
import { CAMPAIGN, LANES, TIMELINE, campaignView, currentPhase, derive, designApprovalMissing } from '../../src/pane/model/index.js'
import type { DeriveResult, ModelMemo, PaneView, TaskLaneView, TrackPip } from '../../src/pane/model/index.js'
import { phasesFor } from '../../src/pane/model/vocab.js'
import { AT, PANE_STATES, campaignBlock, generalSnapshot, paneInput, task } from '../fixtures/contract/snapshots.js'
import { T0, node, treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }
const laneOf = (v: PaneView, k: string) => v.lanes.find(l => l.key === k) as TaskLaneView | undefined
const pip = (v: PaneView, key: string): TrackPip => v.track.pips.find(p => p.key === key)!
const withTree = (s: AidlcSnapshot, tree: AgentNode | null, full = false): PaneInput => ({ ...paneInput(s, full), tree })

// ---- L3-aw1: two restarts -------------------------------------------------------------------------

test('L3-aw1: an agent interrupted by an earlier restart stays folded at the next pause; only agents in flight read Paused', () => {
  const t1 = NOW - 120_000 // restart 1 (14:00:00, the root start: nothing started after it)
  const t2 = NOW - 5_000   // restart 2
  const early = T0 - 300_000
  const running = generalSnapshot()
  const paused = PANE_STATES.paused()
  // Every agent started before restart 1, so only what the pane saw tells the two pauses apart.
  const tree = (s: AidlcSnapshot, over: Record<string, Partial<AgentNode>>) =>
    treeFor(s, { d1: { startedAt: early }, d2: { startedAt: early }, r1: { startedAt: early }, ...over })
  const frames: [AidlcSnapshot, Record<string, Partial<AgentNode>>, number][] = [
    [running, {}, NOW - 180_000],
    [paused, { d1: { startedAt: early, status: 'interrupted', endedAt: t1 } }, NOW - 110_000],
    [running, { d1: { startedAt: early, status: 'interrupted', endedAt: t1 } }, NOW - 50_000],
    [paused, { d1: { startedAt: early, status: 'interrupted', endedAt: t1 }, d2: { startedAt: early, status: 'interrupted', endedAt: t2 } }, NOW],
  ]
  let memo: ModelMemo | null = null
  const views: PaneView[] = []
  for (const [s, over, at] of frames) {
    const r: DeriveResult = derive(withTree(s, tree(s, over)), {}, at, memo)
    views.push(r.view)
    memo = r.memo
  }
  const [, pause1, resumed, pause2] = views as [PaneView, PaneView, PaneView, PaneView]
  const d1At = (v: PaneView) => laneOf(v, 't:42')!.agents.find(a => a.id === 'd1')
  assert.equal(d1At(pause1)?.status, 'paused', 'restart 1: the developer in flight reads Paused')
  assert.equal(d1At(resumed), undefined, 'after the resume it folded')
  assert.equal(d1At(pause2), undefined, 'restart 2: the restart-1 developer stays folded')
  assert.equal(laneOf(pause2, 't:42')!.foldedText, laneOf(resumed, 't:42')!.foldedText, 'and counted as it was while the run went on')
  const d2 = laneOf(pause2, 't:43')!.agents.find(a => a.id === 'd2')
  assert.equal(d2?.status, 'paused', 'the agent in flight at restart 2 reads Paused')
  assert.equal(d2?.activity, 'Paused')
  const pausedAgents = pause2.lanes.flatMap(l => (l.kind === 'task' ? l.agents : [])).filter(a => a.status === 'paused').map(a => a.id).sort()
  assert.deepEqual(pausedAgents, ['d2', 'r1'], 'two agents were in flight at restart 2, so two read Paused')
})

test('L3-aw1: a pane that first sees the second pause folds an agent the run went on after', () => {
  const paused = PANE_STATES.paused()
  // Restart 1 ended d1 at 13:58; after the resume the reviewer started at 13:59:30; restart 2 ends d2 and r1.
  const tr = treeFor(paused, {
    d1: { startedAt: T0 - 600_000, status: 'interrupted', endedAt: T0 - 120_000 },
    d2: { startedAt: T0 - 600_000, status: 'interrupted', endedAt: NOW - 5_000 },
    r1: { startedAt: T0 - 30_000, status: 'interrupted', endedAt: NOW - 5_000 },
  }, { startedAt: T0 - 900_000 })
  for (const full of [false, true]) {
    const v = derive(withTree(paused, tr, full), full ? FULL : {}, NOW).view
    assert.ok(!laneOf(v, 't:42')!.agents.some(a => a.id === 'd1'), `the restart-1 developer is folded (full ${String(full)})`)
    assert.equal(laneOf(v, 't:43')!.agents.find(a => a.id === 'd2')?.status, 'paused')
    assert.equal(laneOf(v, 't:41')!.agents.find(a => a.id === 'r1')?.status, 'paused')
    if (full && v.map) {
      assert.ok(!v.map.nodes.some(n => n.key === 'a:d1'), 'no Paused map node for it')
      assert.ok(v.map.nodes.some(n => n.key === 'a:d2'))
    }
  }
  // An interrupted agent of the current pause with nothing started after it still reads Paused.
  const one = treeFor(paused, { d1: { status: 'interrupted', endedAt: NOW - 5_000 } })
  assert.equal(laneOf(derive(withTree(paused, one), {}, NOW).view, 't:42')!.agents.find(a => a.id === 'd1')?.status, 'paused')
})

// ---- L7-aw1: no tasks written -----------------------------------------------------------------------

const ALL_PASS = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS', audit: 'PASS' } as const

test('L7-aw1: a stopped campaign with no tasks is at Planning, later phases pending, and shows the stopped card', () => {
  const s = PANE_STATES.campaignStopped()
  s.run = { ...s.run!, state: 'paused', phase: null, ended_at: null }
  s.tasks = []
  s.done_count = 0
  s.now = null
  s.health.check = { ...s.health.check, result: 'passed', gates: { ...ALL_PASS } }
  const phases = phasesFor(s)
  assert.equal(phases[currentPhase(s, phases)]!.key, 'planning')
  const v = derive(paneInput(s), {}, NOW).view
  assert.equal(v.track.pips[v.track.current]!.key, 'planning')
  for (const key of ['implementation', 'validation', 'integration', 'deployment', 'audit']) {
    assert.equal(pip(v, key).state, 'pending', `${key} is not drawn passed`)
    assert.equal(pip(v, key).connector, false, `${key} keeps the pending line`)
  }
  assert.equal(v.now!.state, 'Planning')
  assert.equal(v.now!.title, 'Running the port as an ordinary task')
  assert.equal(v.now!.kind, 'working')
  // A run that ended (cancelled or failed) is not running the port: no fallback card; waiting and held still get it.
  for (const state of ['cancelled', 'failed', 'waiting_human', 'held'] as const) {
    const ended = state === 'cancelled' || state === 'failed'
    const card: PaneView['now'] = derive(paneInput({ ...s, run: { ...s.run!, state, ended_at: ended ? AT : null } }), {}, NOW).view.now
    assert.equal(card?.title ?? null, ended ? null : 'Running the port as an ordinary task', state)
  }
})

test('L7-aw1: with no tasks the phase follows the project check up to Planning only; a tasks block that could not be read is not empty', () => {
  const s = generalSnapshot()
  s.run = { ...s.run!, phase: null }
  s.tasks = []
  s.health.check = { ...s.health.check, gates: { ...ALL_PASS } }
  const phases = phasesFor(s)
  const at = (snap: AidlcSnapshot) => phases[currentPhase(snap, phases)]!.key
  assert.equal(at(s), 'planning')
  s.health.check = { ...s.health.check, gates: { intake: 'PASS', design: 'FAIL' } }
  assert.equal(at(s), 'design', 'a failing gate before Planning still decides')
  // Tasks done earlier, or a tasks block the host could not read: the project check decides as before.
  const done = generalSnapshot()
  done.run = { ...done.run!, phase: null }
  done.tasks = []
  done.done_count = 6
  done.health.check = { ...done.health.check, gates: { ...ALL_PASS } }
  assert.equal(at(done), 'audit')
  const unread = generalSnapshot()
  unread.run = { ...unread.run!, phase: null }
  unread.tasks = null
  unread.health.unavailable = { tasks: { code: 'parse', message: 'aidlc/tasks could not be read' } }
  unread.health.check = { ...unread.health.check, gates: { ...ALL_PASS } }
  assert.equal(at(unread), 'audit')
})

test('L7-aw1: the stopped card fallback is never made for a finished run, and a host card wins', () => {
  const s = PANE_STATES.campaignStopped()
  s.run = { ...s.run!, state: 'finished' }
  assert.equal(derive(paneInput(s), {}, NOW).view.now, null)
  const general = generalSnapshot()
  general.now = null
  general.run = { ...general.run!, state: 'cancelled', ended_at: AT }
  assert.equal(derive(paneInput(general), {}, NOW).view.now, null, 'no detection stopped: no card')
})

// ---- L2-aw1: the Approval diamond -------------------------------------------------------------------

const approve: Review = { gate: 'design', state: 'approve', verdict: 'approve', sealed_at: AT, mode: 'human' }
const standard = (over: Partial<Task> = {}) => (t: Task): Task => ({ ...t, scope: 'Standard', ...over })

test('L2-aw1: implementation phase, record mode, no design review: the diamond is not drawn passed', () => {
  const s = generalSnapshot()
  s.tasks = s.tasks!.map(t => ({ ...standard()(t), status: 'pending' as const, since: null }))
  s.team = { ...s.team, live: [] }
  assert.equal(s.config!.design_approval, 'record')
  assert.equal(designApprovalMissing(s), true)
  const v = derive(paneInput(s), {}, NOW).view
  assert.ok(v.track.current > v.track.pips.findIndex(p => p.key === 'approval'), 'the diamond is behind the current phase')
  const d = pip(v, 'approval')
  assert.equal(d.state, 'pending')
  assert.equal(d.aria, 'Design approval: not approved yet')
  assert.equal(d.title, 'Approval: not approved yet')
  assert.equal(d.connector, false, 'pending connector')
  assert.equal(d.unknown, false, 'the no-result mark is for gates only')
  // Every open Standard task has an approving design review: passed.
  s.tasks = s.tasks.map(t => ({ ...t, reviews: [approve] }))
  assert.equal(designApprovalMissing(s), false)
  assert.equal(pip(derive(paneInput(s), {}, NOW).view, 'approval').state, 'pass')
})

test('L2-aw1: a machine review is not a human approval: a headless approving design review leaves the diamond pending', () => {
  const s = generalSnapshot()
  s.tasks = s.tasks!.map(t => ({ ...standard()(t), status: 'pending' as const, since: null, reviews: [{ ...approve, mode: 'headless' as const }] }))
  s.team = { ...s.team, live: [] }
  assert.equal(designApprovalMissing(s), true)
  const d = pip(derive(paneInput(s), {}, NOW).view, 'approval')
  assert.equal(d.state, 'pending')
  assert.equal(d.aria, 'Design approval: not approved yet')
  // A review with no reviewer mode is not a person either (the kit reads the mode line).
  s.tasks = s.tasks.map(t => ({ ...t, reviews: [{ ...approve, mode: null }] }))
  assert.equal(designApprovalMissing(s), true)
  // The person approves as well: passed.
  s.tasks = s.tasks.map(t => ({ ...t, reviews: [{ ...approve, mode: 'headless' as const }, approve] }))
  assert.equal(designApprovalMissing(s), false)
  assert.equal(pip(derive(paneInput(s), {}, NOW).view, 'approval').aria, 'Design approval: passed')
})

test('L2-aw1: the diamond rule by mode, scope and open approvals', () => {
  const s = generalSnapshot()
  assert.equal(designApprovalMissing(s), false, 'scopes the kit does not judge need nothing')
  // An open design approval for an open task.
  const open = generalSnapshot()
  open.approvals = [{ id: 'design:42', nonce: 'n', kind: 'design', task: 42, gate: 'design', run: null, node: null, question: null, options: [], command: null }]
  assert.equal(designApprovalMissing(open), true)
  // Status mode: a started Standard task passed the document check; one not started has not.
  const status = generalSnapshot()
  status.config = { ...status.config!, design_approval: 'status' }
  status.tasks = status.tasks!.map(t => (t.status === 'pending' ? t : standard()(t)))
  assert.equal(designApprovalMissing(status), false)
  status.tasks = status.tasks.map(t => (t.id === 44 ? standard()(t) : t))
  assert.equal(designApprovalMissing(status), true)
  // Architectural always needs the record, started or not.
  const arch = generalSnapshot()
  arch.config = { ...arch.config!, design_approval: 'status' }
  arch.tasks = arch.tasks!.map(t => (t.id === 41 ? standard({ scope: 'Architectural' })(t) : t))
  assert.equal(designApprovalMissing(arch), true)
  // Complete and abandoned tasks need nothing; off mode has no diamond.
  const closed = generalSnapshot()
  closed.tasks = closed.tasks!.map(t => ({ ...standard()(t), status: t.id % 2 ? 'complete' as const : 'abandoned' as const }))
  assert.equal(designApprovalMissing(closed), false)
  const off = generalSnapshot()
  off.config = { ...off.config!, design_approval: 'off' }
  off.tasks = off.tasks!.map(standard())
  assert.equal(designApprovalMissing(off), false)
  assert.ok(!derive(paneInput(off), {}, NOW).view.track.pips.some(p => p.human))
})

// ---- Orchestrator line ------------------------------------------------------------------------------

const root = (status: AgentNode['status']): AgentNode => ({ ...node('session-1', { parentId: null, depth: 0, label: 'Orchestrator', status, activity: null }), children: [] })

test('requests A11 21: while the kit is down and the run is open, the orchestrator waits for the AIDLC kit', () => {
  const s = PANE_STATES.kitProblem()
  for (const status of ['idle', 'interrupted', 'running'] as const) {
    for (const running of [true, false]) {
      const inp = { ...withTree(s, root(status)), session: { ...paneInput(s).session, running } }
      const o = derive(inp, {}, NOW).view.orch
      assert.equal(o.activity, 'Waiting for the AIDLC kit', `${status}, session running ${String(running)}`)
      assert.equal(o.status, 'running')
    }
  }
  const paused = PANE_STATES.kitProblem()
  paused.run = { ...paused.run!, state: 'paused' }
  assert.equal(derive(withTree(paused, root('idle')), {}, NOW).view.orch.activity, 'Paused')
  const finished = PANE_STATES.kitProblem()
  finished.run = { ...finished.run!, state: 'finished', ended_at: AT }
  assert.equal(derive(withTree(finished, root('idle')), {}, NOW).view.orch.status, 'done')
})

test('requests A20 31: an interrupted root reads Paused, whatever the session row says', () => {
  const s = generalSnapshot()
  s.team = { ...s.team, live: [] }
  for (const running of [true, false]) {
    const inp = { ...withTree(s, root('interrupted')), session: { ...paneInput(s).session, running } }
    const v = derive(inp, {}, NOW).view
    assert.equal(v.orch.status, 'paused', `session running ${String(running)}`)
    assert.equal(v.orch.activity, 'Paused')
    assert.equal(v.orch.statusWord, 'paused')
  }
  // A person-facing wait still reads waiting.
  const waiting = PANE_STATES.approval()
  assert.equal(derive(withTree(waiting, root('interrupted')), {}, NOW).view.orch.status, 'waiting')
  // The next turn start: running again.
  assert.equal(derive(withTree(s, root('running')), {}, NOW).view.orch.status, 'running')
})

// ---- Copy keys and the campaign block -------------------------------------------------------------

test('copy keys asked for by A08b, A08c and A08d', () => {
  assert.equal(LANES.heading, 'Tasks')
  assert.equal(TIMELINE.barsLabel, 'Agent timeline. Use arrow keys to move between bars.')
  assert.equal(CAMPAIGN.evidenceUnread, 'not read yet')
})

test('requests A08d 19: a campaign paused or cancelled after approval keeps its evidence tiles', () => {
  for (const stage of ['paused', 'cancelled'] as const) {
    const c = { ...campaignBlock(), stage }
    const v = campaignView(c)
    assert.ok(v.evidence, `${stage} after approval: evidence`)
    assert.equal(v.beforeApproval, null)
    const before = { ...c, totals: { ...c.totals, captured: 0, in_progress: 0, verified: 0, integrated: 0, parked: 0, failed: 0, stale: 0, queued: 214 } }
    assert.equal(campaignView(before).evidence, null, `${stage} before any unit left the queue: no evidence`)
  }
  assert.ok(campaignView(campaignBlock()).evidence, 'running')
  assert.equal(campaignView({ ...campaignBlock(), stage: 'design' }).evidence, null)
})

test('the fixture task helper still has an unjudged scope (harness pictures do not move)', () => {
  assert.equal(task(41).scope, 'export')
})
