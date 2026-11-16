import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FRESH_SESSION, decideDetection, parseCampaignPhrase, scoreGeneral, scoreIntent } from '../../src/detect/index.js'
import type { AutoStart, BorderlineParse, DetectDecision, DetectSessionState, IntentResult } from '../../src/detect/index.js'
import { fixtureA, fixtureB, fixtureC } from './fixtures/workspaces.js'

const CLEAR = 'Port this whole codebase from C++ to Rust and keep behaviour identical.'     // 0.95 on A
const BORDER = 'Translate the data pipeline from Python to Go.'                              // 0.55 on B
const LOW = 'Fix the failing test in poly_test.cpp.'                                          // 0 on A
const PLANNED = 'Plan and implement a user settings page: requirements first, then the API, the database migration and the UI, with tests.' // general 1.0
const PLANNED_BORDER = 'Build a REST API with user authentication, a Postgres schema and an admin dashboard.' // general 0.55

const AGREE: BorderlineParse = { ok: true, verdict: { intent: 'translation', source: 'Python', target: 'Go', scope: 'module', confidence: 0.82 } }
const FEATURE: BorderlineParse = { ok: true, verdict: { intent: 'feature', source: null, target: null, scope: 'project', confidence: 0.9 } }
const UNSURE: BorderlineParse = { ok: true, verdict: { intent: 'translation', source: 'Python', target: 'Go', scope: 'module', confidence: 0.6 } }
const UNIT: BorderlineParse = { ok: true, verdict: { intent: 'translation', source: 'Python', target: 'Go', scope: 'unit', confidence: 0.95 } }
const OTHER: BorderlineParse = { ok: true, verdict: { intent: 'other', source: null, target: null, scope: 'unit', confidence: 0.9 } }
const BROKEN: BorderlineParse = { ok: false, reason: 'the answer is not valid JSON' }

const session = (patch: Partial<DetectSessionState> = {}): DetectSessionState => ({ ...FRESH_SESSION, ...patch, mentioned: { ...FRESH_SESSION.mentioned, ...patch.mentioned } })
const campaign = (text: string, summary = fixtureA()): IntentResult => scoreIntent(text, summary)
const general = (text: string, summary = fixtureC()): IntentResult => scoreGeneral(text, summary)

function decide(text: string, options: { autoStart?: AutoStart; campaignDetect?: boolean; state?: DetectSessionState; verdict?: BorderlineParse; summary?: 'A' | 'B' | 'C' } = {}): DetectDecision {
  const summary = options.summary === 'B' ? fixtureB() : options.summary === 'C' ? fixtureC() : fixtureA()
  return decideDetection({
    text, campaign: scoreIntent(text, summary), general: scoreGeneral(text, summary),
    settings: { autoStart: options.autoStart ?? 'auto', campaignDetect: options.campaignDetect ?? true },
    session: options.state ?? FRESH_SESSION,
    ...(options.verdict ? { verdict: options.verdict } : {}),
  })
}

test('autoStart auto: enter at 0.70, ask in the band, nothing below', () => {
  const clear = decide(CLEAR)
  assert.equal(clear.action, 'enter')
  if (clear.action === 'enter') { assert.equal(clear.track, 'campaign'); assert.equal(clear.by, 'score'); assert.equal(clear.activate, true) }
  const border = decide(BORDER, { summary: 'B' })
  assert.equal(border.action, 'ask')
  if (border.action === 'ask') assert.deepEqual(border.tracks, ['campaign'])
  assert.equal(decide(LOW).action, 'none')
})

test('the borderline answer decides: agree enters, low confidence, unit scope, other or malformed mention once', () => {
  const agreed = decide(BORDER, { summary: 'B', verdict: AGREE })
  assert.equal(agreed.action, 'enter')
  if (agreed.action === 'enter') {
    assert.equal(agreed.by, 'model')
    assert.ok(agreed.result.signals.some(signal => signal.id === 'model-agreed'))
    assert.deepEqual(agreed.result.pair, { from: 'Python', to: 'Go' })
  }
  for (const verdict of [UNSURE, UNIT, OTHER, BROKEN, FEATURE]) {
    const result = decide(BORDER, { summary: 'B', verdict })
    assert.equal(result.action, 'mention', JSON.stringify(verdict))
    const again = decide(BORDER, { summary: 'B', verdict, state: session({ mentioned: { campaign: true, general: false } }) })
    assert.equal(again.action, 'none', 'at most one mention per session')
  }
})

test('autoStart suggest: one mention, never an entry and never a model call', () => {
  for (const [text, summary] of [[CLEAR, 'A'], [BORDER, 'B']] as const) {
    const first = decide(text, { autoStart: 'suggest', summary })
    assert.equal(first.action, 'mention', text)
    const second = decide(text, { autoStart: 'suggest', summary, state: session({ mentioned: { campaign: true, general: false } }) })
    assert.equal(second.action, 'none', text)
  }
  assert.equal(decide(LOW, { autoStart: 'suggest' }).action, 'none')
  const planned = decide(PLANNED, { autoStart: 'suggest', summary: 'C' })
  assert.equal(planned.action, 'mention')
  if (planned.action === 'mention') assert.equal(planned.track, 'general')
})

test('autoStart off: nothing starts by itself, but a session already under AIDLC still detects campaigns', () => {
  assert.equal(decide(CLEAR, { autoStart: 'off' }).action, 'none')
  assert.equal(decide(PLANNED, { autoStart: 'off', summary: 'C' }).action, 'none')
  assert.equal(decide(BORDER, { autoStart: 'off', summary: 'B' }).action, 'none')
  const active = decide(CLEAR, { autoStart: 'off', state: session({ active: true }) })
  assert.equal(active.action, 'enter')
  if (active.action === 'enter') assert.equal(active.activate, false)
})

test('campaignDetect off, or a campaign already running: no campaign detection', () => {
  const off = decide(CLEAR, { campaignDetect: false })
  assert.equal(off.action, 'none')
  if (off.action === 'none') assert.equal(off.reasons.campaign, 'disabled')
  const running = decide(CLEAR, { state: session({ active: true, campaign: true }) })
  assert.equal(running.action, 'none')
  if (running.action === 'none') assert.equal(running.reasons.campaign, 'already')
})

test('general auto-start: enter at 0.70 when not under AIDLC yet, ask in the band, never for an active session', () => {
  const planned = decide(PLANNED, { summary: 'C' })
  assert.equal(planned.action, 'enter')
  if (planned.action === 'enter') { assert.equal(planned.track, 'general'); assert.equal(planned.activate, true) }
  const border = decide(PLANNED_BORDER, { summary: 'C' })
  assert.equal(border.action, 'ask')
  if (border.action === 'ask') assert.deepEqual(border.tracks, ['general'])
  const confirmed = decide(PLANNED_BORDER, { summary: 'C', verdict: FEATURE })
  assert.equal(confirmed.action, 'enter')
  if (confirmed.action === 'enter') { assert.equal(confirmed.track, 'general'); assert.equal(confirmed.by, 'model') }
  const active = decide(PLANNED, { summary: 'C', state: session({ active: true }) })
  assert.equal(active.action, 'none')
})

test('typed phrases come first in a session where detection acted, whatever the settings say', () => {
  const running = session({ active: true, campaign: true })
  assert.deepEqual(decide('stop campaign', { state: running }), { action: 'stop-campaign' })
  assert.deepEqual(decide('Please stop the campaign.', { autoStart: 'off', campaignDetect: false, state: running }), { action: 'stop-campaign' })
  assert.deepEqual(decide('start campaign', { state: session({ active: true, suppressed: true }) }), { action: 'start-campaign' })
  assert.deepEqual(decide('start campaign', { autoStart: 'suggest', state: session({ mentioned: { campaign: true, general: false } }) }), { action: 'start-campaign' })
})

test('typed phrases do nothing in a session that never had a detection: the message is scored as usual', () => {
  for (const text of ['Enable campaign mode and then add the save slots', 'Run the campaign and check the output', 'Exit campaign and return to the menu']) {
    assert.notEqual(parseCampaignPhrase(text), null, `${text}: the phrase itself is recognised`)
    const result = decide(text)
    assert.ok(result.action !== 'stop-campaign' && result.action !== 'start-campaign', `${text}: ${result.action}`)
    assert.equal(result.action, 'none', text)
  }
  // A stop with no campaign running, and a start with nothing stopped or mentioned, fall through too.
  assert.equal(decide('stop campaign').action, 'none')
  assert.equal(decide('start campaign', { state: session({ active: true }) }).action, 'none')
})

test('after "stop campaign" the same request does not re-trigger, unless it asks for a campaign', () => {
  const stopped = session({ active: true, suppressed: true })
  const repeat = decide(CLEAR, { state: stopped })
  assert.equal(repeat.action, 'none')
  if (repeat.action === 'none') assert.equal(repeat.reasons.campaign, 'suppressed')
  const asked = decide(`${CLEAR} Run it as a campaign.`, { state: stopped })
  assert.equal(asked.action, 'enter')
  if (asked.action === 'enter') assert.equal(asked.unsuppress, true)
  const bareStart = decide('Gradually move the codebase to Rust, start with the leaf utilities.', { state: stopped })
  assert.equal(bareStart.action, 'none', 'a bare "start" in an ordinary sentence does not lift it')
  const negated = decide(`${CLEAR} Not as a campaign, though.`, { state: stopped })
  assert.equal(negated.action, 'none')
})

test('the stronger outcome wins across tracks; one call answers every waiting track', () => {
  const both = decideDetection({
    text: 'x', campaign: { ...campaign(BORDER, fixtureB()) }, general: { ...general(PLANNED_BORDER) }, session: FRESH_SESSION,
  })
  assert.equal(both.action, 'ask')
  if (both.action === 'ask') assert.deepEqual(both.tracks, ['campaign', 'general'])
  const generalWins = decideDetection({ text: 'x', campaign: campaign(BORDER, fixtureB()), general: general(PLANNED), session: FRESH_SESSION })
  assert.equal(generalWins.action, 'enter')
  if (generalWins.action === 'enter') assert.equal(generalWins.track, 'general')
  const tie = decideDetection({ text: 'x', campaign: campaign(CLEAR), general: general(PLANNED), session: FRESH_SESSION })
  assert.equal(tie.action, 'enter')
  if (tie.action === 'enter') assert.equal(tie.track, 'campaign')
})
