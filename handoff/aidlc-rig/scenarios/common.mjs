// Steps shared by the scenario scripts. Each takes the ScenarioRun `r` (lib/scenario.mjs) and records checks on it.
// Everything that touches the pane or the right sidebar acts on the FOREGROUND session only (lib/app.mjs RIGHT):
// Cortex keeps a hidden right sidebar for every retained background session.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  RIGHT, SEL, answerQuestion, apiGet, applySetup, composer, contextRows, leading, newSession, openPane, openQuestion, openRepoSettings, pageStateFn, paneClick, paneState, saveRepoSettings, selectSession, send, sessionId, neutralText,
  setFullscreen, settingsLayer, settledScreen, setupVerdict, sleep, turnOnAidlc, until, visible, waitIdle,
} from '../lib/app.mjs'
import {
  APP_PATHS, DOM_LIMIT, PANE, T, checksArgs, checksFn, classifyRequests, consistArgs, consistFn, dockChipFn, dockChipVerdict, jumpArgs, jumpPass, jumpStartFn, jumpStopFn, TRUNC_SETTLE_MS, truncArgs, truncFn, truncPass, truncSettleFn,
} from '../lib/probes.mjs'
import { ProductStop, clientBuildTime } from '../lib/scenario.mjs'

/**
 * Opens a session on a (fresh, optionally seeded) workspace. `prepare(dir)` runs after the copy and before the
 * session exists (L6 installs its packages there), so the session's first scan already sees the finished folder.
 * @returns the workspace folder.
 */
export async function openWorkspaceSession(r, name, from, { prepare } = {}) {
  const dir = r.workspace(name, from)
  if (prepare) await prepare(dir)
  await newSession(r.page, { workspace: dir })
  return dir
}

/**
 * `/aidlc on`, then (with `apply`) the setup card's "Set up AIDLC". With `apply` it records the check "AIDLC set up from the setup card (pane screen=pane)": ok only when POST
 * /api/aidlc/setup answered 2xx and the pane reached screen=pane (or the pane was already set up); the detail names
 * the status, the refusal code and message (lib/app.mjs setupVerdict). Without `apply` it only notes the activation.
 * @returns the short description of what happened (turnOnAidlc's `text`). activateSetUp is the same with the verdict.
 */
export async function activate(r, { apply = true } = {}) {
  return (await activation(r, apply)).text
}

/**
 * activate with apply, for a scenario that must stop on a failed setup (L02 on a pane that shows "off"): the same
 * `/aidlc on`, setup card click and SETUP_CHECK. @returns the setup verdict's ok.
 */
export async function activateSetUp(r) {
  return (await activation(r, true)).ok
}

async function activation(r, apply) {
  const res = await turnOnAidlc(r.page, { apply })
  r.note(`activation: ${res.text}`)
  return { text: res.text, ok: apply ? recordSetup(r, res) : true }
}

/**
 * The pane's settled screen (lib/app.mjs settledScreen: not loading, the same on two reads, an "off" held for
 * OFF_GRACE_MS), for a scenario that must branch on it before setting up (L02). Never one instant paneState read.
 */
export const settledPaneScreen = r => settledScreen(r.page)
/** The check activate and setUp record (new client). */
export const SETUP_CHECK = 'AIDLC set up from the setup card (pane screen=pane)'

/** Records SETUP_CHECK from an applySetup / turnOnAidlc result. @returns the verdict's ok. */
function recordSetup(r, res) {
  const v = setupVerdict(res)
  r.check(SETUP_CHECK, v.ok, v.detail, { on: 'product' })   // the setup route and the pane decide it, never the model
  return v.ok
}

/**
 * Clicks the setup card's "Set up AIDLC" in the open pane (lib/app.mjs applySetup: the setup answer is awaited from
 * before the click, the pane polled only after a 2xx) and records SETUP_CHECK, so a refused setup is named (status,
 * code, message) where it happens instead of surfacing later as a timeout. The only way a scenario clicks the setup
 * card (test/l12.test.mjs lints it). `before`: a SETTLED screen the caller already read (settledPaneScreen); left out,
 * applySetup reads the settled screen itself, which is how the scenarios call it. A settled "pane" is ok ("already
 * set up", nothing clicked); a settled "off", a loading pane that never settles or a missing card fail the check.
 * @returns true when the setup succeeded; the scenarios stop on false, since nothing after a failed setup can pass.
 */
export async function setUp(r, { before } = {}) {
  const res = await applySetup(r.page, { before })
  const setup = res.setup ? ` (setup POST ${res.setup.status}${res.setup.code ? ` ${res.setup.code}` : ''})` : ''
  r.note(`clicked "Set up AIDLC": pane screen=${res.screen ?? 'absent'}${setup}`)
  return recordSetup(r, res)
}

/** The check setUpWithDesignSignoff records before the setup click. */
export const SIGNOFF_HELD = "a person's design sign-off held on the setup card (Light plus Design sign-off and a sign-off record)"
/** The check setUpWithDesignSignoff records on the file the setup wrote. */
export const SIGNOFF_WRITTEN = 'the setup wrote the design sign-off (design_precondition "record", human_required_gates has "design")'
/** Name of the sign-off record option of "Design approval before building" (pane settings copy, designRules.record). */
const RECORD_RULE = "A person's sign-off record"

/**
 * Does a written `aidlc/aidlc.config.toml` ask for a person's design sign-off? `[review]` design_precondition =
 * "record" and human_required_gates listing "design". Pure (a line read of the `[review]` table).
 * @returns {{ ok: boolean, design: string|null, gates: string[]|null }}
 */
export function designSignoffFacts(toml) {
  const lines = String(toml ?? '').replace(/\r\n/gu, '\n').split('\n')
  let inReview = false; let design = null; let gates = null
  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/u, '').trim()
    const table = /^\[([^\]]+)\]$/u.exec(line)
    if (table) { inReview = table[1].trim() === 'review'; continue }
    if (!inReview) continue
    const d = /^design_precondition\s*=\s*"([^"]*)"$/u.exec(line); if (d) design = d[1]
    const g = /^human_required_gates\s*=\s*\[(.*)\]$/u.exec(line); if (g) gates = [...g[1].matchAll(/"([^"]*)"/gu)].map(m => m[1])
  }
  return { ok: design === 'record' && !!gates && gates.includes('design'), design, gates }
}

/**
 * Sets a new repo up the person's way with a design sign-off (requests/A23.md item 9, variant (b), for the scenarios
 * whose proof IS a design approval: L2 and L16). Light gives no design approval card (A.8b: no sign-off anywhere), so
 * on the setup card the person opens "Change", keeps Light, ticks Design under "Needs a person's sign-off", picks
 * "A person's sign-off record" under "Design approval before building" and saves (the choice is held on the card,
 * nothing written), then clicks "Set up AIDLC" (setUp). Records SIGNOFF_HELD and, after a good setup, SIGNOFF_WRITTEN.
 * RIG_DESIGN_SIGNOFF=0 sets up with the defaults instead (once the plan keeps a design approval card under Light).
 * `before`: a settled screen already read. A screen other than the setup card goes straight to setUp, which judges it.
 * @returns setUp's verdict (true when the setup succeeded).
 */
export async function setUpWithDesignSignoff(r, ws, { before } = {}) {
  if (process.env.RIG_DESIGN_SIGNOFF === '0') { r.note('RIG_DESIGN_SIGNOFF=0: set up with the defaults (no design sign-off chosen)'); return setUp(r, { before }) }
  const screen = before ?? await settledPaneScreen(r)
  if (screen !== 'notSetUp') return setUp(r, { before: screen })
  // the approval a sign-off asks for is recorded by a tech-lead of the roster the setup seeds from the git identity
  r.note(`git identity for the design sign-off: ${gitIdentity(ws)}`)
  let held = false; let detail = ''
  try {
    const layer = await openRepoSettings(r.page, { from: 'change' })
    // the layer draws its radios once the settings are read; A08a's frame-gated state lands one frame after a click
    await until(async () => ((await layer.getByRole('radio', { name: leading('Light') }).count()) > 0 ? true : null), { timeout: 15000, every: 200 })
    const box = layer.getByRole('checkbox', { name: leading('Design') }).first()
    const rule = layer.getByRole('radio', { name: RECORD_RULE, exact: true }).first()
    if (!(await box.isChecked())) await box.click()
    if (!(await rule.isChecked())) await rule.click()
    const picked = !!(await until(async () => ((await box.isChecked()) && (await rule.isChecked()) ? true : null), { timeout: 5000, every: 200 }))
    const saved = await saveRepoSettings(layer)
    const closed = !!(await until(async () => ((await settingsLayer(r.page).count()) === 0 ? true : null), { timeout: 5000, every: 200 }))
    const card = await paneState(r.page)
    const custom = /\bCustom\b/u.test(card.text ?? '')
    held = picked && closed && card.screen === 'notSetUp' && custom
    detail = `ticked and picked: ${picked}; layer closed: ${closed}; save asked: ${saved.asked ? saved.question : 'no'}; card ${card.screen}, ${custom ? 'reads Custom' : 'does not read Custom'}`
  } catch (e) { detail = neutralText(String(e?.message ?? e)) || 'the settings layer could not be used' }
  r.check(SIGNOFF_HELD, held, detail, { on: 'product' })
  if (!held) return false
  const ok = await setUp(r)
  if (ok) {
    const f = existsSync(configFile(ws)) ? designSignoffFacts(readFileSync(configFile(ws), 'utf8')) : null
    r.check(SIGNOFF_WRITTEN, !!f?.ok, f ? { design_precondition: f.design, human_required_gates: f.gates } : 'aidlc/aidlc.config.toml was not written', { on: 'product' })
  }
  return ok
}

/**
 * Waits until `done(state)` while clicking "Approve design" on every design approval card that comes (a run under
 * Light asks for none, A.8b; with a design sign-off each task's design may ask). For the scenarios whose proof is not
 * the approval itself (L3, L15, L17): an approval is neither required nor a failure. Records the check `name`;
 * `on` is the caller's hint of who has to act when the state never comes (what is waited for depends on the scenario:
 * a state the host must reach by itself is 'product', one the model has to work towards is 'model').
 * `stopWhen(state)`: a reason (text) why the awaited state can no longer come (the run finished, paused for another
 * reason, asked a question nobody answers here: `earlyEnd`), or null. The wait then ends at once instead of running
 * to its timeout, and the check is recorded as PENDING "not exercised: <reason>" with the caller's hint, never as a
 * pass. @returns {{ state: object|null, approvals: number, stopped?: string }}
 */
export async function approveUntil(r, name, done, { timeout = 1500000, every = 5000, stopWhen, on } = {}) {
  let approvals = 0
  let sameCard = 0   // clicks in a row with the approval card still up at the next poll
  let stopped = null
  const state = await until(async () => {
    const s = await paneState(r.page)
    if (!s.present) return null
    if (done(s)) return s
    if (stopWhen) { const why = await stopWhen(s); if (why) { stopped = String(why); return { rigStopped: true } } }
    if (s.now?.kind === 'approval' && (s.now.buttons ?? []).includes('Approve design')) {
      approvals++; sameCard++
      const stop = await clickInPoll(r, 'Approve design')
      if (stop) return stop
    } else sameCard = 0
    return null
  }, { timeout, every })
  if (state instanceof ProductStop) {
    // the host refused the approval: the awaited state can never come, and that is the product, whatever the caller hinted
    r.check(name, false, `not reached: the run was stopped at design approval ${approvals}; ${state.message}`, { on: 'product' })
    throw state
  }
  if (stopped !== null) {
    r.pending(name, `not exercised: ${stopped} (${approvals} design approvals clicked on the way)`, { on })
    return { state: null, approvals, stopped }
  }
  const v = approveWaitVerdict({ reached: !!state, on, sameCard, approvals, timeout, lastAnswer: r.actionAnswers?.at(-1) ?? null })
  const last = state ? '' : JSON.stringify(await paneState(r.page)).slice(0, 300)
  r.check(name, !!state, state ? `screen=${state.screen} now=${state.now?.kind ?? '-'}; design approvals clicked on the way: ${approvals}` : `${v.detail}; last: ${last}`, { on: v.on })
  return { state, approvals }
}

/** How long a pause or a question must stay up before `earlyEnd` takes the awaited state as out of reach. */
export const EARLY_END_HOLD_MS = 60000

/**
 * A `stopWhen` for approveUntil (and any poll over the Now card): tells when a state the scenario waits for can no
 * longer come, so the wait does not run to a timeout of up to an hour (L15: the round limit card after the run had
 * finished early). Fed one state per poll (`{ now: { kind, text } }`: paneState, or a snapshot's Now card); returns
 * the reason, or null while the wait should go on:
 * - the Now card is "done": at once;
 * - the Now card is "paused" and `awaited(state)` is false (a pause other than the one waited for), held `holdMs`;
 * - the Now card is "question" (nobody answers it in these waits), held `holdMs`.
 * A card that changes or goes away starts the hold again. Pure but for `now`.
 */
export function earlyEnd({ awaited = () => false, holdMs = EARLY_END_HOLD_MS, now = Date.now } = {}) {
  let held = null   // { kind, since }
  return s => {
    const kind = s?.now?.kind ?? null
    if (kind === 'done') return 'the run finished'
    if ((kind !== 'paused' && kind !== 'question') || awaited(s)) { held = null; return null }
    if (held?.kind !== kind) held = { kind, since: now() }
    if (now() - held.since < holdMs) return null
    const said = String(s.now.text ?? '').replace(/\s+/gu, ' ').slice(0, 120)
    return kind === 'paused' ? `the run paused for another reason and stayed paused for ${Math.round(holdMs / 1000)} s ("${said}")` : `the run asked a question and waited ${Math.round(holdMs / 1000)} s for an answer ("${said}")`
  }
}

/**
 * Who has to act when `approveUntil` ran out of time. The caller's hint stands, except when the approval card was
 * still up after the last STUCK_CARD_CLICKS clicks in a row: the click reached the host and the card did not close,
 * which no model step can cause, so it is the product. Pure.
 */
export const STUCK_CARD_CLICKS = 3
export function approveWaitVerdict({ reached, on, sameCard = 0, approvals = 0, timeout = 0, lastAnswer = null }) {
  if (reached) return { on, detail: '' }
  const base = `not within ${timeout / 1000}s (${approvals} design approvals clicked)`
  if (sameCard < STUCK_CARD_CLICKS) return { on, detail: base }
  const said = lastAnswer ? `the last answer was ${answerText(lastAnswer)}` : 'no answer of the host was seen'
  return { on: 'product', detail: `${base}; the approval card stayed up through the last ${sameCard} clicks (${said})` }
}

/**
 * Polls the pane state until `pred(state)`; records a check named `name`. `on`: the caller's hint of who has to act
 * when the state never comes ('product' for a state the host reaches by itself, 'model' for one the model has to work
 * towards). @returns the state or null.
 */
export async function waitPane(r, name, pred, { timeout = 120000, every = 1000, on } = {}) {
  const st = await until(async () => { const s = await paneState(r.page); return s.present && pred(s) ? s : null }, { timeout, every })
  r.check(name, !!st, st ? `screen=${st.screen} now=${st.now?.kind ?? '-'} ${st.now?.text?.slice(0, 120) ?? ''}` : `not within ${timeout / 1000}s; last: ${JSON.stringify(await paneState(r.page)).slice(0, 300)}`, { on })
  return st
}
export const nowIs = kind => s => s.now?.kind === kind
export const textHas = re => s => re.test(s.text)

/** How long prompt() looks for the composer or a card before it takes the page as lost. */
export const HOLD_WAIT_MS = 60000

/**
 * Is a turn open in these `turn/` records of one session log: the newest of its turn/start and turn/end records is a
 * start (by time, then seq). Pure. No records: false.
 */
export function turnOpen(turns) {
  const rows = (turns ?? []).filter(x => x?.type === 'turn/start' || x?.type === 'turn/end')
    .sort((x, y) => (x.time ?? 0) - (y.time ?? 0) || (x.seq ?? 0) - (y.seq ?? 0))
  return rows.length > 0 && rows.at(-1).type === 'turn/start'
}

/** The `turn/` records of session `sid`, or null when its log cannot be read (or `r` is a test stand-in without logs). */
export function turnRecords(r, sid) {
  if (!sid || typeof r.records !== 'function' || typeof r.logPath !== 'function') return null
  const path = r.logPath(sid); if (!path) return null
  const t = r.records('turn/', path)
  return Array.isArray(t) ? t : null
}

/** How long waitIdleLogged waits for the turn of a message it just sent to show in the session log. */
export const TURN_START_WAIT_MS = 30000

/**
 * waitIdle confirmed against the session log (L2-aw1: a baseline turn was reported idle after 26 s while the log
 * showed it running for minutes; the page had lost "Stop generating" for a moment): idle is returned only when the
 * page is idle AND the foreground session's log has no open turn. With `after` (the time a message was sent) the log
 * must also show a turn/start at or after it, waited for at most TURN_START_WAIT_MS (a queued message starts its turn
 * after the running one). A log that cannot be read leaves the page's word (noted once per run).
 * @returns seconds until idle, or -1 on timeout (as waitIdle).
 */
export async function waitIdleLogged(r, { timeout = 300000, settle = 3000, after = null, every = 2000, startWait = TURN_START_WAIT_MS } = {}) {
  const t0 = Date.now(); let told = false
  for (;;) {
    const rest = timeout - (Date.now() - t0)
    if (rest <= 0) return -1
    if ((await waitIdle(r.page, { timeout: rest, settle })) < 0) return -1
    if (typeof r.records !== 'function') return (Date.now() - t0) / 1000
    const sid = await sessionId(r.page).catch(() => null)
    const turns = turnRecords(r, sid)
    if (turns === null) {
      if (!r.idleUnconfirmed) { r.idleUnconfirmed = true; r.note('idle could not be confirmed against the session log (no readable log of the foreground session): the page alone was believed') }
      return (Date.now() - t0) / 1000
    }
    const open = turnOpen(turns)
    const started = after === null || turns.some(x => x.type === 'turn/start' && (x.time ?? 0) >= after - 2000)
    if (!open && (started || Date.now() - after >= startWait)) {
      if (!started) r.note(`no turn/start in the session log within ${Math.round(startWait / 1000)} s of the message sent at ${new Date(after).toISOString()}: taken as idle`)
      return (Date.now() - t0) / 1000
    }
    if (open && !told) { told = true; r.note(`the page showed no "Stop generating" ${((Date.now() - t0) / 1000).toFixed(0)} s into the wait but the session log has an open turn: waiting on the log (L2-aw1 item 4)`) }
    await sleep(every)
  }
}

/** Which of a question card, a plan review or the composer shows, or null. */
const holder = async page => (await openQuestion(page)) ?? ((await composer(page).isVisible().catch(() => false)) ? 'composer' : null)

/**
 * What holds the composer's place before `text` is sent: 'question', 'plan' or 'composer', looked for up to `wait`.
 * When none shows, the page is taken as lost ONCE per call: composerLost saves the evidence and brings the page back,
 * then the look is repeated. @returns the holder, or null when the second look found none either.
 */
async function composerOrCard(r, text, wait = HOLD_WAIT_MS) {
  const held = await until(() => holder(r.page), { timeout: wait, every: 500 })
  if (held !== null) return held
  await composerLost(r, text)
  return until(() => holder(r.page), { timeout: wait, every: 500 })
}

/**
 * Was the page loaded before the newest client build (then it is reloading or showing an older pane)? Pure.
 * @returns {'older-page'|'current-page'|'unknown'}
 */
export const pageAgainstBuild = (timeOrigin, built) => (typeof timeOrigin !== 'number' || built === null || built === undefined ? 'unknown' : built > timeOrigin + 1000 ? 'older-page' : 'current-page')

/**
 * Neither the composer nor a card showed (L2-aw1 failure B: both times inside a rebuild of lib/client.js, and no
 * picture told a reloading page from a product fault). Saves a picture and the page state (`composer-lost-N.png`,
 * `.json`: url, readyState, page load time against the client build, the drawn buttons and inputs), then brings the
 * page back once: the CDP link is reattached, and when the composer is still missing the page is reloaded and the
 * session that was in the foreground is selected again.
 */
export async function composerLost(r, text) {
  const n = (r.composerLostCount = (r.composerLostCount ?? 0) + 1)
  const sid = await sessionId(r.page).catch(() => null)
  const state = await Promise.resolve().then(() => r.page.evaluate(pageStateFn)).catch(e => ({ error: String(e?.message ?? e).split('\n')[0] }))
  const built = clientBuildTime()
  const against = pageAgainstBuild(state.timeOrigin, built)
  r.save?.(`composer-lost-${n}.json`, { at: new Date().toISOString(), before: text.slice(0, 60), session: sid, clientBuilt: built === null ? null : new Date(built).toISOString(), page: against, state })
  try { await r.shot?.(`composer-lost-${n}`) } catch { /* a page that cannot be pictured is in the state file */ }
  r.note(`neither the composer nor a card showed before "${text.slice(0, 60)}": picture and page state saved (composer-lost-${n}; readyState ${state.readyState ?? state.error ?? '?'}, ${against === 'older-page' ? 'the page is OLDER than the client build: it is reloading or stale (env)' : against === 'current-page' ? 'the page is newer than the client build' : 'page age unknown'}); reattaching once`)
  try { await r.reattach?.() } catch (e) { r.note(`reattach: ${String(e?.message ?? e).split('\n')[0]}`) }
  if ((await until(() => holder(r.page), { timeout: 5000, every: 500 })) !== null) return
  try {
    await r.page.reload?.({ waitUntil: 'domcontentloaded', timeout: 30000 })
    await composer(r.page).waitFor?.({ timeout: 30000 }).catch(() => {})
    const now = await sessionId(r.page).catch(() => null)
    if (sid && now !== sid) r.note(`after the reload the foreground session was ${now ?? 'none'}: ${(await selectSession(r.page, sid).catch(() => false)) ? 'the session of before was selected again' : `the session of before (${sid}) could not be selected`}`)
    else r.note('page reloaded once')
  } catch (e) { r.note(`reload: ${String(e?.message ?? e).split('\n')[0]}`) }
}

/**
 * Sends a prompt and waits for the main turn to go idle (long AIDLC runs keep going through goal rounds).
 * A question card (ask_user_question) or a plan review takes the main composer's place while it waits, so the
 * composer is never waited on blindly: first whichever of the two shows (up to 60 s), and an open card is answered
 * the way a person would. `onQuestion: 'answer'` (default) sends `text` through the question composer as the answer
 * (the text is then delivered, nothing else is typed); `'skip'` skips every question and sends `text` through the
 * main composer once the turn the skip resumed is idle. A plan review card is approved, then `text` is sent. A card
 * that will not close throws with the reason (never the composer's 30 s click timeout), and so does a
 * screen where neither the composer nor a card shows within 60 s, after a picture and the page state were saved and
 * the page was reattached or reloaded once (composerLost). Idle is confirmed against the session log (waitIdleLogged).
 * @returns seconds until idle, or -1 on timeout (as waitIdle).
 */
export async function prompt(r, text, { timeout = 600000, onQuestion = 'answer', depth = 0, holdWait = HOLD_WAIT_MS } = {}) {
  const held = await composerOrCard(r, text, holdWait)
  if (held === null) throw new Error(`neither the composer nor a question/plan card showed within 60 s, so "${text.slice(0, 60)}" could not be sent`)
  // a turn still running (an AIDLC goal round): the composer queues the message behind it (lib/app.mjs send), and
  // the wait below then covers both turns
  if (held === 'question' || held === 'plan') {
    const answer = held === 'question' && onQuestion === 'answer'
    const a = await answerQuestion(r.page, answer ? text : '')
    r.note(`a ${held === 'plan' ? 'plan review' : 'question'} card held the composer before "${text.slice(0, 60)}": ${a.answered} answered${answer && a.answered ? ' with this text' : ''}, ${a.skipped} skipped${a.why ? ` (${a.why})` : ''}`)
    if (!a.closed) throw new Error(`the ${held === 'plan' ? 'plan review' : 'question'} card in the composer's place did not close (${a.why ?? 'no reason'}), so "${text.slice(0, 60)}" could not be sent`)
    if (answer && a.answered) {
      const s = await waitIdleLogged(r, { timeout, settle: 5000 })
      r.note(`turn answered "${text.slice(0, 60)}" idle after ${s < 0 ? 'TIMEOUT' : s.toFixed(0) + ' s'}`)
      return s
    }
    // the skip (or the approval) resumed the turn: the main composer is sent to once that turn is idle
    if ((await waitIdleLogged(r, { timeout, settle: 5000 })) < 0) { r.note(`turn resumed by the card not idle within ${Math.round(timeout / 1000)} s; "${text.slice(0, 60)}" not sent`); return -1 }
    if ((await openQuestion(r.page)) !== null) {
      if (depth >= 3) throw new Error(`a card held the composer again after ${depth + 1} answers, so "${text.slice(0, 60)}" could not be sent`)
      return prompt(r, text, { timeout, onQuestion: 'answer', depth: depth + 1 })
    }
  }
  const sentAt = Date.now()
  const how = await send(r.page, text)
  const s = await waitIdleLogged(r, { timeout, settle: 5000, after: sentAt })
  r.note(`turn "${text.slice(0, 60)}" ${how === 'queued' ? '(queued behind a running turn) ' : ''}idle after ${s < 0 ? 'TIMEOUT' : s.toFixed(0) + ' s'}`)
  return s
}

/**
 * Sends a prompt (as prompt(), a card in the composer's place included) and returns as soon as it is on its way,
 * WITHOUT waiting for the turn to end: for a scenario that must act while the model works (click the setup card as
 * soon as it shows, restart during a task). @returns {'sent'|'queued'|'answered'}
 */
export async function promptNoWait(r, text) {
  const held = await composerOrCard(r, text)
  if (held === null) throw new Error(`neither the composer nor a question/plan card showed within 60 s, so "${text.slice(0, 60)}" could not be sent`)
  if (held === 'question' || held === 'plan') {
    const a = await answerQuestion(r.page, held === 'question' ? text : '')
    if (!a.closed) throw new Error(`the ${held === 'plan' ? 'plan review' : 'question'} card in the composer's place did not close (${a.why ?? 'no reason'}), so "${text.slice(0, 60)}" could not be sent`)
    if (held === 'question' && a.answered) { r.note(`"${text.slice(0, 60)}" given as the answer to a question card`); return 'answered' }
  }
  const how = await send(r.page, text)
  r.note(`"${text.slice(0, 60)}" ${how}; not waiting for the turn to end`)
  return how
}

/* ------------------------------------------------------------------ the pane, scoped to the foreground session */

/** Elements of the foreground pane matching a selector written in the mockup's names (translated). */
export const paneLoc = (r, mock) => r.page.locator(PANE).first().locator(T(mock))
/** How many elements of the foreground pane match a mockup selector (translated; a list is fine). */
export const paneCount = (r, mock) => r.page.evaluate(([root, sel]) => document.querySelector(root)?.querySelectorAll(sel).length ?? 0, [PANE, T(mock)])

/**
 * The probes of C.2 item 3 at one moment, against the foreground pane: checks, truncation, self-agreement, network.
 * Network, 'real' mode: only requests made since the pane was shown in this browser are judged (`r.paneSince`, set by
 * showPane; a later `since` wins). What came before is the app shell loading (GET /, the plugin loader, the assets),
 * which refused 50 of 54 requests in every live scenario and would have hidden a real one among them (L4-av1). The
 * app's own same-origin paths pass as its control traffic (lib/probes.mjs APP_PATHS); another host or an unknown
 * same-origin path fails, and EVERY distinct refused host/path is listed (network-<label>.json holds the full list).
 * Every probe is what the pane draws or requests, whatever the model did: hint `on`, 'product' unless the caller says otherwise.
 */
export async function probeNow(r, label, { full = false, network = 'real', since = 0, on = 'product' } = {}) {
  const c = await r.page.evaluate(checksFn, checksArgs())
  r.check(`${label}: pane present`, c.present, '', { on })
  r.check(`${label}: no horizontal scroll`, !c.pageHScroll && !c.paneHScroll, c, { on })
  r.check(`${label}: no banned words`, c.banned.length === 0, c.banned.join(', '), { on })
  r.check(`${label}: DOM size`, c.domNodes < (full ? DOM_LIMIT.full : DOM_LIMIT.docked), `${c.domNodes} nodes`, { on })
  // a row caught while its height moves (a fold, an entering row) is looked at again once the motion is over: one
  // that is still cut then is a finding, one that settled or left is not (adv 8-r3 P8-r3-2)
  let t = await r.page.evaluate(truncFn, truncArgs())
  if (t.some(f => f.kind === 'moving')) { await sleep(TRUNC_SETTLE_MS); t = [...t.filter(f => f.kind !== 'moving'), ...await r.page.evaluate(truncSettleFn, truncArgs())] }
  r.check(`${label}: nothing clipped`, truncPass(t), t.filter(f => f.kind !== 'allowed' && f.kind !== 'cut' && f.kind !== 'settled').slice(0, 6), { on })
  const k = await r.page.evaluate(consistFn, consistArgs())
  r.check(`${label}: self-agreement`, k.problems.length === 0, k.problems.join('; '), { on })
  // the dock tab chip keeps its whole text clear of the tab close (requests/A20.md item 28); judged where it is drawn
  const chip = dockChipVerdict(await r.page.evaluate(dockChipFn, { right: RIGHT }).catch(() => null))
  if (chip) r.check(`${label}: the dock tab chip is whole (not clipped, its text clear of the tab close)`, chip.ok, chip.detail, { on })
  if (network) {
    const real = network === 'real'
    const from = real ? Math.max(since, r.paneSince ?? 0) : since
    const n = await classifyRequests(r.requests(from), r.page.url(), network, real ? APP_PATHS : [])
    if (n.refused) r.save(`network-${label.replace(/[^\w-]+/gu, '-')}.json`, n)
    r.check(`${label}: network allowlist (${network})`, n.refused === 0, { requests: n.total, aidlcRoutes: n.aidlc, refused: n.refused, places: n.places.map(p => `${p.place} x${p.count} (${p.reason})`) }, { on })
  }
}

/**
 * Long tasks in the page while something runs (PerformanceObserver "longtask"): `start` and `read` are page
 * functions for `page.evaluate` (L8, and L2's busiest window).
 */
export const longTasks = {
  start: () => { window.__rigLT = []; try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__rigLT.push(Math.round(e.duration)) }).observe({ type: 'longtask', buffered: false }) } catch {} },
  read: () => { const a = window.__rigLT ?? []; return { count: a.length, max: a.length ? Math.max(...a) : 0, over50: a.filter(x => x > 50).length } },
}

/**
 * Page function: is the foreground pane at rest, and is the Now card whole? `moving`: running animations with an end
 * (a looping spinner does not count) on elements of the pane. `cut`: text-bearing elements of the Now card whose box
 * is cut by an ancestor that clips (overflow other than visible) or by the viewport, top or bottom, by more than 1 px
 * (screen-reader-only nodes of 1 px are left out). Argument: { pane, now } selectors.
 */
export function nowWholeFn(a) {
  const root = document.querySelector(a.pane); const now = root?.querySelector(a.now)
  if (!root || !now) return { present: false, moving: 0, cut: [], rect: null, kind: null }
  // the pane's layout motion (blocks folding, lanes moving) is driven by its own frame clock, not by Web Animations,
  // so getAnimations() does not see it: the root carries `data-aidlc-moving` while that motion runs (Pane.tsx)
  const layout = root.hasAttribute('data-aidlc-moving')
  const moving = (layout ? 1 : 0) + document.getAnimations().filter(x => {
    const t = x.effect?.target
    if (!t || !root.contains(t) || x.playState !== 'running') return false
    return x.effect.getComputedTiming?.().iterations !== Infinity
  }).length
  const cut = []
  const withText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 0)
  for (const e of [now, ...now.querySelectorAll('*')].filter(e => e === now || withText(e))) {
    const b = e.getBoundingClientRect()
    if (b.width <= 1 || b.height <= 1) continue
    const text = (e.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60)
    let by = null
    for (let p = e.parentElement; p && !by; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue
      const c = p.getBoundingClientRect()
      if (b.bottom > c.bottom + 1 || b.top < c.top - 1) by = (p.className && typeof p.className === 'string' ? p.className.split(/\s+/u)[0] : p.tagName.toLowerCase())
    }
    if (!by && (b.bottom > window.innerHeight + 1 || b.top < -1)) by = 'the viewport'
    if (by) cut.push({ text, by, top: Math.round(b.top), bottom: Math.round(b.bottom) })
  }
  const r = now.getBoundingClientRect()
  return { present: true, moving, layoutMoving: layout, cut: cut.slice(0, 6), rect: [Math.round(r.top), Math.round(r.height)], kind: now.dataset.kind ?? null }
}

/**
 * Is the pane at rest between two reads of nowWholeFn? Both reads show the Now card, nothing moving in either (no
 * running animation and no `data-aidlc-moving` on the root), and the card in the same place. Pure.
 */
export function atRest(prev, last) {
  return !!prev && !!last && prev.present === true && last.present === true && prev.moving === 0 && last.moving === 0
    && JSON.stringify(prev.rect) === JSON.stringify(last.rect)
}

/**
 * Waits until the foreground pane has come to rest (atRest: two reads 300 ms apart with nothing moving in either,
 * layout motion included, and the Now card in the same place), up to `timeout`. A picture taken while the card still
 * moves cuts its text (L8-av1: "Nothing needed from you." cut in half), and one taken while the blocks below it still
 * fold shows an empty band under a card that is itself already still.
 * @returns the last read of nowWholeFn plus `settled`.
 */
export async function settledNow(r, { timeout = 8000 } = {}) {
  let last = null; let prev = null
  const ok = await until(async () => {
    last = await r.page.evaluate(nowWholeFn, { pane: PANE, now: SEL.now })
    const still = atRest(prev, last)
    prev = last
    return still ? true : null
  }, { timeout, every: 300 })
  return { ...(last ?? { present: false, moving: 0, cut: [], rect: null, kind: null }), settled: ok === true }
}

/**
 * Records `${label}: the Now card is whole (nothing of it cut off once the pane is at rest)`: waits for the pane to
 * settle (settledNow), then fails when it never came to rest or when any text of the Now card is cut by a clipping
 * ancestor or the viewport. Call it before the picture of a final state. @returns the read.
 */
export async function nowWhole(r, label, { timeout = 8000 } = {}) {
  const s = await settledNow(r, { timeout })
  r.check(`${label}: the Now card is whole (nothing of it cut off once the pane is at rest)`, s.present && s.settled && s.cut.length === 0,
    !s.present ? 'no Now card in the pane' : !s.settled ? `the pane did not come to rest within ${timeout / 1000} s (${s.moving} thing(s) still moving${s.layoutMoving ? ', the layout motion among them' : ''})` : s.cut.length ? s.cut : `kind=${s.kind}`, { on: 'product' })
  return s
}

/**
 * Page function: one read of the pane's motion. `moving`: running animations and transitions with an end on elements
 * of the pane (a looping spinner does not count), plus 1 while the root carries `data-aidlc-moving` (the pane's own
 * frame-clock layout motion, which getAnimations() does not see). `sw`: the map's scrollWidth (null without a map).
 * Argument: { pane, map } selectors.
 */
export function motionFn(a) {
  const root = document.querySelector(a.pane)
  if (!root) return { present: false, moving: 0, sw: null }
  const anims = root.getAnimations({ subtree: true }).filter(x => x.playState === 'running' && x.effect?.getComputedTiming?.().iterations !== Infinity).length
  const map = root.querySelector(a.map)
  return { present: true, moving: anims + (root.hasAttribute('data-aidlc-moving') ? 1 : 0), sw: map ? map.scrollWidth : null }
}

/** How long the map's width must stay the same, with nothing moving, before the motion counts as settled (ms). */
export const MOTION_QUIET_MS = 200
/** The longest wait for the motion of a resize or a full-screen switch: the map's place/re-seat glide lasts up to 2200 ms (pane motion/rules.ts). */
export const MOTION_SETTLE_MS = 3000

/**
 * One poll of motionSettled. Pure. `st`: the previous state ({} at first); `read`: motionFn's read; `now`: ms.
 * Settled once nothing has moved and the map's width has stayed the same for MOTION_QUIET_MS.
 * @returns {{ quietSince: number|null, sw: number|null, settled: boolean }}
 */
export function motionStep(st, read, now) {
  if (!read || read.present !== true || read.moving > 0) return { quietSince: null, sw: read?.sw ?? null, settled: false }
  const quietSince = st?.quietSince != null && st.sw === read.sw ? st.quietSince : now
  return { quietSince, sw: read.sw, settled: now - quietSince >= MOTION_QUIET_MS }
}

/**
 * Waits after a viewport resize or a full-screen switch until the pane's motion has settled (motionStep, polled every
 * 100 ms, capped at `timeout`), so a picture and the probes see the pane at rest and not a map node mid-glide
 * (L10-aw1: the 768x900 states right after 1920x1080 were read 700 ms after the resize, a false clipped r-map and
 * overlapping agent rows). A timeout is recorded as the failed check `${label}: motion settled`, never passed silently.
 * @returns true when settled.
 */
export async function motionSettled(r, label, { timeout = MOTION_SETTLE_MS, on = 'product' } = {}) {
  const t0 = Date.now(); let st = {}; let last = null
  while (Date.now() - t0 <= timeout) {
    last = await r.page.evaluate(motionFn, { pane: PANE, map: T('#r-map') }).catch(() => null)
    st = motionStep(st, last, Date.now())
    if (st.settled) return true
    await sleep(100)
  }
  r.check(`${label}: motion settled`, false, `still moving ${timeout} ms after the change (${last?.moving ?? '?'} running animation(s) or the layout motion; map width ${last?.sw ?? 'none'})`, { on })
  return false
}

/**
 * Page function: finds the in-app scripted source (the DevSource the pane plays from) and keeps it on
 * `window.__rigDevSrc`: `window.__aidlcDev.source` when the dev bundle exposes it (the harness does), otherwise the
 * `source` prop of the mounted Pane (client/Body.tsx passes it), read from the React fiber of the pane root.
 * Argument: the pane selector. @returns how it was found, or null.
 */
export function devSourceFn(pane) {
  const W = window
  const isSrc = s => !!s && typeof s === 'object' && !!s.player && !!s.stats && typeof s.get === 'function'
  if (isSrc(W.__rigDevSrc)) return 'kept'
  if (isSrc(W.__aidlcDev?.source)) { W.__rigDevSrc = W.__aidlcDev.source; return 'window.__aidlcDev' }
  const el = document.querySelector(pane)
  const key = el && Object.keys(el).find(k => k.startsWith('__reactFiber$'))
  for (let f = key ? el[key] : null; f; f = f.return) {
    const s = f.memoizedProps?.source
    if (isSrc(s)) { W.__rigDevSrc = s; return 'the pane props' }
  }
  return null
}

/**
 * Page function: halts the scripted source where it is, as the mockup's doStop clears its timers: a public `hold()`
 * when the source has one, otherwise the player's `halted` flag (step() plays nothing more) and the pending step,
 * auto-approve and demo-loop timers cancelled. The fold, linger and stream timers stay, so the pane can come to rest.
 * Call devSourceFn first. @returns { halted, runs, kind, pending }.
 */
export function devHaltFn(pane) {
  const s = window.__rigDevSrc
  if (!s) return { halted: false, runs: null, kind: null, pending: null }
  if (typeof s.hold === 'function') s.hold()
  else { s.player.halted = true; for (const slot of ['loop', 'step', 'auto']) { try { s.cancel?.(slot) } catch {} } }
  const kind = document.querySelector(pane)?.querySelector('.aidlc-nowc')?.dataset.kind ?? null
  return { halted: true, runs: s.stats?.runs ?? null, kind, pending: typeof s.pending === 'function' ? s.pending() : null }
}

/** Samples per-frame movement in the foreground pane for `ms` while something happens (`during` may act). */
export async function jumpProbe(r, label, ms, { full = false, during, on = 'product' } = {}) {
  await r.page.evaluate(jumpStartFn, jumpArgs())
  if (during) await during()
  else await sleep(ms)
  const res = await r.page.evaluate(jumpStopFn)
  r.save(`jump-${label}.json`, res)
  r.check(`${label}: no jumps (${full ? 'full screen, per 60 Hz frame' : 'docked, raw and per frame'})`, jumpPass(res, full), res && { raw: res.raw, norm: res.norm, fps: res.fps }, { on })
  return res
}

/** Opens the pane (and full screen) and records how it was reached. */
export async function showPane(r, { full = false } = {}) {
  // from here on the pane can make requests of its own: the mark the network probe judges from (probeNow)
  r.paneSince ??= Date.now()
  const how = await openPane(r.page)
  if (full) await setFullscreen(r.page, true)
  r.note(`pane via ${how}${full ? ', full screen' : ''}`)
  await sleep(600)
  return paneState(r.page)
}

/** The whole text of the foreground pane, whitespace collapsed (paneState keeps only its first 1,500 characters). */
export const paneText = r => r.page.evaluate(sel => (document.querySelector(sel)?.innerText ?? '').replace(/\s+/gu, ' ').trim(), PANE)

/**
 * Gives a throwaway workspace a git repository with a local identity, when it has none: the kit seeds the team
 * roster (the tech-lead who may approve a design) from `git config user.email` when AIDLC is set up, and refuses to
 * record an approval without an identity (L6-av1: 502 "no git identity", then "not a tech-lead in the team roster").
 * A person's machine has one; the rig account does not. Only the workspace's own .git/config is written.
 * @returns a short description of what was done.
 */
export function gitIdentity(dir, { name = 'Rig Tester', email = 'rig-tester@example.invalid' } = {}) {
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 30000, windowsHide: true })
  const did = []
  if (!existsSync(join(dir, '.git'))) { const x = git('init', '-q'); if (x.status !== 0) return `git init failed: ${(x.stderr || x.error?.message || '').trim().slice(0, 120)}`; did.push('git init') }
  if (!(git('config', '--local', 'user.email').stdout ?? '').trim()) { git('config', '--local', 'user.email', email); git('config', '--local', 'user.name', name); did.push(`local identity ${email}`) }
  return did.length ? did.join(', ') : 'already a repository with a local identity'
}

/**
 * showPane, tried again until it works (up to `timeout`): right after a request, a reload or a server restart the
 * session's AIDLC badge, tab or guide entry may not be drawn yet, and one failed try must not end a scenario
 * (L6-av1: a restart that came back slowly ended the run). @returns the pane state, or null (noted) when it never opened.
 */
export async function showPaneWhenReady(r, { full = false, timeout = 120000 } = {}) {
  const st = await until(async () => { try { return await showPane(r, { full }) } catch { return null } }, { timeout, every: 3000 })
  if (!st) r.note(`the pane could not be opened within ${Math.round(timeout / 1000)} s (no badge, AIDLC tab or guide entry)`)
  return st
}

/* ------------------------------------------------------------------ pane actions and the host's answer */

/** A pane action request: a POST to the plugin's routes (approve, request changes, resume, setup, config...). */
export const ACTION_PATH = /\/api\/aidlc\/[a-z][\w-]*/iu
export const isActionRequest = (method, url) => String(method).toUpperCase() === 'POST' && ACTION_PATH.test(String(url).split('?')[0])
/** How many non-2xx answers in a row to the same pane button stop the scenario (a single 409 can be a card closing under the click). */
export const REFUSED_LIMIT = 3
/** How long a click waits for the answer of a request it started. */
export const ACTION_ANSWER_MS = 8000

/** One answer of the host to a pane action, from the status and the JSON body (`{ ok, code, message }`). Pure. */
export function actionAnswer(status, body, url = '') {
  const path = (String(url).split('?')[0].match(ACTION_PATH) ?? [''])[0]
  const b = body && typeof body === 'object' ? body : {}
  const text = v => (typeof v === 'string' && v ? v.replace(/\s+/gu, ' ').slice(0, 300) : null)
  return { path, status: Number(status) || 0, ok: status >= 200 && status < 300, code: text(b.code), message: text(b.message ?? b.error) }
}
export const answerText = a => `POST ${a.path} ${a.status}${a.code ? ` code=${a.code}` : ''}${a.message ? `: ${a.message}` : ''}`

/**
 * Counts the refusals in a row per button: a 2xx answer clears the button's count, a non-2xx one adds to it, a click
 * that sent no request (a button that only opens a form) changes nothing. `track` is `{ [button]: number }`. Pure
 * but for `track`. @returns the count after this answer.
 */
export function refusedInARow(track, name, answer) {
  if (!answer) return track[name] ?? 0
  track[name] = answer.ok ? 0 : (track[name] ?? 0) + 1
  return track[name]
}
export const refusedCheck = (name, a) => `"${name}" is accepted by the host (POST ${a.path})`
export const refusedDetail = (name, n, a) => `the host refused "${name}" ${n} times in a row, the last with ${answerText(a)}; a refusal of the host is the product, not the model: the scenario stops here`

/**
 * Listens for the pane action requests of one click. `done()` waits (up to `wait` ms) for the answers of the
 * requests seen so far and returns the last answer or null when the click sent none.
 */
export function watchAction(page, { wait = ACTION_ANSWER_MS } = {}) {
  if (typeof page?.on !== 'function') return { done: async () => null }
  let asked = 0
  const seen = []
  const mine = q => { try { return isActionRequest(q.method(), q.url()) } catch { return false } }
  const onReq = q => { if (mine(q)) asked++ }
  const onFail = q => { if (mine(q)) asked-- }
  const onRes = async res => {
    const q = res.request()
    if (!mine(q)) return
    let body = null
    try { body = await res.json() } catch { /* no JSON body: the status alone */ }
    seen.push(actionAnswer(res.status(), body, q.url()))
  }
  page.on('request', onReq); page.on('requestfailed', onFail); page.on('response', onRes)
  return {
    async done() {
      const t0 = Date.now()
      while (asked > seen.length && Date.now() - t0 < wait) await sleep(100)
      page.off('request', onReq); page.off('requestfailed', onFail); page.off('response', onRes)
      return seen.at(-1) ?? null
    },
  }
}

/** How long `click` waits after a refusal before it looks whether the pane still offers the button and clicks again. */
export const REFUSED_RETRY_MS = 2000

/** Does the foreground pane still offer a button of that name (the lookup of `paneClick`: exact, then substring)? */
export async function paneOffers(page, name) {
  const root = page.locator(SEL.pane).first()
  return (await root.getByRole('button', { name, exact: true }).first().count()) > 0 || (await root.getByRole('button', { name }).first().count()) > 0
}

/**
 * Clicks a pane button (Now card actions etc.), records it, and reads the host's answer to the request the click
 * sent (POST /api/aidlc/...). A non-2xx answer is noted with status, code and message, and the verdict is reached
 * INSIDE this one call, so a scenario that clicks a button once gets it too (L5 and L9 click the campaign
 * "Approve design" once and then wait for hours under a model hint): after a refusal it waits REFUSED_RETRY_MS and,
 * while the pane still offers a button of that name, clicks it again, until a 2xx answer, a click that sends
 * nothing, the button being gone, or REFUSED_LIMIT refusals in a row. At the limit the check
 * `"<button>" is accepted by the host` fails with on:'product' and a ProductStop is thrown: the scenario ends there
 * and runScenario writes the report and the model trace (L6 w1 clicked a refused "Approve design" about 110 times
 * and would have blamed the model). A single refusal after which the button is gone stays a note: the card closed
 * under the click. Once stopped, every later click throws the same stop without clicking.
 * `retryWait`: the pause before a repeat click (tests shorten it).
 * @returns the last answer ({ path, status, ok, code, message }) or null when the click sent no request.
 */
export async function click(r, name, { retryWait = r.refusedRetryMs ?? REFUSED_RETRY_MS } = {}) {
  if (r.stopped) throw r.stopped
  let refused = null   // the refusal this call is repeating the click after
  // a covered window reports document.hidden, which holds the pane's toasts back (requests/A20.md item 38)
  await r.page.bringToFront?.().catch(() => {})
  for (;;) {
    const watch = watchAction(r.page)
    let answer = null
    const clickedAt = Date.now()
    try { await paneClick(r.page, name); await sleep(800) } catch (e) {
      // a repeat click on a button that went away between the look and the click: the card closed, not a script fault
      if (refused && !(await paneOffers(r.page, name).catch(() => true))) return gone(r, name, refused)
      throw e
    } finally { answer = await watch.done().catch(() => null) }
    r.note(`clicked "${name}"${answer ? ` (${answerText(answer)})` : ''}`)
    if (answer) (r.actionAnswers ??= []).push(answer)
    const n = refusedInARow(r.refused ??= {}, name, answer)
    if (!answer || answer.ok) return answer
    // the pane's answer to a refusal is judged once per call, on the first one (a repeat click gives the same answer)
    if (!refused) await refusalShown(r, name, answer, clickedAt)
    if (n >= REFUSED_LIMIT) {
      const detail = refusedDetail(name, n, answer)
      r.check(refusedCheck(name, answer), false, detail, { on: 'product' })
      r.stopped = new ProductStop(detail)
      throw r.stopped
    }
    // refused: the card may have closed under the click (then the refusal is only the note above), or the host
    // refuses an action the pane still offers; only clicking it again tells the two apart
    refused = answer
    await sleep(retryWait)
    if (!(await paneOffers(r.page, name).catch(() => false))) return gone(r, name, refused)
  }
}
/**
 * What the pane does with a refusal of the host (requests/A20.md item 38): within 2 s it shows the host message (a
 * pane toast `[data-aidlc-id="toast"]` or the card), the button is enabled again while the card still offers it, and the pane
 * reads the whole snapshot once (`/api/aidlc/snapshot?...since=-1`) after the refusal. No model call is involved: a
 * failure is the product's. Judged once per `click` call (the first refusal). Not judged where the run keeps no
 * request log (unit-test stand-ins).
 */
export const REFUSAL_SHOWN = name => `"${name}" refused: the pane shows the host message, enables the button again and reads the whole snapshot once`
async function refusalShown(r, name, answer, since) {
  if (typeof r.requests !== 'function') return
  const read = () => r.page.evaluate(([pane, msg]) => {
    // the toast is the pane's own (`data-aidlc-id="toast"` inside the pane root): read in the foreground pane only
    const root = document.querySelector(pane)
    const toast = [...(root?.querySelectorAll('[data-aidlc-id="toast"]') ?? [])].map(e => e.textContent ?? '').join(' ')
    return { said: !msg || `${toast} ${root?.innerText ?? ''}`.replace(/\s+/gu, ' ').includes(msg) }
  }, [SEL.pane, answer.message ?? '']).catch(() => ({ said: false }))
  const said = !!(await until(async () => ((await read()).said ? true : null), { timeout: 2000, every: 200 }))
  const btn = r.page.locator(SEL.pane).first().getByRole('button', { name, exact: true }).first()
  const offered = (await btn.count().catch(() => 0)) > 0
  const enabled = !offered || !!(await until(async () => ((await btn.isEnabled().catch(() => false)) ? true : null), { timeout: 3000, every: 200 }))
  const whole = !!(await until(async () => (r.requests(since).some(q => /\/api\/aidlc\/snapshot\?(?:[^#]*&)?since=-1(?:&|#|$)/u.test(String(q.url))) ? true : null), { timeout: 3000, every: 300 }))
  r.check(REFUSAL_SHOWN(name), said && enabled && whole, `${answerText(answer)}; message shown: ${said}; button ${offered ? (enabled ? 'enabled again' : 'still disabled') : 'gone with its card'}; whole snapshot read after it: ${whole}`, { on: 'product' })
}

function gone(r, name, answer) {
  r.note(`"${name}" was refused (${answerText(answer)}) and the pane no longer offers it: the card closed under the click, no verdict`)
  return answer
}

/**
 * `click` for use inside an `until` poll, which swallows what its function throws: returns the ProductStop instead
 * of throwing it (the caller returns it from the poll and throws it after), null after an ordinary click.
 */
export async function clickInPoll(r, name) {
  try { await click(r, name); return null } catch (e) { if (e instanceof ProductStop) return e; throw e }
}

/**
 * `click` only while the pane still shows a visible button of that name: a card that changed between the read and the
 * click is not an error of the run (L4-aw1: "Retry the kit" read, the card changed, the click timed out and aborted
 * the run). A click that fails because the button went away under it is noted and skipped; a host refusal still
 * stops the run (ProductStop). @returns { clicked, answer?, why? }
 */
export async function clickIfShown(r, name) {
  const btn = r.page.locator(SEL.pane).first().getByRole('button', { name, exact: true }).first()
  if (!(await btn.isVisible().catch(() => false))) return { clicked: false, why: 'not shown' }
  try { return { clicked: true, answer: await click(r, name) } } catch (e) {
    if (e instanceof ProductStop) throw e
    if (await btn.isVisible().catch(() => false)) throw e
    r.note(`"${name}" went away before the click landed: not clicked`)
    return { clicked: false, why: 'gone' }
  }
}

/** The visible transcript text (the foreground center column). Holds the person's prompts too: see `said`. */
export async function transcript(r) {
  const col = visible(r.page, SEL.centerCol)
  return (await col.count()) ? col.innerText() : r.page.locator('body').innerText()
}

/* ------------------------------------------------------------------ AIDLC transcript cards (notices) and detection */

/** The text of a session log message record (`data.message.content` parts, or a plain string). Pure. */
export function recordText(rec) {
  const m = rec?.data?.message ?? rec?.data ?? {}
  const c = m.content ?? m.text ?? ''
  return (Array.isArray(c) ? c.map(p => (typeof p === 'string' ? p : p?.text ?? '')).join(' ') : String(c)).replace(/\s+/gu, ' ').trim()
}

/**
 * The AIDLC transcript cards in `recs` (`user/message` records whose source is `{ kind: 'aidlc', form: 'notice' }`,
 * host runtime.ts card()) since `since`: [{ time, summary, text }]. Pure. The transcript draws each as a collapsed
 * row showing only its summary, inside the turn's process fold, so a regex over the transcript text misses them
 * (L7-av1: "0 suggestion lines" next to a notice in the log): count them here.
 */
export function noticesIn(recs, since = 0) {
  return (Array.isArray(recs) ? recs : [])
    .filter(x => (x.time ?? 0) >= since && x.data?.source?.kind === 'aidlc' && x.data.source.form === 'notice')
    .map(x => ({ time: x.time ?? null, summary: String(x.data.source.summary ?? ''), text: recordText(x) }))
}

/** The AIDLC transcript cards of session `sid` (default: foreground) since `since`, or null when its log is unreadable. */
export async function aidlcNotices(r, { sid, since = 0 } = {}) {
  sid ??= await sessionId(r.page)
  const path = r.logPath(sid)
  const recs = path ? r.records('user/message', path) : null
  return Array.isArray(recs) ? noticesIn(recs, since) : null
}

/**
 * The transcript's context rows sorted for the "no Injected context row for the stable section" check (pure): every
 * row with the chat's generic "Injected context" label (any context-only group: runtime context, skill catalog
 * snapshots, ...), and among them the ones that name AIDLC, which are the stable section's. AIDLC's own notice cards
 * carry their own summary and are neither. @param {{ text: string, summary?: string|null }[]} rows
 */
export function contextRowsOf(rows) {
  const generic = (rows ?? []).filter(x => /Injected context/u.test(`${x.text ?? ''} ${x.summary ?? ''}`))
  return { generic, stable: generic.filter(x => /\bAIDLC\b/u.test(`${x.text ?? ''} ${x.summary ?? ''}`)) }
}

/** The summaries of the foreground transcript's context rows that are drawn and visible now (lib/app.mjs contextRows). */
export const noticeRows = async r => (await contextRows(r.page)).filter(x => x.visible).map(x => x.text)

/** Records of one `plugin:aidlc/<name>` type in session `sid` (default: foreground) since `since`, or null. */
export async function aidlcRecords(r, name, { sid, since = 0 } = {}) {
  sid ??= await sessionId(r.page)
  const path = r.logPath(sid)
  const recs = path ? r.records(`plugin:aidlc/${name}`, path) : null
  return Array.isArray(recs) ? recs.filter(x => (x.time ?? 0) >= since) : null
}

/** The foreground pane's detection strip text (`.detect` in the mockup's names), or null when none is drawn. */
export const detectStrip = r => r.page.evaluate(([root, sel]) => { const e = document.querySelector(root)?.querySelector(sel); return e ? (e.innerText ?? '').replace(/\s+/gu, ' ').trim() : null }, [PANE, T('.detect')])

/**
 * After the setup click the run must go on by itself. L6-av1: a campaign that started before the setup stayed
 * paused until the person also clicked "Resume" (3 of 3 runs). Waits `wait` ms for a paused card with Resume; when
 * it comes, records the failing check (product) and clicks Resume so the rest of the scenario can still be judged.
 * @returns true when no Resume was needed.
 */
export async function goesOnAfterSetup(r, { wait = 30000 } = {}) {
  const paused = await until(async () => { const s = await paneState(r.page); return s.present && s.now?.kind === 'paused' && (s.now.buttons ?? []).includes('Resume') ? s : null }, { timeout: wait, every: 1500 })
  r.check('after the setup click the run goes on by itself (no Resume click needed)', !paused, paused ? `the Now card paused with Resume: ${paused.now.text.slice(0, 160)}` : `no paused card within ${wait / 1000} s of the setup`, { on: 'product' })
  if (paused) await click(r, 'Resume')
  return !paused
}

/* ------------------------------------------------------------------ what the model did (session log, not the transcript) */

/**
 * Who most likely has to act when a step the model had to take did not happen (an answer not given, a tool not
 * called), from the model requests of the session since the question (ScenarioRun.modelRequests' result):
 * - no request at all: the turn never ran, so the session was blocked or the prompt never reached the model. That
 *   is not the model's doing: product;
 * - one or more requests without the right step: the model chose otherwise: model (the judge reads the trace and
 *   decides between model-not-handled and a flake);
 * - the log could not be read: script (the rig could not look).
 * Pure. @returns {{ on: 'product'|'model'|'script', requests: number|null, detail: string }}
 */
export function modelStepCause(reqs) {
  const n = reqs && typeof reqs.requests === 'number' ? reqs.requests : null
  if (n === null) return { on: 'script', requests: null, detail: 'model requests since the question: not readable (session log)' }
  if (n === 0) return { on: 'product', requests: 0, detail: '0 model requests since the question: the turn never ran' }
  return { on: 'model', requests: n, detail: `${n} model request(s) since the question, none with the right step` }
}

/**
 * The assistant text of the FIRST turn after `since` only: from the first assistant message at or after `since` up to
 * the first turn/end at or after it (the same turn when the records carry `data.turn`). Pure. A turn that has not
 * ended yet gives every message after `since`. Goal rounds a host starts after that turn are other turns and are not
 * read (L12-aw1: turn 4's "no config changes" was judged as the reply to the status question).
 * @param {object[]} msgs assistant/message records; @param {object[]} turns turn/ records. @returns the joined text.
 */
export function firstTurnTextOf(msgs, turns, since = 0) {
  const after = (msgs ?? []).filter(x => (x.time ?? 0) >= since).sort((x, y) => (x.time ?? 0) - (y.time ?? 0))
  if (!after.length) return ''
  const first = after[0]; const turn = first.data?.turn
  const end = (turns ?? []).filter(x => x?.type === 'turn/end' && (x.time ?? 0) >= (first.time ?? 0) && (turn === undefined || x.data?.turn === undefined || x.data.turn === turn))
    .sort((x, y) => (x.time ?? 0) - (y.time ?? 0))[0]
  const upTo = end ? (end.time ?? Infinity) : Infinity
  return after.filter(x => (x.time ?? 0) <= upTo && (turn === undefined || x.data?.turn === undefined || x.data.turn === turn))
    .flatMap(x => x.data?.message?.content ?? []).filter(c => c?.type === 'text').map(c => c.text ?? '').join('\n')
}

/** firstTurnTextOf over the session log of `sid` (default: foreground). @returns the text, or null when unreadable. */
export async function firstTurnText(r, { since = 0, sid } = {}) {
  sid ??= await sessionId(r.page)
  const path = r.logPath(sid); if (!path) return null
  const msgs = r.records('assistant/message', path); const turns = r.records('turn/', path)
  if (!Array.isArray(msgs) || !Array.isArray(turns)) return null
  return firstTurnTextOf(msgs, turns, since)
}

/**
 * Records a check that the MODEL wrote something matching `re` (a regex, or a predicate on the text) since `since`:
 * only the assistant messages of the session log count, so a token that is part of the prompt can never satisfy
 * it. Unreadable log: pending. A failure is hinted by the evidence (modelStepCause): no model request since `since`
 * is not the model's doing.
 * @returns true when matched.
 */
export async function said(r, name, re, { since = 0, sid, untilTurnEnd = false } = {}) {
  const text = untilTurnEnd ? await firstTurnText(r, { since, sid }) : await r.assistantText({ since, sid })
  if (text === null) { r.pending(name, 'the session log of this session could not be read (sessionlog.py)', { on: 'script' }); return false }
  const ok = typeof re === 'function' ? re(text) === true : re.test(text)
  const why = ok ? null : modelStepCause(await r.modelRequests({ from: since, sid }))
  return r.check(name, ok, ok ? '' : `assistant text since the prompt: ${JSON.stringify(text.slice(-200))}; ${why.detail}`, { on: ok ? 'model' : why.on })
}

/**
 * Records a check that the model called a tool whose name matches `nameRe` (in session `sid`, default foreground)
 * since `since`, optionally with arguments matching every regex in `argsRe`. Unreadable log: pending.
 * @returns the matching calls (possibly empty), or null when unreadable.
 */
export async function called(r, name, nameRe, { since = 0, sid, argsRe = [] } = {}) {
  const calls = await r.toolCalls({ since, sid })
  if (calls === null) { r.pending(name, 'the session log of this session could not be read (sessionlog.py)', { on: 'script' }); return null }
  const hits = calls.filter(c => nameRe.test(c.name) && argsRe.every(a => a.test(c.args)))
  const why = hits.length ? null : modelStepCause(await r.modelRequests({ from: since, sid }))
  r.check(name, hits.length > 0, hits.length ? `${hits.length} call(s): ${hits.map(h => h.name).join(', ')}` : `tool calls since the prompt: ${calls.map(c => c.name).join(', ') || 'none'}; ${why.detail}`, { on: hits.length ? 'model' : why.on })
  return hits
}

/**
 * The verdict on the tool/result records of `calls` (each { callId, name }): ok when every call has a result and
 * none is an error (message.isError or data.error, as verdictOf reads them). Pure.
 * @returns {{ ok: boolean|null, detail: string }} ok null (pending) when the results are unreadable, when there is
 * no call, or when a call has no result record yet.
 */
export function toolResultVerdict(calls, recs) {
  if (!Array.isArray(recs)) return { ok: null, detail: 'tool/result records not readable (sessionlog.py)' }
  if (!Array.isArray(calls) || calls.length === 0) return { ok: null, detail: 'no matching tool call to judge' }
  const out = []
  for (const c of calls) {
    const rec = recs.find(x => x?.data?.message?.toolCallId === c.callId)
    if (!rec) return { ok: null, detail: `no tool/result for call ${c.callId ?? '(no id)'} (${c.name})` }
    const m = rec.data.message
    const text = neutralText(Array.isArray(m.content) ? m.content.map(p => p?.text ?? '').join(' ') : String(m.content ?? '')) ?? ''
    out.push({ name: c.name, error: m.isError === true || rec.data?.error !== undefined, text })
  }
  const bad = out.filter(x => x.error)
  return bad.length
    ? { ok: false, detail: `${bad.length} of ${out.length} result(s) are errors: ${bad.map(x => `${x.name}: ${JSON.stringify(x.text)}`).join('; ')}` }
    : { ok: true, detail: `${out.length} result(s), none an error` }
}

/**
 * Records a check that every call of a tool matching `nameRe` since `since` (session `sid`, default foreground)
 * returned a result that is not an error. Unreadable log, no call or a missing result: pending.
 * @returns true / false, or null when pending.
 */
export async function resultsOk(r, name, nameRe, { since = 0, sid, on = 'product' } = {}) {
  sid ??= await sessionId(r.page)
  const path = r.logPath(sid)
  const calls = await r.toolCalls({ since, sid })
  if (calls === null || !path) { r.pending(name, 'the session log of this session could not be read (sessionlog.py)', { on: 'script' }); return null }
  const v = toolResultVerdict(calls.filter(c => nameRe.test(c.name)), r.records('tool/result', path))
  // no call to judge: the model never made it (the `called` check next to this one names that); a result that is an
  // error is the tool's own doing unless the caller says otherwise (`on`)
  if (v.ok === null) { r.pending(name, v.detail, { on: /^no matching tool call/u.test(v.detail) ? 'model' : 'script' }); return null }
  return r.check(name, v.ok, v.detail, { on })
}

/**
 * Negations of "installed" / "set up" in a reply (markdown emphasis and curly apostrophes removed first):
 * - a reply that opens with a bare "No" / "Nope" (the prompt asks a yes/no question; "No. The lifecycle has not been
 *   initialized ... until it is installed." and "No - it needs to be installed first." are negative answers), but not
 *   "No longer ..." (the next rule judges that) and not "Not ...";
 * - a negation (not, n't, never, cannot, no longer) followed within at most four words (commas allowed) by one of
 *   NOT_DONE: installed, initialised/initialized, configured, scaffolded, found, present, set up ("does not appear to
 *   be installed", "is no longer installed", "has not been initialized", "config was not found", "is not present");
 * - "uninstalled";
 * - modal or future phrasing, "be installed" ("needs to be installed", "must be installed", "will be installed");
 *   "been installed" is not one, and neither is "appears to be installed" / "seems to be installed" (their negated
 *   forms are caught by the negation rule);
 * - a condition before "installed" in the same clause: until, once, unless, if, when or before, then at most 40
 *   characters without . ; : ! ? ("until it is installed", "once installed");
 * - "no config" / "no configuration" / "no aidlc config";
 * - a negating subject before "installed" in the same clause: nothing, none, neither or nor, then at most 40
 *   characters without . ; : ! ? ("Nothing is installed in this workspace yet", "Neither the kit nor the lifecycle is
 *   installed"); only words BEFORE "installed" count, so "AIDLC is installed and nothing else is needed" passes;
 * - a no, nope, not or false given as the value of "installed" ("Installed: no", "installed? No", "Installed? Nope.",
 *   "Installed? Not yet", "installed = false") or ending the reply right after it ("installed - no"); "installed; no
 *   tasks yet" and "installed; not blocked" are not one.
 * A rare false FAIL is accepted (a positive reply that mentions a missing config, or "when I checked, it was
 * installed"); a false ok is not.
 */
const NOT_DONE = String.raw`(?:installed|initiali[sz]ed|configured|scaffolded|found|present|set\s*up)`
const NOT_INSTALLED = new RegExp([
  String.raw`^\W*no(?:pe)?\b(?!\W+longer\b)`,
  String.raw`(?:\bnot|n't|\bnever|\bcannot|\bno\s+longer)[\s,]+(?:[\w'-]+[\s,]+){0,4}?` + NOT_DONE + String.raw`\b`,
  String.raw`\buninstalled\b`,
  String.raw`(?<!\b(?:appears?|seems?|appeared|seemed)\s+to\s+)\bbe\s+installed\b`,
  String.raw`\b(?:until|once|unless|if|when|before)\b[^.;:!?]{0,40}\binstalled\b`,
  String.raw`\bno\s+(?:aidlc\s+)?config(?:uration)?\b`,
  String.raw`\b(?:nothing|none|neither|nor)\b[^.;:!?]{0,40}\binstalled\b`,
  String.raw`\binstalled\s*[:?=]\s*(?:no(?:pe)?|not|false)\b`,
  String.raw`\binstalled\W{0,3}(?:no(?:pe)?|not|false)\W*$`,
].join('|'), 'iu')

/**
 * Does a reply say the AIDLC lifecycle IS installed? True when it says "installed" and never negates it (see
 * NOT_INSTALLED: a reply opening with a bare "No", "not installed", "**not** installed", "isn't installed", "does not
 * appear to be installed", "no longer installed", "not initialized", "config not found", "needs to be installed",
 * "until it is installed", "Nothing is installed", "Installed: no", "Installed? Not yet", "uninstalled", "not set
 * up"). Pure.
 */
export function installedReply(text) {
  if (typeof text !== 'string') return false
  const t = text.replace(/[*_`~]/gu, '').replace(/[\u2018\u2019]/gu, "'")
  return /\binstalled\b/iu.test(t) && !NOT_INSTALLED.test(t)
}

/** A small sum whose answer the prompt does not contain (for "reply with ..." checks). */
export function computed(seed = Date.now()) {
  const a = 1000 + (seed % 7919), b = 2000 + (Math.floor(seed / 8) % 6007)
  return { ask: `the sum of ${a} and ${b}`, answer: String(a + b) }
}
/** Matches a number as a whole (not inside a longer number). */
export const numberRe = n => new RegExp(`(^|\\D)${n}(\\D|$)`, 'u')

/* ------------------------------------------------------------------ settings, the person's way */

/** Opens Plugins > AIDLC (the plugin's page inside `[data-plugin-panel]`, where the full card is). @returns the card or null. */
async function openAidlcPage(r) {
  const page = r.page
  await page.getByRole('button', { name: 'Plugins', exact: true }).first().click()
  const panel = page.locator(SEL.pluginPanel).first()
  if (!(await panel.waitFor({ timeout: 10000 }).then(() => true, () => false))) { r.note('Plugins: the panel did not open'); return null }
  // back to the list if an earlier visit left a page open
  for (let i = 0; i < 4; i++) {
    const back = panel.getByRole('button', { name: /^Back to/u }).first()
    if (!(await back.count())) break
    await back.click(); await sleep(300)
  }
  const view = panel.getByRole('button', { name: 'View AIDLC', exact: true }).first()
  if (!(await view.waitFor({ timeout: 15000 }).then(() => true, () => false))) { r.note('Plugins: no "View AIDLC" card'); return null }
  await view.click()
  const card = panel.locator(SEL.aidlcCard).first()
  if (!(await card.waitFor({ timeout: 10000 }).then(() => true, () => false))) { r.note('Plugins: the AIDLC page shows no card'); return null }
  return card
}

/** Waits for the card's save message (role=status: "Saved." or the error line). @returns 'saved' | 'failed' | 'none'. */
async function saveOutcome(card) {
  const st = await until(async () => {
    const t = (await card.getByRole('status').first().innerText().catch(() => '')).trim()
    return t === 'Saved.' ? 'saved' : t.length > 0 ? 'failed' : null
  }, { timeout: 15000, every: 200 })
  return st ?? 'none'
}

/** True when the locator is one enabled, writable <input> of the given type. */
const editableInput = (loc, type) => loc.evaluate((el, t) => el instanceof HTMLInputElement && el.type === t && !el.disabled && !el.readOnly, type).catch(() => false)

/**
 * Changes an AIDLC setting on its Plugins page (src/client/Card.tsx), the person's way, then brings the session that
 * was in the foreground back (a global panel hides every right sidebar: RightbarRoot shows them only while no panel
 * is active, and Escape does not leave the panel; opening the session's row does).
 * - `enabled`: the switch `input[type=checkbox][data-testid=aidlc-enabled]`, saved at once.
 * - `kitPath`: the field `input[data-testid=aidlc-kitPath]`, saved with the card's Save button.
 * Both wait for the card's role=status "Saved.".
 * @returns true when the card saved the value (or already held it); false when the page, the card or an editable
 * control is missing or the save failed (the caller then takes its fallback).
 */
export async function setAidlcSetting(r, key, value) {
  if (key !== 'enabled' && key !== 'kitPath') throw new Error(`setAidlcSetting: ${key} is not driven from the card`)
  const page = r.page
  const sid = await sessionId(page)
  let ok = false
  try {
    const card = await openAidlcPage(r)
    if (!card) return false
    if (key === 'enabled') {
      const sw = card.locator(SEL.aidlcEnabled).first()
      if (!(await sw.count()) || !(await editableInput(sw, 'checkbox'))) { r.note('Plugins: the AIDLC switch is not an editable checkbox'); return false }
      if ((await sw.isChecked()) === value) ok = true
      else { await sw.click(); ok = (await saveOutcome(card)) === 'saved' && (await sw.isChecked()) === value }
    } else {
      const field = card.locator(SEL.aidlcKitPath).first()
      if (!(await field.count()) || !(await editableInput(field, 'text'))) { r.note('Plugins: the kit path field is not an editable text input'); return false }
      if ((await field.inputValue()) === value) ok = true
      else {
        await field.fill(value)
        const save = card.getByRole('button', { name: 'Save', exact: true }).first()
        if (!(await until(() => save.isEnabled(), { timeout: 5000, every: 150 }))) { r.note('Plugins: Save stayed disabled after the kit path change'); return false }
        await save.click()
        ok = (await saveOutcome(card)) === 'saved'
      }
    }
    r.note(`Plugins card: ${key} = ${JSON.stringify(value)} ${ok ? 'saved' : 'NOT saved'}`)
    return ok
  } finally {
    const back = await selectSession(page, sid)
    if (!back) r.note(`could not bring session ${sid ?? '(none)'} back after the Plugins page`)
  }
}

/** The host's own facts route (no session needed): it answers 404 only when the AIDLC integration is not loaded. */
export const PANE_CLIENT_ROUTE = '/api/aidlc/state'

/**
 * Is there a pane to test? One rule: the app has no AIDLC integration loaded (its facts route answers 404), so no
 * session can get a pane tab. Every remaining step is then one pending check hinted env. An answer of any other kind,
 * or no answer, lets the scenario go on: its own steps name what is wrong. @returns true when the scenario may go on.
 */
export async function needPaneClient(r) {
  const res = await apiGet(r.page, PANE_CLIENT_ROUTE).catch(() => null)
  // the rig's own request: an error answer to it is not a console error of the product
  if (res) r.ownProbe(PANE_CLIENT_ROUTE, res.status)
  if (res?.status !== 404) return true
  r.pending('pane client', `no pane tab: the AIDLC integration is not loaded in this app (GET ${PANE_CLIENT_ROUTE} answered 404). Build integrations/aidlc (RIG.md "Rebuilding") and start the lane with the aidlc row on; every step of this scenario needs the pane`, { on: 'env' })
  return false
}

/**
 * The agent segments folded from a session log's `plugin:aidlc/agent` records (contract/records.ts; host
 * agents/team.ts and campaign/engine.ts append them), in seq order. Pure. The snapshot route has no team block: the
 * team is the client's fold of these records (L3-aw1: a wait on `snapshot.full.team.history` never matched).
 * A `tag` opens a segment (a second tag of the same agent closes the open one as "moved"), an `end` closes it with
 * its outcome; `move` and `handoff` leave it open. `from`: the tag's seq, which identifies the segment after a restart.
 * @returns [{ agentId, role, display, from, to, outcome }]
 */
export function agentSegments(recs) {
  const open = new Map(); const out = []
  const ordered = (Array.isArray(recs) ? recs : []).slice().sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  for (const rec of ordered) {
    const d = rec?.data ?? {}
    if (d.op === 'tag' && d.agentId) {
      const prev = open.get(d.agentId); if (prev) { prev.to = rec.seq ?? null; prev.outcome = 'moved' }
      const s = { agentId: d.agentId, role: d.tag?.role ?? '', display: d.tag?.display ?? '', from: rec.seq ?? null, to: null, outcome: 'running' }
      open.set(d.agentId, s); out.push(s)
    } else if (d.op === 'end' && d.agentId) {
      const s = open.get(d.agentId); if (s) { s.to = rec.seq ?? null; s.outcome = d.outcome ?? 'failed'; open.delete(d.agentId) }
    }
  }
  return out
}

/**
 * The agents running now (L3, L9, L2): open segments of `agentSegments`, with the segment start that identifies the
 * segment after a restart. Pass the `plugin:aidlc/agent` records (agentRecords). Pure. `orchestrator`: keep the
 * orchestrator's own tag (default false: only role agents count as a task's agents).
 */
export function runningAgents(recs, { orchestrator = false } = {}) {
  return agentSegments(recs).filter(s => s.to === null && (orchestrator || !/orchestrat/iu.test(`${s.role} ${s.display}`)))
    .map(s => ({ agentId: s.agentId, from: s.from, display: s.display, role: s.role }))
}

/** The same segments after a restart: each one ended (`to` set, outcome no longer running) or still open. Pure. */
export function endedAfter(recs, before) {
  const segs = agentSegments(recs)
  return before.map(b => {
    const seg = segs.find(s => s.agentId === b.agentId && s.from === b.from) ?? null
    return { agentId: b.agentId, display: b.display, found: !!seg, ended: !!seg && seg.to !== null && seg.outcome !== 'running', outcome: seg?.outcome ?? null }
  })
}

/** The `plugin:aidlc/agent` records of session `sid`'s log (null when unreadable, as ScenarioRun.records). */
export const agentRecords = (r, sid) => r.records('plugin:aidlc/agent', r.logPath(sid))

/* ------------------------------------------------------------------ tool permission requests in the chat */

/**
 * Page function: the chat's open tool-permission card (a "Reject" button with an "Allow ..." button beside it).
 * `covered`: the Reject button is not the element at its own centre (the full-screen pane lies over the chat, so a
 * pointer click would land on the pane). Only the FOREGROUND session's column is searched (`col`, SEL.centerCol: one
 * per retained session, the drawn one is the foreground's): a hidden session's card belongs to another request.
 * @returns { open, text, covered }.
 */
export function toolApprovalFn(col = '[class*="_centerCol"]') {
  const root = [...document.body.querySelectorAll(col)].find(e => e.getClientRects().length > 0)
  for (const x of root?.querySelectorAll('button') ?? []) {
    if (x.textContent.trim() !== 'Reject' || x.getClientRects().length === 0) continue
    let card = x.parentElement
    for (let i = 0; i < 8 && card && ![...card.querySelectorAll('button')].some(b => /^Allow\b/u.test(b.textContent.trim())); i++) card = card.parentElement
    if (!card) continue
    const q = x.getBoundingClientRect()
    const covered = q.width > 0 ? document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2) !== x : true
    return { open: true, text: (card.innerText ?? '').replace(/\s+/gu, ' ').trim().slice(0, 300), covered }
  }
  return { open: false, text: '', covered: false }
}

/** Page function: clicks Reject on the foreground session's open tool-permission card through the DOM (never an Allow). @returns clicked. */
export function rejectToolApprovalFn(col = '[class*="_centerCol"]') {
  const root = [...document.body.querySelectorAll(col)].find(e => e.getClientRects().length > 0)
  for (const x of root?.querySelectorAll('button') ?? []) {
    if (x.textContent.trim() !== 'Reject' || x.getClientRects().length === 0) continue
    let card = x.parentElement
    for (let i = 0; i < 8 && card && ![...card.querySelectorAll('button')].some(b => /^Allow\b/u.test(b.textContent.trim())); i++) card = card.parentElement
    if (card) { x.click(); return true }
  }
  return false
}

/**
 * Answers an open tool-permission request the way the person in these scenarios would: Reject, never Allow (the
 * model asked for danger-full-access in L1-aw1, L2-aw1 and L3-aw1). The click goes through the DOM, since the
 * full-screen pane covers the chat's button. Each one is pictured and kept in `r.toolApprovals`
 * ({ at, text, covered, closed }). @returns that entry, or null when no request was open.
 */
export async function rejectToolApproval(r) {
  const a = await r.page.evaluate(toolApprovalFn).catch(() => null)
  if (!a?.open) return null
  r.toolApprovals ??= []
  const n = r.toolApprovals.length + 1
  await r.shot(`tool-approval-${n}`).catch(() => {})
  await r.page.evaluate(rejectToolApprovalFn).catch(() => false)
  const closed = !!(await until(async () => ((await r.page.evaluate(toolApprovalFn).catch(() => null))?.open === false ? true : null), { timeout: 5000, every: 500 }))
  const entry = { at: Date.now(), text: a.text, covered: a.covered, closed }
  r.toolApprovals.push(entry)
  r.note(`tool permission request ${n} rejected (never granted)${a.covered ? ', its button covered by the full-screen pane' : ''}${closed ? '' : ', the card stayed open'}: ${a.text.slice(0, 200)}`)
  return entry
}

/* ------------------------------------------------------------------ guard verdicts and payloads (L13, L14) */

/** The file paths an apply_patch call names (`*** Add|Update|Delete File: <path>` headers of its patch text). */
export function patchPaths(args) {
  let text = args
  try { const o = JSON.parse(args); text = typeof o === 'string' ? o : Object.values(o ?? {}).filter(v => typeof v === 'string').join('\n') } catch { text = String(args).replace(/\\n/gu, '\n') }
  return [...text.matchAll(/^\s*\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gmu)].map(m => m[1].replace(/\\/gu, '/'))
}

/**
 * The guard's verdict on one tool call, from the call's own tool/result record in its session log (A10 keeps no
 * verdict history): a denied call ends in an error result carrying the denial reason before the tool runs (core
 * tools: `Error: <reason>`, isError), an allowed one in the tool's own result. `call` = { path (its log), callId }.
 * @returns { verdict: 'allow'|'deny'|null, text } (null: no result record for the call id, or the log is unreadable).
 */
export function verdictOf(r, call) {
  const recs = r.records('tool/result', call.path)
  if (!Array.isArray(recs)) return { verdict: null, text: 'session log not readable' }
  const rec = recs.find(x => x.data?.message?.toolCallId === call.callId)
  if (!rec) return { verdict: null, text: `no tool/result for call ${call.callId}` }
  const m = rec.data.message
  const text = (Array.isArray(m.content) ? m.content.map(c => c?.text ?? '').join(' ') : String(m.content ?? '')).replace(/\s+/gu, ' ').slice(0, 300)
  return { verdict: m.isError === true || rec.data?.error !== undefined ? 'deny' : 'allow', text }
}

/**
 * Tools whose calls hand the guard a payload (host guardsFor: one per Write/Edit payload; shell commands are judged
 * too; mapToolCall maps bash, terminal_send and exec_command to one Bash payload). Read, list, search and the AIDLC
 * status tools give none.
 */
export const GUARDED_TOOLS = /^(apply_patch|bash|terminal_send|exec_command|pwsh|powershell|shell|write|write_file|edit|multi_edit|str_replace_editor|str_replace_based_edit_tool)$/u

/**
 * Every tool call in any session log of the lane between `from` and `to` (epoch ms): [{ sid, path, name, args,
 * callId, time }], or null when no log written since `from` could be read.
 */
export function callsInWindow(r, from, to) {
  let readable = false; const out = []
  for (const l of r.sessionLogs().filter(x => x.mtime >= from)) {
    const calls = r.toolCallsIn(l.path, { since: from })
    if (calls === null) continue
    readable = true
    for (const c of calls) if ((c.time ?? 0) <= to) out.push({ sid: l.sid, path: l.path, ...c })
  }
  return readable ? out : null
}

/** The guarded calls of `calls` other than `hit` (same call id and time). Pure, unit-tested. */
export function otherGuardedCalls(calls, hit) {
  return calls.filter(c => GUARDED_TOOLS.test(c.name) && !(c.callId === hit.callId && c.time === hit.time))
}

/**
 * The host-wide guard payload count (guardPrefiltered + guardSpawns) between readings h0 and h1 must equal
 * `expected` for the one call `hit` (mapToolCall dedupes per tool and path, guardsFor spawns one guard per payload).
 * Valid only when `hit` is the only guarded call in every lane log between `from` and `to`: otherwise PENDING
 * "not isolated: N other guarded calls", never ok. Unreadable counters or logs: pending.
 */
export function guardPayloadCheck(r, name, { hit, h0, h1, from, to, expected, on = 'product' }) {
  const pre = r.delta(h0, h1, 'guardPrefiltered'), sp = r.delta(h0, h1, 'guardSpawns')
  if (pre === null || sp === null) { r.pending(name, 'guardPrefiltered or guardSpawns not readable from GET /api/aidlc/state', { on }); return null }
  const calls = callsInWindow(r, from, to)
  if (calls === null) { r.pending(name, 'session logs not readable (sessionlog.py)', { on: 'script' }); return null }
  const others = otherGuardedCalls(calls, hit)
  if (others.length) { r.pending(name, `not isolated: ${others.length} other guarded call(s) in the window (${[...new Set(others.map(c => c.name))].join(', ')})`, { on: 'model' }); return null }   // the model made other guarded calls
  return r.check(name, pre + sp === expected, { prefiltered: pre, spawns: sp, expected, callsInWindow: calls.length }, { on })
}

/* ------------------------------------------------------------------ D.2 budgets the host measures (L2, L6, L8) */

/** D.2 "Body fetch": the median patch answer stays under this many bytes. */
export const PATCH_MEDIAN_MAX = 4096
/** D.2 "Body fetch": a fetch answered from memory takes less than this many milliseconds (median). */
export const FETCH_MS_MAX = 5
/** D.2 "Kit calls": kit calls other than guards in a steady-state minute. */
export const KIT_PER_MIN_MAX = 6
export const PATCH_CHECK = 'median patch under 4 KB (patchBytesMedian over the last 256 patch answers)'
export const FETCH_CHECK = 'fetch answered from memory in under 5 ms (fetchMsMedian over the last 256 answers)'
export const KIT_RATE_CHECK = 'host kit calls at most 6 in every steady minute, met as at most 4 backstop calls plus the prompt log call of each root reply or person message (kitHostLastMinute minus that minute of kitRunner.byKind.log, one reading a minute; steady: no kit input changed in that minute or the one before, kitInputBursts; guards and the calls of model tools and commands are not counted)'
/** The host's own backstop calls a steady minute may hold (status + resume, gate checks; runtime.ts): the 6 of D.2 less the prompt log. */
export const KIT_BACKSTOP_MAX = 4
/** Two readings closer than this are not "a minute apart": the later one's last-minute window reaches past the earlier reading. */
export const KIT_MIN_GAP_MS = 55000
/** D.2 "Session log": bytes of plugin:aidlc/* records per hour in the long run, and the hard cap of one record. */
export const AIDLC_LOG_KB_PER_HOUR = 400
export const AIDLC_RECORD_MAX = 16 * 1024
export const AIDLC_LOG_CHECK = 'session log growth from plugin:aidlc/* records under 400 KB per hour (serialized record bytes over the logs of the run tree)'
export const AIDLC_RECORD_CHECK = 'no plugin:aidlc/* record reaches 16 KiB'

/**
 * D.2 "Body fetch" sizes and answer times from one state reading `h` (GET /api/aidlc/state; `counters.extra`
 * patchBytesMedian and fetchMsMedian, host runtime.ts measuredCounters). `patches`: patch answers the reading covers
 * (its fetchPatch, or a delta): with none the two figures say nothing, which is "not exercised" (a fail when the
 * scenario must have fetched patches, `need`), else pending. `counter(h, name)` reads one counter. Pure.
 * @returns {{ name: string, status: 'ok'|'fail'|'pending', detail: object|string }[]}
 */
export function bodyFetchVerdicts(counter, h, { patches = null, need = true } = {}) {
  const med = counter(h, 'patchBytesMedian'), ms = counter(h, 'fetchMsMedian')
  const idle = patches === 0 ? { status: need ? 'fail' : 'pending', detail: 'not exercised: no patch answer in the window' } : null
  const one = (name, value, limit, what, unit, more) => {
    if (value === null) return { name, status: 'pending', detail: `the host serves no ${what} (counters.extra of GET /api/aidlc/state)` }
    if (idle) return { name, ...idle }
    return { name, status: value < limit ? 'ok' : 'fail', detail: { [what]: value, limit: `under ${limit} ${unit}`, ...more } }
  }
  return [
    one(PATCH_CHECK, med, PATCH_MEDIAN_MAX, 'patchBytesMedian', 'bytes', { patchBytesMax: counter(h, 'patchBytesMax'), patches }),
    one(FETCH_CHECK, ms, FETCH_MS_MAX, 'fetchMsMedian', 'ms', { fetchMsMax: counter(h, 'fetchMsMax'), fetchBuildMsMax: counter(h, 'fetchBuildMsMax') }),
  ]
}

/**
 * D.2 "Kit calls": the host's own kit calls in steady state (adv 7-r3 N4). `samples` are readings about a minute
 * apart, in time order: `{ t, host, bursts, total }` = the time, `kitHostLastMinute` (kit calls the host started by
 * itself in the last minute: backstop status + resume, gate checks, the prompt log; never a guard, never a call a
 * model tool or a command asked for), `kitInputBursts` (a count that moves whenever a watched kit input changed) and
 * `kitSpawnsLastMinute` (every kind, model tool calls included).
 * A reading is a STEADY minute when `kitInputBursts` did not move since the reading before it NOR in the minute
 * before that (a change late in a minute is answered early in the next one: the 5 s quiet period, then the checks),
 * and it was taken at least KIT_MIN_GAP_MS after the reading before it. Every steady minute must be at or under
 * KIT_PER_MIN_MAX. When the readings carry the prompt log count (`log`, kitRunner.byKind.log, a running total), a
 * steady minute is judged as its backstop calls (host minus that minute's log calls) against KIT_BACKSTOP_MAX on the
 * product, and a minute over KIT_PER_MIN_MAX only by log calls is turn pace (the model's short replies), reported as
 * `turnPaceMinutes` and never failed (pass 7 r4 R4-1; requests/A10.md item 42); without a log count the 6 rule stands.
 * Fewer than `min` steady minutes: pending, "not exercised", hinted on the product when the kit runner failed, timed
 * out or rejected calls in the window (`fails`, a running total: the host re-asking a failing kit check moves the
 * burst marker too, R4-5), else model or script. A host that serves neither figure: pending on the product
 * (requests/A23.md). Churn minutes and the total are reported, never judged: a model that calls its AIDLC tools
 * often, or agents that keep writing task files, are not a budget breach. Pure, unit-tested.
 * @returns {{ name: string, status: 'ok'|'fail'|'pending', on: string, detail: object|string }}
 */
export function kitRateVerdict(samples, { most = null, hostMost = null, min = 3 } = {}) {
  const num = x => typeof x === 'number' && Number.isFinite(x)
  const list = (samples ?? []).filter(s => s && typeof s === 'object')
  const totals = list.map(s => s.total).filter(num).sort((a, b) => a - b)
  const n = totals.length
  const info = {
    readings: list.length,
    totalMedian: n ? (n % 2 ? totals[(n - 1) / 2] : (totals[n / 2 - 1] + totals[n / 2]) / 2) : null, totalMax: n ? totals[n - 1] : null,
    busiestMinuteOfTheHostStart: most, busiestHostMinuteOfTheHostStart: hostMost,
  }
  if (list.length && !list.some(s => num(s.host))) return { name: KIT_RATE_CHECK, status: 'pending', on: 'product', detail: `the host serves no kitHostLastMinute (counters.extra of GET /api/aidlc/state; requests/A23.md item 39): host calls cannot be told from model tool calls; total per minute for information: ${JSON.stringify(info)}` }
  if (list.length && !list.some(s => num(s.bursts))) return { name: KIT_RATE_CHECK, status: 'pending', on: 'product', detail: `the host serves no kitInputBursts (counters.extra of GET /api/aidlc/state; requests/A23.md item 39): a steady minute cannot be told from a churn minute; total per minute for information: ${JSON.stringify(info)}` }
  const steady = []; let churn = 0, afterChurn = 0, unknown = 0, over = 0, turnPace = 0
  for (let i = 0; i < list.length; i++) {
    const s = list[i], p = list[i - 1], pp = list[i - 2]
    if (!p || !pp || !num(s.host) || !num(s.bursts) || !num(p.bursts) || !num(pp.bursts)) { unknown++; continue }
    if (num(s.t) && num(p.t) && s.t - p.t < KIT_MIN_GAP_MS) { unknown++; continue }
    if (s.bursts !== p.bursts) { churn++; continue }
    if (p.bursts !== pp.bursts) { afterChurn++; continue }
    steady.push(s.host)
    const logs = num(s.log) && num(p.log) && s.log >= p.log ? s.log - p.log : null
    if (logs === null) { if (s.host > KIT_PER_MIN_MAX) over++; continue }
    if (s.host - logs > KIT_BACKSTOP_MAX) over++
    else if (s.host > KIT_PER_MIN_MAX) turnPace++
  }
  const withLog = list.some(x => num(x.log))
  const detail = { steadyMinutes: steady.length, worstSteadyMinute: steady.length ? Math.max(...steady) : null, minutesOver: over, turnPaceMinutes: turnPace, judgedAs: withLog ? `backstop calls <= ${KIT_BACKSTOP_MAX} (host minus prompt log calls)` : `host calls <= ${KIT_PER_MIN_MAX} (no log count served)`, churnMinutes: churn, minutesAfterChurn: afterChurn, notJudged: unknown, ...info }
  if (detail.minutesOver > 0) return { name: KIT_RATE_CHECK, status: 'fail', on: 'product', detail }
  if (steady.length < min) {
    // the run never settled or was too short: a host or kit fault when the kit runner failed in the window (the
    // host re-asking a failing kit check moves the burst marker too), the agents or the length of the run otherwise
    const fl = list.map(x => x.fails).filter(num)
    const fails = fl.length >= 2 ? fl[fl.length - 1] - fl[0] : null
    const on = fails !== null && fails > 0 ? 'product' : list.length >= min + 2 ? 'model' : 'script'
    return { name: KIT_RATE_CHECK, status: 'pending', on, detail: `not exercised: ${steady.length} steady minutes sampled (need ${min})${fails > 0 ? `; the kit runner failed, timed out or rejected ${fails} call(s) in the window, so the moving marker may be the host re-asking a failing check` : ''}; ${JSON.stringify(detail)}` }
  }
  return { name: KIT_RATE_CHECK, status: 'ok', on: 'product', detail }
}

/** One reading for kitRateVerdict from a state body `h` (ScenarioRun.health) taken at `t`; `counter(h, name)` reads one counter. */
export const kitSample = (counter, h, t) => {
  const n = name => counter(h, name)
  const f = [n('failures'), n('timeouts'), n('circuitRejects')]
  return { t, host: n('kitHostLastMinute'), bursts: n('kitInputBursts'), total: n('kitSpawnsLastMinute'), log: n('byKind.log'), fails: f.every(x => typeof x === 'number') ? f[0] + f[1] + f[2] : null }
}

/**
 * D.2 "Session log" (adv 7-r3 N3): what the plugin:aidlc/* records of `records` weigh as stored lines
 * (`JSON.stringify(record)` plus the line break), counting records with `time >= from`. Other record types (model
 * messages, tool calls and results) are not this budget's. `into` adds to an earlier result (one call per log).
 * Pure, unit-tested.
 * @returns {{ bytes: number, count: number, byType: Record<string, { count: number, bytes: number }>, largest: { type: string, bytes: number } | null }}
 */
export function aidlcLogWeight(records, { from = 0, into = null } = {}) {
  const w = into ?? { bytes: 0, count: 0, byType: {}, largest: null }
  for (const rec of records ?? []) {
    if (!rec || typeof rec.type !== 'string' || !rec.type.startsWith('plugin:aidlc/')) continue
    if (!((rec.time ?? 0) >= from)) continue
    const bytes = Buffer.byteLength(JSON.stringify(rec)) + 1
    const kind = rec.type.slice('plugin:aidlc/'.length)
    const t = (w.byType[kind] ??= { count: 0, bytes: 0 }); t.count++; t.bytes += bytes
    w.bytes += bytes; w.count++
    if (!w.largest || bytes > w.largest.bytes) w.largest = { type: rec.type, bytes }
  }
  return w
}

/**
 * The two D.2 "Session log" verdicts from a weight (aidlcLogWeight over every log of the run tree) and the hours it
 * covers. `unreadable`: logs of the tree that could not be read: the sum is then a lower bound, so it can still fail
 * but never pass (pending). No plugin:aidlc/* record at all in a run that was AIDLC-active is "not exercised" (a
 * fail on the script: the reader or the window is wrong), never a silent pass. Pure, unit-tested.
 * @returns {{ name: string, status: 'ok'|'fail'|'pending', on: string, detail: object|string }[]}
 */
export function aidlcLogVerdicts(weight, hours, { unreadable = [] } = {}) {
  const h = Math.max(hours, 0.01)
  const kbPerHour = Number((weight.bytes / 1024 / h).toFixed(1))
  const detail = { kbPerHour, limit: `under ${AIDLC_LOG_KB_PER_HOUR} KB per hour`, records: weight.count, bytes: weight.bytes, minutes: Math.round(hours * 60), byType: weight.byType }
  const cap = { largest: weight.largest, limit: `under ${AIDLC_RECORD_MAX} bytes` }
  const partial = unreadable.length ? `lower bound only: ${unreadable.length} log(s) of the run tree not readable (${unreadable.slice(0, 4).join(', ')})` : null
  const over = kbPerHour >= AIDLC_LOG_KB_PER_HOUR, big = !!weight.largest && weight.largest.bytes >= AIDLC_RECORD_MAX
  const row = (name, bad, d) => {
    if (bad) return { name, status: 'fail', on: 'product', detail: partial ? { ...d, note: partial } : d }
    if (partial) return { name, status: 'pending', on: 'script', detail: `${partial}; so far ${JSON.stringify(d)}` }
    if (weight.count === 0) return { name, status: 'fail', on: 'script', detail: 'not exercised: no plugin:aidlc/* record in the logs of the run tree since the run started' }
    return { name, status: 'ok', on: 'product', detail: d }
  }
  return [row(AIDLC_LOG_CHECK, over, detail), row(AIDLC_RECORD_CHECK, big, cap)]
}

/** Records verdict rows (bodyFetchVerdicts, kitRateVerdict, aidlcLogVerdicts) on the run; `label` prefixes the check names. */
export function recordVerdicts(r, rows, label = '') {
  for (const v of [rows].flat()) {
    const name = label ? `${label}: ${v.name}` : v.name
    const on = v.on ?? 'product'   // default: a figure the host does not serve, or a budget it missed
    if (v.status === 'pending') r.pending(name, v.detail, { on })
    else r.check(name, v.status === 'ok', v.detail, { on })
  }
}

/* ------------------------------------------------------------------ the per-repo settings layer (A.8b) */

/** The repo's kit config file (A.8b: the one place a repo's AIDLC settings are saved). */
export const configFile = ws => join(ws, 'aidlc', 'aidlc.config.toml')
