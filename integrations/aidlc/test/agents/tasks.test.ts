// Task file editing for aidlc_task_write (pure): status values and where they go, checkboxes,
// the tracker row, the template render and the file name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTask } from '../../src/snapshot/index.js'
import {
  STANDARD_TEMPLATE, addTrackerRow, checkboxes, findCheckbox, openAcceptance, renderTask, setStatus, statusValue, taskFileName, tickTrackerRow,
} from '../../src/host/agents/tasks.js'

const REQ = /REQ-\d{3}/gu

test('status values follow the kit: dates, commit sha, abandon reason', () => {
  const date = '2026-11-13'
  assert.equal(statusValue({ status: 'pending', date }), 'pending')
  assert.equal(statusValue({ status: 'IN_PROGRESS', date }), 'in_progress (2026-11-13)')
  assert.equal(statusValue({ status: 'review', date }), 'review')
  assert.equal(statusValue({ status: 'complete', commit: 'ABC1234', date }), 'complete (commit abc1234, 2026-11-13)')
  assert.equal(statusValue({ status: 'abandoned', reason: 'Superseded by (Task 50)', date }), 'abandoned (2026-11-13, Superseded by Task 50)')
  assert.throws(() => statusValue({ status: 'complete', commit: 'zz', date }), /hex sha/u)
  assert.throws(() => statusValue({ status: 'done', date }), /status must be one of/u)
})

test('the status goes under ## Status: (comments skipped), on the heading line, on a legacy **Status:** line, or into a new section', () => {
  const under = '# Task 3: X\n\n## Status:\n<!-- a comment\nspanning lines -->\npending\n\n## Next\n'
  assert.equal(setStatus(under, 'review'), '# Task 3: X\n\n## Status:\n<!-- a comment\nspanning lines -->\nreview\n\n## Next\n')
  assert.equal(setStatus('# Task 3: X\n\n## Status: pending\n', 'review'), '# Task 3: X\n\n## Status: review\n')
  assert.equal(setStatus('# Task 1: Handoff\n\n**Status:** in_progress\n', 'review'), '# Task 1: Handoff\n\n**Status:** review\n')
  assert.equal(setStatus('# Task 3: X\n\n## Status:\n\n## Next\n', 'review'), '# Task 3: X\n\n## Status:\nreview\n\n## Next\n')
  assert.equal(setStatus('# Task 3: X\n\nBody\n', 'review'), '# Task 3: X\n\n## Status:\nreview\n\nBody\n')
  // The parser reads back what was written, CRLF and BOM included.
  const windows = '\ufeff# Task 3: X\r\n\r\n## Status:\r\npending\r\n'
  const written = setStatus(windows, 'in_progress (2026-11-13)')
  assert.equal(written, '\ufeff# Task 3: X\r\n\r\n## Status:\r\nin_progress (2026-11-13)\r\n')
  assert.equal(parseTask(written, 'task-3-x.md', REQ)?.status.status, 'in_progress')
})

test('checkboxes: comments and code fences skipped; sections named; open acceptance criteria listed', () => {
  const text = '# Task 2: Y\n\n## Implementation Plan\n\n### Sub-Task 2.1 — A\n- [x] one\n\n<!--\n- [ ] hidden\n-->\n```\n- [ ] in code\n```\n## Acceptance Criteria\n- [ ] one\n- [x] two\n'
  assert.deepEqual(checkboxes(text).map(box => [box.text, box.done, box.section]), [['one', true, 'Sub-Task 2.1 — A'], ['one', false, 'Acceptance Criteria'], ['two', true, 'Acceptance Criteria']])
  assert.deepEqual(openAcceptance(text), ['one'])
  assert.throws(() => findCheckbox(text, 'one'), /Several checkboxes match "one"/u)
  assert.equal(findCheckbox(text, 'one', 'acceptance').section, 'Acceptance Criteria')
  assert.equal(findCheckbox(text, 'tw').text, 'two')
  assert.throws(() => findCheckbox(text, 'three'), /No checkbox/u)
})

test('the tracker: a row under Standalone Tasks (or a new section), kept apart from the rule; ticking adds a ticked row when none', () => {
  const tracker = '# Task Tracker\n\n## Standalone Tasks\n\n<!-- Tasks that do not belong to a plan -->\n\n---\n\n## Completed\n'
  const added = addTrackerRow(tracker, 9, 'Do the thing')
  assert.equal(added.added, true)
  assert.equal(added.text, '# Task Tracker\n\n## Standalone Tasks\n\n<!-- Tasks that do not belong to a plan -->\n\n- [ ] Task 9 — Do the thing\n\n---\n\n## Completed\n')
  assert.deepEqual(addTrackerRow(added.text, 9, 'Again'), { text: added.text, added: false })
  const second = addTrackerRow(added.text, 10, 'Next').text
  assert.match(second, /- \[ \] Task 9 — Do the thing\n- \[ \] Task 10 — Next\n\n---/u)
  assert.match(tickTrackerRow(second, 10, 'Next'), /- \[x\] Task 10 — Next/u)
  const bare = addTrackerRow('# Task Tracker\n', 3, 'Z').text
  assert.match(bare, /## Standalone Tasks\n\n- \[ \] Task 3 — Z/u)
  assert.match(tickTrackerRow('# Task Tracker\n\n## Completed\n', 4, 'Done'), /- \[x\] Task 4 — Done/u)
})

test("a rendered task parses back with the kit's fields; the file name follows the kit pattern", () => {
  const text = renderTask(STANDARD_TEMPLATE, { id: 7, title: 'Add a <thing> --> now', type: 'bug fix', requirements: ['REQ-002'], depends_on: [3, 7], acceptance: ['Works'] })
  const parsed = parseTask(text, taskFileName(7, 'Add a <thing> --> now'), REQ)
  assert.ok(parsed !== null)
  assert.equal(parsed.id, 7)
  assert.equal(parsed.type, 'Bug Fix')
  assert.equal(parsed.status.status, 'pending')
  assert.equal(parsed.status.valid, true)
  assert.deepEqual(parsed.requirements, ['REQ-002'])
  assert.deepEqual(parsed.dependsOn, [3], 'a task never depends on itself')
  assert.deepEqual(parsed.acceptance, { done: 0, total: 1 })
  assert.doesNotMatch(text, /-->\s*now/u, 'no comment marker from a title reaches the file')
  assert.equal(taskFileName(7, 'Add a <thing> --> now'), 'task-7-add-a-thing-now.md')
  assert.equal(taskFileName(12, '¡¿'), 'task-12-task.md')
  assert.match(taskFileName(3, 'x'.repeat(200)), /^task-3-x{48}\.md$/u)
})
