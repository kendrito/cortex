/**
 * The mockup's two scripted event streams, ported step for step (MASTER-PLAN C.1, C.4): the general
 * AIDLC run (`generalScript`) and the C++ to Rust translation campaign (`translationScript`), with the
 * campaign engine they drive (`buildCampaign`, `advanceCampaign`, `assignWorkers`, `campNow`).
 * Every step is `[seconds, fn]`; `fn` mutates the run and may return 'wait' (a human gate) or
 * 'skip-rest' (the unit loop drained). Texts, numbers and seeds are the mockup's own.
 */

import {
  act, addReq, addTask, completeTask, failA, finish, handoff, inFlightUnits, lastStamp, logE, moveAgent, mulberry, nf, now, orch,
  padTasks, plural, projGate, say, setPhase, spawn, stamp, tGate, tStatus, tSub, TASKDEF, verifiedN, working,
} from './mock.js'
import type { MockCampaign, MockRun, MockUnit, UnitStateName } from './mock.js'

export type StepResult = 'wait' | 'skip-rest' | undefined
export type Step = readonly [seconds: number, fn: (r: MockRun) => StepResult | void]
export type Script = Step[]

/**
 * The plain log line of the general run's design approval step under settings that need no sign-off (A.8b: design
 * approval Off and no Design sign-off, as Light; `MockRun.designSignoff` false). The step then neither opens an
 * approval nor waits. General run only: a translation campaign always asks for its design approval under every
 * setting (A.8b exception, B.4 network consent), as the real campaign host starts units only after a sealed review.
 */
export const DESIGN_NO_SIGNOFF = 'Design accepted, no sign-off needed under these settings'

/* ---------------------------------------------------------------- general AIDLC run */

export function generalScript(r0: MockRun): Script {
  const S: Script = []; const s = (d: number, fn: Step[1]) => { S.push([d, fn]) }
  const pad = r0.opts.tasksPad; const crowd = r0.opts.crowd
  s(1.2, r => { setPhase(r, 'Intake'); orch(r, 'running', 'Reading the request and the current export code'); now(r, 'Writing requirements from your request', 'The orchestrator is turning the request into numbered requirements before any design work.')
    say(r, r.designSignoff ? "I'll run this as an AIDLC project: requirements first, then a design for you to approve, then a planned set of tasks with gates."
      : "I'll run this as an AIDLC project: requirements first, then a design, then a planned set of tasks with gates.") })
  s(1.0, r => { addReq(r, 1); addReq(r, 2); addReq(r, 3); orch(r, 'running', 'Writing docs/requirements/export.md') })
  s(0.8, r => { addReq(r, 4); addReq(r, 5); addReq(r, 6) })
  s(0.8, r => { addReq(r, 7); addReq(r, 8); addReq(r, 9) })
  s(1.0, r => { projGate(r, 'G-REQ', 'running'); orch(r, 'running', 'Checking requirement intake') })
  s(1.1, r => { projGate(r, 'G-REQ', 'pass'); setPhase(r, 'Design'); spawn(r, 'p1', 'planner', null, 'Drafting HLD: streaming export pipeline'); orch(r, 'running', 'Waiting on the planner'); now(r, 'Drafting the design', 'The planner is writing the high-level design and one decision record for the export pipeline.') })
  s(1.4, r => { act(r, 'p1', 'Writing ADR-014: Parquet in row groups of 50k') })
  s(1.4, r => { act(r, 'p1', 'Linking design references to REQ-003 and REQ-004') })
  s(1.0, r => { finish(r, 'p1', 'Design drafted: 1 HLD, 1 LLD, 1 ADR'); projGate(r, 'G-DES', 'warn', 'LLD audit-log.md has no Status line yet. Soft gate, so this does not block.'); orch(r, 'running', r.designSignoff ? 'Preparing the design for your review' : 'Preparing the design') })
  s(0.6, r => {
    if (!r.designSignoff) {
      r.approved = true; orch(r, 'running', 'Starting the plan'); logE(r, DESIGN_NO_SIGNOFF, 'gate')
      say(r, 'The design is ready. These settings need no sign-off, so planning starts now.'); return
    }
    setPhase(r, 'Approval'); r.approval = { title: 'The design is ready for your approval', detail: 'Planning starts once you approve. Read the three documents the planner wrote; nothing is built before your approval.', refs: ['docs/design/hld/export-pipeline.md', 'docs/architecture/ADR-014-parquet-row-groups.md', 'docs/design/lld/audit-log.md'], cmd: 'aidlc review approve --gate design' }
    orch(r, 'waiting', 'Waiting for your design approval'); say(r, 'The design is ready. It is waiting for your approval in the AIDLC pane; nothing is built before that.'); logE(r, 'Design approval requested', 'you'); return 'wait' })
  s(1.0, r => { setPhase(r, 'Planning'); spawn(r, 'p2', 'planner', null, 'Splitting plan-export-v2 into tasks'); orch(r, 'running', 'Waiting on the planner'); now(r, 'Writing the plan', 'The planner is splitting the design into tasks with dependencies, waves and acceptance criteria.'); r.planIds = [41, 42, 43, 44, 45, 46].concat(pad > 6 ? Array.from({ length: pad - 6 }, (_, i) => 47 + i) : []) })
  for (const id of [41, 42, 43, 44, 45, 46]) s(0.6, r => { addTask(r, id); if (id === 46 && pad > 6) padTasks(r, pad); act(r, 'p2', `Writing task-${String(id)}: ${TASKDEF[id]!.title}`) })
  s(1.0, r => { projGate(r, 'G-PLN', 'running'); act(r, 'p2', 'Checking plan schema and task dependencies'); r.tasks.forEach(t => { t.gates['G-PLN'] = { status: 'running', at: stamp(r), previous: [] } }) })
  s(1.1, r => { projGate(r, 'G-PLN', 'pass'); r.tasks.forEach(t => { t.gates['G-PLN'] = { status: 'pass', at: stamp(r), previous: [] } }); finish(r, 'p2', `${String(r.tasks.length)} tasks in ${pad > 6 ? '3' : '2'} waves`); setPhase(r, 'Implementation'); orch(r, 'running', 'Dispatching wave 1: tasks 41, 43, 42')
    now(r, 'Starting wave 1', 'Three tasks start now: the schema, the backfill job and the streaming writer tests.')
    say(r, 'Six tasks, two waves. Wave 1 starts now with the schema, the backfill job and the streaming writer tests.') })
  s(0.9, r => { spawn(r, 'd1', 'python-developer', 41, 'Editing export/schema_v2.py'); tStatus(r, 41, 'in_progress') })
  s(0.8, r => { spawn(r, 'd2', 'database-developer', 43, 'Adding migration 0031_backfill_cursor'); tStatus(r, 43, 'in_progress') })
  s(0.8, r => { spawn(r, 't1', 'test-author', 42, 'Writing TEST-042-01: CSV and Parquet parity'); tStatus(r, 42, 'in_progress'); orch(r, 'running', '3 agents working'); now(r, 'Implementation, 3 agents working', 'Tasks 41, 42 and 43 are in progress. Each task closes only when its own gates pass.')
    if (crowd > 0) { const roles = ['tester', 'python-developer', 'test-author', 'database-developer', 'security-reviewer']; for (let i = 0; i < crowd; i++) spawn(r, 'x' + String(i), roles[i % roles.length]!, [41, 42, 43][i % 3]!, `Running test shard ${String(i + 1)} of ${String(crowd)}`); orch(r, 'running', '3 agents working'); now(r, `Implementation, ${String(3 + crowd)} agents working`, 'Tasks 41, 42 and 43 are in progress, with test shards running in parallel. Each task closes only when its own gates pass.') } })
  s(1.2, r => { act(r, 'd1', 'Running pytest tests/export -q'); tGate(r, 41, 'G-IMP', 'running'); act(r, 't1', 'Generating a 1.2M-row fixture'); tSub(r, 41, 2); tSub(r, 43, 1) })
  s(1.2, r => { finish(r, 't1', '2 parity tests written'); spawn(r, 'd3', 'python-developer', 42, 'Implementing StreamingWriter', 't1'); handoff(r, 't1', 'd3'); tSub(r, 42, 1) })
  s(1.2, r => { finish(r, 'd1', '12 passed in 3.1s'); tGate(r, 41, 'G-IMP', 'pass'); tSub(r, 41, 3); tStatus(r, 41, 'review'); spawn(r, 'r1', 'correctness-reviewer', 41, 'Reviewing diff: 4 files, 212 lines'); tGate(r, 41, 'G-VAL', 'running') })
  s(1.1, r => { act(r, 'd2', 'Writing backfill/resume.py'); tSub(r, 43, 1); act(r, 'd3', 'Writing row groups of 50k') })
  s(1.1, r => { act(r, 'd2', 'Running pytest tests/backfill'); tGate(r, 43, 'G-IMP', 'running'); tGate(r, 41, 'G-VAL', 'pass'); r.reqs[0]!.covered = 'passed'; r.reqs[1]!.covered = 'passed' })
  s(1.3, r => { failA(r, 'd2', '2 failed: test_cursor_resume, test_resume_after_crash'); tGate(r, 43, 'G-IMP', 'fail', 'test_cursor_resume: expected cursor 18400, got 18000. tests/backfill/test_cursor.py:88'); r.reqs[4]!.covered = 'failed'
    now(r, 'Classifying a failed test run on Task 43', 'Two resume tests failed. The failure classifier decides whether it is a real defect before the developer retries.')
    say(r, 'Task 43 failed two resume tests. The failure classifier is looking at them before I retry.'); orch(r, 'running', 'Routing the failure to the classifier') })
  s(0.9, r => { spawn(r, 'c1', 'failure-classifier', 43, 'Classifying 2 failures', 'd2'); handoff(r, 'd2', 'c1') })
  s(1.4, r => { act(r, 'c1', 'Cause: cursor saved before the batch commits'); act(r, 'r1', 'Checking decimal rounding against REQ-002') })
  s(1.1, r => { finish(r, 'c1', 'Real defect, not a flaky test'); spawn(r, 'd2', 'database-developer', 43, 'Retry: commit the batch, then save the cursor', 'c1'); handoff(r, 'c1', 'd2'); tGate(r, 43, 'G-IMP', 'running'); orch(r, 'running', '4 agents working')
    now(r, 'Retrying Task 43 after a failed migration', 'The classifier found a real defect: the cursor is saved before the batch commits. The developer is fixing it as attempt 2.') })
  s(1.2, r => { finish(r, 'r1', 'APPROVE, no findings'); tGate(r, 41, 'G-MRG', 'pass'); tGate(r, 41, 'G-DEP', 'skip'); completeTask(r, 41); act(r, 'd3', 'Running the memory ceiling test'); tGate(r, 42, 'G-IMP', 'running'); tSub(r, 42, 2) })
  s(1.2, r => { act(r, 'd2', 'Re-running tests/backfill (attempt 2)'); tGate(r, 43, 'G-IMP', 'running') })
  s(1.2, r => { now(r, 'Wave 1 is in review', 'Tasks 42 and 43 passed implementation. Reviewers check them before they close.'); finish(r, 'd2', '9 passed in 4.4s'); tGate(r, 43, 'G-IMP', 'pass'); r.reqs[4]!.covered = 'passed'; tStatus(r, 43, 'review'); tGate(r, 43, 'G-VAL', 'pass'); finish(r, 'd3', 'Peak memory 142 MB on 3M rows'); tGate(r, 42, 'G-IMP', 'pass'); tStatus(r, 42, 'review'); tGate(r, 42, 'G-VAL', 'running') })
  s(1.0, r => { orch(r, 'running', 'Dispatching wave 2: tasks 44, 45'); spawn(r, 'd4', 'python-developer', 44, 'Adding a token bucket to the export API'); tStatus(r, 44, 'in_progress'); say(r, 'Wave 1 is through implementation. Starting wave 2: rate limiting and the audit log.'); now(r, 'Starting wave 2', 'Rate limiting and the audit log start while wave 1 is reviewed.') })
  s(1.0, r => { spawn(r, 'd5', 'python-developer', 45, 'Writing the audit_entries model'); tStatus(r, 45, 'in_progress'); tGate(r, 42, 'G-VAL', 'pass'); r.reqs[2]!.covered = 'passed'; r.reqs[3]!.covered = 'passed' })
  s(1.1, r => { spawn(r, 'r2', 'correctness-reviewer', 42, 'Reviewing StreamingWriter'); spawn(r, 'r3', 'test-reviewer', 43, 'Checking test integrity on 2 changed tests'); orch(r, 'running', '4 agents working') })
  s(1.3, r => { act(r, 'd4', 'Writing the 429 response contract'); act(r, 'd5', 'Adding the 400-day retention job'); tSub(r, 44, 2); tSub(r, 45, 2); tGate(r, 44, 'G-IMP', 'running') })
  s(1.2, r => { finish(r, 'r2', 'APPROVE, 1 low finding'); tGate(r, 42, 'G-MRG', 'pass'); finish(r, 'r3', 'No weakened tests'); tGate(r, 43, 'G-MRG', 'pass') })
  s(1.0, r => { completeTask(r, 42); completeTask(r, 43); now(r, 'Wave 1 is complete', 'Tasks 41, 42 and 43 are closed. Wave 2 continues with rate limiting and the audit log.'); finish(r, 'd4', '8 passed'); tGate(r, 44, 'G-IMP', 'pass'); tSub(r, 44, 4); tStatus(r, 44, 'review'); tGate(r, 45, 'G-IMP', 'running') })
  s(1.1, r => { finish(r, 'd5', 'Model and job written'); tGate(r, 45, 'G-IMP', 'pass'); tGate(r, 45, 'G-VAL', 'warn', 'REQ-008 has static coverage only: the retention test is tagged but no result file was found. reports/rtm.md'); r.reqs[7]!.covered = 'static'; spawn(r, 's1', 'security-reviewer', 45, 'Checking retention job permissions'); tStatus(r, 45, 'review') })
  s(1.2, r => { tGate(r, 44, 'G-VAL', 'pass'); tGate(r, 44, 'G-MRG', 'pass'); tGate(r, 44, 'G-DEP', 'unknown'); completeTask(r, 44); act(r, 's1', 'Reading audit_entries access paths') })
  s(1.3, r => { finish(r, 's1', 'APPROVE, no findings'); tGate(r, 45, 'G-MRG', 'pass'); completeTask(r, 45); r.reqs[6]!.covered = 'passed' })
  s(1.0, r => { spawn(r, 'i1', 'integrator', 46, 'Wiring the invoice_export_v2 flag'); tStatus(r, 46, 'in_progress'); orch(r, 'running', 'Waiting on the integrator'); now(r, 'Wiring the rollout flag', 'The integrator is adding the invoice_export_v2 flag and the runbook, the last task in the plan.') })
  s(1.3, r => { act(r, 'i1', 'Writing docs/runbooks/export-v2.md'); tSub(r, 46, 2); tGate(r, 46, 'G-IMP', 'running') })
  s(1.1, r => { finish(r, 'i1', 'Runbook and flag ready'); tGate(r, 46, 'G-IMP', 'pass'); tGate(r, 46, 'G-VAL', 'pass'); r.reqs[8]!.covered = 'passed'; setPhase(r, 'Validation'); projGate(r, 'G-VAL', 'running'); orch(r, 'running', 'Regenerating the traceability matrix'); now(r, 'Validating the whole plan', 'Checking that every requirement traces to a passing test.') })
  s(1.2, r => { projGate(r, 'G-VAL', 'warn', '9 of 9 requirements traced; REQ-008 has static coverage only.'); setPhase(r, 'Integration'); projGate(r, 'G-MRG', 'running'); tGate(r, 46, 'G-MRG', 'running'); orch(r, 'running', 'Checking merge records') })
  s(1.1, r => { projGate(r, 'G-MRG', 'pass'); tGate(r, 46, 'G-MRG', 'pass'); setPhase(r, 'Deploy'); projGate(r, 'G-DEP', 'running'); tGate(r, 46, 'G-DEP', 'running'); orch(r, 'running', 'Checking deploy artifacts'); now(r, 'Checking deploy readiness', 'The runbook, the flag and the migration order are checked before the final audit.') })
  s(1.1, r => { projGate(r, 'G-DEP', 'pass'); tGate(r, 46, 'G-DEP', 'pass'); completeTask(r, 46); r.tasks.filter(t => t.status !== 'complete').forEach(t => { completeTask(r, t.id) }); setPhase(r, 'Audit'); projGate(r, 'G-AUD', 'running'); orch(r, 'running', 'Running the final audit') })
  s(1.3, r => { projGate(r, 'G-AUD', 'pass'); r.finished = true; orch(r, 'done', 'Run complete'); r.agents.forEach(a => { if (a.gone !== true) a.gone = true }); r.check = { result: 'passed', at: lastStamp(r) }
    say(r, 'All six tasks are closed and every hard gate passed. REQ-008 still needs a recorded test result; the export stays behind invoice_export_v2 until you turn it on.'); logE(r, 'Run complete, every hard gate passed', 'task') })
  return S
}

/* ---------------------------------------------------------------- translation campaign (C++ to Rust) */

export const MODULES: readonly (readonly [string, number, readonly string[]])[] = [
  ['geom', 32, ['orient2d', 'cross', 'dot', 'bbox_union', 'seg_intersect', 'point_on_seg', 'angle_between', 'lerp', 'snap_to_grid', 'normalize']],
  ['index', 30, ['rtree_insert', 'rtree_query', 'rtree_split', 'kd_build', 'kd_nearest', 'grid_bucket', 'morton_code', 'hilbert_key', 'bulk_load', 'prune']],
  ['poly', 41, ['area', 'centroid', 'is_convex', 'winding', 'contains_point', 'offset', 'clip_ring', 'union_rings', 'triangulate', 'hull']],
  ['mesh', 38, ['half_edge_split', 'flip_edge', 'collapse_edge', 'build_adjacency', 'face_normals', 'vertex_star', 'boundary_loops', 'weld', 'subdivide', 'validate']],
  ['io', 27, ['read_wkt', 'write_wkt', 'read_shp_legacy', 'write_geojson', 'read_geojson', 'parse_crs', 'encode_wkb', 'decode_wkb', 'mmap_reader', 'stream_tiles']],
  ['simplify', 24, ['douglas_peucker_rec', 'visvalingam', 'topo_preserve', 'chaikin', 'snap_rounding', 'collinear_merge', 'spike_remove', 'densify', 'smooth', 'decimate']],
  ['cli', 22, ['parse_args', 'cmd_convert', 'cmd_simplify', 'cmd_index', 'cmd_stats', 'print_table', 'load_config', 'progress_bar', 'exit_code', 'main']],
]
export const MOD_ORDER: readonly string[] = MODULES.map(m => m[0])

/** The seeded campaign of the mockup; `units` (the &units= demo) scales it, above 600 the wafer groups cells. */
export function buildCampaign(unitsParam: number): MockCampaign {
  const rnd = mulberry(7); const units: MockUnit[] = []; const modules: MockCampaign['modules'] = []
  const scale = unitsParam > 0 ? unitsParam / 214 : 1
  MODULES.forEach(([id, count0, names], mi) => {
    const count = Math.round(count0 * scale)
    modules.push({ id, order: mi, count })
    for (let k = 0; k < count; k++) {
      const base = names[k % names.length]!; const name = k < names.length ? base : base + '_' + String(Math.floor(k / names.length) + 1)
      units.push({ idx: units.length, mod: id, name: `${id}::${name}`, loc: Math.round(80 + rnd() * 290), state: 'queued', attempts: 0, round: 0, pairs: Math.round(60 + rnd() * 360), agent: null })
    }
  })
  { const want = Math.round(48210 * scale), have = units.reduce((a, u) => a + u.loc, 0); const last = units.at(-1); if (last !== undefined) last.loc += want - have }   // the inventory counted 48,210 lines
  return {
    pair: 'C++ to Rust', files: Math.round(312 * scale), symbols: 0, loc: units.reduce((a, u) => a + u.loc, 0), modules, units, stage: 'inventory', planned: false,
    golden: { matched: 0, total: 0 }, mismatches: 0, fuzzMin: 0, coverage: 0, unsafe: { used: 0, budget: 8 }, lint: 0, testsCarried: 0, rr: 0,
  }
}
export const FAIL_ONCE: ReadonlySet<string> = new Set(['poly::clip_ring'])
export const PARK: ReadonlySet<string> = new Set(['simplify::douglas_peucker_rec'])
export const UNSAFE: ReadonlySet<string> = new Set(['io::mmap_reader', 'index::morton_code'])
const NEXT: Partial<Record<UnitStateName, UnitStateName>> = { queued: 'captured', captured: 'translating', translating: 'compiling', compiling: 'equivalence', equivalence: 'reviewing', reviewing: 'verified', failed: 'translating' }
const rankOf = (u: MockUnit): number => MOD_ORDER.indexOf(u.mod) * 1000 + u.idx

export function advanceCampaign(r: MockRun): void {
  const c = r.campaign!; const U = c.units
  const moves: MockUnit[] = []
  for (const st of ['reviewing', 'equivalence', 'compiling', 'translating', 'failed', 'captured'] as const) {
    for (const u of U.filter(x => x.state === st).sort((a, b) => rankOf(a) - rankOf(b)).slice(0, 6)) moves.push(u)
  }
  for (const u of U.filter(x => x.state === 'queued').sort((a, b) => rankOf(a) - rankOf(b)).slice(0, 6)) moves.push(u)
  let checked = false
  for (const u of moves) {
    let nx = NEXT[u.state]!; if (u.state === 'equivalence' || u.state === 'reviewing') checked = true
    if (u.state === 'equivalence' && FAIL_ONCE.has(u.name) && r.failedOnce[u.name] === undefined) { r.failedOnce[u.name] = 1; nx = 'failed'; c.mismatches++; u.attempts++; u.msg = 'Not equivalent: input 217, expected -0.0, got 0.0'; logE(r, `${u.name}: 3 of ${String(u.pairs)} golden pairs differ`, 'gate') }
    else if (u.state === 'equivalence' && PARK.has(u.name)) { u.attempts++; if (u.attempts >= 3) { nx = 'parked'; u.msg = 'Recursion depth differs on 3 inputs'; logE(r, `${u.name} parked and bridged through FFI`, 'gate') } else { nx = 'failed'; u.msg = 'Not equivalent on 3 deep inputs, attempt ' + String(u.attempts) } }
    if (u.state === 'failed' && FAIL_ONCE.has(u.name)) { c.mismatches = Math.max(0, c.mismatches - 1); u.msg = null }
    if (nx === 'compiling') u.round = 1 + (u.idx % 3)
    if (nx === 'verified') { c.golden.matched += u.pairs; c.golden.total += u.pairs; if (UNSAFE.has(u.name)) c.unsafe.used++; c.testsCarried += Math.round(u.pairs / 40); u.msg = null }
    if (nx === 'failed') c.golden.total += 3
    u.state = nx
  }
  if (checked) r.check = { result: 'passed', at: lastStamp(r) }   // (r4) the kit's last check advances with the unit checks (11.11)
  const v = U.filter(u => u.state === 'verified' || u.state === 'integrated').length
  c.coverage = Math.round(46 + 38 * v / U.length); c.fuzzMin = Math.round(v * 0.21)
  assignWorkers(r)
}

/* (r3) workers follow the queue (spec 11.11): a worker whose stage has nothing left finishes and folds, so no agent is
   ever shown working on a unit that is already verified; if work for that stage comes back, a fresh worker starts.
   The capture agent works on the next queued unit, so a unit being captured counts as in flight. */
const WORKERS: readonly (readonly [string, string, number])[] = [['tr', 'translator', 3], ['v', 'verifier', 1], ['ta', 'test-author', 1], ['rv', 'reviewer', 1]]
function assignWorkers(r: MockRun): void {
  const c = r.campaign!; const U = c.units
  const pools: Record<string, MockUnit[]> = {
    tr: U.filter(u => u.state === 'translating' || u.state === 'compiling' || u.state === 'failed').sort((a, b) => rankOf(a) - rankOf(b)),
    v: U.filter(u => u.state === 'equivalence'), ta: U.filter(u => u.state === 'queued').sort((a, b) => rankOf(a) - rankOf(b)).slice(0, 1), rv: U.filter(u => u.state === 'reviewing'),
  }
  U.forEach(u => { u.agent = null })
  const taken = new Set<number>(); const seq = (r.workerSeq ??= {})
  const text = (pre: string, u: MockUnit): string => pre === 'tr'
    ? (u.state === 'compiling' ? `cargo check ${u.name}: repair round ${String(u.round)} of 6` : u.state === 'failed' ? `Retrying ${u.name} with the mismatch attached` : `Translating ${u.name}`)
    : pre === 'v' ? `Differential run ${u.name}: ${String(u.pairs)} pairs` : pre === 'ta' ? `Capturing golden I/O for ${u.name}` : `clippy and unsafe scan on ${u.name}`
  for (const [pre, role, cap] of WORKERS) {
    const pool = pools[pre]!
    const mine = r.agents.filter(a => a.gone !== true && a.status === 'running' && a.role === role)
    for (const a of mine) {
      const u = pool.find(x => x.mod === a.station && !taken.has(x.idx)) ?? pool.find(x => !taken.has(x.idx))
      if (u === undefined) { finish(r, a.id, pre === 'ta' ? 'No units left to capture' : 'No units waiting at this step'); continue }
      taken.add(u.idx); u.agent = a.id; if (u.mod !== a.station) moveAgent(r, a.id, u.mod); act(r, a.id, text(pre, u))
    }
    // work came back for a stage whose workers already finished (a retried unit): a new worker picks it up
    let running = r.agents.filter(a => a.gone !== true && a.status === 'running' && a.role === role).length
    for (const u of pool) {
      if (taken.has(u.idx) || running >= cap || r.workersOn !== true) continue
      const n = (seq[pre] = (seq[pre] ?? cap) + 1); const id = pre + String(n)
      spawn(r, id, role, u.mod, text(pre, u)); taken.add(u.idx); u.agent = id; running++
    }
  }
}

/** (r3) the campaign Now card and the orchestrator line come from the same lists as the bench and the header. */
export function campNow(r: MockRun): void {
  const c = r.campaign!; const v = verifiedN(c), pk = c.units.filter(u => u.state === 'parked').length, f = inFlightUnits(c).length, n = working(r).length
  const tail = `${nf(v)} of ${nf(c.units.length)} units verified, ${nf(f)} in flight${pk > 0 ? `, ${String(pk)} parked behind an FFI bridge` : ''}.`
  // (r3) the queue drained: the workers have folded, so the card stops saying "translating" (11.11)
  if (f === 0 && n === 0) { if (r.nowMsg.title !== 'Every unit is verified or parked') now(r, 'Every unit is verified or parked', `${nf(v)} of ${nf(c.units.length)} units verified${pk > 0 ? `, ${String(pk)} parked behind an FFI bridge` : ''}. Integration starts next.`); orch(r, 'running', 'Preparing integration'); return }
  if (c.mismatches > 0) now(r, 'Retrying a unit after an output mismatch', `poly::clip_ring gave 0.0 where the original gave -0.0 on one input. A translator is retrying it with the mismatch attached. ${nf(v)} of ${nf(c.units.length)} units verified.`)
  else if (r.nowMsg.title !== 'Translating units, leaves first') now(r, 'Translating units, leaves first', tail)
  else r.nowMsg.detail = tail
  orch(r, 'running', n > 0 ? `${plural(n, 'agent')} working` : 'Reviewing agent results')
}

export function translationScript(_r0: MockRun): Script {
  const S: Script = []; const s = (d: number, fn: Step[1]) => { S.push([d, fn]) }
  s(1.1, r => { r.campaign = buildCampaign(r.opts.units); r.detect = { pair: 'C++ to Rust', lines: r.campaign.loc, files: r.campaign.files, at: r.clock, signals: ['You asked to port the code from one language to another.', 'The request names a large size: about 48,000 lines.', 'You asked for identical behaviour, which needs output checks.'] }; r.detectOn = true
    setPhase(r, 'Intake'); orch(r, 'running', 'Classifying the request'); now(r, 'Reading the code base before planning the translation', 'A read-only inventory of symbols, the call graph and the existing tests. Nothing in your source changes.')
    say(r, `This looks like a translation campaign: C++ to Rust, ${r.campaign.loc.toLocaleString('en-US')} lines in ${nf(r.campaign.files)} files. I am starting a read-only inventory. Say "stop campaign" to run it as an ordinary task.`) })
  s(1.1, r => { spawn(r, 'ix', 'indexer', null, `Parsing ${nf(r.campaign!.files)} files with tree-sitter`); orch(r, 'running', 'Waiting on the indexer') })
  s(1.2, r => { r.campaign!.symbols = 4186; act(r, 'ix', 'Call graph: 4,186 symbols, 7 modules') })
  s(1.2, r => { act(r, 'ix', 'Found the gtest suite: 1,204 tests') })
  s(1.0, r => { finish(r, 'ix', 'Index ready: 4,186 symbols, 1,204 tests'); r.campaign!.stage = 'design'; projGate(r, 'G-REQ', 'pass'); setPhase(r, 'Design'); spawn(r, 'pl', 'planner', null, 'Writing the feature-mapping table'); orch(r, 'running', 'Waiting on the planner'); now(r, 'Designing the translation', 'The planner is writing the mapping rules, the module layout and the unsafe budget.') })
  s(1.3, r => { act(r, 'pl', 'ADR-021: exceptions map to Result<T, GeoError>') })
  s(1.3, r => { act(r, 'pl', 'Skeleton: 7 Rust modules with FFI forwarding stubs'); r.campaign!.planned = true })
  s(1.0, r => { finish(r, 'pl', `Skeleton compiles; ${nf(r.campaign!.units.length)} units planned`); projGate(r, 'G-DES', 'pass')
    // the campaign design approval opens and waits under every setting: it is the one ask before any build tool or
    // registry fetch (A.8b exception, B.4 network consent), whatever `designSignoff` says
    setPhase(r, 'Approval')
    r.approval = { title: 'The campaign design is ready for your approval', detail: 'Translation starts once you approve the mapping rules, the module layout, the exact-behaviour policy and an unsafe budget of 8 blocks.', refs: ['docs/architecture/ADR-021-error-mapping.md', 'docs/design/lld/libgeo-rust-layout.md', 'aidlc/translation/libgeo/mapping.md'], cmd: 'aidlc review approve --gate design' }
    orch(r, 'waiting', 'Waiting for your design approval'); logE(r, 'Campaign design approval requested', 'you'); return 'wait' })
  s(1.0, r => { r.detectOn = false; setPhase(r, 'Planning'); projGate(r, 'G-PLN', 'pass'); setPhase(r, 'Implementation'); r.campaign!.stage = 'running'; orch(r, 'running', 'Scheduling units, leaves first')
    now(r, 'Translating units, leaves first', 'Each unit is captured, translated, compiled, checked against the original and reviewed before it counts.')
    say(r, `${nf(r.campaign!.units.length)} units in ${String(r.campaign!.modules.length)} modules, leaves first. Each unit needs captured behaviour, a clean build, matching outputs and a review before it counts.`)
    spawn(r, 'ta1', 'test-author', 'geom', 'Capturing golden I/O for geom::orient2d'); r.workersOn = true; r.campaign!.units[0]!.agent = 'ta1' })
  s(0.9, r => { spawn(r, 'tr1', 'translator', 'geom', 'Translating geom::orient2d'); spawn(r, 'tr2', 'translator', 'geom', 'Translating geom::cross'); advanceCampaign(r); campNow(r) })
  s(0.9, r => { spawn(r, 'tr3', 'translator', 'index', 'Translating index::rtree_insert'); spawn(r, 'v1', 'verifier', 'geom', 'Differential run geom::orient2d'); advanceCampaign(r); campNow(r) })
  s(0.9, r => { spawn(r, 'rv1', 'reviewer', 'geom', 'clippy and unsafe scan on geom::orient2d'); advanceCampaign(r); campNow(r) })
  for (let i = 0; i < 60; i++) s(0.8, r => { advanceCampaign(r); campNow(r); const c = r.campaign!
    if (c.units.every(u => u.state === 'verified' || u.state === 'parked')) return 'skip-rest'; return undefined })
  s(1.0, r => { r.workersOn = false; r.agents.forEach(a => { if (a.gone !== true && a.status === 'running') finish(r, a.id, 'All units in this stage done') }); r.campaign!.stage = 'integrating'; setPhase(r, 'Validation'); projGate(r, 'G-VAL', 'running')
    spawn(r, 'in1', 'integrator', 'cli', 'Removing FFI stubs from 6 modules'); orch(r, 'running', 'Waiting on the integrator'); now(r, 'Integrating the verified units', 'The integrator removes the forwarding stubs and runs a whole-program differential check.') })
  s(1.3, r => { act(r, 'in1', 'Whole-program differential run: 2,400 inputs'); r.campaign!.units.filter(u => u.state === 'verified').slice(0, 120).forEach(u => { u.state = 'integrated' }) })
  s(1.3, r => { finish(r, 'in1', '2,400 of 2,400 outputs identical'); orch(r, 'running', 'Running the final audit'); now(r, 'Running the final audit', 'The units are integrated and all 2,400 whole-program outputs match. The audit checks the records next.'); r.campaign!.units.filter(u => u.state === 'verified').forEach(u => { u.state = 'integrated' }); projGate(r, 'G-VAL', 'pass'); setPhase(r, 'Integration'); projGate(r, 'G-MRG', 'pass'); setPhase(r, 'Deploy'); projGate(r, 'G-DEP', 'skip'); setPhase(r, 'Audit') })
  s(1.2, r => { projGate(r, 'G-AUD', 'pass'); r.campaign!.stage = 'done'; r.finished = true; orch(r, 'done', 'Campaign complete'); r.agents.forEach(a => { a.gone = true })
    say(r, `${nf(verifiedN(r.campaign!))} of ${nf(r.campaign!.units.length)} units are in Rust and verified. simplify::douglas_peucker_rec stays bridged to C++ through FFI with its reason recorded.`); logE(r, 'Campaign complete', 'task') })
  return S
}

/** The steps a "Request changes" note inserts at the current position (mockup `requestChanges`). */
export function requestChangesSteps(isT: boolean): Script {
  return [
    [1.2, r => { setPhase(r, 'Design'); spawn(r, 'p1r', 'planner', null, 'Revising the design from your note'); orch(r, 'running', 'Waiting on the planner'); now(r, 'Revising the design from your note', 'The planner is applying your note. You will be asked to approve again.') }],
    [1.5, r => { act(r, 'p1r', isT ? 'Adding the integer overflow rules to the mapping table' : 'Adding Status lines to audit-log.md') }],
    [1.0, r => { finish(r, 'p1r', 'Design revised'); setPhase(r, 'Approval'); r.approval = { title: 'The revised design is ready for your approval', detail: 'The planner revised the design from your note.', refs: isT ? ['aidlc/translation/libgeo/mapping.md'] : ['docs/design/lld/audit-log.md'], cmd: 'aidlc review approve --gate design' }; orch(r, 'waiting', 'Waiting for your design approval'); return 'wait' }],
  ]
}

/* ---------------------------------------------------------------- D.1 endurance tail (dev only, not in the mockup) */

/** The tail's own counters, kept on the Player for the life of the one run. */
export interface EnduranceTail { tick: number; seq: number }
/** Script seconds between tail ticks (at speed 60 a tick is 50 ms of real time). */
export const ENDURANCE_TICK_S = 3
/** Per tick: agents given new activity text, agents finished, agents spawned at most (the ramp after the script). */
const ENDURANCE_BATCH = { act: 40, finish: 10, spawnMax: 100, failEvery: 4 } as const
const TAIL_ROLES = ['tester', 'python-developer', 'test-author', 'database-developer', 'security-reviewer'] as const
const TAIL_TASKS = [41, 42, 43] as const

/**
 * One tick of the endurance tail (`endurance=1`, general run, MASTER-PLAN D.1): the same run object keeps
 * working for the whole probe. Agents that folded are dropped from the run with their segments and links
 * (the fixture's own memory stays bounded, so a heap that grows is the pane's); a batch of the live agents
 * gets new activity text; the oldest running ones finish (one in `failEvery` ticks fails instead), so the
 * linger fold removes them; replacements are spawned with new, ever-growing ids (`e1`, `e2`, ...) until
 * `target` agents are live again; one log entry per tick on top of the spawn and failure lines.
 * Returns the ids it dropped (the source forgets their throttle entries).
 */
export function enduranceTick(r: MockRun, tail: EnduranceTail, target: number): string[] {
  const n = ++tail.tick
  const dropped: string[] = []
  if (r.agents.some(a => a.gone === true)) {
    const gone = new Set<string>()
    r.agents = r.agents.filter(a => { if (a.gone !== true) return true; gone.add(a.id); dropped.push(a.id); return false })
    r.segs = r.segs.filter(s => !gone.has(s.a))
    r.links = r.links.filter(l => !gone.has(l.to))
    r.handoffs = r.handoffs.filter(h => !gone.has(h.to))
  }
  const running = r.agents.filter(a => a.status === 'running')
  const k = Math.min(ENDURANCE_BATCH.act, running.length)
  for (let i = 0; i < k; i++) { const a = running[(n * ENDURANCE_BATCH.act + i) % running.length]!; act(r, a.id, `Checking shard ${String(a.tokens % 97 + 1)}, pass ${String(n)}`) }
  const ending = running.slice(0, Math.min(ENDURANCE_BATCH.finish, Math.max(0, running.length - Math.floor(target / 2))))
  ending.forEach((a, i) => {
    if (i === 0 && n % ENDURANCE_BATCH.failEvery === 0) failA(r, a.id, '1 failed: test_shard_timeout')
    else finish(r, a.id, `${String(12 + (n + i) % 30)} passed`)
  })
  let liveN = 0; for (const a of r.agents) if (a.gone !== true) liveN++
  for (let s = 0; liveN < target && s < ENDURANCE_BATCH.spawnMax; s++, liveN++) {
    const id = tail.seq++
    spawn(r, `e${String(id + 1)}`, TAIL_ROLES[id % TAIL_ROLES.length]!, TAIL_TASKS[id % TAIL_TASKS.length]!, `Running test shard ${String(id + 1)}`)
  }
  logE(r, `Test shards checked, batch ${nf(n)}`)
  return dropped
}
