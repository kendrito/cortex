process.env.TZ = 'UTC'
/**
 * A03 adversarial round 2 (a2-r1): the pane never claims more than the data proves, round two.
 * N2 finished track without results, N3 done card with unknown coverage, N7 idle plain card, R5 no
 * invented check line on a kit-down first paint, R16 the F.5 per-pair label, fmtK millions, and the
 * current phase marked when its gate is off.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentNode, AidlcSnapshot, GateKey } from '../../src/contract/index.js'
import { CAMPAIGN, NOW_CARDS, buildLog, campaignView, derive, fmtK } from '../../src/pane/model/index.js'
import type { PaneView, TrackPip } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, campaignBlock, gates, generalSnapshot, paneInput, task, translationSnapshot, unmeasuredCampaignBlock } from '../fixtures/contract/snapshots.js'
import { node } from './tree.js'

const NOW = Date.parse(AT)
const view = (s: AidlcSnapshot): PaneView => derive(paneInput(s), {}, NOW).view
const pip = (v: PaneView, key: string): TrackPip => v.track.pips.find(p => p.key === key)!

test('N2: a finished run draws a gate without a result with the unknown mark, never passed', () => {
  const fin = PANE_STATES.finished()
  fin.health.check.gates = {}
  const v = view(fin)
  for (const p of v.track.pips) {
    if (p.human) { assert.equal(p.state, 'pass', 'the approval diamond reads approved'); continue }
    assert.equal(p.state, 'pending', `${p.key}: no result is not passed`)
    assert.equal(p.unknown, true, `${p.key}: unknown mark`)
    assert.ok(p.aria.endsWith('no result') && !p.aria.includes('passed'), p.aria)
  }
  // Every gate passed but Audit has no result: only Audit is unknown.
  const all = PANE_STATES.finished()
  all.health.check.gates = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'PASS' }
  const w = view(all)
  assert.deepEqual(w.track.pips.filter(p => p.unknown).map(p => p.key), ['audit'])
  assert.equal(pip(w, 'implementation').state, 'pass')
  assert.equal(pip(w, 'audit').state, 'pending')
  // WARN, FAIL and SKIP keep their own marks.
  all.health.check.gates = { ...all.health.check.gates, audit: 'PASS', design: 'WARN', validation: 'FAIL', deployment: 'SKIP' }
  const x = view(all)
  assert.equal(pip(x, 'design').state, 'warn')
  assert.equal(pip(x, 'validation').state, 'fail')
  assert.equal(pip(x, 'deployment').state, 'off')
  assert.ok(!x.track.pips.some(p => p.unknown))
})

test('N3: the done card words unknown coverage as no test result and drops the 0 of N stat', () => {
  const base = { key: 'd', at: AT, allEight: false, warned: [] as string[], noResultTasks: [] as number[], staticOnly: [] as string[], tasksClosed: 1, agents: 3, retried: 0, elapsedMs: 60000 }
  const stat = (c: ReturnType<typeof NOW_CARDS.doneGeneral>) => c.stats.find(x => x.label === 'requirements covered')
  // Light setup: Validation off, one requirement with no result.
  const light = NOW_CARDS.doneGeneral({ ...base, reqsCovered: 0, reqsTotal: 1, reqsUnknown: 1, validationOff: true })
  assert.ok(!light.detail.includes('no passing test'), light.detail)
  assert.equal(light.detail, 'Validation is off in this profile, so 1 requirement has no test result.')
  assert.equal(stat(light), undefined, 'no "0 of 1" stat')
  assert.ok(!JSON.stringify(light.stats).includes('0 of 1'))
  // Validation off without a count: every requirement neither passed nor static has no result.
  const offOnly = NOW_CARDS.doneGeneral({ ...base, reqsCovered: 0, reqsTotal: 3, validationOff: true })
  assert.equal(offOnly.detail, 'Validation is off in this profile, so 3 requirements have no test result.')
  assert.equal(stat(offOnly), undefined)
  // Results lost after a restart: unknown, not "no passing test".
  const lost = NOW_CARDS.doneGeneral({ ...base, reqsCovered: 0, reqsTotal: 9, reqsUnknown: 9 })
  assert.equal(lost.detail, '9 requirements have no test result.')
  assert.equal(stat(lost), undefined)
  // Mixed: 9 total, 5 passed, 1 static, 1 failing or not run, 2 unknown.
  const mixed = NOW_CARDS.doneGeneral({ ...base, staticOnly: ['REQ-008'], reqsCovered: 5, reqsTotal: 9, reqsUnknown: 2 })
  assert.equal(mixed.detail, 'REQ-008 has static coverage only. 1 requirement has no passing test. 2 requirements have no test result.')
  assert.equal(stat(mixed)!.value, '5 of 9')
  // Without reqsUnknown the old meaning holds (a caller with known results).
  const known = NOW_CARDS.doneGeneral({ ...base, reqsCovered: 8, reqsTotal: 9 })
  assert.equal(known.detail, '1 requirement has no passing test.')
  assert.equal(stat(known)!.value, '8 of 9')
  // A count above the gap is clamped.
  const clamp = NOW_CARDS.doneGeneral({ ...base, reqsCovered: 8, reqsTotal: 9, reqsUnknown: 5 })
  assert.equal(clamp.detail, '1 requirement has no test result.')
})

test('N7: the plain card takes the idle dot when no agent works and the orchestrator is idle', () => {
  const s = generalSnapshot()
  s.now = null
  const root = (status: AgentNode['status']): AgentNode => ({ ...node('session-1', { parentId: null, depth: 0, label: 'Orchestrator', status, activity: { tool: null, text: '', since: NOW } }), children: [] })
  const idleIn = { ...paneInput(s), tree: root('interrupted'), session: { ...paneInput(s).session, running: false } }
  const idle = derive(idleIn, {}, NOW).view.now!
  assert.equal(idle.kind, 'working')
  assert.equal(idle.dot, 'idle')
  assert.equal(idle.title, 'Waiting for the next round')
  assert.equal(idle.needs.needed, false)
  // The orchestrator still works: the running dot and the phase sentence stay.
  const busyIn = { ...paneInput(s), tree: root('running') }
  const busy = derive(busyIn, {}, NOW).view.now!
  assert.equal(busy.dot, 'run')
  assert.equal(busy.title, 'Implementation')
  // An agent works under an idle root: running.
  const tag = s.team.live[0]!
  const withAgent = { ...idleIn, tree: { ...root('idle'), children: [node(tag.agentId, { tag })] } }
  const working = derive(withAgent, {}, NOW).view.now!
  assert.equal(working.dot, 'run')
  assert.equal(working.title, 'Implementation, 1 agent working')
  // No tree known (snapshot only): unchanged.
  assert.equal(view(s).now!.dot, 'run')
  // A host card is never replaced.
  const card = generalSnapshot()
  assert.ok(card.now)
  assert.equal(derive({ ...idleIn, snapshot: card }, {}, NOW).view.now!.title, card.now.title)
})

test('R5: a kit-down first paint invents no check line, also when the kit never ran', () => {
  const s = generalSnapshot()
  s.kit = { ...s.kit, ok: false }
  s.tasks = [
    task(42, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'unknown' }) }),
    task(43, { status: 'review', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }).map(g => (g.key === 'implementation' ? { ...g, status: 'unknown' as const, as_of: null } : g)) }),
  ]
  const texts = buildLog(s, []).map(e => e.text)
  assert.ok(!texts.some(t => /^Task \d+: (?:checking|retrying)/u.test(t)), texts.join(' | '))
  // A gate the snapshot shows running is a check line (the host proves it).
  const r = generalSnapshot()
  r.tasks = [task(42, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'running' }) })]
  assert.ok(buildLog(r, []).some(e => e.text === 'Task 42: checking Implementation'))
})

test('R16: the not-live-verified line is the F.5 per-pair label', () => {
  const s = translationSnapshot()
  s.campaign = { ...s.campaign!, live_verified: false }
  assert.equal(derive(paneInput(s), {}, NOW).view.campaign!.notLiveVerified, 'C++ to Rust full loop not live-verified')
  assert.equal(CAMPAIGN.notLiveVerified({ from: 'JavaScript', to: 'TypeScript' }), 'JavaScript to TypeScript full loop not live-verified')
  s.campaign = { ...s.campaign, live_verified: true }
  assert.equal(derive(paneInput(s), {}, NOW).view.campaign!.notLiveVerified, null)
})

test('fmtK: millions from a million, never "1000k"', () => {
  assert.equal(fmtK(19_554_400), '19.6M')
  assert.equal(fmtK(1_000_000), '1M')
  assert.equal(fmtK(999_949), '999.9k')
  assert.equal(fmtK(999_950), '1M')
  assert.equal(fmtK(2_500_000), '2.5M')
  assert.equal(fmtK(37_100), '37.1k')
  assert.equal(fmtK(9569), '9,569')
})

test('plan track: the current phase is marked even when its gate is off (Light at Intake)', () => {
  const OFF: readonly GateKey[] = ['intake', 'design', 'validation', 'integration', 'deployment']
  const s = generalSnapshot()
  s.config = { ...s.config!, profile: 'minimal', design_approval: 'off', gates: s.config!.gates.map(d => (OFF.includes(d.key) ? { ...d, state: 'off' as const } : d)) }
  for (const k of OFF) s.health.check.gates[k] = 'SKIP'
  s.run = { ...s.run!, phase: 'intake' }
  const v = view(s)
  assert.equal(v.track.current, 0)
  const intake = pip(v, 'intake')
  assert.equal(intake.state, 'cur')
  assert.equal(intake.isNow, true)
  assert.ok(intake.aria.endsWith('Intake, gate off, in progress'), intake.aria)
  assert.equal(v.track.pips.filter(p => p.isNow).length, 1)
  assert.equal(pip(v, 'design').state, 'off', 'an off gate after the current phase stays off')
  // An off gate is never checked: while a check runs the current off phase stays cur.
  s.health.check.result = 'running'
  const during = pip(view(s), 'intake')
  assert.equal(during.state, 'cur')
  assert.ok(during.aria.endsWith('gate off, in progress'), during.aria)
  assert.ok(!during.aria.includes('being checked'), during.aria)
  assert.ok(!during.title.includes('being checked'), during.title)
  // A current phase whose gate is on still reads checking while a check runs.
  const on = generalSnapshot()
  on.run = { ...on.run!, phase: 'intake' }
  on.health.check.result = 'running'
  for (const t of on.tasks!) for (const g of t.gates) if (g.status === 'running') g.status = 'pending'
  assert.equal(pip(view(on), 'intake').state, 'checking')
})

test("campaign lines: mockup one-decimal k total, millions form from a million", () => {
  assert.equal(CAMPAIGN.lines(47_900, 48_000), '47.9k of 48.0k lines')
  assert.equal(CAMPAIGN.lines(1_200_000, 1_554_400), '1.2M of 1.6M lines')
  assert.equal(CAMPAIGN.lines(500_000, 999_960), '500k of 1M lines')
})

// requests/A01.md item 21: Campaign.unsafe.used and evidence.lint.warnings are null until measured.
const CLAIMS = ['No unsafe blocks used', 'Each one has a justification comment', 'Clean on the last lint run']

test('evidence tiles: unmeasured unsafe and lint read "Not measured yet", never a clean claim', () => {
  const c = unmeasuredCampaignBlock()
  assert.equal(c.unsafe.used, null)
  assert.equal(c.evidence.lint.warnings, null)
  const ev = campaignView(c).evidence
  assert.ok(ev, 'a running campaign has evidence tiles')
  assert.equal(ev.unsafe.value, '–')
  assert.equal(ev.unsafe.detail, 'Not measured yet')
  assert.equal(ev.unsafe.used, 0, 'the meter lights no segment')
  assert.equal(ev.unsafe.budget, 0, 'no meter: the budget is a limit per unit and no unit figure is in hand')
  assert.equal(ev.lint.value, '–')
  assert.equal(ev.lint.detail, 'Not measured yet')
  const text = JSON.stringify(ev)
  for (const claim of CLAIMS) assert.ok(!text.includes(claim), `no tile says "${claim}"`)
  assert.ok(!/"value":"0"/u.test(JSON.stringify([ev.unsafe, ev.lint])), 'no measured-looking 0')
  // No lint tool at all keeps "No lint result yet".
  const noTool = unmeasuredCampaignBlock()
  noTool.evidence.lint = { tool: null, warnings: null }
  const lint = campaignView(noTool).evidence!.lint
  assert.equal(lint.value, '–')
  assert.equal(lint.detail, 'No lint result yet')
})

test('evidence tiles: measured figures keep their words', () => {
  const c = campaignBlock()
  c.unsafe = { budget: 8, used: 0, justified: 0 }
  c.evidence.lint = { tool: 'clippy', warnings: 0 }
  const ev = campaignView(c).evidence!
  assert.equal(ev.unsafe.value, '0')
  assert.equal(ev.unsafe.detail, 'No unsafe blocks used. Limit 8 per unit')
  assert.equal(ev.lint.value, '0')
  assert.equal(ev.lint.detail, 'Clean on the last lint run')
  c.unsafe = { budget: 8, used: 3, justified: 3 }
  c.evidence.lint = { tool: 'clippy', warnings: 4 }
  const w = campaignView(c).evidence!
  assert.equal(w.unsafe.value, '3')
  assert.equal(w.unsafe.used, 0, 'no meter without the worst unit')
  assert.equal(w.unsafe.detail, 'Each one has a justification comment. Limit 8 per unit')
  assert.equal(w.lint.value, '4')
  assert.equal(w.lint.detail, 'From the last lint run')
  assert.equal(CAMPAIGN.evidence.unsafeDetail(null, 0), 'Not measured yet')
  assert.equal(CAMPAIGN.evidence.lintDetail('clippy', null), 'Not measured yet')
  assert.equal(CAMPAIGN.evidence.lintDetail(null, null), 'No lint result yet')
})

test('done translation card: unmeasured unsafe blocks read "not measured yet"', () => {
  const base = { key: 'd3', at: AT, verified: 213, total: 214, target: 'Rust', parked: 1, linesVerified: 47900, cases: 20800, unsafeBudget: 8 }
  const stat = (unsafeUsed: number | null): string | undefined =>
    NOW_CARDS.doneTranslation({ ...base, unsafeUsed }).stats.find(x => x.label === 'unsafe blocks')?.value
  assert.equal(stat(null), 'not measured yet')
  assert.equal(stat(2), '2, limit 8 per unit')
  assert.equal(stat(0), '0, limit 8 per unit')
})
