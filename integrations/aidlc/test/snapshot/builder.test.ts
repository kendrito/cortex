import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyResponse, validatePatch } from '../../src/contract/index.js'
import type { AidlcBody, BodyState, GateKey, GateStatus, ResponseOutcome, SnapshotPatch, Task } from '../../src/contract/index.js'
import {
  GATE_REACHED, SnapshotBuilder, MemoryWorkspaceFs, coverageOf, gateChecks, namesOutsidePaths, nodeWorkspaceFs, parseKitJson, readCheck, readResume, readStatus,
} from '../../src/snapshot/index.js'
import type { GateCheck, KitFinding, KitInputs, KitResume, KitStatus, WorkspaceFs } from '../../src/snapshot/index.js'
import { CONFIG, KIT_AT, REQUIREMENTS, ROOT, TASK_SPECS, generalKit, generalWorkspace, rooted, taskFile, taskPath } from '../fixtures/workspaces/general.js'
import { campaignBlock } from '../fixtures/contract/snapshots.js'
import { assertValidBody, fixtures, generalBuilder, generalFs, host, later } from './helpers.js'

const gateWord = (task: Task): Record<GateKey, GateStatus> => {
  const out = {} as Record<GateKey, GateStatus>
  for (const gate of task.gates) out[gate.key] = gate.status
  return out
}
const taskOf = (body: AidlcBody, id: number): Task => body.tasks!.find(task => task.id === id)!
const allStrings = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(allStrings)
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(allStrings)
  return []
}

test('general workspace + kit: a valid body with the plan, tasks in plan order, requirements and health', async () => {
  const { body, patch, blocks, changed } = await generalBuilder().refresh(generalKit(), host())
  assertValidBody(body)
  assert.equal(changed, true)
  assert.equal(patch, null)
  assert.equal(blocks.length, 10)
  assert.equal(body.rev, 1)
  assert.deepEqual(body.workspace, { root: 'C:/work/invoices', name: 'invoices', installed: true })
  assert.deepEqual(body.config!.profile, 'standard')
  assert.deepEqual(body.config!.mode, 'assisted')
  assert.deepEqual(body.config!.design_approval, 'record')
  assert.deepEqual(body.plan, {
    file: 'aidlc/plans/plan-export-v2.md', title: 'Export v2', status: 'active', progress: { complete: 0, members: 6 },
    milestones: [
      { name: 'Wave 1', due: '2026-11-12', tasks: [41, 42, 43], complete: 0, members: 3, overdue: true },
      { name: 'Wave 2', due: '2026-11-20', tasks: [44, 45, 46], complete: 0, members: 3, overdue: false },
    ],
    next_milestone: { name: 'Wave 1', due: '2026-11-12' },
  })
  assert.deepEqual(body.tasks!.map(task => task.id), [41, 42, 43, 44, 45, 46, 47])
  assert.equal(body.tasks_omitted, 0)
  assert.equal(body.done_count, 1)
  assert.deepEqual(body.requirements!.map(req => [req.id, req.covered]), [
    ['REQ-001', 'passed'], ['REQ-002', 'passed'], ['REQ-003', 'passed'], ['REQ-004', 'passed'], ['REQ-005', 'failed'],
    ['REQ-006', 'not_run'], ['REQ-007', 'passed'], ['REQ-008', 'passed'], ['REQ-009', 'not_run'],
  ])
  assert.deepEqual(body.requirements!.find(req => req.id === 'REQ-004')!.tasks, [42, 47])
  assert.equal(body.requirements!.find(req => req.id === 'REQ-009')!.file, 'docs/requirements/rollout/flags.md')
  assert.deepEqual(body.health.check, {
    result: 'failed', as_of: '2026-11-13T13:58:00.000Z', head: '1f3a9c2', failing_hard: ['planning', 'implementation', 'audit'],
    gates: { intake: 'PASS', design: 'WARN', planning: 'FAIL', implementation: 'FAIL', validation: 'WARN', integration: 'PASS', deployment: 'PASS', audit: 'FAIL' },
  })
  assert.equal(body.health.uncommitted, 2)
  assert.deepEqual(body.health.tracker_drift, [47])
  assert.deepEqual(body.health.errors, [{ code: 'gate-audit', message: 'Audit: rtm artifact is required but neither docs/verification/RTM.md nor docs/verification/RTM-waivers.md exists' }])
  assert.deepEqual(body.health.unavailable, {})
})

test('general workspace: each task as the files, the kit and the gate rules say', async () => {
  const { body } = await generalBuilder().refresh(generalKit(), host())
  const t41 = taskOf(body, 41)
  assert.deepEqual(gateWord(t41), { intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'pass', integration: 'pending', deployment: 'pending', audit: 'pending' })
  assert.equal(t41.status, 'review')
  assert.equal(t41.milestone, 'Wave 1')
  assert.deepEqual(t41.subtasks, [{ id: '41.1', title: 'Column map from v1', done: 3, total: 3 }, { id: '41.2', title: 'Decimal serializer', done: 2, total: 2 }])
  assert.deepEqual(t41.acceptance, { done: 2, total: 3 })
  assert.deepEqual(t41.reviews, [{ gate: 'implementation', state: 'approve', verdict: 'APPROVE', sealed_at: '2026-11-13T13:55:00.000Z', mode: 'headless' }])
  assert.deepEqual(t41.handoff, { agent: 'The agent', role: 'python-developer', commits: 2, tests_run: 12 })
  assert.deepEqual(t41.tracker, { row: true, ticked: false })
  assert.deepEqual(t41.design_refs, ['docs/design/hld/export-pipeline.md#task-41'])
  assert.equal(t41.deps_complete, true)

  const t42 = taskOf(body, 42)
  assert.equal(t42.title, 'Streaming writer for CSV and Parquet')
  assert.equal(t42.since, '2026-11-13')
  assert.deepEqual(gateWord(t42), { intake: 'pass', design: 'pass', planning: 'waiting', implementation: 'pending', validation: 'pending', integration: 'pending', deployment: 'pending', audit: 'pending' })
  assert.deepEqual(t42.blocking, { gate: 'planning', message: "task 42 is in_progress but its design is not approved (no sealed human design record) (a human's step: see Next)", human_step: true })
  assert.deepEqual(t42.reviews, [{ gate: 'design', state: 'unsealed', verdict: 'APPROVE', sealed_at: null, mode: 'human' }])
  assert.equal(t42.deps_complete, false)
  assert.deepEqual(t42.depends_on, [41])

  const t43 = taskOf(body, 43)
  assert.deepEqual(gateWord(t43), { intake: 'pass', design: 'warn', planning: 'pass', implementation: 'fail', validation: 'warn', integration: 'pending', deployment: 'pending', audit: 'pending' })
  const impl = t43.gates.find(gate => gate.key === 'implementation')!
  assert.deepEqual(impl.top, { level: 'error', message: 'test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88', location: 'aidlc/tasks/task-43-resumable-backfill.md:12' })
  assert.equal(impl.source, 'check')
  assert.equal(t43.gates.find(gate => gate.key === 'design')!.source, 'review')
  assert.deepEqual(t43.reviews, [{ gate: 'design', state: 'blocked', verdict: 'REQUEST_CHANGES', sealed_at: '2026-11-13T13:20:00.000Z', mode: 'human' }])
  assert.deepEqual(t43.handoff, { agent: 'generic agent', role: 'database-developer', commits: 1, tests_run: 6 })
  assert.equal(t43.type, 'Infrastructure')

  assert.deepEqual(gateWord(taskOf(body, 44)), { intake: 'pass', design: 'warn', planning: 'pass', implementation: 'pending', validation: 'warn', integration: 'pending', deployment: 'pending', audit: 'pending' })
  assert.equal(gateWord(taskOf(body, 46)).validation, 'warn')
  assert.equal(taskOf(body, 46).scope, 'Trivial')
  const t47 = taskOf(body, 47)
  assert.equal(t47.milestone, null)
  assert.deepEqual(t47.tracker, { row: false, ticked: false })
  assert.equal(t47.type, 'Bug Fix')
})

test('approvals: a design approval from resume and a run question; nonces from the host; kit text neutralised', async () => {
  const { body } = await generalBuilder().refresh(generalKit(), host({ nonce: id => `n-${id}` }))
  assert.deepEqual(body.approvals, [
    { id: 'design:42', nonce: 'n-design:42', kind: 'design', task: 42, gate: 'design', run: null, node: null, question: null, options: [], command: 'python aidlc/cli review approve --task 42 --gate design' },
    {
      id: 'run:run-7:pick-format', nonce: 'n-run:run-7:pick-format', kind: 'question', task: null, gate: null, run: 'run-7', node: 'pick-format',
      question: 'Which format should the agent write first?', options: ['Parquet', 'CSV'], command: 'python aidlc/cli run answer run-7 pick-format --choice <option>',
    },
  ])
})

test('neutraliser over the whole body: no product, maker or adapter name outside a path; every location is the kit\'s own string', async () => {
  const kit = generalKit()
  const { body } = await generalBuilder().refresh(kit, host({
    kit: { ok: false, version: '0.2.0', source: 'bundled', python: null, warning: { code: 'kit-error', message: 'Codex adapter missing: see aidlc/adapters/codex/AGENTS.md' }, as_of: KIT_AT },
    stopHeld: 'Claude Code stop guard held the turn',
    now: { key: 'problem:kit', kind: 'problem', title: 'The kit stopped responding', detail: 'OpenAI-style runner failed', ask: null, at: KIT_AT, refs: [], actions: [], stats: [] },
  }))
  assertValidBody(body)
  for (const text of allStrings(body)) assert.deepEqual(namesOutsidePaths(text), [], text)
  assert.equal(body.kit.warning!.message, 'The agent adapter missing: see aidlc/adapters/codex/AGENTS.md')
  assert.equal(body.now!.detail, 'Provider-style runner failed')
  const locations = new Set(Object.values(kit.checks).flatMap(check => check!.findings.map(finding => finding.location)))
  for (const task of body.tasks!) for (const gate of task.gates) if (gate.top?.location) assert.equal(locations.has(gate.top.location), true, gate.top.location)
})

test('the recorded real workspace and real kit JSON (BOM, CRLF): task 2 waits on design approval, its title is read', async () => {
  const read = (file: string): unknown => parseKitJson(readFileSync(fixtures('recorded', 'kit', file), 'utf8'))
  const kit: KitInputs = {
    status: { value: readStatus(read('proj-status.json'))!, at: KIT_AT },
    resume: { value: readResume(read('proj-resume.json'))!, at: KIT_AT },
    checks: gateChecks(readCheck(read('proj-check.json'))!, KIT_AT, null),
  }
  const builder = new SnapshotBuilder({ root: fixtures('recorded', 'proj'), fs: nodeWorkspaceFs() })
  const { body } = await builder.refresh(kit, host())
  assertValidBody(body)
  assert.equal(body.workspace.name, 'proj')
  assert.equal(body.config!.mode, 'orchestrated')
  assert.equal(body.plan, null)
  assert.deepEqual(body.requirements, [])
  assert.equal(body.tasks!.length, 1)
  const task = body.tasks![0]!
  assert.equal(task.title, 'Port the parser module')
  assert.equal(task.file, 'aidlc/tasks/task-2-port-parser.md')
  assert.deepEqual(gateWord(task), { intake: 'pass', design: 'warn', planning: 'waiting', implementation: 'pending', validation: 'pending', integration: 'pending', deployment: 'pending', audit: 'pending' })
  assert.equal(task.blocking!.human_step, true)
  assert.equal(task.gates.find(gate => gate.key === 'design')!.top!.location, 'aidlc/tasks/task-2-port-parser.md')
  assert.deepEqual(body.approvals.map(a => [a.id, a.command]), [['design:2', 'python aidlc/cli review approve --task 2 --gate design']])
  assert.deepEqual(body.health.tracker_drift, [2])
  assert.equal(body.health.uncommitted, 1)
  assert.deepEqual(body.health.check.failing_hard, ['planning', 'audit'])
  assert.deepEqual(body.health.errors.map(e => e.code), ['gate-audit'])
  assert.deepEqual(task.tracker, { row: false, ticked: false })
})

test('tier 1 only (no kit results): a gate the task reached reads unknown, one ahead of it pending; with the kit down all unknown, never pass', async () => {
  // A sealed REQUEST_CHANGES review is a workspace file, so it shows without the kit (task 43, design).
  const exceptReview = (task: Task, gate: { key: GateKey }): boolean => task.id === 43 && gate.key === 'design'
  const pending = (await generalBuilder().refresh({}, host())).body
  assertValidBody(pending)
  const noResult = (task: Task, gate: { key: GateKey }): GateStatus => (GATE_REACHED[gate.key].includes(task.status) ? 'unknown' : 'pending')
  assert.equal(pending.tasks!.every(task => task.gates.every(gate => exceptReview(task, gate) || gate.status === noResult(task, gate))), true)
  // Both words occur: task 41 (review) has unknown up to validation and pending after it.
  assert.deepEqual(gateWord(taskOf(pending, 41)), { intake: 'unknown', design: 'unknown', planning: 'unknown', implementation: 'unknown', validation: 'unknown', integration: 'pending', deployment: 'pending', audit: 'pending' })
  assert.equal(taskOf(pending, 43).gates[1]!.status, 'warn')
  assert.equal(pending.health.check.result, 'never')
  assert.deepEqual(pending.approvals, [])
  const down = (await generalBuilder().refresh({}, host({ kit: { ok: false, version: null, source: 'none', python: null, warning: { code: 'python-missing', message: 'Python 3.11 or newer was not found.' }, as_of: null } }))).body
  assertValidBody(down)
  assert.equal(down.tasks!.every(task => task.gates.every(gate => exceptReview(task, gate) || gate.status === 'unknown')), true)
  // Tier 1 data is all there.
  assert.equal(down.tasks!.length, 7)
  assert.equal(down.plan!.milestones.length, 2)
  assert.equal(down.plan!.milestones[0]!.overdue, true)
  assert.equal(down.done_count, 1)
  assert.deepEqual(down.health.tracker_drift, [47])
})

test('running gates from host checks in flight and tagged agents; the check result is running', async () => {
  const { body } = await generalBuilder().refresh(generalKit(), host({
    inFlight: { validation: 'all' }, check: { running: true, stale: false },
    team: [{ agentId: 'd2', role: 'database-developer', display: 'Database developer', glyph: 'data', station: 'task:43', gate: 'implementation', attempt: 2, retryOf: 'd1', handoffFrom: null, unit: null }],
  }))
  assertValidBody(body)
  assert.equal(body.health.check.result, 'running')
  assert.equal(gateWord(taskOf(body, 41)).validation, 'running')
  assert.equal(gateWord(taskOf(body, 44)).validation, 'running')
  assert.equal(gateWord(taskOf(body, 45)).validation, 'pending')
  const impl = taskOf(body, 43).gates.find(gate => gate.key === 'implementation')!
  assert.equal(impl.status, 'running')
  assert.equal(impl.attempt, 2)
})

test('not set up: installed false, the four blocks null with a reason', async () => {
  const builder = new SnapshotBuilder({ root: ROOT, fs: new MemoryWorkspaceFs({ [`${ROOT}/src/main.py`]: 'print(1)' }) })
  const { body } = await builder.refresh({}, host())
  assertValidBody(body)
  assert.equal(body.workspace.installed, false)
  assert.equal(body.config, null)
  assert.equal(body.plan, null)
  assert.equal(body.tasks, null)
  assert.equal(body.requirements, null)
  assert.deepEqual(Object.keys(body.health.unavailable).sort(), ['config', 'plan', 'requirements', 'tasks'])
  assert.equal(body.health.unavailable.config!.code, 'not-installed')
})

test('paths outside the workspace are refused, not read', async () => {
  const files = generalWorkspace()
  files['aidlc/aidlc.config.toml'] = files['aidlc/aidlc.config.toml']!.replace('requirements = "docs/requirements/"', 'requirements = "../secrets/"')
  const fs = new MemoryWorkspaceFs({ ...rooted(files), 'C:/work/secrets/req.md': '### REQ-001: leaked' })
  const { body } = await new SnapshotBuilder({ root: ROOT, fs }).refresh({}, host())
  assertValidBody(body)
  assert.equal(body.requirements, null)
  assert.equal(body.health.unavailable.requirements!.code, 'outside-workspace')
  const odd = generalWorkspace()
  odd['aidlc/aidlc.config.toml'] = odd['aidlc/aidlc.config.toml']!.replace('aidlc_root = "aidlc/"', 'aidlc_root = "C:/elsewhere"')
  const oddBody = (await new SnapshotBuilder({ root: ROOT, fs: new MemoryWorkspaceFs(rooted(odd)) }).refresh({}, host())).body
  assertValidBody(oddBody)
  assert.equal(oddBody.tasks, null)
  assert.equal(oddBody.health.unavailable.tasks!.code, 'outside-workspace')
})

test('the task cap: at most 400 tasks, the rest counted', async () => {
  const files = generalWorkspace()
  for (let i = 0; i < 420; i++) files[`aidlc/tasks/task-${String(1000 + i)}-extra.md`] = `# Task ${String(1000 + i)}: Extra\n\n## Status:\npending\n`
  const { body } = await new SnapshotBuilder({ root: ROOT, fs: new MemoryWorkspaceFs(rooted(files)) }).refresh({}, host())
  assertValidBody(body)
  assert.equal(body.tasks!.length, 400)
  assert.equal(body.tasks_omitted, 27)
  assert.deepEqual(body.tasks!.slice(0, 6).map(task => task.id), [41, 42, 43, 44, 45, 46])
})

// ---------------------------------------------------------------------------------------------
// Incremental rebuild and minimal patches
// ---------------------------------------------------------------------------------------------

/** What the pane would hold after applying this patch to the body it had. */
function paneAfter(prev: AidlcBody, patch: SnapshotPatch): AidlcBody {
  const outcome = applyResponse({ epoch: 'e', rev: prev.rev, body: prev }, { epoch: 'e', rev: patch.rev, full: null, patches: [patch] })
  assert.equal(outcome.kind, 'patched')
  return (outcome as Extract<ResponseOutcome, { state: BodyState }>).state.body
}

test('nothing changed: no patch, no new revision, nothing re-parsed, the same body object', async () => {
  const fs = generalFs()
  const builder = generalBuilder(fs)
  const first = await builder.refresh(generalKit(), host())
  const readsAfterFirst = fs.reads
  const second = await builder.refresh(generalKit(), host({ at: later(5) }))
  assert.equal(second.changed, false)
  assert.equal(second.patch, null)
  assert.deepEqual(second.blocks, [])
  assert.equal(second.parsed, 0)
  assert.equal(fs.reads, readsAfterFirst)
  assert.equal(second.body, first.body)
  assert.equal(builder.rev, 1)
})

test('one task file edited: the patch upserts only that task; untouched tasks keep identity; the pane ends equal', async () => {
  const fs = generalFs()
  const builder = generalBuilder(fs)
  const first = (await builder.refresh(generalKit(), host())).body
  const spec = { ...TASK_SPECS.find(s => s.id === 44)!, accept: [2, 3] as [number, number] }
  fs.write(`${ROOT}/${taskPath(spec)}`, taskFile(spec))
  const result = await builder.refresh(generalKit(), host({ at: later(3) }))
  assert.equal(result.changed, true)
  assert.equal(result.parsed, 1)
  assert.deepEqual(result.blocks, ['tasks'])
  const patch = result.patch!
  assert.equal(validatePatch(patch).ok, true)
  assert.deepEqual({ ...patch, tasks: undefined }, { v: 1, rev: 2, base: 1, at: later(3), tasks: undefined })
  assert.deepEqual(patch.tasks!.upsert!.map(task => task.id), [44])
  assert.equal(patch.tasks!.remove, undefined)
  assert.equal(patch.tasks!.order, undefined)
  assert.deepEqual(taskOf(result.body, 44).acceptance, { done: 2, total: 3 })
  assert.equal(taskOf(result.body, 41), taskOf(first, 41))
  assert.equal(result.body.plan, first.plan)
  assert.equal(result.body.health, first.health)
  assert.deepEqual(paneAfter(first, patch), result.body)
  assert.ok(JSON.stringify(patch).length < 4096)
})

test('tasks removed, added and reordered; requirements follow; config removed makes blocks null', async () => {
  const fs = generalFs()
  const builder = generalBuilder(fs, 40)
  let prev = (await builder.refresh({}, host())).body
  assert.equal(prev.rev, 41)
  const step = async (n: number): Promise<SnapshotPatch> => {
    const result = await builder.refresh({}, host({ at: later(n) }))
    assert.equal(result.changed, true)
    const patch = result.patch!
    const checked = validatePatch(patch)
    assert.deepEqual(checked.ok ? [] : checked.problems, [])
    assert.equal(patch.base, prev.rev)
    assertValidBody(result.body)
    assert.deepEqual(paneAfter(prev, patch), result.body)
    prev = result.body
    return patch
  }
  fs.remove(`${ROOT}/${taskPath(TASK_SPECS.find(s => s.id === 47)!)}`)
  let patch = await step(1)
  assert.deepEqual(patch.tasks, { remove: [47] })
  assert.deepEqual(patch.requirements!.upsert!.map(req => [req.id, req.tasks]), [['REQ-004', [42]]])

  fs.write(`${ROOT}/aidlc/tasks/task-48-new-thing.md`, '# Task 48: New thing\n\n## Status:\npending\n\n## Requirements\n- REQ-003\n')
  patch = await step(2)
  assert.deepEqual(patch.tasks!.upsert!.map(task => task.id), [48])
  assert.equal(patch.tasks!.order, undefined)
  assert.deepEqual(patch.requirements!.upsert!.map(req => [req.id, req.tasks]), [['REQ-003', [42, 48]]])

  const plan = generalWorkspace()['aidlc/plans/plan-export-v2.md']!
  const swapped = plan.replace(/(\| 41 \|[^\n]*\n)(\| 42 \|[^\n]*\n)/u, '$2$1')
  assert.notEqual(swapped, plan)
  fs.write(`${ROOT}/aidlc/plans/plan-export-v2.md`, swapped)
  patch = await step(3)
  assert.deepEqual(patch.tasks!.order, [42, 41, 43, 44, 45, 46, 48])
  assert.equal(patch.tasks!.upsert, undefined)

  fs.write(`${ROOT}/docs/requirements/more.md`, '### REQ-010: A new requirement\n')
  patch = await step(4)
  assert.deepEqual(patch.requirements, { upsert: [{ id: 'REQ-010', title: 'A new requirement', file: 'docs/requirements/more.md', tasks: [], covered: 'unknown' }] })

  fs.remove(`${ROOT}/aidlc/aidlc.config.toml`)
  patch = await step(5)
  assert.equal(patch.tasks, null)
  assert.equal(patch.requirements, null)
  assert.equal(patch.set!.config, null)
  assert.equal(patch.set!.plan, null)
  assert.equal(prev.workspace.installed, false)
  assert.equal(prev.rev, 46)
})

test('a kit result alone changes the body without re-reading files; the patch carries the task and health', async () => {
  const fs = generalFs()
  const builder = generalBuilder(fs)
  const kit = generalKit()
  const first = (await builder.refresh(kit, host())).body
  const reads = fs.reads
  const fixed = { ...kit, checks: { ...kit.checks, implementation: { ...kit.checks.implementation!, status: 'PASS' as const, findings: [], at: later(30) } } }
  const result = builder.rebuildFromCache(fixed, host({ at: later(31) }))!
  assert.equal(fs.reads, reads)
  assert.deepEqual(result.blocks, ['tasks', 'health'])
  // Tasks whose implementation result did not change keep their gate time, so only task 43 moves.
  assert.deepEqual(result.patch!.tasks!.upsert!.map(task => task.id), [43])
  assert.equal(taskOf(result.body, 41).gates[3]!.as_of, '2026-11-13T13:58:00.000Z')
  assert.equal(gateWord(taskOf(result.body, 43)).implementation, 'pending')
  assert.deepEqual(result.body.health.check.failing_hard, ['planning', 'audit'])
  assert.deepEqual(paneAfter(first, result.patch!), result.body)
})

test('a changed campaign block is replaced whole, or patched by the campaign differ when one is given', async () => {
  const campaign = campaignBlock()
  const builder = generalBuilder()
  await builder.refresh({}, host({ campaign }))
  const moved = { ...campaign, stage: 'integrating' as const }
  const replaced = await builder.refresh({}, host({ campaign: moved, at: later(1) }))
  assert.deepEqual(replaced.blocks, ['campaign'])
  assert.deepEqual(replaced.patch!.campaign, { replace: moved })
  const calls: string[] = []
  const custom = new SnapshotBuilder({ root: ROOT, fs: generalFs(), campaignDiffer: (_prev, next) => { calls.push(next.stage); return { set: { stage: next.stage } } } })
  await custom.refresh({}, host({ campaign }))
  const diffed = await custom.refresh({}, host({ campaign: moved, at: later(1) }))
  assert.deepEqual(diffed.patch!.campaign, { set: { stage: 'integrating' } })
  assert.deepEqual(calls, ['integrating'])
  const gone = await custom.refresh({}, host({ campaign: null, at: later(2) }))
  assert.equal(gone.patch!.campaign, null)
})

test('concurrent refreshes run one after the other: one first build, then no change', async () => {
  const builder = generalBuilder()
  const [a, b] = await Promise.all([builder.refresh(generalKit(), host()), builder.refresh(generalKit(), host({ at: later(1) }))])
  assert.equal(a.changed, true)
  assert.equal(a.body.rev, 1)
  assert.equal(b.changed, false)
  assert.equal(b.body, a.body)
})

test('a kit result that lands while a refresh reads files is not undone by that refresh (newest inputs win)', async () => {
  const fs = generalFs()
  // A file-system face that can hold the reader inside `stat`, so the refresh is truly in flight.
  let hold: Promise<void> | null = null
  let release: () => void = () => undefined
  let entered: () => void = () => undefined
  const gated: WorkspaceFs = {
    readDir: path => fs.readDir(path),
    stat: async path => {
      if (hold !== null) { entered(); await hold }
      return fs.stat(path)
    },
    readText: path => fs.readText(path),
  }
  const builder = new SnapshotBuilder({ root: ROOT, fs: gated })
  const kitA = generalKit()
  const first = (await builder.refresh(kitA, host())).body
  assert.equal(gateWord(taskOf(first, 43)).implementation, 'fail')
  const kitB = { ...kitA, checks: { ...kitA.checks, implementation: { ...kitA.checks.implementation!, status: 'PASS' as const, findings: [], at: later(30) } } }

  // A task file changes; the debounced refresh starts with the kit result it had (kitA) ...
  const spec = { ...TASK_SPECS.find(s => s.id === 44)!, accept: [2, 3] as [number, number] }
  fs.write(`${ROOT}/${taskPath(spec)}`, taskFile(spec))
  hold = new Promise<void>(resolve => { release = () => resolve() })
  const reading = new Promise<void>(resolve => { entered = () => resolve() })
  const pending = builder.refresh(kitA, host({ at: later(29) }))
  await reading
  // ... and the new kit result (kitB) arrives while its read is in flight.
  const fromCache = builder.rebuildFromCache(kitB, host({ at: later(31) }))!
  assert.equal(gateWord(taskOf(fromCache.body, 43)).implementation, 'pending')
  assert.deepEqual(fromCache.body.health.check.failing_hard, ['planning', 'audit'])
  const attemptB = taskOf(fromCache.body, 43).gates.find(gate => gate.key === 'implementation')!.attempt
  hold = null
  release()
  const result = await pending

  // The refresh built from kitB: only the edited task moves, nothing returns to kitA's values.
  assertValidBody(result.body)
  assert.equal(result.body.rev, fromCache.body.rev + 1)
  assert.deepEqual(result.blocks, ['tasks'])
  assert.deepEqual(result.patch!.tasks!.upsert!.map(task => task.id), [44])
  assert.equal(result.patch!.set, undefined)
  assert.equal(gateWord(taskOf(result.body, 43)).implementation, 'pending')
  assert.equal(taskOf(result.body, 43), taskOf(fromCache.body, 43))
  assert.equal(taskOf(result.body, 43).gates.find(gate => gate.key === 'implementation')!.attempt, attemptB)
  assert.deepEqual(result.body.health.check.failing_hard, ['planning', 'audit'])
  assert.deepEqual(taskOf(result.body, 44).acceptance, { done: 2, total: 3 })
  assert.equal(builder.body, result.body)
  // A later refresh with the same newest inputs changes nothing.
  const again = await builder.refresh(kitB, host({ at: later(32) }))
  assert.equal(again.changed, false)
})

test('a verifier that raised (ERROR): Health reads failed with its message, neutralised; the task gate is unknown', async () => {
  const kit = generalKit()
  const passing: Partial<Record<GateKey, GateCheck>> = {}
  for (const [key, check] of Object.entries(kit.checks) as [GateKey, GateCheck][]) passing[key] = { ...check, status: 'PASS', findings: [], error: null }
  const clean = (await generalBuilder().refresh({ ...kit, checks: passing }, host())).body
  assert.equal(clean.health.check.result, 'passed')
  assert.deepEqual(clean.health.errors, [])

  // A soft gate that raised fails the check too (the kit sets result=failed for any ERROR).
  const soft = { ...passing, validation: { ...passing.validation!, status: 'ERROR' as const, error: 'RuntimeError: Codex adapter config missing' } }
  const { body } = await generalBuilder().refresh({ ...kit, checks: soft }, host())
  assertValidBody(body)
  assert.equal(body.health.check.result, 'failed')
  assert.deepEqual(body.health.check.failing_hard, [])
  assert.equal(body.health.check.gates.validation, undefined)
  assert.deepEqual(body.health.errors, [{ code: 'gate-validation', message: 'Validation: the check stopped with an error: RuntimeError: The agent adapter config missing' }])
  assert.equal(gateWord(taskOf(body, 41)).validation, 'unknown')
  for (const text of allStrings(body)) assert.deepEqual(namesOutsidePaths(text), [], text)

  // A hard gate that raised also counts as failing hard; a long message is clipped.
  const hard = { ...passing, audit: { ...passing.audit!, status: 'ERROR' as const, error: `ValueError: ${'x'.repeat(1000)}` } }
  const hardBody = (await generalBuilder().refresh({ ...kit, checks: hard }, host())).body
  assertValidBody(hardBody)
  assert.equal(hardBody.health.check.result, 'failed')
  assert.deepEqual(hardBody.health.check.failing_hard, ['audit'])
  assert.equal(hardBody.health.errors[0]!.code, 'gate-audit')
  assert.ok(hardBody.health.errors[0]!.message.length <= 400)
  // From the kit's own JSON shape (status ERROR, a message, no findings).
  const fromJson = gateChecks(readCheck({ gates: [{ gate: 'G-AUD', state: 'hard', status: 'ERROR', message: 'OSError: disk full' }] })!, KIT_AT)
  const jsonBody = (await generalBuilder().refresh({ ...kit, checks: { ...passing, ...fromJson } }, host())).body
  assert.deepEqual(jsonBody.health.errors, [{ code: 'gate-audit', message: 'Audit: the check stopped with an error: OSError: disk full' }])
})

test('a file that cannot be parsed is reported, not cached, and never stops the build', async () => {
  const fs = generalFs()
  const t44 = taskPath(TASK_SPECS.find(s => s.id === 44)!)
  let broken = true
  // A parser that throws (here: the face hands it a value that is not text) must not reject the refresh.
  const isBroken = (path: string): boolean => broken && (path.endsWith('/aidlc/aidlc.config.toml') || path.endsWith(`/${t44}`))
  const faulty: WorkspaceFs = {
    readDir: path => fs.readDir(path),
    stat: path => fs.stat(path),
    readText: async path => (isBroken(path) ? 42 as unknown as string : fs.readText(path)),
  }
  const builder = new SnapshotBuilder({ root: ROOT, fs: faulty })
  const { body } = await builder.refresh(generalKit(), host())
  assertValidBody(body)
  assert.equal(body.workspace.installed, true)
  assert.equal(body.config, null)
  assert.equal(body.health.unavailable.config!.code, 'unreadable')
  assert.equal(body.tasks!.some(task => task.id === 44), false)
  assert.equal(body.tasks!.length, 6)
  assert.ok(body.health.errors.some(error => error.code === 'config' && error.message === 'aidlc/aidlc.config.toml could not be parsed'))
  assert.ok(body.health.errors.some(error => error.code === 'task' && error.message === `${t44} could not be parsed`))
  // Not cached: once the files read well, the next refresh parses them without any change of time.
  broken = false
  const fixed = await builder.refresh(generalKit(), host({ at: later(1) }))
  assertValidBody(fixed.body)
  assert.equal(fixed.parsed, 2)
  assert.notEqual(fixed.body.config, null)
  assert.equal(fixed.body.tasks!.some(task => task.id === 44), true)
  assert.equal(fixed.body.health.errors.some(error => error.message.endsWith('could not be parsed')), false)

  // A config value nested thousands deep is one reported line, not a stack overflow.
  const files = generalWorkspace()
  files['aidlc/aidlc.config.toml'] = `${files['aidlc/aidlc.config.toml']!}\n[extra]\nx = ${'['.repeat(5000)}${']'.repeat(5000)}\n`
  const deep = (await new SnapshotBuilder({ root: ROOT, fs: new MemoryWorkspaceFs(rooted(files)) }).refresh(generalKit(), host())).body
  assertValidBody(deep)
  assert.notEqual(deep.config, null)
  assert.ok(deep.health.errors.some(error => error.code === 'config' && /a value is nested deeper than 32 levels$/u.test(error.message)))
})

test('links are never followed: a linked task file, task folder or requirements entry pointing outside is not read', async t => {
  const base = mkdtempSync(join(tmpdir(), 'aidlc-a05-link-'))
  try {
    const root = join(base, 'ws')
    const outside = join(base, 'outside')
    const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
    put(join(root, 'aidlc', 'aidlc.config.toml'), CONFIG)
    put(join(root, 'aidlc', 'tasks', 'task-1-real.md'), '# Task 1: Real\n\n## Status:\npending\n')
    put(join(root, 'docs', 'requirements', 'real.md'), '### REQ-001: Real\n')
    put(join(outside, 'task-2-secret.md'), '# Task 2: Secret\n\n## Status:\npending\n')
    put(join(outside, 'done', 'task-3-secret.md'), '# Task 3: Secret\n\n## Status:\ncomplete\n')
    put(join(outside, 'req', 'secret.md'), '### REQ-050: Secret\n')
    put(join(outside, 'secret.md'), '### REQ-051: Secret\n')
    const made: string[] = []
    const link = (target: string, path: string, type: 'file' | 'junction'): void => {
      try {
        symlinkSync(target, path, type)
        made.push(path)
      } catch (error) {
        t.diagnostic(`skipped: could not create a ${type} link here (${(error as Error).message})`)
      }
    }
    link(join(outside, 'task-2-secret.md'), join(root, 'aidlc', 'tasks', 'task-2-secret.md'), 'file')
    link(join(outside, 'secret.md'), join(root, 'docs', 'requirements', 'linked.md'), 'file')
    // A junction on Windows (no privilege needed); a directory link elsewhere (the type is ignored there).
    link(join(outside, 'done'), join(root, 'aidlc', 'tasks', 'done'), 'junction')
    link(join(outside, 'req'), join(root, 'docs', 'requirements', 'more'), 'junction')
    if (made.length === 0) {
      t.skip('this platform cannot create file or directory links')
      return
    }
    t.diagnostic(`links made: ${String(made.length)} of 4`)
    const { body } = await new SnapshotBuilder({ root, fs: nodeWorkspaceFs() }).refresh({}, host())
    assertValidBody(body)
    assert.deepEqual(body.tasks!.map(task => task.id), [1])
    assert.equal(body.done_count, 0)
    assert.deepEqual(body.requirements!.map(req => req.id), ['REQ-001'])
    for (const text of allStrings(body)) assert.equal(text.includes('Secret'), false, text)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

// Requirement coverage (adversarial round 1): the kit names a requirement only when something is
// wrong with it, so neither a waived orphan nor a requirement added after the check may read green.
const PASSING = (n: number): KitFinding => ({ level: 'info', message: `${String(n)} REQs covered by passing tests (results: build/junit.xml)`, location: null })
const MATRIX: KitFinding = { level: 'info', message: 'matrix: 4 REQs, 3 test files, 3 REQs covered by tests, 1 waived orphans', location: null }
const FAILED_3: KitFinding = { level: 'error', message: 'REQ REQ-003: a tagged test failed — tests/test_c.py::test_c', location: 'tests/test_c.py' }
const NOT_RUN_4: KitFinding = { level: 'warning', message: 'REQ REQ-004 not run: no tagged test passed in the results — tests/test_d.py (absent)', location: 'tests/test_d.py' }
const NO_TEST_4: KitFinding = { level: 'error', message: 'REQ REQ-004 has no verifying test (no test file contains `Verifies: REQ-004`)', location: null }
const STATIC: KitFinding = {
  level: 'warning', location: null,
  message: 'coverage is static: no test results were given, so a `Verifies:` tag counts as coverage without a test run — run `python -m pytest --junitxml=build/junit.xml` and pass `--results build/junit.xml`, or set [paths].test_results',
}
const validationCheck = (findings: KitFinding[], status: GateCheck['status'] = 'WARN'): GateCheck => ({ status, state: 'soft', findings, at: '2026-11-13T13:58:00.000Z', head: '1f3a9c2' })
const IDS = ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004']
const words = (map: Map<string, string>): string[] => IDS.map(id => map.get(id) ?? 'missing')

test('coverage: a waived orphan with no test is never passing, and green needs the kit count to hold', () => {
  // REQ-001 has a passing tagged test, REQ-002 is a waived orphan, REQ-003 failed, REQ-004 did not run.
  const withResults = validationCheck([FAILED_3, NOT_RUN_4, MATRIX, PASSING(1)])
  assert.deepEqual(words(coverageOf(IDS, withResults, 'soft', new Set(['REQ-002']))), ['passed', 'not_run', 'failed', 'not_run'])
  // The bug the review found: with no waiver list the two silent requirements cannot be told apart;
  // two of them against a count of one means one is not covered, so neither reads green.
  assert.deepEqual(words(coverageOf(IDS, withResults, 'soft', new Set())), ['unknown', 'unknown', 'failed', 'not_run'])
  // A waivers file that could not be read: silent requirements read "No result", never green.
  assert.deepEqual(words(coverageOf(IDS, withResults, 'soft', null)), ['unknown', 'unknown', 'failed', 'not_run'])
  // Every silent requirement waived: none is green, whatever the count says.
  assert.deepEqual(words(coverageOf(IDS, withResults, 'soft', new Set(['REQ-001', 'REQ-002']))), ['not_run', 'not_run', 'failed', 'not_run'])
  // A waiver the kit calls stale (a test now verifies the requirement) is not a waiver any more.
  const stale: KitFinding = { level: 'error', message: 'RTM waiver for REQ-001 is stale: a test now verifies it — retire the waiver row', location: null }
  const withStale = validationCheck([FAILED_3, NOT_RUN_4, stale, MATRIX, PASSING(1)])
  assert.deepEqual(words(coverageOf(IDS, withStale, 'soft', new Set(['REQ-001', 'REQ-002']))), ['passed', 'not_run', 'failed', 'not_run'])
  // The static matrix line ("N REQs covered by tests") is not the passing count.
  assert.deepEqual(words(coverageOf(IDS, validationCheck([FAILED_3, NOT_RUN_4, MATRIX]), 'soft', new Set(['REQ-002']))), ['unknown', 'not_run', 'failed', 'not_run'])
  // A count of zero: nothing is green.
  assert.deepEqual(words(coverageOf(IDS, validationCheck([FAILED_3, NOT_RUN_4, PASSING(0)]), 'soft', new Set())), ['unknown', 'unknown', 'failed', 'not_run'])
})

test('coverage: static without results, unreadable results, and gates that did not judge', () => {
  // No results: a tagged requirement is static, a waived or untested one is not run.
  const noResults = validationCheck([NO_TEST_4, MATRIX, STATIC])
  assert.deepEqual(words(coverageOf(IDS, noResults, 'soft', new Set(['REQ-002']))), ['static', 'not_run', 'static', 'not_run'])
  // Without the kit static-coverage finding there is no claim to show.
  assert.deepEqual(words(coverageOf(IDS, validationCheck([NO_TEST_4, MATRIX]), 'soft', new Set())), ['unknown', 'unknown', 'unknown', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, noResults, 'soft', null)), ['unknown', 'unknown', 'unknown', 'not_run'])
  // Results that could not be read prove nothing.
  const unreadable: KitFinding = { level: 'error', message: 'test results could not be read, so no coverage is proven: build/junit.xml is not XML', location: 'build/junit.xml' }
  assert.deepEqual(words(coverageOf(IDS, validationCheck([unreadable, NO_TEST_4, MATRIX]), 'soft', new Set())), ['unknown', 'unknown', 'unknown', 'not_run'])
  // No check, an off gate, a skipped gate and a verifier that raised: no result for anyone.
  const full = validationCheck([FAILED_3, NOT_RUN_4, PASSING(1)])
  for (const map of [
    coverageOf(IDS, undefined, 'soft', new Set()), coverageOf(IDS, full, 'off', new Set()),
    coverageOf(IDS, { ...full, status: 'SKIP' }, 'soft', new Set()), coverageOf(IDS, { ...full, status: 'ERROR', findings: [], error: 'boom' }, 'soft', new Set()),
  ]) assert.deepEqual(words(map), ['unknown', 'unknown', 'unknown', 'unknown'])
})

test('coverage in the snapshot: the waivers file is read, a requirement added after the check reads no result', async () => {
  const kit = generalKit()
  const WAIVERS = 'docs/verification/RTM-waivers.md'
  // The kit stays silent on a waived orphan: drop its "no verifying test" finding.
  const waivedCheck = { ...kit.checks.validation!, findings: kit.checks.validation!.findings.filter(f => !f.message.includes('REQ-009')) }
  const waivedKit: KitInputs = { ...kit, checks: { ...kit.checks, validation: waivedCheck } }
  const fs = generalFs()
  fs.write(`${ROOT}/${WAIVERS}`, [
    '# RTM Waivers Baseline', '', '## Waived: REQs without tests', '',
    '| REQ-ID | Reason | Owner | Target removal |', '|--------|--------|-------|----------------|',
    '| `REQ-009` | Manual rollout check | release lead | 2026-12-31 |', '',
    '## Waived: Tests without `Verifies:` tags', '',
    '| Test path | Reason | Owner | Target removal |', '|---|---|---|---|', '| `REQ-001` | not a requirement row | qa | 2026-12-31 |', '',
  ].join('\r\n'))
  const builder = generalBuilder(fs)
  const first = (await builder.refresh(waivedKit, host())).body
  assertValidBody(first)
  const expected: [string, string][] = [
    ['REQ-001', 'passed'], ['REQ-002', 'passed'], ['REQ-003', 'passed'], ['REQ-004', 'passed'], ['REQ-005', 'failed'],
    ['REQ-006', 'not_run'], ['REQ-007', 'passed'], ['REQ-008', 'passed'], ['REQ-009', 'not_run'],
  ]
  assert.deepEqual(first.requirements!.map(req => [req.id, req.covered]), expected)
  assert.deepEqual(builder.files!.waivedReqs, new Set(['REQ-009']))

  // The waiver row is removed but the check is older: seven silent requirements against a count of six.
  fs.remove(`${ROOT}/${WAIVERS}`)
  const removed = await builder.refresh(waivedKit, host({ at: later(1) }))
  assertValidBody(removed.body)
  assert.deepEqual(removed.body.requirements!.map(req => [req.id, req.covered]), expected.map(([id, word]) => [id, word === 'failed' || id === 'REQ-006' ? word : 'unknown']))
  assert.equal(removed.body.health.errors.some(error => error.code === 'waivers' || error.code === 'paths'), false)

  // A requirement written after the last check (here with a fake-clock time older than the check,
  // so only the kit-count guard sees it): the passing ones read no result until the next check.
  // Requirements come in file-walk order: docs/requirements/more.md sorts before rollout/flags.md.
  const fsAdded = generalFs()
  fsAdded.write(`${ROOT}/docs/requirements/more.md`, '### REQ-010: A new requirement\n')
  const added = (await generalBuilder(fsAdded).refresh(kit, host())).body
  assertValidBody(added)
  assert.deepEqual(added.requirements!.map(req => [req.id, req.covered]), [
    ['REQ-001', 'unknown'], ['REQ-002', 'unknown'], ['REQ-003', 'unknown'], ['REQ-004', 'unknown'], ['REQ-005', 'failed'],
    ['REQ-006', 'not_run'], ['REQ-007', 'unknown'], ['REQ-008', 'unknown'], ['REQ-010', 'unknown'], ['REQ-009', 'not_run'],
  ])

  // A waivers path outside the workspace is not read and is reported; nothing silent is green.
  const outside = generalWorkspace()
  outside['aidlc/aidlc.config.toml'] = outside['aidlc/aidlc.config.toml']!.replace('[paths]\n', '[paths]\nrtm_waivers = "../waivers.md"\n')
  assert.ok(outside['aidlc/aidlc.config.toml']!.includes('rtm_waivers = "../waivers.md"'))
  const outsideBody = (await generalBuilder(new MemoryWorkspaceFs(rooted(outside))).refresh(kit, host())).body
  assertValidBody(outsideBody)
  assert.deepEqual(outsideBody.requirements!.filter(req => req.covered === 'passed'), [])
  assert.ok(outsideBody.health.errors.some(error => error.code === 'paths' && error.message.includes('rtm_waivers')))

  // A waivers file that cannot be read (over the size limit) is reported; nothing silent is green.
  const big = generalFs()
  big.write(`${ROOT}/${WAIVERS}`, `## Waived: REQs without tests\n${'x'.repeat(1_100_000)}\n`)
  const bigBody = (await generalBuilder(big).refresh(kit, host())).body
  assertValidBody(bigBody)
  assert.deepEqual(bigBody.requirements!.filter(req => req.covered === 'passed'), [])
  assert.ok(bigBody.health.errors.some(error => error.code === 'waivers'))
})

// Adversarial round 1, review 2: the kit count is no staleness test. It also counts a requirement
// with one passing and one failing tagged test (`_judge_results` in the kit), so the files' own
// times decide whether the check still speaks for them; the count is only an extra guard.
const CHECK_AT = '2026-11-13T13:58:00.000Z' // the general kit's validation check time
const CHECK_MS = Date.parse(CHECK_AT)
const AFTER_CHECK = CHECK_MS + 60_000
const WAIVERS_PATH = 'docs/verification/RTM-waivers.md'
const WAIVERS_009 = [
  '# RTM Waivers Baseline', '', '## Waived: REQs without tests', '',
  '| REQ-ID | Reason | Owner | Target removal |', '|--------|--------|-------|----------------|',
  '| `REQ-009` | Manual rollout check | release lead | 2026-12-31 |', '',
].join('\n')
const coverageList = (body: AidlcBody): [string, string][] => body.requirements!.map(req => [req.id, req.covered])
/** The general fixture coverage when nothing changed since the check. */
const AS_CHECKED: [string, string][] = [
  ['REQ-001', 'passed'], ['REQ-002', 'passed'], ['REQ-003', 'passed'], ['REQ-004', 'passed'], ['REQ-005', 'failed'],
  ['REQ-006', 'not_run'], ['REQ-007', 'passed'], ['REQ-008', 'passed'], ['REQ-009', 'not_run'],
]
/** Every silent requirement (no finding of its own, not waived) reads no result. */
const silentUnknown = (list: [string, string][]): [string, string][] => list.map(([id, word]) => [id, word === 'passed' ? 'unknown' : word])

/**
 * The general kit as the real kit reports it when REQ-005 also has a passing tagged test: the
 * count is 7, not 6. `matrixWaived` adds the kit matrix line with that many waived orphans;
 * `waive009` drops the "no verifying test" finding for REQ-009 (the kit is silent on a waived orphan).
 */
function inflatedKit(matrixWaived: number | null = null, waive009 = false): KitInputs {
  const kit = generalKit()
  const validation = kit.checks.validation!
  const findings: KitFinding[] = validation.findings
    .filter(f => !(waive009 && f.message.includes('REQ-009')))
    .map(f => (f.message.startsWith('6 REQs covered by passing tests') ? { ...f, message: '7 REQs covered by passing tests (results: build/junit.xml)' } : f))
  assert.equal(findings.filter(f => f.message.startsWith('7 REQs covered')).length, 1)
  if (matrixWaived !== null) {
    findings.splice(findings.length - 1, 0, { level: 'info', message: `matrix: 9 REQs, 7 test files, 8 REQs covered by tests, ${String(matrixWaived)} waived orphans`, location: null })
  }
  return { ...kit, checks: { ...kit.checks, validation: { ...validation, findings } } }
}

test('coverage freshness: nothing changed since the check, the silent requirements still read passed', async () => {
  // Every fixture file is older than the check (the memory clock starts in 1970).
  const fs = generalFs()
  const builder = generalBuilder(fs)
  const first = (await builder.refresh(inflatedKit(0), host())).body
  assertValidBody(first)
  assert.deepEqual(coverageList(first), AS_CHECKED)
  assert.ok(builder.files!.coverageInputs.newestMs < CHECK_MS)
  assert.equal(builder.files!.coverageInputs.waiversFile, false)
  // A requirement file saved before the check (the kit read that version) changes nothing.
  fs.advanceTo(CHECK_MS - 5_000)
  fs.write(`${ROOT}/docs/requirements/export.md`, `${REQUIREMENTS}\n`)
  const saved = (await builder.refresh(inflatedKit(0), host({ at: later(1) }))).body
  assert.deepEqual(coverageList(saved), AS_CHECKED)
  // A refresh with nothing new is the same body, and still green.
  const again = await builder.refresh(inflatedKit(0), host({ at: later(2) }))
  assert.equal(again.changed, false)
  assert.equal(again.parsed, 0)
  assert.deepEqual(coverageList(again.body), AS_CHECKED)
  // With the waivers file present and current, the waived orphan is not run and the rest stay green.
  const waivedFs = generalFs()
  waivedFs.write(`${ROOT}/${WAIVERS_PATH}`, WAIVERS_009)
  const waived = (await generalBuilder(waivedFs).refresh(inflatedKit(1, true), host())).body
  assert.deepEqual(coverageList(waived), AS_CHECKED)
})

test('coverage freshness (a): a requirement added after the check, with the count inflated by a failed one, is never green', async () => {
  const fs = generalFs()
  const builder = generalBuilder(fs)
  assert.deepEqual(coverageList((await builder.refresh(inflatedKit(), host())).body), AS_CHECKED)
  // Seven silent requirements against a count of seven: the count alone would call REQ-010 passing.
  fs.advanceTo(AFTER_CHECK)
  fs.write(`${ROOT}/docs/requirements/more.md`, '### REQ-010: A new requirement\n')
  const body = (await builder.refresh(inflatedKit(), host({ at: later(1) }))).body
  assertValidBody(body)
  // An incremental refresh appends a new requirement at the end (notes decision 9: no re-sort until the next full build).
  assert.deepEqual(coverageList(body), silentUnknown([...AS_CHECKED, ['REQ-010', 'passed']]))
  assert.ok(builder.files!.coverageInputs.newestMs > CHECK_MS)

  // A file copied in with its old time kept: the folder time moves, so it is caught as well.
  const copied = generalFs()
  copied.advanceTo(AFTER_CHECK)
  copied.write(`${ROOT}/docs/requirements/more.md`, '### REQ-010: A new requirement\n', 1_500)
  const copiedBody = (await generalBuilder(copied).refresh(inflatedKit(), host())).body
  assert.deepEqual(copiedBody.requirements!.filter(req => req.covered === 'passed'), [])
  assert.equal(copiedBody.requirements!.find(req => req.id === 'REQ-010')!.covered, 'unknown')
})

test('coverage freshness (b): a requirement renumbered after the check reads no result, the count unchanged', async () => {
  const fs = generalFs()
  fs.advanceTo(AFTER_CHECK)
  fs.write(`${ROOT}/docs/requirements/export.md`, REQUIREMENTS.replace('### REQ-008:', '### REQ-010:'))
  // The kit count is still 6 and six requirements are silent, but REQ-010 has no test at all.
  const body = (await generalBuilder(fs).refresh(generalKit(), host())).body
  assertValidBody(body)
  assert.deepEqual(coverageList(body), silentUnknown([...AS_CHECKED.slice(0, 7), ['REQ-010', 'passed'], AS_CHECKED[8]!]))
})

test('coverage freshness (c): the waivers file deleted after the check makes the waived orphan no result, not passed', async () => {
  const fs = generalFs()
  fs.write(`${ROOT}/${WAIVERS_PATH}`, WAIVERS_009)
  const builder = generalBuilder(fs)
  const kit = inflatedKit(1, true)
  assert.deepEqual(coverageList((await builder.refresh(kit, host())).body), AS_CHECKED)
  // Seven silent requirements against a count of seven, and no file time can show a deletion:
  // the kit applied one waived orphan from a file that is gone, so the check no longer holds.
  fs.remove(`${ROOT}/${WAIVERS_PATH}`)
  const body = (await builder.refresh(kit, host({ at: later(1) }))).body
  assertValidBody(body)
  assert.deepEqual(coverageList(body), silentUnknown([...AS_CHECKED.slice(0, 8), ['REQ-009', 'passed']]))
  assert.equal(builder.files!.coverageInputs.waiversFile, false)
  // An edited waivers file is caught by its time.
  const edited = generalFs()
  edited.write(`${ROOT}/${WAIVERS_PATH}`, WAIVERS_009)
  const editedBuilder = generalBuilder(edited)
  await editedBuilder.refresh(kit, host())
  edited.advanceTo(AFTER_CHECK)
  edited.write(`${ROOT}/${WAIVERS_PATH}`, WAIVERS_009.replace('REQ-009', 'REQ-001'))
  const editedBody = (await editedBuilder.refresh(kit, host({ at: later(1) }))).body
  assert.deepEqual(editedBody.requirements!.filter(req => req.covered === 'passed'), [])
})

test('coverage freshness: the time rule in coverageOf, an undated check, and a later config', async () => {
  const check = validationCheck([FAILED_3, NOT_RUN_4, PASSING(2)])
  const fresh = { newestMs: CHECK_MS - 1, waiversFile: true }
  assert.deepEqual(words(coverageOf(IDS, check, 'soft', new Set(), fresh)), ['passed', 'passed', 'failed', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, check, 'soft', new Set(), { ...fresh, newestMs: CHECK_MS })), ['passed', 'passed', 'failed', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, check, 'soft', new Set(), { ...fresh, newestMs: CHECK_MS + 1 })), ['unknown', 'unknown', 'failed', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, { ...check, at: 'not a time' }, 'soft', new Set(), fresh)), ['unknown', 'unknown', 'failed', 'not_run'])
  // Static claims are not shown for files newer than the check either.
  const noResults = validationCheck([NO_TEST_4, MATRIX, STATIC])
  assert.deepEqual(words(coverageOf(IDS, noResults, 'soft', new Set(['REQ-002']), fresh)), ['static', 'not_run', 'static', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, noResults, 'soft', new Set(['REQ-002']), { ...fresh, newestMs: CHECK_MS + 1 })), ['unknown', 'not_run', 'unknown', 'not_run'])
  // The matrix says one waived orphan was applied and the waivers file is gone.
  const withMatrix = validationCheck([FAILED_3, NOT_RUN_4, MATRIX, PASSING(2)])
  assert.deepEqual(words(coverageOf(IDS, withMatrix, 'soft', new Set(), { ...fresh, waiversFile: false })), ['unknown', 'unknown', 'failed', 'not_run'])
  assert.deepEqual(words(coverageOf(IDS, withMatrix, 'soft', new Set(), fresh)), ['passed', 'passed', 'failed', 'not_run'])

  // The config is an input too (it names the requirement folder, the id format and the waivers file).
  const fs = generalFs()
  fs.advanceTo(AFTER_CHECK)
  fs.write(`${ROOT}/aidlc/aidlc.config.toml`, `${CONFIG}\n`)
  const body = (await generalBuilder(fs).refresh(generalKit(), host())).body
  assert.deepEqual(coverageList(body), silentUnknown(AS_CHECKED))
})

test('coverage freshness on disk: file and folder times from the node file system', async () => {
  const base = mkdtempSync(join(tmpdir(), 'aidlc-a05-fresh-'))
  try {
    for (const [rel, text] of Object.entries(generalWorkspace())) {
      mkdirSync(dirname(join(base, rel)), { recursive: true })
      writeFileSync(join(base, rel), text)
    }
    const fs = nodeWorkspaceFs()
    assert.notEqual(await fs.dirMtime!(join(base, 'docs', 'requirements')), null)
    assert.equal(await fs.dirMtime!(join(base, 'docs', 'requirements', 'export.md')), null)
    const checkedAt = (ms: number): KitInputs => {
      const kit = generalKit()
      return { ...kit, checks: { ...kit.checks, validation: { ...kit.checks.validation!, at: new Date(ms).toISOString() } } }
    }
    const builder = new SnapshotBuilder({ root: base, fs })
    // A check after every file was written: as checked.
    assert.deepEqual(coverageList((await builder.refresh(checkedAt(Date.now() + 3_600_000), host())).body), AS_CHECKED)
    // A check older than the files: the silent ones read no result.
    assert.deepEqual(coverageList((await builder.refresh(checkedAt(Date.now() - 3_600_000), host({ at: later(1) }))).body), silentUnknown(AS_CHECKED))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a waivers file inside the requirements folder is parsed once each way, and an unchanged refresh parses nothing', async () => {
  const files = generalWorkspace()
  files['aidlc/aidlc.config.toml'] = files['aidlc/aidlc.config.toml']!.replace('requirements = "docs/requirements/"', 'requirements = "docs"')
  assert.ok(files['aidlc/aidlc.config.toml']!.includes('requirements = "docs"'))
  files[WAIVERS_PATH] = WAIVERS_009
  const fs = new MemoryWorkspaceFs(rooted(files))
  const builder = generalBuilder(fs)
  const first = await builder.refresh(generalKit(), host())
  assertValidBody(first.body)
  assert.deepEqual(builder.files!.waivedReqs, new Set(['REQ-009']))
  const reads = fs.reads
  const second = await builder.refresh(generalKit(), host({ at: later(5) }))
  assert.equal(second.parsed, 0)
  assert.equal(fs.reads, reads)
  assert.equal(second.changed, false)
  assert.equal(second.body, first.body)
  // Editing it parses it again, once as requirements and once as waivers.
  fs.write(`${ROOT}/${WAIVERS_PATH}`, `${WAIVERS_009}\n`)
  const third = await builder.refresh(generalKit(), host({ at: later(6) }))
  assert.equal(third.parsed, 2)
  assert.equal(fs.reads, reads + 2)
  const fourth = await builder.refresh(generalKit(), host({ at: later(7) }))
  assert.equal(fourth.parsed, 0)
})

// ---------------------------------------------------------------------------------------------
// A finished workspace: the plan is under plans/done (live scenario L1, FINAL-DESIGN 9.7). What
// belongs to the current run is decided by file times against HostState.runStartedAt.
// ---------------------------------------------------------------------------------------------

const FINISHED_PLAN = '# Implementation Plan: Word count\n\n## Status:\ncomplete (2026-11-14)\n\n## Task Breakdown\n\n| Task | Title |\n|---|---|\n| 1 | Count words |\n| 2 | Count lines |\n| 3 | Print totals |\n'
const OLD_PLAN = '# Implementation Plan: Old work\n\n## Status:\ncomplete (2026-10-01)\n\n## Task Breakdown\n\n| Task | Title |\n|---|---|\n| 5 | Old task |\n'
const finishedTask = (id: number, title: string, status: string, reqs: string[]): string =>
  `# Task ${String(id)}: ${title}\n\n## Status:\n${status}\n\n## Requirements\n${reqs.map(req => `- ${req}`).join('\n')}\n`
const CLOSED_TODAY = 'complete (commit abc1234, 2026-11-14)'
const ms = (iso: string): number => Date.parse(iso)

/** This run started at 15:00; an earlier run on the same repo started at 09:00 and closed task 8 at 11:00. */
const RUN_START = '2026-11-14T15:00:00.000Z'
const MORNING_START = '2026-11-14T09:00:00.000Z'
const PLAN_CLOSED = '2026-11-14T16:28:27.000Z'
const WORD_COUNT_PLAN = 'aidlc/plans/done/plan-word-count.md'
type TimedFile = [path: string, text: string, mtime: number | undefined]

/** Path, text and modification time (undefined: the fake clock, long before any run). */
function finishedFiles(): TimedFile[] {
  return [
    ['aidlc/aidlc.config.toml', CONFIG, undefined],
    ['docs/requirements/words.md', '# Requirements\n\n### REQ-001: Count the words of a file\n\n### REQ-002: An old requirement\n', undefined],
    ['aidlc/plans/done/plan-old.md', OLD_PLAN, ms('2026-10-01T12:00:00.000Z')],
    ['aidlc/tasks/done/task-5-old-task.md', finishedTask(5, 'Old task', 'complete (commit 0abc123, 2026-10-01)', ['REQ-002']), ms('2026-10-01T11:00:00.000Z')],
    ['aidlc/tasks/done/task-8-morning-fix.md', finishedTask(8, 'Morning fix', CLOSED_TODAY, ['REQ-001']), ms('2026-11-14T11:00:00.000Z')],
    ['aidlc/tasks/done/task-1-count-words.md', finishedTask(1, 'Count words', CLOSED_TODAY, ['REQ-001']), ms('2026-11-14T16:20:00.000Z')],
    ['aidlc/tasks/done/task-2-count-lines.md', finishedTask(2, 'Count lines', CLOSED_TODAY, ['REQ-001']), ms('2026-11-14T16:22:00.000Z')],
    ['aidlc/tasks/done/task-3-print-totals.md', finishedTask(3, 'Print totals', CLOSED_TODAY, ['REQ-001', 'REQ-001']), ms('2026-11-14T16:25:00.000Z')],
    ['aidlc/tasks/done/task-9-hotfix.md', finishedTask(9, 'Hotfix', CLOSED_TODAY, ['REQ-001']), ms('2026-11-14T16:26:00.000Z')],
    [WORD_COUNT_PLAN, FINISHED_PLAN, ms(PLAN_CLOSED)],
  ]
}

function finishedFs(files: TimedFile[] = finishedFiles()): MemoryWorkspaceFs {
  const fs = new MemoryWorkspaceFs()
  for (const [path, text, mtime] of files) fs.write(`${ROOT}/${path}`, text, mtime)
  return fs
}

const FINISHED_AT = '2026-11-14T16:30:00.000Z'
const finishedChecks = (): Partial<Record<GateKey, GateCheck>> => {
  const pass = (state: 'hard' | 'soft'): GateCheck => ({ status: 'PASS', state, findings: [], at: PLAN_CLOSED, head: 'abc1234' })
  return { planning: pass('hard'), implementation: pass('hard'), audit: pass('soft') }
}
const finishedHost = (overrides: Parameters<typeof host>[0] = {}): ReturnType<typeof host> =>
  host({ at: FINISHED_AT, today: '2026-11-14', runStartedAt: RUN_START, ...overrides })
const finishedBody = async (fs: MemoryWorkspaceFs, state: ReturnType<typeof host>, kit: KitInputs = { checks: finishedChecks() }): Promise<AidlcBody> =>
  (await new SnapshotBuilder({ root: ROOT, fs }).refresh(kit, state)).body
const citing = (body: AidlcBody): [string, number[]][] => body.requirements!.map(req => [req.id, req.tasks])
const taskIds = (body: AidlcBody): number[] => body.tasks!.map(task => task.id)

test('a finished run with its plan in plans/done: the plan 3/3, its tasks with passing gates, tasks closed in this run, every citing task', async () => {
  const body = await finishedBody(finishedFs(), finishedHost())
  assertValidBody(body)
  assert.equal(body.plan!.file, WORD_COUNT_PLAN)
  assert.equal(body.plan!.title, 'Word count')
  assert.deepEqual(body.plan!.progress, { complete: 3, members: 3 })
  assert.equal(body.plan!.next_milestone, null)
  // The plan tasks in plan order, then the standalone task closed since the run started. Task 8
  // (an earlier run closed it this morning, before this run started) and task 5 (the old plan)
  // are not listed but still counted.
  assert.deepEqual(taskIds(body), [1, 2, 3, 9])
  assert.equal(body.tasks!.every(task => task.status === 'complete'), true)
  assert.equal(body.tasks_omitted, 0)
  assert.equal(body.done_count, 6)
  // Per-task gates: a closed task shows the gates that passed.
  for (const task of body.tasks!) {
    const words = gateWord(task)
    assert.equal(words.implementation, 'pass', `task ${String(task.id)}`)
    assert.equal(words.planning, 'pass', `task ${String(task.id)}`)
    assert.equal(words.audit, 'pass', `task ${String(task.id)}`)
  }
  // Every task file cites, done ones and unlisted ones included: listed order first, then by id.
  assert.deepEqual(citing(body), [['REQ-001', [1, 2, 3, 9, 8]], ['REQ-002', [5]]])
})

test('a finished run: a done plan whose file kept an older time still belongs to the run through a task closed in it', async () => {
  // A move keeps the file time: the plan was written before this run, its tasks were closed in it.
  const files = finishedFiles().map(([path, text, mtime]): TimedFile =>
    [path, text, path === WORD_COUNT_PLAN ? ms('2026-11-14T10:00:00.000Z') : mtime])
  const body = await finishedBody(finishedFs(files), finishedHost())
  assert.equal(body.plan!.file, WORD_COUNT_PLAN)
  assert.deepEqual(taskIds(body), [1, 2, 3, 9])
  // The old plan has an old file and no task closed in this run: never chosen.
  const oldOnly = finishedFiles().filter(([path]) => path !== WORD_COUNT_PLAN)
  const old = await finishedBody(finishedFs(oldOnly), finishedHost())
  assert.equal(old.plan, null)
  assert.deepEqual(taskIds(old), [1, 2, 3, 9])
})

test('a new run on a workspace whose only plan is done: no plan, no closed tasks, done count unchanged', async () => {
  const files = finishedFiles().filter(([path]) => path !== 'aidlc/plans/done/plan-old.md')
  const newRun = { runStartedAt: '2026-11-14T18:00:00.000Z', at: '2026-11-14T18:05:00.000Z' }
  const body = await finishedBody(finishedFs(files), finishedHost(newRun))
  assertValidBody(body)
  assert.equal(body.plan, null)
  assert.deepEqual(body.tasks, [])
  assert.equal(body.tasks_omitted, 0)
  assert.equal(body.done_count, 6)
  // Requirements still name every task that cites them (none listed, so by id).
  assert.deepEqual(citing(body), [['REQ-001', [1, 2, 3, 8, 9]], ['REQ-002', [5]]])
  // An open task of the new run is listed alone.
  const fs = finishedFs(files)
  fs.write(`${ROOT}/aidlc/tasks/task-21-intake.md`, finishedTask(21, 'Intake', 'pending', []), ms('2026-11-14T18:02:00.000Z'))
  const withOpen = await finishedBody(fs, finishedHost(newRun))
  assert.equal(withOpen.plan, null)
  assert.deepEqual(withOpen.tasks!.map(task => [task.id, task.status]), [[21, 'pending']])
})

test('a finished workspace without a run start: no done plan and no standalone done task is listed', async () => {
  for (const value of [undefined, null, '', 'yesterday', 'not a time']) {
    const state = finishedHost()
    if (value === undefined) delete state.runStartedAt
    else state.runStartedAt = value
    const body = await finishedBody(finishedFs(), state)
    assertValidBody(body)
    assert.equal(body.plan, null, `runStartedAt ${String(value)}`)
    assert.deepEqual(body.tasks, [], `runStartedAt ${String(value)}`)
    assert.equal(body.done_count, 6)
    assert.deepEqual(citing(body), [['REQ-001', [1, 2, 3, 8, 9]], ['REQ-002', [5]]])
  }
})

test('a finished workspace: the run start time, not the day, decides which closed work belongs to the run', async () => {
  const ids = async (runStartedAt: string): Promise<number[]> => taskIds(await finishedBody(finishedFs(), finishedHost({ runStartedAt })))
  // The earlier run of the same day (started 09:00) closed task 8: listed for that run, not for this one.
  assert.deepEqual(await ids(MORNING_START), [1, 2, 3, 8, 9])
  assert.deepEqual(await ids(RUN_START), [1, 2, 3, 9])
  // An earlier time on another day reaches the old task 5 as well.
  assert.deepEqual(await ids('2026-09-30T00:00:00.000Z'), [1, 2, 3, 5, 8, 9])
  // A task closed at the very moment the run started belongs to it; one closed a millisecond before does not.
  assert.deepEqual(await ids('2026-11-14T16:26:00.000Z'), [1, 2, 3, 9])
  assert.deepEqual(await ids('2026-11-14T16:26:00.001Z'), [1, 2, 3])
  // The plan file written at the run start still belongs to it; a run started after it is a new run.
  assert.deepEqual(await ids(PLAN_CLOSED), [1, 2, 3])
  assert.deepEqual(await ids('2026-11-14T16:28:27.001Z'), [])
})

test('a done plan whose stale kit status still lists it as active shows the progress computed from the files', async () => {
  // The kit globs only plans/plan-*.md, so these values are left over from a status taken before the move.
  const status: KitStatus = {
    profile: 'standard', gates: {}, activeTasks: [], doneTaskCount: 6, trackerMissingRows: [],
    activePlans: [{ file: 'plan-word-count.md', members: 3, complete: 2, milestones: null }],
  }
  const resume: KitResume = {
    profile: 'standard', tasks: [], runs: [], uncommitted: null, next: { agent: [], human: [] },
    nextMilestone: { plan: 'plan-word-count.md', name: 'Wave 1', due: '2026-11-20', complete: 2, members: 3 },
  }
  const kit: KitInputs = { checks: finishedChecks(), status: { value: status, at: PLAN_CLOSED }, resume: { value: resume, at: PLAN_CLOSED } }
  const body = await finishedBody(finishedFs(), finishedHost(), kit)
  assertValidBody(body)
  assert.equal(body.plan!.file, WORD_COUNT_PLAN)
  assert.deepEqual(body.plan!.progress, { complete: 3, members: 3 })
  assert.equal(body.plan!.next_milestone, null)
  // The same kit values still win for an open plan of that name (the kit covers plans/plan-*.md).
  const open = finishedFiles().map(([path, text, mtime]): TimedFile =>
    (path === WORD_COUNT_PLAN ? ['aidlc/plans/plan-word-count.md', text.replace('complete (2026-11-14)', 'active'), mtime] : [path, text, mtime]))
  const openBody = await finishedBody(finishedFs(open), finishedHost(), kit)
  assert.equal(openBody.plan!.file, 'aidlc/plans/plan-word-count.md')
  assert.deepEqual(openBody.plan!.progress, { complete: 2, members: 3 })
  assert.deepEqual(openBody.plan!.next_milestone, { name: 'Wave 1', due: '2026-11-20' })
})

test('a finished workspace: an open plan still wins, and tasks closed in this run stay listed after its own', async () => {
  const fs = finishedFs()
  fs.write(`${ROOT}/aidlc/plans/plan-next.md`, '# Implementation Plan: Next\n\n## Status:\ndraft\n\n## Task Breakdown\n\n| Task | Title |\n|---|---|\n| 20 | Next step |\n')
  fs.write(`${ROOT}/aidlc/tasks/task-20-next-step.md`, finishedTask(20, 'Next step', 'pending', ['REQ-002']))
  fs.write(`${ROOT}/aidlc/tasks/task-21-loose.md`, finishedTask(21, 'Loose', 'pending', []))
  const body = await finishedBody(fs, finishedHost(), {})
  assertValidBody(body)
  assert.equal(body.plan!.file, 'aidlc/plans/plan-next.md')
  assert.deepEqual(taskIds(body), [20, 21, 1, 2, 3, 9])
  assert.deepEqual(body.requirements!.find(req => req.id === 'REQ-002')!.tasks, [20, 5])
})

test('a finished workspace: closing the plan mid-run keeps the plan and its tasks, now complete', async () => {
  const files = finishedFiles()
  const closing = (path: string): boolean => /^aidlc\/tasks\/done\/task-[123]-/u.test(path)
  const open = files.map(([path, text, mtime]): TimedFile => {
    if (closing(path)) return [path.replace('tasks/done/', 'tasks/'), text.replace(CLOSED_TODAY, 'in_progress (2026-11-14)'), ms('2026-11-14T15:30:00.000Z')]
    if (path === WORD_COUNT_PLAN) return ['aidlc/plans/plan-word-count.md', FINISHED_PLAN.replace('complete (2026-11-14)', 'active'), ms('2026-11-14T15:10:00.000Z')]
    return [path, text, mtime]
  })
  const fs = finishedFs(open)
  const builder = new SnapshotBuilder({ root: ROOT, fs })
  const first = (await builder.refresh({}, finishedHost())).body
  assert.equal(first.plan!.file, 'aidlc/plans/plan-word-count.md')
  assert.deepEqual(first.tasks!.map(task => [task.id, task.status]), [[1, 'in_progress'], [2, 'in_progress'], [3, 'in_progress'], [9, 'complete']])

  // The orchestrator closes the three tasks and files the plan under plans/done; every write is
  // newer than the run start.
  fs.advanceTo(ms('2026-11-14T16:28:00.000Z'))
  for (const [path, text] of files) {
    if (!closing(path)) continue
    fs.remove(`${ROOT}/${path.replace('tasks/done/', 'tasks/')}`)
    fs.write(`${ROOT}/${path}`, text)
  }
  fs.remove(`${ROOT}/aidlc/plans/plan-word-count.md`)
  fs.write(`${ROOT}/${WORD_COUNT_PLAN}`, FINISHED_PLAN)
  const result = await builder.refresh({ checks: finishedChecks() }, finishedHost({ at: '2026-11-14T16:31:00.000Z' }))
  assert.equal(result.changed, true)
  assert.equal(validatePatch(result.patch!).ok, true)
  assertValidBody(result.body)
  assert.notEqual(result.body.plan, null)
  assert.equal(result.body.plan!.file, WORD_COUNT_PLAN)
  assert.deepEqual(result.body.plan!.progress, { complete: 3, members: 3 })
  assert.deepEqual(result.body.tasks!.map(task => [task.id, task.status]), [[1, 'complete'], [2, 'complete'], [3, 'complete'], [9, 'complete']])
  assert.equal(result.body.tasks!.every(task => gateWord(task).implementation === 'pass'), true)
  assert.deepEqual(result.body.requirements!.find(req => req.id === 'REQ-001')!.tasks, [1, 2, 3, 9, 8])
})
