// H1-07: the campaign host reads these run record notes back from stored sessions by their exact
// text (the design approval, the network choices, a person's stop, a take-over, the driving record,
// the accepted evidence). Stored sessions depend on these words: add a new note, never reword one.
// A change here is a change of restart behaviour for every session this build ever stored.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAIVER_NOTE as LOOP_WAIVER_NOTE } from '../../src/host/loop/campaign-link.js'
import { APPROVED_NOTE, NETWORK_NOTE, NETWORK_OPEN_NOTE } from '../../src/host/campaign/engine.js'
import { DRIVES_NOTE, STOPPED_CODE, STOPPED_NOTE, TAKEOVER_NOTE, WAIVER_NOTE, isWaiverNote, stoppedCampaignOf } from '../../src/host/campaign/host.js'

test('the machine-read campaign notes keep their exact words', () => {
  assert.equal(STOPPED_NOTE, 'Campaign stopped by the person')
  assert.equal(TAKEOVER_NOTE, 'Campaign continued in this session')
  assert.equal(DRIVES_NOTE, 'This session drives the campaign')
  assert.equal(APPROVED_NOTE, 'Campaign design approved')
  assert.equal(NETWORK_NOTE, 'Campaign network narrowed to offline only')
  assert.equal(NETWORK_OPEN_NOTE, 'Campaign network set to allow listed')
  assert.equal(WAIVER_NOTE, 'Evidence accepted through the kit waiver')
})

test('the accepted-evidence note has one definition, shared with the loop', () => {
  assert.equal(WAIVER_NOTE, LOOP_WAIVER_NOTE)
  assert.equal(isWaiverNote('Evidence accepted through the kit waiver'), true)
})

test('the code of the stop record keeps its value, and the words still read records written before it', () => {
  assert.equal(STOPPED_CODE, 'campaign-stopped')
  const stop = (data: Record<string, unknown>): unknown[] => [{ type: 'plugin:aidlc/run', data: { id: 'camp-abc', state: 'cancelled', ...data } }]
  assert.equal(stoppedCampaignOf(stop({ note: 'Campaign stopped by the person' }))?.byPerson, true)
  assert.equal(stoppedCampaignOf(stop({ note: 'Reworded later', code: 'campaign-stopped' }))?.byPerson, true)
  assert.equal(stoppedCampaignOf(stop({ note: 'Campaign continued in this session' }))?.byPerson, false)
})
