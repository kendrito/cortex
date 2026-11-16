/**
 * The approved mockup's run model, ported for the scripted fake event source (MASTER-PLAN C.1, C.4).
 * Dev only: nothing in the product imports this folder except the dev bundle.
 *
 * The mockup keeps one mutable `run` object that its scripts change step by step; the pane is a pure
 * function of it. This module ports that object, its vocabulary and every mutator the scripts call,
 * with the same constants and formulas. Differences from the mockup are mechanical only:
 * - the mockup's globals (`state.tasksPad`, `state.crowd`, `state.units`, `state.speed`, `instant`,
 *   `wallNow()`, the event counter) live on the run (`r.opts`, `r.instant`, `r.wall`, `r.logSeq`);
 * - `announce()` is not ported here: live announcements are the pane's job (A03 announcement merging);
 * - nothing renders and nothing reads the DOM or a timer;
 * - events of one step get increasing times (`stamp`: the step's clock plus 1 ms per event, in the
 *   order the script makes them), as a real host stamps them; the mockup gives every event of a step
 *   the same `r.clock`, which only its own log (kept in call order) can show in order.
 * Translating the run into contract shapes is `to-contract.ts`.
 */

import type { GateId, GateStatus, TaskStatus } from '../../contract/index.js'

/** One simulated second of a script step is this many simulated milliseconds (mockup `SIM`). */
export const SIM = 24_000
/** The mockup's run start, 2026-11-12 14:02 in local time, so clocks read 14:02 on every machine. */
export const START = new Date(2026, 10, 12, 14, 2, 0).getTime()

export function mulberry(seed: number): () => number {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

export const plural = (n: number, w: string, p?: string): string => `${String(n)} ${n === 1 ? w : (p ?? w + 's')}`
/** Thousands separators for counts that can pass 999 (mockup `nf`). */
export const nf = (n: number): string => Number(n).toLocaleString('en-US')
export const fmtK = (n: number): string => n >= 10000 ? (n / 1000).toFixed(1).replace(/\.0$/u, '') + 'k' : n.toLocaleString('en-US')
export const fmtMin = (ms: number): string => { const m = Math.round(ms / 60000); return m < 60 ? `${String(m)} min` : `${String(Math.floor(m / 60))} h ${String(m % 60)} min` }
export const fmtClock = (ms: number): string => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') }
export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))

/* ---------------------------------------------------------------- vocabulary */

export interface MockGateDef { id: GateId; ab: string; name: string; hard: boolean }
export const GATES: readonly MockGateDef[] = [
  { id: 'G-REQ', ab: 'REQ', name: 'Intake', hard: true },
  { id: 'G-DES', ab: 'DES', name: 'Design', hard: false },
  { id: 'G-PLN', ab: 'PLN', name: 'Planning', hard: true },
  { id: 'G-IMP', ab: 'IMP', name: 'Implementation', hard: true },
  { id: 'G-VAL', ab: 'VAL', name: 'Validation', hard: false },
  { id: 'G-MRG', ab: 'MRG', name: 'Integration', hard: true },
  { id: 'G-DEP', ab: 'DEP', name: 'Deploy readiness', hard: false },
  { id: 'G-AUD', ab: 'AUD', name: 'Audit', hard: true },
]
export const gateDef = (id: GateId): MockGateDef => GATES.find(g => g.id === id) ?? GATES[0]!

export interface MockPhase { name: string; full?: string; gate: GateId | null; human?: boolean }
export const PHASES_ALL: readonly MockPhase[] = [
  { name: 'Intake', gate: 'G-REQ' }, { name: 'Design', gate: 'G-DES' }, { name: 'Approval', gate: null, human: true },
  { name: 'Planning', gate: 'G-PLN' }, { name: 'Implementation', gate: 'G-IMP' }, { name: 'Validation', gate: 'G-VAL' },
  { name: 'Integration', gate: 'G-MRG' }, { name: 'Deploy', full: 'Deploy readiness', gate: 'G-DEP' }, { name: 'Audit', gate: 'G-AUD' },
]
export const phases = (r: MockRun | null): MockPhase[] => PHASES_ALL.filter(p => p.human !== true || (r !== null && r.config.designApproval !== 'off'))
export const GWORD: Readonly<Record<GateStatus, string>> = {
  pending: 'Not yet', running: 'Checking', pass: 'Passed', warn: 'Passed with a warning', fail: 'Failed', waiting: 'Needs you', skip: 'Off in this profile', unknown: 'No result',
}

/** Role id to display name and glyph (mockup `ROLES`). */
export const ROLES: Readonly<Record<string, readonly [string, MockGlyph]>> = {
  'planner': ['Planner', 'plan'], 'test-author': ['Test author', 'test'], 'tester': ['Tester', 'test'],
  'python-developer': ['Python developer', 'code'], 'database-developer': ['Database developer', 'data'],
  'integrator': ['Integrator', 'integrate'], 'correctness-reviewer': ['Correctness reviewer', 'review'], 'security-reviewer': ['Security reviewer', 'security'],
  'test-reviewer': ['Test reviewer', 'review'], 'failure-classifier': ['Failure classifier', 'review'],
  'indexer': ['Indexer', 'data'], 'translator': ['Translator', 'translate'], 'verifier': ['Equivalence verifier', 'test'], 'reviewer': ['Idiom reviewer', 'review'],
}
export type MockGlyph = 'plan' | 'code' | 'data' | 'test' | 'review' | 'security' | 'translate' | 'integrate'
export const roleName = (role: string | undefined): string => role === undefined ? '' : (ROLES[role]?.[0] ?? role)
export const roleIcon = (role: string): MockGlyph => ROLES[role]?.[1] ?? 'code'

/* ---------------------------------------------------------------- content */

export const REQS: readonly (readonly [string, string])[] = [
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
export interface TaskDef { title: string; reqs: string[]; deps: number[]; ms: string; subs: [string, number][] }
export const TASKDEF: Readonly<Record<number, TaskDef>> = {
  41: { title: 'Define export schema v2', reqs: ['REQ-001', 'REQ-002'], deps: [], ms: 'Wave 1', subs: [['Column map from v1', 3], ['Decimal serializer', 2]] },
  42: { title: 'Streaming writer for CSV and Parquet', reqs: ['REQ-003', 'REQ-004'], deps: [41], ms: 'Wave 1', subs: [['Row-group writer', 3], ['CSV and Parquet parity test', 2], ['Memory ceiling test', 1]] },
  43: { title: 'Resumable backfill job', reqs: ['REQ-005'], deps: [], ms: 'Wave 1', subs: [['Cursor table migration', 2], ['Resume after crash', 3]] },
  44: { title: 'Rate-limit the export API', reqs: ['REQ-006'], deps: [], ms: 'Wave 2', subs: [['Token bucket per account', 2], ['429 response contract', 2]] },
  45: { title: 'Audit log for downloads', reqs: ['REQ-007', 'REQ-008'], deps: [42], ms: 'Wave 2', subs: [['audit_entries model', 2], ['Retention job', 2], ['Download hook', 1], ['Access policy', 1], ['Backfill old downloads', 1], ['Dashboard query', 1]] },
  46: { title: 'Rollout runbook and feature flag', reqs: ['REQ-009'], deps: [42, 45], ms: 'Wave 2', subs: [['Flag wiring', 1], ['Runbook', 2]] },
}
export const PAD_TITLES: readonly string[] = ['Export retry with backoff', 'Signed download links', 'Column-level redaction', 'Export history page', 'Per-account export quotas', 'Schema docs generator', 'Load test at 5M rows', 'Retire the v1 exporter']
/** Milestone due times; `label` is the mockup's own wording. */
export const MILESTONES: Readonly<Record<string, { due: number; label: string }>> = {
  'Wave 1': { due: new Date(2026, 10, 12, 14, 20).getTime(), label: 'Nov 12, 14:20' },
  'Wave 2': { due: new Date(2026, 10, 20, 17, 0).getTime(), label: 'Nov 20' },
  'Wave 3': { due: new Date(2026, 10, 27, 17, 0).getTime(), label: 'Nov 27' },
}
export const MODEL = 'deepseek-v4.1-flash-1017'

/* ---------------------------------------------------------------- run model */

export interface Options {
  tasksPad: number      // &tasks= (6 to 14)
  crowd: number         // &crowd= (0 to 40)
  units: number         // &units= (0 to 5000; 0 = the script's 214)
  speed: number         // &speed= (0.5 to 4)
  noRoute: boolean      // &noroute=1
  permission: boolean   // scn=permission (dev only): the question state is a tool permission request
}
export const DEFAULT_OPTIONS: Options = { tasksPad: 6, crowd: 0, units: 0, speed: 1, noRoute: false, permission: false }

export interface PreviousFail { status: 'fail'; message: string | undefined; at: number | undefined; attempt: number }
export interface MockGate { status: GateStatus; finding?: string | undefined; at?: number | undefined; previous?: PreviousFail[] | undefined; attempt?: number | undefined }
export interface MockSub { title: string; done: number; total: number }
export interface MockTask {
  id: number; title: string; reqs: string[]; deps: number[]; ms: string; status: TaskStatus; since: number | null
  subs: MockSub[]; finished: number; review: { verdict: string; at: number } | null; completedAt: number | null; commit?: string
  gates: Record<GateId, MockGate>; pausedWord?: string
}
export type AgentStatus = 'running' | 'done' | 'failed' | 'waiting' | 'paused'
export interface MockAgent {
  id: string; role: string; station: number | string | null; status: AgentStatus; activity: string
  attempt: number; startedAt: number; endedAt: number | null; tokens: number; from: string
  bornWall: number; stationWall: number; doneWall: number | null; history: { t: number; text: string }[]; model: string
  gone?: boolean; ripple?: boolean; handoffFrom?: { who: string; step: number }
  /** Folded and counted in its task's "n done" (`t.finished`); a fold that does not count leaves this unset. */
  counted?: boolean
}
export interface MockSeg { a: string; st: number | string | null; t0: number; t1: number | null; att: number; outcome?: 'moved' | 'done' | 'failed' }
export interface MockLink { from: string; to: string; at: number; kind: 'spawn' | 'handoff' }
export interface MockReq { id: string; title: string; covered: 'not_run' | 'passed' | 'failed' | 'static' }
export interface MockApproval { title: string; detail: string; refs: string[]; cmd: string }
export interface ChatMessage { who: 'orch' | 'you'; text: string; shown: number; at: number; queued?: boolean }
export interface LogEntry { id: number; t: number; text: string; kind: 'agent' | 'gate' | 'task' | 'you' }
export type UnitStateName = 'queued' | 'captured' | 'translating' | 'compiling' | 'equivalence' | 'reviewing' | 'verified' | 'integrated' | 'parked' | 'failed'
export interface MockUnit { idx: number; mod: string; name: string; loc: number; state: UnitStateName; attempts: number; round: number; pairs: number; agent: string | null; msg?: string | null }
export interface MockModule { id: string; order: number; count: number }
export interface MockCampaign {
  pair: string; files: number; symbols: number; loc: number; modules: MockModule[]; units: MockUnit[]
  stage: 'inventory' | 'design' | 'running' | 'integrating' | 'done'; planned: boolean
  golden: { matched: number; total: number }; mismatches: number; fuzzMin: number; coverage: number
  unsafe: { used: number; budget: number }; lint: number; testsCarried: number; rr: number
}
export interface MockDetect { pair: string; lines: number; files: number; signals: string[]; at: number }

export interface MockRun {
  kind: 'general' | 'translation'; step: number; clock: number; phase: number; approved: boolean
  /**
   * The general run's design approval waits for the person (saved settings with design approval not Off or a Design
   * sign-off, or none saved): `config.ts designSignoff`. A translation campaign always asks for its design approval,
   * whatever this says (A.8b exception, B.4 network consent).
   */
  designSignoff: boolean
  title: string; repo: string; profile: string; mode: string; config: { designApproval: 'off' | 'status' | 'record' }
  projGates: Record<GateId, MockGate>
  reqs: MockReq[]; tasks: MockTask[]; planIds: number[]; agents: MockAgent[]; segs: MockSeg[]; links: MockLink[]
  orch: { status: 'running' | 'waiting' | 'done' | 'paused'; activity: string }
  approval: MockApproval | null; nowMsg: { key: number; title: string; detail: string }
  chat: ChatMessage[]; log: LogEntry[]; handoffs: { from: string; to: string; step: number }[]; finished: boolean
  check: { result: string; at: number | null }; failedOnce: Record<string, number>
  campaign: MockCampaign | null; detect: MockDetect | null; detectOn: boolean; stopped: boolean; guards: number
  workersOn?: boolean; workerSeq?: Record<string, number>
  // whole-pane states set by the scenario starter
  kitDown?: { since: number; asOf: number }; paused?: { at: number; error: string }; held?: { task: number }
  question?: { title: string; detail: string } | null
  /** Dev only (no mockup counterpart): the open question is a tool permission request of an agent (requests/A11.md item 46). */
  permission?: { session: string; who: string; tool: string; summary: string } | null
  // ported globals
  opts: Options; instant: boolean; wall: number; logSeq: number; lastStepWall: number | null; nextD: number
  /** Agents spawned with a new id in this run (a retry keeps its id and is not counted); the endurance probe's distinct-agent count. */
  agentSeq: number
  /** `stamp`: the clock the step's event counter belongs to, and the events stamped at it so far. */
  stampAt: number; stampSeq: number
}

function gateMap(make: (g: MockGateDef) => MockGate): Record<GateId, MockGate> {
  return Object.fromEntries(GATES.map(g => [g.id, make(g)])) as Record<GateId, MockGate>
}

export function newRun(kind: 'general' | 'translation', opts: Options = DEFAULT_OPTIONS): MockRun {
  return {
    kind, step: 0, clock: START, phase: 0, approved: false, designSignoff: true,
    title: kind === 'translation' ? 'Port libgeo from C++ to Rust' : 'Streaming invoice export',
    repo: kind === 'translation' ? 'libgeo' : 'billing-service', profile: 'standard', mode: 'orchestrated',
    config: { designApproval: 'record' },
    projGates: gateMap(() => ({ status: 'pending' })),
    reqs: [], tasks: [], planIds: [], agents: [], segs: [], links: [], orch: { status: 'running', activity: 'Starting' },
    approval: null, nowMsg: { key: 0, title: '', detail: '' }, chat: [], log: [], handoffs: [], finished: false,
    check: { result: 'never', at: null }, failedOnce: {}, campaign: null, detect: null, detectOn: false, stopped: false, guards: 0,
    opts: { ...opts }, instant: false, wall: 0, logSeq: 0, lastStepWall: null, nextD: 1, agentSeq: 0, stampAt: -1, stampSeq: 0,
  }
}

/* ---------------------------------------------------------------- event times */

/** At most this many events of one step get their own millisecond; later ones share the last (never past the step's second). */
const STAMP_MAX = 999
/**
 * The time of the next event of the current step: the step's clock plus 1 ms per event so far, so
 * events of one step keep the order the script made them in (a host stamps each event when it
 * happens). Steps are at least 2.4 s apart and the clock sits on a multiple of 2.4 s, so a stamp
 * never reaches the next step or the next minute.
 */
export function stamp(r: MockRun): number {
  if (r.stampAt !== r.clock) { r.stampAt = r.clock; r.stampSeq = 0 }
  if (r.stampSeq < STAMP_MAX) r.stampSeq++
  return r.clock + r.stampSeq
}
/** The newest event time of the current step (the step's clock when nothing happened yet). */
export const lastStamp = (r: MockRun): number => r.stampAt === r.clock ? r.clock + r.stampSeq : r.clock

/* ---------------------------------------------------------------- mutators (same rules as the mockup) */

export function logE(r: MockRun, text: string, kind: LogEntry['kind'] = 'agent'): void {
  r.log.unshift({ id: ++r.logSeq, t: stamp(r), text, kind }); if (r.log.length > 60) r.log.length = 60
}
export function say(r: MockRun, text: string): void { r.chat.push({ who: 'orch', text, shown: r.instant ? text.length : 0, at: r.clock }) }
export function orch(r: MockRun, status: MockRun['orch']['status'], activity: string): void { r.orch.status = status; r.orch.activity = activity }
export const live = (r: MockRun): MockAgent[] => r.agents.filter(a => a.gone !== true)
export const working = (r: MockRun): MockAgent[] => r.agents.filter(a => a.gone !== true && a.status === 'running')
/** The orchestrator's activity line; it never waits on an agent that already finished (mockup `orchAct`, spec 11.11). */
export function orchAct(r: MockRun): string {
  const a = r.orch.activity
  if (/^\d+ agents working$/u.test(a)) { const n = working(r).length; return n > 0 ? `${plural(n, 'agent')} working` : 'Reviewing agent results' }
  const m = /^Waiting on the (.+)$/u.exec(a)
  if (m !== null) {
    const wanted = m[1]!.toLowerCase()
    const role = Object.keys(ROLES).find(k => ROLES[k]![0].toLowerCase() === wanted)
    if (role !== undefined && !r.agents.some(x => x.gone !== true && x.status === 'running' && x.role === role)) return 'Reviewing agent results'
  }
  return a
}
/** "passed with 1 warning" while a soft gate warned (mockup `checkWord`). */
export function checkWord(r: MockRun): string {
  const res = r.check.result; if (res !== 'passed') return res
  const w = GATES.filter(g => r.projGates[g.id].status === 'warn').length
  return w > 0 ? `passed with ${plural(w, 'warning')}` : 'passed'
}
export function now(r: MockRun, title: string, detail: string): void { r.nowMsg = { key: r.nowMsg.key + 1, title, detail } }
export function setPhase(r: MockRun, name: string): void {
  const P = phases(r); const i = P.findIndex(p => p.name === name)
  for (let k = 0; k < i; k++) { const g = P[k]!.gate; if (g !== null && (r.projGates[g].status === 'pending' || r.projGates[g].status === 'running')) r.projGates[g] = { status: 'pass', at: stamp(r) } }
  r.phase = i
}
export function projGate(r: MockRun, id: GateId, status: GateStatus, finding?: string): void {
  const at = stamp(r)
  r.projGates[id] = { status, finding, at }
  if (status === 'pass' || status === 'warn') r.check = { result: 'passed', at }
  if (status === 'running') r.check = { result: 'running', at }
  if (status === 'fail') r.check = { result: 'failed: ' + gateDef(id).name, at }
}
export function addReq(r: MockRun, i: number): void { const [id, title] = REQS[i - 1]!; r.reqs.push({ id, title, covered: 'not_run' }) }
export function addTask(r: MockRun, id: number, def?: TaskDef): void {
  const t = def ?? TASKDEF[id]!; const at = stamp(r)
  r.tasks.push({
    id, title: t.title, reqs: t.reqs, deps: t.deps, ms: t.ms, status: 'pending', since: null,
    subs: t.subs.map(([title, total]) => ({ title, done: 0, total })), finished: 0, review: null, completedAt: null,
    gates: gateMap(g => ({ status: g.id === 'G-REQ' || g.id === 'G-DES' ? 'pass' : 'pending', at, previous: [] })),
  })
}
/** Demo: &tasks=14 pads the plan with extra pending tasks (mockup `padTasks`). */
export function padTasks(r: MockRun, n: number): void {
  const extra = Math.max(0, n - 6)
  for (let i = 0; i < extra; i++) {
    const id = 47 + i; if (r.tasks.some(t => t.id === id)) continue
    addTask(r, id, { title: PAD_TITLES[i % PAD_TITLES.length]!, reqs: ['REQ-00' + String(1 + i % 9)], deps: [46], ms: 'Wave 3', subs: [['Implementation', 2], ['Tests', 1]] })
  }
}
export const task = (r: MockRun, id: number | string | null): MockTask | undefined => r.tasks.find(t => t.id === id)
export function tGate(r: MockRun, id: number, gid: GateId, status: GateStatus, finding?: string): void {
  const t = task(r, id); if (t === undefined) return
  const old = t.gates[gid]; const prev = old.previous ?? []
  if (old.status === 'fail' && status !== 'fail') prev.push({ status: 'fail', message: old.finding, at: old.at, attempt: prev.length + 1 })
  const at = stamp(r)
  t.gates[gid] = { status, finding, at, previous: prev, attempt: status === 'running' && prev.length > 0 ? prev.length + 1 : undefined }
  // (r2) a task gate result is a gate check too, so "Checked hh:mm" is never older than a gate row
  if (status === 'pass' || status === 'warn') r.check = { result: 'passed', at }
  else if (status === 'fail') r.check = { result: 'failed: ' + gateDef(gid).name, at }
  else if (status === 'running') r.check = { result: 'running', at }
  const name = gateDef(gid).name
  if (status !== 'pending') {
    logE(r, status === 'running'
      ? (prev.length > 0 ? `Task ${String(id)}: retrying ${name}, attempt ${String(prev.length + 1)}` : `Task ${String(id)}: checking ${name}`)
      : `Task ${String(id)}: ${name} ${GWORD[status].toLowerCase()}`, 'gate')
  }
}
export function tStatus(r: MockRun, id: number, status: TaskStatus): void { const t = task(r, id)!; t.status = status; if (status === 'in_progress' && t.since === null) t.since = r.clock }
export function tSub(r: MockRun, id: number, n: number): void {
  const t = task(r, id)!; let left = n
  for (const s of t.subs) { const add = Math.min(left, s.total - s.done); s.done += add; left -= add }
}
export function completeTask(r: MockRun, id: number): void {
  const t = task(r, id)!; const at = stamp(r)
  for (const g of GATES) { const gs = t.gates[g.id]; if (gs.status === 'pending' || gs.status === 'running') t.gates[g.id] = { status: 'pass', at, previous: gs.previous } }
  t.subs.forEach(s => { s.done = s.total }); t.status = 'complete'; t.completedAt = at; t.commit = (0x1f3a9c + id * 7919).toString(16).slice(0, 7)
  if (t.review === null) t.review = { verdict: 'Approved', at }
  for (const a of r.agents) if (a.station === id && a.gone !== true && a.status === 'running') finish(r, a.id, 'Done with the task')
  for (const a of r.agents) if (a.station === id && a.gone !== true && a.status !== 'running') { a.gone = true; a.counted = true; t.finished++ }
  for (const q of t.reqs) { const rq = r.reqs.find(x => x.id === q); if (rq !== undefined && rq.covered !== 'static') rq.covered = 'passed' }
  // (r4) honest close line: a gate that passed with a warning, was off or has no result is not "every gate passed"
  logE(r, Object.values(t.gates).every(g => g.status === 'pass') ? `Task ${String(id)} closed with every gate passed` : `Task ${String(id)} closed, every hard gate passed`, 'task')
}
export function openSeg(r: MockRun, id: string): MockSeg | null {
  for (let i = r.segs.length - 1; i >= 0; i--) { const s = r.segs[i]!; if (s.a === id && s.t1 === null) return s }
  return null
}
export function stationName(r: MockRun, s: number | string): string { return r.kind === 'translation' ? 'module ' + String(s) : 'Task ' + String(s) }
export const ag = (r: MockRun, id: string): MockAgent | undefined => r.agents.find(a => a.id === id)
export function spawn(r: MockRun, id: string, role: string, station: number | string | null, activity: string, from?: string): MockAgent {
  let a = ag(r, id); const at = stamp(r)
  if (a !== undefined) { // same logical agent, retried: keeps its id, seat and lane
    a.status = 'running'; a.attempt++; a.endedAt = null; a.doneWall = null; a.activity = activity; a.from = from ?? a.from; a.history.unshift({ t: at, text: activity })
    r.segs.push({ a: id, st: station, t0: at, t1: null, att: a.attempt }); logE(r, `${roleName(role)} started attempt ${String(a.attempt)}`)
    if (from !== undefined) r.links.push({ from, to: id, at, kind: 'handoff' })
    return a
  }
  // startedAt is the step's clock, as the mockup's (`startedAt: r.clock`): agents spawned in one step tie, and the
  // seat order breaks the tie by id (mockup assignSeats, A03 seats bySpawn); only the events are stamped 1 ms apart
  a = {
    id, role, station, status: 'running', activity, attempt: 1, startedAt: r.clock, endedAt: null, tokens: 0,
    from: from ?? 'orch', bornWall: r.wall, stationWall: r.wall, doneWall: null, history: [{ t: at, text: activity }], model: MODEL,
  }
  r.agents.push(a); r.agentSeq++; r.segs.push({ a: id, st: station, t0: at, t1: null, att: 1 })
  r.links.push({ from: from ?? 'orch', to: id, at, kind: from !== undefined ? 'handoff' : 'spawn' })
  logE(r, `${roleName(role)} started${station !== null ? ' on ' + stationName(r, station) : ''}`)
  return a
}
export function act(r: MockRun, id: string, text: string): void {
  const a = ag(r, id); if (a === undefined) return
  a.activity = text; a.history.unshift({ t: lastStamp(r), text }); if (a.history.length > 12) a.history.length = 12
}
export function moveAgent(r: MockRun, id: string, station: number | string): void {
  const a = ag(r, id); if (a === undefined || a.station === station) return
  const at = stamp(r)
  const s = openSeg(r, id); if (s !== null) { s.t1 = at; s.outcome = 'moved' }
  a.station = station; a.stationWall = r.wall; r.segs.push({ a: id, st: station, t0: at, t1: null, att: a.attempt })
}
export function finish(r: MockRun, id: string, text?: string): void {
  const a = ag(r, id); if (a === undefined || a.status === 'done') return
  const at = stamp(r)
  a.status = 'done'; a.endedAt = at; a.doneWall = r.wall; if (text !== undefined && text !== '') act(r, id, text)
  const s = openSeg(r, id); if (s !== null) { s.t1 = at; s.outcome = 'done' }
}
export function failA(r: MockRun, id: string, text: string): void {
  const a = ag(r, id)!
  const at = stamp(r)
  a.status = 'failed'; a.endedAt = at; a.doneWall = r.wall; act(r, id, text); a.ripple = true
  const s = openSeg(r, id); if (s !== null) { s.t1 = at; s.outcome = 'failed' }
  logE(r, `${roleName(a.role)} failed: ${text}`)
}
export function handoff(r: MockRun, from: string, to: string): void {
  r.handoffs.push({ from, to, step: r.step }); const b = ag(r, to); if (b !== undefined) b.handoffFrom = { who: roleName(ag(r, from)?.role), step: r.step }
  // the edge takes the handoff's own time (after the spawn it rewrites), so the handoff reads newer than the start
  const l = r.links.slice().reverse().find(x => x.to === to); if (l !== undefined) { l.kind = 'handoff'; l.from = from; l.at = stamp(r) }
  logE(r, `${roleName(ag(r, from)?.role)} handed off to ${roleName(ag(r, to)?.role)}`)
}
/** Finished agents linger, failed ones longer (mockup `LINGER`: product 20 s, the demo compresses time about 24x). */
export const lingerMs = (r: MockRun): number => 6000 / r.opts.speed
/**
 * The linger windows the harness hands the pane (`DevPaneProps.dev.linger`, the model's `PaneUi.lingerMs`
 * / `failedLingerMs`): non-finite, so the SOURCE folds. The mockup folds on wall time (`tickModel`:
 * `doneWall + 6000 / speed`, failed after `60000 / speed`) and keeps folding while its run clock stands
 * still (the boot pause after `at=`, an approval wait, a question, paused, held, kit, finished), which no
 * window on the scripted clock can express. So the pane never folds by time here: an agent the source
 * still holds in its tree lingers, and one the source dropped (the moment the mock sets `gone`, on the
 * source's fold timer) has folded; the newest history segment of a counted one makes it count in its
 * task's "n done" (`to-contract.ts`).
 */
export const DEMO_LINGER: { readonly doneMs: number; readonly failedMs: number } = { doneMs: Infinity, failedMs: Infinity }
export function tickModel(r: MockRun): void { // folding rules (wall clock)
  const w = r.wall
  for (const a of r.agents) {
    if (a.gone === true) continue
    if (a.status === 'done' && a.doneWall !== null && w - a.doneWall > lingerMs(r)) { a.gone = true; const t = r.kind === 'general' ? task(r, a.station) : undefined; if (t !== undefined) { t.finished++; a.counted = true } }
    if (a.status === 'failed' && a.doneWall !== null && w - a.doneWall > 60000 / r.opts.speed) a.gone = true
  }
}

/* ---------------------------------------------------------------- derived helpers the source and the contract mapping share */

export const verifiedN = (c: MockCampaign): number => c.units.filter(u => u.state === 'verified' || u.state === 'integrated').length
/** In flight = every unit in an active step plus the unit an agent is capturing (mockup `inFlightUnits`). */
export const ACTIVE_ST: readonly UnitStateName[] = ['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed']
export const inFlightUnits = (c: MockCampaign): MockUnit[] => c.units.filter(u => ACTIVE_ST.includes(u.state) || (u.state === 'queued' && u.agent !== null))
export function modStats(c: MockCampaign, mod: string): { total: number; verified: number; active: number; failed: number; parked: number; queued: number } {
  const us = c.units.filter(u => u.mod === mod); const k = (...s: UnitStateName[]) => us.filter(u => s.includes(u.state)).length
  return { total: us.length, verified: k('verified', 'integrated'), active: k('captured', 'translating', 'compiling', 'equivalence', 'reviewing'), failed: k('failed'), parked: k('parked'), queued: k('queued') }
}
export function counts(r: MockRun): { done: number; total: number } { return { done: r.tasks.filter(t => t.status === 'complete').length, total: r.tasks.length } }
/** Task status word and tone (mockup `statusWord`); used here only for the paused scenario's frozen words. */
export function statusWord(r: MockRun, t: MockTask): [string, string] {
  if (t.status === 'complete') return ['Complete', 'ok']
  if (r.paused !== undefined && t.pausedWord !== undefined) return [t.pausedWord, 'ink2']
  if (Object.values(t.gates).some(g => g.status === 'waiting') || (r.held !== undefined && r.held.task === t.id)) return ['Waiting for you', 'wait']
  const retry = r.agents.find(a => a.station === t.id && a.gone !== true && a.status === 'running' && a.attempt > 1)
  if (retry !== undefined) return [`Retrying, attempt ${String(retry.attempt)}`, 'run']
  const chk = GATES.find(g => t.gates[g.id].status === 'running'); if (chk !== undefined) return [`Checking ${chk.name}`, 'run']
  const f = GATES.find(g => t.gates[g.id].status === 'fail' && g.hard); if (f !== undefined) return [`Failed at ${f.name}`, 'bad']
  if (t.status === 'review') return ['In review', 'run']
  if (t.status === 'in_progress') return ['In progress', 'run']
  const depsDone = t.deps.every(d => task(r, d)?.status === 'complete')
  return depsDone ? ['Ready', 'idle'] : ['Up next', 'idle']
}
/** The newest gate result anywhere (mockup `newestResult`). */
export function newestResult(r: MockRun): number {
  let t = 0
  for (const g of Object.values(r.projGates)) if (g.status !== 'pending' && g.at !== undefined) t = Math.max(t, g.at)
  for (const k of r.tasks) for (const g of Object.values(k.gates)) if (g.status !== 'pending' && g.at !== undefined) t = Math.max(t, g.at)
  return t > 0 ? t : r.clock
}
