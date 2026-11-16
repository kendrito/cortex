// L4 (MASTER-PLAN F.2, A.3 failure handling, A.6): the kit setting points at an empty folder, then is fixed and
// "Retry the kit" recovers; then Python is hidden from the server's PATH. Problem card text, "as of" labels, tier 1
// data still shown, the session is never blocked, agents stay live, recovery. Banned words run on real kit output.
//
// Isolation (L4-av1): the empty kit folder and the seeded workspace live OUTSIDE the rig and the Cortex checkout (the
// lane's scratch and workspaces folders, lib/lane.mjs), so the model cannot read RIG.md, this script or the fixture's
// source by walking up from its workspace. The run also checks that the model made no tool call naming the rig or a
// scenario script: a run whose model read the test is not a proof.
// The session must answer WHILE the kit is broken: the goal turn `/aidlc on` started may still be running, so the
// composer queues the question behind it (lib/app.mjs send); the answer is then read from the session log.
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { SEL, backToSession, paneState, sessionId, sleep, until, waitIdle } from '../lib/app.mjs'
import { activate, clickIfShown, computed, modelStepCause, needPaneClient, numberRe, openWorkspaceSession, paneText, probeNow, prompt, setAidlcSetting, showPane, waitPane } from './common.mjs'

const emptyKit = cfg => join(cfg.scratch, 'empty-kit')
export const meta = {
  id: 'L4', title: 'Kit broken, Retry, then Python missing',
  proves: 'problem card text, "as of" labels, agents stay live, session never blocked, tier 1 data still shown, recovery',
  needs: ['A10', 'A11', 'A20'], minutes: 15,
  server: cfg => { mkdirSync(emptyKit(cfg), { recursive: true }); return { kitPath: emptyKit(cfg) } },
}

const seeded = r => r.aidlcFixture('test/fixtures/workspaces/recorded/proj')
/** The fixture's one task, as the pane draws it (row "2  Port the parser module", header "0 of 1 tasks complete"). */
export const FIXTURE_TASK = 'Port the parser module'
export const FIXTURE_COUNT = /\b0 of 1 tasks complete\b/u

/** Tier 1 data in the pane text: the fixture task's title and the header count (parsed in TypeScript, no kit). Pure. */
export function tier1Shown(text) {
  const t = String(text ?? '')
  return { title: t.includes(FIXTURE_TASK), count: FIXTURE_COUNT.test(t) }
}

/**
 * Are the kit-derived time slots of a pane text labelled properly? Pure, unit-tested.
 * - never a blank slot: "as of" with no clock after it, or a time line that starts with its comma (requests/A23.md 28);
 * - when a gate result exists (`hasResult`): "as of HH:MM" must be there;
 * - when the kit never answered: the decided no-time wording must be there ("Last gate check never ...", "No gate
 *   results yet" or "No result").
 * @returns {{ ok: boolean, why: string }}
 */
export function timeLabels(text, { hasResult }) {
  const t = String(text ?? '')
  const blank = /\bas of(?!\s*\d{1,2}:\d{2})/u.exec(t)
  if (blank) return { ok: false, why: `"as of" with no clock after it: ${JSON.stringify(t.slice(Math.max(0, blank.index - 30), blank.index + 20))}` }
  // the kit-down words follow the reason (requests/A03.md item 26)
  const comma = /(?:^|[\s:"])\s*,\s*(?:before the kit stopped|kit not responding|out of date|kit not found|Python not found|Python too old)\b/u.exec(t)
  if (comma) return { ok: false, why: `a time line that starts with its comma: ${JSON.stringify(t.slice(Math.max(0, comma.index - 30), comma.index + 40))}` }
  if (hasResult) return /\bas of\s*\d{1,2}:\d{2}/u.test(t) ? { ok: true, why: 'gate results are labelled "as of HH:MM"' } : { ok: false, why: 'a gate result exists but no "as of HH:MM" label is shown' }
  const none = /Last gate check:?\s*never\b|No gate results yet|No result/u.exec(t)
  return none ? { ok: true, why: `no gate result yet, shown without a time: "${none[0]}"` } : { ok: false, why: 'no gate result yet, but neither "Last gate check never", "No gate results yet" nor "No result" is shown' }
}

/**
 * Does the pane say the kit is healthy again? Pure. The Now card leaving "problem" is not enough: an approval or
 * another card can come up over a kit that is still broken (L4-aw1). Healthy: the AIDLC tab is not "Kit problem",
 * the Kit row shows a version and its source ("Kit 1.4.0, bundled with Cortex", pane model copy.ts), and no
 * "not found" is left in a Kit row or a gate row ("Kit not found", "kit not found").
 * @param {string} text the pane text @param {string} tab the AIDLC tab label @returns {{ ok: boolean, why: string }}
 */
export function kitHealthy(text, tab) {
  const t = String(text ?? '')
  if (/\bKit problem\b/u.test(String(tab ?? ''))) return { ok: false, why: `the AIDLC tab still reads "${String(tab).trim()}"` }
  if (/\bkit not found\b/iu.test(t)) return { ok: false, why: 'a Kit or gate row still says the kit was not found' }
  if (/\bKit [^,]{1,40}, not found\b/u.test(t)) return { ok: false, why: 'the Kit row still says not found' }
  const row = /\bKit (\d[\w.+-]*), (bundled with Cortex|from the kitPath setting|from the environment)\b/u.exec(t)
  if (!row) return { ok: false, why: 'no Kit row with a version and its source in the pane' }
  return { ok: true, why: `Kit ${row[1]}, ${row[2]}` }
}

/** The AIDLC tab label of the right sidebar (the dock chip says "Kit problem" while the kit is down). */
const tabText = r => r.page.locator(SEL.tabTitle).allInnerTexts().then(a => a.join(' ').replace(/\s+/gu, ' ').trim()).catch(() => '')

/**
 * The restored session's snapshot route answers 200 within 30 s of a restart (the pane can only draw the session's
 * data through it; L4-aw1: a session that came back with no AIDLC session behind it).
 */
async function snapshotBack(r, sid, label) {
  const t = Date.now(); let last = null
  const ok = await until(async () => { last = await r.snapshot(-1, sid).catch(() => null); return last?.status === 200 ? true : null }, { timeout: 30000, every: 2000 })
  r.check(`${label}: the restored session's snapshot route answers 200 within 30 s`, !!ok, ok ? `after ${((Date.now() - t) / 1000).toFixed(0)} s` : `last answer ${last?.status ?? 'none'}${last?.body?.code ? ` (${last.body.code})` : ''}`, { on: 'product' })
}

/**
 * The kit-down reason in the pane's own words (requests/A03.md item 26; pane model copy.ts): with the kit path at an
 * empty folder the Kit row reads "Kit not found" or "Kit: not found" and the gate rows "kit not found" or "the kit
 * was not found"; with Python hidden, "Python not found" or "Python was not found". Pure.
 * @param {'notFound'|'python'} reason @returns {{ ok: boolean, why: string }}
 */
export function kitDownWords(text, reason) {
  const t = String(text ?? '')
  const re = reason === 'python' ? /\bPython (?:was )?not found\b/u : /\b(?:[Kk]it:? not found|the kit was not found)\b/u
  const m = re.exec(t)
  return m ? { ok: true, why: `"${m[0]}"` } : { ok: false, why: `none of the ${reason === 'python' ? '"Python not found" / "Python was not found"' : '"Kit not found" / "kit not found" / "the kit was not found"'} wording in the pane` }
}

/** Did a gate check ever answer? (the snapshot's health.check: a result other than "never", or an as_of time). */
async function hasGateResult(r, sid) {
  const snap = await r.snapshot(-1, sid).catch(() => null)
  const check = snap?.body?.full?.health?.check ?? null
  return { known: check !== null, hasResult: !!check && (check.as_of !== null || (check.result !== 'never' && check.result !== undefined)) }
}

/** Tool calls of every session of this run that name the rig, a scenario script or the Cortex checkout's fixtures. */
function testFilesRead(r, since) {
  const hits = []; let readable = false
  for (const l of r.sessionLogs().filter(x => x.mtime >= since)) {
    const calls = r.toolCallsIn(l.path, { since })
    if (calls === null) continue
    readable = true
    for (const c of calls) if (/aidlc-rig|RIG\.md|scenarios[\\/]+L\d\d-|L04-kit-broken|fixtures[\\/]+workspaces[\\/]+recorded/iu.test(c.args)) hits.push(`${c.name}: ${c.args.slice(0, 120)}`)
  }
  return readable ? hits : null
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const t0 = Date.now()
  // ---- part 1: kit setting points at an empty folder
  await openWorkspaceSession(r, 'l4-proj', seeded(r))
  await activate(r, { apply: false })
  await showPane(r)
  const sid = await sessionId(r.page)
  const prob = await waitPane(r, 'problem card for the broken kit', s => s.now?.kind === 'problem', { on: 'product', timeout: 60000, every: 1000 })
  await r.shot('01-kit-broken', { pane: true })
  r.check('problem card offers Retry the kit and Show kit path', !!prob && prob.now.buttons.includes('Retry the kit') && prob.now.buttons.includes('Show kit path'), prob?.now?.buttons, { on: 'product' })
  const text1 = await paneText(r)
  const tier = tier1Shown(text1)
  r.check('tier 1 data still shown (the fixture task and the task count, parsed in TypeScript)', !!prob && tier.title && tier.count, prob ? `task title "${FIXTURE_TASK}": ${tier.title}; "0 of 1 tasks complete": ${tier.count}; pane: ${text1.slice(0, 200)}` : 'no problem card', { on: 'product' })
  const res1 = await hasGateResult(r, sid)
  const lab1 = timeLabels(text1, { hasResult: res1.hasResult })
  r.check('kit-derived blocks are labelled: "as of HH:MM" with a result, the no-time wording without one, never a blank time', !!prob && lab1.ok, `${lab1.why}${res1.known ? '' : ' (snapshot health not readable: judged as no result)'}`, { on: 'product' })
  const words1 = kitDownWords(text1, 'notFound')
  r.check('the kit-down rows say why: the kit was not found (Kit row and gate rows, requests/A03.md item 26)', !!prob && words1.ok, prob ? words1.why : 'no problem card', { on: 'product' })
  await probeNow(r, 'kit broken')
  // the session answers while the kit is broken: a computed answer the prompt does not contain, read from the log.
  // The goal turn may still run: give it a bounded moment, then send (queued behind it when it still runs).
  const idle = await waitIdle(r.page, { timeout: 120000, settle: 2000 })
  r.note(`before the question: the turn /aidlc on started was ${idle < 0 ? 'still running after 120 s (the question is queued behind it)' : `idle after ${idle.toFixed(0)} s`}`)
  const stillBroken = (await paneState(r.page)).now?.kind === 'problem'
  const q = computed(); const ts = Date.now()
  const t = await prompt(r, `Reply with only ${q.ask}, as digits.`, { timeout: 240000 })
  const answered = await until(async () => { const text = await r.assistantText({ since: ts, sid }); return text !== null && numberRe(q.answer).test(text) ? true : null }, { timeout: 180000, every: 3000 })
  const NAME = 'the session is never blocked by the broken kit (the model gave the computed answer while the kit was broken)'
  // who has to act when no answer came follows the evidence: no model request since the question means the turn never
  // ran, which IS a session blocked by the kit (product); requests without the right number are the model's (common.mjs)
  const why = answered === true ? null : modelStepCause(await r.modelRequests({ from: ts, sid }))
  if ((await r.assistantText({ since: ts, sid })) === null) r.pending(NAME, 'the session log of this session could not be read (sessionlog.py)', { on: 'script' })
  else r.check(NAME, answered === true && stillBroken, answered === true ? `answer ${q.answer} in the log ${((Date.now() - ts) / 1000).toFixed(0)} s after the question; problem card up when it was asked: ${stillBroken}; turn ${t < 0 ? 'not idle within 240 s' : `idle after ${t.toFixed(0)} s`}` : `no ${q.answer} in the assistant text within 180 s (turn ${t < 0 ? 'not idle' : 'idle'}); ${why.detail}`, { on: answered === true ? 'product' : why.on })
  await r.shot('01b-answered-while-broken')

  // ---- fix the setting on the Plugins page, then Retry the kit
  const fixed = await setAidlcSetting(r, 'kitPath', '')
  r.check('the kit path is fixed from the Plugins page (Save, "Saved.")', fixed, fixed ? '' : 'card control not found or not saved; restarting without the setting instead', { on: 'product' })
  if (!fixed) { await r.restartServer({ kitPath: '' }); r.check('the session is back after the restart', await backToSession(r.page, sid), sid, { on: 'product' }); await snapshotBack(r, sid, 'kit path restart') }
  await showPane(r)
  // clicked only while the button is still shown: the card may change between the read and the click
  if ((await paneState(r.page)).now?.kind === 'problem') await clickIfShown(r, 'Retry the kit')
  // recovered = the Now card left "problem" AND the kit rows agree (kitHealthy): an approval card over a kit that is
  // still not found is not a recovery
  let last = null
  const recovered = await until(async () => {
    const s = await paneState(r.page)
    last = { kind: s.now?.kind ?? null, kit: kitHealthy(await paneText(r), await tabText(r)) }
    return s.present && last.kind !== 'problem' && last.kit.ok ? s : null
  }, { timeout: 120000, every: 2000 })
  const RNAME = 'recovery after Retry: the problem card is gone and the kit rows show the kit (version and source, no "not found")'
  r.check(RNAME, !!recovered, recovered ? last.kit.why : last?.kind !== 'problem' ? `the Now card changed (now ${last?.kind ?? 'none'}) but the kit is not healthy in the pane: ${last?.kit.why}` : `the problem card is still up after 120 s (${last?.kit.why ?? ''})`, { on: 'product' })
  await r.shot('02-recovered', { pane: true })
  if (recovered) {
    const tierR = tier1Shown(await paneText(r))
    r.check('after the recovery the task is still shown', tierR.title, recovered.text.slice(0, 200), { on: 'product' })
    await probeNow(r, 'recovered')
  }

  // ---- part 2: Python hidden from PATH
  // the server stops with the page still open: within 5 s the pane marks its data "out of date" (the client marks the
  // body after 3 s of a lost connection), and once the server is back the same page drops the mark
  // (requests/A20.md item 36; asked for L3, made here, where the run's session is in the foreground at the stop)
  r.stopServer()
  const tStop = Date.now()
  const stale = await until(async () => (/\bout of date\b/u.test(await paneText(r).catch(() => '')) ? Date.now() - tStop : null), { timeout: 5000, every: 250 })
  r.check('within 5 s of a server stop the pane marks its data "out of date"', stale !== null, stale !== null ? `after ${(stale / 1000).toFixed(1)} s` : 'no "out of date" in the pane within 5 s of the stop', { on: 'product' })
  r.startServer({ ...r.server, fresh: false, wipe: false, kitPath: '', hidePython: true })
  const back = await until(async () => { const t = await paneText(r).catch(() => null); return t && !/\bout of date\b/u.test(t) ? true : null }, { timeout: 60000, every: 1000 })
  r.check('after the server is back the "out of date" mark is gone (same page, reconnected)', !!back, back ? '' : 'still "out of date" 60 s after the server start', { on: 'product' })
  // the rest of the part runs on a fresh page, as a restart gives it
  await r.closeBrowser(); await r.openBrowser()
  r.check('the session is back after the restart without Python', await backToSession(r.page, sid), sid, { on: 'product' })
  await snapshotBack(r, sid, 'restart without Python')
  await showPane(r)
  const py = await waitPane(r, 'problem card: Python not found', s => s.now?.kind === 'problem' && /Python 3\.11 or newer was not found|older than 3\.11/u.test(s.text), { on: 'product', timeout: 90000, every: 2000 })
  if (!py) r.note('if the py launcher still found a Python (C:\\Windows\\py.exe ignores PATH), the host used it: see the lane log; PY_PYTHON3=99 is set to stop that')
  r.check('Python problem offers Retry and Show setup', !!py && py.now.buttons.includes('Retry') && py.now.buttons.includes('Show setup'), py?.now?.buttons, { on: 'product' })
  const res2 = await hasGateResult(r, sid)
  const text2 = await paneText(r)
  const lab2 = timeLabels(text2, { hasResult: res2.hasResult })
  r.check('without Python the gates are never shown as passed, and the time slots are labelled (no blank time)', !!py && lab2.ok && !/passed/iu.test(py.now?.text ?? ''), py ? lab2.why : 'no Python problem card', { on: 'product' })
  const words2 = kitDownWords(text2, 'python')
  r.check('the kit-down rows say why: Python was not found (requests/A03.md item 26)', !!py && words2.ok, py ? words2.why : 'no Python problem card', { on: 'product' })
  const tierP = tier1Shown(text2)
  r.check('tier 1 data still shown without Python (the fixture task and the task count)', !!py && tierP.title && tierP.count, py ? `title: ${tierP.title}; count: ${tierP.count}` : 'no Python problem card', { on: 'product' })
  await r.shot('03-python-missing', { pane: true })
  await probeNow(r, 'python missing')
  // the host's kit wait counters and run notes (requests/A11.md items 23 and 41): information for the judge
  const hk = await r.health(sid)
  const runs = r.records('plugin:aidlc/run', r.logPath(sid))
  const notes = Array.isArray(runs) ? runs.map(x => x.data?.note).filter(Boolean) : null
  r.note(`kit waits: kitWaits ${r.counter(hk, 'kitWaits') ?? '?'}, kitBacks ${r.counter(hk, 'kitBacks') ?? '?'}, kitRetryReads ${r.counter(hk, 'kitRetryReads') ?? '?'}; run notes "Waiting for the AIDLC kit" ${notes ? notes.filter(n => /Waiting for the AIDLC kit/u.test(n)).length : '?'}, "The AIDLC kit is back" ${notes ? notes.filter(n => /The AIDLC kit is back/u.test(n)).length : '?'}`)
  // ---- the proof is only worth something when the model did not read the test
  const read = testFilesRead(r, t0)
  if (read === null) r.pending('the model read no rig, scenario or fixture-source file', 'session logs not readable (sessionlog.py)', { on: 'script' })
  else r.check('the model read no rig, scenario or fixture-source file (the test is not reachable from the workspace)', read.length === 0, read.length ? read.slice(0, 5).join(' ; ') : 'no tool call names the rig, a scenario script or the fixture source', { on: 'script' })
  await sleep(300)
}
