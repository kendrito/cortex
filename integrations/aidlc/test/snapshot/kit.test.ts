import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gateChecks, parseKitJson, readCheck, readResume, readStatus } from '../../src/snapshot/index.js'
import { fixtures } from './helpers.js'

const recorded = (file: string): unknown => parseKitJson(readFileSync(fixtures('recorded', 'kit', file), 'utf8'))

test('kit JSON: the recorded output starts with a byte order mark and still parses', () => {
  const raw = readFileSync(fixtures('recorded', 'kit', 'proj-status.json'), 'utf8')
  assert.equal(raw.charCodeAt(0), 0xfeff)
  assert.notEqual(recorded('proj-status.json'), null)
  assert.equal(parseKitJson('not json'), null)
})

test('status: gates by key, active tasks, plans with milestones, done count, tracker drift', () => {
  const status = readStatus(recorded('proj-status.json'))!
  assert.equal(status.profile, 'standard')
  assert.deepEqual(status.gates, {
    intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard',
  })
  assert.deepEqual(status.activeTasks, [{ id: 2, file: 'task-2-port-parser.md', status: 'in_progress (2026-11-12)', awaitingDesignApproval: true }])
  assert.deepEqual(status.activePlans, [])
  assert.equal(status.doneTaskCount, 0)
  assert.deepEqual(status.trackerMissingRows, [2])
  const kit = readStatus(recorded('kit-status.json'))!
  assert.equal(kit.profile, 'maintainer')
  assert.equal(kit.doneTaskCount, 136)
  assert.equal(kit.activePlans[0]!.milestones!.length, 3)
  assert.deepEqual(kit.activePlans[0]!.milestones![2], { name: 'Phase 6', due: '2026-11-13', tasks: [123, 124, 125], complete: 2, members: 3, overdue: false })
  assert.equal(readStatus('x'), null)
  assert.equal(readStatus([]), null)
})

test('resume: blocking with design approval, next human step, uncommitted files, next milestone', () => {
  const resume = readResume(recorded('proj-resume.json'))!
  assert.equal(resume.tasks.length, 1)
  const task = resume.tasks[0]!
  assert.equal(task.id, 2)
  assert.equal(task.title, '')
  assert.equal(task.blocking!.gate, 'planning')
  assert.equal(task.blocking!.designApproval, true)
  assert.equal(task.blocking!.location, 'aidlc/tasks/task-2-port-parser.md')
  assert.deepEqual(resume.next.human, ['python aidlc/cli review approve --task 2 --gate design'])
  assert.deepEqual(resume.uncommitted, [{ status: '??', path: 'aidlc/tasks/task-2-port-parser.md' }])
  assert.equal(resume.nextMilestone, null)
  const kit = readResume(recorded('kit-resume.json'))!
  assert.deepEqual(kit.nextMilestone, { plan: 'plan-aidlc-human-gates-and-continuity.md', name: 'Phase 6', due: '2026-11-13', complete: 2, members: 3 })
  assert.deepEqual(readResume({ uncommitted: null })!.uncommitted, null)
})

test('check: eight gates with status, state and findings; per-gate entries carry time and head', () => {
  const check = readCheck(recorded('proj-check.json'))!
  assert.equal(check.result, 'failed')
  assert.deepEqual(check.gates.map(g => [g.gate, g.state, g.status]), [
    ['intake', 'hard', 'PASS'], ['design', 'soft', 'WARN'], ['planning', 'hard', 'FAIL'], ['implementation', 'hard', 'PASS'],
    ['validation', 'soft', 'PASS'], ['integration', 'hard', 'PASS'], ['deployment', 'soft', 'PASS'], ['audit', 'hard', 'FAIL'],
  ])
  assert.deepEqual(check.gates[1]!.findings, [{ level: 'error', message: 'design ref does not resolve: docs/design/lld/example.md', location: 'aidlc/tasks/task-2-port-parser.md' }])
  const per = gateChecks(check, '2026-11-13T14:00:00.000Z', 'abc1234')
  assert.equal(Object.keys(per).length, 8)
  assert.equal(per.audit!.status, 'FAIL')
  assert.equal(per.audit!.at, '2026-11-13T14:00:00.000Z')
  assert.equal(per.audit!.head, 'abc1234')
  // A gate id instead of a key, an unknown status and a broken finding are tolerated.
  const odd = readCheck({ gates: [{ gate: 'G-AUD', state: 'hard', status: 'WHAT', findings: [{ level: 'error' }, { level: 'info', message: 'ok', location: 3 }] }] })!
  assert.deepEqual(odd.gates, [{ gate: 'audit', state: 'hard', status: 'ERROR', findings: [{ level: 'info', message: 'ok', location: null }], error: 'the verifier did not finish' }])
  assert.deepEqual(check.gates.map(g => g.error), [null, null, null, null, null, null, null, null])
})

test('check: a verifier that raised is ERROR with its message carried (no findings), the result failed', () => {
  // The shape commands/check.py writes when a verifier raises.
  const check = readCheck({
    profile: 'standard', result: 'failed',
    gates: [
      { gate: 'G-REQ', state: 'hard', status: 'PASS', errors: 0, warnings: 0, infos: 0, findings: [] },
      { gate: 'G-VAL', state: 'soft', status: 'ERROR', message: "KeyError: 'identifiers'" },
    ],
  })!
  assert.equal(check.result, 'failed')
  assert.deepEqual(check.gates[1], { gate: 'validation', state: 'soft', status: 'ERROR', findings: [], error: "KeyError: 'identifiers'" })
  const per = gateChecks(check, '2026-11-13T14:00:00.000Z')
  assert.equal(per.validation!.error, "KeyError: 'identifiers'")
  assert.equal(per.intake!.error, null)
})
