// Fix list of live scenario L2 w1 (reports/L2-aw1.md, 2026-11-15): the blocked window starts after the root turn
// ended, a question in the place of the approval is recorded and answered, a lost composer is pictured and the page
// brought back once, idle is confirmed against the session log, and a rebuild of lib/client.js ends the run as
// NOTRUN. Pure parts, stand-in pages and source checks only: no browser, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT } from '../lib/lane.mjs'
import { BUILD_QUIET_MS, NOT_REBUILT, buildChanged, buildSettled } from '../lib/scenario.mjs'
import { pageStateFn } from '../lib/app.mjs'
import { composerLost, pageAgainstBuild, prompt, turnOpen, waitIdleLogged } from '../scenarios/common.mjs'
import { APPROVAL_STAYS_CHECK, BLOCK_TURN_CHECK, blockTime, blockedTurnVerdict } from '../scenarios/L02-long-run.mjs'

const src = f => readFileSync(join(RIG_ROOT, f), 'utf8').replace(/\r\n/gu, '\n')
const start = (time, seq) => ({ type: 'turn/start', time, seq })
const end = (time, seq) => ({ type: 'turn/end', time, seq })
const msg = time => ({ type: 'assistant/message', time })

test('turnOpen: the newest turn record decides', () => {
  assert.equal(turnOpen([]), false); assert.equal(turnOpen(null), false)
  assert.equal(turnOpen([start(1)]), true)
  assert.equal(turnOpen([start(1), end(5)]), false)
  assert.equal(turnOpen([end(5), start(1), start(9)]), true, 'sorted by time')
  assert.equal(turnOpen([start(5, 2), end(5, 1)]), true, 'the same time: by seq')
})

test('blockedTurnVerdict: the turn must end, with at most one request after the block (item 1)', () => {
  const runs = [{ time: 90, data: { state: 'running' } }, { time: 100, data: { state: 'waiting_human', phase: 'approval' } }]
  assert.deepEqual(blockTime(runs, 130), { at: 100, from: 'log' })
  assert.deepEqual(blockTime([], 130), { at: 130, from: 'card' })
  assert.deepEqual(blockTime(null, 130), { at: 130, from: 'card' })
  // the closing step of the turn that tripped the gate: one request, then the end
  const ok = blockedTurnVerdict({ turns: [start(10), end(120)], msgs: [msg(50), msg(110)], runs, cardAt: 130 })
  assert.equal(ok.status, 'ok'); assert.equal(ok.requests, 1); assert.equal(ok.endAt, 120)
  // L2-aw1 run 1: todo_write and then a question, two requests after the block
  const two = blockedTurnVerdict({ turns: [start(10), end(140)], msgs: [msg(105), msg(118)], runs, cardAt: 130 })
  assert.equal(two.status, 'fail'); assert.equal(two.requests, 2)
  // L2-aw1 run 2: the turn asks a question and never ends
  const open = blockedTurnVerdict({ turns: [start(10)], msgs: [msg(110)], runs, cardAt: 130, waitedMs: 4000, asked: true })
  assert.equal(open.status, 'fail'); assert.match(open.detail, /still open 4 s after the card: it asked the person a question/u)
  // a later goal round is another turn: its requests are not this turn's
  const later = blockedTurnVerdict({ turns: [start(10), end(120), start(200), end(260)], msgs: [msg(110), msg(210), msg(220)], runs, cardAt: 130 })
  assert.equal(later.status, 'ok'); assert.equal(later.requests, 1)
  assert.equal(blockedTurnVerdict({ turns: null, msgs: [], runs, cardAt: 130 }).status, 'pending')
  assert.equal(blockedTurnVerdict({ turns: [start(1), end(2)], msgs: null, runs, cardAt: 130 }).status, 'pending')
})

test('L02 source: turn end before the window, the question recorded and answered, never a blind Approve click (items 1, 2)', () => {
  const l2 = src('scenarios/L02-long-run.mjs')
  const part = l2.slice(l2.indexOf("r.check('design approval', true"), l2.indexOf('const health0 = await r.health(sid)'))
  const iEnd = part.indexOf('BLOCK_TURN_END_MS'); const iWin = part.indexOf('await sleep(120000)'); const iStay = part.indexOf('APPROVAL_STAYS_CHECK'); const iAns = part.indexOf('answerQuestion(r.page, QUESTION_ANSWER)'); const iClick = part.indexOf("await click(r, 'Approve design')")
  assert.ok(iEnd > 0 && iEnd < iWin && iWin < iStay && iStay < iAns && iAns < iClick, 'order: turn end, window, still the approval, answer, click')
  assert.match(part, /r\.check\(BLOCK_TURN_CHECK, bv\.status === 'ok', bv\.detail, \{ on: 'product' \}\)/u)
  assert.match(part, /r\.check\(APPROVAL_STAYS_CHECK, still, .*\{ on: 'product' \}\)/u)
  assert.match(part, /if \(offered\) await click\(r, 'Approve design'\)\n\s+else r\.check\('the design approval can be given from the pane', false, .*\{ on: 'product' \}\)/u)
  assert.equal((part.match(/await click\(r, 'Approve design'\)/gu) ?? []).length, 1)
  assert.ok(BLOCK_TURN_CHECK && APPROVAL_STAYS_CHECK)
})

/** A stand-in page: `shown()` says whether the composer is drawn; no question card, no "Stop generating". */
function fakePage({ shown = () => false, sid = 'session-1', state = { readyState: 'loading', timeOrigin: 1000 } } = {}) {
  const log = []
  const loc = () => ({
    filter: () => loc(), first: () => loc(), last: () => loc(), locator: () => loc(),
    isVisible: async () => shown(), count: async () => (shown() ? 1 : 0), waitFor: async () => {},
  })
  return {
    log, locator: () => loc(),
    getByRole: () => ({ count: async () => 0, first() { return this } }),
    evaluate: async fn => (fn === pageStateFn ? state : sid),
    reload: async () => { log.push('reload') },
  }
}

test('waitIdleLogged: a page without "Stop generating" is not idle while the session log has an open turn (item 4)', async () => {
  const turns = [start(Date.now() - 5000)]
  const notes = []
  const r = { page: fakePage(), note: n => notes.push(n), logPath: () => 'log', records: () => turns }
  setTimeout(() => turns.push(end(Date.now())), 700)
  const s = await waitIdleLogged(r, { timeout: 10000, settle: 0, every: 200 })
  assert.ok(s >= 0.6, `waited for the turn/end (${s} s)`)
  assert.match(notes[0], /the session log has an open turn: waiting on the log/u)
  // a turn that never ends: timeout, never "idle"
  const open = { page: fakePage(), note: () => {}, logPath: () => 'log', records: () => [start(1)] }
  assert.equal(await waitIdleLogged(open, { timeout: 1200, settle: 0, every: 200 }), -1)
  // a message just sent: the log must show its turn/start before idle is believed
  const sentAt = Date.now(); const mine = [start(sentAt - 60000), end(sentAt - 50000)]
  setTimeout(() => mine.push(start(Date.now()), end(Date.now() + 1)), 600)
  const sent = await waitIdleLogged({ page: fakePage(), note: () => {}, logPath: () => 'log', records: () => mine }, { timeout: 10000, settle: 0, every: 200, after: sentAt })
  assert.ok(sent >= 0.5, `waited for the turn of the sent message (${sent} s)`)
  // an unreadable log leaves the page's word, noted once
  const blind = { page: fakePage(), notes: [], note(n) { this.notes.push(n) }, logPath: () => null, records: () => null }
  assert.ok((await waitIdleLogged(blind, { timeout: 2000, settle: 0 })) >= 0); assert.ok((await waitIdleLogged(blind, { timeout: 2000, settle: 0 })) >= 0)
  assert.equal(blind.notes.length, 1); assert.match(blind.notes[0], /could not be confirmed against the session log/u)
  // prompt() uses it for every wait
  const fn = src('scenarios/common.mjs'); const p = fn.slice(fn.indexOf('export async function prompt('), fn.indexOf('export async function promptNoWait('))
  assert.equal((p.match(/waitIdleLogged\(r, /gu) ?? []).length, 3); assert.doesNotMatch(p, /waitIdle\(r\.page/u)
})

test('composer lost: picture and page state saved, reattached, reloaded once, then one more look (item 3)', async () => {
  assert.equal(pageAgainstBuild(1000, 5000), 'older-page'); assert.equal(pageAgainstBuild(9000, 5000), 'current-page')
  assert.equal(pageAgainstBuild(undefined, 5000), 'unknown'); assert.equal(pageAgainstBuild(1000, null), 'unknown')
  // the page comes back on the reattach: no reload, and prompt() goes on to the composer
  let back = false
  const page = fakePage({ shown: () => back })
  const saved = []; const shots = []; const notes = []
  const r = { page, note: n => notes.push(n), save: (n, d) => saved.push([n, d]), shot: async n => { shots.push(n) }, reattach: async () => { back = true } }
  await composerLost(r, 'Add pagination.')
  assert.deepEqual(shots, ['composer-lost-1']); assert.equal(saved[0][0], 'composer-lost-1.json')
  assert.equal(saved[0][1].state.readyState, 'loading'); assert.equal(saved[0][1].session, 'session-1'); assert.equal(saved[0][1].before, 'Add pagination.')
  assert.deepEqual(page.log, [], 'no reload when the reattach brought the composer back')
  assert.match(notes[0], /picture and page state saved \(composer-lost-1; readyState loading/u)
  // a page that stays empty: reattach, one reload, and prompt() ends with the named error after ONE recovery
  const dead = fakePage(); const r2 = { page: dead, notes: [], note(n) { this.notes.push(n) }, saved: [], save(n) { this.saved.push(n) }, shot: async () => {}, reattach: async () => {} }
  await assert.rejects(prompt(r2, 'Add sorting.', { holdWait: 600 }), /neither the composer nor a question\/plan card showed within 60 s/u)
  assert.deepEqual(dead.log, ['reload']); assert.deepEqual(r2.saved, ['composer-lost-1.json'])
  // a stand-in without save, shot or reattach does not throw
  await composerLost({ page: fakePage({ shown: () => true }), note: () => {} }, 'x')
})

test('a rebuild of lib/client.js: no start during a build, NOTRUN when it changes under the run (item 5)', async () => {
  assert.equal(buildChanged(5000, 5000), null); assert.equal(buildChanged(null, null), null)
  assert.match(buildChanged(5000, 9000), /was rebuilt \(lib\/client\.js written 1970-01-01T00:00:09\.000Z, the run started on the build of 1970-01-01T00:00:05\.000Z\)/u)
  assert.match(buildChanged(5000, null), /went missing/u)
  assert.match(buildChanged(null, 9000), /was rebuilt/u)
  // a settled build starts at once; a fresh one is waited for; one that keeps changing or is missing refuses
  let clock = 100000
  const now = () => clock
  assert.deepEqual(await buildSettled({ read: () => clock - BUILD_QUIET_MS - 1, now, everyMs: 1 }).then(x => x.ok), true)
  let m = clock - 1000
  const tick = setInterval(() => { clock += 5000 }, 2)
  try {
    const waited = await buildSettled({ read: () => m, now, everyMs: 1 })
    assert.equal(waited.ok, true); assert.equal(waited.mtime, m); assert.ok(waited.waitedMs >= BUILD_QUIET_MS - 1000)
    const busy = await buildSettled({ read: () => clock - 10, now, everyMs: 1, waitMs: 60000 })
    assert.equal(busy.ok, false); assert.match(busy.why, /is being rebuilt/u)
    const none = await buildSettled({ read: () => null, now, everyMs: 1, waitMs: 60000 })
    assert.equal(none.ok, false); assert.match(none.why, /is missing/u)
  } finally { clearInterval(tick) }
  const sc = src('lib/scenario.mjs')
  assert.match(sc, /const verdict = this\.notRun \? 'NOTRUN' : /u)
  assert.match(sc, /reject\(Object\.assign\(new Error\(`NOTRUN: \$\{why\}/u)
  assert.match(sc, /if \(e\?\.notRun === true\) \{ r\.notRun = e\.message; r\.check\(NOT_REBUILT, false, e\.message, \{ on: 'env' \}\) \}/u)
  assert.match(sc, /if \(buildWatch\) clearInterval\(buildWatch\)/u)
  assert.match(sc, /const watchBuild = !mod\.meta\.manual && process\.env\.RIG_ALLOW_REBUILD !== '1'/u)
  assert.match(src('scenarios/run.mjs'), /res\.verdict === 'NOTRUN' \? 5 : 1/u)
  assert.ok(NOT_REBUILT)
})
