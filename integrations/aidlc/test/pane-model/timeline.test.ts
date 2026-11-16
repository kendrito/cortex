process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentSegment, TeamEdge } from '../../src/contract/index.js'
import { LANE_REUSE_MS, MAX_AGENT_LANES, segmentText, timelineBase, timelineFrame, timelineModel } from '../../src/pane/model/index.js'
import type { TimelineAgent, TimelineInput } from '../../src/pane/model/index.js'
import * as ref from './mockup-ref.js'

const T0 = Date.UTC(2026, 10, 13, 14, 0, 0)
const min = (m: number) => T0 + m * 60000
const iso = (ms: number) => new Date(ms).toISOString()

function seg(agentId: string, from: number, to: number | null, outcome: AgentSegment['outcome'], station: string | null = 'task:42', extra: Partial<AgentSegment> = {}): AgentSegment {
  return { agentId, role: 'python-developer', display: 'Python developer', station, from: iso(from), to: to == null ? null : iso(to), outcome, parent: 'root', retryOf: null, ...extra }
}

function input(history: AgentSegment[], agents: TimelineAgent[], now: number, edges: TeamEdge[] = []): TimelineInput {
  return { history, edges, agents, runStart: T0, runEnd: null, orch: 'running', now }
}

test('first-fit lanes reuse a lane only after its occupant ended more than 13 minutes earlier (equal to the mockup)', () => {
  const agents: TimelineAgent[] = [
    { id: 'a', name: 'Planner', status: 'done', attempt: 1, startedAt: min(0), endedAt: min(3) },
    { id: 'b', name: 'Test author', status: 'done', attempt: 1, startedAt: min(5), endedAt: min(9) },
    { id: 'c', name: 'Python developer', status: 'running', attempt: 1, startedAt: min(17), endedAt: null },
    { id: 'd', name: 'Tester', status: 'done', attempt: 1, startedAt: min(16.5), endedAt: min(20) },
    { id: 'e', name: 'Integrator', status: 'running', attempt: 1, startedAt: min(40), endedAt: null },
  ]
  const history = agents.map(a => seg(a.id, a.startedAt, a.endedAt, a.status === 'running' ? 'running' : 'done', 'task:' + a.id))
  const M = timelineModel(input(history, agents, min(45)))
  const theirs = ref.timelineLanes(agents)
  for (const a of agents) {
    const s = M.segments.find(x => x.agentId === a.id)!
    assert.equal(s.lane, theirs.laneOf[a.id], a.id)
  }
  assert.equal(M.lanes.length, theirs.lanes)
  assert.equal(M.lanes[0]!.name, 'Orchestrator')
  assert.equal(M.segments.find(s => s.agentId === 'd')!.lane, 1, 'd starts 13.5 min after a ended: reuses lane 1')
  assert.equal(M.segments.find(s => s.agentId === 'c')!.lane, 3, 'c finds no lane free for 13 minutes: a new lane')
  assert.equal(M.segments.find(s => s.agentId === 'e')!.lane, 1, 'e starts 20 min after d ended')
})

test('the same history gives the same lanes after a reload (input order does not matter)', () => {
  const history: AgentSegment[] = []
  for (let i = 0; i < 30; i++) history.push(seg('x' + String(i), min(i * 2), i % 3 === 0 ? null : min(i * 2 + 5), i % 3 === 0 ? 'running' : i % 7 === 0 ? 'failed' : 'done'))
  const agents: TimelineAgent[] = history.map(h => ({ id: h.agentId, name: h.display, status: h.outcome === 'running' ? 'running' : h.outcome === 'failed' ? 'failed' : 'done', attempt: 1, startedAt: Date.parse(h.from), endedAt: h.to ? Date.parse(h.to) : null }))
  const a = timelineModel(input(history, agents, min(70)))
  const b = timelineModel(input(history.slice().reverse(), agents.slice().reverse(), min(70)))
  assert.deepEqual(a.lanes, b.lanes)
  assert.deepEqual(a.segments.map(s => [s.key, s.lane]).sort(), b.segments.map(s => [s.key, s.lane]).sort())
})

test('a lane occupant never changes while it runs, and a running agent never shares its lane', () => {
  const history = [seg('a', min(0), null, 'running'), seg('b', min(30), min(31), 'done'), seg('c', min(50), null, 'running')]
  const agents: TimelineAgent[] = [
    { id: 'a', name: 'A', status: 'running', attempt: 1, startedAt: min(0), endedAt: null },
    { id: 'b', name: 'B', status: 'done', attempt: 1, startedAt: min(30), endedAt: min(31) },
    { id: 'c', name: 'C', status: 'running', attempt: 1, startedAt: min(50), endedAt: null },
  ]
  const M = timelineModel(input(history, agents, min(60)))
  const lane = (id: string) => M.segments.find(s => s.agentId === id)!.lane
  assert.notEqual(lane('b'), lane('a'))
  assert.notEqual(lane('c'), lane('a'))
  assert.equal(lane('c'), lane('b'), 'b ended 19 min before c started')
})

test('beyond 14 agent lanes, finished lanes older than the window fold into one lane at the bottom', () => {
  const history: AgentSegment[] = []
  const agents: TimelineAgent[] = []
  // 20 short agents all overlapping in the first minutes (20 lanes), then a long quiet gap.
  for (let i = 0; i < 20; i++) {
    history.push(seg('f' + String(i), min(i * 0.1), min(2 + i * 0.1), 'done'))
    agents.push({ id: 'f' + String(i), name: 'Tester', status: 'done', attempt: 1, startedAt: min(i * 0.1), endedAt: min(2 + i * 0.1) })
  }
  history.push(seg('now', min(80), null, 'running'))
  agents.push({ id: 'now', name: 'Python developer', status: 'running', attempt: 1, startedAt: min(80), endedAt: null })
  const M = timelineModel(input(history, agents, min(90)))
  assert.ok(M.folded > 0)
  const last = M.lanes[M.lanes.length - 1]!
  assert.ok(last.folded)
  assert.equal(last.name, `${String(M.folded)} finished agents`)
  assert.ok(M.lanes.length - 1 <= MAX_AGENT_LANES + 1)
  assert.ok(M.segments.some(s => s.agentId === 'now'))
})

test('segments: state colours, attempt numbers, labels and the footer line', () => {
  const history = [
    seg('d2', min(0), min(6), 'failed', 'task:43'),
    seg('d2', min(8), null, 'running', 'task:43'),
    seg('t1', min(1), min(4), 'done', 'task:42'),
  ]
  const agents: TimelineAgent[] = [
    { id: 'd2', name: 'Database developer', status: 'running', attempt: 2, startedAt: min(0), endedAt: null },
    { id: 't1', name: 'Test author', status: 'done', attempt: 1, startedAt: min(1), endedAt: min(4) },
  ]
  const edges: TeamEdge[] = [{ from: 'root', to: 't1', kind: 'spawned', at: iso(min(1)) }, { from: 't1', to: 'd2', kind: 'handoff', at: iso(min(8)) }]
  const M = timelineModel(input(history, agents, min(10), edges))
  const d2 = M.segments.filter(s => s.agentId === 'd2')
  assert.deepEqual(d2.map(s => s.cls), ['failed', 'cur'])
  assert.deepEqual(d2.map(s => s.attempt), [1, 2])
  assert.equal(d2[1]!.fullLabel, '43, attempt 2')
  assert.equal(d2[0]!.label, '43')
  assert.equal(M.segments.find(s => s.agentId === 't1')!.cls, 'done')
  assert.equal(M.foot, '1 working, 1 finished, 1 failed and retried.')
  assert.deepEqual(M.links.map(l => l.kind), ['spawn', 'handoff'])
  assert.equal(M.links[0]!.from, 0, 'spawns from the orchestrator lane')
  assert.equal(segmentText(d2[1]!, 400), '43, attempt 2')
  assert.equal(segmentText(d2[1]!, 30), '43')
  assert.equal(segmentText(d2[1]!, 10), '')
  assert.equal(M.ticks[0]!.label, '14:00')
  assert.ok(M.nowX > 99.99)
})

test('the window spans at least 6 minutes and scrolls beyond 30', () => {
  const short = timelineModel(input([], [], min(2)))
  assert.equal(short.D1 - short.D0, 6 * 60000)
  const long = timelineModel(input([], [], min(90)))
  assert.equal(long.widthFactor, 3)
  assert.equal(long.windowStart, min(60))
  assert.ok(LANE_REUSE_MS === 13 * 60000)
})

test('the per-tick frame over a base made once equals the whole timeline at every time (D.1 split)', () => {
  // 20 agents a minute apart (17 lanes), some retried and failed, with handoffs: enough lanes to fold as the window moves.
  const history: AgentSegment[] = []
  const agents: TimelineAgent[] = []
  for (let i = 0; i < 20; i++) {
    const id = 'g' + String(i)
    const t0 = min(i), t1 = i < 17 ? min(i + 3) : null
    history.push(seg(id, t0, t1, t1 == null ? 'running' : i % 5 === 0 ? 'failed' : 'done', 'task:' + String(40 + (i % 6)), i % 5 === 1 ? { retryOf: 'g' + String(i - 1) } : {}))
    agents.push({ id, name: i % 2 ? 'Tester' : 'Python developer', status: t1 == null ? 'running' : i % 5 === 0 ? 'failed' : 'done', attempt: i % 5 === 1 ? 2 : 1, startedAt: t0, endedAt: t1 })
  }
  const edges: TeamEdge[] = [
    { from: 'root', to: 'g0', kind: 'spawned', at: iso(min(0)) },
    { from: 'g3', to: 'g4', kind: 'handoff', at: iso(min(15)) },
    { from: 'g17', to: 'g18', kind: 'handoff', at: iso(min(70)) },
  ]
  const base = timelineBase({ history, edges, agents, now: min(80) })
  for (const now of [min(80), min(81), min(95), min(120), min(200)]) {
    for (const orch of ['running', 'paused', 'done'] as const) {
      const whole = timelineModel({ ...input(history, agents, now, edges), orch, runEnd: orch === 'done' ? now : null })
      assert.deepEqual(timelineFrame(base, { runStart: T0, runEnd: orch === 'done' ? now : null, orch, now }), whole, `${String(now)} ${orch}`)
    }
  }
  assert.ok(timelineModel(input(history, agents, min(200), edges)).folded > 0, 'the window moved far enough to fold lanes')
})
