process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSnapshot } from '../../src/contract/index.js'
import type { AidlcSnapshot, NowCard } from '../../src/contract/index.js'
import { NOW, NOW_CARDS, STOPPED_NOW_KEY, derive, loadingNow } from '../../src/pane/model/index.js'
import type { NowView, PaneUi } from '../../src/pane/model/index.js'
import { AT, EARLIER, PANE_STATES, generalSnapshot, paneInput } from '../fixtures/contract/snapshots.js'

const at = Date.parse(AT)
const nowOf = (snap: AidlcSnapshot, ui: Partial<PaneUi> = {}): NowView => derive(paneInput(snap), ui, at).view.now!
const withCard = (card: NowCard) => { const s = generalSnapshot(); s.now = card; return s }

test('every builder card is contract-valid', () => {
  const cards: NowCard[] = [
    NOW_CARDS.working({ key: 'w1', at: AT, title: 'Writing the plan', detail: 'The planner is splitting the design into tasks.' }),
    NOW_CARDS.approval({ key: 'a1', at: AT, title: 'The design is ready for your approval', detail: 'Planning starts once you approve.', refs: [{ label: 'HLD', path: 'docs/design/hld/export-pipeline.md' }], approval: 'appr-design' }),
    NOW_CARDS.question({ key: 'q1', at: AT, title: 'Should internal service accounts share the limit?', detail: NOW_CARDS.questionDetail('Task 44 needs this.', true), approval: 'appr-question' }),
    NOW_CARDS.held({ key: 'h1', at: AT, task: 43 }),
    NOW_CARDS.paused({ key: 'p1', at: AT, error: 'The run loop stopped after the session restarted.' }),
    NOW_CARDS.roundLimit({ key: 'r1', at: AT, rounds: 512 }),
    NOW_CARDS.kitTimeout({ key: 'k1', at: AT, command: 'aidlc status', seconds: 30, since: AT, asOf: EARLIER }),
    NOW_CARDS.pythonMissing({ key: 'k2', at: AT }),
    NOW_CARDS.doneGeneral({ key: 'd1', at: AT, allEight: false, warned: ['Validation'], noResultTasks: [44], staticOnly: ['REQ-008'], tasksClosed: 6, reqsCovered: 8, reqsTotal: 9, agents: 14, retried: 2, elapsedMs: 22 * 60000 }),
    NOW_CARDS.doneTranslation({ key: 'd2', at: AT, verified: 213, total: 214, target: 'Rust', parked: 1, linesVerified: 47900, cases: 20800, unsafeUsed: 2, unsafeBudget: 8 }),
    NOW_CARDS.campaignWorking({ key: 'c1', at: AT, verified: 92, total: 214, inFlight: 9, parked: 1, working: 6 }),
    NOW_CARDS.stopped({ key: 's1', at: AT }),
  ]
  assert.equal(cards[cards.length - 1]!.key, STOPPED_NOW_KEY, 'the stopped card always carries the key the model owns')
  for (const c of cards) {
    const r = validateSnapshot(withCard(c))
    assert.deepEqual(r.ok ? [] : r.problems, [], c.key)
  }
})

test('5.4 kinds: state word, dot, needs line and fine print per kind', () => {
  const working = nowOf(generalSnapshot())
  assert.equal(working.state, 'Implementation')
  assert.equal(working.dot, 'run')
  assert.deepEqual(working.needs, { text: 'Nothing needed from you.', needed: false })
  const appr = nowOf(withCard(NOW_CARDS.approval({ key: 'a', at: AT, title: 'The design is ready for your approval', detail: 'Planning starts once you approve.', refs: [{ label: 'HLD', path: 'docs/design/hld/export-pipeline.md' }], approval: 'appr-design' })))
  assert.equal(appr.state, 'Needs you')
  assert.equal(appr.dot, 'wait')
  assert.deepEqual(appr.actions.map(a => [a.id, a.label, a.primary]), [['approve', 'Approve design', true], ['request-changes', 'Request changes', false]])
  assert.deepEqual(appr.link, { id: 'open-ref', label: 'Open the design', path: 'docs/design/hld/export-pipeline.md' })
  assert.equal(appr.fine, 'Approving records a human review under your git identity. Agents cannot approve.')
  assert.equal(appr.needs.text, 'approve the design or ask for changes.')
  assert.equal(appr.clampDetail, false)
  assert.deepEqual(appr.refs[0]!.segments, ['docs/', 'design/', 'hld/', 'export-pipeline.md'])
  const q = nowOf(withCard(NOW_CARDS.question({ key: 'q', at: AT, title: 'Should internal service accounts share the 10 per minute export limit?', detail: 'Task 44 needs this.', approval: 'x' })))
  assert.equal(q.clampTitle, false, 'a question is shown whole (5.4 r2)')
  assert.equal(q.needs.text, "answer the orchestrator's question in the chat.")
  const held = nowOf(withCard(NOW_CARDS.held({ key: 'h', at: AT, task: 43 })))
  assert.equal(held.state, 'Needs you')
  assert.equal(held.needs.text, 'record the review for Task 43 with the kit in a terminal, or relax that gate with the gear.')
  const paused = nowOf(withCard(NOW_CARDS.paused({ key: 'p', at: AT, error: 'The run loop stopped after the session restarted.' })))
  assert.equal(paused.state, 'Paused')
  assert.equal(paused.dot, 'idle')
  assert.equal(paused.needs.text, 'resume the run when you are ready.')
  const kit = nowOf(withCard(NOW_CARDS.kitTimeout({ key: 'k', at: AT, command: 'aidlc status', seconds: 30, since: '2026-11-13T14:19:00Z', asOf: '2026-11-13T14:13:00Z' })))
  assert.equal(kit.state, 'Problem')
  assert.equal(kit.dot, 'bad')
  assert.equal(kit.detail, 'aidlc status timed out after 30 s at 14:19. Gate results are from 14:13, before it stopped. Guards are failing open, so writes under aidlc/reviews are not being checked.')
  assert.equal(kit.needs.text, 'retry the kit, or check its path.')
  assert.equal(kit.clampDetail, false, 'a consequence is never cut (5.4 r1)')
  const done = nowOf(withCard(NOW_CARDS.doneGeneral({ key: 'd', at: AT, allEight: false, warned: ['Validation'], noResultTasks: [44], staticOnly: ['REQ-008'], tasksClosed: 6, reqsCovered: 8, reqsTotal: 9, agents: 14, retried: 2, elapsedMs: 22 * 60000 })))
  assert.equal(done.state, 'Done')
  assert.equal(done.dot, 'ok')
  assert.deepEqual(done.link, { id: 'open-summary', label: 'Open the summary', path: null })
  assert.deepEqual(done.stats.map(s => s.value), ['6', '8 of 9', '14, 2 retried', '22 min'])
  assert.deepEqual(done.needs, { text: 'Nothing needed from you.', needed: false })
})

test('5.4 r1 honest done titles and the "needs" rule', () => {
  const allEight = NOW_CARDS.doneGeneral({ key: 'd', at: AT, allEight: true, warned: [], noResultTasks: [], staticOnly: [], tasksClosed: 6, reqsCovered: 9, reqsTotal: 9, agents: 12, retried: 0, elapsedMs: 0 })
  assert.equal(allEight.title, 'All eight gates passed. The plan is complete.')
  assert.equal(allEight.detail, 'Every requirement traces to a passing test.')
  const some = NOW_CARDS.doneGeneral({ key: 'd', at: AT, allEight: false, warned: ['Validation'], noResultTasks: [44], staticOnly: ['REQ-008'], tasksClosed: 6, reqsCovered: 8, reqsTotal: 9, agents: 12, retried: 0, elapsedMs: 0 })
  assert.equal(some.title, 'Every hard gate passed. The plan is complete.')
  assert.equal(some.detail, 'Validation passed with a warning; Task 44 has no deploy readiness result. REQ-008 has static coverage only.')
  // A card with a primary action never reads "Nothing needed from you." (5.4 r1).
  for (const snap of [PANE_STATES.kitProblem(), PANE_STATES.paused(), PANE_STATES.held(), PANE_STATES.approval(), PANE_STATES.question(), PANE_STATES.finished(), PANE_STATES.continueAfterFailure()]) {
    const n = nowOf(snap)
    const primary = n.actions.some(a => a.primary)
    if (primary) assert.equal(n.needs.needed, true, snap.now!.key)
  }
  assert.equal(nowOf(PANE_STATES.finished()).needs.text, 'open summary.')
})

test('5.4 buttons: disabled while the kit is down or a click is in flight; "Approving" on the button', () => {
  const s = PANE_STATES.approval()
  const inFlight = nowOf(s, { inFlight: 'approve' })
  assert.equal(inFlight.actions[0]!.label, 'Approving')
  assert.ok(inFlight.actions.every(a => a.disabled))
  s.kit = { ...s.kit, ok: false }
  const down = nowOf(s)
  assert.equal(down.actions.find(a => a.id === 'approve')!.disabled, true)
  assert.equal(down.actions.find(a => a.id === 'request-changes')!.disabled, false)
})

test('5.4 no approve route: the command to copy replaces the Approve button', () => {
  const n = nowOf(PANE_STATES.approval(), { approveRoute: false })
  assert.deepEqual(n.actions.map(a => a.id), ['request-changes'])
  assert.deepEqual(n.command, { text: 'aidlc review approve --gate design', copyLabel: 'Copy the approval command' })
  assert.ok(n.detail.endsWith('This Cortex version cannot approve from the pane, so run the command below in a terminal.'))
  assert.equal(n.fine, 'The command records a human review under your git identity. Agents cannot run it.')
  assert.equal(n.needs.text, 'run the approval command, or ask for changes.')
})

test('5.4 request changes: the note box replaces the buttons', () => {
  const n = nowOf(PANE_STATES.approval(), { noteOpen: true })
  assert.equal(n.actions.length, 0)
  assert.deepEqual(n.note, { open: true, busy: false, label: 'Note for the planner', placeholder: 'What should change in the design?', send: 'Send to the planner', cancel: 'Cancel' })
})

test('5.4 request changes: a note box opened for one approval is not drawn for the next one', () => {
  assert.ok(nowOf(PANE_STATES.approval(), { noteOpen: true, noteFor: 'appr-design' }).note, 'drawn for the approval it was opened for')
  const s = PANE_STATES.approval()
  s.approvals = s.approvals.map(a => ({ ...a, id: 'appr-design-2' }))
  s.now = { ...s.now!, actions: s.now!.actions.map(a => ({ ...a, approval: 'appr-design-2' })) }
  const n = nowOf(s, { noteOpen: true, noteFor: 'appr-design' })
  assert.equal(n.note, null)
  assert.deepEqual(n.actions.map(a => a.id), ['approve', 'request-changes'])
})

test('no host card: the pane derives the plain sentence "Implementation, 3 agents working"', () => {
  const s = generalSnapshot()
  s.now = null
  const n = nowOf(s)
  assert.equal(n.kind, 'working')
  assert.equal(n.title, 'Implementation, 3 agents working')
  assert.equal(n.key, 'w0')
})

test('9.5 loading: "Reading the plan", then after 4 s the problem card with Retry', () => {
  const ui = { loadingSince: 1000, loadFailed: false } as PaneUi
  const l = loadingNow(ui, 2000)
  assert.equal(l.state, 'Starting')
  assert.equal(l.title, 'Reading the plan')
  assert.equal(l.needs.needed, false)
  const f = loadingNow(ui, 5000)
  assert.equal(f.kind, 'problem')
  assert.equal(f.title, 'The plan could not be read')
  assert.deepEqual(f.actions.map(a => a.label), ['Retry'])
  assert.equal(f.needs.text, NOW.needs.loadFailed)
  const view = derive(paneInput(null), { loadingSince: 1000 }, 2000).view
  assert.equal(view.wakeAt, 5000, 'a wake-up is due when the 4 s pass')
})
