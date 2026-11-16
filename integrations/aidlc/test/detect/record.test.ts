import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  campaignCardText, detectSizeText, mentionText, restartedDetect, scoreGeneral, scoreIntent, stoppedDetect, toDetectRecord,
} from '../../src/detect/index.js'
import type { IntentResult, WorkspaceSummary } from '../../src/detect/index.js'
import { RECORD_CAPS, validateRecord } from '../../src/contract/index.js'
import { fixtureA, fixtureB, fixtureC } from './fixtures/workspaces.js'

const AT = '2026-11-13T09:30:00.000Z'

test('detection records validate against the contract for every kind', () => {
  const cases: [IntentResult, ReturnType<typeof fixtureA>][] = [
    [scoreIntent('Port this whole codebase from C++ to Rust and keep behaviour identical.', fixtureA()), fixtureA()],
    [scoreIntent('Replace every use of the old logging library with the new one across the repo.', fixtureA()), fixtureA()],
    [scoreIntent('Upgrade all class components to hooks across the app.', fixtureC()), fixtureC()],
    [scoreIntent('Migrate the project from Python 2 to 3.', fixtureB()), fixtureB()],
    [scoreGeneral('Plan and implement a user settings page: requirements first, then the API, the database migration and the UI, with tests.', fixtureC()), fixtureC()],
  ]
  for (const [result, summary] of cases) {
    const record = toDetectRecord(result, summary, AT)
    const checked = validateRecord('plugin:aidlc/detect', record)
    assert.equal(checked.ok, true, JSON.stringify(checked))
    assert.equal(record.at, AT)
    assert.equal(record.reversible, true)
    assert.equal(record.stopped, false)
    assert.ok(record.signals.length > 0 && record.signals.length <= RECORD_CAPS.signals)
  }
})

test('lines and files are the source language for a translation, all code otherwise', () => {
  const translation = toDetectRecord(scoreIntent('Port this whole codebase from C++ to Rust.', fixtureA()), fixtureA(), AT)
  assert.deepEqual([translation.lines, translation.files], [48_210, 312])
  const refactor = toDetectRecord(scoreIntent('Change all int32 IDs to int64 throughout the project.', fixtureA()), fixtureA(), AT)
  assert.deepEqual([refactor.lines, refactor.files], [48_210, 312])
  const unknown = toDetectRecord(scoreIntent('Port this whole codebase from C++ to Rust.', null), null, AT)
  assert.deepEqual([unknown.lines, unknown.files], [0, 0])
})

test('negative signals stay out of the record; caps hold for long names and many signals', () => {
  const result: IntentResult = {
    track: 'campaign', score: 0.8, points: 80, kind: 'translation',
    pair: { from: 'L'.repeat(60), to: 'Rust' }, sides: null, adapter: null, scope: 'project', core: true,
    signals: [
      ...Array.from({ length: 20 }, (_, index) => ({ id: 'pair' as const, points: 5, text: `signal ${String(index)} ${'w'.repeat(300)}` })),
      { id: 'narrow', points: -40, text: 'The request is about one file.' },
    ],
  }
  const record = toDetectRecord(result, null, new Date(AT))
  assert.equal(validateRecord('plugin:aidlc/detect', record).ok, true)
  assert.equal(record.signals.length, RECORD_CAPS.signals)
  assert.ok(record.signals.every(signal => signal.length <= RECORD_CAPS.signal))
  assert.ok(!record.signals.includes('The request is about one file.'))
  assert.ok(record.pair !== null && record.pair.from.length <= RECORD_CAPS.language)
  assert.equal(toDetectRecord(result, null, 'not a date').at, '1970-01-01T00:00:00.000Z')
})

test('stop and restart keep the detection and flip only the flag (and the time on restart)', () => {
  const record = toDetectRecord(scoreIntent('Port this whole codebase from C++ to Rust.', fixtureA()), fixtureA(), AT)
  const stopped = stoppedDetect(record)
  assert.deepEqual(stopped, { ...record, stopped: true })
  assert.equal(stoppedDetect(stopped), stopped)
  const restarted = restartedDetect(stopped, '2026-11-13T10:00:00.000Z')
  assert.deepEqual(restarted, { ...record, at: '2026-11-13T10:00:00.000Z' })
})

test('the transcript card reads as the mockup writes it', () => {
  const record = toDetectRecord(scoreIntent('Port this whole codebase from C++ to Rust.', fixtureA()), fixtureA(), AT)
  assert.equal(campaignCardText(record), 'Translation campaign detected: C++ to Rust, 48,210 lines in 312 files. Nothing in the source changes until you approve the design.')
  assert.equal(campaignCardText(stoppedDetect(record)), 'Campaign stopped. Nothing was deleted.')
  const refactor = toDetectRecord(scoreIntent('Replace every use of the old logging library with the new one across the repo.', fixtureA()), fixtureA(), AT)
  assert.equal(campaignCardText(refactor), 'Large refactor detected: 48,210 lines in 312 files. Nothing in the source changes until you approve the design.')
  const general = toDetectRecord(scoreGeneral('Plan and implement a settings page with an API and a UI.', fixtureC()), fixtureC(), AT)
  assert.equal(campaignCardText(general), null)
})

test('the one-time mention names the pair and the phrase to say', () => {
  assert.equal(
    mentionText(scoreIntent('Translate the data pipeline from Python to Go.', fixtureB())),
    'This looks like it could be a translation campaign (Python to Go). Say "start campaign" if you want one.',
  )
  assert.match(mentionText(scoreGeneral('Build a REST API with user authentication and an admin dashboard.', fixtureC())), /needs a plan/u)
})

// L5-aw1: a scan that ran out of time gave "C++ to Rust, 0 lines in 0 files" on the card and the strip.
test('an announcement never states a size of zero files', () => {
  const unknown: WorkspaceSummary = { ...fixtureA(), paths: 0, truncated: true, languages: [], code: { files: 0, lines: 0, estimated: false }, buildFiles: [], buildSystems: [], testFrameworks: [], rootPackage: null }
  const prompt = 'Port this whole codebase from C++ to Rust.'
  const tail = 'Nothing in the source changes until you approve the design.'
  for (const summary of [unknown, null]) {
    const result = scoreIntent(prompt, summary ?? unknown)
    const record = toDetectRecord(result, summary, AT)
    assert.equal(record.files, 0)
    assert.equal(record.lines, 0)
    assert.equal(validateRecord('plugin:aidlc/detect', record).ok, true)
    assert.equal(detectSizeText(record), null)
    assert.equal(campaignCardText(record), `Translation campaign detected: C++ to Rust. ${tail}`)
    assert.equal(campaignCardText({ ...record, kind: 'refactor', pair: null }), `Large refactor detected. ${tail}`)
    // A translation with no pair keeps the strip lead, with and without a size (hand-off review R3-18).
    assert.equal(campaignCardText({ ...record, pair: null }), `Translation campaign detected. ${tail}`)
    assert.equal(campaignCardText({ ...record, pair: null, lines: 1301, files: 3 }), `Translation campaign detected: 1,301 lines in 3 files. ${tail}`)
    assert.equal(campaignCardText(stoppedDetect(record)), 'Campaign stopped. Nothing was deleted.')
    // The mention never carries a size, whatever the summary.
    assert.doesNotMatch(mentionText(result), /\d/u)
  }
  // A scan that learned nothing is "not known": the request is not marked down for a missing source.
  const scored = scoreIntent(prompt, unknown)
  assert.ok(!scored.signals.some(signal => signal.id === 'source-absent'), 'no source-absent signal on an empty truncated summary')
  assert.ok(scoreIntent(prompt, { ...unknown, truncated: false }).signals.some(signal => signal.id === 'source-absent'), 'a finished empty listing still says the source is absent')
  // No card or strip text holds "0 lines" or "0 files" for any count pair with no file.
  for (const lines of [0, 12, Number.NaN]) assert.equal(detectSizeText({ lines, files: 0 }), null)
  assert.equal(detectSizeText({ lines: 1301, files: 3 }), '1,301 lines in 3 files')
  assert.equal(detectSizeText({ lines: 1, files: 1 }), '1 line in 1 file')
  const known = toDetectRecord(scoreIntent(prompt, fixtureA()), fixtureA(), AT)
  assert.equal(campaignCardText(known), `Translation campaign detected: C++ to Rust, ${String(detectSizeText(known))}. ${tail}`)
})
