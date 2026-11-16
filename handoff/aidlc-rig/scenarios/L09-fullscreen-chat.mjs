// L9 (MASTER-PLAN F.2, A.7 mini chat, A.3 step 12): full screen and the mini chat on a live run: send, queue during
// work, steer, steer while the root waits on two subagents (#6052: released at the next step boundary while the
// children keep running; requests/A12.md item 2 reads counters.extra.steerReleases; the admission and the counter are
// graded when the root log shows an agent wait open between the send and the admission, and every child's
// agentActivity status), a question answered in chat, collapse, draft kept, Escape order, and the main composer's
// draft untouched by all of it. The mini chat's draft swap over the real input facade is checked in the app
// (requests/A21.md item 11 steps 1 to 5): a queued send with a half-typed main draft, that draft right after the send
// and after a reload, a forced send failure, a claimed /aidlc command in the main composer, and a send refused while
// an orchestrator question is open.
import { SEL, answerQuestion, backToSession, composer, openQuestion, paneState, sessionId, setFullscreen, slashCommand, sleep, stopButton, until, visible } from '../lib/app.mjs'
import { PANE, T } from '../lib/probes.mjs'
import { agentRecords, click, gitIdentity, needPaneClient, nowIs, openWorkspaceSession, paneCount, paneLoc, prompt, runningAgents, setUp, showPane, waitPane } from './common.mjs'

export const meta = {
  id: 'L9', title: 'Full screen and mini chat on a live run',
  proves: `mini chat goes to the main orchestrator down the normal path and swaps the main draft out and back; the wait is released for a person's message while the children keep running (#6052)`,
  needs: ['A10', 'A11', 'A12', 'A20', 'A21'], minutes: 45,
  server: {},
}

const PLAN = 'Build a small Node.js library (no dependencies) with four parts, each with node:test tests: a slug helper, a money formatter, a duration parser and a CSV reader. Plan four tasks with requirements and a short design, and use one helper agent per task where tasks are independent. Start the helper agents together as one background workflow (run_in_background: true) and wait for it with job_output (wait: true) instead of ending your turn.'
/** How long the rig waits for the root to sit in an agent wait while two children run before it steers anyway. */
const WAIT_SEEN_MS = 600000
/** A message admitted to the root at most this long after the queue dock was read counts as taken before the reading. */
const ADMIT_SLACK_MS = 2000
/**
 * A steer not taken within the 180 s poll is never failed for a wait that opened in the last ADMIT_GRACE_MS of it:
 * the host releases at once, but the model request that must follow the release can land 10-30 s or more later.
 */
export const ADMIT_GRACE_MS = 60000
/** A released message reaches the root log within this long of the moment the release was due (send or wait start). */
export const RELEASE_SLACK_MS = 5000
/**
 * A message the root took at most this long before the 180 s poll ended may still have had its mini chat row read
 * as Queued by the poll: the 2 s poll interval, one more iteration and the log write lag. A take earlier than that
 * with the row clear only after the poll means the row stayed Queued after the take (a pane fault).
 */
export const ROW_LAG_MS = 10000
const STEER = 'Steer: use two-space indentation everywhere.'
/** requests/A21.md item 11: the half-typed main draft, the queued mini chat message and the refused one. */
const MAIN = 'half typed main draft'
const QUEUED = 'Exempt service accounts'
const ISO = 'Use ISO dates'
/** Step 3: a mini chat send the rig makes fail on its way to the server (its request is aborted). */
const FAIL_PROBE = 'Send failure probe 7Q: ignore this line.'
/** host/index.ts: the /aidlc command's description, part of its trigger menu option's name. */
const AIDLC_DESC = 'AIDLC for this session'
/** The session routes a send goes through (`/api/session/prompt`, and any steer route next to it). */
const SEND_ROUTES = '**/api/session/**'

const mc = (r, id) => paneLoc(r, `#${id}`).first()
async function chatSend(r, text, { settle = 800 } = {}) {
  const field = mc(r, 'mc-t'); await field.click(); await field.fill(text); await r.page.keyboard.press('Enter')
  if (settle) await sleep(settle)
}
const agentsRunning = r => paneCount(r, '#r-nodes .n-ag.s-running')
const miniChat = r => r.page.locator(SEL.miniChat).first()
/** The mini chat's own row for a message the person sent (A21 MiniChat.tsx: `.cm-you`, "Queued" in `.q`). */
const chatRow = (r, text) => paneLoc(r, '.cm-you').filter({ hasText: text }).last()
const isQueued = async (r, text) => { const row = chatRow(r, text); return (await row.count()) > 0 && (await row.locator(T('.q')).count()) > 0 }
/**
 * The steer's mini chat row: { drawn, queued } where queued = still "Queued" or not drawn at all (a taken message
 * must have a clear row); null when the page could not be read.
 */
async function steerRow(r) {
  try {
    const row = chatRow(r, STEER)
    const drawn = (await row.count()) > 0
    return { drawn, queued: !drawn || (await row.locator(T('.q')).count()) > 0 }
  } catch { return null }
}
/** A taken steer whose row still reads Queued gets this long for the pane to catch up before it is judged. */
const ROW_SETTLE_MS = 5000
/** The text of the mini chat field (a textarea). */
const fieldValue = r => mc(r, 'mc-t').inputValue().catch(async () => mc(r, 'mc-t').innerText())
/** The line under the mini chat field when it kept a send (`.mchat-hint[data-notice]`), or an empty string. */
const noticeText = async r => { const n = paneLoc(r, '.mchat-hint[data-notice]').first(); return (await n.count()) ? (await n.innerText()).trim() : '' }
/** The main composer's exact text (no trim: the swap must give back the draft as it was; nbsp read as a space). */
const mainText = async r => ((await composer(r.page).textContent()) ?? '').replace(/ /gu, ' ')
/**
 * An open question (or plan review) card takes the main composer's place, so a click on the composer would wait its
 * whole 30 s locator timeout (L9-aw1): answer it as skipped first, and say so. Called before every main-composer action.
 */
async function clearCard(r) {
  const kind = await openQuestion(r.page)
  if (!kind) return
  const a = await answerQuestion(r.page, '')
  r.note(`a ${kind === 'plan' ? 'plan review' : 'question'} card held the main composer: ${a.answered} answered, ${a.skipped} skipped${a.closed ? '' : `, still open (${a.why ?? 'no reason'})`}`)
}
async function setMain(r, text) {
  await clearCard(r)
  const box = composer(r.page); await box.click(); await box.fill('')
  if ((await mainText(r)) !== '') { await r.page.keyboard.press('Control+A'); await r.page.keyboard.press('Backspace') }
  if (text) await r.page.keyboard.insertText(text)
}
/** Is the focus in the main conversation's composer seat (focus.ts focusMainComposer), outside every pane? */
const focusInMainSeat = r => r.page.evaluate(([seat, pane]) => { const a = document.activeElement; return !!a && !!a.closest(seat) && !a.closest(pane) }, [SEL.composerSeat, PANE])
/** Counts POSTs to the session routes whose body carries `text` (they go on unchanged unless `abort`); `at` = when the first left. */
async function watchSends(r, text, { abort = false } = {}) {
  const w = { hits: 0, at: null, routed: false, handler: null, stop: async () => {} }
  w.handler = route => {
    const req = route.request()
    if (req.method() === 'POST' && (req.postData() ?? '').includes(text)) { w.hits++; w.at ??= Date.now(); if (abort) return route.abort('failed') }
    return route.continue()
  }
  w.routed = await r.page.route(SEND_ROUTES, w.handler).then(() => true, e => { r.note(`request interception unavailable: ${e.message}`); return false })
  if (w.routed) w.stop = async () => { await r.page.unroute(SEND_ROUTES, w.handler).catch(() => {}) }
  return w
}

/* ------------------------------------------------------------------ pure helpers (unit-tested) */

/** turn/end reasons to the agentActivity status (host/agents/activity.ts endStatus; "forked" changes nothing). */
const END_STATUS = { completed: 'completed', aborted: 'interrupted', interrupted: 'interrupted', 'max-tokens': 'failed', blocked: 'failed', error: 'failed', forked: null }

/**
 * The seq a forked session's own history starts at: the seq of its final inherited cut marker (`session/end-seed`
 * with `data.inherited` true; fork.ts buildForkSeed puts it at the header's inheritedEventCount), or 0 for a session
 * that was not forked. The copied prefix before it can hold an ancestor's marker too; the last one wins.
 */
export function inheritedFrom(records) {
  let from = 0
  for (const rec of records ?? []) if (rec?.type === 'session/end-seed' && rec.data?.inherited === true && typeof rec.seq === 'number' && rec.seq > from) from = rec.seq
  return from
}

/**
 * A session's agentActivity status at time `at` (epoch ms), folded from its own turn records exactly as the host's
 * projection folds them (activity.ts foldActivity: turn/start = running; turn/end = completed | interrupted (aborted,
 * interrupted) | failed (error, max-tokens, blocked, unknown); forked = unchanged). Records are taken in seq order.
 * Pass the log's `session/end-seed` records with its turn records: as the projection does from the header's
 * inheritedEventCount, every record with a seq below the inherited cut (a forked child's copy of the parent's
 * prefix, which can hold the parent's open turn/start) is skipped; the synthetic forked closers after the cut fold
 * as usual (no change).
 * @returns 'idle' | 'running' | 'completed' | 'interrupted' | 'failed', or null when the records are unreadable.
 */
export function activityAt(records, at = Infinity) {
  if (!Array.isArray(records)) return null
  let status = 'idle'
  const from = inheritedFrom(records)
  const ordered = records.slice().sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  for (const rec of ordered) {
    if (typeof rec.seq === 'number' && rec.seq < from) continue
    if ((rec.time ?? 0) > at) continue
    if (rec.type === 'turn/start') status = 'running'
    else if (rec.type === 'turn/end') {
      const kind = rec.data?.reason?.kind
      const next = Object.hasOwn(END_STATUS, kind) ? END_STATUS[kind] : 'failed'
      if (next !== null) status = next
    }
  }
  return status
}

/**
 * requests/A12.md item 2, "the root's children kept running": `kids` = [{ agentId, display, atSend, atAdmit }], the
 * agentActivity status of every child with an open running segment in the root snapshot before the steer, at the
 * send and at the root's first model request after the message (null = that child's log is unreadable or missing).
 * fail: a child was interrupted between the send and the release. ok: none interrupted and at least one of the
 * children the root waited on still runs when it takes the message. pending: unreadable logs; fewer than two
 * children running at the send by their logs (not exercised, a race with the pane reading); every child ended on its
 * own before the release (nothing left to keep running).
 * @returns {{ verdict: 'ok' | 'fail' | 'pending', detail: string }}
 */
export function childrenVerdict(kids) {
  const name = k => `${k.display ?? 'agent'} ${k.agentId}`
  if (!Array.isArray(kids) || kids.length === 0) return { verdict: 'pending', detail: 'not exercised: no open running segment in the root snapshot at the send' }
  const unknown = kids.filter(k => k.atSend == null || k.atAdmit == null)
  if (unknown.length) return { verdict: 'pending', detail: `child log unreadable or not found: ${unknown.map(name).join(', ')}` }
  const waited = kids.filter(k => k.atSend === 'running')
  if (waited.length < 2) return { verdict: 'pending', detail: `not exercised: ${waited.length} child session(s) running at the send by their logs (two needed); ${kids.map(k => `${name(k)}=${k.atSend}`).join(', ')}` }
  const stopped = waited.filter(k => k.atAdmit === 'interrupted')
  if (stopped.length) return { verdict: 'fail', detail: `the steer interrupted ${stopped.map(name).join(', ')}` }
  const running = waited.filter(k => k.atAdmit === 'running')
  const ended = waited.filter(k => k.atAdmit !== 'running').map(k => `${name(k)}=${k.atAdmit}`)
  if (running.length === 0) return { verdict: 'pending', detail: `every child ended on its own before the root took the message: ${ended.join(', ')}` }
  return { verdict: 'ok', detail: `${running.length} of ${waited.length} children still running when the root took the message${ended.length ? `; ended on their own: ${ended.join(', ')}` : ''}` }
}

/**
 * requests/A12.md item 2, "released by the host": `counters.extra.steerReleases` grows by one per released message.
 * `before` / `after` are the counter readings (a served state with no such counter reads 0: the host creates it on
 * its first count; null = counters unreadable). `others` = other messages still queued at the send (they may be
 * released at the same wait).
 * @returns {{ verdict: 'ok' | 'fail' | 'pending', detail: string }}
 */
export function releaseVerdict(before, after, others = 0) {
  if (before === null || after === null) return { verdict: 'pending', detail: 'host counters unreadable' }
  const d = after - before
  if (d < 1) return { verdict: 'fail', detail: `steerReleases ${before} -> ${after}: the message was not released at the agent wait by the host` }
  if (d === 1) return { verdict: 'ok', detail: `steerReleases ${before} -> ${after}` }
  if (others > 0 && d <= 1 + others) return { verdict: 'ok', detail: `steerReleases ${before} -> ${after} (${others} other queued message(s) released at the same wait)` }
  return { verdict: 'fail', detail: `steerReleases ${before} -> ${after} for one message (${others} other queued)` }
}

/** A tool call's arguments as an object (activity.ts parseArgs: an object as is, a JSON object string parsed, else {}). */
function parseArgs(raw) {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return {}
  try { const v = JSON.parse(raw); return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {} } catch { return {} }
}

/** The host's own rule (steer.ts isAgentWait): job_output with wait true, a workflow not in the background, wait_agent. */
export function isAgentWait(name, args) {
  const a = parseArgs(args)
  if (name === 'job_output') return a.wait === true
  if (name === 'workflow') return a.run_in_background !== true
  return name === 'wait_agent'
}

/**
 * Was an agent wait of the root open at any moment in [from, to] (epoch ms)? From the root log's tool/call records
 * (`data.name`, `data.arguments`, `data.callId`, `time`), its tool/result records (`data.message.toolCallId`, `time`)
 * and its turn/end records. As the host tracks it (steer.ts onToolCall / onToolResult / onTurnEnd), a wait runs from
 * its tool/call to its own tool/result or the first turn/end after the call, whichever comes first, and is still
 * open with neither. `from` = `to` asks "is a wait open now".
 * `stepEnd`: steer.ts admits a released message only at the NEXT STEP BOUNDARY, so when the wait's step (same
 * `data.turn` and `data.step` on its tool/call) also ran other tool calls, the message can only land once the last of
 * them returned: stepEnd = the latest tool/result time of those other calls, Infinity when one of them has no result
 * yet, null when the step ran no other call (or the call carries no turn/step).
 * @returns { name, callId, start, end, stepEnd } of the first such wait (end = Infinity while open), false when none,
 *   null when the calls or results are unreadable.
 */
export function agentWaitBetween(calls, results, from, to, turnEnds = []) {
  if (!Array.isArray(calls) || !Array.isArray(results)) return null
  const ends = (Array.isArray(turnEnds) ? turnEnds : []).map(e => e?.time ?? 0)
  const waits = calls
    .filter(c => isAgentWait(c?.data?.name, c?.data?.arguments))
    .map(c => {
      const start = c.time ?? 0
      const callId = typeof c.data?.callId === 'string' ? c.data.callId : null
      const own = callId === null ? [] : results.filter(x => x?.data?.message?.toolCallId === callId && (x.time ?? 0) >= start).map(x => x.time ?? 0)
      const closers = own.concat(ends.filter(t => t >= start))
      return { name: c.data.name, callId, start, end: closers.length ? Math.min(...closers) : Infinity, stepEnd: stepEndOf(c, calls, results) }
    })
    .sort((a, b) => a.start - b.start)
  return waits.find(w => w.start <= to && w.end >= from) ?? false
}

/** The latest tool/result time of the other tool calls in the step of tool/call `c` (see agentWaitBetween). Pure. */
function stepEndOf(c, calls, results) {
  const { turn, step } = c?.data ?? {}
  if (turn === undefined || turn === null || step === undefined || step === null) return null
  const others = calls.filter(o => o !== c && o?.data?.turn === turn && o?.data?.step === step)
  if (!others.length) return null
  let last = -Infinity
  for (const o of others) {
    const id = typeof o.data?.callId === 'string' ? o.data.callId : null
    const res = id === null ? [] : results.filter(x => x?.data?.message?.toolCallId === id).map(x => x.time ?? 0)
    if (!res.length) return Infinity
    last = Math.max(last, Math.min(...res))
  }
  return last
}

/**
 * When the host had to release a message sent at `sentAt` during agent wait `wait`: at the send or the wait start,
 * whichever is later, but never before the wait's step boundary (`wait.stepEnd`, the last other tool call of that
 * step returning; steer.ts admits at the next step boundary). Infinity while that step still runs another tool.
 * Every "held" rule of admittedVerdict uses it. Pure.
 */
export function releaseDue(wait, sentAt) {
  const send = typeof sentAt === 'number' ? sentAt : wait.start
  const stepEnd = typeof wait.stepEnd === 'number' ? wait.stepEnd : -Infinity
  return Math.max(send, wait.start, stepEnd)
}
const STEP_RUNNING = 'the step of the wait is still running other tools, so the release is not due yet'

/**
 * requests/A12.md item 2 graded only where the host releases: `releaseVerdict` counts only when an agent wait of the
 * root was open between the send and the admission (`wait` from `agentWaitBetween`). Otherwise the message needed no
 * release, so the check is pending with the reason: the root was idle at the send (`rootAtSend`, its own
 * `activityAt`, is not running: the message started a turn at once), or it never entered an agent wait before taking
 * the message (its turn ended, and the message started the next one).
 * @returns {{ verdict: 'ok' | 'fail' | 'pending', detail: string }}
 */
export function steerReleaseVerdict({ wait, rootAtSend, before, after, others = 0 }) {
  if (wait === null || wait === undefined) return { verdict: 'pending', detail: 'the root log could not be read for its agent waits' }
  if (wait === false) {
    const seen = before !== null && after !== null ? ` (steerReleases ${before} -> ${after})` : ''
    if (rootAtSend !== 'running') return { verdict: 'pending', detail: `root idle at the send: the message started a turn at once, no release needed${seen}` }
    return { verdict: 'pending', detail: `the root never entered an agent wait before taking the message${seen}` }
  }
  const v = releaseVerdict(before, after, others)
  return { verdict: v.verdict, detail: `${v.detail}; ${waitText(wait)}` }
}

/** A wait from `agentWaitBetween` as text. */
const waitText = wait => `${wait.name} wait open from ${new Date(wait.start).toISOString()}${wait.stepEnd === Infinity ? ', its step still running another tool' : typeof wait.stepEnd === 'number' ? `, its step's other tools done at ${new Date(wait.stepEnd).toISOString()}` : ''}`

/**
 * "steer admitted while the children keep running (#6052)", graded only where the host releases (requests/A12.md
 * item 2): `wait` = the root's agent wait open between the send and the admission (or, when not admitted, within the
 * 180 s after the send), from `agentWaitBetween` (false = none, null = root log unreadable). `admitted` = the steer was
 * taken (no "Queued" on its row and a model request after it in the root log); `kidsDrawn` = children drawn running in
 * the pane at that moment; `secs` = seconds from the send to that model request; `rootAtSend` = the root's own
 * `activityAt` at the send (for the reason when no wait was open).
 * With a wait open the host must release the message at once: admitted with at least one child still drawn running is
 * ok, unless the message was held: with `sentAt` and `reachedAt` (its user/message time) given, a message that reached
 * the root later than RELEASE_SLACK_MS after the release was due (`releaseDue`: the send or the wait start, whichever
 * is later, never before the wait's step boundary) FAILS as held, before the children rule (pending when that step
 * still runs another tool); no child drawn running fails. With no wait the message waits legitimately for the turn end (which can take longer than
 * the 180 s, and the children may end on their own first), so the check is pending with the reason; unreadable is
 * pending too.
 * Not admitted with a wait open is graded against the poll end (`deadline`, epoch ms, taken the moment the poll
 * returned; `wait` must come from the window [send, deadline]): a release due after `deadline - grace` (a wait that
 * started late, or whose step ended late) is pending, since the model request after the release may not have landed
 * yet; so is a wait whose step still runs another tool. `reachedAt` = the time the person's
 * user/message reached the root log (number; undefined or false = not there; null = unreadable) and `sentAt` = the
 * send: when it reached the root within RELEASE_SLACK_MS of the moment the release was due (`releaseDue`), the host did
 * its job and only the model request is missing, so that is pending too. Only a wait open
 * earlier with the message not released in time FAILS.
 * Not admitted is first checked against the root log read once after the poll: `takenAt` = the time of the model
 * request that took the message (number), false when it was not taken, null when unreadable; `rowQueued` = its mini
 * chat row still shows "Queued" or is not drawn (true), is drawn and clear (false), or could not be read (null);
 * `rowDrawn` = false when the row is not drawn at all (for the reason). A message the root took while its row still
 * says Queued (or is missing) is a pane fault and FAILS, before the wait, grace and reachedAt rules (they could hide
 * it). Taken with the row clear: a taken message always has reachedAt = its user/message time, so with a wait open
 * a message that reached the root later than RELEASE_SLACK_MS after the release was due FAILS (taken but held; the
 * grace rule does not apply, the model request did land); a take more than ROW_LAG_MS before `deadline` FAILS too
 * (the poll admits as soon as the row is clear, so the row stayed Queued after the take until the poll ended); only
 * a take within ROW_LAG_MS of the poll end, released in time or with no wait (or an unreadable one), is pending
 * ("taken at the 180 s bound").
 * @returns {{ verdict: 'ok' | 'fail' | 'pending', detail: string }}
 */
export function admittedVerdict({ wait, admitted, kidsDrawn = 0, secs = null, rootAtSend = null, deadline = null, grace = ADMIT_GRACE_MS, sentAt = null, reachedAt, takenAt = null, rowQueued = null, rowDrawn = true }) {
  if (!admitted && typeof takenAt === 'number') {
    const at = new Date(takenAt).toISOString()
    if (rowQueued === true) return { verdict: 'fail', detail: `the root took the message (model request at ${at}) but its mini chat row ${rowDrawn === false ? 'is not drawn' : 'still shows Queued'}` }
    if (rowQueued === false) {
      // takenAt as a number always comes with reachedAt = that message's userT (consumed and personMessage read the
      // same record), so the release can be judged; the grace rule does not apply (the model request did land)
      if (wait && typeof reachedAt === 'number') {
        const due = releaseDue(wait, sentAt)
        if (due !== Infinity && reachedAt > due + RELEASE_SLACK_MS) return { verdict: 'fail', detail: `taken but held: the message reached the root only ${((reachedAt - due) / 1000).toFixed(0)} s after the release was due (model request at ${at}); ${waitText(wait)}` }
      }
      // the poll admits as soon as the row is clear and the root took the message, so a take well before the poll
      // end means every later poll iteration saw the row still Queued (or not drawn)
      if (typeof deadline === 'number' && takenAt < deadline - ROW_LAG_MS) return { verdict: 'fail', detail: `the root took the message at ${at}, ${((deadline - takenAt) / 1000).toFixed(0)} s before the 180 s poll ended, but its mini chat row still showed Queued until the poll ended` }
      return { verdict: 'pending', detail: `taken at the 180 s bound: model request at ${at}, mini chat row now clear${wait ? `; ${waitText(wait)}` : ''}` }
    }
    return { verdict: 'pending', detail: `the root took the message (model request at ${at}) but its mini chat row could not be read` }
  }
  if (wait === null || wait === undefined) return { verdict: 'pending', detail: 'root log unreadable: its agent waits could not be read' }
  if (wait === false) {
    if (!admitted) return { verdict: 'pending', detail: 'the root never entered an agent wait within 180 s of the send' }
    if (rootAtSend !== 'running') return { verdict: 'pending', detail: `root idle at the send: the message started a turn at once, no release needed (${kidsDrawn} children drawn running)` }
    return { verdict: 'pending', detail: `the root never entered an agent wait before taking the message (${kidsDrawn} children drawn running)` }
  }
  if (!admitted) {
    const due = releaseDue(wait, sentAt)
    if (due === Infinity) return { verdict: 'pending', detail: `${STEP_RUNNING}; ${waitText(wait)}` }
    if (typeof deadline === 'number' && due > deadline - grace) {
      const left = Math.max(0, (deadline - due) / 1000)
      const what = due === wait.start ? `the root entered its ${wait.name} wait` : due === wait.stepEnd ? `the step of the root's ${wait.name} wait ended` : 'the message was sent'
      return { verdict: 'pending', detail: `${what} only ${left.toFixed(0)} s before the 180 s bound; the model request after the release may not have landed` }
    }
    if (reachedAt === null) return { verdict: 'pending', detail: `the root log could not be read for the message; ${waitText(wait)}` }
    if (typeof reachedAt === 'number') {
      const late = (reachedAt - due) / 1000
      if (reachedAt <= due + RELEASE_SLACK_MS) return { verdict: 'pending', detail: `released: the message reached the root ${Math.max(0, late).toFixed(1)} s after the release was due, but no model request after it landed within 180 s; ${waitText(wait)}` }
      return { verdict: 'fail', detail: `the message reached the root only ${late.toFixed(0)} s after the release was due (no model request after it within 180 s); ${waitText(wait)}` }
    }
    return { verdict: 'fail', detail: `still queued, or not taken by a model request within 180 s, although the root had a ${waitText(wait)}` }
  }
  const took = `${secs === null ? '?' : secs.toFixed(0)} s, ${kidsDrawn} children drawn running; ${waitText(wait)}`
  if (typeof sentAt === 'number' && typeof reachedAt === 'number') {
    // held: released or counted, but admitted long after the release was due (one real path: wait_agent, which only
    // returns when an agent finishes; steer.ts moves the message, but the root takes it at the next step boundary)
    const due = releaseDue(wait, sentAt)
    if (due !== Infinity && reachedAt > due + RELEASE_SLACK_MS) return { verdict: 'fail', detail: `held: the message reached the root only ${((reachedAt - due) / 1000).toFixed(0)} s after the release was due; ${took}` }
    if (due === Infinity && kidsDrawn >= 1) return { verdict: 'pending', detail: `${STEP_RUNNING} (release timing not judged); ${took}` }
  }
  return kidsDrawn >= 1 ? { verdict: 'ok', detail: took } : { verdict: 'fail', detail: `no child still drawn running when the root took the message: ${took}` }
}

/**
 * requests/A21.md item 11 step 1: was the queued mini chat message taken by the root before the queue was read (so a
 * missing "Queued" or dock entry is not a fault)? Decided from the admission itself: the steerReleases counter rose
 * between a reading just before the send (`before`) and one just after the dock was read (`after`), or the root log
 * holds the person's user/message admitted (`admittedAt`) no later than `slack` ms after the reading (`readAt`).
 * `admittedAt`: the admission time, undefined when the log has no such message, null when the log is unreadable.
 * @returns the evidence as text when taken, false when not, null when neither the counters nor the log could be read.
 */
export function takenAtOnce({ before, after, admittedAt, since, readAt }, slack = ADMIT_SLACK_MS) {
  if (before !== null && after !== null && after - before >= 1) return `released at an agent wait (steerReleases ${before} -> ${after})`
  if (typeof admittedAt === 'number' && admittedAt <= readAt + slack) return `admitted to the root ${((admittedAt - since) / 1000).toFixed(1)} s after the send`
  if ((before === null || after === null) && admittedAt === null) return null
  return false
}

/** A person's message (`source.kind` "user") holding `text`, sent at or after `since`; false when none, null when unreadable. */
export function personMessage(users, text, since = 0) {
  if (!Array.isArray(users)) return null
  return users.find(u => (u.time ?? 0) >= since && (u.data?.source?.kind ?? 'user') === 'user'
    && (u.data?.content ?? []).some(p => typeof p?.text === 'string' && p.text.includes(text))) ?? false
}

/** Does a user/message carry text parts only (no file, image or attachment part)? */
export const textOnly = rec => Array.isArray(rec?.data?.content) && rec.data.content.length > 0 && rec.data.content.every(p => p?.type === 'text')

/**
 * Was the person's message admitted to the root and taken by a model request? From the root session log: a
 * user/message holding the text, followed by an assistant message (one per model request).
 * @returns { userT, asstT } when taken, false when not (yet), null when the log is unreadable.
 */
function consumed(r, sid, text, since) {
  const path = r.logPath(sid); if (!path) return null
  const users = r.records('user/message', path); const asst = r.records('assistant/message', path)
  if (!Array.isArray(users) || !Array.isArray(asst)) return null
  const u = personMessage(users, text, since)
  if (!u) return false
  const a = asst.filter(x => (x.time ?? 0) > u.time).sort((x, y) => x.time - y.time)[0]
  return a ? { userT: u.time, asstT: a.time } : false
}
/** The steerReleases reading of a state body (0 when counters are served without it), null when unreadable. */
const releases = (r, h) => (h ? (r.counter(h, 'steerReleases') ?? 0) : null)
/**
 * The root's tool and turn records in one read (type prefix "t" = tool/*, turn/* and todo/*, split here):
 * { calls, results, turns, ends }, or null when the log is unreadable.
 */
function rootTimeline(r, sid) {
  const path = r.logPath(sid); if (!path) return null
  const recs = r.records('t', path); if (!Array.isArray(recs)) return null
  const of = type => recs.filter(x => x?.type === type)
  return { calls: of('tool/call'), results: of('tool/result'), turns: recs.filter(x => x?.type?.startsWith('turn/')), ends: of('turn/end') }
}
/** A child log's turn records and inherited cut markers (for `activityAt`), or null when unreadable. */
function childActivityRecords(r, path) {
  if (!path) return null
  const turns = r.records('turn/', path); const seeds = r.records('session/end-seed', path)
  return Array.isArray(turns) ? turns.concat(Array.isArray(seeds) ? seeds : []) : null
}
/**
 * Polls (up to 20 s) whether the root took `text` before the dock was read at `readAt`: `takenAtOnce` from the
 * counter readings and the root log's admission of the person's message since `since`.
 */
async function takenBeforeReading(r, sid, text, { since, readAt, before, after }) {
  let last = false
  const hit = await until(async () => {
    const path = r.logPath(sid)
    const u = personMessage(path ? r.records('user/message', path) : null, text, since)
    last = takenAtOnce({ before, after, admittedAt: u ? u.time : (u === null ? null : undefined), since, readAt })
    return last || (u ? 'admitted later' : null)
  }, { timeout: 20000, every: 1000 })
  return hit === 'admitted later' ? false : (hit ?? last)
}
/**
 * Is the root working now, read from its log (activityAt over its turn records: an open turn/start), never from the
 * main Stop button, which is not drawn in full screen (L9-aw1: "idle" read while turn 2 ran in a job_output wait).
 * @returns true / false, or null when the root log is unreadable.
 */
async function rootWorking(r, sid) {
  const tl = rootTimeline(r, sid)
  return tl ? activityAt(tl.turns, Date.now()) === 'running' : null
}
const report = (r, name, v) => (v.verdict === 'pending' ? r.pending(name, v.detail, { on: 'script' }) : r.check(name, v.verdict === 'ok', v.detail, { on: 'product' }))

export async function run(r) {
  if (!(await needPaneClient(r))) return
  // the kit seeds the team roster from the workspace's git identity and the host commits with it: without one the run
  // blocks on "Git needs a name and email" (L9-aw1; L5 and L6 do the same)
  await openWorkspaceSession(r, 'l9-lib', undefined, { prepare: dir => r.note(`workspace git identity: ${gitIdentity(dir)}`) })
  await prompt(r, PLAN, { timeout: 300000 })
  await showPane(r)
  // a new workspace: the setup card is expected; setUp reads the SETTLED screen and stops the run on anything else
  if (!(await setUp(r))) return
  // the Light setup holds no design sign-off, so no design approval card is expected (L9-aw1: a 25 min wait that could
  // never pass, while the whole workflow ran): one is approved if it shows within 30 s, nothing is waited for otherwise
  const approval = await until(async () => { const s = await paneState(r.page); return s.present && s.now?.kind === 'approval' ? s : null }, { timeout: 30000, every: 2000 })
  if (approval) await click(r, 'Approve design')
  else r.note('no design approval card within 30 s of the Light setup (none expected): not waited for')
  await showPane(r, { full: true })
  const sid = await sessionId(r.page)
  const t0 = Date.now()
  r.check('mini chat is present in full screen', await miniChat(r).count() > 0, '', { on: 'product' })
  const composers = await r.page.locator('[data-composer-input]').filter({ visible: true }).count()
  r.check('one visible composer (the factory is not mounted)', composers === 1, `${composers}`, { on: 'product' })
  await r.shot('01-full-with-chat')

  // ---- A21 item 11 steps 1 and 2: queue while the root works; the half-typed main draft is swapped out and back
  const QNAME = 'mini chat send while the orchestrator works is queued (A21 item 11.1)'
  // working is read from the root log: the main Stop button is not drawn in full screen
  await until(async () => (await rootWorking(r, sid)) ?? ((await stopButton(r.page).count()) > 0) ? true : null, { timeout: 600000, every: 1000 })
  await setFullscreen(r.page, false)
  await setMain(r, MAIN)
  const before = await mainText(r)
  r.check('main composer holds the half-typed draft before the send', before === MAIN, JSON.stringify(before), { on: 'product' })
  await setFullscreen(r.page, true)
  const working = await rootWorking(r, sid)
  const hQ = await r.health(sid)                                         // steerReleases just before the send
  const tQ = Date.now()
  await chatSend(r, QUEUED, { settle: 0 })
  const queuedSeen = !!(await until(async () => (await isQueued(r, QUEUED)) || null, { timeout: 2000, every: 100 }))
  const hint = await miniChat(r).innerText()
  await setFullscreen(r.page, false)                                     // same check step: no wait before reading
  const afterSend = await mainText(r)
  const dock = visible(r.page, SEL.queueDock)
  const dockShown = (await dock.count()) > 0
  const inDock = dockShown && (await dock.innerText()).includes(QUEUED)
  const readAt = Date.now()
  const hRead = !queuedSeen || !inDock ? await r.health(sid) : null     // a release before the reading is counted by now
  await r.shot('02-queued-docked')
  // "taken at once" comes from the admission itself (a release counted, or the root log admitting the message by the
  // reading), never from a model request after it, which lands seconds later
  const taken = !queuedSeen || !inDock ? await takenBeforeReading(r, sid, QUEUED, { since: tQ, readAt, before: releases(r, hQ), after: releases(r, hRead) }) : false
  const DNAME = `the queued message is in the main chat's queue dock`
  const IDLE = working === null ? 'the root log could not be read, so whether the root worked at the send is unknown' : 'the root was idle at the send (root log)'
  if (!working) r.pending(QNAME, IDLE, { on: 'script' })
  else if (!queuedSeen && taken) r.pending(QNAME, `the root took the message at once before "Queued" could be read: ${taken}`, { on: 'script' })
  else r.check(QNAME, queuedSeen, queuedSeen ? '"Queued" on its mini chat row' : `no "Queued" on its mini chat row within 2 s${taken === null ? ' (whether the root took it could not be read)' : ''}`, { on: 'product' })
  if (!working) r.pending(DNAME, IDLE, { on: 'script' })
  else if (!inDock && taken) r.pending(DNAME, `the root took the message before the dock was read: ${taken}`, { on: 'script' })
  else r.check(DNAME, inDock, inDock ? '' : `[data-queue-dock] ${dockShown ? 'without the text' : 'not shown'}${taken === null ? ' (whether the root took it could not be read)' : ''}`, { on: 'product' })
  r.check(`"Goes to this session's main agent." is shown under the field`, /Goes to this session's main agent\./u.test(hint), '', { on: 'product' })
  r.check('main composer reads exactly the half-typed draft right after the send (A21 item 11.2)', afterSend === MAIN, JSON.stringify(afterSend), { on: 'product' })
  await sleep(1500)                                                      // the composer persists its draft
  await r.page.reload()
  const back = await backToSession(r.page, sid)
  const persisted = (await until(async () => { const t = await mainText(r); return t !== '' ? t : null }, { timeout: 15000, every: 300 })) ?? ''
  r.check('the persisted main draft after a reload is the half-typed draft (A21 item 11.2)', back && persisted === MAIN, back ? JSON.stringify(persisted) : 'the session could not be brought back after the reload', { on: 'product' })
  await showPane(r, { full: true })

  // ---- steer while the root waits on two subagents (#6052; requests/A12.md item 2)
  await until(async () => !(await isQueued(r, QUEUED)) || null, { timeout: 600000, every: 3000 })
  const two = await until(async () => ((await agentsRunning(r)) >= 2 ? await agentsRunning(r) : null), { timeout: 1200000, every: 3000 })
  r.check('two subagents running', !!two, `${two ?? 0}`, { on: 'model' })
  if (two) {
    const ADMITTED = 'steer admitted while the children keep running (#6052)'
    const RELEASED = 'the host released the steer at the agent wait (counters.extra.steerReleases +1)'
    const KEPT = `the children's agentActivity stays running through the release (#6052)`
    // So the release is really exercised: steer once the root sits in an agent wait (steer.ts isAgentWait) while at
    // least two children run, read from the root log (bounded; after it the rig steers anyway and grades below).
    const tW = Date.now()
    const seen = await until(async () => {
      if ((await agentsRunning(r)) < 2) return null
      const tl = rootTimeline(r, sid); if (!tl) return null
      const now = Date.now()
      return agentWaitBetween(tl.calls, tl.results, now, now, tl.ends) || null
    }, { timeout: WAIT_SEEN_MS, every: 4000 })
    r.note(seen ? `root in a ${seen.name} wait since ${new Date(seen.start).toISOString()} with two children running; steering now`
      : `no agent wait of the root seen with two children running within ${(Date.now() - tW) / 1000 | 0} s; steering anyway`)
    // from the root log's agent records (the snapshot route has no team block: L3-aw1)
    const kids0 = runningAgents(agentRecords(r, sid))
    const h0 = await r.health(sid)
    const others = await paneCount(r, '.cm-you .q')
    const sent = await watchSends(r, STEER)
    const t = Date.now()
    try { await chatSend(r, STEER) } finally { await sent.stop() }
    /** When the steer left the page (the request's own time; the moment before typing when it was not seen). */
    const tSent = sent.at ?? t
    // admitted = the mini chat row is no longer "Queued" AND the root log shows the message taken by a model
    // request, while at least one child still runs (the transcript alone shows a queued message's text too)
    const admitted = await until(async () => {
      const row = chatRow(r, STEER)
      if (!(await row.count()) || (await row.locator(T('.q')).count()) > 0) return null
      const took = consumed(r, sid, STEER, t)
      return took ? { ...took, kids: await agentsRunning(r) } : null
    }, { timeout: 180000, every: 2000 })
    // the poll end, taken before the counter read: a wait that opens after this is not graded against this poll
    const tEnd = Date.now()
    const h1 = await r.health(sid)
    // graded only where the host releases: an agent wait of the root open between the send and the admission
    // (steer.ts); without one the message legitimately waits for the turn end (admittedVerdict, steerReleaseVerdict)
    const tl = rootTimeline(r, sid)
    const rootAtSend = tl ? activityAt(tl.turns, tSent) : null
    if (admitted) {
      const wait = tl ? agentWaitBetween(tl.calls, tl.results, tSent, admitted.userT, tl.ends) : null
      report(r, ADMITTED, admittedVerdict({ wait, admitted: true, kidsDrawn: admitted.kids, secs: (admitted.asstT - t) / 1000, rootAtSend, sentAt: tSent, reachedAt: admitted.userT }))
      report(r, RELEASED, steerReleaseVerdict({ wait, rootAtSend, before: releases(r, h0), after: releases(r, h1), others }))
      const kids = kids0.map(k => {
        const recs = childActivityRecords(r, r.logPath(k.agentId))
        return { agentId: k.agentId, display: k.display, atSend: activityAt(recs, tSent), atAdmit: activityAt(recs, admitted.asstT) }
      })
      r.save('steer-children.json', { sent: tSent, admitted: admitted.userT, taken: admitted.asstT, rootAtSend, wait, others, before: releases(r, h0), after: releases(r, h1), kids })
      report(r, KEPT, childrenVerdict(kids))
    } else {
      // not taken within 180 s: a fault only when an agent wait was open meanwhile (the host releases at once there),
      // judged against the poll end (a wait opening after it, or in its last minute, is not failed: admittedVerdict)
      const w = tl ? agentWaitBetween(tl.calls, tl.results, tSent, tEnd, tl.ends) : null
      const path = r.logPath(sid)
      const reached = personMessage(path ? r.records('user/message', path) : null, STEER, t)
      const reachedAt = reached === null ? null : (reached ? reached.time ?? null : undefined)
      // was it taken after all (a model request after the message in the root log), and what does its row say now?
      // A row still "Queued" (or not drawn) for a taken message is a pane fault the wait rules must not hide.
      const took = consumed(r, sid, STEER, t)
      const takenAt = took ? took.asstT : (took === null ? null : false)
      let row = typeof takenAt === 'number' ? await steerRow(r) : null
      if (row && row.queued === true) row = (await until(async () => { const s = await steerRow(r); return s && s.queued === false ? s : null }, { timeout: ROW_SETTLE_MS, every: 500 })) ?? row
      const av = admittedVerdict({ wait: w, admitted: false, rootAtSend, deadline: tEnd, grace: ADMIT_GRACE_MS, sentAt: tSent, reachedAt, takenAt, rowQueued: row ? row.queued : null, rowDrawn: row ? row.drawn : true })
      report(r, ADMITTED, av)
      // the counter rises at the wait start (or the release), which is before the h1 read for any wait in [send, tEnd];
      // with no wait the release is not graded, always with the no-wait reason (the admission verdict, pass or fail,
      // says nothing about the release)
      const b0 = releases(r, h0); const b1 = releases(r, h1)
      const counted = b0 !== null && b1 !== null ? ` (steerReleases ${b0} -> ${b1})` : ''
      const noWait = w === null ? 'root log unreadable: its agent waits could not be read' : `the root never entered an agent wait within 180 s of the send${counted}`
      report(r, RELEASED, w ? steerReleaseVerdict({ wait: w, rootAtSend, before: b0, after: b1, others }) : { verdict: 'pending', detail: noWait })
      r.save('steer-children.json', { sent: tSent, pollEnd: tEnd, admitted: null, reached: reachedAt ?? null, taken: takenAt, row, verdict: av, rootAtSend, wait: w, others, before: releases(r, h0), after: releases(r, h1) })
      r.pending(KEPT, 'the steer was not admitted', { on: 'script' })
    }
    await r.shot('03-steer-while-waiting')
  }

  // ---- question answered in the main chat (A21 item 11 step 5), asked right after the steer while the run still
  // works (L9-aw1: asked after Done, the open card then replaced the main composer under the later steps)
  await setFullscreen(r.page, true)
  await chatSend(r, 'Before the next task, ask me which date format the duration parser should accept, using your question tool, and wait for my answer.')
  const q = await waitPane(r, 'question card', nowIs('question'), { on: 'model', timeout: 900000, every: 3000 })
  if (q) {
    await click(r, 'Answer in chat')
    const inMini = await r.page.evaluate(sel => { const a = document.activeElement; return !!a && !!a.closest(sel) }, SEL.miniChat)
    r.check('"Answer in chat" in full screen focuses the mini chat field', inMini, '', { on: 'product' })
    const t5 = Date.now()
    const watch = await watchSends(r, ISO)
    try {
      await chatSend(r, ISO, { settle: 2500 })
      const kept = await fieldValue(r)
      r.check('with a question open the mini chat keeps its text (A21 item 11.5)', kept === ISO, JSON.stringify(kept), { on: 'product' })
      const said = await noticeText(r)
      r.check('"Answer the question in the main chat" under the field', said.includes('Answer the question in the main chat'), JSON.stringify(said), { on: 'product' })
      r.check('nothing is queued in the mini chat', (await chatRow(r, ISO).count()) === 0, '', { on: 'product' })
      r.check('the root is still waiting on the question', (await paneState(r.page)).now?.kind === 'question', '', { on: 'product' })
      // the admission itself (a user/message in the root log), never a model request after it: with the question
      // tool pending no model request follows an admitted message
      const took = personMessage(r.records('user/message', r.logPath(sid)), ISO, t5)
      if (took === null && !watch.routed) r.pending('nothing reached the session', 'requests and the session log both unreadable', { on: 'script' })
      else r.check('nothing reached the session', (!watch.routed || watch.hits === 0) && !took, `${watch.routed ? watch.hits : '?'} send(s) with the text${took ? ', and the root log admitted it' : (took === null ? ', root log unreadable' : '')}`, { on: 'product' })
      await r.shot('05-kept-question')
      await paneLoc(r, '.mchat-hint [data-act="openchat"]').first().click()
      await sleep(800)
      const mode = await r.page.locator(SEL.rightPanel).first().getAttribute('data-sidebar-right-panel').catch(() => null)
      r.check('"Open in chat" leaves full screen', mode !== 'fullscreen', `${mode}`, { on: 'product' })
      r.check('"Open in chat" focuses the main chat question composer', await focusInMainSeat(r), '', { on: 'product' })
    } finally { await watch.stop() }
    if (!(await focusInMainSeat(r))) await visible(r.page, `${SEL.composerSeat} [data-composer-input]`).click().catch(() => {})
    await r.page.keyboard.insertText('ISO 8601 durations like PT1H30M.'); await r.page.keyboard.press('Enter')
    const resumed = await waitPane(r, 'the answer resumes the run', s => s.now?.kind !== 'question', { on: 'product', timeout: 300000, every: 3000 })
    r.check('answering in the main chat releases the run', !!resumed, '', { on: 'product' })
  }

  // ---- A21 item 11 step 3: a failed mini chat send leaves a non-empty main draft alone
  await setFullscreen(r.page, false)
  if ((await mainText(r)) !== MAIN) await setMain(r, MAIN)
  await setFullscreen(r.page, true)
  const fail = await watchSends(r, FAIL_PROBE, { abort: true })
  let chatAfterFail = ''
  try {
    if (fail.routed) {
      await chatSend(r, FAIL_PROBE, { settle: 0 })
      await until(async () => fail.hits > 0 || null, { timeout: 10000, every: 200 })
      await sleep(2000)                                                  // the failure settles in the input facade
      chatAfterFail = await fieldValue(r)
    }
  } finally { await fail.stop() }
  await setFullscreen(r.page, false)
  const afterFail = await mainText(r)
  const FNAME = 'a failed mini chat send leaves the half-typed main draft as it was (A21 item 11.3)'
  if (!fail.routed) r.pending(FNAME, 'the rig could not intercept the send on this page', { on: 'script' })
  else if (fail.hits === 0) r.pending(FNAME, `no request to ${SEND_ROUTES} carried the probe text, so no send failure was forced`, { on: 'script' })
  else r.check(FNAME, afterFail === MAIN, JSON.stringify(afterFail), { on: 'product' })
  if (fail.routed) r.note(`after the forced send failure (${fail.hits} aborted request(s)): mini chat field ${JSON.stringify(chatAfterFail)}, main composer ${JSON.stringify(afterFail)}`)

  // ---- A21 item 11 step 4: a claimed /aidlc command in the main composer; the mini chat keeps its text
  await clearCard(r)
  const claim = await slashCommand(r.page, 'aidlc', AIDLC_DESC, { enter: false })
  r.check('the main composer claims "/aidlc " (setup for A21 item 11.4)', claim.ok, claim.why ?? '', { on: 'product' })
  if (claim.ok) {
    const t4 = Date.now()
    const watch = await watchSends(r, ISO)
    try {
      await setFullscreen(r.page, true)
      await chatSend(r, ISO, { settle: 1500 })
      const kept = await fieldValue(r)
      r.check('with a claim in the main composer the mini chat keeps its text (A21 item 11.4)', kept === ISO, JSON.stringify(kept), { on: 'product' })
      const said = await noticeText(r)
      r.check('"Finish the message in the main chat first" under the field', said.includes('Finish the message in the main chat first'), JSON.stringify(said), { on: 'product' })
      r.check('no mini chat row for the kept text', (await chatRow(r, ISO).count()) === 0, '', { on: 'product' })
      await r.shot('04-kept-main-busy')
      await setFullscreen(r.page, false)
      const claimText = await mainText(r)
      r.check('the main composer text and claim are unchanged', claimText === '/aidlc ', JSON.stringify(claimText), { on: 'product' })
      const runs = r.records('command/run', r.logPath(sid))
      const ran = Array.isArray(runs) ? runs.filter(x => (x.time ?? 0) >= t4 && x.data?.name === 'aidlc').length : null
      if (!watch.routed && ran === null) r.pending('nothing is sent or run (A21 item 11.4)', 'requests and the session log both unreadable', { on: 'script' })
      else r.check('nothing is sent or run (A21 item 11.4)', (!watch.routed || watch.hits === 0) && !ran, `${watch.routed ? watch.hits : '?'} send(s) with the text, ${ran ?? '?'} /aidlc run(s)`, { on: 'product' })
    } finally { await watch.stop() }
    await setMain(r, '')
    await setFullscreen(r.page, true)
    await mc(r, 'mc-t').fill('')
  }

  // ---- the hazard of A.7: a main composer draft survives opening and closing full screen and a mini chat send
  await setFullscreen(r.page, false)
  await setMain(r, 'MAIN DRAFT KEEP')
  await setFullscreen(r.page, true)
  await chatSend(r, 'Thanks, carry on.')

  // ---- collapse, draft kept
  await mc(r, 'mc-t').fill('mini draft 123')
  await mc(r, 'mc-min').click(); await sleep(600)
  const bar = await miniChat(r).boundingBox()
  r.check('collapsed mini chat is a 46 px bar', !!bar && Math.abs(bar.height - 46) <= 2, bar && `${Math.round(bar.height)} px`, { on: 'product' })
  await r.shot('06-chat-collapsed')
  await mc(r, 'mc-min').click(); await sleep(600)
  r.check('mini chat draft kept across collapse', (await fieldValue(r)) === 'mini draft 123', '', { on: 'product' })
  await setFullscreen(r.page, false); await setFullscreen(r.page, true)
  r.check('mini chat draft kept across leaving full screen', (await fieldValue(r)) === 'mini draft 123', '', { on: 'product' })

  // ---- Escape order: inspector first, then the layer, never the whole pane in one press
  const node = paneLoc(r, '#r-nodes .mn').nth(1)
  if (await node.count()) {
    await node.click(); await sleep(500)
    const steps = []
    for (let i = 0; i < 3; i++) { await r.page.keyboard.press('Escape'); await sleep(400); const s = await paneState(r.page); steps.push({ panel: s.panel, inspector: await paneCount(r, '.insp') }) }
    r.save('escape-order.json', steps)
    r.check('first Escape closes the inspector, full screen stays', steps[0].inspector === 0 && steps[0].panel === 'fullscreen', steps[0], { on: 'product' })
  }
  await setFullscreen(r.page, false)
  const finalMain = await mainText(r)
  r.check('main composer draft unchanged by the pane and mini chat', finalMain === 'MAIN DRAFT KEEP', JSON.stringify(finalMain), { on: 'product' })

  // ---- A21 item 11 step 1, "with no attachment": the queued message as the root received it
  const ANAME = 'the queued message reached the root as text only, no attachment (A21 item 11.1)'
  const got = personMessage(r.records('user/message', r.logPath(sid)), QUEUED, t0)
  if (got === null) r.pending(ANAME, 'the root session log could not be read', { on: 'script' })
  else if (!got) r.pending(ANAME, 'the root did not take the message within the run', { on: 'script' })
  else r.check(ANAME, textOnly(got), JSON.stringify((got.data?.content ?? []).map(p => p?.type)), { on: 'product' })
}
