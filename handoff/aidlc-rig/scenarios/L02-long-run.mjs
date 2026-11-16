// L2 (MASTER-PLAN F.2, D.2): long run. A plain (AIDLC off) baseline session first, then a plan of 6 to 8 tasks left
// alone for 60 to 90 minutes. One forced provider error is self-healed; a second one held past the backoff ends in
// the paused card whose "Continue" works. Budgets of D.2 are recorded with numbers; the host's are read from the
// counters of GET /api/aidlc/state (r.health), sampled once a minute.
// Light raises no design approval card (A.8b: no sign-off anywhere), so the repo is set up with a person's design
// sign-off held on the setup card (common.mjs setUpWithDesignSignoff; requests/A23.md item 9, variant (b)): "stops only
// at human gates" and "zero tokens while blocked" need one. The run then waits for the card or for implementation to
// start (L2_APPROVAL_MINUTES, default 20); without a card the approval steps are pending, never failed.
// Length: at most 120 minutes in total, baseline included (L2_TOTAL_MINUTES; the first run took 180 and blocked a
// lane for three hours). `l2Budget` splits it: L2_MINUTES (default 60) for the AIDLC run, L2_BASELINE_MINUTES (default
// 50) for the baseline, and what is left (10) for the two server starts, the setup and the end readings; when the
// three do not fit the total, the baseline is shortened first, then the run. Every wait inside the run is cut to the
// time left before the total (`left`), the baseline's last turn is stopped when its window ends (a turn cut by the
// window is not "ended early"), and scenarios/run.mjs stops the run at meta.maxMinutes whatever happens.
// The busiest window (F.2 L8 "plus L2's busiest window", D.1): the first minute of the left-alone part in which two
// or more agents are live gets the pane's movement probe (20 s, docked), the long tasks of the page over the same
// 20 s, the C.2 probes and a picture (`busiestWindow`). A run in which two agents were never live at once leaves
// those checks pending, with the most seen.
// Compaction: the profile model's window is large (1,048,576 tokens), so a 60-minute run may never compact on its own.
// When the root log has no compaction since the approval reading by half of L2_MINUTES, the rig runs the harness's
// manual `/compact` in the run session (command-compact) and notes it; "the loop keeps going across compaction" is then
// checked (the host's compaction re-injection count, `counters.extra.reminderCompactions`, advanced across it; a root
// model request and progress after the last one), PENDING with the reason when no compaction could be made, never
// passed silently (`loopAcrossCompaction`). Compactions are the root log's `compaction/end` records (the host
// re-injects on compaction/end; `compactionTimes`).
// Human gates: one row a minute (model requests of the run's whole tree from the logs, a progress figure from the
// snapshot, the Now kind); ten minutes or more without a model request anywhere in the run (the root or any of its
// child agents, whose work the root waits on) and without progress while the Now card is not approval, question or
// done FAILS "stopped outside a human gate" (`stoppedStretches`, `treeRequestTimes`). The series is saved with the
// report (tree and root-only counts).
// The plain baseline (D.2 prompt cache row): `/aidlc off` through the trigger menu, the same kind of plan, then a queue
// of concrete follow-up tasks of the same kind (`BASELINE_FOLLOWUPS`, "add feature N with tests") until
// L2_BASELINE_MINUTES are used; a question card the model raises is answered with the next task (common.mjs prompt).
// The baseline must be plain: after its first turn (fail fast, the run stops) and again at its end, its log must hold no
// `plugin:aidlc/activate` on:true, no aidlc_* tool-addition, no "# AIDLC lifecycle" system section and no aidlc_* call
// (`plainBaselineFacts`). Until A10/A11 keep a session that the person turned off from being auto-activated, the lane
// runs the baseline with `autoStart: 'off'` (L2_BASELINE_AUTOSTART=keep runs it on the lane default) and restarts the
// server with the lane default before the AIDLC run; the restart also ends anything the baseline session still had
// going. `baseline-usage.json` is saved in every case, also when the baseline ended early.
import { answerQuestion, contextRows, openQuestion, paneState, selectSession, sessionId, sleep, slashCommand, stopButton, until, waitIdle } from '../lib/app.mjs'
import { PANE } from '../lib/probes.mjs'
import {
  AIDLC_LOG_CHECK, AIDLC_RECORD_CHECK, FETCH_CHECK, KIT_RATE_CHECK, PATCH_CHECK, activate, aidlcLogVerdicts, aidlcLogWeight, bodyFetchVerdicts, click, jumpProbe, kitRateVerdict, kitSample, longTasks, needPaneClient,
  openWorkspaceSession, paneOffers, probeNow, prompt, recordVerdicts, turnOpen, turnRecords,
  agentRecords, contextRowsOf, rejectToolApproval, runningAgents, settledPaneScreen, setUpWithDesignSignoff, showPane, toolApprovalFn, transcript, waitPane,
} from './common.mjs'

/** Run the plain baseline with the lane autoStart off (until A10/A11 fix auto-activation after `/aidlc off`). */
export const BASE_AUTOSTART_OFF = process.env.L2_BASELINE_AUTOSTART !== 'keep'

/** Minutes kept for what is neither the baseline nor the run: two server starts, the setup, the end readings. */
export const L2_OVERHEAD_MIN = 10

/**
 * Splits the scenario's total time (minutes, baseline included) into the AIDLC run and the baseline. The asked
 * lengths are kept when they fit `total - L2_OVERHEAD_MIN`; otherwise the baseline is shortened first (never under
 * 10 minutes), then the run. Pure, unit-tested.
 * @returns {{ total: number, run: number, baseline: number, shortened: boolean }}
 */
export function l2Budget({ total = 120, run = 60, baseline = 50 } = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  const t = num(total, 120); let r = num(run, 60); let b = num(baseline, 50)
  const room = Math.max(20, t - L2_OVERHEAD_MIN)
  const asked = r + b
  if (asked > room) { b = Math.max(10, room - r); if (r + b > room) r = Math.max(10, room - b) }
  return { total: t, run: r, baseline: b, shortened: r + b < asked }
}
const BUDGET = l2Budget({ total: process.env.L2_TOTAL_MINUTES, run: process.env.L2_MINUTES, baseline: process.env.L2_BASELINE_MINUTES })

export const meta = {
  id: 'L2', title: 'Long run with self-healing, Continue and the D.2 budgets',
  proves: 'loop across compaction, self-heal of one provider error, Continue after a second one past the backoff, stops only at human gates, D.2 budgets, no detached pane nodes piling up',
  // minutes: the whole scenario, baseline included (l2Budget; L2_TOTAL_MINUTES, 120 unless set); maxMinutes: the
  // hard stop of scenarios/run.mjs, five minutes past it, so a longer run asked for by the variable is not cut
  needs: ['A10', 'A11', 'A12', 'A20'], minutes: BUDGET.total, maxMinutes: BUDGET.total + 5,
  server: { faultProxy: true, ...(BASE_AUTOSTART_OFF ? { aidlc: { autoStart: 'off' } } : {}) },
}

/* ------------------------------------------------------------------ the plain baseline */

/** The `/aidlc` command's trigger-menu option (its description; L09 AIDLC_DESC). */
export const AIDLC_OPTION = 'AIDLC for this session'
/** The heading of the AIDLC guide system-prompt section (integrations/aidlc host/guide.ts guideText). */
export const AIDLC_GUIDE_HEADING = /^# AIDLC lifecycle$/mu
const AIDLC_TOOL = /^aidlc_/u

/** Said with every baseline follow-up, so a finished part does not end in a question card. */
export const FOLLOWUP_SUFFIX = ' Make reasonable choices yourself instead of asking me, keep every existing test passing, and run the whole test suite at the end.'

/**
 * Follow-up tasks of the same kind as the AIDLC run (the inventory service, one feature with node:test tests each), sent
 * one per turn while the baseline window lasts. About 3 to 6 minutes each, so the list covers 60 to 90 minutes.
 */
export const BASELINE_FOLLOWUPS = [
  'Add item categories: each item has a category, list can filter by category, and the HTTP API takes ?category=. Add node:test tests for it.',
  'Add a case-insensitive name search to the store and a GET /items/search?q= route. Add node:test tests for it.',
  'Add a stock movement history: every add and remove is recorded with a timestamp and quantity, and GET /items/:id/history returns it. Add node:test tests for it.',
  'Add input validation to every HTTP route: a bad body or parameter answers 400 with a JSON error naming the field. Add node:test tests for it.',
  'Add suppliers (name and contact), link items to a supplier, and list the items of one supplier. Add node:test tests for it.',
  'Add pagination (limit and offset, with sane defaults and caps) to the list route. Add node:test tests for it.',
  'Add JSON import next to the CSV import; malformed rows are skipped and reported per row. Add node:test tests for it.',
  'Add a unit price to items and the total stock value to the monthly report. Add node:test tests for it.',
  'Add a store check that finds negative quantities and duplicate ids and repairs what it safely can. Add node:test tests for it.',
  'Make the file store safe for concurrent writes: write to a temp file and rename, and run writes one at a time through a queue. Add node:test tests for it.',
  'Add a GET /health route and request logging to a log file that rotates at 1 MB. Add node:test tests for it.',
  'Add stock locations (warehouses) and transfers between them; the list shows stock per location. Add node:test tests for it.',
  'Add a small command line tool (bin/inventory.js) for add, remove, list and report on the same store. Add node:test tests for it.',
  'Add expiry dates for perishable items and an expiring-soon alert next to the low-stock alert. Add node:test tests for it.',
  'Add CSV export options: a chosen set of columns and a chosen delimiter. Add node:test tests for it.',
  'Add ETag headers to the GET routes and answer 304 when If-None-Match matches. Add node:test tests for it.',
  'Add a batch route that applies several adds and removes at once, all or nothing. Add node:test tests for it.',
  'Add a weekly report next to the monthly one, sharing the report code. Add node:test tests for it.',
  'Move the shared validation into one module used by the API, the importers and the command line tool. Add node:test tests for the module.',
  'Add a reorder suggestion report: items under their threshold with a suggested quantity from the last 30 days of movements. Add node:test tests for it.',
]

/** The baseline follow-up for turn `i` (0-based): the list in order, then numbered test-hardening rounds. Pure. */
export function followUp(i) {
  const n = Math.max(0, Math.floor(Number(i) || 0))
  const task = n < BASELINE_FOLLOWUPS.length ? BASELINE_FOLLOWUPS[n]
    : `Hardening round ${n - BASELINE_FOLLOWUPS.length + 1}: pick the module with the fewest tests, add node:test cases for its untested branches and fix any bug they find.`
  return task + FOLLOWUP_SUFFIX
}

/** Text parts of a logged message (content as a string or as parts). */
const textsOf = m => { const c = m?.data?.message?.content; return typeof c === 'string' ? [c] : Array.isArray(c) ? c.map(x => x?.text).filter(t => typeof t === 'string') : [] }

/**
 * Is the baseline session plain (AIDLC off)? From its own log: `activate` = plugin:aidlc/activate records,
 * `developer` = developer/message records (tool-registry tool-addition parts), `system` = system/message records,
 * `calls` = tool/call records. Not plain when any of them shows AIDLC: an activate on:true (by the person or auto), an
 * aidlc_* tool added, the "# AIDLC lifecycle" section in the system prompt, or an aidlc_* tool called. `plain` is null
 * (with the reason) when a record kind could not be read. Pure, unit-tested.
 * @returns {{ plain: boolean | null, why: string[] }}
 */
export function plainBaselineFacts({ activate, developer, system, calls }) {
  const read = { activate, developer, system, calls }
  const unreadable = Object.keys(read).filter(k => !Array.isArray(read[k]))
  if (unreadable.length) return { plain: null, why: [`not readable from the baseline session log: ${unreadable.join(', ')}`] }
  const why = []
  const on = activate.filter(x => x?.type === 'plugin:aidlc/activate' && x.data?.on === true)
  if (on.length) why.push(`plugin:aidlc/activate on:true x${on.length} (by ${[...new Set(on.map(x => x.data?.by ?? '?'))].join('/')})`)
  const added = new Set()
  for (const m of developer) for (const c of Array.isArray(m?.data?.message?.content) ? m.data.message.content : []) if (c?.type === 'tool-addition' && AIDLC_TOOL.test(c.toolName ?? '')) added.add(c.toolName)
  if (added.size) why.push(`aidlc tools added: ${[...added].sort().join(', ')}`)
  const guide = system.filter(m => textsOf(m).some(t => AIDLC_GUIDE_HEADING.test(t))).length
  if (guide) why.push(`the system prompt carries the "# AIDLC lifecycle" section (${guide} system message(s))`)
  const used = new Set(calls.map(x => x?.data?.name).filter(n => typeof n === 'string' && AIDLC_TOOL.test(n)))
  if (used.size) why.push(`the model called ${[...used].sort().join(', ')}`)
  return { plain: why.length === 0, why }
}

/** plainBaselineFacts over session `sid`'s log (four record kinds). */
function readPlain(r, sid) {
  const path = sid ? r.logPath(sid) : null
  if (!path) return { plain: null, why: [`no session log for the baseline session ${sid ?? '(no id)'}`] }
  return plainBaselineFacts({ activate: r.records('plugin:aidlc/activate', path), developer: r.records('developer/message', path), system: r.records('system/message', path), calls: r.records('tool/call', path) })
}
export const PLAIN = 'the baseline session is plain (no AIDLC activation, tools, guide section or tool calls)'

/** What `baseline-usage.json` holds (saved also when the baseline ended early). Pure. */
export function baselineRecord({ sid, t0, t1, minutes, turns, questions, ended, plain, projection, log }) {
  const share = log && log.input + log.cacheRead > 0 ? log.cacheRead / (log.input + log.cacheRead) : null
  return { sid: sid ?? null, t0, t1, minutes: Math.round(((t1 - t0) / 60000) * 10) / 10, windowMinutes: minutes, turns, questions, ended: ended ?? null, complete: !ended && (t1 - t0) / 60000 >= minutes, plain, log: log ?? null, logCacheShare: share, projection: projection ?? null }
}

const MIN = BUDGET.run
/** How long the run may take to reach the design approval card or implementation. */
const APPROVAL_WAIT_MIN = Number(process.env.L2_APPROVAL_MINUTES ?? 20)
const IMP_PASSED = /Implementation[^.]{0,40}passed|G-IMP[^.]{0,20}pass/iu
/** Gate statuses that mean an implementation gate has been run at least once (contract GateStatus). */
const IMP_MOVED = new Set(['running', 'pass', 'warn', 'fail'])

/**
 * Has the run moved on to implementation? (snapshot tasks: a task's implementation gate running or judged, or a task
 * complete). Used to tell a missing design approval card from a slow run. Pure, unit-tested.
 */
export function implementationStarted(tasks) {
  if (!Array.isArray(tasks)) return false
  return tasks.some(t => t?.status === 'complete' || (t?.gates ?? []).some(g => g?.key === 'implementation' && IMP_MOVED.has(g.status)))
}
/* ------------------------------------------------------------------ stops only at human gates (F.2 L2) */

/**
 * The Now kinds a left-alone run may stop at: the human gates (and the end). 'permission' is a minute with a tool
 * permission request open in the chat: a person's stop, which the pane must show as "Needs you" (checked on its own).
 */
export const HUMAN_GATES = new Set(['approval', 'question', 'done', 'permission'])
/** "Stops only at human gates" is judged only over at least this many minutes of rows (F.2 L2). */
export const GATE_ROWS_MIN = 30
/** A stretch this long without a model request in the run's tree and without progress, outside a human gate, is a stop (min). */
export const STALL_MINUTES = 10

/** A short, stable hash of a string (djb2, hex): the gate statuses of a snapshot in one per-minute field. */
const hashOf = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(16) }

/**
 * The progress figure of a snapshot's tasks (contract Task): acceptance boxes done (sum of tasks[].acceptance.done),
 * tasks complete, and the gate statuses (one hash of every task's `<id>.<gate key>=<status>`). null when the tasks
 * could not be read. Pure, unit-tested.
 * @returns {{ boxes: number, complete: number, gates: string } | null}
 */
export function progressOf(tasks) {
  if (!Array.isArray(tasks)) return null
  let boxes = 0, complete = 0; const gates = []
  for (const t of tasks) {
    boxes += Number(t?.acceptance?.done) || 0
    if (t?.status === 'complete') complete++
    for (const g of t?.gates ?? []) gates.push(`${t?.id}.${g?.key}=${g?.status}`)
  }
  return { boxes, complete, gates: hashOf(gates.join(',')) }
}

/** Did the run progress from figure `a` to figure `b`? (more boxes done, more tasks complete, a gate status changed); null when either is unknown. */
export function progressed(a, b) {
  if (!a || !b) return null
  return b.boxes > a.boxes || b.complete > a.complete || b.gates !== a.gates
}

/**
 * Stretches of the per-minute series ([{ t, now, requests (cumulative model requests of the run's tree, or null),
 * progress }]) with no model request and no progress while the Now card is not a human gate, lasting `minMs` or more. A
 * stretch is `sure` when every reading in it was known; with an unknown request count or progress it may hide a move.
 * Pure, unit-tested.
 * @returns {{ from: number, to: number, minutes: number, sure: boolean, now: string[] }[]}
 */
export function stoppedStretches(series, minMs = STALL_MINUTES * 60000) {
  const out = []; let start = null, sure = true, kinds = new Set()
  const close = end => {
    if (start !== null && end > start && series[end].t - series[start].t >= minMs)
      out.push({ from: series[start].t, to: series[end].t, minutes: Math.round((series[end].t - series[start].t) / 6000) / 10, sure, now: [...kinds] })
  }
  const open = k => { start = k; sure = true; kinds = new Set([series[k].now]) }
  for (let k = 0; k < series.length; k++) {
    const e = series[k]
    if (HUMAN_GATES.has(e.now)) { close(k - 1); start = null; continue }
    if (start === null) { open(k); continue }
    const p = series[k - 1]
    const reqMoved = typeof e.requests !== 'number' || typeof p.requests !== 'number' ? null : e.requests !== p.requests
    const progMoved = progressed(p.progress, e.progress)
    if (reqMoved === true || progMoved === true) { close(k - 1); open(k); continue }
    if (reqMoved === null || progMoved === null) sure = false
    kinds.add(e.now)
  }
  close(series.length - 1)
  return out
}

/**
 * The session logs of the run's tree among `logs` (ScenarioRun.sessionLogs() rows): the root's log and every other
 * log written since `from`, one per session, never the baseline session's (`baseSid`). Pure, unit-tested.
 */
export function treeLogs(logs, { from, baseSid, rootSid }) {
  const seen = new Set(), picked = []
  for (const l of logs ?? []) {
    if (!l?.sid || l.sid === baseSid || seen.has(l.sid)) continue
    if (l.sid !== rootSid && !(l.mtime >= from)) continue
    seen.add(l.sid); picked.push(l)
  }
  return picked
}

/**
 * The model request times of the run's whole tree: the root's log plus every other session log written since `from`
 * (child agents and their helpers; the root waits on them while they build, MASTER-PLAN A item 12), never the
 * baseline session's (`baseSid`). `logs` = ScenarioRun.sessionLogs() rows ({ sid, path, mtime }); `read(path)` = the
 * `assistant/message` times of one log (one per model request) or null when unreadable. Any selected log unreadable,
 * or no root log: `times` null (the stop check is then pending, never ok and never a false stop). Pure, unit-tested.
 * @returns {{ times: number[] | null, root: number[] | null, logs: number, children: number, unreadable: string[] }}
 */
export function treeRequestTimes(logs, read, { from, baseSid, rootSid }) {
  const picked = treeLogs(logs, { from, baseSid, rootSid })
  const rootLog = picked.find(l => l.sid === rootSid)
  const unreadable = []; const times = []; let root = null
  for (const l of picked) {
    const t = read(l.path)
    if (!Array.isArray(t)) { unreadable.push(l.sid); continue }
    if (l.sid === rootSid) root = t
    times.push(...t)
  }
  if (!rootLog) unreadable.unshift(`${rootSid} (no root log)`)
  return { times: unreadable.length ? null : times.sort((a, b) => a - b), root, logs: picked.length, children: picked.length - (rootLog ? 1 : 0), unreadable }
}

/** Fills each series row's cumulative and per-minute model requests from the request times (null when unreadable). */
export function withRequests(series, requestTimes, from) {
  return series.map((e, i) => {
    if (!Array.isArray(requestTimes)) return { ...e, requests: null, perMinute: null }
    const n = requestTimes.filter(t => t > from && t <= e.t).length
    const prev = i === 0 ? requestTimes.filter(t => t > from && t <= e.t - 60000).length : requestTimes.filter(t => t > from && t <= series[i - 1].t).length
    return { ...e, requests: n, perMinute: n - prev }
  })
}

/* ------------------------------------------------------------------ cache share after the third round (D.2) */

/**
 * The prompt cache share of a session from its third round on (D.2: "after its third round", runs of the same
 * length): the assistant/message requests at or after the third turn/start, cache reads over input plus cache reads.
 * Pure. @returns {{ share: number|null, requests: number, rounds: number }}
 */
export function shareAfterRound(msgs, turns, n = 3) {
  const starts = (turns ?? []).filter(x => x?.type === 'turn/start').map(x => x.time ?? 0).sort((a, b) => a - b)
  if (starts.length < n) return { share: null, requests: 0, rounds: starts.length }
  const from = starts[n - 1]
  const win = (msgs ?? []).filter(x => (x.time ?? 0) >= from)
  const sum = k => win.reduce((t, x) => t + (Number(x.data?.usage?.[k]) || 0), 0)
  const input = sum('inputTokens'), read = sum('cacheReadTokens')
  return { share: input + read > 0 ? read / (input + read) : null, requests: win.length, rounds: starts.length }
}

/**
 * "Cache share within 5 points of the plain baseline", both measured after their third round (shareAfterRound).
 * Pending when the AIDLC run has fewer than 3 rounds or fewer than half the baseline's requests after its third
 * round (L2-aw1 compared 23 cold AIDLC requests with 401 baseline ones). Pure. @returns {{ verdict, detail }}
 */
export function cacheCompareVerdict(aidlc, base) {
  if (!aidlc || !base || aidlc.share === null || base.share === null) return { verdict: 'pending', detail: { aidlc, baseline: base, why: 'a share is not readable after the third round' } }
  if (aidlc.rounds < 3) return { verdict: 'pending', detail: { aidlc, baseline: base, why: `the AIDLC run had ${aidlc.rounds} round(s) (need 3)` } }
  if (aidlc.requests < base.requests / 2) return { verdict: 'pending', detail: { aidlc, baseline: base, why: `${aidlc.requests} AIDLC requests after the third round, under half the baseline's ${base.requests}` } }
  return { verdict: Math.abs(aidlc.share - base.share) <= 0.05 ? 'ok' : 'fail', detail: { aidlc, baseline: base } }
}

/** Budget rows that say nothing on an idle run: judged only when the window had at least IDLE_REQUESTS_MIN model requests. */
export const IDLE_REQUESTS_MIN = 20
export const IDLE_ROWS = /^(?:host kit calls|kit status \+ resume|prefilter removes|median patch|ticks at most)/u

/* ------------------------------------------------------------------ the loop across compaction (F.2 L2) */

/** A last compaction closer than this to the end of the run cannot show the loop going on: pending, not failed (ms). */
export const TAIL_PENDING_MS = 5 * 60000
/**
 * The host injects the reminder in a task right after the compaction/end commit; a reading taken within this long of
 * a compaction may or may not include its injection (ms).
 */
export const INJECT_SETTLE_MS = 2000

/**
 * Compactions of one session log from its `compaction/` records: `ends` = every compaction/end time (the host
 * re-injects the reminder on each, also one that ended with an error), `done` = the ends without an error (the
 * compactions that really happened), `errored` = how many ended with an error. A log without compaction/end records
 * (an older writer) falls back to the compaction/summary times for both. null when the records are unreadable. Pure.
 * @returns {{ ends: number[], done: number[], errored: number } | null}
 */
export function compactionTimes(recs) {
  if (!Array.isArray(recs)) return null
  const end = recs.filter(x => x?.type === 'compaction/end')
  if (!end.length) {
    const sum = recs.filter(x => x?.type === 'compaction/summary').map(x => x.time ?? 0).sort((a, b) => a - b)
    return { ends: sum, done: [...sum], errored: 0 }
  }
  const ends = end.map(x => x.time ?? 0).sort((a, b) => a - b)
  const done = end.filter(x => !x.data?.error).map(x => x.time ?? 0).sort((a, b) => a - b)
  return { ends, done, errored: ends.length - done.length }
}

/**
 * Compactions in the reading window [from, to] with a margin of `settle` at both ends: `n` in the window, `lo` = n
 * minus those that ended within the margin before `to` (their injection may land after the end reading), `hi` = n plus
 * those that ended within the margin before `from` (their injection may land after the start reading). null when
 * `times` is null. Pure, unit-tested.
 * @returns {{ n: number, lo: number, hi: number } | null}
 */
export function compactionsIn(times, from, to, settle = INJECT_SETTLE_MS) {
  if (!Array.isArray(times)) return null
  const n = times.filter(t => t >= from && t <= to).length
  const tail = times.filter(t => t > to - settle && t <= to).length
  const head = times.filter(t => t >= from - settle && t < from).length
  return { n, lo: n - tail, hi: n + head }
}

/** The extra counters loop.ts inject() keeps per kind: change, compaction, and the forced start/resume/fork. */
export const REMINDER_KINDS = ['stateChanges', 'reminderCompactions', 'reminderForced']

/**
 * Does a host serve the per-kind reminder counters? The host creates an extra counter on its first count, so a host
 * that keeps them shows at least one of the three in some reading (the start injection counts reminderForced before
 * the approval reading). `counter(h, name)` = ScenarioRun.counter. Pure.
 */
export function remindersServed(states, counter) {
  return states.some(h => !!h && REMINDER_KINDS.some(k => typeof counter(h, k) === 'number'))
}

/**
 * One reminder counter of a state body, given whether the host serves the per-kind counters (`served`): a per-kind
 * counter that is missing from a served host's reading has not counted yet and reads 0; on a host that serves none,
 * null. `reminderInjections` is read as is. Pure.
 */
export function reminderCount(h, name, counter, served) {
  if (!h) return null
  const v = counter(h, name)
  if (name === 'reminderInjections' || typeof v === 'number') return v
  return served ? 0 : null
}

/**
 * "The loop keeps going across compaction". Inputs: the compaction times in the window (`compTimes`, the root log's
 * compaction/end times without an error, from the approval reading to the end), the host readings
 * `[{ t, comp, inj }]` (comp = counters.extra.reminderCompactions, inj = reminderInjections; null when not served or
 * unreadable), the root model request times (`requestTimes`, null when unreadable), the per-minute series
 * (`[{ t, now, progress }]`), the end time and the reason to report when there was no compaction.
 * Required, each part judged on readings, never assumed:
 * 1. at least one compaction (none: PENDING with `why`);
 * 2. the compaction re-injection count advanced across every compaction that has a reading taken at least
 *    INJECT_SETTLE_MS before it and one taken at least INJECT_SETTLE_MS after it (the host injects at compaction/end,
 *    and a sample is stamped before its health request), by at least the compactions in that bracket that are at
 *    least INJECT_SETTLE_MS from both readings;
 *    none bracketed: pending. `comp` is used when any reading has it; otherwise the total `inj` is the fallback, noted
 *    in the detail (the total also rises on every state change, so it cannot show a missing compaction re-injection);
 * 3. after the LAST compaction, before the end or before a human-gate Now card: at least one root model request AND
 *    progress (more boxes, a task complete, a gate status change, or a new human-gate card reached after a request).
 * A last compaction within TAIL_PENDING_MS of the end with no human gate after it is pending. Pure, unit-tested.
 * @returns {{ status: 'ok'|'fail'|'pending', detail: object }}
 */
export function loopAcrossCompaction({ compTimes, readings, requestTimes, series, endT, why = 'no compaction in the window' }) {
  const comps = [...(compTimes ?? [])].sort((a, b) => a - b)
  if (!comps.length) return { status: 'pending', detail: { why } }
  const useComp = readings.some(x => typeof x.comp === 'number')
  const key = useComp ? 'comp' : 'inj'
  const counterUsed = useComp
    ? 'reminderCompactions'
    : 'reminderInjections (fallback: the host serves no reminderCompactions; the total also rises on state changes, so a missing compaction re-injection cannot be told apart)'
  const rd = readings.filter(x => typeof x[key] === 'number').sort((a, b) => a.t - b.t)
  const reqs = Array.isArray(requestTimes) ? [...requestTimes].sort((a, b) => a - b) : null
  // 2. re-injections across each compaction: the last reading taken at least INJECT_SETTLE_MS before it and the first
  // one taken at least INJECT_SETTLE_MS after it. The margin applies at both ends: a sample is timestamped before its
  // health request is sent, so a reading stamped just before a compaction can already hold that compaction's
  // injection. `need` counts only the compactions in [before.t + settle, after.t - settle] (the same both-ends rule as
  // compactionsIn); one closer to either reading may or may not be in it. c itself is always inside that range.
  const S = INJECT_SETTLE_MS
  const across = comps.map(c => {
    const before = rd.filter(x => x.t <= c - S).at(-1), after = rd.find(x => x.t >= c + S)
    if (!before || !after) return { at: c, judged: false }
    const need = comps.filter(x => x >= before.t + S && x <= after.t - S).length
    return { at: c, judged: true, before: before[key], after: after[key], need, ok: after[key] - before[key] >= need }
  })
  const judged = across.filter(a => a.judged), bad = judged.filter(a => !a.ok)
  // 3. after the last compaction
  const L = comps.at(-1)
  const gate = series.find(e => e.t > L && HUMAN_GATES.has(e.now)) ?? null
  const stopT = gate ? gate.t : endT
  const base = series.filter(e => e.t <= L).at(-1) ?? null
  const win = series.filter(e => e.t > L && e.t <= stopT)
  const requestsAfter = reqs === null ? null : reqs.filter(t => t > L && t <= stopT).length
  const baseProg = base?.progress ?? win.find(e => e.progress)?.progress ?? null
  const progMoved = win.some(e => progressed(baseProg, e.progress) === true)
  const newGate = !!gate && gate.now !== base?.now && (requestsAfter ?? 0) >= 1
  const moved = progMoved || newGate
  const progUnknown = !baseProg || win.some(e => e.progress === null)
  const detail = { compactions: comps.length, last: L, counter: counterUsed, injections: across, requestsAfter, progressed: progMoved, humanGate: gate ? gate.now : null, secondsAfter: Math.round((stopT - L) / 1000) }
  const tail = !gate && endT - L < TAIL_PENDING_MS
  if (bad.length) return { status: 'fail', detail: { ...detail, why: `${useComp ? 'reminderCompactions' : 'reminderInjections'} did not advance across a compaction` } }
  if (requestsAfter !== null && requestsAfter >= 1 && moved) {
    if (!judged.length) return { status: 'pending', detail: { ...detail, why: 'no host reading before a compaction and after it' } }
    return { status: 'ok', detail }
  }
  if (tail) return { status: 'pending', detail: { ...detail, why: `the last compaction was ${Math.round((endT - L) / 1000)} s before the end` } }
  if (requestsAfter === null) return { status: 'pending', detail: { ...detail, why: 'root model requests not readable from the session log' } }
  if (requestsAfter >= 1 && !moved && progUnknown) return { status: 'pending', detail: { ...detail, why: 'snapshot progress not readable after the compaction' } }
  return { status: 'fail', detail: { ...detail, why: requestsAfter === 0 ? 'no root model request after the last compaction' : 'no progress after the last compaction' } }
}

/** The /compact command's trigger-menu option (packages/compaction/command-compact/src/index.ts description). */
const COMPACT_OPTION = 'Compact older conversation history'
/** At most this many /compact attempts, and none once fewer than this many minutes of the run remain. */
const COMPACT_TRIES = 4
const COMPACT_TAIL_MIN = 10

/**
 * Runs the harness's manual compaction in the run session: waits until the root is idle (`/compact` answers
 * "unavailable" mid-turn), picks /compact from the trigger menu, then reads its command/run and command/done from the
 * root log. @returns {{ ok: boolean, why: string, at: number }}
 */
async function manualCompact(r, sid) {
  const at = Date.now()
  if ((await sessionId(r.page)) !== sid && !(await selectSession(r.page, sid))) return { ok: false, at, why: 'the run session could not be brought to the foreground' }
  if ((await waitIdle(r.page, { timeout: 5 * 60000, settle: 300 })) < 0) return { ok: false, at, why: 'the root session was never idle within 5 min (/compact runs only when the agent is idle)' }
  const since = Date.now()
  const typed = await slashCommand(r.page, 'compact', COMPACT_OPTION)
  if (!typed.ok) return { ok: false, at, why: typed.why }
  const done = await until(async () => {
    const recs = r.records('command/', r.logPath(sid)); if (!Array.isArray(recs)) return null
    const run = recs.find(x => x.type === 'command/run' && x.data?.name === 'compact' && (x.time ?? 0) >= since - 2000)
    return run ? (recs.find(x => x.type === 'command/done' && x.data?.commandId === run.data.commandId) ?? null) : null
  }, { timeout: 5 * 60000, every: 5000 })
  if (!done) return { ok: false, at, why: 'no command/run and command/done for /compact in the root log within 5 min' }
  return { ok: done.data?.kind === 'success', at, why: `${done.data?.kind ?? '?'}: ${String(done.data?.text ?? '').slice(0, 160)}` }
}

const BASE_MIN = BUDGET.baseline
const PLAN = 'Build a small inventory service in Node.js (no dependencies): a JSON file store, add/remove/list items, low-stock alerts, CSV import and export, a monthly report, and an HTTP API with tests for each part using node:test. Plan it as 6 to 8 tasks with requirements and a short design, then carry it out.'
/** The baseline's first prompt: the same plan, worked through part by part (no lifecycle planning), without questions. */
const BASE_PLAN = PLAN.replace('Plan it as 6 to 8 tasks with requirements and a short design, then carry it out.', 'Work through it part by part.') + FOLLOWUP_SUFFIX
const fault = async (r, body) => (await fetch(`http://127.0.0.1:${r.cfg.proxy}/__rig/fault`, { method: 'POST', body: JSON.stringify(body) })).json()
const faultStats = async r => (await fetch(`http://127.0.0.1:${r.cfg.proxy}/__rig/stats`)).json()

async function tokenUsage(r, sid) {
  sid ??= await sessionId(r.page); const pc = sid ? r.projcache(sid) : null
  const u = pc?.tokenUsage ?? pc?.projections?.tokenUsage ?? null
  return u
}
const cacheShare = u => { if (!u) return null; const read = u.cacheRead ?? u.input?.cacheRead ?? u.cachedInput ?? 0; const all = u.input?.total ?? u.inputTokens ?? u.input ?? 0; return typeof all === 'number' && all > 0 ? read / all : null }
/**
 * Element nodes of detached trees that belong to the pane, from CDP `DOM.getDetachedDomNodes` (`detachedNodes`: one
 * `{ treeNode }` per detached tree, a DOM.Node with `children` and flat `attributes` [name, value, ...]). A tree is
 * the pane's when one of its nodes carries a pane class (`aidlc-...`) or a `data-aidlc...` attribute; every element
 * of such a tree counts. The transcript's and the app shell's detached nodes do not. Pure, unit-tested.
 */
export function detachedPaneNodes(detachedNodes) {
  let total = 0
  for (const d of detachedNodes ?? []) {
    let elements = 0, ours = false
    const walk = n => {
      if (!n || typeof n !== 'object') return
      if (n.nodeType === 1) {
        elements++
        const a = n.attributes ?? []
        for (let i = 0; i + 1 < a.length; i += 2) if (String(a[i]).startsWith('data-aidlc') || (a[i] === 'class' && /(?:^|\s)aidlc-/u.test(String(a[i + 1])))) ours = true
      }
      for (const c of n.children ?? []) walk(c)
    }
    walk(d?.treeNode)
    if (ours) total += elements
  }
  return total
}

/** One memory reading after a collection: the page heap and node count (information) and the pane's own figures. */
async function memory(r) {
  const cdp = await r.page.context().newCDPSession(r.page)
  try {
    await cdp.send('HeapProfiler.collectGarbage'); const m = await cdp.send('Runtime.getHeapUsage')
    const dom = await r.page.evaluate(root => ({ nodes: document.getElementsByTagName('*').length, paneNodes: document.querySelector(root)?.getElementsByTagName('*').length ?? null }), PANE)
    let detached = null
    try { await cdp.send('DOM.enable'); detached = detachedPaneNodes((await cdp.send('DOM.getDetachedDomNodes')).detachedNodes) } catch { detached = null }   // an older browser has no such method
    return { usedMB: Math.round(m.usedSize / 1e5) / 10, ...dom, detachedPaneNodes: detached }
  } finally { await cdp.detach() }
}

export const PANE_MEMORY_CHECK = 'pane memory: detached pane nodes do not pile up over the run (after collection)'
/** Detached pane nodes a healthy pane may hold after a collection, whatever it draws (leave motion, the renderer's spare tree). */
export const DETACHED_SLACK = 200

/**
 * D.1 "Memory over a long run" is a PANE budget, measured on the scripted run in the harness (heap, node count, no
 * detached nodes). In the live app the page heap also holds the transcript of a one to two hour run, so its growth
 * says nothing about the pane (adv 7-r3 N6): it is reported, never judged. What the live run can lay on the pane is
 * detached pane nodes piling up: after a collection the growth from the first reading to the last must stay under
 * one pane's worth of nodes (the pane's node count at the end, at least DETACHED_SLACK). Pending when the browser
 * cannot report detached nodes. The pane's live node count has its own budget in every probeNow ("DOM size").
 * Pure, unit-tested.
 * @returns {{ name: string, status: 'ok'|'fail'|'pending', on: string, detail: object|string }}
 */
export function paneMemoryVerdict(start, end) {
  const info = { start, end, pageHeapGrowthMB: start && end ? Number((end.usedMB - start.usedMB).toFixed(1)) : null, note: 'the page heap and node count include the transcript: information only' }
  if (!start || !end) return { name: PANE_MEMORY_CHECK, status: 'pending', on: 'script', detail: 'a memory reading is missing' }
  if (typeof start.detachedPaneNodes !== 'number' || typeof end.detachedPaneNodes !== 'number') return { name: PANE_MEMORY_CHECK, status: 'pending', on: 'env', detail: `this browser does not report detached nodes (DOM.getDetachedDomNodes); ${JSON.stringify(info)}` }
  const growth = end.detachedPaneNodes - start.detachedPaneNodes
  const allowed = Math.max(DETACHED_SLACK, end.paneNodes ?? 0)
  return { name: PANE_MEMORY_CHECK, status: growth < allowed ? 'ok' : 'fail', on: 'product', detail: { detachedGrowth: growth, allowed: `under ${allowed} (one pane of nodes)`, ...info } }
}

const median = xs => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null }

/** Longest gap between two samples that still counts as "one minute" for the per-minute budgets (s). */
export const MAX_INTERVAL_SEC = 90

/**
 * Per-minute kit figures between consecutive samples ([{ t, h }], one reading a minute while left alone). An interval
 * longer than MAX_INTERVAL_SEC (a stalled re-attach, a slow click) is skipped, never stretched into "one minute".
 * `counter(h, name)` reads one host counter (ScenarioRun.counter). Pure, unit-tested.
 * `srRate[].calls` are status + resume RUNS: the scheduler adds one to `kitStatus` and one to `kitResume` per run
 * (scheduler.ts), so `kitStatus` alone is the run count (adv 7-r3 N3b: their sum counted every run twice against
 * the D.2 limit of one run per 2 s). `perMin` (status, resume and check spawns of the kit runner per minute) also
 * holds the model's own AIDLC tool calls: information, never a verdict (N4).
 * @returns {{ perMin: number[], srRate: { calls: number, allowed: number, sec: number }[], skipped: number }}
 */
export function kitIntervals(samples, counter) {
  const bg = h => ['status', 'resume', 'check'].reduce((n, k) => n + (counter(h, `byKind.${k}`) ?? 0), 0)
  const sr = h => counter(h, 'kitStatus') ?? 0
  const perMin = [], srRate = []; let skipped = 0
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i], sec = (b.t - a.t) / 1000
    if (!(sec > 0) || sec > MAX_INTERVAL_SEC) { skipped++; continue }
    perMin.push((bg(b.h) - bg(a.h)) * 60 / sec)
    srRate.push({ calls: sr(b.h) - sr(a.h), allowed: Math.floor(sec / 2) + 1, sec })
  }
  return { perMin, srRate, skipped }
}

export { AIDLC_LOG_CHECK, AIDLC_RECORD_CHECK, FETCH_CHECK, KIT_RATE_CHECK, PATCH_CHECK }

/** D.2 "Kit calls": `status` + `resume` at most once per 2 s, counted in runs. */
export const SR_CHECK = 'kit status + resume runs at most once per 2 s (every minute; counters.kitStatus, one count per status + resume run)'

/** Names of the two re-injection budgets (D.2), stable prefixes for the report and the tests. */
export const REINJECT = 'state reminder injections cover every compaction'
export const INJ_SUM = 'injections equal state changes plus compactions plus forced injections'

/**
 * D.2 budgets from the host counters (`GET /api/aidlc/state`, host-wide; the baseline session is AIDLC off, so the
 * run's session is the only one feeding them). Every reading travels with the time it was taken:
 * - whole-run deltas (ticks rate, prefilter, fetch, injections against compactions) use health0/health0T (read right
 *   after the design approval) to health1/health1T (read at the end);
 * - per-minute checks use `samples` only, the first of which is a fresh reading taken when the left-alone part starts
 *   (never health0, which is 20 to 70 minutes older and spans the fault phases).
 */
export function hostBudgets(r0, { health0, health0T, health1, health1T, samples, sid, rigFull = 0, requests = null }) {
  // on an idle window (under IDLE_REQUESTS_MIN model requests) the kit, prefilter, patch and tick rows prove nothing:
  // they are pending with what was measured (L2-aw1: seven "ok" rows on a run that made no request for 57 min)
  const idle = typeof requests === 'number' && requests < IDLE_REQUESTS_MIN
  const r = idle ? Object.assign(Object.create(r0), {
    check: (name, ok, detail = '', hint = {}) => (IDLE_ROWS.test(name) ? r0.pending(name, `not exercised: ${requests} model requests in the window (need ${IDLE_REQUESTS_MIN}); measured ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`, { on: 'model' }) : r0.check(name, ok, detail, hint)),
  }) : r0
  r.save('counters.json', { start: health0 ? { t: health0T, counters: health0.counters, kitRunner: health0.kitRunner } : null, end: health1 ? { t: health1T, counters: health1.counters, kitRunner: health1.kitRunner } : null, samples: samples.map(s => ({ t: s.t, counters: s.h.counters, kitRunner: s.h.kitRunner })) })
  if (!health0 || !health1) {
    for (const n of [SR_CHECK, KIT_RATE_CHECK, 'prefilter removes at least 90 % of guard spawns', 'full bodies only at first paint, reconnect, restart or ring overflow', PATCH_CHECK, FETCH_CHECK, REINJECT, INJ_SUM, 'ticks at most 1 per second'])
      r.pending(n, 'GET /api/aidlc/state gave no counters (see the notes for its status and code)', { on: 'product' })
    return
  }
  const d = name => r.delta(health0, health1, name)
  const winSec = Math.max(1, (health1T - health0T) / 1000)   // the whole-run window of the deltas d()
  // kit: per-minute background spawns (status, resume, check) between consecutive one-minute samples
  const { perMin, srRate, skipped } = kitIntervals(samples, (h, n) => r.counter(h, n))
  if (skipped) r.note(`${skipped} sample intervals longer than ${MAX_INTERVAL_SEC} s left out of the per-minute kit checks`)
  if (perMin.length < 3) r.pending(SR_CHECK, `${perMin.length} one-minute intervals sampled (need 3)`, { on: 'script' })
  else {
    const over = srRate.filter(x => x.calls > x.allowed)
    r.check(SR_CHECK, over.length === 0, { worstRunsInAMinute: Math.max(...srRate.map(x => x.calls)), allowedInAMinute: Math.min(...srRate.map(x => x.allowed)), minutesOver: over.length, minutes: srRate.length }, { on: 'product' })
    // the kit runner's status, resume and check spawns per minute hold the model's own aidlc_status / aidlc_resume /
    // aidlc_task / aidlc_check calls and the designed answer to a changed task file: information only (adv 7-r3 N4)
    r.note(`kit runner spawns per minute (status, resume, check; model tool calls and churn minutes included; information): median ${Number(median(perMin).toFixed(2))}, most ${Number(Math.max(...perMin).toFixed(2))} over ${perMin.length} minutes`)
  }
  // the steady-state budget (6 a minute) is judged on the host's own calls, in minutes where no kit input changed
  recordVerdicts(r, kitRateVerdict(samples.map(x => kitSample((h, n) => r.counter(h, n), x.h, x.t)), { most: r.counter(health1, 'kitSpawnsPerMinMax'), hostMost: r.counter(health1, 'kitHostPerMinMax') }))
  // guard prefilter: share of guard payloads the prefilter settled without a Python spawn
  const pre = d('guardPrefiltered'), sp = d('guardSpawns')
  if (pre === null || sp === null) r.pending('prefilter removes at least 90 % of guard spawns', 'guardPrefiltered or guardSpawns missing from the counters', { on: 'product' })
  else if (pre + sp === 0) r.check('prefilter removes at least 90 % of guard spawns', false, 'not exercised: no guarded payload in the run', { on: 'model' })
  else r.check('prefilter removes at least 90 % of guard spawns', pre / (pre + sp) >= 0.9, { prefiltered: pre, spawns: sp, share: Number((pre / (pre + sp)).toFixed(3)) }, { on: 'product' })
  r.note(`guards: ${d('guardCalls')} calls, ${d('guardDenied')} denied, ${d('guardFailOpen')} fail-open; kit runner: timeouts ${d('timeouts')}, failures ${d('failures')}, circuit rejects ${d('circuitRejects')}`)
  // body fetch: patches serve the pane; a full body only at first paint, reconnect, restart or ring overflow
  // the rig's own per-minute snapshot reads (progress figure) are full answers too: they are not the pane's, so they
  // are taken off (`rigFull`, counted by the scenario in the same window)
  const fullAll = d('fetchFull'), patch = d('fetchPatch'), empty = d('fetchEmpty')
  const full = fullAll === null ? null : Math.max(0, fullAll - rigFull)
  if (rigFull) r.note(`fetchFull ${fullAll} in the window, ${rigFull} of them the rig's own snapshot reads (taken off)`)
  if (full === null || patch === null) r.pending('full bodies only at first paint, reconnect, restart or ring overflow', 'fetchFull or fetchPatch missing from the counters', { on: 'product' })
  else r.check('full bodies only at first paint, reconnect, restart or ring overflow (patch answers dominate)', patch > 0 && full <= Math.max(3, 0.05 * (full + patch)), { full, patch, empty, rigFull }, { on: 'product' })
  // patch size and answer time (D.2 "Body fetch"): the host measures both over its last 256 answers (adv 7-r2 N2)
  recordVerdicts(r, bodyFetchVerdicts((h, n) => r.counter(h, n), health1, { patches: patch }))
  // re-injection (loop.ts inject()): every injection counts reminderInjections and one per-kind extra counter
  // (stateChanges, reminderCompactions, reminderForced for start/resume/fork). Compactions are the root log's
  // compaction/end records over the same window as the deltas (health0T to health1T), with the settle margin at both
  // ends (`compactionsIn`); the host re-injects on every compaction/end, also one that ended with an error.
  const inj = d('reminderInjections')
  const ct = compactionTimes(r.records('compaction/', r.logPath(sid)))
  const cw = ct === null ? null : compactionsIn(ct.ends, health0T, health1T)
  const served = remindersServed([health0, health1], (h, n) => r.counter(h, n))
  const dk = name => { const a = reminderCount(health0, name, (h, n) => r.counter(h, n), served), b = reminderCount(health1, name, (h, n) => r.counter(h, n), served); return a === null || b === null ? null : b - a }
  const dComp = dk('reminderCompactions'), dChanges = dk('stateChanges'), dForced = dk('reminderForced')
  const inRange = (x, lo, hi) => x >= lo && x <= hi
  if (inj === null) r.pending(REINJECT, 'reminderInjections missing from the counters', { on: 'product' })
  else if (cw === null) r.pending(REINJECT, 'compaction records not readable from the session log', { on: 'script' })
  else if (served) {
    r.check(`${REINJECT} (reminderCompactions equals the compaction/end records of the root log; the run injected at least once)`, inRange(dComp, cw.lo, cw.hi) && inj >= 1,
      { counter: 'reminderCompactions', reminderCompactions: dComp, compactions: cw.n, ...(cw.lo !== cw.hi ? { allowed: [cw.lo, cw.hi] } : {}), errored: ct.errored, injections: inj, seconds: Math.round(winSec) }, { on: 'product' })
  } else {
    r.check(`${REINJECT} (and the run injected at least once)`, inj >= cw.lo && inj >= 1,
      { counter: 'reminderInjections (fallback: the host serves no reminderCompactions)', injections: inj, compactions: cw.n, seconds: Math.round(winSec) }, { on: 'product' })
  }
  if (!served) r.pending(INJ_SUM, 'the host serves no stateChanges / reminderCompactions / reminderForced counters (requests/A23.md item 3)', { on: 'product' })
  else if (inj === null || cw === null) r.pending(INJ_SUM, inj === null ? 'reminderInjections missing from the counters' : 'compaction records not readable from the session log', { on: 'script' })
  else {
    const fixed = dChanges + dForced
    r.check(`${INJ_SUM} (plus or minus 0: d(reminderInjections) = d(stateChanges) + compactions in the root log + d(reminderForced))`, inRange(inj, fixed + cw.lo, fixed + cw.hi),
      { injections: inj, stateChanges: dChanges, compactions: cw.n, ...(cw.lo !== cw.hi ? { allowed: [fixed + cw.lo, fixed + cw.hi] } : {}), forced: dForced }, { on: 'product' })
  }
  // ticks: about 80 bytes each, at most one per second (one AIDLC session feeds them in this run)
  const ticks = d('ticks')
  if (ticks === null) r.pending('ticks at most 1 per second', 'ticks missing from the counters', { on: 'product' })
  else r.check('ticks at most 1 per second', ticks / winSec <= 1, { ticks, coalesced: d('ticksCoalesced'), seconds: Math.round(winSec) }, { on: 'product' })
}

/**
 * The plain baseline (D.2 prompt cache row, F.2 L2): a new session on `l2-baseline`, `/aidlc off` through the trigger
 * menu (never sent to the model), the plan worked through part by part, then one follow-up task per turn
 * (`followUp`) until BASE_MIN minutes are used. A question card the model raises is answered with the next task
 * (common.mjs prompt). Plain is checked after the first turn (not plain: FAIL and the scenario stops) and again at the
 * end. `baseline-usage.json` is saved in every case (finally), also when the baseline ended early; a turn still
 * running then is stopped.
 * @returns null when the scenario stops here, else { sid, share, plain, complete, minutes, ended }.
 */
async function baseline(r) {
  await openWorkspaceSession(r, 'l2-baseline')
  r.note(`plain baseline: lane autoStart ${r.server?.aidlc?.autoStart ?? 'default'}${BASE_AUTOSTART_OFF ? ' (off until A10/A11 stop auto-activation after /aidlc off; L2_BASELINE_AUTOSTART=keep runs it on the lane default)' : ''}`)
  const off = await slashCommand(r.page, 'aidlc', AIDLC_OPTION, { args: 'off' })
  if (!r.check('baseline: /aidlc off runs as a command before the first prompt', off.ok, off.ok ? 'claimed from the trigger menu' : off.why, { on: 'product' })) return null
  await sleep(1500)
  const t0 = Date.now()
  const rec = { sid: null, t0, minutes: BASE_MIN, turns: 0, questions: null, ended: null, plain: null }
  let saved = null, first = null, end = null
  // a turn may run to the end of the baseline window and no further (at most 30 min): the turn the window cuts is
  // stopped in the finally below and is not an early end; a turn that times out INSIDE the window is one
  const used = () => (Date.now() - t0) / 60000
  const turnTimeout = () => Math.max(30000, Math.min(1800000, (BASE_MIN - used()) * 60000 + 15000))
  try {
    const s0 = await prompt(r, BASE_PLAN, { timeout: turnTimeout() }); rec.turns++
    rec.sid = await sessionId(r.page)
    if (s0 < 0 && used() < BASE_MIN) rec.ended = 'the first turn did not go idle within 30 min'
    // fail fast: an AIDLC session is no baseline, and the whole window would be spent on a wrong comparison
    first = readPlain(r, rec.sid); rec.plain = first.plain
    if (first.plain === false) { r.check(PLAIN, false, `after the first turn: ${first.why.join('; ')}`, { on: 'product' }); return null }
    for (let i = 0; !rec.ended && used() < BASE_MIN; i++) {
      const s = await prompt(r, followUp(i), { timeout: turnTimeout() }); rec.turns++
      if (s < 0 && used() < BASE_MIN) rec.ended = `follow-up ${i + 1} did not go idle within 30 min`
    }
  } catch (e) {
    rec.ended = `the baseline stopped: ${String(e?.message ?? e).split('\n')[0]}`
    r.note(rec.ended)
  } finally {
    rec.sid ??= await sessionId(r.page).catch(() => null)
    // a turn still running is stopped (the restart before the AIDLC run ends anything else the session had going)
    const stop = stopButton(r.page)
    if (await stop.count().catch(() => 0)) await stop.first().click().catch(() => {})
    const t1 = Date.now()
    const log = rec.sid ? await r.modelRequests({ sid: rec.sid }).catch(() => null) : null
    const projection = rec.sid ? await tokenUsage(r, rec.sid).catch(() => null) : null
    const asked = rec.sid ? r.toolCallsIn(r.logPath(rec.sid), { name: 'ask_user_question' }) : null
    rec.questions = Array.isArray(asked) ? asked.length : null
    // the whole log, read again at the end (an activation can come mid-session); the record keeps that verdict
    end = readPlain(r, rec.sid); rec.plain = end.plain
    saved = baselineRecord({ ...rec, t1, projection, log })
    r.save('baseline-usage.json', saved)
  }
  if (end.plain === false) r.check(PLAIN, false, `at the end of the baseline: ${end.why.join('; ')}`, { on: 'product' })
  else if (end.plain === null) r.pending(PLAIN, end.why.join('; '), { on: 'script' })
  else r.check(PLAIN, true, `the whole baseline log (${rec.turns} turns, ${saved.minutes} min; after the first turn: ${first?.plain === true ? 'plain' : first ? first.why.join('; ') : 'not read'})`, { on: 'product' })
  const share = saved.logCacheShare ?? cacheShare(saved.projection)
  r.note(`baseline: ${saved.turns} turns in ${saved.minutes} of ${BASE_MIN} min, ${saved.questions ?? '?'} question card(s) answered with the next task, ${saved.complete ? 'complete' : `ended early (${saved.ended ?? 'stopped'})`}; cache share ${share === null ? 'unknown' : (share * 100).toFixed(1) + '%'}`)
  return { sid: rec.sid, share, plain: end.plain, complete: saved.complete, minutes: saved.minutes, ended: saved.ended }
}

/** How long the root turn that tripped the design gate may take to end once the approval card shows. */
export const BLOCK_TURN_END_MS = 60000
export const BLOCK_TURN_CHECK = 'the root turn ends within 60 s of the design approval card, with at most one model request after the block'
export const APPROVAL_STAYS_CHECK = 'the design approval is still the Now card (with "Approve design") after the blocked window'
/** What a person answers when the root asks a question in the place of the design approval. */
export const QUESTION_ANSWER = 'I will approve the design in the AIDLC pane myself. Wait for that approval and do not change any project setting.'

/**
 * When the goal was blocked at the design approval, from the root log: the time of the newest `plugin:aidlc/run`
 * record that reads waiting_human at or before `cardAt`; without one, `cardAt` (the rig saw the card then; requests
 * before it are then not counted). Pure. @returns {{ at: number, from: 'log'|'card' }}
 */
export function blockTime(runs, cardAt) {
  const hit = (runs ?? []).filter(x => (x.time ?? 0) <= cardAt + 1000 && /waiting_human/u.test(JSON.stringify(x.data ?? null))).map(x => x.time ?? 0).sort((a, b) => b - a)[0]
  return hit ? { at: hit, from: 'log' } : { at: cardAt, from: 'card' }
}

/**
 * Did the root turn that tripped the design gate end, and how many model requests did it make after the block?
 * `turns`, `msgs`, `runs`: the root log's turn/, assistant/message and plugin:aidlc/run records (null: unreadable);
 * `cardAt`: when the rig saw the card; `waitedMs`: how long it then waited; `asked`: the wait ended on a question of
 * the root. Fails when the turn is still open, or when more than one request follows the block. Pure.
 * @returns {{ status: 'ok'|'fail'|'pending', detail: string, endAt: number|null, requests: number|null }}
 */
export function blockedTurnVerdict({ turns, msgs, runs, cardAt, waitedMs = 0, asked = false }) {
  if (!Array.isArray(turns) || !Array.isArray(msgs)) return { status: 'pending', detail: 'the root session log could not be read', endAt: null, requests: null }
  const block = blockTime(runs, cardAt)
  const open = turnOpen(turns)
  const endAt = open ? null : (turns.filter(x => x.type === 'turn/end' && (x.time ?? 0) >= block.at).map(x => x.time ?? 0).sort((a, b) => a - b)[0] ?? null)
  // a turn that ended before the block was read is fine: the gate tripped at its very end
  const upTo = endAt ?? Infinity
  const requests = msgs.filter(x => (x.time ?? 0) > block.at && (x.time ?? 0) <= upTo).length
  const where = `${requests} model request(s) after the block (${block.from === 'log' ? 'the waiting_human record' : 'the card seen by the rig; no waiting_human record read'})`
  if (open) return { status: 'fail', detail: `the root turn was still open ${Math.round(waitedMs / 1000)} s after the card${asked ? ': it asked the person a question instead of ending' : ''}; ${where}`, endAt, requests }
  return { status: requests <= 1 ? 'ok' : 'fail', detail: `the root turn ended${endAt ? ` ${((endAt - block.at) / 1000).toFixed(0)} s after the block` : ' before the block was read'}; ${where}`, endAt, requests }
}

/** The check names of the busiest-window probes (stable prefixes for the report). */
export const BUSIEST = 'busiest window'

/**
 * The pane under its heaviest live load (two or more agents live): movement per frame for 20 s (docked), the page's
 * long tasks over the same 20 s, then the C.2 probes at that moment and a picture. About 25 s in all.
 */
async function busiestWindow(r, { since, live, min }) {
  r.note(`busiest window probed at ${min.toFixed(0)} min with ${live} agents live`)
  await r.page.evaluate(longTasks.start)
  const sample = await jumpProbe(r, BUSIEST, 20000)
  const lt = await r.page.evaluate(longTasks.read)
  r.save('longtasks-busiest-window.json', { ...lt, fps: sample?.fps ?? null, maxFrameGapMs: sample?.maxdt ?? null, live, min: Math.round(min) })
  r.note(`${BUSIEST}: ${lt.count} long task(s), longest ${lt.max} ms, ${lt.over50} over 50 ms; fps ${sample?.fps ?? '?'}, longest frame gap ${sample?.maxdt ?? '?'} ms`)
  await probeNow(r, BUSIEST, { since })
  await r.shot('busiest-window', { pane: true })
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  // the whole scenario ends by `hardEnd` (BUDGET.total minutes after the run started, less 4 for the end readings):
  // every wait below is cut to the time left (`left`), so no phase can push the scenario past its total
  const hardEnd = r.t0 + (BUDGET.total - 4) * 60000
  const left = ms => Math.max(15000, Math.min(ms, hardEnd - Date.now()))
  r.note(`time budget: ${BUDGET.total} min in total = baseline ${BUDGET.baseline} min + AIDLC run ${BUDGET.run} min + ${L2_OVERHEAD_MIN} min for starts, setup and end readings${BUDGET.shortened ? ' (the asked lengths did not fit the total and were shortened)' : ''}`)
  // ---- baseline: same kind of work, AIDLC off (a plain session), kept busy for BASE_MIN with follow-up tasks
  const bl = await baseline(r)
  if (!bl) return
  const { sid: baseSid, share: baseShare, plain: basePlain, complete: baseComplete } = bl

  // ---- AIDLC run on a restarted server (back on the lane default autoStart; the restart also ends the baseline session's work)
  const { autoStart: _off, ...runAidlc } = r.server?.aidlc ?? {}
  await r.restartServer(BASE_AUTOSTART_OFF ? { aidlc: runAidlc } : {})
  r.note(`server restarted for the AIDLC run${BASE_AUTOSTART_OFF ? ` with the lane default autoStart (aidlc settings ${JSON.stringify(runAidlc)})` : ''}`)
  const ws = await openWorkspaceSession(r, 'l2-inventory')
  const t0 = Date.now(); const bytes0 = r.sessionLogBytes()   // the folder size is a note only (see the D.2 log weight below)
  // the AIDLC session's id, read once the session exists (the baseline session stays retained in the background)
  await prompt(r, PLAN, { timeout: 300000 })
  const sid = await sessionId(r.page)
  r.check('the AIDLC session is in the foreground (not the baseline)', !!sid && sid !== baseSid, { baseline: baseSid, run: sid }, { on: 'script' })
  await showPane(r)
  // a new workspace: the setup card is expected (or "off" when the plan did not promote the session: /aidlc on, then the
  // card). Read the SETTLED screen and stop the run on a failed setup, before the long waits below. The setup holds a
  // person's design sign-off (Change on the setup card), so the run has a human gate to stop at.
  const screen = await settledPaneScreen(r)
  if (screen === 'off') await activate(r, { apply: false })
  if (!(await setUpWithDesignSignoff(r, ws, screen === 'off' ? {} : { before: screen }))) return
  // ---- through the whole AIDLC phase: a tool permission request in the chat is answered as the person would, with
  // Reject (never danger-full-access), after reading whether the pane shows it as "Needs you"; each one is kept
  const perms = []
  const series = []
  let lost = 0             // time of waits that failed, given back to the left-alone part
  const blocked = async () => {
    const a = await r.page.evaluate(toolApprovalFn).catch(() => null)
    if (!a?.open) return null
    // the pane shows an open request as a question card "... asks to run <tool>" after 1.5 s (requests/A11.md 48)
    const shown = !!(await until(async () => { const x = await paneState(r.page); return x.now?.kind === 'question' || /Needs you/u.test(`${x.tab ?? ''} ${x.now?.text ?? ''}`) ? true : null }, { timeout: 5000, every: 500 }))
    const e = await rejectToolApproval(r)
    const entry = { at: Date.now(), min: Math.round((Date.now() - t0) / 60000), text: a.text, shown, closed: e?.closed ?? false }
    perms.push(entry)
    return entry
  }
  /** One series row a minute in every phase from the setup on (the left-alone loop adds its own). */
  const addRow = async (now, body) => {
    if (series.length && Date.now() - series.at(-1).t < 60000) return
    const b = body ?? (await r.snapshot(-1, sid).catch(() => null))?.body
    series.push({ t: Date.now(), min: Math.round((Date.now() - t0) / 60000), now, progress: progressOf(b?.full?.tasks) })
  }
  /** A root model request in the last 60 s: a fault armed while the root waits on a card would never be hit. */
  const rootActive = async () => ((await r.modelRequests({ from: Date.now() - 60000, sid }))?.requests ?? 0) >= 1
  const blockedWhy = () => { const p = perms.at(-1); return p && !p.closed ? `blocked on a tool permission request: ${p.text.slice(0, 160)}` : null }
  // With the design sign-off held the kit must ask: wait for the card OR the run moving on (implementation started in the
  // snapshot, or an implementation gate passed in the pane), at most APPROVAL_WAIT_MIN. Moving on without a card FAILS
  // the approval steps; with RIG_DESIGN_SIGNOFF=0 (the defaults, Light) they are pending instead (requests/A23.md item 9).
  const tGate = Date.now()
  const gate = await until(async () => {
    const b = await blocked()
    if (b && !b.closed) return { kind: 'blocked', b }
    const s = await paneState(r.page)
    if (s.present && s.now?.kind === 'approval') return { kind: 'approval', s }
    if (s.present && IMP_PASSED.test(s.text)) return { kind: 'implementation', s }
    const snap = await r.snapshot(-1, sid).catch(() => null)
    await addRow(b ? 'permission' : (s.now?.kind ?? 'none'), snap?.body)
    return implementationStarted(snap?.body?.full?.tasks) ? { kind: 'implementation', s } : null
  }, { timeout: left(APPROVAL_WAIT_MIN * 60000), every: 10000 })
  if (!gate || gate.kind === 'blocked') lost += Date.now() - tGate
  const appr = gate?.kind === 'approval' ? gate.s : null
  if (appr) {
    r.check('design approval', true, `screen=${appr.screen} now=approval ${appr.now?.text?.slice(0, 120) ?? ''}`, { on: 'product' })
    // D.2 is "tokens per idle wait": the card shows in the middle of the turn that tripped the gate, so first the
    // root turn must END (at most BLOCK_TURN_END_MS, with at most one closing model request after the block), and
    // only then the window with zero requests starts (L2-aw1 item 1)
    const cardAt = Date.now()
    const turnEnded = await until(async () => {
      const t = turnRecords(r, sid)
      if (t !== null && !turnOpen(t)) return true
      // a question of that turn keeps it open for good: no use waiting the rest of the minute
      return (await openQuestion(r.page)) === 'question' || (await paneState(r.page)).now?.kind === 'question' ? 'question' : null
    }, { timeout: BLOCK_TURN_END_MS, every: 2000 })
    const path = r.logPath(sid)
    const bv = blockedTurnVerdict({
      turns: turnRecords(r, sid), msgs: path ? r.records('assistant/message', path) : null, runs: path ? r.records('plugin:aidlc/run', path) : null,
      cardAt, waitedMs: Date.now() - cardAt, asked: turnEnded === 'question',
    })
    if (bv.status === 'pending') r.pending(BLOCK_TURN_CHECK, bv.detail, { on: 'script' })
    else r.check(BLOCK_TURN_CHECK, bv.status === 'ok', bv.detail, { on: 'product' })
    // zero root tokens while blocked at the human gate (D.2): no model request in the root log over the window;
    // pending (never ok) when neither the log nor the tokenUsage projection can be read
    const w0 = Date.now(); const u1 = await tokenUsage(r, sid); await sleep(120000); const u2 = await tokenUsage(r, sid)
    await r.checkNoRootTokens('no root tokens while blocked at the approval (2 min)', { from: w0, to: Date.now(), sid, usageBefore: u1, usageAfter: u2 })
    // the Now card must still be the approval. A question of the root in its place (L2-aw1 failure A) is the
    // product's fault and is recorded; the question is then answered the way a person would and the run goes on to
    // the approval, so the later assertions are still seen (item 2)
    const after = await paneState(r.page)
    const still = after.now?.kind === 'approval' && (await paneOffers(r.page, 'Approve design').catch(() => false))
    r.check(APPROVAL_STAYS_CHECK, still, still ? '' : `now=${after.now?.kind ?? 'none'}: ${(after.now?.text ?? '').slice(0, 200)}`, { on: 'product' })
    let offered = still
    if (!still) {
      await r.shot('approval-replaced', { pane: false }).catch(() => {})
      for (let i = 0; i < 3 && !offered; i++) {
        if ((await openQuestion(r.page)) !== null) {
          const a = await answerQuestion(r.page, QUESTION_ANSWER)
          r.note(`question in the place of the design approval answered as a person would ("${QUESTION_ANSWER.slice(0, 60)}..."): ${a.answered} answered, ${a.skipped} skipped${a.why ? ` (${a.why})` : ''}`)
        }
        offered = !!(await until(async () => {
          if ((await openQuestion(r.page)) !== null) return null
          const x = await paneState(r.page)
          return x.now?.kind === 'approval' && (await paneOffers(r.page, 'Approve design').catch(() => false)) ? true : null
        }, { timeout: left(120000), every: 3000 }))
        if (!offered && (await openQuestion(r.page)) === null) break
      }
    }
    if (offered) await click(r, 'Approve design')
    else r.check('the design approval can be given from the pane', false, `no "Approve design" in the pane after the question was answered (now=${(await paneState(r.page)).now?.kind ?? 'none'}); the run goes on without the approval`, { on: 'product' })
  } else {
    const why = gate?.kind === 'blocked' ? blockedWhy() ?? `blocked on a tool permission request: ${gate.b.text.slice(0, 160)}`
      : gate
        ? 'the run moved on to implementation without a design approval card'
        : blockedWhy() ?? `no design approval card and no implementation progress within ${APPROVAL_WAIT_MIN} min (last now: ${(await paneState(r.page)).now?.kind ?? 'none'})`
    if (process.env.RIG_DESIGN_SIGNOFF === '0') {
      const item9 = `${why}; set up with the defaults (Light), which ask for no sign-off (requests/A23.md item 9)`
      r.pending('design approval', item9, { on: 'product' })
      r.pending('no root tokens while blocked at the approval (2 min)', item9, { on: 'product' })
    } else {
      r.check('design approval', false, `${why} although the setup held a person's design sign-off`, { on: 'model' })
      r.check('no root tokens while blocked at the approval (2 min)', false, 'not exercised: no design approval card came', { on: 'product' })
    }
  }
  // the reading keeps its own time: whole-run deltas start here, the per-minute checks start at the left-alone part
  const health0 = await r.health(sid); const health0T = Date.now(); r.save('health-start.json', health0 ?? {})
  const mem0 = await memory(r)

  // ---- first forced error, self-healed (30 s backoff). The fault phases are kept short (6 min of work, then the
  // error; 3 min, then the second) so that most of the run's window is the left-alone part the D.2 budgets need.
  /** Sleeps `ms` while still answering permission requests and adding the minute rows. */
  const watchFor = async ms => { const end = Date.now() + ms; while (Date.now() < end) { const b = await blocked(); await addRow(b ? 'permission' : ((await paneState(r.page)).now?.kind ?? 'none')); await sleep(Math.min(10000, Math.max(0, end - Date.now()))) } }
  /** Waits (bounded) for the root to be making model requests and not to sit on a permission request. */
  const untilActive = async ms => until(async () => { const b = await blocked(); return !b && (await rootActive()) ? true : null }, { timeout: left(ms), every: 10000 })
  const RETRY_TEXT = /Retrying|attempt \d+ of \d+/iu
  await watchFor(left(6 * 60000)); await r.reattach()
  const SELF = 'first provider error self-healed (no paused card)'
  if (!(await untilActive(10 * 60000))) r.pending(SELF, `not exercised: the root made no model request in the 60 s before arming${blockedWhy() ? ` (${blockedWhy()})` : ''}`, { on: 'model' })
  else {
    r.note(`fault armed: ${JSON.stringify(await fault(r, { mode: 'status', status: 500, count: 6 }))}`)
    let retryShot = false
    const healed = await until(async () => {
      const s = await paneState(r.page); const f = await faultStats(r)
      if (!retryShot && RETRY_TEXT.test(s.text ?? '')) { retryShot = true; await r.shot('fault-1-retrying', { pane: true }) }
      await addRow(s.now?.kind ?? 'none')
      return f.armed.mode === 'off' && s.now?.kind !== 'paused' && s.now?.kind !== 'problem' ? s : null
    }, { timeout: left(10 * 60000), every: 10000 })
    r.check(SELF, !!healed, healed?.now?.kind ?? (blockedWhy() ?? ''), { on: 'product' })
  }

  // ---- second error held past the backoff: paused with Continue, Continue works
  await watchFor(left(3 * 60000)); await r.reattach()
  const PAUSED = 'second provider error ends in Paused with Continue'
  let paused = null
  if (!(await untilActive(10 * 60000))) r.pending(PAUSED, `not exercised: the root made no model request in the 60 s before arming${blockedWhy() ? ` (${blockedWhy()})` : ''}`, { on: 'model' })
  else {
    await fault(r, { mode: 'status', status: 500, count: 1000 })
    const tP = Date.now(); let retryShot = false
    const got = await until(async () => {
      const b = await blocked(); if (b && !b.closed) return { blocked: b }
      const s = await paneState(r.page)
      if (!retryShot && RETRY_TEXT.test(s.text ?? '')) { retryShot = true; await r.shot('fault-2-retrying', { pane: true }) }
      await addRow(b ? 'permission' : (s.now?.kind ?? 'none'))
      return s.now?.kind === 'paused' && s.now.buttons.some(x => /^Continue/u.test(x)) ? { s } : null
    }, { timeout: left(20 * 60000), every: 15000 })
    paused = got?.s ?? null
    if (!paused) lost += Date.now() - tP
    r.check(PAUSED, !!paused, paused ? `screen=${paused.screen} now=paused ${paused.now?.text?.slice(0, 120) ?? ''}` : (blockedWhy() ?? `not within ${Math.round((Date.now() - tP) / 60000)} min; last now: ${(await paneState(r.page)).now?.kind ?? 'none'}`), { on: 'product' })
    await r.shot('paused-continue', { pane: true })
    await fault(r, { mode: 'off' })
  }
  if (paused) {
    const btn = paused.now.buttons.find(b => /^Continue/u.test(b)); await click(r, btn)
    await waitPane(r, 'run continues after Continue', s => s.now?.kind !== 'paused', { on: 'product', timeout: left(300000), every: 5000 })
  }

  // ---- left alone until the run time is used up; only human gates may stop it. The host counters are sampled once a
  // minute (GET /api/aidlc/state) for the per-minute kit budgets of D.2. The first sample is a fresh reading taken
  // now, so every interval really is about one minute (health0 is older and spans the fault phases).
  // Each minute also records one series row (the Now kind and the snapshot's progress figure; the root model requests
  // are filled in from the log at the end) for "stops only at human gates", and, when the root log shows no compaction
  // since health0T by half of MIN, runs the manual /compact in the run session (the window may never fill on its own).
  const states = new Map()
  const samples = []
  const compactTries = []
  let compactSeen = null   // 'auto' | 'manual' once a compaction is in the window
  let rigFull = 0          // the rig's own full snapshot answers in the health0T..health1T window (hostBudgets takes them off)
  const busy = { next: null, done: false, maxLive: 0 }   // the busiest-window probes: once, in the minute after two agents are first live
  { await r.reattach(); const hs = await r.health(sid); if (hs) samples.push({ t: Date.now(), h: hs }) }
  if (lost) r.note(`${Math.round(lost / 60000)} min of failed waits given back to the left-alone part`)
  while ((Date.now() - t0 - lost) / 60000 < MIN && Date.now() < hardEnd) {
    // the minute's wait; the busiest-window probes take about 25 s of it, so the samples stay a minute apart
    if (busy.next && !busy.done) { busy.done = true; await r.reattach(); await busiestWindow(r, { since: t0, ...busy.next }); await sleep(33000) } else await sleep(60000)
    await r.reattach()
    const t = Date.now(), min = (t - t0) / 60000
    const hs = await r.health(sid); if (hs) samples.push({ t, h: hs })
    const perm = await blocked()
    const s = await paneState(r.page); const kind = perm ? 'permission' : (s.now?.kind ?? 'none')
    states.set(kind, (states.get(kind) ?? 0) + 1)
    const snapM = await r.snapshot(-1, sid).catch(() => null)
    if (snapM?.body?.full) rigFull++
    // agents from the session log (the snapshot route has no team block: L3-aw1)
    const liveNow = runningAgents(agentRecords(r, sid)).length
    busy.maxLive = Math.max(busy.maxLive, liveNow)
    if (!busy.done && liveNow >= 2) busy.next = { live: liveNow, min }
    series.push({ t, min: Math.round(min), now: kind, progress: progressOf(snapM?.body?.full?.tasks) })
    if (kind === 'approval') { await r.shot(`approval-${states.get('approval')}`, { pane: true }); await click(r, 'Approve design') }
    if (kind === 'question') r.note(`question at ${min.toFixed(0)} min: ${s.now.text.slice(0, 160)}`)
    if (kind === 'held') r.note('held state seen (logged, F.5 6a)')
    if (kind === 'done') break
    // the manual compaction: from half the run on, or as soon as a left-alone part cut short by failed waits is near its
    // end (L2-aw1 had 7 min left and never tried); only while the root is making requests (a compaction of an idle
    // root proves nothing about the loop going on)
    const aloneLeft = MIN - (Date.now() - t0 - lost) / 60000
    const due = min >= MIN / 2 ? aloneLeft >= COMPACT_TAIL_MIN : aloneLeft <= COMPACT_TAIL_MIN + 1
    if (!compactSeen && due && compactTries.length < COMPACT_TRIES && !HUMAN_GATES.has(kind) && (await rootActive())) {
      const ctNow = compactionTimes(r.records('compaction/', r.logPath(sid)))
      if (ctNow && ctNow.done.some(x => x >= health0T)) { compactSeen = 'auto'; r.note(`a compaction is already in the root log by ${min.toFixed(0)} min: no manual /compact`) }
      else {
        const res = await manualCompact(r, sid); compactTries.push({ min: Math.round(min), ...res })
        r.note(`manual /compact at ${min.toFixed(0)} min (no compaction in the root log since the approval reading): ${res.ok ? 'done' : 'not done'}, ${res.why}`)
        if (res.ok) compactSeen = 'manual'
      }
    }
  }
  r.save('now-kinds-per-minute.json', Object.fromEntries(states))
  if (!busy.done) r.pending(`${BUSIEST}: probes with two or more agents live`, `two agents were never live at once in a minute of the left-alone part that had another minute after it (most at once: ${busy.maxLive}); the probes ran only at the end of the run`, { on: 'model' })
  r.check('never paused or problem outside the forced errors', !states.has('problem') && (states.get('paused') ?? 0) === 0, Object.fromEntries(states), { on: 'product' })

  // ---- budgets (D.2)
  const hours = (Date.now() - t0) / 3600000
  const health1 = await r.health(sid); const health1T = Date.now(); r.save('health-end.json', health1 ?? {})
  // D.2 "Session log": the plugin:aidlc/* records of the run tree's logs since the run started, as stored lines, per
  // hour; and no such record of 16 KiB or more. Model messages, tool calls and results are not this budget's.
  {
    let weight = null; const unreadable = []
    for (const l of treeLogs(r.sessionLogs(), { from: t0, baseSid, rootSid: sid })) {
      const recs = r.records('plugin:aidlc/', l.path)
      if (Array.isArray(recs)) weight = aidlcLogWeight(recs, { from: t0, into: weight }); else unreadable.push(l.sid)
    }
    weight ??= aidlcLogWeight([])
    r.save('aidlc-log-weight.json', { hours, unreadable, ...weight })
    recordVerdicts(r, aidlcLogVerdicts(weight, hours, { unreadable }))
    const folder = (r.sessionLogBytes() - bytes0) / Math.max(hours, 0.01) / 1024
    r.note(`session log folder of the lane grew ${folder.toFixed(0)} KB per hour as stored (every session, every record type, compressed): information, not the D.2 figure`)
  }
  // the window's model requests across the run tree (the idle rule of hostBudgets)
  const winReq = (() => { const tr = treeRequestTimes(r.sessionLogs(), p => { const a = r.records('assistant/message', p); return Array.isArray(a) ? a.map(x => x.time ?? 0) : null }, { from: t0, baseSid, rootSid: sid }); return tr.times === null ? null : tr.times.filter(x => x >= health0T && x <= health1T).length })()
  hostBudgets(r, { health0, health0T, health1, health1T, samples, sid, rigFull, requests: winReq })
  // tool permission requests: each one with its command (the model's choice), and shown as "Needs you" (the pane's)
  r.save('permission-requests.json', perms)
  r.check('no tool permission request held the run (each one rejected as the person would, never granted)', perms.length === 0, perms.length ? perms.slice(0, 5).map(p => `${p.min} min: ${p.text.slice(0, 120)}${p.closed ? '' : ' (stayed open)'}`).join(' ; ') : '', { on: 'model' })
  if (perms.length) r.check('every tool permission request is shown as "Needs you" in the pane', perms.every(p => p.shown), perms.filter(p => !p.shown).map(p => `${p.min} min: ${p.text.slice(0, 80)}`).join(' ; ') || `${perms.length} shown`, { on: 'product' })

  // ---- stops only at human gates, and the loop across compaction (F.2 L2), from the logs and the series.
  // The stop check counts model requests across the run's whole tree: the root hands task work to child agents and
  // waits on them (MASTER-PLAN A item 12), so a child building a task for ten minutes is the run going on. The loop
  // across compaction (its part 3 is about the root) keeps the root-only times.
  const rootLog = r.logPath(sid)
  const readTimes = p => { const a = r.records('assistant/message', p); return Array.isArray(a) ? a.map(x => x.time ?? 0) : null }
  const tree = treeRequestTimes(r.sessionLogs(), readTimes, { from: t0, baseSid, rootSid: sid })
  const requestTimes = tree.root ?? (rootLog ? readTimes(rootLog) : null)
  if (tree.unreadable.length) r.note(`model requests of the run tree not readable from ${tree.unreadable.length} log(s): ${tree.unreadable.join(', ')}`)
  r.note(`run tree: ${tree.logs} session log(s) written since the run started (the root and ${tree.children} other, the baseline left out)`)
  const rows = withRequests(series, tree.times, t0)
  const rootRows = withRequests(series, requestTimes, t0)
  r.save('minutes.json', rows.map((e, i) => ({
    min: e.min, t: e.t, now: e.now, requests: e.perMinute, requestsTotal: e.requests, requestsRoot: rootRows[i].perMinute, requestsRootTotal: rootRows[i].requests,
    boxes: e.progress?.boxes ?? null, complete: e.progress?.complete ?? null, gates: e.progress?.gates ?? null,
  })))
  const gateName = 'stops only at human gates (no 10 min without a model request in the run tree and without progress outside approval, question, a permission request or done)'
  const span = rows.length >= 2 ? (rows.at(-1).t - rows[0].t) / 60000 : 0
  if (rows.length < 2 || span < GATE_ROWS_MIN) r.pending(gateName, `${rows.length} per-minute rows over ${Math.round(span)} min from the setup on (need ${GATE_ROWS_MIN} min)`, { on: 'script' })
  else {
    const stops = stoppedStretches(rows)
    const sure = stops.filter(x => x.sure)
    const fmt = x => `${Math.round((x.from - t0) / 60000)}-${Math.round((x.to - t0) / 60000)} min (${x.minutes} min, now: ${x.now.join('/')})`
    if (sure.length) r.check(gateName, false, `stopped outside a human gate: ${sure.map(fmt).join('; ')}`, { on: 'model' })
    else if (stops.length) r.pending(gateName, `request count or progress unreadable in ${stops.map(fmt).join('; ')}`, { on: 'script' })
    else r.check(gateName, true, `${rows.length} minutes, ${tree.times === null ? '?' : rows.at(-1).requests} model requests in the run tree (root ${requestTimes === null ? '?' : rootRows.at(-1).requests}, ${tree.children} other logs)`, { on: 'model' })
  }
  const ct = compactionTimes(r.records('compaction/', rootLog))
  const compTimes = ct === null ? null : ct.done.filter(x => x >= health0T && x <= health1T)
  if (ct?.errored) r.note(`${ct.errored} compaction(s) in the root log ended with an error (not counted as compactions for the loop check)`)
  const readStates = [...(health0 ? [{ t: health0T, h: health0 }] : []), ...samples, ...(health1 ? [{ t: health1T, h: health1 }] : [])]
  const served = remindersServed(readStates.map(x => x.h), (h, n) => r.counter(h, n))
  const readings = readStates.map(x => ({ t: x.t, comp: reminderCount(x.h, 'reminderCompactions', (h, n) => r.counter(h, n), served), inj: r.counter(x.h, 'reminderInjections') }))
  const why = compTimes === null ? 'compaction records not readable from the root session log'
    : compactSeen === 'manual' ? 'manual /compact reported success but no compaction/end record is in the root log window'
    : compactTries.length ? `no compaction: manual /compact not done (${compactTries.map(x => `${x.min} min: ${x.why}`).join('; ')})`
      : `no compaction in the window and no manual /compact tried (the left-alone part ended before ${Math.round(MIN / 2)} min, or fewer than ${COMPACT_TAIL_MIN} min were left, or a human gate was up)`
  const across = loopAcrossCompaction({ compTimes: compTimes ?? [], readings, requestTimes, series: rows, endT: health1T, why })
  r.save('compaction.json', { seen: compactSeen, tries: compactTries, ...across })
  const acrossName = 'the loop keeps going across compaction (the compaction re-injection advanced across it; a root model request and progress after the last one)'
  if (across.status === 'pending') r.pending(acrossName, across.detail, { on: 'script' })
  else r.check(acrossName, across.status === 'ok', { ...across.detail, manual: compactSeen === 'manual' }, { on: 'product' })
  // cache share: the session log's usage (input + cache reads per request) first, the projection cache second; the
  // comparison with the baseline is made after the third round of each (D.2), never over a cold start
  const logShare = async s => { const m = await r.modelRequests({ sid: s }); return m && m.input + m.cacheRead > 0 ? m.cacheRead / (m.input + m.cacheRead) : null }
  const share = (await logShare(sid)) ?? cacheShare(await tokenUsage(r, sid))
  const base = (await logShare(baseSid)) ?? baseShare
  const after3 = x => { const p = r.logPath(x); const m = p ? r.records('assistant/message', p) : null; const tt = p ? r.records('turn/', p) : null; return Array.isArray(m) && Array.isArray(tt) ? shareAfterRound(m, tt) : null }
  const cmp = cacheCompareVerdict(after3(sid), after3(baseSid))
  if (share === null) r.pending('prompt cache share at least 70 %', 'usage not readable from the session log or the projection cache', { on: 'script' })
  else r.check('prompt cache share at least 70 %', share >= 0.7, `${(share * 100).toFixed(1)}%`, { on: 'product' })
  // the comparison needs a plain baseline of the same length (D.2): one that was not plain, or ended early, fails it;
  // one whose plainness is unproven (log not readable) is pending, never a pass (a definite fail goes first)
  const CMP = 'cache share within 5 points of the plain baseline'
  if (basePlain === false) r.check(CMP, false, { aidlc: share, baseline: base, why: 'the baseline session was not plain (see the plain check)' }, { on: 'product' })
  else if (!baseComplete) r.check(CMP, false, { aidlc: share, baseline: base, why: `the baseline ran ${bl.minutes} of its ${BASE_MIN} min: ${bl.ended ?? 'stopped early'}` }, { on: 'script' })
  else if (basePlain !== true) r.pending(CMP, { aidlc: share, baseline: base, why: 'the baseline was not proven plain (log not readable; see the plain check)' }, { on: 'script' })
  else if (cmp.verdict === 'pending') r.pending(CMP, { ...cmp.detail, wholeRun: { aidlc: share, baseline: base } }, { on: 'script' })
  else r.check(CMP, cmp.verdict === 'ok', { ...cmp.detail, wholeRun: { aidlc: share, baseline: base } }, { on: 'product' })
  const text = await transcript(r)
  const stateRows = (text.match(/AIDLC state/gu) ?? []).length
  // "Injected context" is the chat's generic label of any context-only group (runtime context and skill catalog
  // snapshots too): only a row whose text names AIDLC's stable section counts; every matched row is saved with a
  // picture, and the baseline session's count of the generic rows is read for comparison (L2-aw1). The rows are read
  // inside the foreground session's column only (lib/app.mjs contextRows): the baseline session stays mounted, hidden
  const inj = contextRowsOf(await contextRows(r.page).catch(() => []))
  if (inj.generic.length) await r.shot('injected-context-rows').catch(() => {})
  let baseGeneric = null
  if (await selectSession(r.page, baseSid).catch(() => false)) {
    await sleep(1500)
    baseGeneric = contextRowsOf(await contextRows(r.page).catch(() => [])).generic.length
    await selectSession(r.page, sid).catch(() => false); await sleep(1000)
  }
  r.save('injected-context-rows.json', { aidlc: inj, baselineGeneric: baseGeneric })
  r.check('no "Injected context" row for the stable section', inj.stable.length === 0, `${inj.stable.length} row(s) naming the AIDLC section; ${inj.generic.length} generic "Injected context" row(s) here, ${baseGeneric ?? '?'} in the baseline session`, { on: 'product' })
  // rows <= injections (= state changes + compactions + forced, checked in hostBudgets); the host total covers the
  // whole session, which is the only AIDLC-active one of this host start
  const injTotal = r.counter(health1, 'reminderInjections')
  if (injTotal === null) r.pending('no more "AIDLC state" rows than state reminder injections', 'reminderInjections not readable', { on: 'product' })
  else r.check('no more "AIDLC state" rows than state reminder injections', stateRows <= injTotal, { rows: stateRows, injections: injTotal }, { on: 'product' })
  // memory: the page heap holds the transcript too, so it is reported; the pane is judged on its own detached nodes
  const mem1 = await memory(r)
  r.save('memory.json', { start: mem0, end: mem1 })
  r.note(`page memory after collection (information; the transcript is in it): heap ${mem0.usedMB} MB to ${mem1.usedMB} MB, page nodes ${mem0.nodes} to ${mem1.nodes}, pane nodes ${mem0.paneNodes} to ${mem1.paneNodes}`)
  recordVerdicts(r, paneMemoryVerdict(mem0, mem1))
  // D.2 "agentActivity: at most one frame per committed event" has no live check: the rig does not tap the control
  // stream. The row stands on B16's and A12's fold tests (RIG.md "Budgets without a live check")
  r.note('D.2 agentActivity frame count: not measured live (proven by the fold tests of B16 and A12 only; RIG.md)')
  await probeNow(r, 'end of the long run', { since: t0 })
  await r.shot('end', { pane: true })
  const snap = await r.snapshot(-1, sid)
  r.save('snapshot-end.json', { status: snap.status, rev: snap.body?.rev ?? null, epoch: snap.body?.epoch ?? null, health: snap.body?.full?.health ?? null })
  await waitIdle(r.page, { timeout: 1000, settle: 0 })
}
