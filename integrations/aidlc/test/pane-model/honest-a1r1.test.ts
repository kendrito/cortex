process.env.TZ = 'UTC'
/**
 * A03 adversarial round 1 (a1-r1): the pane never claims more than the data proves. One test per
 * fix: no invented working card for an ended run, no "passed" pip without a result, honest close
 * lines, no invented checks while the kit is down, honest done card and evidence tiles, "not tested
 * yet" for unknown coverage, no snapshot time as a gate time, done never above the total.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AidlcSnapshot, RunState } from '../../src/contract/index.js'
import { CAMPAIGN, FACTS, NOW_CARDS, buildLog, derive } from '../../src/pane/model/index.js'
import type { PaneView, TrackPip } from '../../src/pane/model/index.js'
import { AT, EARLIER, PANE_STATES, every, gates, generalSnapshot, paneInput, task, translationSnapshot } from '../fixtures/contract/snapshots.js'

const NOW = Date.parse(AT)
const FULL = { paneWidth: 1440, mapBox: { w: 784, h: 779 } }
const view = (s: AidlcSnapshot, full = false): PaneView => derive(paneInput(s, full), full ? FULL : {}, NOW).view
const pip = (v: PaneView, key: string): TrackPip => v.track.pips.find(p => p.key === key)!

test('Now card: no invented working card when the host sent none and the run is not running', () => {
  const ended: RunState[] = ['finished', 'cancelled', 'failed', 'paused', 'held', 'waiting_human']
  for (const state of ended) {
    const s = generalSnapshot()
    s.now = null
    s.run = { ...s.run!, state, ended_at: state === 'finished' || state === 'cancelled' || state === 'failed' ? AT : null }
    assert.equal(view(s).now, null, `${state}: no card`)
  }
  // Running (or no run known yet): the plain sentence stays.
  const running = generalSnapshot()
  running.now = null
  assert.equal(view(running).now!.title, 'Implementation, 3 agents working')
  const noRun = generalSnapshot()
  noRun.now = null
  noRun.run = null
  assert.equal(view(noRun).now!.kind, 'working')
})

test('plan track: a gate phase behind the current one without a result is not drawn passed', () => {
  const s = generalSnapshot()
  s.run = { ...s.run!, phase: 'validation' }   // Implementation is behind, the check has no result for it
  const v = view(s)
  const imp = pip(v, 'implementation')
  assert.equal(imp.state, 'pending')
  assert.equal(imp.aria, 'G-IMP Implementation, hard gate, no result')
  assert.equal(imp.title, 'Implementation, G-IMP: no result')
  assert.ok(!imp.aria.includes('passed'))
  assert.equal(pip(v, 'validation').state, 'cur')
  // The approval diamond has no gate: behind the current phase it reads approved (passed).
  assert.equal(pip(v, 'approval').state, 'pass')
  // With its result the phase draws passed.
  s.health.check.gates.implementation = 'PASS'
  const w = view(s)
  assert.equal(pip(w, 'implementation').state, 'pass')
  assert.equal(pip(w, 'implementation').aria, 'G-IMP Implementation, hard gate, passed')
  // A finished run never draws a failed gate as passed.
  const fin = PANE_STATES.finished()
  fin.health.check.gates = { ...fin.health.check.gates, validation: 'FAIL' }
  assert.equal(pip(view(fin), 'validation').state, 'fail')
})

test('plan track: a phase behind the current one without a result carries the 4.2 unknown mark', () => {
  const s = generalSnapshot()
  s.run = { ...s.run!, phase: 'validation' }
  const v = view(s)
  const imp = pip(v, 'implementation')
  assert.equal(imp.unknown, true, 'no result behind the current phase: unknown')
  assert.equal(imp.state, 'pending')
  assert.equal(imp.connector, false, 'its connector stays pending')
  assert.equal(pip(v, 'approval').unknown, false, 'the approval diamond has no gate: never unknown')
  const cur = v.track.pips.findIndex(p => p.key === 'validation')
  for (const p of v.track.pips.slice(cur)) assert.equal(p.unknown, false, `${p.key} (current or after it): not unknown`)
  // With a PASS the mark goes.
  s.health.check.gates.implementation = 'PASS'
  assert.equal(pip(view(s), 'implementation').unknown, false)
  // A finished run (adversarial round 2, N2): every gate pip without a result is unknown, never
  // passed; the approval diamond (no gate) reads approved.
  const fin = PANE_STATES.finished()
  fin.health.check.gates = {}
  for (const p of view(fin).track.pips) assert.equal(p.unknown, !p.human, `finished ${p.key}`)
})

test('activity log: the close line claims "every hard gate passed" only when every hard gate passed', () => {
  const s = generalSnapshot()
  s.tasks![0] = { ...s.tasks![0]!, status: 'complete', gates: gates({ ...every('pass'), integration: 'fail' }) }       // hard gate failed
  s.tasks![1] = { ...s.tasks![1]!, status: 'complete', gates: gates({ ...every('pass'), audit: 'unknown' }) }         // hard gate without a result
  s.tasks![2] = { ...s.tasks![2]!, status: 'complete', gates: gates({ ...every('pass'), validation: 'fail' }) }       // only a soft gate failed
  s.tasks![3] = { ...s.tasks![3]!, status: 'complete', gates: gates({ ...every('pass'), implementation: 'warn' }) }   // a hard gate passed with a warning
  s.tasks![4] = { ...s.tasks![4]!, status: 'complete', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }) } // never checked
  const text = (id: number) => buildLog(s, []).find(e => e.key === `task:${String(id)}`)?.text
  assert.equal(text(41), 'Task 41 closed')
  assert.equal(text(42), 'Task 42 closed')
  assert.equal(text(43), 'Task 43 closed, every hard gate passed')
  assert.equal(text(44), 'Task 44 closed, every hard gate passed')
  assert.equal(text(45), 'Task 45 closed')
})

test('kit down, first paint: no gate is worded as a check, other unknown gates keep their result', () => {
  const s = generalSnapshot()
  s.kit = { ...s.kit, ok: false }
  s.tasks = [
    // In flight: Implementation may have been checked, but one snapshot cannot prove it (R5): no line.
    task(42, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'unknown', validation: 'unknown' }) }),
    // Not started: an unknown result is no check in flight.
    task(44, { status: 'pending', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'unknown' }) }),
    // Closed: its unknown Deploy readiness keeps "no result" (mockup Task 44).
    task(41, { status: 'complete', gates: gates({ ...every('pass'), deployment: 'unknown' }) }),
    // Never checked (no time): no line at all.
    task(45, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }).map(g => (g.key === 'implementation' ? { ...g, status: 'unknown' as const, as_of: null } : g)) }),
  ]
  const texts = buildLog(s, []).map(e => e.text)
  assert.ok(!texts.some(t => t.startsWith('Task 42: checking') || t === 'Task 42: Implementation no result'), texts.join(' | '))
  assert.ok(texts.includes('Task 42: Validation no result'))
  assert.ok(!texts.includes('Task 44: checking Implementation'))
  assert.ok(texts.includes('Task 44: Implementation no result'))
  assert.ok(!texts.includes('Task 41: checking Deploy readiness'))
  assert.ok(texts.includes('Task 41: Deploy readiness no result'))
  assert.ok(!texts.some(t => t.startsWith('Task 45:')), 'a gate never checked makes no line')
})

test('done card: "Every requirement traces to a passing test" only when every requirement does', () => {
  const base = { key: 'd', at: AT, allEight: true, warned: [] as string[], noResultTasks: [] as number[], tasksClosed: 6, agents: 12, retried: 0, elapsedMs: 0 }
  const all = NOW_CARDS.doneGeneral({ ...base, staticOnly: [], reqsCovered: 9, reqsTotal: 9 })
  assert.equal(all.title, 'All eight gates passed. The plan is complete.')
  assert.equal(all.detail, 'Every requirement traces to a passing test.')
  const staticOne = NOW_CARDS.doneGeneral({ ...base, staticOnly: ['REQ-008'], reqsCovered: 8, reqsTotal: 9 })
  assert.equal(staticOne.title, 'All eight gates passed. The plan is complete.')
  assert.equal(staticOne.detail, 'REQ-008 has static coverage only.')
  // reqsCovered counts passing tests only, static excluded (mockup cov): 9 requirements, 6 passed,
  // 1 static (REQ-008), 2 not run. A host that adds static to reqsCovered (7) would make this 1.
  const gap = NOW_CARDS.doneGeneral({ ...base, staticOnly: ['REQ-008'], reqsCovered: 6, reqsTotal: 9 })
  assert.equal(gap.detail, 'REQ-008 has static coverage only. 2 requirements have no passing test.', 'reqsCovered = requirements with a passing test, static excluded')
  assert.equal(gap.stats.find(x => x.label === 'requirements covered')!.value, '6 of 9')
  const one = NOW_CARDS.doneGeneral({ ...base, staticOnly: [], reqsCovered: 8, reqsTotal: 9 })
  assert.equal(one.detail, '1 requirement has no passing test.')
  const none = NOW_CARDS.doneGeneral({ ...base, staticOnly: [], reqsCovered: 0, reqsTotal: 0 })
  assert.ok(!none.detail.includes('Every requirement'), 'no requirements: no claim')
})

test('evidence tiles: the unsafe line follows unsafe.justified; the lint line never claims rules', () => {
  const tiles = (s: AidlcSnapshot) => view(s, true).campaign!.evidence!
  const s = translationSnapshot()
  assert.equal(tiles(s).unsafe.detail, 'Each one has a justification comment. Limit 8 per unit')   // fixture: 2 used, 2 justified
  s.campaign = { ...s.campaign!, unsafe: { budget: 8, used: 3, justified: 1 } }
  assert.equal(tiles(s).unsafe.detail, '1 of 3 have a justification comment. Limit 8 per unit')
  s.campaign = { ...s.campaign!, unsafe: { budget: 8, used: 0, justified: 0 } }
  assert.equal(tiles(s).unsafe.detail, 'No unsafe blocks used. Limit 8 per unit')
  const lint = (tool: string | null, warnings: number) => {
    const t = translationSnapshot()
    t.campaign = { ...t.campaign!, evidence: { ...t.campaign!.evidence, lint: { tool, warnings } } }
    return tiles(t).lint
  }
  assert.equal(lint('clippy', 0).detail, 'Clean on the last lint run')
  assert.equal(lint('clippy', 3).detail, 'From the last lint run')
  assert.equal(lint('clippy', 3).value, '3')
  assert.deepEqual([lint(null, 0).value, lint(null, 0).detail, lint(null, 0).title], ['–', 'No lint result yet', CAMPAIGN.evidence.lint])
  assert.ok(!JSON.stringify(view(translationSnapshot(), true).campaign).includes('Mapping-table rules enforced'))
})

test('requirements facts: unknown or static coverage reads "not tested yet", never "0 passing"', () => {
  for (const covered of ['unknown', 'static'] as const) {
    const s = generalSnapshot()
    s.requirements = s.requirements!.map(q => ({ ...q, covered }))
    const v = view(s)
    assert.equal(v.facts.rows.find(r => r.key === 'reqs')!.value, FACTS.notTestedYet, covered)
    assert.equal(v.factsBar!.first.strong, FACTS.notTestedYet, covered)
    assert.equal(v.factsBar!.first.tone, 'idle')
  }
  const s = generalSnapshot()
  s.requirements = s.requirements!.map((q, i) => ({ ...q, covered: i === 0 ? 'passed' as const : 'unknown' as const }))
  const v = view(s)
  assert.equal(v.facts.rows.find(r => r.key === 'reqs')!.value, FACTS.coveredByPassing(1))
  assert.equal(v.factsBar!.first.strong, FACTS.passing(1))
})

test('above the 400 cap: done counts at most the omitted tasks on top of the complete ones sent', () => {
  const s = generalSnapshot()
  const sent = s.tasks!.filter(t => t.status === 'complete').length
  s.tasks_omitted = 10
  s.done_count = 500                                 // the workspace count, archived tasks included
  const total = s.tasks!.length + 10
  const v = view(s)
  assert.equal(v.header.stats.first.value, String(sent + 10))
  assert.equal(v.header.stats.first.total, `/${String(total)}`)
  assert.ok(v.header.meta.includes(`${String(sent + 10)} of ${String(total)} tasks complete`), v.header.meta)
  s.done_count = sent + 3
  assert.equal(view(s).header.stats.first.value, String(sent + 3))
  s.done_count = 0
  assert.equal(view(s).header.stats.first.value, String(sent))
})

test('task detail: no gate result and no kit check gives "No gate results yet", never the snapshot time', () => {
  const s = generalSnapshot()
  for (const t of s.tasks!) t.gates = t.gates.map(g => ({ ...g, status: 'pending' as const, as_of: null, previous: [] }))
  s.health.check = { ...s.health.check, result: 'never', as_of: null, gates: {} }
  const sel = (snap: AidlcSnapshot) => {
    const x = derive(paneInput(snap, true), { ...FULL, sel: 'task:43' }, NOW).view.inspector.selection
    assert.ok(x && x.kind === 'task')
    return x.detail.asOf
  }
  assert.equal(sel(s), 'No gate results yet')
  s.health.check = { ...s.health.check, result: 'passed', as_of: EARLIER }
  assert.equal(sel(s), 'Gate results as of 13:40')
})
