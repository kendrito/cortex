// Round lw-L6-1 (2026-11-15): a pane action the HOST refuses is the product, never the model. L6 w1 clicked
// "Approve design" about 110 times against a 409 and its wait was hinted `model`; the runner had to kill run.mjs, so
// no report and no model trace were written. `click` now reads the answer of the request it sent, and three refusals
// in a row fail a check hinted `product` and stop the scenario with a ProductStop (runScenario writes the report).
// Round lw-L6-1-r2: the three are reached inside ONE `click` call (it clicks again while the pane still offers the
// button), so a scenario that clicks once (L5 line 86, L9 line 446) gets the product verdict too, within seconds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT } from '../lib/lane.mjs'
import { ProductStop, runEndCause } from '../lib/scenario.mjs'
import {
  REFUSAL_SHOWN, REFUSED_LIMIT, REFUSED_RETRY_MS, STUCK_CARD_CLICKS, actionAnswer, answerText, approveUntil, approveWaitVerdict, click, clickInPoll, isActionRequest, paneOffers,
  refusedCheck, refusedDetail, refusedInARow, watchAction,
} from '../scenarios/common.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const CLOSED = { ok: false, code: 'closed', message: 'This approval is no longer open.' }
const APPROVE = 'http://127.0.0.1:3093/api/aidlc/approve'

/**
 * A page that holds an approval card and answers every click on a pane button from `answers` (one entry per click:
 * `{ status, body }`, `null` for a click that sends nothing, `'fail'` for a request that never gets an answer). The
 * card closes after a 2xx answer when `closes` is set, and after click number `goneAfter` whatever the answer (a card
 * that closed under the click). A closed card offers no button (count 0) and a click on it times out. `looks` counts
 * the button lookups; `onLook(n)` runs before lookup n (to close the card between a look and the repeat click).
 */
function fakePage(answers, { closes = true, goneAfter = 0, onLook = null, url = APPROVE, said = true, enabled = true } = {}) {
  const handlers = { request: new Set(), requestfailed: new Set(), response: new Set() }
  const page = {
    clicks: 0, card: true, looks: 0,
    on(ev, fn) { handlers[ev].add(fn) },
    off(ev, fn) { handlers[ev].delete(fn) },
    listeners: () => Object.values(handlers).reduce((n, s) => n + s.size, 0),
    // refusalShown reads the pane with ([paneSelector, message]): `said` = the host message is on the pane
    async evaluate(_fn, arg) {
      if (Array.isArray(arg)) return { said }
      return page.card
        ? { present: true, screen: 'pane', text: 'The campaign design is ready for your approval', now: { kind: 'approval', text: 'The campaign design is ready', buttons: ['Approve design', 'Request changes'] } }
        : { present: true, screen: 'pane', text: 'Translating units', now: { kind: 'working', text: 'Translating units', buttons: [] } }
    },
    locator() { return { first: () => ({ getByRole: () => ({ first: () => { page.looks++; onLook?.(page.looks, page); return button } }) }) } },
  }
  const button = {
    async count() { return page.card ? 1 : 0 },
    async isEnabled() { return enabled },
    async click() {
      if (!page.card) throw new Error('locator.click: Timeout 8000ms exceeded.')
      const a = answers[Math.min(page.clicks, answers.length - 1)]
      page.clicks++
      if (goneAfter && page.clicks >= goneAfter) page.card = false
      if (a === null) return
      const req = { method: () => 'POST', url: () => url }
      for (const fn of handlers.request) fn(req)
      if (a === 'fail') { for (const fn of handlers.requestfailed) fn(req); return }
      const res = { status: () => a.status, json: async () => { if (a.body === undefined) throw new Error('no body'); return a.body }, request: () => req }
      setTimeout(() => { for (const fn of [...handlers.response]) fn(res) }, 20)
      if (closes && a.status >= 200 && a.status < 300) page.card = false
    },
  }
  return page
}
function fakeRun(page) {
  const r = { page, checks: [], notes: [], meta: { id: 'LX' }, refusedRetryMs: 20 }   // the 2 s pause before a repeat click, shortened
  r.check = (name, ok, detail = '', hint = {}) => { r.checks.push({ name, ok: !!ok, detail, on: hint.on }); return !!ok }
  r.note = t => r.notes.push(t)
  return r
}

test('isActionRequest and actionAnswer: the pane action routes and what the host said', () => {
  assert.equal(isActionRequest('POST', APPROVE), true)
  assert.equal(isActionRequest('post', 'http://127.0.0.1:3092/api/aidlc/request-changes?session=s1'), true)
  assert.equal(isActionRequest('GET', 'http://127.0.0.1:3092/api/aidlc/state?session=s1'), false, 'a read is not an action')
  assert.equal(isActionRequest('POST', 'http://127.0.0.1:3092/api/sessions'), false)
  assert.equal(isActionRequest('POST', 'http://127.0.0.1:3092/x?next=/api/aidlc/approve'), false, 'the query is not the path')
  const a = actionAnswer(409, CLOSED, `${APPROVE}?session=s1`)
  assert.deepEqual(a, { path: '/api/aidlc/approve', status: 409, ok: false, code: 'closed', message: 'This approval is no longer open.' })
  assert.equal(answerText(a), 'POST /api/aidlc/approve 409 code=closed: This approval is no longer open.')
  assert.deepEqual(actionAnswer(200, { ok: true }, APPROVE), { path: '/api/aidlc/approve', status: 200, ok: true, code: null, message: null })
  assert.equal(answerText(actionAnswer(500, null, APPROVE)), 'POST /api/aidlc/approve 500', 'no JSON body: the status alone')
  assert.equal(actionAnswer(400, { error: 'bad\n  request' }, APPROVE).message, 'bad request')
  assert.equal(actionAnswer(409, { message: 'x'.repeat(900) }, APPROVE).message.length, 300)
})

test('refusedInARow: per button, cleared by a 2xx, untouched by a click that sent nothing', () => {
  const t = {}
  const no = actionAnswer(409, CLOSED, APPROVE), yes = actionAnswer(200, { ok: true }, APPROVE)
  assert.equal(refusedInARow(t, 'Approve design', no), 1)
  assert.equal(refusedInARow(t, 'Approve design', null), 1)
  assert.equal(refusedInARow(t, 'Resume', no), 1, 'another button has its own count')
  assert.equal(refusedInARow(t, 'Approve design', no), 2)
  assert.equal(refusedInARow(t, 'Approve design', yes), 0)
  assert.equal(refusedInARow(t, 'Approve design', no), 1)
  assert.equal(REFUSED_LIMIT, 3)
  assert.equal(refusedCheck('Approve design', no), '"Approve design" is accepted by the host (POST /api/aidlc/approve)')
  assert.match(refusedDetail('Approve design', 3, no), /^the host refused "Approve design" 3 times in a row, the last with POST \/api\/aidlc\/approve 409 code=closed: This approval is no longer open\.; /u)
})

test('watchAction: the answer of the request a click sent, null without one, listeners removed', async () => {
  const page = fakePage([{ status: 409, body: CLOSED }])
  const w = watchAction(page)
  await page.locator().first().getByRole().first().click()
  assert.deepEqual(await w.done(), actionAnswer(409, CLOSED, APPROVE), 'done waits for the answer still on its way')
  assert.equal(page.listeners(), 0)
  const quiet = fakePage([null]); const w2 = watchAction(quiet)
  await quiet.locator().first().getByRole().first().click()
  assert.equal(await w2.done(), null)
  const failed = fakePage(['fail']); const w3 = watchAction(failed, { wait: 300 })
  await failed.locator().first().getByRole().first().click()
  const t0 = Date.now()
  assert.equal(await w3.done(), null)
  assert.ok(Date.now() - t0 < 250, 'a failed request is not waited for')
  assert.equal(await watchAction({}).done(), null, 'a page without events (a unit-test stand-in) is not watched')
})

test('click: ONE call against a host that keeps refusing a card that stays up is the product verdict and the stop', async () => {
  const page = fakePage([{ status: 409, body: CLOSED }])
  const r = fakeRun(page)
  const t0 = Date.now()
  await assert.rejects(click(r, 'Approve design'), e => e instanceof ProductStop && e.productStop === true && /409 code=closed: This approval is no longer open\./u.test(e.message))
  assert.ok(Date.now() - t0 < 15000, 'seconds: a one-click caller (L5 line 86, L9 line 446) no longer waits hours under a model hint')
  assert.equal(page.clicks, REFUSED_LIMIT, 'clicked at most REFUSED_LIMIT times')
  assert.equal(r.notes.filter(n => n === 'clicked "Approve design" (POST /api/aidlc/approve 409 code=closed: This approval is no longer open.)').length, 3, 'every click and its answer is noted')
  assert.equal(r.checks.length, 1, 'the product check is recorded once')
  assert.deepEqual({ name: r.checks[0].name, ok: r.checks[0].ok, on: r.checks[0].on }, { name: '"Approve design" is accepted by the host (POST /api/aidlc/approve)', ok: false, on: 'product' })
  assert.match(r.checks[0].detail, /3 times in a row.*POST \/api\/aidlc\/approve 409 code=closed: This approval is no longer open\./u)
  // stopped: no further click reaches the page, whatever the scenario does next
  await assert.rejects(click(r, 'Approve design'), ProductStop)
  await assert.rejects(click(r, 'Resume'), ProductStop)
  assert.equal(page.clicks, 3)
  assert.equal(r.checks.length, 1, 'the refusal is reported once')
  assert.equal(runEndCause(r.stopped), 'product', 'the end row of the report names the product too')
  assert.equal(page.listeners(), 0)
  assert.equal(REFUSED_RETRY_MS, 2000, 'about 2 s between a refusal and the repeat click on a live pane')
})

test('click: one refusal after which the button is gone stays a note (the card closed under the click)', async () => {
  const page = fakePage([{ status: 409, body: CLOSED }], { goneAfter: 1 })
  const r = fakeRun(page)
  const a = await click(r, 'Approve design')
  assert.deepEqual(a, actionAnswer(409, CLOSED, APPROVE), 'the refusal is handed back')
  assert.equal(page.clicks, 1, 'not clicked again')
  assert.deepEqual(r.checks, [], 'no check')
  assert.equal(r.stopped, undefined, 'no stop')
  assert.equal(r.notes[0], 'clicked "Approve design" (POST /api/aidlc/approve 409 code=closed: This approval is no longer open.)')
  assert.match(r.notes[1], /^"Approve design" was refused \(POST \/api\/aidlc\/approve 409 code=closed: .*\) and the pane no longer offers it: the card closed under the click, no verdict$/u)
  assert.equal(r.notes.length, 2)
  assert.equal(await paneOffers(page, 'Approve design'), false)
  assert.equal(page.listeners(), 0)
  // the same when the card goes between the look and the repeat click: that click times out on a button that is gone.
  // Button lookups: 1 is the first click, 2 the look after the refusal (still offered), 3 the repeat click's own
  // lookup, where the card has closed.
  const late = fakePage([{ status: 409, body: CLOSED }], { onLook: (n, p) => { if (n === 3) p.card = false } })
  const r2 = fakeRun(late)
  assert.deepEqual(await click(r2, 'Approve design'), actionAnswer(409, CLOSED, APPROVE))
  assert.equal(late.clicks, 1)
  assert.deepEqual(r2.checks, [])
  assert.equal(r2.stopped, undefined)
  assert.match(r2.notes.at(-1), /the pane no longer offers it/u)
  assert.equal(late.listeners(), 0)
})

test('click on a run with a request log: the pane answer to a refusal is judged once per call (A20 item 38)', async () => {
  const SNAP = [{ url: 'http://127.0.0.1:3093/api/aidlc/snapshot?session=s1&since=-1' }]
  const NAME = REFUSAL_SHOWN('Approve design')
  const withLog = (page, reqs) => { const r = fakeRun(page); r.requests = () => reqs; return r }
  const rows = r => r.checks.filter(c => c.name === NAME)
  // pass: message shown, button enabled again, one whole snapshot read; then the host accepts the repeat click
  const ok = withLog(fakePage([{ status: 409, body: CLOSED }, { status: 200, body: { ok: true } }]), SNAP)
  assert.equal((await click(ok, 'Approve design')).ok, true)
  assert.deepEqual(ok.checks.map(c => [c.name, c.ok, c.on]), [[NAME, true, 'product']])
  assert.match(ok.checks[0].detail, /message shown: true; button enabled again; whole snapshot read after it: true$/u)
  // three refusals in one call: ONE row of that name, then the limit check (the refusal is reported once)
  const three = withLog(fakePage([{ status: 409, body: CLOSED }]), SNAP)
  await assert.rejects(click(three, 'Approve design'), ProductStop)
  assert.equal(rows(three).length, 1, 'judged on the first refusal only')
  assert.deepEqual(three.checks.map(c => c.name), [NAME, refusedCheck('Approve design', actionAnswer(409, CLOSED, APPROVE))])
  assert.equal(rows(three)[0].ok, true)
  // each fail case, hinted product
  const fails = [
    [{ said: false }, SNAP, /message shown: false; button enabled again; whole snapshot read after it: true$/u],
    [{ enabled: false }, SNAP, /message shown: true; button still disabled; whole snapshot read after it: true$/u],
    [{}, [{ url: 'http://127.0.0.1:3093/api/aidlc/snapshot?session=s1&since=41' }], /message shown: true; button enabled again; whole snapshot read after it: false$/u],
  ]
  for (const [opts, reqs, detail] of fails) {
    const r = withLog(fakePage([{ status: 409, body: CLOSED }, { status: 200, body: { ok: true } }], opts), reqs)
    await click(r, 'Approve design')
    assert.deepEqual(rows(r).map(c => [c.ok, c.on]), [[false, 'product']])
    assert.match(rows(r)[0].detail, detail)
  }
  const body = src('scenarios/common.mjs')
  assert.match(body, /if \(!refused\) await refusalShown\(r, name, answer, clickedAt\)/u)
  assert.match(body, /root\?\.querySelectorAll\('\[data-aidlc-id="toast"\]'\)/u, 'the toast is read inside the foreground pane')
})

test('click: a refusal followed by an accepted answer returns ok with the count cleared', async () => {
  const page = fakePage([{ status: 409, body: CLOSED }, { status: 200, body: { ok: true } }])
  const r = fakeRun(page)
  const a = await click(r, 'Approve design')
  assert.equal(a.ok, true)
  assert.equal(a.status, 200)
  assert.equal(page.clicks, 2)
  assert.equal(r.refused['Approve design'], 0, 'cleared by the 2xx')
  assert.deepEqual(r.checks, [])
  assert.equal(r.stopped, undefined)
  assert.deepEqual(r.actionAnswers.map(x => x.status), [409, 200])
  assert.equal(page.card, false, 'the accepted click closed the card')
})

test('click: the count runs across calls; a click that sends nothing is not judged and ends the call', async () => {
  // a card that stays up: refused, refused, accepted (one call); then refused, and the repeat click sends nothing
  const page = fakePage([{ status: 409, body: CLOSED }, { status: 409, body: CLOSED }, { status: 200, body: { ok: true } }, { status: 409, body: CLOSED }, null], { closes: false })
  const r = fakeRun(page)
  assert.equal((await click(r, 'Approve design')).status, 200)
  assert.equal(page.clicks, 3)
  assert.equal(await click(r, 'Approve design'), null)
  assert.equal(page.clicks, 5)
  assert.deepEqual(r.checks, [])
  assert.equal(r.refused['Approve design'], 1)
  assert.equal(r.notes.at(-1), 'clicked "Approve design"')
  assert.deepEqual(r.actionAnswers.map(a => a.status), [409, 409, 200, 409])
  // a refusal left over from an earlier card counts on: two more on the next card reach the limit
  const r2 = fakeRun(fakePage([{ status: 409, body: CLOSED }], { goneAfter: 1 }))
  await click(r2, 'Approve design')
  assert.equal(r2.refused['Approve design'], 1)
  const next = fakePage([{ status: 409, body: CLOSED }])
  r2.page = next
  await assert.rejects(click(r2, 'Approve design'), ProductStop)
  assert.equal(next.clicks, 2)
  // a button that only opens a form sends nothing: one click, no answer, no repeat
  const quiet = fakeRun(fakePage([null]))
  assert.equal(await click(quiet, 'Request changes'), null)
  assert.equal(quiet.page.clicks, 1)
})

test('clickInPoll: hands the stop back instead of throwing, within the one call; other errors still throw', async () => {
  const r = fakeRun(fakePage([{ status: 500 }]))
  const stop = await clickInPoll(r, 'Approve design')
  assert.ok(stop instanceof ProductStop)
  assert.match(stop.message, /POST \/api\/aidlc\/approve 500;/u)
  assert.equal(r.page.clicks, 3)
  const ok = fakeRun(fakePage([{ status: 200, body: { ok: true } }]))
  assert.equal(await clickInPoll(ok, 'Approve design'), null)
  const broken = fakeRun({ on() {}, off() {}, locator() { throw new Error('locator.click: Timeout 8000ms exceeded.') } })
  await assert.rejects(clickInPoll(broken, 'Approve design'), /Timeout 8000ms/u)
})

test('approveUntil: a refused approval ends the wait within its first click call, hinted product whatever the caller said (L6 w1)', async () => {
  const page = fakePage([{ status: 409, body: CLOSED }])
  const r = fakeRun(page)
  const t0 = Date.now()
  await assert.rejects(approveUntil(r, 'units in flight', s => /Translating units/u.test(s.text), { on: 'model', timeout: 1800000, every: 10 }), ProductStop)
  assert.ok(Date.now() - t0 < 15000, 'seconds, not the 30 minutes of the wait')
  assert.equal(page.clicks, 3, 'never clicked again after the third refusal')
  assert.deepEqual(r.checks.map(c => [c.name, c.ok, c.on]), [
    ['"Approve design" is accepted by the host (POST /api/aidlc/approve)', false, 'product'],
    ['units in flight', false, 'product'],
  ])
  assert.match(r.checks[1].detail, /^not reached: the run was stopped at design approval 1; the host refused "Approve design" 3 times in a row/u)
})

test('approveUntil: an accepted approval goes on as before', async () => {
  const page = fakePage([{ status: 200, body: { ok: true } }])
  const r = fakeRun(page)
  const { state, approvals } = await approveUntil(r, 'units in flight', s => /Translating units/u.test(s.text), { on: 'model', timeout: 20000, every: 10 })
  assert.equal(approvals, 1)
  assert.equal(state.now.kind, 'working')
  assert.deepEqual(r.checks.map(c => [c.name, c.ok, c.on]), [['units in flight', true, 'model']])
})

test('approveWaitVerdict: a card that stays up through three clicks is the product, otherwise the caller decides', () => {
  assert.equal(STUCK_CARD_CLICKS, 3)
  assert.deepEqual(approveWaitVerdict({ reached: true, on: 'model' }), { on: 'model', detail: '' })
  assert.deepEqual(approveWaitVerdict({ reached: false, on: 'model', sameCard: 0, approvals: 2, timeout: 60000 }), { on: 'model', detail: 'not within 60s (2 design approvals clicked)' })
  assert.equal(approveWaitVerdict({ reached: false, on: 'model', sameCard: 2, approvals: 2, timeout: 60000 }).on, 'model', 'a card clicked just before the time ran out says nothing')
  const stuck = approveWaitVerdict({ reached: false, on: 'model', sameCard: 5, approvals: 7, timeout: 60000, lastAnswer: actionAnswer(200, { ok: true }, APPROVE) })
  assert.deepEqual(stuck, { on: 'product', detail: 'not within 60s (7 design approvals clicked); the approval card stayed up through the last 5 clicks (the last answer was POST /api/aidlc/approve 200)' })
  assert.match(approveWaitVerdict({ reached: false, on: 'model', sameCard: 3, timeout: 1000 }).detail, /no answer of the host was seen/u)
})

test('ProductStop and the callers: the end row is product, and no poll swallows the stop', () => {
  const stop = new ProductStop('the host refused "Approve design" 3 times in a row')
  assert.equal(stop.name, 'ProductStop')
  assert.equal(runEndCause(stop), 'product')
  assert.equal(runEndCause(new Error('the host refused "Approve design" 3 times in a row')), 'script', 'only the stop itself, never its text')
  const common = src('scenarios/common.mjs')
  // inside approveUntil the click goes through clickInPoll and the stop is thrown after the poll
  const body = common.slice(common.indexOf('export async function approveUntil('), common.indexOf('export const STUCK_CARD_CLICKS'))
  assert.match(body, /const stop = await clickInPoll\(r, 'Approve design'\)\n\s+if \(stop\) return stop/u)
  assert.match(body, /if \(state instanceof ProductStop\) \{[\s\S]+?\{ on: 'product' \}\)\n\s+throw state/u)
  assert.doesNotMatch(body, /await click\(/u)
  // L3 polls with its own `until`
  const l03 = src('scenarios/L03-restart.mjs')
  const mid = l03.slice(l03.indexOf('async function untilMidTask('), l03.indexOf('/** Puts a blank session'))
  assert.match(mid, /const stop = await clickInPoll\(r, 'Approve design'\)\n\s+if \(stop\) return stop/u)
  assert.match(mid, /if \(hit\?\.productStop === true\) throw hit/u)
  assert.doesNotMatch(mid, /await click\(/u)
  // every scenario clicks pane buttons through the shared helper, so every one of them reads the answer
  assert.match(common, /export async function click\(r, name, \{ retryWait = r\.refusedRetryMs \?\? REFUSED_RETRY_MS \} = \{\}\) \{\n  if \(r\.stopped\) throw r\.stopped\n/u)
  const clickBody = common.slice(common.indexOf('export async function click('), common.indexOf('function gone('))
  assert.match(clickBody, /const watch = watchAction\(r\.page\)/u)
  assert.match(clickBody, /if \(n >= REFUSED_LIMIT\) \{[\s\S]+?\{ on: 'product' \}\)\n\s+r\.stopped = new ProductStop\(detail\)\n\s+throw r\.stopped/u)
  assert.match(clickBody, /await sleep\(retryWait\)\n\s+if \(!\(await paneOffers\(r\.page, name\)/u)
})

test('the one-click callers go through the shared click: L5 and L9 campaign approvals, no pane click of their own', () => {
  // L5 clicks the campaign "Approve design" once (and since lw-L5-1 judges the approval itself within 30 s,
  // test/l05.test.mjs); L9 clicks once when an approval card shows within 30 s of its Light setup (none is
  // expected, L9-aw1). Both get the verdict from `click` itself.
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.match(l05, /\n  if \(!appr\) return\n(?:  \/\/[^\n]*\n|  const answersBefore = [^\n]*\n|  const approveAt = Date\.now\(\)\n)*  await click\(r, 'Approve design'\)\n/u)
  const l09 = src('scenarios/L09-fullscreen-chat.mjs')
  assert.match(l09, /const approval = await until\([^\n]*s\.now\?\.kind === 'approval'[^\n]*\{ timeout: 30000, every: 2000 \}\)\n  if \(approval\) await click\(r, 'Approve design'\)\n/u)
  assert.doesNotMatch(l09, /timeout: 1500000/u, 'L9 never waits 25 min for a design approval the Light setup cannot raise')
  for (const [file, text] of [['L05-cpp-to-rust.mjs', l05], ['L09-fullscreen-chat.mjs', l09]]) {
    assert.doesNotMatch(text, /paneClick/u, `${file} never clicks the pane past the shared helper`)
    const imp = [...text.matchAll(/import \{([^}]*)\} from '\.\/common\.mjs'/gu)].map(m => m[1]).join(',')
    assert.match(imp, /(?:^|[\s,])click(?:[\s,]|$)/u, `${file} takes click from common.mjs`)
    assert.doesNotMatch(text, /function click\(|const click =/u, `${file} has no click of its own`)
  }
})
