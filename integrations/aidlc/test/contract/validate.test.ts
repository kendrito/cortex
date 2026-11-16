import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CAPS, GATE_TABLE, INITIAL_LIVE, MAX_PROBLEMS, UNIT_CHARS, decodeUnits, gateIdOf, gateKeyOf, validateActivity, validateBody,
  validateCampaign, validateCampaignPatch, validateLive, validateNode, validatePaneInput, validatePatch, validateRequirementDetail,
  validateResponse, validateSetupPlan, validateSnapshot, validateTaskDetail, validateUnitEvidence,
} from '../../src/contract/index.js'
import type { AgentActivity, AgentNode, AidlcBody, AidlcSnapshot, SnapshotPatch, Validation } from '../../src/contract/index.js'
import {
  CLIENT_STATES, PANE_STATES, campaignBlock, generalSnapshot, liveState, paneInput, task, translationSnapshot, unitEvidence,
  unmeasuredCampaignBlock, unmeasuredUnitEvidence,
} from '../fixtures/contract/snapshots.js'

const problems = (result: Validation<unknown>): string[] => (result.ok ? [] : result.problems)
const ok = (result: Validation<unknown>, label: string): void => assert.deepEqual(problems(result), [], label)
const fails = (result: Validation<unknown>, pattern: RegExp): void => {
  assert.equal(result.ok, false, 'expected a validation failure')
  assert.ok(problems(result).some(line => pattern.test(line)), `no problem matched ${String(pattern)}: ${problems(result).join(' | ')}`)
}

/** Lets a test write a value outside the declared types. */
const loose = (value: unknown): any => value

function bodyOf(snapshot: AidlcSnapshot): AidlcBody {
  const { session: _session, run: _run, detect: _detect, team: _team, ...body } = snapshot
  return body
}

test('the general, translation and every whole-pane state fixture validate', () => {
  ok(validateSnapshot(generalSnapshot()), 'general')
  ok(validateSnapshot(translationSnapshot()), 'translation')
  ok(validateCampaign(campaignBlock()), 'campaign')
  for (const [name, build] of Object.entries(PANE_STATES)) {
    ok(validateSnapshot(build()), name)
    ok(validatePaneInput(paneInput(build(), true)), `${name} pane input`)
    ok(validateBody(bodyOf(build())), `${name} body`)
  }
  for (const name of CLIENT_STATES) ok(validatePaneInput(paneInput(null)), name)
  ok(validateLive(liveState()), 'live')
  ok(validateLive(INITIAL_LIVE), 'initial live')
})

test('the snapshot rejects unknown keys, wrong types and malformed times with a path', () => {
  fails(validateSnapshot({ ...generalSnapshot(), extra: 1 }), /^\$\.extra: is not part of the contract/)
  fails(validateSnapshot({ ...generalSnapshot(), rev: -1 }), /^\$\.rev: must be between/)
  fails(validateSnapshot({ ...generalSnapshot(), at: '2026-11-13 14:02' }), /^\$\.at: must be a UTC ISO/)
  const { health: _health, ...missing } = generalSnapshot()
  fails(validateSnapshot(missing), /^\$\.health: is required/)
  fails(validateSnapshot(null), /^\$: must be an object/)
  fails(validateSnapshot([]), /^\$: must be an object/)
})

test('inherited names never pass as contract keys', () => {
  fails(validateSnapshot({ ...generalSnapshot(), constructor: 1 }), /^\$\.constructor: is not part of the contract/)
  fails(validateSnapshot({ ...generalSnapshot(), toString: 'x' }), /^\$\.toString: is not part of the contract/)
  fails(validateSnapshot({ ...generalSnapshot(), hasOwnProperty: 1 }), /^\$\.hasOwnProperty: is not part of the contract/)
  const parsed: unknown = JSON.parse(JSON.stringify(generalSnapshot()).replace(/^\{/u, '{"__proto__":{"x":1},'))
  assert.ok(Object.keys(parsed as object).includes('__proto__'), 'JSON.parse keeps __proto__ as an own key')
  fails(validateSnapshot(parsed), /^\$\.__proto__: is not part of the contract/)
  // A required key must be the value's own key, not one it inherits.
  const { health, ...rest } = generalSnapshot()
  fails(validateSnapshot(Object.assign(Object.create({ health }) as object, rest)), /^\$\.health: is required/)
  ok(validateSnapshot(generalSnapshot()), 'the plain snapshot still validates')
})

test('tasks carry eight gates in lifecycle order with matching ids, unique ids and capped text', () => {
  const short = generalSnapshot()
  short.tasks![0]!.gates.pop()
  fails(validateSnapshot(short), /\$\.tasks\[0\]: gates must list all eight/)
  const swapped = generalSnapshot()
  const gates = swapped.tasks![1]!.gates
  ;[gates[0], gates[1]] = [gates[1]!, gates[0]!]
  fails(validateSnapshot(swapped), /\$\.tasks\[1\]: gates must list all eight/)
  const mismatch = generalSnapshot()
  mismatch.tasks![2]!.gates[3] = { ...mismatch.tasks![2]!.gates[3]!, id: 'G-VAL' }
  fails(validateSnapshot(mismatch), /\$\.tasks\[2\]\.gates\[3\]: key and id name different gates/)
  const twice = generalSnapshot()
  twice.tasks![1] = task(41)
  fails(validateSnapshot(twice), /\$\.tasks: ids must be unique/)
  const long = generalSnapshot()
  long.tasks![0]!.title = 'x'.repeat(CAPS.title + 1)
  fails(validateSnapshot(long), /\$\.tasks\[0\]\.title: must be at most 200/)
  const finding = generalSnapshot()
  finding.tasks![0]!.gates[4]!.top = { level: 'error', message: 'y'.repeat(CAPS.finding + 1), location: null }
  fails(validateSnapshot(finding), /top\.message: must be at most 400/)
})

test('size caps: 400 tasks, 300 history segments, 300 edges, 120-character activity', () => {
  const many = generalSnapshot()
  many.tasks = Array.from({ length: CAPS.tasks + 1 }, (_, i) => task(1000 + i))
  fails(validateSnapshot(many), /\$\.tasks: must have at most 400 items/)
  many.tasks = many.tasks.slice(0, CAPS.tasks)
  many.tasks_omitted = 1
  ok(validateSnapshot(many), '400 tasks with one omitted')
  const history = generalSnapshot()
  history.team.history = Array.from({ length: CAPS.history + 1 }, () => history.team.history[0]!)
  fails(validateSnapshot(history), /\$\.team\.history: must have at most 300/)
  const edges = generalSnapshot()
  edges.team.edges = Array.from({ length: CAPS.edges + 1 }, () => edges.team.edges[0]!)
  fails(validateSnapshot(edges), /\$\.team\.edges: must have at most 300/)
  const activity: AgentActivity = {
    v: 1, status: 'running', current: { tool: 'read', text: 'z'.repeat(CAPS.activity + 1), since: 1 }, steps: 1, toolCalls: 1,
    startedAt: 1, endedAt: null, lastError: null, recent: [],
  }
  fails(validateActivity(activity), /\$\.current\.text: must be at most 120/)
  activity.current!.text = 'Reading src/export.py'
  ok(validateActivity(activity), 'activity')
  activity.recent = Array.from({ length: CAPS.recent + 1 }, (_, at) => ({ text: 'x', at }))
  fails(validateActivity(activity), /\$\.recent: must have at most 12/)
})

test('the Now card, approvals, health and the campaign block follow the contract', () => {
  const action = generalSnapshot()
  action.now!.actions = loose([{ id: 'delete', label: 'Delete', primary: true }])
  fails(validateSnapshot(action), /\$\.now\.actions\[0\]\.id: must be one of/)
  const gate = generalSnapshot()
  gate.health.check.gates = loose({ intake: 'PASS', 'G-REQ': 'PASS' })
  fails(validateSnapshot(gate), /\$\.health\.check\.gates\.G-REQ: is not a known key/)
  const unavailable = generalSnapshot()
  unavailable.health.unavailable = { tasks: { code: '', message: 'x' } }
  fails(validateSnapshot(unavailable), /\$\.health\.unavailable\.tasks\.code: must not be empty/)
  const units = campaignBlock()
  units.units = `${units.units!.slice(1)}x`
  fails(validateCampaign(units), /\$\.units: must use only unit state characters/)
  const index = campaignBlock()
  index.unit_index[0]!.count += 1
  fails(validateCampaign(index), /unit_index counts must add up/)
  const steps = campaignBlock()
  steps.active[0]!.state_by_step = loose(['pass', 'pass', 'pass', 'pass'])
  fails(validateCampaign(steps), /state_by_step must have five steps/)
  const grouped = campaignBlock()
  grouped.units = null
  ok(validateCampaign(grouped), 'grouped campaign without a unit string')
  const score = translationSnapshot()
  score.detect!.score = Number.NaN
  fails(validateSnapshot(score), /\$\.detect\.score: must be a finite number/)
})

test('unsafe blocks and lint warnings are null until measured, never a made-up 0', () => {
  const before = unmeasuredCampaignBlock()
  assert.equal(before.unsafe.used, null)
  assert.equal(before.evidence.lint.warnings, null)
  ok(validateCampaign(before), 'unmeasured campaign')
  const snap = translationSnapshot()
  snap.campaign = unmeasuredCampaignBlock()
  ok(validateSnapshot(snap), 'unmeasured campaign in a snapshot')
  ok(validateCampaignPatch({ set: { unsafe: { budget: 8, used: null, justified: 0 }, evidence: unmeasuredCampaignBlock().evidence } }), 'unmeasured set patch')
  ok(validateCampaignPatch({ set: { unsafe: { budget: 8, used: 3, justified: 1 } } }), 'measured set patch')
  const negative = campaignBlock()
  negative.unsafe.used = -1
  fails(validateCampaign(negative), /\$\.unsafe\.used: /)
  const text = campaignBlock()
  text.evidence.lint = loose({ tool: 'clippy', warnings: '0' })
  fails(validateCampaign(text), /\$\.evidence\.lint\.warnings: /)
  const missing = campaignBlock()
  missing.unsafe = loose({ budget: 8, justified: 0 })
  fails(validateCampaign(missing), /\$\.unsafe\.used: /)
  const justified = campaignBlock()
  justified.unsafe = loose({ budget: 8, used: 0, justified: null })
  fails(validateCampaign(justified), /\$\.unsafe\.justified: /)
  fails(validateCampaignPatch(loose({ set: { evidence: { ...campaignBlock().evidence, lint: { tool: null, warnings: 1.5 } } } })), /lint\.warnings: /)
  // Optional figures the pane draws only when the block carries them: worst unit, units over the limit, repair round limit.
  ok(validateCampaign({ ...campaignBlock(), unsafe: { budget: 8, used: 9, justified: 2, worst: 9, over: 1 }, repair_rounds: 3 }), 'worst, over and repair rounds')
  ok(validateCampaign({ ...campaignBlock(), unsafe: { budget: 8, used: null, justified: 0, worst: null, over: null }, repair_rounds: null }), 'null worst, over and repair rounds')
  ok(validateCampaignPatch({ set: { unsafe: { budget: 8, used: 9, justified: 2, worst: 9, over: 1 }, repair_rounds: 3 } }), 'set patch with worst, over and repair rounds')
  fails(validateCampaign(loose({ ...campaignBlock(), unsafe: { budget: 8, used: 9, justified: 2, worst: -1 } })), /\$\.unsafe\.worst: /)
  fails(validateCampaign(loose({ ...campaignBlock(), unsafe: { budget: 8, used: 9, justified: 2, over: 1.5 } })), /\$\.unsafe\.over: /)
  fails(validateCampaign(loose({ ...campaignBlock(), repair_rounds: '3' })), /\$\.repair_rounds: /)
  fails(validateCampaignPatch(loose({ set: { repair_rounds: -1 } })), /repair_rounds: /)
})

test('a unit evidence record carries null lint and unsafe until they were measured for that unit', () => {
  const before = unmeasuredUnitEvidence()
  assert.equal(before.lint_warnings, null)
  assert.equal(before.unsafe, null)
  ok(validateUnitEvidence(before), 'unmeasured unit evidence')
  // A verified unit in a module that has not settled: unsafe measured, no lint run yet.
  ok(validateUnitEvidence({ ...unitEvidence(), state: 'verified', lint_warnings: null, unsafe: { blocks: 1, justified: 1 } }), 'unsafe measured, lint not run')
  ok(validateUnitEvidence({ ...unitEvidence(), lint_warnings: 3, unsafe: null }), 'lint measured, unsafe not checked')
  for (const nullCheck of ['ran', 'could-not-tell', 'skipped'] as const) ok(validateUnitEvidence({ ...unitEvidence(), null_check: nullCheck }), `null check ${nullCheck}`)
  fails(validateUnitEvidence(loose({ ...unitEvidence(), null_check: 'yes' })), /\$\.null_check: /)
  fails(validateUnitEvidence(loose({ ...unitEvidence(), null_check: null })), /\$\.null_check: /)
  const bad: [string, unknown, RegExp][] = [
    ['negative warnings', { ...unitEvidence(), lint_warnings: -1 }, /\$\.lint_warnings: /],
    ['warnings as text', { ...unitEvidence(), lint_warnings: '0' }, /\$\.lint_warnings: /],
    ['fractional warnings', { ...unitEvidence(), lint_warnings: 1.5 }, /\$\.lint_warnings: /],
    ['negative unsafe blocks', { ...unitEvidence(), unsafe: { blocks: -1, justified: 0 } }, /\$\.unsafe\.blocks: /],
    ['unsafe blocks as text', { ...unitEvidence(), unsafe: { blocks: '0', justified: 0 } }, /\$\.unsafe\.blocks: /],
    ['fractional justified', { ...unitEvidence(), unsafe: { blocks: 2, justified: 1.5 } }, /\$\.unsafe\.justified: /],
    ['null blocks inside unsafe', { ...unitEvidence(), unsafe: { blocks: null, justified: 0 } }, /\$\.unsafe\.blocks: /],
    ['unsafe as a number', { ...unitEvidence(), unsafe: 0 }, /\$\.unsafe: /],
  ]
  for (const [label, value, pattern] of bad) {
    assert.equal(validateUnitEvidence(value).ok, false, label)
    fails(validateUnitEvidence(value), pattern)
  }
  const { lint_warnings: _lint, ...noLint } = unitEvidence()
  fails(validateUnitEvidence(noLint), /\$\.lint_warnings: /)
  const { unsafe: _unsafe, ...noUnsafe } = unitEvidence()
  fails(validateUnitEvidence(noUnsafe), /\$\.unsafe: /)
})

test('patches advance by one revision and responses chain to their rev', () => {
  const patch: SnapshotPatch = { v: 1, rev: 13, base: 12, at: '2026-11-13T14:03:00.000Z', set: { done_count: 1 } }
  ok(validatePatch(patch), 'patch')
  fails(validatePatch({ ...patch, rev: 14 }), /rev must be base \+ 1/)
  fails(validatePatch({ ...patch, set: { session: {} } }), /\$\.set\.session: is not part of the contract/)
  fails(validatePatch({ ...patch, tasks: { order: [0] } }), /\$\.tasks\.order\[0\]: must be between 1/)
  const next = { ...patch, rev: 14, base: 13 }
  ok(validateResponse({ epoch: 'e1', rev: 14, full: null, patches: [patch, next] }), 'chained response')
  fails(validateResponse({ epoch: 'e1', rev: 14, full: null, patches: [next, patch] }), /patches must chain/)
  fails(validateResponse({ epoch: 'e1', rev: 15, full: null, patches: [patch, next] }), /the last patch must end at rev/)
  const body = bodyOf(generalSnapshot())
  ok(validateResponse({ epoch: 'e1', rev: 12, full: body, patches: [] }), 'full response')
  fails(validateResponse({ epoch: 'e1', rev: 13, full: body, patches: [] }), /full\.rev must equal rev/)
  fails(validateResponse({ epoch: '', rev: 12, full: body, patches: [] }), /\$\.epoch: must not be empty/)
  ok(validateCampaignPatch({ units: { length: 214, runs: [{ at: 0, n: 3, c: UNIT_CHARS.verified }] } }), 'unit runs')
  ok(validateCampaignPatch({ units: { full: null } }), 'grouped units')
  fails(validateCampaignPatch({ units: { length: 2, runs: [{ at: 1, n: 2, c: 'v' }] } }), /a run reaches past length/)
  fails(validateCampaignPatch({ units: { length: 2, runs: [{ at: 0, n: 1, c: 'x' }] } }), /\.c: must be one of/)
})

test('agent nodes, lazy route payloads and the setup preview validate', () => {
  const leaf: AgentNode = {
    id: 'd1', parentId: 'session-1', depth: 1, label: 'Python developer', status: 'running',
    activity: { tool: 'shell', text: 'Running pytest tests/export -q', since: 10 }, recent: [{ text: 'Editing export/schema_v2.py', at: 5 }],
    steps: 4, toolCalls: 3, tokens: 1200, model: 'deepseek-v4.1-flash-1017', startedAt: 1, endedAt: null, lastError: null,
    tag: generalSnapshot().team.live[0]!, children: [],
  }
  const root: AgentNode = { ...leaf, id: 'session-1', parentId: null, depth: 0, label: 'Orchestrator', tag: null, children: [leaf] }
  ok(validateNode(root), 'tree')
  fails(validateNode({ ...root, children: [{ ...leaf, status: 'busy' }] }), /\$\.children\[0\]\.status: must be one of/)
  ok(validateTaskDetail({
    v: 1, id: 43, task: task(43), findings: [{ level: 'error', message: 'test_cursor_resume failed', location: 'aidlc/tasks/task-43.md', gate: 'implementation' }],
    acceptance: [{ text: 'Resumes after a crash', done: false }], overview: 'Resume the backfill from the last committed cursor.', as_of: null,
  }), 'task detail')
  ok(validateRequirementDetail({
    v: 1, id: 'REQ-005', requirement: null, text: 'A backfill resumes from the last committed cursor after a crash.',
    tests: [{ id: 'TEST-043-01', file: 'tests/backfill/test_cursor.py', status: 'failed' }], as_of: null,
  }), 'requirement detail')
  ok(validateUnitEvidence(unitEvidence()), 'unit evidence')
  ok(validateSetupPlan({
    v: 1, kind: 'init', workspace: 'C:/work/invoices', profile: 'standard', mode: 'assisted', agent: 'generic', count: 2,
    files: [{ path: 'aidlc/aidlc.config.toml', action: 'create' }, { path: 'aidlc/core/gates.yml', action: 'create' }], notes: [],
  }), 'setup plan')
  fails(validateSetupPlan({ v: 1, kind: 'init', workspace: 'w', profile: 'p', mode: 'm', agent: 'other', count: 0, files: [], notes: [] }), /\$\.agent: must be one of "generic"/)
})

test('problems are capped and gate ids map to keys both ways', () => {
  // 30 tasks with two bad fields each: 60 problems, capped at MAX_PROBLEMS.
  const broken = generalSnapshot()
  broken.tasks = Array.from({ length: 30 }, (_, i) => ({ ...task(1000 + i), title: loose(7), file: loose(8) }))
  assert.equal(problems(validateSnapshot(broken)).length, MAX_PROBLEMS)
  // Below the cap every problem is reported.
  const few = generalSnapshot()
  for (let i = 0; i < 3; i++) few.tasks![i] = { ...few.tasks![i]!, title: loose(7) }
  assert.equal(problems(validateSnapshot(few)).length, 3)
  for (const { key, id } of GATE_TABLE) {
    assert.equal(gateKeyOf(id), key)
    assert.equal(gateKeyOf(key), key)
    assert.equal(gateIdOf(key), id)
  }
  assert.equal(gateKeyOf('G-XYZ'), undefined)
  assert.deepEqual(decodeUnits('qvpx'), ['queued', 'verified', 'parked', 'queued'])
})

/** Many keys that are not part of the contract: enough to fill the problem list on their own. */
const junk = (count: number): Record<string, number> => Object.fromEntries(Array.from({ length: count }, (_, i) => [`junk${String(i)}`, i]))
/** Validates a value whose problem list is already full before a later malformed field; it must not throw. */
const saturated = (validate: (value: unknown) => Validation<unknown>, value: unknown, name: string): void => {
  assert.doesNotThrow(() => validate(value), `${name}: threw`)
  const result = validate(value)
  assert.equal(result.ok, false, `${name}: expected a validation failure`)
  assert.equal(problems(result).length, MAX_PROBLEMS, name)
}

test('a full problem list skips the refine rules instead of running them on a malformed value', () => {
  // workspace (before tasks and requirements in the shape) fills the list: 3 missing keys, 25 unknown ones.
  const malformed: readonly (readonly [string, unknown])[] = [['[null]', [null]], ['5', 5], ['{}', {}]]
  for (const [name, list] of malformed) {
    saturated(validateSnapshot, loose({ ...generalSnapshot(), workspace: junk(25), tasks: list }), `snapshot tasks ${name}`)
    saturated(validateBody, loose({ ...bodyOf(generalSnapshot()), workspace: junk(25), tasks: list }), `body tasks ${name}`)
    saturated(validateBody, loose({ ...bodyOf(generalSnapshot()), workspace: junk(25), requirements: list }), `body requirements ${name}`)
  }
  // Campaign patch: set fills the list; units is then the run-length form with a bad length and runs.
  saturated(validateCampaignPatch, loose({ set: junk(25), units: { length: 'x', runs: 5 } }), 'campaign patch units')
  // Campaign block: pair fills the list; unit_index is then not an array.
  saturated(validateCampaign, loose({ ...campaignBlock(), pair: junk(25), unit_index: 5 }), 'campaign unit_index')
  // Response: full fills the list; patches is then not an array.
  saturated(validateResponse, loose({ epoch: 'e1', rev: 1, full: junk(25), patches: 5 }), 'response patches')
  // Below the cap the same malformed fields are reported, not skipped.
  fails(validateSnapshot(loose({ ...generalSnapshot(), tasks: 5 })), /\$\.tasks: must be an array/)
  fails(validateCampaignPatch(loose({ units: { length: 'x', runs: 5 } })), /\$\.units\.runs: must be an array/)
})
