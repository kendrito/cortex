process.env.TZ = 'UTC'
/**
 * A09 parity round 2 fixes (notes/A03.md round 7): linger windows from the source, agents the tree
 * dropped, the first-paint handoff age, the paused retry word, empty lines, spawn order and the
 * activity list as the mockup's event log.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentNode, AgentTag, AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { EMPTY, LOG, buildLog, derive } from '../../src/pane/model/index.js'
import type { PaneUi, PaneView, TaskLaneView } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, gates, generalSnapshot, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { T0, treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULL = (w = 1440, h = 900): Partial<PaneUi> => ({ paneWidth: w, mapBox: { w: w - 656, h: h - 121 } })

function input(snap: AidlcSnapshot | null, opts: { full?: boolean; tree?: PaneInput['tree'] } = {}): PaneInput {
  const p = paneInput(snap, opts.full ?? false)
  return { ...p, tree: opts.tree === undefined ? (snap ? treeFor(snap) : null) : opts.tree }
}
const liveTag = (agentId: string, station: string | null, over: Partial<AgentTag> = {}): AgentTag => ({
  agentId, role: 'python-developer', display: 'Python developer', glyph: 'code', station, gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null, ...over,
})
const laneOf = (v: PaneView, k: string) => v.lanes.find(l => l.key === k) as TaskLaneView | undefined
const iso = (ms: number) => new Date(ms).toISOString()

test('linger windows follow the source (PaneUi.lingerMs / failedLingerMs): the dev clock passes 6 and 60 script seconds', () => {
  const s = generalSnapshot()
  const tree = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 5000 } })
  // The product folds after 20 s; the harness (24x clock) passes DEMO_LINGER, 144,000 / 1,440,000 ms.
  const demo: Partial<PaneUi> = { lingerMs: 144000, failedLingerMs: 1440000 }
  assert.ok(!laneOf(derive(input(s, { tree }), {}, NOW + 60000).view, 't:42')!.agents.some(a => a.id === 'd1'))
  const long = derive(input(s, { tree }), demo, NOW + 60000).view
  assert.ok(laneOf(long, 't:42')!.agents.some(a => a.id === 'd1' && a.linger), 'still lingering inside the source window')
  assert.equal(laneOf(long, 't:42')!.foldedText, '', 'no "n done" while it lingers')
  assert.equal(long.wakeAt, NOW - 5000 + 144000 + 1, 'the fold wakes at the end of the source window')
  const later = laneOf(derive(input(s, { tree }), demo, NOW + 140000).view, 't:42')!
  assert.deepEqual([later.agents.some(a => a.id === 'd1'), later.foldedText], [false, '1 done'])
  // Failed agents: the source's window too.
  s.team.live.push(liveTag('d9', 'task:42', { role: 'tester', display: 'Tester', glyph: 'test' }))
  const failed = treeFor(s, { d9: { status: 'failed', endedAt: NOW - 1000, lastError: '2 failed' } })
  assert.ok(laneOf(derive(input(s, { tree: failed }), demo, NOW + 600000).view, 't:42')!.agents.some(a => a.id === 'd9' && a.failed))
  assert.ok(!laneOf(derive(input(s, { tree: failed }), {}, NOW + 61000).view, 't:42')!.agents.some(a => a.id === 'd9'), 'the product folds it after 60 s')
  // A non-finite window never folds by time (no wake for it): the agent leaves when the source drops it.
  const inf: Partial<PaneUi> = { lingerMs: Infinity, failedLingerMs: Infinity }
  const r = derive(input(s, { tree }), inf, NOW + 3_600_000)
  assert.ok(laneOf(r.view, 't:42')!.agents.some(a => a.id === 'd1' && a.linger))
  assert.ok(r.view.wakeAt == null || Number.isFinite(r.view.wakeAt))
  // Without a tree, an agent only in the history has folded under a non-finite window, and counts.
  const s2 = generalSnapshot()
  s2.team.history.push({ agentId: 'x6', role: 'test-author', display: 'Test author', station: 'task:42', from: iso(NOW - 60000), to: iso(NOW - 5000), outcome: 'done', parent: 'root', retryOf: null })
  const l42 = laneOf(derive(input(s2, { tree: null }), inf, NOW).view, 't:42')!
  assert.deepEqual([l42.agents.some(a => a.id === 'x6'), l42.foldedText], [false, '2 done'])
})

test('a tree source is authoritative: an agent the tree no longer holds is gone without a count', () => {
  const s = generalSnapshot()
  // t1 ended at 13:54 on task 42 and the tree does not hold it (a host keeps the ended agents it counts).
  const v = derive(input(s), {}, NOW).view
  assert.equal(laneOf(v, 't:42')!.foldedText, '')
  assert.ok(!laneOf(v, 't:42')!.agents.some(a => a.id === 't1'))
})

test('a source that folds (non-finite window) drops a folded agent from its tree: its history segment counts it (requests/A04.md 13)', () => {
  // The tree does not hold t1; the history keeps its done segment on task 42 (generalSnapshot).
  const s = generalSnapshot()
  assert.ok(s.team.history.some(h => h.agentId === 't1' && h.station === 'task:42' && h.outcome === 'done'))
  const inf: Partial<PaneUi> = { lingerMs: Infinity, failedLingerMs: Infinity }
  const l42 = laneOf(derive(input(s), inf, NOW).view, 't:42')!
  assert.ok(!l42.agents.some(a => a.id === 't1'), 'no row for the folded agent')
  assert.equal(l42.foldedText, '1 done')
  // The same input with the product windows: the tree is authoritative, no count.
  const d42 = laneOf(derive(input(s), {}, NOW).view, 't:42')!
  assert.deepEqual([d42.agents.some(a => a.id === 't1'), d42.foldedText], [false, ''])
})

test('the first paint shows a handoff of the last two steps (mockup r.step - handoffFrom.step < 2), judged by its edge time', () => {
  const s = generalSnapshot()
  // Times after 14:01 up to the snapshot (14:02): one step, so the handoff is new enough.
  s.team.edges = s.team.edges.map(e => (e.to === 'd1' ? { ...e, at: '2026-11-13T14:01:00.000Z' } : e))
  let r = derive(input(s), {}, NOW)
  const fromOf = (v: PaneView, lane: string, id: string) => laneOf(v, lane)!.agents.find(a => a.id === id)!.from
  assert.equal(fromOf(r.view, 't:42', 'd1'), 'from Test author')
  assert.equal(fromOf(r.view, 't:43', 'd2'), null, 'the 13:58 handoff is older than two steps')
  // The next revision is the second step after it: the tag goes.
  const next = structuredClone(s)
  next.rev += 1
  r = derive(input(next), {}, NOW + 1000, r.memo)
  assert.equal(fromOf(r.view, 't:42', 'd1'), null)
  // A handoff at the snapshot's own step is new.
  const atStep = structuredClone(s)
  atStep.team.edges = atStep.team.edges.map(e => (e.to === 'd1' ? { ...e, at: AT } : e))
  assert.equal(fromOf(derive(input(atStep), {}, NOW).view, 't:42', 'd1'), 'from Test author')
})

test('a run first seen paused keeps the retry word: a paused agent of attempt 2 is the task\'s retry (9.6, mockup)', () => {
  const l43 = laneOf(derive(input(PANE_STATES.paused()), {}, NOW).view, 't:43')!
  assert.deepEqual([l43.word, l43.tone], ['Retrying, attempt 2', 'ink2'])
  assert.equal(l43.agents[0]!.activity, 'Paused')
  // Not paused: a lingering interrupted agent of attempt 2 is no retry.
  const s = generalSnapshot()
  const t = treeFor(s, { d2: { status: 'interrupted', endedAt: NOW - 1000 } })
  assert.notEqual(laneOf(derive(input(s, { tree: t }), {}, NOW).view, 't:43')!.word, 'Retrying, attempt 2')
})

test('a stopped campaign without tasks shows no empty-lanes sentence (mockup renderLanes: general runs only)', () => {
  const s = PANE_STATES.campaignStopped()
  s.tasks = []
  assert.equal(derive(input(s), {}, NOW).view.laneEmpty, null)
  const g = generalSnapshot()
  g.tasks = []
  assert.equal(derive(input(g), {}, NOW).view.laneEmpty, EMPTY.lanes)
})

test('a plan that is not written yet reads the ordinary empty line, not "Not available" (mockup planColumn)', () => {
  const v = derive(input(PANE_STATES.approval(), { full: true }), FULL(), NOW).view
  assert.equal(v.plan.empty, EMPTY.plan)
  assert.equal(v.plan.unavailable.tasks, null)
  const s = PANE_STATES.approval()
  s.health.unavailable = { tasks: { code: 'parse', message: 'aidlc/tasks could not be read' } }
  assert.equal(derive(input(s, { full: true }), FULL(), NOW).view.plan.empty, 'Not available: aidlc/tasks could not be read')
})

test('agents spawned at the same time keep the source order in a lane (mockup renderAgentRows), not the id order', () => {
  const s = generalSnapshot()
  const over: Record<string, Partial<AgentNode>> = {}
  for (let i = 0; i < 13; i++) {
    s.team.live.push(liveTag('x' + String(i), 'task:41', { role: 'tester', display: 'Tester', glyph: 'test' }))
    over['x' + String(i)] = { startedAt: T0 + 60000 }
  }
  const l41 = laneOf(derive(input(s, { tree: treeFor(s, over) }), {}, NOW).view, 't:41')!
  assert.deepEqual(l41.agents.map(a => a.id), ['r1', 'x0', 'x1', 'x2'])
})

test('activity list: the mockup\'s words, work gates only, a failed attempt without its number', () => {
  assert.equal(LOG.gateFailedAttempt(43, 'Implementation'), 'Task 43: Implementation failed')
  const s = generalSnapshot()
  s.tasks![0] = { ...s.tasks![0]!, gates: gates({ intake: 'pass', design: 'pass', planning: 'fail', implementation: 'pass', audit: 'pass' }) }
  const texts = buildLog(s, []).map(e => e.text)
  assert.ok(texts.includes('Task 43: Implementation failed'))
  assert.ok(!texts.some(t => /failed, attempt/u.test(t)))
  assert.ok(texts.includes('Task 41: Implementation passed'))
  assert.ok(texts.includes('Task 41: Planning failed'), 'a failure of a plan gate is a line')
  assert.ok(!texts.some(t => /: (Intake|Design|Planning|Audit) passed$/u.test(t)), 'plan and run checks are not per-task lines')
  // A question logs nothing; a campaign's design approval says so.
  assert.ok(!buildLog(PANE_STATES.question(), []).some(e => e.kind === 'you'))
  const camp = translationSnapshot()
  camp.approvals = PANE_STATES.approval().approvals
  camp.now = { ...PANE_STATES.approval().now! }
  assert.equal(buildLog(camp, []).find(e => e.kind === 'you')!.text, 'Campaign design approval requested')
  // The run's end is the newest line.
  assert.equal(buildLog(PANE_STATES.finished(), [])[0]!.text, 'Run complete, every hard gate passed')
  // While the kit is down, the first paint invents no check line for the gate in flight (R5): only a
  // kept check line stays (the outage test below).
  const kit = generalSnapshot()
  kit.kit = { ...kit.kit, ok: false }
  kit.tasks![1] = { ...kit.tasks![1]!, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'unknown' }) }
  assert.ok(!buildLog(kit, []).some(e => e.text === 'Task 42: checking Implementation'))
})

test('activity list: lines at the same time follow the mockup\'s event order', () => {
  const s = generalSnapshot()
  s.tasks![0] = { ...s.tasks![0]!, status: 'complete', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'pass', integration: 'pass', deployment: 'skip', audit: 'pass' }) }
  s.tasks![1] = { ...s.tasks![1]!, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'running' }) }
  const texts = buildLog(s, []).map(e => e.text)
  const above = (a: string, b: string) => assert.ok(texts.indexOf(a) >= 0 && texts.indexOf(b) >= 0 && texts.indexOf(a) < texts.indexOf(b), `"${a}" above "${b}"`)
  const skip = LOG.gateResult(41, 'Deploy readiness', 'skip')
  above('Task 42: checking Implementation', 'Task 41 closed, every hard gate passed')
  above('Task 41 closed, every hard gate passed', skip)
  above(skip, 'Task 41: Integration passed')
  // Open tasks: the later task's check is older than the earlier task's result.
  const o = generalSnapshot()
  o.tasks![0] = { ...o.tasks![0]!, status: 'review', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'pass' }) }
  const ot = buildLog(o, []).map(e => e.text)
  assert.ok(ot.indexOf('Task 41: Validation passed') >= 0 && ot.indexOf('Task 41: Validation passed') < ot.indexOf('Task 43: retrying Implementation, attempt 2'))
  // A handoff is logged after the start of the agent it hands to (names from the history).
  const ht = buildLog(generalSnapshot(), []).map(e => e.text)
  assert.ok(ht.indexOf('Test author handed off to Python developer') >= 0 && ht.indexOf('Test author handed off to Python developer') < ht.indexOf('Python developer started on Task 42'))
})

test('activity list: lines stay after their state moves on, as the mockup\'s event log', () => {
  // A check that passed keeps its "checking" line.
  const a = generalSnapshot()
  a.tasks![0] = { ...a.tasks![0]!, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'running' }) }
  const b = structuredClone(a)
  b.rev += 1
  b.at = iso(NOW + 60000)
  b.tasks![0]!.gates = b.tasks![0]!.gates.map(g => (g.key === 'validation' ? { ...g, status: 'pass' as const, as_of: iso(NOW + 60000) } : g))
  let r = derive(input(a), {}, NOW)
  r = derive(input(b), {}, NOW + 60000, r.memo)
  const t1 = r.view.log.map(e => e.text)
  assert.ok(t1.includes('Task 41: checking Validation') && t1.includes('Task 41: Validation passed'))
  assert.ok(!buildLog(b, []).some(e => e.text === 'Task 41: checking Validation'), 'one snapshot alone cannot prove it')
  // An approval request stays, and the approval that closed while the run moved on is "approved by you".
  const ap = PANE_STATES.approval()
  let q = derive(input(ap), {}, NOW)
  assert.ok(q.view.log.some(e => e.text === 'Design approval requested' && e.kind === 'you'))
  const planned = structuredClone(ap)
  planned.rev += 1
  planned.approvals = []
  planned.now = { ...planned.now!, key: 'working:plan', kind: 'working', title: 'Writing the plan', actions: [], ask: null }
  planned.run = { ...planned.run!, state: 'running', phase: 'planning' }
  q = derive(input(planned), {}, NOW + 1000, q.memo)
  assert.deepEqual(q.view.log.filter(e => e.kind === 'you').map(e => e.text), ['Design approved by you', 'Design approval requested'])
  // The same snapshot again gives the same list: nothing approved twice.
  const again = derive(input(structuredClone(planned)), {}, NOW + 2000, q.memo).view.log
  assert.deepEqual(again.map(e => e.key), q.view.log.map(e => e.key))
  // A unit parked while the pane watched gets its line; one parked before the first paint has no time
  // and no line of its own (the first paint counts them in one line, log-first-load.test.ts).
  const c1 = translationSnapshot()
  assert.ok(!buildLog(c1, []).some(e => /parked and bridged|^\S+ parked$/u.test(e.text)))
  let cr = derive(input(c1), {}, NOW)
  const c2 = structuredClone(c1)
  c2.rev += 1
  c2.at = iso(NOW + 5000)
  c2.campaign!.parked = [...c2.campaign!.parked, { id: 'poly::clip_ring', index: 12, name: 'poly::clip_ring', module: 'poly', reason: 'Recursion depth differs on 3 inputs', bridge: 'FFI stub' }]
  cr = derive(input(c2), {}, NOW + 5000, cr.memo)
  assert.equal(cr.view.log[0]!.text, 'poly::clip_ring parked and bridged through FFI')
  // A new run starts a new list: run 1's kept lines do not come through.
  const other = structuredClone(b)
  other.rev += 1
  other.run = { ...b.run!, id: 'run-2' }
  const ol = derive(input(other), {}, NOW + 60000, r.memo).view.log.map(e => e.text)
  assert.ok(ol.includes('Task 41: Validation passed'))
  assert.ok(!ol.includes('Task 41: checking Validation'), 'the check was only kept for run 1')
  const planned2 = structuredClone(planned)
  planned2.rev += 1
  planned2.run = { ...planned.run!, id: 'run-2' }
  const pl = derive(input(planned2), {}, NOW + 3000, q.memo).view.log
  assert.ok(!pl.some(e => e.text === 'Design approval requested'), 'no request line from run 1')
  assert.ok(!pl.some(e => e.text === 'Design approved by you'), 'no approval carried from run 1')
})

test('activity list: a closed approval is carried while the phase lags, approved once, and request changes is no approval', () => {
  const ap = PANE_STATES.approval()
  const step = (s: AidlcSnapshot, over: (x: AidlcSnapshot) => void): AidlcSnapshot => { const n = structuredClone(s); n.rev += 1; over(n); return n }
  const working = (n: AidlcSnapshot, phase: NonNullable<AidlcSnapshot['run']>['phase'], key: string) => {
    n.approvals = []
    n.now = { ...n.now!, key, kind: 'working', title: 'Working', actions: [], ask: null }
    n.run = { ...n.run!, state: 'running', phase }
  }
  const approvedCount = (v: PaneView) => v.log.filter(e => e.text === 'Design approved by you').length
  // Approved: the approvals record closes first while the state file still reads 'approval'.
  let r = derive(input(ap), {}, NOW)
  const lag = step(ap, n => working(n, 'approval', 'working:approval'))
  r = derive(input(lag), {}, NOW + 1000, r.memo)
  assert.equal(approvedCount(r.view), 0, 'not approved while the phase lags')
  const again = derive(input(structuredClone(lag)), {}, NOW + 1500, r.memo)
  assert.deepEqual(again.view.log.map(e => e.key), r.view.log.map(e => e.key), 'carrying is idempotent')
  const plan = step(lag, n => working(n, 'planning', 'working:plan'))
  r = derive(input(plan), {}, NOW + 2000, again.memo)
  assert.equal(approvedCount(r.view), 1)
  const later = step(plan, n => { n.at = iso(NOW + 9000) })
  r = derive(input(later), {}, NOW + 9000, r.memo)
  assert.equal(approvedCount(r.view), 1, 'approved once')
  assert.equal(approvedCount(derive(input(structuredClone(later)), {}, NOW + 9500, r.memo).view), 1, 'idempotent after the line')
  // Request changes: back to design, no line; the second approval, approved, gives one line.
  let c = derive(input(ap), {}, NOW)
  const redesign = step(ap, n => working(n, 'design', 'working:design'))
  c = derive(input(redesign), {}, NOW + 1000, c.memo)
  assert.equal(approvedCount(c.view), 0, 'request changes is no approval')
  const second = step(ap, n => { n.rev = redesign.rev + 1; n.at = iso(NOW + 5000); n.now = { ...n.now!, at: iso(NOW + 5000), title: 'The revised design is ready for your approval' } })
  c = derive(input(second), {}, NOW + 5000, c.memo)
  assert.equal(approvedCount(c.view), 0)
  const done = step(second, n => { n.at = iso(NOW + 6000); working(n, 'planning', 'working:plan') })
  c = derive(input(done), {}, NOW + 6000, c.memo)
  assert.equal(approvedCount(c.view), 1)
  // The request line is logged once per run (mockup: the revised approval logs no request line), at the first time.
  const asked = Date.parse(ap.now!.at)
  const requests = (v: PaneView, text = 'Design approval requested') => v.log.filter(e => e.text === text)
  assert.deepEqual(requests(c.view).map(e => e.at), [asked], "one request line, at the first approval's time")
  // The harness case: the revised approval has its own Now key (to-contract 'approval:' + title).
  const revisedKey = 'approval:The revised design is ready for your approval'
  const flow = (first: AidlcSnapshot, text: string) => {
    let h = derive(input(first), {}, NOW)
    const back = step(first, n => working(n, 'design', 'working:design'))
    h = derive(input(back), {}, NOW + 1000, h.memo)
    const revised = step(first, n => { n.rev = back.rev + 1; n.at = iso(NOW + 5000); n.now = { ...n.now!, key: revisedKey, at: iso(NOW + 5000), title: 'The revised design is ready for your approval' } })
    h = derive(input(revised), {}, NOW + 5000, h.memo)
    assert.deepEqual(requests(h.view, text).map(e => e.at), [Date.parse(first.now!.at)], 'the revised approval adds no request line')
    assert.equal(derive(input(structuredClone(revised)), {}, NOW + 5500, h.memo).view.log.filter(e => e.text === text).length, 1, 'idempotent')
    const fin = step(revised, n => { n.at = iso(NOW + 6000); working(n, 'planning', 'working:plan') })
    h = derive(input(fin), {}, NOW + 6000, h.memo)
    assert.deepEqual(requests(h.view, text).map(e => e.at), [Date.parse(first.now!.at)])
    assert.equal(approvedCount(h.view), 1, 'the revised approval is approved by you once')
    return h
  }
  flow(ap, 'Design approval requested')
  // A campaign: one 'Campaign design approval requested' line through the same flow.
  const camp = translationSnapshot()
  camp.approvals = ap.approvals
  camp.now = { ...ap.now! }
  camp.run = { ...camp.run!, state: 'waiting_human', phase: 'approval' }
  const cf = flow(camp, 'Campaign design approval requested')
  assert.ok(!cf.view.log.some(e => e.text === 'Design approval requested'))
})

test('activity list: a replay to the approval step after 60+ newer lines shows the request line once, at its own time', () => {
  const ap = PANE_STATES.approval()
  const asked = Date.parse(ap.now!.at)
  const requests = (v: PaneView) => v.log.filter(e => e.text === 'Design approval requested')
  let r = derive(input(ap), {}, NOW)
  assert.deepEqual(requests(r.view).map(e => e.at), [asked])
  // The run moves on and logs 70 newer lines: the request line is pushed out of the kept 60.
  const busy = structuredClone(ap)
  busy.rev += 1
  busy.at = iso(NOW + 200000)
  busy.approvals = []
  busy.now = { ...busy.now!, key: 'working:plan', kind: 'working', title: 'Writing the plan', actions: [], ask: null, at: iso(NOW + 200000) }
  busy.run = { ...busy.run!, state: 'running', phase: 'planning' }
  for (let i = 0; i < 70; i++) {
    busy.team.history.push({ agentId: `b${String(i)}`, role: 'planner', display: 'Planner', station: null, from: iso(NOW + 10000 + i * 1000), to: iso(NOW + 10500 + i * 1000), outcome: 'done', parent: 'root', retryOf: null })
  }
  r = derive(input(busy), {}, NOW + 200000, r.memo)
  assert.equal(r.view.log.length, 60)
  assert.equal(requests(r.view).length, 0, 'pushed out by the newer lines')
  // The harness replays the same run back to the approval step: the request line again, once.
  const replay = structuredClone(ap)
  replay.rev = busy.rev + 1
  r = derive(input(replay), {}, NOW, r.memo)
  assert.deepEqual(requests(r.view).map(e => e.at), [asked], 'exactly one request line, at its own time')
  assert.ok(!r.view.log.some(e => e.at >= NOW + 10000), 'the newer lines of the later step are gone')
  // Idempotent: the same snapshot again keeps one line.
  assert.equal(requests(derive(input(structuredClone(replay)), {}, NOW + 500, r.memo).view).length, 1)
})

test('activity list: a gate that read unknown before the kit went down gets no invented check line', () => {
  const s = generalSnapshot()
  s.tasks![1] = { ...s.tasks![1]!, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'unknown' }) }
  let r = derive(input(s), {}, NOW)
  const before = r.view.log.filter(e => e.text.startsWith('Task 42: ')).map(e => e.text)
  assert.ok(before.includes(LOG.gateResult(42, 'Implementation', 'unknown')))
  const down = structuredClone(s)
  down.rev += 1
  down.kit = { ...down.kit, ok: false }
  r = derive(input(down), {}, NOW + 1000, r.memo)
  const texts = r.view.log.map(e => e.text)
  assert.ok(!texts.includes('Task 42: checking Implementation'), 'no checking line during the outage')
  assert.ok(texts.includes(LOG.gateResult(42, 'Implementation', 'unknown')))
  // A gate seen running before the outage keeps its check line (its time too), and adds no "No result".
  const run = structuredClone(s)
  run.tasks![1]!.gates = run.tasks![1]!.gates.map(g => (g.key === 'implementation' ? { ...g, status: 'running' as const } : g))
  let k = derive(input(run), {}, NOW)
  const line = k.view.log.find(e => e.text === 'Task 42: checking Implementation')!
  const out = structuredClone(run)
  out.rev += 1
  out.kit = { ...out.kit, ok: false }
  out.tasks![1]!.gates = out.tasks![1]!.gates.map(g => (g.key === 'implementation' ? { ...g, status: 'unknown' as const, as_of: iso(NOW + 30000) } : g))
  k = derive(input(out), {}, NOW + 30000, k.memo)
  assert.deepEqual(k.view.log.find(e => e.key === line.key), line)
  assert.ok(!k.view.log.some(e => e.text === LOG.gateResult(42, 'Implementation', 'unknown')))
})
