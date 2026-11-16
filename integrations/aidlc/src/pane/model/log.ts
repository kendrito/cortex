/**
 * The activity list (5.8 Activity, inspector "Recent"): the mockup's event log (logE), rebuilt from
 * durable data and kept between derives, because the event log only grows while the snapshot holds
 * the present state only. Each derive words the lines the snapshot proves (history starts, retries
 * and failures, handoff edges, task gate lines with their retry history, closed tasks, the open
 * approval, the run's end) and keeps the lines it showed before, so a gate's "checking" line, an
 * approval request and the lines only a change shows ("Design approved by you", a parked unit)
 * stay after their state has moved on. A first snapshot taken mid-campaign (the page loaded again)
 * words what it finds already done: the approved campaign design and the units parked so far. Newest first, stable keys, capped at 60 like the mockup.
 *
 * Lines at the same time are ordered as the mockup's scripts log them: agent lines, then handoffs,
 * then closed tasks (each task's gate lines in lifecycle order, then its close line), then the
 * open tasks (the newest task first, each in lifecycle order), unit lines, your lines, the run's end.
 * That is the order of one snapshot alone (the first paint). Later a line already shown keeps its
 * time and place (the mockup never reorders: its log only prepends), so a task that closes leaves
 * its lines where they are and its close line heads them when it shares their time.
 * Task lines are the work gates (Implementation to Deploy readiness): Intake, Design, Planning and
 * Audit results are plan and run checks the mockup never logs per task; only their failures are.
 */

import type { AgentSegment, AidlcSnapshot, Campaign, GateKey, GateStatus, Iso, Task } from '../../contract/index.js'
import type { AgentInfo } from './agents.js'
import { campaignApproved } from './campaign.js'
import { LOG } from './copy.js'
import { fmtClock, toMs } from './format.js'
import type { LogEntry } from './types.js'
import { GATES, roleName, stationName } from './vocab.js'

export const LOG_CAP = 60

/**
 * One line before it is worded: the text is made only for the lines that survive the cap and are
 * not kept already (D.1). `bare`: a failure line worded without its detail.
 */
interface RawEntry { key: string; at: number; kind: LogEntry['kind']; ord: number; text: () => string; bare: boolean }
/** A line shown before, with its place among lines of the same time (`bare`: a failure line without detail). */
export interface KeptEntry { readonly entry: LogEntry; readonly ord: number; readonly bare?: boolean }

/** What the activity list keeps between derives (ModelMemo.logKeep). */
export interface LogKeep {
  readonly scope: string | null                     // the run the kept lines belong to
  readonly entries: readonly KeptEntry[]            // the last list, newest first
  readonly approval: string | null                  // the design approval asked for and not yet approved (or null)
  readonly approvalAt: number | null                // a carried approval: the time it closed by (the newest line before it), else null
  readonly asked: { readonly key: string; readonly at: number } | null // the design approval request line already logged for this run: key and time (or null)
  readonly parked: ReadonlySet<string> | null       // parked units already seen (null: none seen yet)
}

export const EMPTY_LOG_KEEP: LogKeep = { scope: null, entries: [], approval: null, approvalAt: null, asked: null, parked: null }

/** Groups of lines that share a time, oldest first (see the header). G_BEFORE: what the first snapshot found already done. */
const G_BEFORE = 0, G_AGENT = 1, G_HANDOFF = 2, G_CLOSED = 3, G_OPEN = 4, G_UNIT = 5, G_ASKED = 6, G_APPROVED = 7, G_END = 8
/** The span of one group's places (a higher place sorts above among lines of the same time). */
const ORD = 2 ** 32
/**
 * Task lines get a place that is a function of the line itself, never of how many lines other tasks
 * made in this derive, so a line made again keeps its place and same-time lines never swap when
 * another task gains or loses a line (requests/A08c.md item 13): group, then the task's slot (plan
 * order for closed tasks, the reverse for open ones), then the gate (lifecycle order), then the line
 * within the gate (check of attempt 1, its result, check of attempt 2, ...), and the close line after
 * every gate line of its task.
 */
const TASK_SLOTS = 2 ** 20, TASK_SPAN = 1024, GATE_SPAN = 64
/** A host stamps the events of one step a few ms apart, after the snapshot's own time. */
const STEP_SLACK_MS = 1000

type Push = (group: number, key: string, at: number | null, text: () => string, kind: LogEntry['kind'], bare?: boolean) => void
/** A line with its place given (task lines). */
type Put = (ord: number, key: string, at: number | null, text: () => string, kind: LogEntry['kind']) => void

const WORK: ReadonlySet<GateKey> = new Set<GateKey>(['implementation', 'validation', 'integration', 'deployment'])
/**
 * Phases up to the approval. A design approval that closed while the run is still here is not
 * approved yet: the host reads the phase from the kit state file apart from the approvals record, so
 * the phase may lag behind, and request changes goes back to design. It is carried until the run
 * moves past it (approved) or a new approval opens (replaces it).
 */
const UP_TO_APPROVAL: ReadonlySet<string | null> = new Set<string | null>([null, 'intake', 'design', 'approval'])

/**
 * The activity list of a snapshot, merged with the lines kept from before (`keep`, from the last
 * derive; EMPTY_LOG_KEEP on the first paint). Returns the list and what to keep for the next derive.
 * Deriving again from the returned keep and the same snapshot gives the same list.
 */
export function deriveLog(snapshot: AidlcSnapshot | null, agents: readonly AgentInfo[], keepIn: LogKeep): { log: LogEntry[]; keep: LogKeep } {
  if (!snapshot) return { log: [], keep: keepIn }
  const scope = snapshot.run?.id ?? null
  const snapAt = toMs(snapshot.at)
  const keep = keepIn.scope === scope ? keepIn : EMPTY_LOG_KEEP
  const raw: RawEntry[] = []
  const counters = new Map<number, number>()
  const push: Push = (group, key, at, text, kind, bare = false) => {
    if (at == null) return
    const n = (counters.get(group) ?? 0) + 1
    counters.set(group, n)
    raw.push({ key, at, kind, ord: group * ORD + n, text, bare })
  }
  const put: Put = (ord, key, at, text, kind) => { if (at != null) raw.push({ key, at, kind, ord, text, bare: false }) }
  const byId = new Map(agents.map(a => [a.id, a]))
  // An agent's name: the drawn agent's, else its newest history segment's (a handoff names agents by id).
  let shownName: Map<string, string> | null = null
  const nameOf = (id: string, display?: string) => {
    const known = byId.get(id)?.name ?? display
    if (known != null) return known
    shownName ??= new Map(snapshot.team.history.map(h => [h.agentId, h.display]))
    return shownName.get(id) ?? roleName(id, null, snapshot.team.registry)
  }

  // Agents: first start, later attempts, failures (history order), then spawns not recorded yet.
  // A failure is worded with the agent's error only when it is the agent's newest segment and the
  // agent is failed now (the error belongs to that attempt; the contract's segments carry none);
  // otherwise without detail, and the merge keeps whatever the line said when it was first shown.
  const newest = new Map<string, AgentSegment>()
  for (const h of snapshot.team.history) newest.set(h.agentId, h)
  const seen = new Map<string, number>()
  const failures = new Map<string, number>()
  for (const h of snapshot.team.history) {
    const n = (seen.get(h.agentId) ?? 0) + 1
    seen.set(h.agentId, n)
    const from = toMs(h.from)
    const failedBefore = failures.get(h.agentId) ?? 0
    if (n === 1) push(G_AGENT, `start:${h.agentId}`, from, () => LOG.started(nameOf(h.agentId, h.display), stationName(h.station)), 'agent')
    else if (failedBefore > 0 && h.outcome !== 'moved') push(G_AGENT, `start:${h.agentId}:${String(n)}`, from, () => LOG.startedAttempt(nameOf(h.agentId, h.display), failedBefore + 1), 'agent')
    if (h.outcome === 'failed') {
      failures.set(h.agentId, failedBefore + 1)
      const own = byId.get(h.agentId)
      const detail = newest.get(h.agentId) === h && own?.status === 'failed' ? own.lastError ?? '' : ''
      push(G_AGENT, `fail:${h.agentId}:${String(n)}`, toMs(h.to), () => LOG.failed(nameOf(h.agentId, h.display), detail), 'agent', detail === '')
    }
  }
  for (const a of agents) if (!seen.has(a.id)) {
    push(G_AGENT, `start:${a.id}`, a.startedAt, () => LOG.started(a.name, stationName(a.station)), 'agent')
    if (a.status === 'failed') push(G_AGENT, `fail:${a.id}:1`, a.endedAt, () => LOG.failed(a.name, a.lastError ?? ''), 'agent', !a.lastError)
  }
  for (const e of snapshot.team.edges) if (e.kind === 'handoff') push(G_HANDOFF, `hand:${e.from}:${e.to}:${e.at}`, toMs(e.at), () => LOG.handoff(nameOf(e.from), nameOf(e.to)), 'agent')

  // Tasks: closed ones in plan order, then open ones newest first.
  const tasks = snapshot.tasks ?? []
  let down: KitDown | null = null
  if (!snapshot.kit.ok) {
    let index: Map<string, number> | null = null
    down = {
      first: keep.entries.length === 0,
      kept: key => (index ??= new Map(keep.entries.map((k, i) => [k.entry.key, i]))).get(key),
      // the newest kept line whose key starts with `prefix` (entries are newest first)
      keptPrefix: prefix => { const i = keep.entries.findIndex(k => k.entry.key.startsWith(prefix)); return i < 0 ? undefined : i },
    }
  }
  // A closed task whose lines at its close time are on screen in the open group (it closed after
  // they were shown) keeps that block: its close line, and any line it makes new, take the block's
  // places, so the close line heads its own lines and nothing moves (requests/A08c.md item 13). The
  // block is found from the kept places (`openBase`: built once per derive from the at most 60 kept
  // lines, and only when a task is closed), so deriving again from the returned keep is the same.
  let openBlock: Map<string, number> | null = null
  const openBase = (id: string, at: number): number | undefined => {
    if (openBlock === null) {
      openBlock = new Map<string, number>()
      for (const k of keep.entries) {
        if (Math.floor(k.ord / ORD) !== G_OPEN || !k.entry.key.startsWith('gate:')) continue
        if (snapAt != null && k.entry.at >= snapAt + STEP_SLACK_MS) continue
        const key = k.entry.key
        // the block's base: the line's place less its gate and line slots (ORD is a multiple of TASK_SPAN)
        openBlock.set(`${key.slice(5, key.indexOf(':', 5))}@${String(k.entry.at)}`, k.ord - (k.ord % TASK_SPAN))
      }
    }
    return openBlock.get(`${id}@${String(at)}`)
  }
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i]!
    const slot = Math.min(i, TASK_SLOTS - 1)
    if (t.status === 'complete') {
      const closedAt = closeTime(t)
      const open = closedAt > 0 && keep.entries.length > 0 ? openBase(String(t.id), closedAt) : undefined
      taskLines(t, open ?? G_CLOSED * ORD + slot * TASK_SPAN, closedAt, down, put)
    } else taskLines(t, G_OPEN * ORD + (TASK_SLOTS - 1 - slot) * TASK_SPAN, 0, down, put)
  }

  // Your lines: the approval the Now card asks for (a question logs nothing, as in the mockup). The
  // design approval request is logged once per run (mockup: only the original approval step logs it;
  // the revised approval after Request changes logs nothing): while `asked` names the line already
  // logged, nothing is pushed and the kept line stands with its own time. A replay to a step before
  // the logged request (its time 1 s or more newer than this snapshot) frees `asked` again, judged
  // from the time kept with it, whether or not the line itself is still among the kept 60; a replay
  // back to the approval step itself, after the line was pushed out, logs the same line again.
  const campaign = snapshot.campaign != null || snapshot.run?.kind === 'translation'
  let approval: string | null = null
  let askedLine = keep.asked
  if (askedLine != null && snapAt != null && askedLine.at >= snapAt + STEP_SLACK_MS) askedLine = null
  if (snapshot.now?.kind === 'approval') {
    const kind = (snapshot.approvals.find(x => x.kind === 'design') ?? snapshot.approvals[0])?.kind ?? 'design'
    const key = `appr:${snapshot.now.key}`
    const asked = toMs(snapshot.now.at)
    if (kind !== 'design') push(G_ASKED, key, asked, () => LOG.approvalRequested(kind, campaign), 'you')
    else {
      if (askedLine == null && asked != null) {
        push(G_ASKED, key, asked, () => LOG.approvalRequested(kind, campaign), 'you')
        askedLine = { key, at: asked }
      } else if (askedLine != null) {
        // Logged before but no longer kept (60 newer lines pushed it out, then a replay dropped
        // those): the same line again, with its own key and time. The cap drops it again unless the
        // newer lines are gone, so it never comes back above them.
        const line = askedLine
        if (!keep.entries.some(x => x.entry.key === line.key)) push(G_ASKED, line.key, line.at, () => LOG.approvalRequested(kind, campaign), 'you')
      }
      approval = `${key}@${String(asked ?? snapAt ?? 0)}`
    }
  }
  // A design approval asked for before and closed since: carried while the run is still up to the
  // approval (a lagging phase, or request changes), approved once the run moved past it (mockup
  // approveCore); after its line it is dropped, so it is approved once. The line is dated before the
  // events of the snapshot that first showed the approval closed (the mockup approves before the
  // next step runs): at the newest line kept before that snapshot, at most that snapshot's time, so
  // it sorts above "Design approval requested" (same-time order) and below every line of the new step.
  let approvalAt: number | null = null
  if (!approval && keep.approval) {
    const closedBy = keep.approvalAt ?? before(keep.entries[0]?.entry.at, snapAt)
    if (UP_TO_APPROVAL.has(snapshot.run?.phase ?? null)) { approval = keep.approval; approvalAt = closedBy }
    else push(G_APPROVED, `approved:${keep.approval}`, closedBy, () => LOG.approvedByYou, 'you')
  }
  // Units parked since the last snapshot (the contract has no time for them: the snapshot's).
  let parked = keep.parked
  const units = snapshot.campaign?.parked ?? []
  if (parked === null) {
    // The first snapshot that carries the campaign (a page loaded again mid-run): the units parked
    // before it have no time of their own, so they are seeded without a line each, and the list
    // says what this snapshot found already done instead of reading empty: the approved campaign
    // design (at its own time when the block carries one, else worded "earlier" at the snapshot's)
    // and how many units are parked so far. Both sit below every other line of their time and are
    // kept like any line; a unit parked later gets its own line. A general run has no campaign
    // block and keeps `parked` null.
    const c = snapshot.campaign
    if (c != null) {
      parked = new Set(units.map(u => u.id))
      if (campaignApproved(c)) {
        const approvedAt = toMs((c as Campaign & { design_approved_at?: Iso | null }).design_approved_at ?? null)
        push(G_BEFORE, 'approved:before', approvedAt ?? snapAt, () => LOG.campaignDesignApproved(approvedAt != null), 'you')
      }
      const count = Math.max(units.length, c.totals.parked)
      if (count > 0) push(G_BEFORE, 'park:before', snapAt, () => LOG.unitsParkedSoFar(count), 'gate')
    }
  }
  else if (units.some(u => !parked!.has(u.id))) {
    const next = new Set(parked)
    for (const u of units) if (!next.has(u.id)) { next.add(u.id); push(G_UNIT, `park:${u.id}`, snapAt, () => LOG.unitParked(u.name, u.bridge), 'gate') }
    parked = next
  }
  // The run's end.
  // A run closed while its campaign is not done (the evidence does not pass yet, a last check
  // still to run) logs no end line: "Campaign complete" is written when the campaign is done.
  const run = snapshot.run
  if (run?.state === 'finished' && runComplete(snapshot)) {
    const every = snapshot.health.check.failing_hard.length === 0
    push(G_END, `end:${run.id}`, toMs(run.ended_at), () => (campaignRun(snapshot) ? LOG.campaignComplete : LOG.runComplete(every)), 'task')
  }

  // Merge with the lines kept from before, newest first. A line already shown keeps its words (the
  // mockup logs a line once; the facts it was worded from may be gone: a retried agent's error, the
  // names of agents that left), its first time and its place among lines of that time (the mockup
  // only prepends: a source that stamps an unchanged line again, such as a gate still running, or a
  // task that closed since, must not re-sort lines on screen). Made again or only kept (a running
  // check no longer made), a shown line sorts exactly where it did, so same-time lines never swap or
  // mix across tasks. A kept failure line without detail takes fresh words that carry one, with its
  // first time and place. A kept line newer than this snapshot's step belongs to another run of the
  // same id (a scenario replayed from an earlier step): it goes. Among lines of the same time and
  // place a line made now sorts above a kept one (a gate's result above its check).
  const fresh = new Map(raw.map(r => [r.key, r]))
  let keptByKey: Map<string, KeptEntry> | null = null
  const all: (RawEntry | KeptEntry)[] = raw
  for (const k of keep.entries) {
    if (snapAt != null && k.entry.at >= snapAt + STEP_SLACK_MS) continue
    const again = fresh.get(k.entry.key)
    if (again) {
      (keptByKey ??= new Map<string, KeptEntry>()).set(k.entry.key, k)
      again.at = k.entry.at          // a line made again sorts at its first time
      again.ord = k.ord              // and at its first place
    } else all.push(k)
  }
  const atOf = (x: RawEntry | KeptEntry) => ('entry' in x ? x.entry.at : x.at)
  all.sort((x, y) => atOf(y) - atOf(x) || y.ord - x.ord)
  const n = Math.min(LOG_CAP, all.length)
  const out: LogEntry[] = new Array<LogEntry>(n)
  const kept: KeptEntry[] = new Array<KeptEntry>(n)
  for (let i = 0; i < n; i++) {
    const x = all[i]!
    if ('entry' in x) { out[i] = x.entry; kept[i] = x; continue }
    const was = keptByKey?.get(x.key)
    if (was && !(was.bare === true && !x.bare)) {
      out[i] = was.entry
      kept[i] = was                  // `x.ord` is `was.ord` (set in the merge above)
      continue
    }
    // A kept failure line without detail takes new words and keeps its first time and place (`x.at`, `x.ord`).
    const entry: LogEntry = { key: x.key, at: x.at, time: was ? was.entry.time : fmtClock(x.at), text: x.text(), kind: x.kind }
    out[i] = entry
    kept[i] = { entry, ord: x.ord, bare: x.bare }
  }
  return { log: out, keep: { scope, entries: kept, approval, approvalAt, asked: askedLine, parked } }
}

/**
 * Whether the snapshot shows a complete run: the run is finished and, when it has a live campaign
 * (a campaign block that is neither cancelled nor stopped by the person), that campaign reached
 * stage done. The host can close a translation run before the campaign is done (the evidence does
 * not pass G-VAL yet, a hold, a last check that could not run); the chip, the end line of the
 * activity list and the announcement then never read Done or complete beside the Now card that
 * says so. A general run, a stopped or cancelled campaign and a translation run without a block
 * follow the run state alone.
 */
/**
 * Whether the run that ended was a campaign: a live campaign block (neither cancelled nor stopped by
 * the person), or a translation run without a block. An in-place refactor campaign runs under a
 * general run, so the block decides, never `run.kind` alone.
 */
export function campaignRun(snapshot: AidlcSnapshot | null | undefined): boolean {
  const c = snapshot?.campaign
  if (c != null) return c.stage !== 'cancelled' && snapshot?.detect?.stopped !== true
  return snapshot?.run?.kind === 'translation'
}

export function runComplete(snapshot: AidlcSnapshot | null | undefined): boolean {
  if (snapshot?.run?.state !== 'finished') return false
  const c = snapshot.campaign
  if (c == null || c.stage === 'cancelled' || snapshot.detect?.stopped === true) return true
  return c.stage === 'done'
}

/**
 * Whether a campaign block proves its design was approved: the engine translates nothing before the
 * approval, so a stage past design proves it, and a paused or cancelled campaign (stages that hide
 * where it stood) proves it once any unit was captured or went further.
 */

/** The earlier of a kept line's time and the snapshot's (either may be missing). */
function before(kept: number | undefined, snapAt: number | null): number | null {
  if (kept == null) return snapAt
  return snapAt == null ? kept : Math.min(kept, snapAt)
}

/** While the kit is down: whether this is the run's first paint, and a kept line's place (0 = newest). */
interface KitDown { readonly first: boolean; kept(key: string): number | undefined; keptPrefix(prefix: string): number | undefined }

/**
 * One task's lines in lifecycle order: earlier failed attempts and the current line per gate, then
 * the close line. While the kit is down a gate it was checking reads "unknown" (mockup kit timeout:
 * running gates become unknown without a log line), so its line stays the check it was, but only
 * when a kept line shows that check: its newest kept line is the check (which then stays as kept,
 * with its time). On the first paint nothing is kept, so the unknown gate in flight (an open task's
 * first work gate not done) makes no line at all, never an invented check. A gate that read unknown before the outage, or whose check was never seen, keeps its
 * unknown result (mockup: Task 44 Deploy readiness "No result"). The close line claims "every gate"
 * only when all eight passed and "every hard gate" only when every hard gate passed.
 */
function taskLines(t: Task, base: number, closedAt: number, down: KitDown | null, put: Put): void {
  let every = true                 // all eight gates passed
  let hard = true                  // every hard gate passed (a pass or a pass with a warning)
  let flight = t.status === 'in_progress' || t.status === 'review'  // still looking for the gate in flight
  const id = String(t.id)
  for (const info of GATES) {
    const g = t.gates.find(x => x.key === info.key)
    if (!g) { every = false; hard = false; flight = false; continue }
    if (g.status !== 'pass') every = false
    if (g.state === 'hard' && g.status !== 'pass' && g.status !== 'warn') hard = false
    // The task's gate in flight: its first work gate not done (every earlier work gate passed or is
    // off). Intake, Design, Planning and Audit are plan and run checks, never a task's check in flight.
    const inFlight = flight && WORK.has(info.key) && g.status !== 'pass' && g.status !== 'warn' && g.status !== 'skip'
    if (inFlight) flight = false
    const at = toMs(g.as_of)
    // The gate's lines in the order they happen: check of attempt a at 2a - 2, its result at 2a - 1.
    const gateBase = base + info.index * GATE_SPAN
    const place = (slot: number) => gateBase + Math.max(0, Math.min(GATE_SPAN - 1, slot))
    let lastFailed = 0
    for (const p of g.previous) {
      if (p.attempt > lastFailed) lastFailed = p.attempt
      put(place(2 * p.attempt - 1), `gate:${id}:${info.key}:fail${String(p.attempt)}`, toMs(p.at), () => LOG.gateFailedAttempt(t.id, info.name), 'gate')
    }
    const attempt = g.previous.length + 1
    // The current line's place follows the newest failed attempt even when the history was cut short.
    const placeAt = Math.max(attempt, lastFailed + 1)
    let status: GateStatus = g.status
    if (down && status === 'unknown' && WORK.has(info.key)) {
      // First paint: nothing in the snapshot proves a check was running (the host sends a running
      // check as status running, never unknown), so no check line is invented, not even for the gate
      // in flight (the kit may never have run at all, Python missing from the start): that gate makes
      // no line. Any other unknown gate (a task not started, a gate after the one in flight, a closed
      // task) keeps its unknown result, and a gate never checked has no time and makes no line.
      if (down.first) { if (inFlight) continue }
      else {
        const run = down.keptPrefix(`gate:${id}:${info.key}:run${String(attempt)}@`)
        const unknown = down.kept(`gate:${id}:${info.key}:unknown`)
        if (run != null && (unknown == null || run < unknown)) continue
      }
    }
    if (!lineFor(info.key, status)) continue
    // A running gate's line is keyed by its check time too: a gate checked again (a new `as_of`, the
    // time the check ran; the host keeps it while the result reads the same) is a line of its own,
    // as the mockup logs every check (tGate).
    if (status === 'running') put(place(2 * placeAt - 2), `gate:${id}:${info.key}:run${String(attempt)}@${g.as_of ?? ''}`, at, () => (g.previous.length ? LOG.gateRetrying(t.id, info.name, attempt) : LOG.gateChecking(t.id, info.name)), 'gate')
    else {
      const st = status
      put(place(2 * placeAt - 1), `gate:${id}:${info.key}:${st === 'fail' ? 'fail' + String(attempt) : st}`, at, () => LOG.gateResult(t.id, info.name, st), 'gate')
    }
  }
  // The close time is the newest gate time of the task (`closeTime`); the line sits above all of the
  // task's gate lines.
  if (t.status === 'complete') put(base + GATES.length * GATE_SPAN, `task:${id}`, closedAt || null, () => LOG.taskClosed(t.id, every, hard), 'task')
}

/** A closed task's close time: the newest time of its gates (0 when none has one). */
function closeTime(t: Task): number {
  let closedAt = 0
  for (const info of GATES) {
    const at = toMs(t.gates.find(x => x.key === info.key)?.as_of)
    if (at != null && at > closedAt) closedAt = at
  }
  return closedAt
}

/** Whether a gate's current state is a line: any state but pending for the work gates, a failure for the others. */
function lineFor(key: GateKey, status: GateStatus): boolean {
  if (status === 'pending') return false
  return WORK.has(key) || status === 'fail'
}

/** The activity list of one snapshot alone (nothing kept from before). */
export function buildLog(snapshot: AidlcSnapshot | null, agents: readonly AgentInfo[]): LogEntry[] {
  return deriveLog(snapshot, agents, EMPTY_LOG_KEEP).log
}

export function filterLog(log: readonly LogEntry[], filter: 'all' | 'agents' | 'gates' | 'you'): LogEntry[] {
  return log.filter(e => filter === 'all' || (filter === 'agents' && e.kind === 'agent') || (filter === 'gates' && (e.kind === 'gate' || e.kind === 'task')) || (filter === 'you' && e.kind === 'you'))
}
