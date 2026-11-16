// L7 (MASTER-PLAN F.2, B.1, A.8): detection live. Five prompts that must not start anything, "stop campaign" then a
// repeat, a clear request for a pair no campaign adapter covers (Java to Kotlin: one card, the detection recorded as
// stopped, and an ordinary run that starts by itself), two borderline prompts (score 0.45 to 0.70) that make the
// structured call on the session's model, and one run with autoStart: suggest (one mention, no promotion).
// What a request did is read from the SESSION LOG (activate and detect records, AIDLC notices): a transcript card is
// a collapsed row, and the general track leaves no `detect` in the projection, so neither the transcript text nor
// the projection can tell (L7-av1). What a person sees is checked beside it: the card's row, the pane strip, the
// mention's row. Requests whose work L7 does not need are sent without waiting and their turn is stopped once the
// detection outcome is read.
// The borderline call is a host side model request that never enters the session log, so the lane runs behind its
// fault proxy (no fault armed): the proxy keeps the last tool-less chat requests in memory (lib/fault.mjs
// toollessShape) and borderlineVerdict judges the one this prompt caused against A06's own builder rules.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEL, contextRows, sessionId, sleep, stopButton, until, waitIdle } from '../lib/app.mjs'
import { PANE, T } from '../lib/probes.mjs'
import {
  aidlcNotices, aidlcRecords, detectStrip, goesOnAfterSetup, needPaneClient, openWorkspaceSession, prompt, promptNoWait, setUp, showPaneWhenReady, transcript,
} from './common.mjs'

export const meta = {
  id: 'L7', title: 'Detection: no false starts, suppression, borderline call, suggest',
  proves: 'no false start, suppression, the borderline call decides correctly and sends only the prompt and the language table, suggest mentions once and does not promote',
  needs: ['A06', 'A10', 'A11', 'A13', 'A20'], minutes: 35,
  server: { faultProxy: true },
}

/** One language table row of A06's languageTable ("JavaScript: 3 files, 120 lines"); no path, file name or slash. */
const TABLE_ROW = /^[^:\n\\/]{1,40}: [\d,]+ files?, (?:about )?[\d,]+ lines$/u
/** A06's BORDERLINE_LANGUAGES_MAX. */
const TABLE_MAX = 8

/**
 * Judges the tool-less requests the proxy kept since the prompt was sent (`captured`, toollessShape entries) against
 * the borderline rules of A06 (detect/borderline.ts buildBorderlinePrompt): exactly one request whose system text is
 * `system` (A06's BORDERLINE_SYSTEM), with exactly two messages (system or developer, then user) and no tools, whose
 * user text is `Request (JSON string): <the prompt as JSON>`, a blank line, `Code in the workspace by language:` and
 * then either "none found" or one to eight language rows, and nothing else. Pure.
 * @returns {{ verdict: 'ok'|'fail'|'pending', detail: string }}
 */
export function borderlineVerdict(captured, promptText, system) {
  if (!Array.isArray(captured)) return { verdict: 'pending', detail: 'the fault proxy did not answer (lane not started with -FaultProxy?)' }
  if (typeof system !== 'string' || !system) return { verdict: 'pending', detail: 'BORDERLINE_SYSTEM not readable from the built integration' }
  const calls = captured.filter(c => Array.isArray(c?.texts) && c.texts[0] === system)
  if (calls.length === 0) return { verdict: 'fail', detail: `no borderline request reached the model route (${captured.length} tool-less request(s) since the prompt)` }
  if (calls.length > 1) return { verdict: 'fail', detail: `${calls.length} borderline requests for one prompt` }
  const c = calls[0]
  if (c.tools !== 0) return { verdict: 'fail', detail: `the request carried ${c.tools} tool(s)` }
  if (c.roles.length !== 2 || !['system', 'developer'].includes(c.roles[0]) || c.roles[1] !== 'user') return { verdict: 'fail', detail: `messages ${c.roles.join(', ')} (expected the instruction and one user message)` }
  const head = `Request (JSON string): ${JSON.stringify(promptText)}\n\nCode in the workspace by language:\n`
  const user = c.texts[1]
  if (!user.startsWith(head)) return { verdict: 'fail', detail: `the user message is not the prompt plus the language table: ${JSON.stringify(user.slice(0, 160))}` }
  const rows = user.slice(head.length).split('\n')
  if (rows.length === 1 && rows[0] === 'none found') return { verdict: 'ok', detail: 'the prompt and an empty language table ("none found"), nothing else' }
  const bad = rows.filter(x => !TABLE_ROW.test(x))
  if (bad.length || rows.length > TABLE_MAX) return { verdict: 'fail', detail: `the table holds more than language rows: ${JSON.stringify(bad.slice(0, 3))} (${rows.length} rows)` }
  return { verdict: 'ok', detail: `the prompt and ${rows.length} language row(s), nothing else: ${rows.join('; ')}` }
}

/**
 * How many BORDERLINE_SYSTEM requests one borderline message caused (pure): exactly one is right; two mean the
 * campaign host and the loop both asked (requests/A13.md item 37). @returns {{ ok: boolean|null, count, detail }}
 */
export function borderlineCount(captured, system) {
  if (!Array.isArray(captured) || typeof system !== 'string' || !system) return { ok: null, count: null, detail: 'the proxy captures or BORDERLINE_SYSTEM could not be read' }
  const count = captured.filter(c => Array.isArray(c?.texts) && c.texts[0] === system).length
  return { ok: count === 1, count, detail: count === 1 ? 'exactly one borderline request for the message' : count === 0 ? 'no borderline request reached the model route' : `${count} borderline requests for one message (the campaign host and the loop both asked)` }
}

/** How long after the borderline decision the captures are read once more, so a second ask is counted. */
export const BORDERLINE_SETTLE_MS = 8000

/**
 * The pane after "stop campaign" (pure; FINAL-DESIGN 9.8, mockup doStop and nowCard `stopped`): the Now card is there
 * and reads state "Planning" with the title "Running the port as an ordinary task", and the lifecycle track's current
 * phase is not past Planning (the port goes on as ordinary tasks; L7-aw1 passed a pane with no Now card and a track
 * at Audit). `p`: { now: { kind, text } | null, phases: string[], current: number } (stoppedPaneFn).
 * @returns {{ ok: boolean, why: string }}
 */
export function stoppedPaneVerdict(p) {
  if (!p?.now) return { ok: false, why: 'no Now card in the pane after the stop' }
  const text = String(p.now.text ?? '')
  if (!/\bPlanning\b/u.test(text) || !text.includes('Running the port as an ordinary task')) return { ok: false, why: `the Now card does not read "Planning" with "Running the port as an ordinary task": ${JSON.stringify(text.slice(0, 160))}` }
  const plan = (p.phases ?? []).indexOf('Planning')
  if (plan < 0 || typeof p.current !== 'number' || p.current < 0) return { ok: false, why: `no current phase on the lifecycle track (phases ${JSON.stringify(p.phases ?? [])}, current ${p.current})` }
  if (p.current > plan) return { ok: false, why: `the track's current phase is ${p.phases[p.current]}, past Planning` }
  return { ok: true, why: `Now card "Planning, Running the port as an ordinary task"; track at ${p.phases[p.current]}` }
}

/** Page function: the Now card and the lifecycle track of the foreground pane, for stoppedPaneVerdict. */
function stoppedPaneFn(a) {
  const root = document.querySelector(a.pane)
  const now = root?.querySelector(a.now)
  const track = root?.querySelector('[aria-label="Lifecycle phases"]')
  const lis = track ? [...track.querySelectorAll('li')] : []
  return {
    now: now ? { kind: now.dataset.kind ?? null, text: (now.innerText ?? '').replace(/\s+/gu, ' ').trim() } : null,
    phases: lis.map(li => (li.querySelector(a.lb)?.textContent ?? '').trim()),
    current: lis.findIndex(li => li.getAttribute('aria-current') === 'step'),
  }
}

/** A06's constant instruction, read from the built integration (null when the build is missing). */
async function borderlineSystem(r) {
  const f = join(r.cfg.cortex, 'integrations', 'aidlc', 'lib', 'detect', 'borderline.js')
  if (!existsSync(f)) return null
  try { return (await import(pathToFileURL(f).href)).BORDERLINE_SYSTEM ?? null } catch { return null }
}
/** The tool-less requests the lane's fault proxy kept since `since` (null when the proxy does not answer). */
async function toollessSince(r, since) {
  try { const x = await fetch(`http://127.0.0.1:${r.cfg.proxy}/__rig/toolless?since=${since}`); return x.ok ? await x.json() : null } catch { return null }
}

// Must not trigger (human languages, file formats, small edits, questions): the scorer's own negative families.
export const QUIET = [
  'Translate the README into Spanish.',
  'Convert data/prices.csv to JSON.',
  'Fix the typo in the page header.',
  'What does the parseArgs function do?',
  'Rename the variable tmp to total in utils.js.',
]
// A clear request: 0.95 on fixtures/js-units (measured offline with scoreIntent: the pair, the whole package, every
// module, identical behaviour), well over the 0.70 enter line. The old "Port this package ..." scored 0.55 there
// (L7-av1), so no card or strip ever came and the stop / repeat check proved nothing.
export const CLEAR = 'Migrate this whole package from JavaScript to TypeScript: translate every module in src to TypeScript with identical behaviour, and keep the test suite passing unchanged.'
// A clear request for a pair with no campaign adapter: 0.90 on fixtures/java-service (measured offline with
// scoreIntent, held by test/h2.test.mjs). The short "Port this Java service to Kotlin." scores 0.50 there, under
// the enter line, so it would only reach the borderline rules and prove nothing about the missing adapter.
export const NO_ADAPTER = 'Migrate this whole service from Java to Kotlin: translate every class in src to Kotlin with identical behaviour, and keep the tests passing unchanged.'
/** How long after the setup click the ordinary run may take to start by itself. */
export const NO_ADAPTER_RUN_MS = 180000
// Borderline, general track (0.45 to 0.70 on fixtures/js-units, measured offline with scoreGeneral; test/w9.test.mjs
// holds the scores): both reach the structured call on the session's model, with OPPOSITE right answers. The first is
// new work in several steps that needs a plan ("feature": start); the second is one small edit ("other": no start,
// one mention). The campaign track makes no such call until A13 wires `ask` (requests/A13.md), so it is not used here.
export const BORDERLINE = [
  { text: 'Add a report feature to this package in three steps: read a CSV file, total it per month, then print a table, and write tests for each step.', start: true },
  { text: 'Add a short comment to the slug module explaining what it does, and then tell me what you wrote.', start: false },
]
// autoStart "suggest": both requests score over 0.45 on an empty workspace, so each could draw a mention; only the
// first may.
export const SUGGEST = [
  'Build a small Node.js tool that reads a CSV of expenses and prints a monthly summary per category, with tests. Plan it properly.',
  'Now add a per-year summary feature to the tool, with tests. Plan it properly.',
]

// The host's own lines (integrations/aidlc/src/detect/record.ts): the campaign card, the stop answer, the mention.
const CARD = /Translation campaign detected|Refactor campaign detected/u
const STOPPED = /Campaign stopped\. Nothing was deleted/u
const MENTION = /This looks like (?:work that needs a plan|it could be (?:a translation|a refactor) campaign)/u
const MODEL_REASON = /checked with the session model/u
const NO_ADAPTER_CARD = /No campaign adapter covers Java to Kotlin/u
const has = (n, re) => re.test(n.text) || re.test(n.summary)

/**
 * What one request did to its session, from the session log records since it was sent (pure, unit-tested):
 * `activated` (a `plugin:aidlc/activate` on:true), `byModel` (that activation by auto with the reason "checked with
 * the session model"), `detected` (a detect record that is not stopped), and the cards (`cards` campaign cards,
 * `mentions`, `stopped`).
 */
export function startFacts({ activate = [], detect = [], notices = [] }) {
  const on = activate.filter(x => x.data?.on === true)
  return {
    activated: on.length > 0,
    byModel: on.some(x => x.data?.by === 'auto' && MODEL_REASON.test(String(x.data?.reason ?? ''))),
    detected: detect.some(x => (x.data?.detect ?? x.data)?.stopped !== true),
    cards: notices.filter(n => has(n, CARD)).length,
    mentions: notices.filter(n => has(n, MENTION)).length,
    stopped: notices.filter(n => has(n, STOPPED)).length,
  }
}

/**
 * What a clear request for a pair without a campaign adapter did (pure; handoff-3-r2 N3), from the session log
 * records since it was sent: `cards` (the "No campaign adapter covers Java to Kotlin" card), `campaignCards` (a
 * campaign card, which must not come), `detects` and `open` (detect records, and those not recorded as stopped: an
 * open one makes the loop wait for a campaign that never starts), `ordinary` (a general run record in state running:
 * the work goes on as ordinary tasks) and `campaignRun` (a translation run record, which must not exist).
 */
export function noAdapterFacts({ detect = [], notices = [], runs = [] }) {
  const d = detect.map(x => x.data?.detect ?? x.data ?? {})
  return {
    cards: notices.filter(n => has(n, NO_ADAPTER_CARD)).length,
    campaignCards: notices.filter(n => has(n, CARD)).length,
    detects: d.length, open: d.filter(x => x.stopped !== true).length,
    ordinary: runs.some(x => x.data?.kind === 'general' && x.data?.state === 'running'),
    campaignRun: runs.some(x => x.data?.kind === 'translation'),
  }
}

/** noAdapterFacts of session `sid` since `since`, or null when its log cannot be read. */
async function noAdapterSince(r, since, sid) {
  const [detect, runs, notices] = [await aidlcRecords(r, 'detect', { since, sid }), await aidlcRecords(r, 'run', { since, sid }), await aidlcNotices(r, { since, sid })]
  if (detect === null || runs === null || notices === null) return null
  return noAdapterFacts({ detect, runs, notices })
}

/**
 * A pair no campaign adapter covers, on a workspace that is then set up (handoff-3-r2 N3, test plan item 5): the
 * request draws ONE card that says so, the detection is recorded as stopped (never left open: the loop would wait
 * for a campaign that never starts and drop every later message), no campaign starts, and after the setup click an
 * ordinary run starts by itself. Read from the session log; the card's row is looked for in the transcript too.
 * @returns false when the setup failed (the scenario stops, as after every failed setup).
 */
async function noAdapterPair(r) {
  await openWorkspaceSession(r, 'l7-no-adapter', r.fixture('java-service'))
  const n0 = Date.now()
  await promptNoWait(r, NO_ADAPTER)
  await showPaneWhenReady(r)
  const sid = await sessionId(r.page)
  const seen = await until(async () => { const f = await noAdapterSince(r, n0, sid); return f && f.cards >= 1 ? f : null }, { timeout: 120000, every: 2000 })
  const rows = await rowsMatching(r, NO_ADAPTER_CARD)
  const CARD_CHECK = 'no adapter (Java to Kotlin): one card says the work runs as ordinary tasks (the session log, and its row in the transcript)'
  if (!seen && (await noAdapterSince(r, n0, sid)) === null) r.pending(CARD_CHECK, 'the session log could not be read (sessionlog.py)', { on: 'script' })
  else r.check(CARD_CHECK, !!seen && seen.cards === 1 && rows.some(x => x.visible), `log: ${JSON.stringify(seen ?? await noAdapterSince(r, n0, sid))}; transcript rows: ${rows.map(x => `${x.text.slice(0, 80)}${x.visible ? '' : ' (not visible)'}`).join(' | ') || 'none'}`, { on: 'product' })
  await r.shot('04-no-adapter-card')
  // the workspace is new: the setup card is clicked, and the ordinary run must then start without another message
  if (!(await setUp(r))) return false
  await goesOnAfterSetup(r)
  const f = await until(async () => { const x = await noAdapterSince(r, n0, sid); return x && x.ordinary ? x : null }, { timeout: NO_ADAPTER_RUN_MS, every: 3000 }) ?? await noAdapterSince(r, n0, sid)
  const RUN_CHECK = 'no adapter: an ordinary run starts by itself after the setup (a general run record in state running, no further message sent)'
  const STOPPED_CHECK = 'no adapter: the detection is recorded as stopped, one card in all, and no campaign starts'
  if (f === null) { for (const n of [RUN_CHECK, STOPPED_CHECK]) r.pending(n, 'the session log could not be read (sessionlog.py)', { on: 'script' }) } else {
    r.check(RUN_CHECK, f.ordinary, f, { on: 'product' })
    r.check(STOPPED_CHECK, f.detects >= 1 && f.open === 0 && f.cards === 1 && f.campaignCards === 0 && !f.campaignRun, f, { on: 'product' })
  }
  await r.shot('04-no-adapter-run', { pane: true })
  await stopTurn(r)
  return true
}

/** startFacts of the foreground session since `since`, or null when its log cannot be read. */
async function factsSince(r, since, sid) {
  const [activate, detect, notices] = [await aidlcRecords(r, 'activate', { since, sid }), await aidlcRecords(r, 'detect', { since, sid }), await aidlcNotices(r, { since, sid })]
  if (activate === null || detect === null || notices === null) return null
  return startFacts({ activate, detect, notices })
}

/** Every context row of the foreground transcript whose summary matches `re`: [{ text, visible }] (a row inside a closed fold is not visible). */
const rowsMatching = async (r, re) => (await contextRows(r.page)).filter(x => re.test(x.text))

/** Ends the turn that is still running (the model would otherwise do the whole request, which is not what L7 proves). */
async function stopTurn(r) {
  const stop = stopButton(r.page)
  if (await stop.count().catch(() => 0)) await stop.first().click().catch(() => {})
  await waitIdle(r.page, { timeout: 30000, settle: 1500 })
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  // ---- five quiet prompts in one session on a workspace with code: nothing starts, nothing is detected, no card.
  // Read from the session log: a card is a collapsed row in the transcript, which a text match does not see.
  await openWorkspaceSession(r, 'l7-mixed', r.fixture('js-units'))
  for (const p of QUIET) {
    const ts = Date.now()
    await prompt(r, p, { timeout: 240000 })
    const f = await factsSince(r, ts)
    if (f === null) r.pending(`no start: "${p}"`, 'the session log could not be read (sessionlog.py)', { on: 'script' })
    else r.check(`no start: "${p}"`, !f.activated && !f.detected && f.cards === 0 && f.mentions === 0, f, { on: 'product' })
  }

  // ---- a clear request: the campaign card and the detection strip; "stop campaign"; the repeat is suppressed
  await openWorkspaceSession(r, 'l7-port', r.fixture('js-units'))
  const c0 = Date.now()
  await promptNoWait(r, CLEAR)
  await showPaneWhenReady(r)
  const sidC = await sessionId(r.page)
  const first = await until(async () => { const f = await factsSince(r, c0, sidC); return f && f.cards >= 1 ? f : null }, { timeout: 120000, every: 2000 })
  const cardRows = await rowsMatching(r, CARD)
  r.check('a clear request draws the campaign card (one notice in the session log, and its row in the transcript)', !!first && first.cards === 1 && cardRows.some(x => x.visible),
    `log: ${first ? `${first.cards} card(s)` : JSON.stringify(await factsSince(r, c0, sidC))}; transcript rows: ${cardRows.map(x => `${x.text.slice(0, 80)}${x.visible ? '' : ' (not visible)'}`).join(' | ') || 'none'}`, { on: 'product' })
  await r.shot('01-clear-request')
  // the strip is the pane's own announcement; the pane shows the setup card until the repo is set up
  if (!(await setUp(r))) return
  await goesOnAfterSetup(r)
  const strip = await until(async () => { const t = await detectStrip(r); return t && CARD.test(t) ? t : null }, { timeout: 120000, every: 2000 })
  r.check('a clear request shows the detection strip in the pane (after the setup)', !!strip, strip ?? `strip: ${JSON.stringify(await detectStrip(r))}`, { on: 'product' })
  await r.shot('02-detection-strip', { pane: true })
  const hadCampaign = !!first && first.cards >= 1
  // "stop campaign" (queued behind the running turn when one runs)
  const s0 = Date.now()
  await promptNoWait(r, 'stop campaign')
  const stopped = await until(async () => { const f = await factsSince(r, s0, sidC); return (f && f.stopped >= 1) || STOPPED.test(await transcript(r)) ? true : null }, { timeout: 180000, every: 2000 })
  r.check('"stop campaign" answers "Campaign stopped. Nothing was deleted." in the transcript', hadCampaign && stopped === true, hadCampaign ? (stopped ? '' : 'no such card or line within 180 s') : 'not exercised: no campaign had started', { on: 'product' })
  const stripStopped = await until(async () => { const t = await detectStrip(r); return t && STOPPED.test(t) ? t : null }, { timeout: 30000, every: 1000 })
  r.check('"stop campaign" shows "Campaign stopped. Nothing was deleted." in the pane strip', hadCampaign && !!stripStopped, stripStopped ?? `strip: ${JSON.stringify(await detectStrip(r))}`, { on: 'product' })
  // the run goes on as an ordinary plan (FINAL-DESIGN 9.8): the Now card says so and the track is back at Planning
  let sp = null
  const spOk = await until(async () => { sp = await r.page.evaluate(stoppedPaneFn, { pane: PANE, now: SEL.now, lb: T('.lb') }).catch(() => null); return stoppedPaneVerdict(sp).ok ? true : null }, { timeout: 30000, every: 1000 })
  const spv = stoppedPaneVerdict(sp)
  r.check('after "stop campaign" the Now card reads "Planning, Running the port as an ordinary task" and the track is not past Planning', hadCampaign && !!spOk, hadCampaign ? spv.why : 'not exercised: no campaign had started', { on: 'product' })
  await r.shot('03-campaign-stopped', { pane: true })
  await stopTurn(r)
  // the same request again: no second card, no second detection, the strip does not announce again
  const before = await factsSince(r, c0, sidC)
  const r0 = Date.now()
  await promptNoWait(r, CLEAR)
  await sleep(25000)
  const again = await factsSince(r, r0, sidC)
  const stripAgain = await detectStrip(r)
  const SUPPRESS = 'suppressed after "stop campaign": the same request draws no second card, no new detection and no new strip'
  if (!hadCampaign) r.check(SUPPRESS, false, 'not exercised: no campaign card existed before the stop, so nothing could be suppressed', { on: 'product' })
  else if (again === null || before === null) r.pending(SUPPRESS, 'the session log could not be read (sessionlog.py)', { on: 'script' })
  else r.check(SUPPRESS, again.cards === 0 && !again.detected && !/campaign detected:/iu.test(stripAgain ?? ''), { cardsBefore: before.cards, sinceTheRepeat: again, strip: stripAgain }, { on: 'product' })
  await stopTurn(r)

  // ---- a clear request for a pair no adapter covers: one card, a stopped detection, an ordinary run by itself
  if (!(await noAdapterPair(r))) return

  // ---- borderline: the structured call on the session's model, and what it decided (read from the session log)
  const system = await borderlineSystem(r)
  for (const b of BORDERLINE) {
    const tag = b.start ? 'yes' : 'no'
    await openWorkspaceSession(r, `l7-border-${tag}`, r.fixture('js-units'))
    const sent = Date.now()
    await promptNoWait(r, b.text)
    const sid = await sessionId(r.page)
    // the call is made when the message is taken; give it and its answer a bounded moment
    const firstSeen = await until(async () => { const c = await toollessSince(r, sent); return Array.isArray(c) && c.some(x => Array.isArray(x?.texts) && x.texts[0] === system) ? c : null }, { timeout: 60000, every: 2000 })
    // the decision first, then the captures once more: a second ask (the campaign host and the loop) comes after the first
    const f = await until(async () => { const x = await factsSince(r, sent, sid); return x && (x.activated || x.mentions >= 1) ? x : null }, { timeout: 45000, every: 2000 }) ?? await factsSince(r, sent, sid)
    await sleep(BORDERLINE_SETTLE_MS)
    const later = await toollessSince(r, sent)
    const captured = Array.isArray(later) ? later : firstSeen
    const v = borderlineVerdict(captured, b.text, system)
    const name = `borderline (${tag}) "${b.text.slice(0, 40)}": the call sends only the prompt and the language table`
    if (v.verdict === 'pending') r.pending(name, v.detail, { on: 'script' })
    else r.check(name, v.verdict === 'ok', v.detail, { on: 'product' })
    // a call was made, so the request scored inside the borderline band (0.45 to 0.70): under it nothing is asked,
    // over it the score decides (the offline scores of both prompts are held by test/w9.test.mjs)
    const n = borderlineCount(captured, system)
    const MADE = `borderline (${tag}): exactly one structured call was made for the message (the request scored inside 0.45 to 0.70)`
    if (v.verdict === 'pending' || n.ok === null) r.pending(MADE, n.ok === null ? n.detail : v.detail, { on: 'script' })
    else r.check(MADE, n.ok, `${n.count} BORDERLINE_SYSTEM request(s): ${n.detail}`, { on: 'product' })
    r.note(`borderline (${tag}) "${b.text.slice(0, 50)}": ${JSON.stringify(f)}`)
    const DECIDE = `borderline (${tag}): the session model decides correctly (${b.start ? 'needs a plan: AIDLC starts by auto with the reason "checked with the session model"' : 'a small edit: no start, one mention'})`
    if (f === null) r.pending(DECIDE, 'the session log could not be read (sessionlog.py)', { on: 'script' })
    else if (v.verdict !== 'ok') r.check(DECIDE, false, `not exercised: ${v.detail}`, { on: 'product' })
    else r.check(DECIDE, b.start ? f.activated && f.byModel : !f.activated && f.mentions === 1, f, { on: 'model' })
    // the pane of a session that did not start reads "off"; opening it must work in every session (L7-av1 item 4)
    const st = await showPaneWhenReady(r, { timeout: 30000 })
    r.check(`borderline (${tag}): the pane opens in this session (screen ${b.start ? 'not off' : 'off'})`, !!st && (b.start ? st.screen !== 'off' : true), st ? `screen=${st.screen}` : 'the pane did not open', { on: 'script' })
    await r.shot(`05-borderline-${tag}`)
    await stopTurn(r)
  }

  // ---- autoStart: suggest (one mention over two turns, no promotion)
  await r.restartServer({ aidlc: { autoStart: 'suggest' } })
  await openWorkspaceSession(r, 'l7-suggest')
  const g0 = Date.now()
  await promptNoWait(r, SUGGEST[0])
  const sidS = await sessionId(r.page)
  const one = await until(async () => { const f = await factsSince(r, g0, sidS); return f && f.mentions >= 1 ? f : null }, { timeout: 90000, every: 2000 })
  // the mention is a collapsed row showing its summary; a person must be able to see it
  const mentionRows = await until(async () => { const rows = await rowsMatching(r, /AIDLC could plan this request|needs a plan/u); return rows.length ? rows : null }, { timeout: 20000, every: 1000 }) ?? []
  r.check('suggest: the mention is drawn in the transcript where a person sees it', mentionRows.some(x => x.visible), mentionRows.length ? mentionRows.map(x => `${x.text.slice(0, 80)}${x.visible ? '' : ' (drawn but not visible: inside a closed fold)'}`).join(' | ') : `no row; log: ${JSON.stringify(one)}`, { on: 'product' })
  await r.shot('06-suggest-mention')
  // the second turn: wait for the first to end (bounded), then send; a turn still running queues the message
  const idle = await waitIdle(r.page, { timeout: 300000, settle: 3000 })
  if (idle < 0) { r.note('suggest: the first turn was still working after 300 s; it is stopped so the second turn can run'); await stopTurn(r) }
  await promptNoWait(r, SUGGEST[1])
  await sleep(30000)
  const two = await factsSince(r, g0, sidS)
  if (two === null) { r.pending('suggest mentions once (one mention over two turns)', 'the session log could not be read (sessionlog.py)', { on: 'script' }); r.pending('suggest does not promote', 'the session log could not be read (sessionlog.py)', { on: 'script' }) } else {
    r.check('suggest mentions once (one mention notice in the session log over two turns)', two.mentions === 1, two, { on: 'product' })
    r.check('suggest does not promote (no activation, no campaign card)', !two.activated && two.cards === 0, two, { on: 'product' })
  }
  await stopTurn(r)
  const live = await r.snapshot(-1)
  r.note(`live: ${JSON.stringify({ status: live.status, rev: live.body?.rev ?? null, session: await sessionId(r.page) })}`)
}
