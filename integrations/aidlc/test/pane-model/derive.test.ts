process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentTag, AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { NOW_CARDS, PULSE_KEEP_MS, STOPPED_NOW_KEY, derive, fmtK } from '../../src/pane/model/index.js'
import type { DeriveResult, ModelMemo, PaneUi, PaneView, TaskLaneView } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, generalSnapshot, paneInput, task, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { T0, node, treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULL = (w = 1440, h = 900): Partial<PaneUi> => ({ paneWidth: w, mapBox: { w: w - 656, h: h - 121 } })

function input(snap: AidlcSnapshot | null, opts: { full?: boolean; tree?: PaneInput['tree'] } = {}): PaneInput {
  const p = paneInput(snap, opts.full ?? false)
  return { ...p, tree: opts.tree === undefined ? (snap ? treeFor(snap) : null) : opts.tree }
}

/** Every string in the view (for whole-view text rules). */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k !== 'memo') strings(x, out) }
  return out
}

const BANNED = /claude|anthropic|openai|gpt-|\$\d|usd\b/iu

test('whole-pane states: off, not set up, loading and the live pane', () => {
  const off = derive(input(PANE_STATES.off()), {}, NOW).view
  assert.equal(off.screen, 'off')
  assert.equal(off.stateScreen!.heading, 'AIDLC is off for this session')
  assert.equal(off.stateScreen!.command, '/aidlc on')
  assert.equal(off.stateScreen!.turnOn, 'Turn on now')
  assert.equal(off.stateScreen!.primary, null, 'no primary button when off (9.1)')
  // The plugin switched off on the Plugins page: neither offer can work, the screen says where to turn it on.
  const offSnap = PANE_STATES.off()
  const plugOff = derive(input({ ...offSnap, now: { key: 'plugin-off', kind: 'paused', title: 'AIDLC is switched off', at: AT, detail: '', ask: '', refs: [], actions: [], stats: [] } }), {}, NOW).view
  assert.equal(plugOff.screen, 'off')
  assert.equal(plugOff.stateScreen!.heading, 'AIDLC is switched off')
  assert.equal(plugOff.stateScreen!.command, null)
  assert.equal(plugOff.stateScreen!.turnOn, null)
  assert.deepEqual(plugOff.stateScreen!.examples, [])
  assert.equal(plugOff.stateScreen!.after, 'Turn AIDLC on from its card on the Plugins page to continue.')
  assert.ok(!strings(plugOff.stateScreen).some((x) => x.includes('/aidlc on') || x.includes('Turn on now')))
  assert.ok(off.track.dim)
  assert.equal(off.factsBar, null, 'the facts bar is hidden in the off state')
  const ns = derive(input(PANE_STATES.notSetUp()), {}, NOW).view
  assert.equal(ns.screen, 'notSetUp')
  assert.equal(ns.stateScreen!.heading, 'Set up AIDLC in invoices')
  assert.equal(ns.stateScreen!.lines[0], 'About 250 files under aidlc/ and docs/, Balanced preset. Everything runs on this computer.')
  assert.deepEqual([ns.stateScreen!.primary, ns.stateScreen!.secondary], ['Set up AIDLC', 'Preview the files'])
  assert.equal(ns.factsBar, null)
  const loading = derive(input(null), { loadingSince: NOW }, NOW).view
  assert.equal(loading.screen, 'loading')
  assert.equal(loading.now!.title, 'Reading the plan')
  assert.equal(loading.header.meta, 'Reading the plan')
  assert.equal(loading.header.title, 'Export v2')
  assert.ok(loading.track.dim)
  assert.equal(derive(input(generalSnapshot()), {}, NOW).view.screen, 'pane')
})

test('9.9 zero data: no "x of 0", en dashes for empty stats, words instead of zeros, the empty lane sentence', () => {
  const s = generalSnapshot()
  s.tasks = []; s.requirements = []; s.plan = null; s.team = { live: [], history: [], edges: [], registry: [] }
  s.health.activity = { events: 0, agents: 0, tokens: 0 }
  s.health.check = { result: 'never', as_of: null, head: null, failing_hard: [], gates: {} }
  s.now = null
  s.run!.phase = 'intake'
  const v = derive(input(s, { tree: null, full: true }), FULL(), NOW, null).view
  const all = strings(v)
  assert.ok(!all.some(x => /\b0 of 0\b|\bof 0\b/u.test(x)), all.filter(x => /of 0/u.test(x)).join(' | '))
  assert.deepEqual([v.header.stats.first.value, v.header.stats.first.label], ['–', 'tasks'])
  assert.equal(v.header.stats.tokens.value, '–')
  assert.equal(v.header.stats.agents.value, '0', 'with no agents the stat reads 0')
  assert.equal(v.laneEmpty, 'Tasks appear here once the design is approved and the plan is written.')
  assert.equal(v.facts.rows.find(r => r.key === 'reqs')!.value, 'No requirements written yet.')
  assert.equal(v.facts.rows.find(r => r.key === 'activity')!.value, 'nothing yet')
  assert.equal(v.facts.rows.find(r => r.key === 'check')!.value, 'never')
  assert.equal(v.factsBar!.check.text, 'Not checked yet')
  assert.equal(v.factsBar!.first.text, 'No requirements yet')
  assert.equal(v.plan.empty, 'Tasks appear here once the plan is written.')
  assert.equal(v.plan.planFile, null, 'no plan file link before the plan exists (5.9 r2)')
  assert.equal(v.plan.health.activity, 'Activity, nothing yet')
  assert.equal(v.inspector.recent.entries.length, 0)
  assert.equal(v.inspector.recent.empty, 'Nothing yet.')
  assert.equal(v.map!.nodes.filter(n => n.kind === 'ghost').length, 3, 'three ghost stations before the plan exists')
  const ghostText = v.map!.nodes.flatMap(n => (n.kind === 'ghost' && n.text ? [n.text] : []))
  assert.deepEqual(ghostText, ['Tasks appear here once the plan is written.'])
  assert.equal(v.header.meta, 'invoices, Balanced preset', 'no "0 of 0 tasks complete"')
})

test('9.9 a block the host could not compute reads "Not available" with the reason, never old data', () => {
  const s = generalSnapshot()
  s.requirements = null
  s.health.unavailable = { requirements: { code: 'parse', message: 'docs/requirements could not be read' } }
  const v = derive(input(s), {}, NOW).view
  assert.equal(v.facts.rows[0]!.value, 'Not available: docs/requirements could not be read')
  assert.equal(v.plan.requirements!.empty, 'Not available: docs/requirements could not be read')
})

test('header and facts in a running general run (5.2, 5.7)', () => {
  const v = derive(input(generalSnapshot()), {}, NOW).view
  assert.equal(v.header.title, 'Export v2')
  assert.equal(v.header.meta, 'invoices, Balanced preset, 0 of 6 tasks complete')
  assert.deepEqual([v.header.stats.first.value, v.header.stats.first.total, v.header.stats.first.label], ['0', '/6', 'tasks complete'])
  assert.deepEqual([v.header.stats.agents.value, v.header.stats.agents.label], ['3', 'agents working'])
  assert.equal(v.facts.rows[0]!.label, '9 requirements')
  assert.equal(v.facts.rows[0]!.value, '2 covered by passing tests')
  assert.equal(v.facts.rows[1]!.value, '14:02, passed with 1 warning')
  assert.equal(v.facts.rows[2]!.value, '0.2.0, assisted')
  assert.equal(v.factsBar!.first.strong, '1 failing')
  assert.equal(v.factsBar!.first.tone, 'bad')
  assert.deepEqual(v.factsBar!.check, { dot: 'wait', lead: 'Checked ', text: '14:02' })
  const one = generalSnapshot()
  one.team.live = one.team.live.slice(0, 1)
  assert.equal(derive(input(one), {}, NOW).view.header.stats.agents.label, 'agent working', '"1 agent working" (5.2 r2)')
})

test('lane tree: in-flight lanes in plan order, agent rows, Up next with its milestone, Complete', () => {
  const s = generalSnapshot()
  s.tasks![3] = { ...s.tasks![3]!, status: 'complete', commit: '1f3a9c2deadbeef' }
  const v = derive(input(s), { open: 't:43' }, NOW).view
  assert.deepEqual(v.lanes.map(l => l.key), ['t:41', 't:42', 't:43'])
  const l43 = v.lanes[2] as TaskLaneView
  assert.equal(l43.word, 'Retrying, attempt 2')
  assert.equal(l43.agents[0]!.name, 'Database developer')
  assert.equal(l43.agents[0]!.attempt, 2)
  assert.equal(l43.agents[0]!.from, null, 'a handoff already present on the first paint is not new')
  assert.ok(l43.expanded && l43.detail)
  assert.equal(l43.detail!.gates.find(g => g.key === 'implementation')!.word, 'Retrying, attempt 2')
  assert.deepEqual(l43.detail!.gates.find(g => g.key === 'implementation')!.history, ['Attempt 1 failed at 13:40: test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88'])
  assert.equal(l43.detail!.notYetChecked, 'Not yet checked: Validation, Integration, Deploy readiness, Audit')
  assert.equal(l43.detail!.subs.text, '0 of 2 done')
  assert.equal(l43.aria, 'Task 43, Resumable backfill job, retrying, attempt 2. 3 of 8 gates passed.')
  assert.deepEqual(v.upNext.rows.map(r => r.key), ['t:45', 't:46'])
  assert.equal(v.upNext.head!.right, 'Wave 2, due Nov 20')
  assert.equal((v.upNext.rows[0] as TaskLaneView).right, 'after 42')
  assert.deepEqual(v.complete.rows.map(r => r.key), ['t:44'])
  assert.equal((v.complete.rows[0] as TaskLaneView).right, '1f3a9c2')
  assert.equal(v.orch.activity, '3 agents working')
})

test('"Gate results as of" is never older than a time on a gate row (5.6 r1, 11.11)', () => {
  const s = generalSnapshot()
  const v = derive(input(s), { open: 't:43' }, NOW).view
  const d = (v.lanes.find(l => l.key === 't:43') as TaskLaneView).detail!
  const times = d.gates.map(g => /, (\d\d:\d\d)$/u.exec(g.word)?.[1]).filter((x): x is string => !!x)
  const asOf = d.asOf.slice(-5)
  for (const t of times) assert.ok(t <= asOf, `${t} <= ${asOf}`)
})

test('11.11 the orchestrator never waits on an agent that has finished', () => {
  const s = generalSnapshot()
  const tree = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 1000 } }, { activity: { tool: null, text: 'Waiting on the Python developer', since: T0 } })
  assert.equal(derive(input(s, { tree }), {}, NOW).view.orch.activity, 'Reviewing agent results')
  const live = treeFor(s, {}, { activity: { tool: null, text: 'Waiting on the Python developer', since: T0 } })
  assert.equal(derive(input(s, { tree: live }), {}, NOW).view.orch.activity, 'Waiting on the Python developer')
  const counted = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 1000 } })
  assert.equal(derive(input(s, { tree: counted }), {}, NOW).view.orch.activity, '2 agents working', 'the count is recomputed from the working list')
})

test('11.11 counts agree: header, lanes, map and chip are computed from the same lists', () => {
  const s = generalSnapshot()
  const v = derive(input(s, { full: true }), FULL(), NOW).view
  const mapWorking = v.map!.nodes.filter(n => n.kind === 'agent' && n.status === 'running').length
  const laneWorking = v.lanes.flatMap(l => l.agents).filter(a => a.status === 'running').length
  assert.equal(Number(v.header.stats.agents.value), v.counts.working)
  assert.equal(mapWorking, v.counts.working)
  assert.equal(laneWorking, v.counts.working)
  const t = derive(input(translationSnapshot(), { full: true }), FULL(), NOW).view
  assert.equal(t.chip.text, `${t.header.stats.first.value}${t.header.stats.first.total!}`)
  assert.equal(t.bench!.inFlight, t.counts.inFlightUnits)
})

test('11.11 "Checked" in the facts bar and Health is the kit\'s last check; stale takes the stale style (9.4)', () => {
  const s = PANE_STATES.stale()
  const v = derive(input(s), {}, NOW).view
  assert.deepEqual(v.factsBar!.check, { dot: 'wait', lead: 'Checked ', text: '13:40, out of date' })
  assert.equal(v.facts.rows[1]!.value, '13:40, out of date')
  assert.ok(v.header.meta.endsWith(', as of 13:40'))
  assert.ok(v.flags.stale)
})

test('9.3 kit problem: "as of" is the newest result, approve is disabled, agents stay live', () => {
  const s = PANE_STATES.kitProblem()
  const v = derive(input(s, { full: true }), FULL(), NOW).view
  assert.ok(v.flags.kitDown)
  assert.equal(v.chip.text, 'Kit problem')
  assert.equal(v.factsBar!.check.lead, 'Gate results ')
  assert.equal(v.factsBar!.check.text, 'as of 14:02')
  // The fixture kit problem is a missing Python (kit.warning python-missing): the words name it (L4 v1).
  assert.equal(v.facts.rows.find(r => r.key === 'kit')!.value, 'Python not found')
  assert.equal(v.map!.legend.asOf, 'Gate results as of 14:02')
  assert.ok(v.map!.nodes.some(n => n.kind === 'agent' && n.status === 'running'), 'the agent tree stays live')
})

test('9.6 paused: tasks keep their last word in ink-2, agents read "Paused", orchestrator ring idle', () => {
  const s = generalSnapshot()
  const first = derive(input(s), {}, NOW)
  const p = PANE_STATES.paused()
  const v = derive(input(p), {}, NOW + 1000, first.memo).view
  const l43 = v.lanes.find(l => l.key === 't:43') as TaskLaneView
  assert.deepEqual([l43.word, l43.tone], ['Retrying, attempt 2', 'ink2'])
  assert.equal(v.orch.status, 'paused')
  assert.ok(v.lanes.flatMap(l => l.agents).every(a => a.activity === 'Paused'))
  assert.equal(v.chat.status, 'paused')
})

test('9.7 finished: every task under Complete, the orchestrator idle, the chat says idle', () => {
  const v = derive(input(PANE_STATES.finished(), { tree: null }), {}, NOW).view
  assert.equal(v.lanes.length, 0)
  assert.equal(v.complete.head!.count, '6')
  assert.equal(v.complete.rows.length, 3, 'three, then "Show all 6"')
  assert.equal(v.complete.head!.toggle, 'Show all 6')
  assert.equal(derive(input(PANE_STATES.finished(), { tree: null }), { completeAll: true }, NOW).view.complete.rows.length, 6)
  assert.equal(v.orch.status, 'done')
  assert.equal(v.chat.status, 'idle')
})

test('agents: finished rows linger 20 s then fold into the "n done" count; activity changes at most every 250 ms', () => {
  const s = generalSnapshot()
  const tree = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 5000 } })
  let r = derive(input(s, { tree }), {}, NOW)
  let l42 = r.view.lanes.find(l => l.key === 't:42') as TaskLaneView
  assert.equal(l42.agents[0]!.linger, true)
  assert.equal(r.view.wakeAt, NOW - 5000 + 20001)
  r = derive(input(s, { tree }), {}, NOW + 16000, r.memo)
  l42 = r.view.lanes.find(l => l.key === 't:42') as TaskLaneView
  assert.equal(l42.agents.length, 0)
  assert.equal(l42.folded, 1)
  assert.equal(l42.foldedText, '1 done')
  // Throttle: a burst of activity texts shows the first at once, the next only after 250 ms.
  let m: ModelMemo = derive(input(s), {}, NOW).memo
  const say = (text: string, at: number) => {
    const t = treeFor(s, { d1: { activity: { tool: 'shell', text, since: at } } })
    const out: DeriveResult = derive(input(s, { tree: t }), {}, at, m)
    m = out.memo
    return (out.view.lanes.find(l => l.key === 't:42') as TaskLaneView).agents[0]!.activity
  }
  assert.equal(say('Running pytest', NOW + 1000), 'Running pytest')
  assert.equal(say('Reading conftest.py', NOW + 1100), 'Running pytest')
  assert.equal(say('Editing writer.py', NOW + 1200), 'Running pytest')
  assert.equal(say('Editing writer.py', NOW + 1260), 'Editing writer.py', 'latest wins after 250 ms')
})

test('a failed agent stays until its retry reports activity, at most 60 s', () => {
  const s = generalSnapshot()
  s.team.live.push({ agentId: 'd9', role: 'tester', display: 'Tester', glyph: 'test', station: 'task:42', gate: 'validation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  const failed = { status: 'failed' as const, endedAt: NOW - 1000, lastError: '2 failed: test_resume' }
  const v1 = derive(input(s, { tree: treeFor(s, { d9: failed }) }), {}, NOW).view
  const row = (v: PaneView) => (v.lanes.find(l => l.key === 't:42') as TaskLaneView).agents.find(a => a.id === 'd9')
  assert.equal(row(v1)!.activity, '2 failed: test_resume')
  assert.equal(row(v1)!.failed, true)
  assert.equal(row(derive(input(s, { tree: treeFor(s, { d9: failed }) }), {}, NOW + 61000).view), undefined)
  const s2 = structuredClone(s)
  s2.team.live.push({ agentId: 'd10', role: 'tester', display: 'Tester', glyph: 'test', station: 'task:42', gate: 'validation', attempt: 2, retryOf: 'd9', handoffFrom: null, unit: null })
  assert.equal(row(derive(input(s2, { tree: treeFor(s2, { d9: failed }) }), {}, NOW).view), undefined, 'the retry spoke: the failed row folds')
})

test('"from Test author" shows for two snapshot revisions after a handoff', () => {
  const s = generalSnapshot()
  s.team.live.push({ agentId: 't1', role: 'test-author', display: 'Test author', glyph: 'test', station: 'task:42', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  const tree = treeFor(s, { t1: { status: 'completed', endedAt: NOW - 100 } })
  let r = derive(input(s, { tree }), {}, NOW)
  const from = (v: PaneView) => (v.lanes.find(l => l.key === 't:42') as TaskLaneView).agents.find(a => a.id === 'd1')!.from
  assert.equal(from(r.view), null, 'a handoff already present on the first paint is old')
  const fresh = structuredClone(s)
  fresh.team.live[0] = { ...fresh.team.live[0]!, agentId: 'd1b', handoffFrom: 't1' }
  fresh.rev = 13
  const tree2 = treeFor(fresh, { t1: { status: 'completed', endedAt: NOW - 100 } })
  r = derive(input(fresh, { tree: tree2 }), {}, NOW + 10, r.memo)
  const fromB = (v: PaneView) => (v.lanes.find(l => l.key === 't:42') as TaskLaneView).agents.find(a => a.id === 'd1b')?.from ?? null
  assert.equal(fromB(r.view), 'from Test author')
  fresh.rev = 14
  r = derive(input(fresh, { tree: tree2 }), {}, NOW + 20, r.memo)
  assert.equal(fromB(r.view), 'from Test author')
  fresh.rev = 15
  r = derive(input(fresh, { tree: tree2 }), {}, NOW + 30, r.memo)
  assert.equal(fromB(r.view), null)
  void from
})

test('identity: an unchanged update keeps every object; an activity-only change touches only that agent', () => {
  const s = generalSnapshot()
  const a = derive(input(s, { full: true }), FULL(), NOW)
  const b = derive(input(s, { full: true }), FULL(), NOW + 10, a.memo)
  assert.equal(b.view, a.view)
  const tree = treeFor(s, { d2: { activity: { tool: 'shell', text: 'Re-running tests/backfill', since: NOW } } })
  const c = derive(input(s, { full: true, tree }), FULL(), NOW + 400, b.memo)
  assert.notEqual(c.view, b.view)
  const lane = (v: PaneView, k: string) => v.lanes.find(l => l.key === k)!
  assert.equal(lane(c.view, 't:41'), lane(b.view, 't:41'))
  assert.equal(lane(c.view, 't:42'), lane(b.view, 't:42'))
  assert.notEqual(lane(c.view, 't:43'), lane(b.view, 't:43'))
  assert.equal(c.view.track, b.view.track)
  assert.equal(c.view.plan, b.view.plan)
  assert.equal(c.view.map!.edges, b.view.map!.edges)
  const nodeOf = (v: PaneView, k: string) => v.map!.nodes.find(n => n.key === k)!
  assert.equal(nodeOf(c.view, 'a:d1'), nodeOf(b.view, 'a:d1'))
  assert.notEqual(nodeOf(c.view, 'a:d2'), nodeOf(b.view, 'a:d2'))
  assert.equal(nodeOf(c.view, 's:41'), nodeOf(b.view, 's:41'))
})

test('map: stations are tasks in plan order, agents sit by their station, edges are keyed by station', () => {
  const v = derive(input(generalSnapshot(), { full: true }), FULL(), NOW).view
  const m = v.map!
  assert.deepEqual(m.nodes.filter(n => n.kind === 'task').map(n => n.key), ['s:41', 's:42', 's:43', 's:44', 's:45', 's:46'])
  assert.equal(m.nodes.filter(n => n.kind === 'agent').length, 3)
  assert.ok(m.edges.some(e => e.key === 'e:a:d1:s:42' && e.cls === 'live'))
  assert.ok(m.edges.some(e => e.key === 'e:s:42' && e.cls === 'live'))
  assert.equal(m.legend.rings, "Rings show each task's 8 gates")
  assert.equal(m.pulses.length, 0, 'no handoff pulse on the first paint')
  assert.ok(m.glow)
  const st = m.nodes.find(n => n.key === 's:43')!
  assert.ok(st.kind === 'task' && st.word === 'Retrying, attempt 2' && st.tone === 'run')
  assert.equal(m.table.rows.length, 3)
})

test('map: a new handoff edge pulses once', () => {
  const s = generalSnapshot()
  const a = derive(input(s, { full: true }), FULL(), NOW)
  const s2 = structuredClone(s)
  s2.team.edges.push({ from: 'd1', to: 'r1', kind: 'handoff', at: '2026-11-13T14:03:00.000Z' })
  const b = derive(input(s2, { full: true }), FULL(), NOW + 500, a.memo)
  assert.equal(b.view.map!.pulses.length, 1)
  // Listed with the same key while its window lasts (the renderer draws a key once), then gone for good.
  const c = derive(input(s2, { full: true }), FULL(), NOW + 900, b.memo)
  assert.deepEqual(c.view.map!.pulses.map(p => p.key), b.view.map!.pulses.map(p => p.key))
  const d = derive(input(s2, { full: true }), FULL(), NOW + 500 + PULSE_KEEP_MS, c.memo)
  assert.equal(d.view.map!.pulses.length, 0)
  assert.equal(derive(input(s2, { full: true }), FULL(), NOW + 600 + PULSE_KEEP_MS, d.memo).view.map!.pulses.length, 0)
})

test('translation: campaign block, modules as stations, the bench with stable slots, parked reasons', () => {
  const s = translationSnapshot()
  const r = derive(input(s, { full: true }), FULL(), NOW)
  const v = r.view
  assert.ok(v.flags.campaign)
  assert.equal(v.header.meta, 'invoices, C++ to Rust, about 1 h 35 min left')
  assert.deepEqual([v.header.stats.first.value, v.header.stats.first.total, v.header.stats.first.label], ['92', '/214', 'units verified'])
  const c = v.campaign!
  assert.equal(c.pair, 'C++ to Rust')
  assert.equal(c.pairLine, '48.2k lines in 312 files, 214 units', 'the mockup line: the detection counted the same lines')
  assert.equal(c.stage, 'Translating')
  assert.deepEqual(c.big, { value: '92', label: 'of 214 units verified', lines: '21.4k of 48.2k lines' })
  assert.equal(c.wafer!.grouped, false)
  assert.equal(c.wafer!.rows.length, 7)
  assert.equal(c.wafer!.rows[0]!.cells.length, 32)
  assert.equal(c.wafer!.rows[2]!.offset, 62)
  assert.equal(c.evidence!.equivalence.detail, '1 open mismatch')
  assert.equal(c.evidence!.lint.title, 'Clippy')
  assert.equal(c.notLiveVerified, 'C++ to Rust full loop not live-verified')
  assert.deepEqual(c.legend.map(l => l.label), ['Verified', 'In progress', 'Captured', 'Parked', 'Failed', 'Queued'])
  assert.deepEqual(v.map!.nodes.filter(n => n.kind === 'mod').map(n => n.key), ['s:geom', 's:index', 's:poly', 's:mesh', 's:io', 's:simplify', 's:cli'])
  assert.equal(v.map!.legend.rings, "Rings show each module's units")
  const bench = v.bench!
  assert.equal(bench.count, '3 in flight')
  assert.deepEqual(bench.slots.map(x => x?.id), ['poly::clip_ring', 'mesh::half_edge_split', 'poly::winding_2'], 'round-robin: failed, equivalence, compiling')
  assert.equal(bench.slots[0]!.sentence, 'Not equivalent: input 217, expected -0.0, got 0.0')
  assert.equal(bench.slots[2]!.sentence, 'cargo check, repair round 2', 'the limit is drawn only when the block carries it')
  assert.equal(v.parked!.rows[0]!.reason, 'Recursion depth differs on 3 inputs. Needs a person or a stronger model.')
  // A unit leaving the bench frees its slot without moving the others.
  const s2 = structuredClone(s)
  s2.campaign!.active = s2.campaign!.active.filter(u => u.id !== 'mesh::half_edge_split')
  const v2 = derive(input(s2, { full: true }), FULL(), NOW + 1000, r.memo).view
  assert.deepEqual(v2.bench!.slots.map(x => x?.id ?? null), ['poly::clip_ring', null, 'poly::winding_2'])
  assert.equal(v.inspector.units!.title, 'Units in flight')
})

test('translation: the detection strip, its stop question and the stopped notice (5.5, 9.8)', () => {
  const s = translationSnapshot()
  s.campaign!.stage = 'inventory'
  const strip = derive(input(s), { whyOpen: true }, NOW).view.detect!
  assert.equal(strip.mode, 'detected')
  assert.equal(strip.lead, 'Translation campaign detected:')
  assert.equal(strip.text, 'C++ to Rust, 48,210 lines in 312 files.')
  assert.equal(strip.popover!.signals.length, 3)
  assert.equal(derive(input(s), { stopAsk: true }, NOW).view.detect!.text, 'Run this as an ordinary task instead? Evidence so far is kept.')
  assert.equal(derive(input(translationSnapshot()), {}, NOW).view.detect, null, 'the strip leaves after design approval')
  assert.equal(derive(input(translationSnapshot()), {}, NOW).view.facts.stopCampaign, 'Stop campaign', 'then Stop campaign lives in the facts')
  const stopped = derive(input(PANE_STATES.campaignStopped()), {}, NOW).view
  assert.equal(stopped.detect!.text, 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume.')
  assert.equal(stopped.campaign, null, 'the campaign block is removed')
  assert.equal(stopped.flags.campaign, false)
})

test('a grouped wafer above 600 units: one cell per 10 units in its least advanced state', () => {
  const s = translationSnapshot()
  const c = s.campaign!
  const scale = 10
  c.modules = c.modules.map(m => ({ ...m, total: m.total * scale, verified: m.verified * scale, parked: m.parked * scale, in_flight: m.in_flight * scale, counts: Object.fromEntries(Object.entries(m.counts).map(([k, n]) => [k, n! * scale])) }))
  c.unit_index = c.unit_index.map(r => ({ ...r, count: r.count * scale }))
  c.units = c.units!.split('').map(ch => ch.repeat(scale)).join('')
  for (const k of Object.keys(c.totals) as (keyof typeof c.totals)[]) c.totals[k] *= scale
  const v = derive(input(s), {}, NOW).view
  assert.ok(v.campaign!.wafer!.grouped)
  assert.equal(v.campaign!.wafer!.rows[0]!.cells.length, 32)
  assert.equal(v.campaign!.wafer!.scale, '1 cell = 10 units, shown in the least advanced state of its group')
})

test('selection and layers: task, agent, requirement, activity filter', () => {
  const s = generalSnapshot()
  const v = derive(input(s, { full: true }), { ...FULL(), sel: 'task:43' }, NOW).view
  const sel = v.inspector.selection!
  assert.equal(sel.kind, 'task')
  if (sel.kind === 'task') {
    assert.equal(sel.kicker, 'Task 43, Wave 1')
    assert.equal(sel.detail.gates.length, 8, 'the inspector lists all eight gates')
    assert.equal(sel.agents.length, 1)
  }
  const ag = derive(input(s), { layer: 'agent:d2' }, NOW).view.layer!
  assert.equal(ag.title, 'Agent')
  assert.ok(ag.view.kind === 'agent' && ag.view.kicker === 'Task 43, attempt 2' && ag.view.model === 'DeepSeek V4.1 Flash')
  const req = derive(input(s), { layer: 'req:REQ-003' }, NOW).view.layer!.view
  assert.ok(req.kind === 'req' && req.citedBy.map(t => t.id).join() === '42')
  const log = derive(input(s), { layer: 'log', actFilter: 'gates' }, NOW).view.layer!.view
  assert.ok(log.kind === 'log' && log.entries.every(e => e.kind === 'gate' || e.kind === 'task'))
  assert.ok(log.kind === 'log' && log.entries.some(e => e.text === 'Task 43: retrying Implementation, attempt 2'))
})

test('announcements: none on the first paint; a new agent and a finished task are announced, merged', () => {
  const s = generalSnapshot()
  const a = derive(input(s), {}, NOW)
  assert.equal(a.view.announce, null)
  const s2 = structuredClone(s)
  s2.tasks![0] = { ...s2.tasks![0]!, status: 'complete' }
  s2.team.live.push({ agentId: 'x1', role: 'integrator', display: 'Integrator', glyph: 'integrate', station: 'task:46', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  const b = derive(input(s2), {}, NOW + 100, a.memo)
  assert.equal(b.view.announce, null, 'merged for 1.2 s')
  assert.equal(b.view.wakeAt, NOW + 100 + 1200)
  const c = derive(input(s2), {}, NOW + 1300, b.memo)
  assert.equal(c.view.announce, 'Integrator started. Task 41 complete')
})

test('no banned words and no cost in any view string', () => {
  for (const snap of [generalSnapshot(), translationSnapshot(), ...Object.values(PANE_STATES).map(f => f())]) {
    const v = derive(input(snap, { full: true }), FULL(), NOW).view
    const bad = strings(v).filter(x => BANNED.test(x))
    assert.deepEqual(bad, [])
  }
})

test('every whole-pane state of the parity matrix derives in docked and full screen at every width', () => {
  const states: [string, AidlcSnapshot | null][] = [['general', generalSnapshot()], ['translation', translationSnapshot()], ['loading', null], ...Object.entries(PANE_STATES).map(([k, f]) => [k, f()] as [string, AidlcSnapshot])]
  for (const [name, snap] of states) for (const w of [380, 420, 520]) {
    const v = derive(input(snap), { paneWidth: w, loadingSince: NOW }, NOW).view
    assert.equal(v.mode, 'docked', name)
  }
  for (const [name, snap] of states) for (const [w, h] of [[1100, 800], [1440, 900], [1920, 1080], [768, 900], [390, 844]] as const) {
    const v = derive(input(snap, { full: true }), { paneWidth: w, mapBox: w < 560 ? null : { w: Math.max(300, w - 656), h: h - 121 }, loadingSince: NOW }, NOW).view
    assert.equal(v.mode, 'full', name)
    assert.equal(v.lanesLayout, w < 560, `${name} ${String(w)}`)
    if (v.screen === 'pane' && w >= 560) assert.ok(v.map, `${name} ${String(w)} has a map`)
  }
  // A node with no tag is staff, under the "Design and planning" lane.
  const s = generalSnapshot()
  const tree = treeFor(s)
  tree.children.push(node('p9', { label: 'planner', tag: null }))
  const v = derive(input(s, { tree }), {}, NOW).view
  const first = v.lanes[0]!
  assert.equal(first.key, 'staff')
  assert.equal(first.kind === 'staff' ? first.label : '', 'Design and planning')
})

const liveTag = (agentId: string, station: string | null, over: Partial<AgentTag> = {}): AgentTag => ({
  agentId, role: 'python-developer', display: 'Python developer', glyph: 'code', station, gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null, ...over,
})
const laneOf = (v: PaneView, k: string) => v.lanes.find(l => l.key === k) as TaskLaneView | undefined
const iso = (ms: number) => new Date(ms).toISOString()

test('map slots: every id the plan lists holds its station before the task exists, so drawn stations never glide (6.2, mockup stationsDisplay)', () => {
  for (const listed of [6, 14]) {
    const base = generalSnapshot()
    const ids = Array.from({ length: listed }, (_, i) => 41 + i)
    base.plan!.milestones = [{ ...base.plan!.milestones[0]!, tasks: ids.slice(0, 3) }, { ...base.plan!.milestones[1]!, tasks: ids.slice(3) }]
    const all = base.tasks!.slice()
    for (let id = 47; id <= 40 + listed; id++) all.push(task(id))
    let memo: ModelMemo | null = null
    let prev: Map<string, { x: number; y: number }> | null = null
    for (let n = 3; n <= listed; n++) {
      const s = structuredClone(base)
      s.tasks = all.slice(0, n)
      const r: DeriveResult = derive(input(s, { full: true }), FULL(), NOW + n * 100, memo)
      memo = r.memo
      const m = r.view.map!
      assert.equal(m.nodes.filter(x => x.kind === 'ghost').length, 0, 'no ghosts once the plan lists ids')
      const st: Map<string, { x: number; y: number }> = new Map(m.nodes.filter(x => x.kind === 'task').map(x => [x.key, { x: x.x, y: x.y }]))
      for (const k of st.keys()) assert.ok(Number(k.slice(2)) <= 40 + n, `${k}: a slot draws no node`)
      for (const e of m.edges) {
        const mm = /^e:s:(\d+)$/u.exec(e.key)
        if (mm) assert.ok(Number(mm[1]) <= 40 + n, `${e.key}: a slot draws no edge`)
      }
      if (prev) {
        for (const [k, p] of st) {
          const q: { x: number; y: number } | undefined = prev.get(k)
          if (q) assert.deepEqual(p, q, `${String(listed)} listed, ${String(n)} exist: ${k} keeps its place`)
        }
      }
      prev = st
    }
  }
})

test('an ended agent keeps its lane, seat and task: role and station from its newest history segment, then "1 done"', () => {
  const s = generalSnapshot()
  s.team.history.push({ agentId: 'x5', role: 'test-author', display: 'Test author', station: 'task:43', from: iso(NOW - 120000), to: iso(NOW - 5000), outcome: 'done', parent: 'root', retryOf: null })
  const tree = treeFor(s)
  tree.children.push(node('x5', { label: 'x5', status: 'completed', startedAt: NOW - 120000, endedAt: NOW - 5000 }))
  let r = derive(input(s, { full: true, tree }), FULL(), NOW)
  const row = laneOf(r.view, 't:43')!.agents.find(a => a.id === 'x5')
  assert.ok(row, 'still in lane t:43')
  assert.equal(row.name, 'Test author')
  assert.equal(row.linger, true)
  assert.ok(!r.view.lanes.some(l => l.key === 'staff'), 'not moved to the staff lane')
  const n = r.view.map!.nodes.find(x => x.key === 'a:x5')
  assert.ok(n && n.kind === 'agent' && n.station === 's:43' && !n.staff, 'its seat belongs to task 43')
  assert.ok(r.view.map!.edges.some(e => e.key === 'e:a:x5:s:43'))
  r = derive(input(s, { full: true, tree }), FULL(), NOW + 16000, r.memo)
  const l43 = laneOf(r.view, 't:43')!
  assert.ok(!l43.agents.some(a => a.id === 'x5'))
  assert.equal(l43.foldedText, '1 done')
  // A retried agent whose tag is gone keeps its attempt: failures before the newest segment, plus one.
  const s2 = generalSnapshot()
  s2.team.live = s2.team.live.filter(t => t.agentId !== 'd2')
  s2.team.history = s2.team.history.map(h => (h.agentId === 'd2' && h.to == null ? { ...h, to: iso(NOW - 3000), outcome: 'done' as const } : h))
  const t2 = treeFor(s2)
  t2.children.push(node('d2', { label: 'd2', status: 'completed', endedAt: NOW - 3000 }))
  const d2 = laneOf(derive(input(s2, { tree: t2 }), {}, NOW).view, 't:43')!.agents.find(a => a.id === 'd2')!
  assert.deepEqual([d2.name, d2.attempt], ['Database developer', 2])
})

test('snapshot-only source: agents only in the history linger 20 s after their segment ends, then fold and count', () => {
  const mk = (endedAgo: number) => {
    const s = generalSnapshot()
    s.team.history.push({ agentId: 'x6', role: 'test-author', display: 'Test author', station: 'task:42', from: iso(NOW - 60000), to: iso(NOW - endedAgo), outcome: 'done', parent: 'root', retryOf: null })
    return derive(input(s, { tree: null }), {}, NOW).view
  }
  const fresh = laneOf(mk(5000), 't:42')!
  assert.ok(fresh.agents.some(a => a.id === 'x6' && a.linger && a.status === 'done'), 'ended 5 s ago: lingers')
  assert.equal(fresh.foldedText, '1 done', 'the test author that ended at 13:54 is folded and counted')
  const old = laneOf(mk(25000), 't:42')!
  assert.ok(!old.agents.some(a => a.id === 'x6'), 'ended 25 s ago: folded')
  assert.equal(old.foldedText, '2 done')
})

test('an interrupted agent of a resumed run folds like a finished one and gives up its seat to the full-column fold', () => {
  const s = generalSnapshot()
  const tree = treeFor(s, { d1: { status: 'interrupted', endedAt: NOW - 5000 } })
  let r = derive(input(s, { tree }), {}, NOW)
  const d1 = laneOf(r.view, 't:42')!.agents.find(a => a.id === 'd1')
  assert.ok(d1 && d1.linger && d1.status === 'paused', 'lingers with its Paused word')
  assert.equal(r.view.wakeAt, NOW - 5000 + 20001)
  r = derive(input(s, { tree }), {}, NOW + 16000, r.memo)
  assert.ok(!laneOf(r.view, 't:42')!.agents.some(a => a.id === 'd1'), 'folded 20 s after it ended')
  // While the run is paused it is not folded.
  const p = PANE_STATES.paused()
  const pv = derive(input(p, { tree: treeFor(p, { d1: { status: 'interrupted', endedAt: NOW - 5000 } }) }), {}, NOW + 60000).view
  assert.ok(laneOf(pv, 't:42')!.agents.some(a => a.id === 'd1'))
  // A full seat column (15 seats in this box) folds it at once for a new worker; nothing overflows.
  const full = generalSnapshot()
  for (let i = 0; i < 13; i++) full.team.live.push(liveTag('n' + String(i), 'task:' + String(41 + (i % 3))))
  const ft = treeFor(full, { d1: { status: 'interrupted', endedAt: NOW - 5000 } })
  const fv = derive(input(full, { full: true, tree: ft }), FULL(), NOW).view
  assert.ok(!fv.map!.nodes.some(x => x.key === 'a:d1'), 'the interrupted agent folded for the sixteenth worker')
  assert.ok(!fv.map!.nodes.some(x => x.key === 'chip:more'), 'every worker has a seat')
  assert.ok(!laneOf(fv, 't:42')!.agents.some(a => a.id === 'd1'), 'the lane agrees with the map')
})

test('the 1 Hz clock runs only while something works (D.1): not paused, not lingering-only, yes while working', () => {
  const s = generalSnapshot()
  assert.equal(derive(input(s), {}, NOW).view.flags.clock, true, 'working')
  assert.equal(derive(input(PANE_STATES.paused()), {}, NOW).view.flags.clock, false, 'paused run')
  const ended = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 5000 }, d2: { status: 'failed', endedAt: NOW - 4000, lastError: 'boom' }, r1: { status: 'completed', endedAt: NOW - 3000 } })
  const v = derive(input(s, { tree: ended }), {}, NOW).view
  assert.ok(v.lanes.flatMap(l => l.agents).length > 0, 'the lanes still draw the lingering agents')
  assert.equal(v.flags.clock, false, 'lingering-only lanes need no clock')
  const waiting = treeFor(s, { d1: { status: 'completed', endedAt: NOW - 5000 }, d2: { status: 'waiting' }, r1: { status: 'completed', endedAt: NOW - 3000 } })
  assert.equal(derive(input(s, { tree: waiting }), {}, NOW).view.flags.clock, true, 'a waiting agent still counts its time')
  assert.equal(derive({ ...input(s), host: { fullscreen: false, visible: false, reducedMotion: false } }, {}, NOW).view.flags.clock, false, 'hidden tab')
})

test('"+n more working" counts every working agent without a seat, also on a station that is windowed out (mockup renderMap)', () => {
  const s = generalSnapshot()
  for (let id = 47; id <= 54; id++) s.tasks!.push(task(id))
  s.team.live.push(liveTag('x7', 'task:54'))
  const v = derive(input(s, { full: true }), FULL(), NOW).view
  const m = v.map!
  assert.ok(!m.nodes.some(x => x.key === 's:54'), 'task 54 sits in the "up next" group')
  const chip = m.nodes.find(x => x.key === 'chip:more')
  assert.ok(chip && chip.kind === 'chip' && chip.text === '+1 more working')
  const mapWorking = m.nodes.filter(x => x.kind === 'agent' && x.status === 'running').length
  assert.equal(mapWorking + 1, v.counts.working, 'map nodes plus the chip agree with the header count')
  assert.equal(Number(v.header.stats.agents.value), v.counts.working)
})

test('a new agent node enters from its spawner: the handing-off or parent agent on the map, else its station, else the orchestrator', () => {
  const s = generalSnapshot()
  s.team.live.push(liveTag('c2', 'task:42', { handoffFrom: 'd1' }))
  s.team.live.push(liveTag('st1', null, { role: 'planner', display: 'Planner', glyph: 'plan' }))
  const tree = treeFor(s)
  const r1 = tree.children.find(c => c.id === 'r1')!
  r1.children.push(node('k1', { parentId: 'r1', depth: 2, tag: liveTag('k1', 'task:41'), startedAt: T0 + 9000 }))
  const m = derive(input(s, { full: true, tree }), FULL(), NOW).view.map!
  const from = (k: string) => {
    const n = m.nodes.find(x => x.key === k)
    return n && n.kind === 'agent' ? n.enterFrom : null
  }
  assert.equal(from('a:c2'), 'a:d1', 'handed off by an agent on the map')
  assert.equal(from('a:k1'), 'a:r1', 'spawned by a parent agent on the map')
  assert.equal(from('a:d1'), 's:42', 'handed off by an agent that is not on the map: its station')
  assert.equal(from('a:r1'), 's:41', 'spawned by the orchestrator: its station')
  assert.equal(from('a:st1'), 'orch', 'staff, spawned by the orchestrator')
})

test('tokens and agents of the whole run: the snapshot run totals are the floor once agents leave the tree (mockup statsHTML, factsHTML)', () => {
  // generalSnapshot: health.activity is 412 events, 6 agents, 182,400 tokens; the tree holds only the live agents.
  const s = generalSnapshot()
  const v = derive(input(s), {}, NOW).view
  assert.equal(v.header.stats.tokens.value, '182.4k')
  const agents = Math.max(6, s.team.live.length)
  assert.equal(v.facts.rows.find(r => r.key === 'activity')!.value, `412 events, ${String(agents)} agents, 182.4k tokens`)
  assert.equal(derive(input(s, { tree: null }), {}, NOW).view.header.stats.tokens.value, '182.4k', 'without a tree, the snapshot totals')
  // A tree that holds more than the snapshot total (the orchestrator's own tokens) wins.
  const big = treeFor(s, {}, { tokens: 500_000 })
  const expected = 500_000 + big.children.reduce((n, a) => n + a.tokens, 0)
  assert.equal(derive(input(s, { tree: big }), {}, NOW).view.header.stats.tokens.value, fmtK(expected))
  // Agents that finished and left the tree still count: neither stat drops when they go.
  const before = derive(input(s), {}, NOW)
  const left = structuredClone(s)
  left.team.live = left.team.live.slice(0, 1)
  left.rev += 1
  const after = derive(input(left), {}, NOW + 1000, before.memo).view
  assert.equal(after.header.stats.tokens.value, before.view.header.stats.tokens.value)
  assert.equal(after.facts.rows.find(r => r.key === 'activity')!.value, `412 events, 6 agents, 182.4k tokens`)
})

test('loading: the track shows the nine general phases with the Approval diamond, all pending and dimmed (mockup phaseTrack)', () => {
  for (const full of [false, true]) {
    const v = derive(input(null, { full }), full ? FULL() : {}, NOW).view
    assert.equal(v.screen, 'loading')
    assert.equal(v.track.pips.length, 9)
    assert.deepEqual(v.track.pips.filter(p => p.human).map(p => p.key), ['approval'])
    assert.ok(v.track.pips.every(p => p.state === 'pending' && !p.isNow))
    assert.ok(v.track.dim)
  }
})

test('a stopped campaign: the stopped card reads "Planning" and the meta keeps the pair without an ETA (mockup nowCard, metaLine)', () => {
  const s = PANE_STATES.campaignStopped()
  s.now = NOW_CARDS.stopped({ key: 'stopped', at: AT })
  for (const full of [false, true]) {
    const v = derive(input(s, { full }), full ? FULL() : {}, NOW).view
    assert.equal(v.now!.state, 'Planning')
    assert.equal(v.now!.title, 'Running the port as an ordinary task')
    assert.equal(v.header.meta, 'invoices, C++ to Rust')
  }
  // A later working card of the run, past planning, names its phase again.
  const later = PANE_STATES.campaignStopped()
  later.now = NOW_CARDS.working({ key: 'w9', at: AT, title: 'Writing the port' })
  assert.equal(derive(input(later), {}, NOW).view.now!.state, 'Implementation')
  // The model owns the stopped card's key: a host provider passing its own key still gets "Planning"
  // past planning (mockup nowCard line 1251), in both modes.
  const host = PANE_STATES.campaignStopped()
  host.now = NOW_CARDS.stopped({ key: 'host-stop-7', at: AT })
  assert.equal(host.now.key, STOPPED_NOW_KEY)
  for (const full of [false, true]) {
    const v = derive(input(host, { full }), full ? FULL() : {}, NOW).view
    assert.equal(v.now!.state, 'Planning')
    assert.equal(v.now!.key, STOPPED_NOW_KEY)
  }
})

test('the first snapshot after loading is the first paint: no announcements, no "from", only the newest handoff pulses (13, mockup renderMap)', () => {
  const s = generalSnapshot()
  // A complete task without agents on it (agents on a complete task fold, and both ends of the
  // handoff below must be drawn).
  s.tasks![3] = { ...s.tasks![3]!, status: 'complete' }
  s.team.live.push({ agentId: 't1', role: 'test-author', display: 'Test author', glyph: 'test', station: 'task:42', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null })
  // A handoff between two agents that are both on the map (would pulse if it were new).
  s.team.edges.push({ from: 'd1', to: 'r1', kind: 'handoff', at: '2026-11-13T14:03:00.000Z' })
  const tree = treeFor(s, { t1: { status: 'completed', endedAt: NOW - 100 } })
  const loading = derive(input(null, { full: true }), { ...FULL(), loadingSince: NOW - 800 }, NOW - 800)
  assert.equal(loading.view.screen, 'loading')
  assert.equal(loading.memo.started, false, 'a loading frame is not the first paint')
  const first = derive(input(s, { full: true, tree }), FULL(), NOW, loading.memo)
  const v = first.view
  assert.equal(v.screen, 'pane')
  assert.ok(v.map, 'drawn as the map')
  assert.equal(v.announce, null)
  assert.equal(first.memo.announcer.dueAt, null, 'nothing queued for the screen reader')
  assert.equal(first.memo.announcer.queue.length, 0)
  assert.equal(first.memo.announcer.nowTitle, null)
  // The handoff of the newest step pulses on the first paint, as the mockup pulses the newest
  // handoffs on its first render after a fast-forward (r.step - h.step <= 1); older ones never.
  assert.deepEqual(v.map!.pulses.map(p => p.key), ['d1>r1@2026-11-13T14:03:00.000Z'])
  assert.ok(v.map!.nodes.some(n => n.key === 'a:d1') && v.map!.nodes.some(n => n.key === 'a:r1'), 'both ends of the handoff are drawn')
  for (const l of v.lanes) for (const a of l.agents) assert.equal(a.from, null, `lane row ${a.id}`)
  for (const n of v.map!.nodes) if (n.kind === 'agent') assert.equal(n.from, null, `map node ${n.key}`)
  assert.equal(first.memo.started, true)
  // Later frames stay quiet for what the first paint already showed.
  const later = derive(input(s, { full: true, tree }), FULL(), NOW + 1300, first.memo)
  assert.equal(later.view.announce, null)
  assert.equal(later.view.map!.pulses.length, 0, 'the pulse window has passed; it never pulses again')
})

test('the part cache never changes the view: every frame equals a derive made without it (D.1)', () => {
  const g = generalSnapshot()
  const g2 = structuredClone(g)
  g2.tasks![0] = { ...g2.tasks![0]!, status: 'complete' }
  g2.rev += 1
  const tr = translationSnapshot()
  const act = (snap: AidlcSnapshot, who: string, text: string) => treeFor(snap, { [who]: { activity: { tool: 'shell', text, since: T0 } } })
  const frames: [AidlcSnapshot | null, Partial<PaneUi>, PaneInput['tree'] | undefined][] = [
    [g, FULL(), undefined],
    [g, FULL(), act(g, 'd2', 'Re-running tests/backfill')],
    [g, { ...FULL(), sel: 'task:43' }, act(g, 'd2', 'Re-running tests/backfill')],
    [g2, { ...FULL(), sel: 'task:43' }, undefined],
    [g2, { ...FULL(), view: 'timeline' }, undefined],
    [g2, { ...FULL(), view: 'timeline' }, act(g2, 'd1', 'Reading conftest.py')],
    [g2, { paneWidth: 420, completeAll: true, open: 't:42' }, undefined],
    [g2, { paneWidth: 420, completeAll: true }, undefined],
    [PANE_STATES.paused(), { paneWidth: 420 }, undefined],
    [g, { paneWidth: 420 }, undefined],
    [tr, FULL(), undefined],
    [tr, { ...FULL(), view: 'timeline' }, undefined],
    [tr, { paneWidth: 420, open: 'm:poly' }, undefined],
    [PANE_STATES.campaignStopped(), { paneWidth: 420 }, undefined],
    [null, { paneWidth: 420, loadingSince: NOW }, null],
  ]
  let memo: ModelMemo | null = null
  frames.forEach(([snap, ui, tree], i) => {
    const at = NOW + i * 700
    const inp = input(snap, { full: ui.mapBox != null, tree })
    const r: DeriveResult = derive(inp, ui, at, memo)
    const fresh = derive(inp, ui, at, memo ? { ...memo, parts: new Map(), view: null } : null).view
    assert.deepEqual(r.view, fresh, `frame ${String(i)}`)
    memo = r.memo
  })
})

test('an activity-only frame keeps the plan column, the closed lanes, the station nodes, the activity list and the timeline (D.1)', () => {
  const s = generalSnapshot()
  s.tasks![3] = { ...s.tasks![3]!, status: 'complete', commit: '1f3a9c2deadbeef' }
  for (const view of ['map', 'timeline'] as const) {
    const ui = { ...FULL(), view, completeAll: true }
    const a = derive(input(s, { full: true }), ui, NOW)
    const tree = treeFor(s, { d2: { activity: { tool: 'shell', text: 'Re-running tests/backfill', since: NOW } } })
    const b = derive(input(s, { full: true, tree }), ui, NOW + 300, a.memo).view
    assert.equal(b.plan, a.view.plan)
    assert.equal(b.log, a.view.log)
    assert.equal(b.upNext.rows.length, a.view.upNext.rows.length)
    b.upNext.rows.forEach((r, i) => assert.equal(r, a.view.upNext.rows[i]))
    b.complete.rows.forEach((r, i) => assert.equal(r, a.view.complete.rows[i]))
    if (view === 'map') {
      for (const n of b.map!.nodes) if (n.kind === 'task') assert.equal(n, a.view.map!.nodes.find(x => x.key === n.key))
    } else assert.equal(b.timeline, a.view.timeline, 'the same 1 Hz tick: the same timeline')
  }
})
