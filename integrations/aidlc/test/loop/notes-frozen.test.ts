// Hand-off H1-07: the run record notes and codes the restart path reads back are frozen.
//
// After a restart the loop rebuilds why a run is paused from its last run record: from the record's
// `code` (RUN_CODE) and, for records written before the code existed, from the wording of its note.
// Sessions stored by earlier builds keep those words and codes for ever. So: NEVER reword a note or
// change a code listed here. To say something new, add a new note and a new code, and keep reading
// the old ones. A failing assertion in this file means a stored session would come back with the
// wrong pause card (or with a Resume that does something else).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AT } from '../host/helpers.js'
import {
  CAMPAIGN_STALL_NOTE, campaignStallNote, CLEARED_NOTE, finishLoopNote, FORK_NOTE, OTHER_DRIVER_NOTE, RESTART_NOTE, STALL_NOTE, stallNote, TASK_STALL_NOTE, taskStallNote,
} from '../../src/host/loop/cards.js'
import { WAIVER_NOTE } from '../../src/host/loop/campaign-link.js'
import {
  FINISH_LOOP_NOTE, FINISH_PERSON_NOTE, FOREIGN_GOAL_LEAD, GATE_LOOP_NOTE, gateLoopNote, LIMIT_NOTE, limitNote, pausedFromRecord, PERSON_NOTE,
} from '../../src/host/loop/loop.js'
import { approvalTraceNote, CONFIG_OUTSIDE_NOTE, isApprovalTrace, NOTE_LEADS, RUN_CODE, sourcedNote } from '../../src/host/loop/ports.js'

test('the exact run record notes the restart path reads back never change (H1-07)', () => {
  assert.equal(PERSON_NOTE, 'Paused by the person')
  assert.equal(RESTART_NOTE, 'Cortex restarted while the run was going. Resume it when you are ready.')
  assert.equal(FORK_NOTE, 'This session was forked while its AIDLC run was going. The run keeps going in the session it came from; resume here only when that one is paused or finished.')
  assert.equal(OTHER_DRIVER_NOTE, 'Another open session is driving this AIDLC run. The run keeps going there; resume here only when that one is paused or finished.')
  assert.equal(CLEARED_NOTE, 'The session goal was cleared in the chat. Resume starts a new one for the run.')
  assert.equal(WAIVER_NOTE, 'Evidence accepted through the kit waiver')
  assert.equal(CONFIG_OUTSIDE_NOTE, 'Settings changed outside the pane')
  assert.equal(FOREIGN_GOAL_LEAD, 'This session already has a goal')
  assert.deepEqual(NOTE_LEADS, { blocker: 'Orchestrator blocker: ', error: 'Stopped on an error: ', goal: 'Goal not started: ', guard: 'Stop guard: ' })
})

test('the composed notes keep their wording, and their patterns still read what was written (H1-07)', () => {
  assert.equal(stallNote(80), 'No requirements, plan or tasks after 80 steps')
  assert.equal(STALL_NOTE.source, '^No requirements, plan or tasks after (\\d+) steps$')
  assert.equal(STALL_NOTE.exec(stallNote(80))?.[1], '80')

  assert.equal(taskStallNote(120, 43), 'No progress on Task 43 after 120 steps')
  assert.equal(taskStallNote(120, null), 'No progress after 120 steps')
  assert.equal(TASK_STALL_NOTE.source, '^No progress(?: on Task (\\d+))? after (\\d+) steps$')
  assert.deepEqual(TASK_STALL_NOTE.exec(taskStallNote(120, 43))?.slice(1, 3), ['43', '120'])

  assert.equal(campaignStallNote(120, 'design'), 'No campaign progress in the design stage after 120 steps')
  assert.equal(CAMPAIGN_STALL_NOTE.source, '^No campaign progress in the ([a-z_-]+) stage after (\\d+) steps$')
  assert.deepEqual(CAMPAIGN_STALL_NOTE.exec(campaignStallNote(120, 'integrating'))?.slice(1, 3), ['integrating', '120'])
  assert.equal(TASK_STALL_NOTE.test(campaignStallNote(120, 'design')), false, 'a campaign stall is never read as a task stall')

  assert.equal(limitNote(1280), 'Round limit reached (1,280 rounds)')
  assert.equal(LIMIT_NOTE.source, '^Round limit reached \\(([\\d,]+) rounds\\)$')
  assert.equal(LIMIT_NOTE.exec(limitNote(1280))?.[1], '1,280')

  assert.equal(gateLoopNote('validation', 43), 'Validation failed 3 times on Task 43')
  assert.equal(GATE_LOOP_NOTE.source, '^(.+) failed (\\d+) times on Task (\\d+)$')
  assert.deepEqual(GATE_LOOP_NOTE.exec(gateLoopNote('validation', 43))?.slice(1, 4), ['Validation', '3', '43'])

  assert.equal(finishLoopNote('validation', false), 'Validation failed 3 times in the full check')
  assert.equal(finishLoopNote('design', true), 'Design needs a review by a person in the full check')
  assert.equal(FINISH_LOOP_NOTE.source, '^(.+) failed \\d+ times in the full check$')
  assert.equal(FINISH_PERSON_NOTE.source, '^(.+) needs a review by a person in the full check$')

  // Approval traces: these records never say why a run is paused.
  assert.equal(approvalTraceNote('Design for Task 42', false), 'Design for Task 42 approved from the pane')
  assert.equal(approvalTraceNote('Design for Task 42', true), 'Design for Task 42 sent back with changes from the pane')
  assert.equal(approvalTraceNote('Question pick-format', 'chat'), 'Question pick-format answered in chat')
  assert.equal(approvalTraceNote('Checkpoint sign-off of run run-7', 'outside'), 'Checkpoint sign-off of run run-7 approved outside the pane')
  for (const note of ['Design for Task 42 approved from the pane', 'Design for Task 42 sent back with changes from the pane', 'Question pick-format answered in chat', 'Checkpoint sign-off of run run-7 approved outside the pane', 'Settings changed outside the pane']) {
    assert.equal(isApprovalTrace(note), true, note)
  }
})

test('every note of an earlier build still gives its pause back with no code on the record (H1-07)', () => {
  const read = (note: string) => pausedFromRecord(note, undefined, null, AT, 512)
  assert.equal(read('Paused by the person').reason, 'person')
  assert.equal(read('Cortex restarted while the run was going. Resume it when you are ready.').reason, 'restart')
  assert.equal(read(FORK_NOTE).reason, 'fork')
  assert.equal(read(OTHER_DRIVER_NOTE).reason, 'other-driver')
  assert.equal(read('The session goal was cleared in the chat. Resume starts a new one for the run.').reason, 'cleared')
  assert.equal(read('No requirements, plan or tasks after 80 steps').card?.title, 'Paused: no plan yet')
  assert.equal(read('No progress on Task 43 after 120 steps').task, 43)
  assert.equal(read('No campaign progress in the design stage after 120 steps').card?.title, 'Paused: no progress on the campaign')
  assert.equal(read('Round limit reached (1,280 rounds)').card?.title, 'Round limit reached (1,280 rounds)')
  assert.deepEqual([read('Validation failed 3 times on Task 43').reason, read('Validation failed 3 times on Task 43').gate], ['gate', 'validation'])
  assert.equal(read('Validation failed 3 times in the full check').reason, 'finish')
  assert.equal(read('Design needs a review by a person in the full check').card?.title, 'Design needs a review by a person')
  assert.equal(read(sourcedNote('goal', 'This session already has a goal of its own, so AIDLC does not start a second one.')).reason, 'foreign')
  assert.equal(read(sourcedNote('blocker', 'The API key is missing.')).reason, 'blocked')
  assert.equal(read(sourcedNote('error', 'provider 502')).reason, 'error')
})

test('the run record codes never change: stored sessions carry them (H1-07)', () => {
  assert.deepEqual(
    [RUN_CODE.person, RUN_CODE.restart, RUN_CODE.fork, RUN_CODE.otherDriver, RUN_CODE.cleared, RUN_CODE.foreign, RUN_CODE.noGoal, RUN_CODE.blocked, RUN_CODE.error, RUN_CODE.trace, RUN_CODE.waiver],
    ['person', 'restart', 'fork', 'other-driver', 'cleared', 'foreign', 'no-goal', 'blocked', 'error', 'trace', 'gval-waiver'],
  )
  assert.equal(RUN_CODE.stalled(80), 'stalled:80')
  assert.equal(RUN_CODE.taskStalled(43, 120), 'task-stalled:43:120')
  assert.equal(RUN_CODE.taskStalled(null, 120), 'task-stalled:-:120')
  assert.equal(RUN_CODE.campaignStalled('design', 120), 'campaign-stalled:design:120')
  assert.equal(RUN_CODE.limit(1280), 'limit:1280')
  assert.equal(RUN_CODE.gate('validation', 43), 'gate:validation:43')
  assert.equal(RUN_CODE.finish('validation', false), 'finish:validation')
  assert.equal(RUN_CODE.finish('design', true), 'finish-person:design')
  // Every code fits the record cap of the contract (RECORD_CAPS.name, 80 characters).
  for (const code of [RUN_CODE.taskStalled(999999, 999999999), RUN_CODE.campaignStalled('integrating', 999999999), RUN_CODE.gate('implementation', 999999), RUN_CODE.finish('implementation', true)]) {
    assert.ok(code.length <= 80, code)
  }
})
