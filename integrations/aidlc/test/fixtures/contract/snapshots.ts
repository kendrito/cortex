/**
 * Contract fixtures: a general run in implementation, a C++ to Rust campaign, and one snapshot per
 * whole-pane state of the parity matrix (MASTER-PLAN C.2). Builders return fresh objects, so a test
 * may mutate what it gets. Data follows the approved mockup's scripted run (export v2 feature, the
 * seven-module geometry library); every builder's output validates against the contract.
 */

import { GATE_TABLE, UNIT_CHARS } from '../../../src/contract/index.js'
import type {
  AidlcLive, AidlcSnapshot, Approval, Campaign, CampaignModule, GateKey, GateStatus, NowCard, PaneInput, Requirement, Task,
  TaskGate, UnitEvidence, UnitState,
} from '../../../src/contract/index.js'

export const AT = '2026-11-13T14:02:00.000Z'
export const EARLIER = '2026-11-13T13:40:00.000Z'

const HARD: ReadonlySet<GateKey> = new Set(['intake', 'planning', 'implementation', 'integration', 'audit'])

/** Eight gates in lifecycle order; `status` overrides per key, everything else pending. */
export function gates(status: Partial<Record<GateKey, GateStatus>> = {}, extra: Partial<Record<GateKey, Partial<TaskGate>>> = {}): TaskGate[] {
  return GATE_TABLE.map(({ key, id }) => ({
    key, id, state: HARD.has(key) ? 'hard' : 'soft', status: status[key] ?? 'pending', top: null, findingCount: 0,
    source: 'derived', as_of: status[key] === undefined ? null : AT, attempt: 0, previous: [], ...extra[key],
  }))
}

/** The same status for all eight gates. */
export function every(status: GateStatus): Partial<Record<GateKey, GateStatus>> {
  const out: Partial<Record<GateKey, GateStatus>> = {}
  for (const gate of GATE_TABLE) out[gate.key] = status
  return out
}

const TASKS: [number, string, string[], number[], string, [string, number][]][] = [
  [41, 'Define export schema v2', ['REQ-001', 'REQ-002'], [], 'Wave 1', [['Column map from v1', 3], ['Decimal serializer', 2]]],
  [42, 'Streaming writer for CSV and Parquet', ['REQ-003', 'REQ-004'], [41], 'Wave 1', [['Row-group writer', 3], ['CSV and Parquet parity test', 2], ['Memory ceiling test', 1]]],
  [43, 'Resumable backfill job', ['REQ-005'], [], 'Wave 1', [['Cursor table migration', 2], ['Resume after crash', 3]]],
  [44, 'Rate-limit the export API', ['REQ-006'], [], 'Wave 2', [['Token bucket per account', 2], ['429 response contract', 2]]],
  [45, 'Audit log for downloads', ['REQ-007', 'REQ-008'], [42], 'Wave 2', [['audit_entries model', 2], ['Retention job', 2], ['Download hook', 1]]],
  [46, 'Rollout runbook and feature flag', ['REQ-009'], [42, 45], 'Wave 2', [['Flag wiring', 1], ['Runbook', 2]]],
]
const REQS: [string, string][] = [
  ['REQ-001', 'Export schema v2 keeps every v1 column, in the same order'],
  ['REQ-002', 'Amounts serialize as decimal strings, never as floats'],
  ['REQ-003', 'Exports above one million rows stream without loading into memory'],
  ['REQ-004', 'CSV and Parquet exports contain identical row sets'],
  ['REQ-005', 'A backfill resumes from the last committed cursor after a crash'],
  ['REQ-006', 'The export API allows 10 requests per minute per account'],
  ['REQ-007', 'Every export download writes an audit entry'],
  ['REQ-008', 'Audit entries are kept for 400 days'],
  ['REQ-009', 'Rollout is controlled by the invoice_export_v2 flag'],
]

/** One task of the export plan, pending with intake, design and planning passed. */
export function task(id: number, overrides: Partial<Task> = {}): Task {
  const fallback: (typeof TASKS)[number] = [id, `Extra task ${String(id)}`, ['REQ-001'], [46], 'Wave 3', [['Implementation', 2], ['Tests', 1]]]
  const [, title, requirements, depends, milestone, subs] = TASKS.find(entry => entry[0] === id) ?? fallback
  return {
    id, file: `aidlc/tasks/task-${String(id)}.md`, title, type: 'feature', scope: 'export', priority: 'P1', milestone,
    status: 'pending', since: null, commit: null, requirements, design_refs: ['docs/design/hld/export-pipeline.md'],
    depends_on: depends, deps_complete: depends.length === 0,
    subtasks: subs.map(([subTitle, total], i) => ({ id: `${String(id)}.${String(i + 1)}`, title: subTitle, done: 0, total })),
    acceptance: { done: 0, total: 3 }, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }),
    blocking: null, reviews: [], handoff: null, tracker: { row: true, ticked: false }, module: null, ...overrides,
  }
}

export function requirement(index: number, covered: Requirement['covered'] = 'not_run'): Requirement {
  const [id, title] = REQS[index]!
  const tasks = TASKS.filter(row => row[2].includes(id)).map(row => row[0])
  return { id, title, file: 'docs/requirements/export.md', tasks, covered }
}

function now(overrides: Partial<NowCard> = {}): NowCard {
  return {
    key: 'working:impl', kind: 'working', title: 'Implementation, 3 agents working',
    detail: 'Tasks 41, 42 and 43 are in progress. Each task closes only when its own gates pass.',
    ask: null, at: AT, refs: [], actions: [], stats: [], ...overrides,
  }
}

function base(): AidlcSnapshot {
  return {
    v: 1, rev: 12, at: AT,
    session: { id: 'session-1', active: true, mode: 'auto', campaign: null },
    workspace: { root: 'C:/work/invoices', name: 'invoices', installed: true },
    kit: { ok: true, version: '0.2.0', source: 'bundled', python: 'python 3.12.4', warning: null, as_of: AT },
    config: {
      profile: 'standard', mode: 'assisted', design_approval: 'record',
      gates: GATE_TABLE.map(({ key, id, label }) => ({ key, id, label, state: HARD.has(key) ? 'hard' : 'soft' })),
    },
    run: { id: 'run-1', kind: 'general', state: 'running', phase: 'implementation', started_at: EARLIER, ended_at: null, retries: 0 },
    now: now(),
    plan: {
      file: 'aidlc/plans/plan-export-v2.md', title: 'Export v2', status: 'in_progress', progress: { complete: 0, members: 6 },
      milestones: [
        { name: 'Wave 1', due: '2026-11-12', tasks: [41, 42, 43], complete: 0, members: 3, overdue: true },
        { name: 'Wave 2', due: '2026-11-20', tasks: [44, 45, 46], complete: 0, members: 3, overdue: false },
      ],
      next_milestone: { name: 'Wave 1', due: '2026-11-12' },
    },
    requirements: REQS.map((_, i) => requirement(i)),
    tasks: TASKS.map(row => task(row[0])),
    tasks_omitted: 0,
    done_count: 0,
    approvals: [],
    team: { live: [], history: [], edges: [], registry: [] },
    detect: null,
    campaign: null,
    health: {
      check: { result: 'passed', as_of: AT, head: '1f3a9c2', failing_hard: [], gates: { intake: 'PASS', design: 'WARN', planning: 'PASS' } },
      uncommitted: 0, tracker_drift: [], guards: { failOpen: 0, denied: 0, lastDenial: null }, stopHeld: null, errors: [], unavailable: {},
      activity: { events: 412, agents: 6, tokens: 182_400 },
    },
  }
}

/** A general run in implementation: wave 1 running, one failed gate being retried. */
export function generalSnapshot(): AidlcSnapshot {
  const snap = base()
  const tasks = snap.tasks!
  tasks[0] = task(41, {
    status: 'review', since: EARLIER, gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass', validation: 'running' }),
    subtasks: [{ id: '41.1', title: 'Column map from v1', done: 3, total: 3 }, { id: '41.2', title: 'Decimal serializer', done: 2, total: 2 }],
    acceptance: { done: 2, total: 3 },
  })
  tasks[1] = task(42, { status: 'in_progress', since: EARLIER, deps_complete: false })
  tasks[2] = task(43, {
    status: 'in_progress', since: EARLIER,
    gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'running' }, {
      implementation: {
        attempt: 2, source: 'check',
        previous: [{ status: 'fail', message: 'test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88', at: EARLIER, attempt: 1 }],
      },
    }),
  })
  snap.team = {
    live: [
      { agentId: 'd1', role: 'python-developer', display: 'Python developer', glyph: 'code', station: 'task:42', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: 't1', unit: null },
      { agentId: 'd2', role: 'database-developer', display: 'Database developer', glyph: 'data', station: 'task:43', gate: 'implementation', attempt: 2, retryOf: 'd2', handoffFrom: 'c1', unit: null },
      { agentId: 'r1', role: 'correctness-reviewer', display: 'Correctness reviewer', glyph: 'review', station: 'task:41', gate: 'validation', attempt: 1, retryOf: null, handoffFrom: null, unit: null },
    ],
    history: [
      { agentId: 'p1', role: 'planner', display: 'Planner', station: null, from: '2026-11-13T13:41:00.000Z', to: '2026-11-13T13:45:00.000Z', outcome: 'done', parent: 'root', retryOf: null },
      { agentId: 't1', role: 'test-author', display: 'Test author', station: 'task:42', from: '2026-11-13T13:50:00.000Z', to: '2026-11-13T13:54:00.000Z', outcome: 'done', parent: 'root', retryOf: null },
      { agentId: 'd2', role: 'database-developer', display: 'Database developer', station: 'task:43', from: '2026-11-13T13:50:00.000Z', to: '2026-11-13T13:56:00.000Z', outcome: 'failed', parent: 'root', retryOf: null },
      { agentId: 'd1', role: 'python-developer', display: 'Python developer', station: 'task:42', from: '2026-11-13T13:54:00.000Z', to: null, outcome: 'running', parent: 'root', retryOf: null },
      { agentId: 'd2', role: 'database-developer', display: 'Database developer', station: 'task:43', from: '2026-11-13T13:58:00.000Z', to: null, outcome: 'running', parent: 'root', retryOf: 'd2' },
      { agentId: 'r1', role: 'correctness-reviewer', display: 'Correctness reviewer', station: 'task:41', from: '2026-11-13T13:59:00.000Z', to: null, outcome: 'running', parent: 'root', retryOf: null },
    ],
    edges: [
      { from: 'root', to: 'p1', kind: 'spawned', at: '2026-11-13T13:41:00.000Z' },
      { from: 't1', to: 'd1', kind: 'handoff', at: '2026-11-13T13:54:00.000Z' },
      { from: 'c1', to: 'd2', kind: 'handoff', at: '2026-11-13T13:58:00.000Z' },
    ],
    registry: [
      { id: 'planner', name: 'Planner', role: 'planner' },
      { id: 'python-developer', name: 'Python developer', role: 'python-developer' },
      { id: 'database-developer', name: 'Database developer', role: 'database-developer' },
      { id: 'correctness-reviewer', name: 'Correctness reviewer', role: 'correctness-reviewer' },
    ],
  }
  snap.requirements![0]!.covered = 'passed'
  snap.requirements![1]!.covered = 'passed'
  snap.requirements![4]!.covered = 'failed'
  return snap
}

const MODULES: [string, number, string[]][] = [
  ['geom', 32, ['orient2d', 'cross', 'dot', 'bbox_union', 'seg_intersect']],
  ['index', 30, ['rtree_insert', 'rtree_query', 'rtree_split', 'kd_build', 'kd_nearest']],
  ['poly', 41, ['area', 'centroid', 'is_convex', 'winding', 'clip_ring']],
  ['mesh', 38, ['half_edge_split', 'flip_edge', 'collapse_edge', 'build_adjacency', 'face_normals']],
  ['io', 27, ['read_wkt', 'write_wkt', 'read_shp_legacy', 'write_geojson', 'mmap_reader']],
  ['simplify', 24, ['douglas_peucker_rec', 'visvalingam', 'topo_preserve', 'chaikin', 'snap_rounding']],
  ['cli', 22, ['parse_args', 'cmd_convert', 'cmd_simplify', 'cmd_index', 'cmd_stats']],
]

/** Unit states of a campaign about half way: leaves first, so earlier modules are further along. */
function unitStates(): UnitState[][] {
  return MODULES.map(([, total], m) => Array.from({ length: total }, (_, i): UnitState => {
    if (m < 2) return 'verified'
    if (m === 2) return i < 30 ? 'verified' : i === 30 ? 'failed' : i < 34 ? 'compiling' : 'queued'
    if (m === 3) return i < 2 ? 'equivalence' : i < 3 ? 'reviewing' : i < 4 ? 'captured' : 'queued'
    if (m === 5 && i === 0) return 'parked'
    return 'queued'
  }))
}

/** The C++ to Rust campaign of the mockup in its unit loop (214 units, 7 modules). */
export function campaignBlock(): Campaign {
  const states = unitStates()
  const flat = states.flat()
  const countOf = (list: UnitState[], ...wanted: UnitState[]) => list.filter(state => wanted.includes(state)).length
  const modules: CampaignModule[] = MODULES.map(([id], m) => {
    const list = states[m]!
    const counts: Partial<Record<UnitState, number>> = {}
    for (const state of list) counts[state] = (counts[state] ?? 0) + 1
    return {
      id, name: id, order: m, total: list.length, verified: countOf(list, 'verified', 'integrated'), parked: countOf(list, 'parked'),
      in_flight: countOf(list, 'captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed'), counts,
    }
  })
  return {
    id: 'camp-geo', stage: 'running', pair: { from: 'C++', to: 'Rust' }, files: 312, loc: { total: 48_210, verified: 21_440 }, eta_minutes: 95,
    totals: {
      queued: countOf(flat, 'queued'), captured: countOf(flat, 'captured'), in_progress: countOf(flat, 'translating', 'compiling', 'equivalence', 'reviewing'),
      verified: countOf(flat, 'verified'), integrated: countOf(flat, 'integrated'), parked: countOf(flat, 'parked'), failed: countOf(flat, 'failed'), stale: 0,
    },
    modules,
    units: flat.map(state => UNIT_CHARS[state]).join(''),
    unit_index: MODULES.map(([module, count]) => ({ module, count })),
    active: [
      { id: 'poly::clip_ring', index: 92, name: 'poly::clip_ring', module: 'poly', step: 'failed', state_by_step: ['pass', 'pass', 'fail', 'pending', 'pending'], agent: 'tr4', attempt: 2, round: null, pairs: 217, message: 'Not equivalent: input 217, expected -0.0, got 0.0' },
      { id: 'poly::winding_2', index: 93, name: 'poly::winding_2', module: 'poly', step: 'compiling', state_by_step: ['pass', 'running', 'pending', 'pending', 'pending'], agent: 'tr1', attempt: 1, round: 2, pairs: 140, message: null },
      { id: 'mesh::half_edge_split', index: 103, name: 'mesh::half_edge_split', module: 'mesh', step: 'equivalence', state_by_step: ['pass', 'pass', 'running', 'pending', 'pending'], agent: 'v1', attempt: 1, round: null, pairs: 320, message: null },
    ],
    parked: [{ id: 'simplify::douglas_peucker_rec', index: 168, name: 'simplify::douglas_peucker_rec', module: 'simplify', reason: 'Recursion depth differs on 3 inputs', bridge: 'FFI stub' }],
    evidence: {
      golden: { matched: 18_412, total: 18_415 }, mismatches: [{ unit: 'poly::clip_ring', summary: 'Input 217: expected -0.0, got 0.0' }],
      fuzz_seconds: 1_140, coverage_src: 68, tests_carried: 460, lint: { tool: 'clippy', warnings: 0 },
    },
    unsafe: { budget: 8, used: 2, justified: 2 },
    index_tier: { tier: 2, label: 'tree-sitter' },
    live_verified: false,
    as_of: AT,
  }
}

/**
 * The campaign block before the engine measured unsafe blocks and lint (`campaign.json`
 * `host.measured` both false): `unsafe.used` and `evidence.lint.warnings` are null, never 0, and
 * nothing is justified yet. The pane says "not measured yet" for both tiles.
 */
export function unmeasuredCampaignBlock(): Campaign {
  const block = campaignBlock()
  block.unsafe = { budget: block.unsafe.budget, used: null, justified: 0 }
  block.evidence.lint = { tool: block.evidence.lint.tool, warnings: null }
  return block
}

/** One unit's evidence record (`GET /api/aidlc/campaign/unit`): a failed unit whose lint and unsafe check ran. */
export function unitEvidence(): UnitEvidence {
  return {
    v: 1, id: 'poly::clip_ring', name: 'poly::clip_ring', module: 'poly', state: 'failed', level: 'tests-only',
    tests: { carried: 4, generated: 12, passed: 15, failed: 1 }, golden: { matched: 214, total: 217 }, coverage_src: 71, fuzz_seconds: 30,
    mismatches: [{ input: '217', expected: '-0.0', got: '0.0' }], compile_rounds: 2, lint_warnings: 0, unsafe: { blocks: 0, justified: 0 },
    attempts: 2, model: null, tokens: 5400, duration_ms: 81_000, source_hash: 'ab12', source_files: ['src/poly/clip.cpp'],
    target_files: ['rust/src/poly/clip.rs'], network: [], as_of: null,
  }
}

/**
 * A unit evidence record written before its figures were measured: the unit is still compiling, its
 * static check has not run (`unsafe` null) and no lint run covered its module yet (`lint_warnings`
 * null). The pane says "not measured yet" for both, never "clean" or "None".
 */
export function unmeasuredUnitEvidence(): UnitEvidence {
  return {
    ...unitEvidence(), id: 'poly::offset_ring', name: 'poly::offset_ring', state: 'compiling', level: 'static',
    tests: { carried: 0, generated: 0, passed: 0, failed: 0 }, golden: { matched: 0, total: 0 }, coverage_src: null, fuzz_seconds: 0,
    mismatches: [], compile_rounds: 1, lint_warnings: null, unsafe: null, attempts: 1, tokens: 1200, duration_ms: 9_000,
    source_files: ['src/poly/offset.cpp'], target_files: ['rust/src/poly/offset.rs'],
  }
}

/** A translation campaign snapshot: detection announced, design approved, units in flight. */
export function translationSnapshot(): AidlcSnapshot {
  const snap = base()
  snap.session.campaign = 'translation'
  snap.run = { id: 'run-camp', kind: 'translation', state: 'running', phase: 'implementation', started_at: EARLIER, ended_at: null, retries: 0 }
  snap.detect = {
    kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: 48_210, files: 312, score: 0.86,
    signals: [
      'You asked to port the code from one language to another.',
      'The request names a large size: about 48,000 lines.',
      'You asked for identical behaviour, which needs output checks.',
    ],
    reversible: true, at: EARLIER, stopped: false,
  }
  snap.campaign = campaignBlock()
  snap.tasks = MODULES.map(([module], m) => task(100 + m, {
    title: `Translate module ${module}`, module, requirements: [`REQ-10${String(m)}`], depends_on: m === 0 ? [] : [99 + m],
    deps_complete: m < 3, status: m < 2 ? 'complete' : m < 4 ? 'in_progress' : 'pending', milestone: m < 4 ? 'Wave 1' : 'Wave 2',
    subtasks: [], file: `aidlc/tasks/task-${String(100 + m)}.md`,
  }))
  snap.requirements = MODULES.map(([module], m) => ({
    id: `REQ-10${String(m)}`, title: `Module ${module} behaves like the original`, file: 'docs/requirements/translation.md', tasks: [100 + m], covered: m < 2 ? 'passed' : 'not_run',
  }))
  snap.plan = { ...snap.plan!, title: 'C++ to Rust', progress: { complete: 2, members: 7 }, milestones: [], next_milestone: null }
  snap.done_count = 2
  snap.now = now({ key: 'camp:running', title: 'Translating units, leaves first', detail: '92 of 214 units verified, 8 in flight, 1 parked behind an FFI bridge.' })
  snap.team = {
    live: [
      { agentId: 'tr1', role: 'translator', display: 'Translator', glyph: 'translate', station: 'module:poly', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: 'poly::winding_2' },
      { agentId: 'tr4', role: 'translator', display: 'Translator', glyph: 'translate', station: 'module:poly', gate: 'implementation', attempt: 2, retryOf: null, handoffFrom: 'v1', unit: 'poly::clip_ring' },
      { agentId: 'v1', role: 'verifier', display: 'Verifier', glyph: 'test', station: 'module:mesh', gate: 'validation', attempt: 1, retryOf: null, handoffFrom: null, unit: 'mesh::half_edge_split' },
    ],
    history: [], edges: [], registry: [{ id: 'translator', name: 'Translator', role: 'translator' }, { id: 'verifier', name: 'Verifier', role: 'verifier' }],
  }
  return snap
}

function approval(kind: Approval['kind'], overrides: Partial<Approval> = {}): Approval {
  return {
    id: `appr-${kind}`, nonce: 'n-0f3c9e', kind, task: null, gate: kind === 'design' ? 'design' : null, run: 'run-1', node: null,
    question: null, options: [], command: kind === 'design' ? 'aidlc review approve --gate design' : null, ...overrides,
  }
}

/** Snapshot-backed whole-pane states of the parity matrix (C.2). */
export const PANE_STATES = {
  off(): AidlcSnapshot {
    const snap = base()
    snap.session.active = false
    snap.run = null
    snap.now = null
    return snap
  },
  notSetUp(): AidlcSnapshot {
    const snap = base()
    snap.workspace.installed = false
    snap.config = null; snap.plan = null; snap.requirements = null; snap.tasks = null; snap.run = null
    snap.health.unavailable = { config: { code: 'not-installed', message: 'This workspace has no AIDLC files yet.' } }
    snap.approvals = [approval('setup', { gate: null, command: null })]
    snap.now = now({ key: 'setup', kind: 'approval', title: 'Set up AIDLC and continue', detail: 'About 250 lifecycle files are written into this workspace after you agree.', ask: 'Set up AIDLC in this workspace?', actions: [{ id: 'setup', label: 'Set up AIDLC and continue', primary: true, approval: 'appr-setup' }] })
    return snap
  },
  kitProblem(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.kit = { ok: false, version: null, source: 'bundled', python: null, warning: { code: 'python-missing', message: 'Python 3.11 or newer was not found.' }, as_of: EARLIER }
    snap.tasks = snap.tasks!.map(item => ({ ...item, gates: item.gates.map(gate => ({ ...gate, status: gate.status === 'pass' ? gate.status : 'unknown' })) }))
    snap.now = now({ key: 'kit:python-missing', kind: 'problem', title: 'Python 3.11 or newer was not found', detail: 'Gate checks and approvals are off until it is installed.', actions: [{ id: 'retry-kit', label: 'Retry', primary: true }, { id: 'show-kit', label: 'Show setup', primary: false }] })
    return snap
  },
  held(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.run = { ...snap.run!, state: 'held' }
    snap.health.stopHeld = 'Task 43 still has a failing hard gate; the orchestrator was asked to continue.'
    snap.now = now({ key: 'held:43', kind: 'held', title: 'Holding the run open on Task 43', detail: 'The orchestrator tried to stop with a failing hard gate. It was asked to continue.', actions: [{ id: 'show-task', label: 'Show task', primary: true }] })
    return snap
  },
  paused(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.run = { ...snap.run!, state: 'paused' }
    snap.now = now({ key: 'paused:limit', kind: 'paused', title: 'Round limit reached (512 rounds)', detail: 'The run stopped at its round limit. Nothing runs until you raise it.', actions: [{ id: 'raise-limit', label: 'Raise the limit and resume', primary: true }, { id: 'show-task', label: 'Show task', primary: false }] })
    return snap
  },
  approval(): AidlcSnapshot {
    const snap = base()
    snap.run = { ...snap.run!, state: 'waiting_human', phase: 'approval' }
    snap.tasks = null
    snap.health.unavailable = { tasks: { code: 'not-planned', message: 'Tasks are written after the design is approved.' } }
    snap.approvals = [approval('design')]
    snap.now = now({
      key: 'approval:design', kind: 'approval', title: 'The design is ready for your approval', ask: 'Approve the design?',
      detail: 'Planning starts once you approve. Read the three documents the planner wrote; nothing is built before your approval.',
      refs: [{ label: 'HLD', path: 'docs/design/hld/export-pipeline.md' }, { label: 'ADR-014', path: 'docs/architecture/ADR-014-parquet-row-groups.md' }],
      actions: [{ id: 'approve', label: 'Approve', primary: true, approval: 'appr-design' }, { id: 'request-changes', label: 'Request changes', primary: false, approval: 'appr-design' }],
    })
    return snap
  },
  question(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.run = { ...snap.run!, state: 'waiting_human' }
    snap.approvals = [approval('question', { question: 'Should exports above 5 million rows be split into several files?', options: ['Split into files', 'Keep one file'], task: 42 })]
    snap.now = now({ key: 'question:42', kind: 'question', title: 'The orchestrator has a question', detail: 'Should exports above 5 million rows be split into several files?', ask: 'Answer in the chat to continue.', actions: [{ id: 'answer', label: 'Answer in chat', primary: true, approval: 'appr-question' }] })
    return snap
  },
  finished(): AidlcSnapshot {
    const snap = base()
    snap.run = { ...snap.run!, state: 'finished', phase: 'audit', ended_at: AT }
    snap.tasks = snap.tasks!.map(item => ({ ...item, status: 'complete', gates: gates(every('pass')) }))
    snap.done_count = 6
    snap.plan = { ...snap.plan!, status: 'complete', progress: { complete: 6, members: 6 } }
    snap.now = now({ key: 'done', kind: 'done', title: 'AIDLC run complete', detail: 'All six tasks are closed and every hard gate passed.', actions: [{ id: 'open-summary', label: 'Open summary', primary: true }], stats: [{ label: 'Tasks', value: '6' }, { label: 'Agents', value: '14' }, { label: 'Time', value: '22 min' }] })
    return snap
  },
  stale(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.health.check = { ...snap.health.check, result: 'stale', as_of: EARLIER }
    snap.health.uncommitted = 3
    snap.health.tracker_drift = [44]
    return snap
  },
  campaignStopped(): AidlcSnapshot {
    const snap = translationSnapshot()
    snap.detect = { ...snap.detect!, stopped: true }
    snap.session.campaign = null
    snap.campaign = { ...snap.campaign!, stage: 'cancelled', active: [] }
    snap.run = { ...snap.run!, state: 'cancelled', ended_at: AT }
    snap.team = { ...snap.team, live: [] }
    snap.now = null
    return snap
  },
  continueAfterFailure(): AidlcSnapshot {
    const snap = generalSnapshot()
    snap.run = { ...snap.run!, state: 'paused' }
    snap.now = now({ key: 'paused:provider', kind: 'paused', title: 'The model provider failed three times', detail: 'Automatic retries gave up after 10 minutes. Continue when the provider is back.', actions: [{ id: 'continue', label: 'Continue', primary: true }, { id: 'show-error', label: 'Show error', primary: false }] })
    return snap
  },
} satisfies Record<string, () => AidlcSnapshot>

/** Client-only whole-pane states: the pane has no snapshot yet (loading) or the first fetch failed. */
export const CLIENT_STATES = ['loading', 'loadingFailed'] as const

/** A pane input around a snapshot (null for the loading states). */
export function paneInput(snapshot: AidlcSnapshot | null, fullscreen = false): PaneInput {
  return {
    snapshot, tree: null,
    session: { id: 'session-1', title: 'Export v2', running: snapshot?.run?.state === 'running', modelLabel: 'DeepSeek V4.1 Flash' },
    host: { fullscreen, visible: true, reducedMotion: false },
  }
}

/** A folded live state matching `generalSnapshot()`. */
export function liveState(): AidlcLive {
  const snap = generalSnapshot()
  return { v: 2, active: true, mode: 'auto', started: true, campaign: null, run: snap.run, detect: null, team: snap.team, rev: 12, pending: null, skipped: 0 }
}
