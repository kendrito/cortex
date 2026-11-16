// L2's plain baseline (scenarios/L02-long-run.mjs, L2-av1 fix list): the follow-up queue that keeps a plain session busy
// for the window, the plain check over the baseline log, the record saved also when the baseline ends early, and the
// question card that takes the composer's place (lib/app.mjs answerQuestion, scenarios/common.mjs prompt).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QUESTION_COPY, SEL, answerQuestion, openQuestion } from '../lib/app.mjs'
import { prompt } from '../scenarios/common.mjs'
import {
  AIDLC_GUIDE_HEADING, AIDLC_OPTION, BASELINE_FOLLOWUPS, BASE_AUTOSTART_OFF, FOLLOWUP_SUFFIX, PLAIN, baselineRecord, followUp, meta, plainBaselineFacts,
} from '../scenarios/L02-long-run.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const L02 = readFileSync(join(here, '..', 'scenarios', 'L02-long-run.mjs'), 'utf8').replace(/\r\n/gu, '\n')
const COMMON = readFileSync(join(here, '..', 'scenarios', 'common.mjs'), 'utf8').replace(/\r\n/gu, '\n')

/* ------------------------------------------------------------------ the follow-up queue */

test('baseline follow-ups: a queue of concrete inventory tasks with tests, long enough for the window', () => {
  assert.ok(BASELINE_FOLLOWUPS.length >= 15, 'at 3 to 6 min each the list covers 60 to 90 min')
  assert.equal(new Set(BASELINE_FOLLOWUPS).size, BASELINE_FOLLOWUPS.length, 'no task twice')
  for (const t of BASELINE_FOLLOWUPS) {
    assert.match(t, /node:test/u, `"${t}" asks for tests`)
    assert.doesNotMatch(t, /Continue with the next part/u)
    assert.doesNotMatch(t, /AIDLC|lifecycle|gate/iu, 'the baseline says nothing that could promote it to AIDLC')
  }
  assert.doesNotMatch(FOLLOWUP_SUFFIX, /AIDLC|lifecycle/iu)
})

test('followUp(): the list in order with the suffix, then numbered hardening rounds, never the same text twice', () => {
  assert.equal(followUp(0), BASELINE_FOLLOWUPS[0] + FOLLOWUP_SUFFIX)
  assert.equal(followUp(BASELINE_FOLLOWUPS.length - 1), BASELINE_FOLLOWUPS.at(-1) + FOLLOWUP_SUFFIX)
  assert.match(followUp(BASELINE_FOLLOWUPS.length), /^Hardening round 1: .*node:test/u)
  assert.match(followUp(BASELINE_FOLLOWUPS.length + 4), /^Hardening round 5: /u)
  const all = Array.from({ length: 60 }, (_, i) => followUp(i))
  assert.equal(new Set(all).size, 60)
  for (const t of all) assert.ok(t.endsWith(FOLLOWUP_SUFFIX))
  assert.equal(followUp(-3), followUp(0)); assert.equal(followUp(Number.NaN), followUp(0))
})

/* ------------------------------------------------------------------ the plain check */

const rec = (type, data, time = 1) => ({ type, time, data })
const sys = text => rec('system/message', { message: { role: 'system', content: [{ type: 'text', text }] } })
const added = (...names) => rec('developer/message', { message: { source: { kind: 'tool-registry' }, content: names.map(n => ({ type: 'tool-addition', toolName: n })) } })
const call = name => rec('tool/call', { name, arguments: '{}' })
const plainLog = { activate: [], developer: [added('read', 'apply_patch')], system: [sys('You are an AI agent powered by Cortex.\n\n# Tools\n...')], calls: [call('read'), call('ask_user_question')] }

test('plainBaselineFacts: a session with only core tools and no AIDLC record is plain', () => {
  assert.deepEqual(plainBaselineFacts(plainLog), { plain: true, why: [] })
  // "/aidlc off" writes on:false, which keeps it plain
  assert.equal(plainBaselineFacts({ ...plainLog, activate: [rec('plugin:aidlc/activate', { on: false, by: 'user', reason: null })] }).plain, true)
  // prose that names the lifecycle is not the guide section
  assert.equal(plainBaselineFacts({ ...plainLog, system: [sys('Mentions the AIDLC lifecycle in passing.')] }).plain, true)
})

test('plainBaselineFacts: the L2-av1 auto activation (on:true by auto) is not plain', () => {
  const f = plainBaselineFacts({ ...plainLog, activate: [rec('plugin:aidlc/activate', { on: false, by: 'user', reason: null }), rec('plugin:aidlc/activate', { on: true, by: 'auto', reason: 'general' })] })
  assert.equal(f.plain, false)
  assert.match(f.why.join(';'), /on:true x1 \(by auto\)/u)
})

test('plainBaselineFacts: an aidlc tool added, the guide section or an aidlc tool call each make it not plain', () => {
  const tools = plainBaselineFacts({ ...plainLog, developer: [added('read', 'aidlc_status', 'aidlc_check')] })
  assert.equal(tools.plain, false); assert.match(tools.why[0], /aidlc tools added: aidlc_check, aidlc_status/u)
  const guide = plainBaselineFacts({ ...plainLog, system: [sys('You are an AI agent powered by Cortex.\n\n# AIDLC lifecycle\nThis session runs under AIDLC')] })
  assert.equal(guide.plain, false); assert.match(guide.why[0], /# AIDLC lifecycle/u)
  const asString = plainBaselineFacts({ ...plainLog, system: [rec('system/message', { message: { role: 'system', content: 'x\n# AIDLC lifecycle\ny' } })] })
  assert.equal(asString.plain, false, 'a system message whose content is a plain string is read too')
  const called = plainBaselineFacts({ ...plainLog, calls: [call('aidlc_status')] })
  assert.equal(called.plain, false); assert.match(called.why[0], /the model called aidlc_status/u)
  assert.equal(plainBaselineFacts({ activate: [rec('plugin:aidlc/activate', { on: true, by: 'user' })], developer: [added('aidlc_resume')], system: [sys('# AIDLC lifecycle')], calls: [call('aidlc_resume')] }).why.length, 4)
  assert.ok(AIDLC_GUIDE_HEADING.test('a\n# AIDLC lifecycle\nb'))
})

test('plainBaselineFacts: an unreadable record kind is unknown (null), never plain', () => {
  const f = plainBaselineFacts({ ...plainLog, system: null })
  assert.equal(f.plain, null); assert.match(f.why[0], /system/u)
})

/* ------------------------------------------------------------------ the saved record */

test('baselineRecord: complete only when the window was used without an early end; the log cache share is kept', () => {
  const log = { requests: 30, input: 1000, output: 200, cacheRead: 3000 }
  const full = baselineRecord({ sid: 's', t0: 0, t1: 61 * 60000, minutes: 60, turns: 14, questions: 1, ended: null, plain: true, projection: null, log })
  assert.equal(full.complete, true); assert.equal(full.minutes, 61); assert.equal(full.logCacheShare, 0.75)
  const early = baselineRecord({ sid: 's', t0: 0, t1: 11.4 * 60000, minutes: 60, turns: 2, questions: 1, ended: 'the baseline stopped: card', plain: null, projection: { x: 1 }, log: null })
  assert.equal(early.complete, false); assert.equal(early.minutes, 11.4); assert.equal(early.logCacheShare, null); assert.deepEqual(early.projection, { x: 1 })
  const failed = baselineRecord({ sid: null, t0: 0, t1: 70 * 60000, minutes: 60, turns: 3, questions: 0, ended: 'follow-up 2 did not go idle within 30 min', plain: true, log })
  assert.equal(failed.complete, false, 'an early end is never complete, whatever the clock says')
})

/* ------------------------------------------------------------------ the scenario source */

test('L02 baseline source: no "Continue" loop, /aidlc off from the trigger menu, record saved in a finally, plain fail-fast, restart', () => {
  assert.doesNotMatch(L02, /Continue with the next part/u)
  assert.doesNotMatch(L02, /\bsend\(r\.page, '\/aidlc off'\)/u, 'never typed as a message (it could reach the model)')
  assert.match(L02, /slashCommand\(r\.page, 'aidlc', AIDLC_OPTION, \{ args: 'off' \}\)/u)
  assert.equal(AIDLC_OPTION, 'AIDLC for this session')
  const fn = L02.slice(L02.indexOf('async function baseline(r) {'), L02.indexOf('export async function run(r) {'))
  assert.ok(fn.indexOf("slashCommand(r.page, 'aidlc'") < fn.indexOf('prompt(r, BASE_PLAN'), '/aidlc off before the first prompt')
  assert.match(fn, /first = readPlain\(r, rec\.sid\)[^\n]*\n\s+if \(first\.plain === false\) \{ r\.check\(PLAIN, false, [^\n]+; return null \}/u, 'fail fast after the first turn')
  assert.match(fn, /prompt\(r, followUp\(i\)/u)
  const fin = fn.slice(fn.indexOf('} finally {'), fn.indexOf('if (end.plain === false)'))
  assert.ok(fin.length > 0)
  assert.match(fin, /end = readPlain\(r, rec\.sid\); rec\.plain = end\.plain\n\s+saved = baselineRecord/u, 'the record keeps the verdict over the whole log')
  assert.match(fin, /r\.save\('baseline-usage\.json', saved\)/u, 'saved in the finally, so also when the baseline ended early')
  assert.equal((L02.match(/r\.save\('baseline-usage\.json'/gu) ?? []).length, 1, 'one save, the one in the finally')
  const run = L02.slice(L02.indexOf('export async function run(r) {'))
  assert.ok(run.indexOf('await baseline(r)') < run.indexOf('r.restartServer(') && run.indexOf('r.restartServer(') < run.indexOf("openWorkspaceSession(r, 'l2-inventory')"))
  assert.match(run, /if \(basePlain === false\) r\.check\(CMP, false/u, 'a baseline that was not plain fails the comparison')
  assert.match(run, /else if \(!baseComplete\) r\.check\(CMP, false/u, 'a short baseline fails the comparison')
  // a baseline whose log could not be read (plain null) is unproven: pending, never the numeric pass
  assert.match(run, /else if \(basePlain !== true\) r\.pending\(CMP, /u, 'an unproven baseline makes the comparison pending')
  const iFalse = run.indexOf('if (basePlain === false) r.check(CMP'), iShort = run.indexOf('else if (!baseComplete) r.check(CMP')
  const iUnproven = run.indexOf('else if (basePlain !== true) r.pending(CMP'), iCmpPending = run.indexOf("else if (cmp.verdict === 'pending') r.pending(CMP"), iNumeric = run.indexOf("else r.check(CMP, cmp.verdict === 'ok'")
  // the numeric line is cacheCompareVerdict (both runs after their third round, L2-aw1): pending while unproven, then the check
  assert.ok(iFalse > 0 && iFalse < iShort && iShort < iUnproven && iUnproven < iCmpPending && iCmpPending < iNumeric, 'not plain and short fail first, then unproven is pending, then the comparison pending, only then the numeric check')
  assert.match(PLAIN, /plain/u)
})

test('L02 runs the baseline with the lane autoStart off unless L2_BASELINE_AUTOSTART=keep', () => {
  assert.equal(meta.server.faultProxy, true)
  if (BASE_AUTOSTART_OFF) assert.deepEqual(meta.server.aidlc, { autoStart: 'off' })
  else assert.equal(meta.server.aidlc, undefined)
  assert.equal(BASE_AUTOSTART_OFF, process.env.L2_BASELINE_AUTOSTART !== 'keep')
})

test('common.mjs prompt() looks for a card in the composer place before it types', () => {
  const fn = COMMON.slice(COMMON.indexOf('export async function prompt('), COMMON.indexOf('/* ------------------------------------------------------------------ the pane, scoped'))
  assert.ok(fn.indexOf('openQuestion(r.page)') > 0 && fn.indexOf('openQuestion(r.page)') < fn.indexOf('await send(r.page, text)'))
  // a card that will not close stops with its reason (answerQuestion's "did not move on" is covered on the fake page)
  assert.match(fn, /if \(!a\.closed\) throw new Error\(/u)
  // neither the composer nor a card within 60 s: a named error, never a fall-through to send() and its 30 s click timeout
  const iNull = fn.indexOf('if (held === null) throw new Error(`neither the composer nor a question/plan card showed within 60 s')
  assert.ok(iNull > fn.indexOf('const held = await until(') && iNull < fn.indexOf("if (held === 'question'") && iNull < fn.indexOf('await send(r.page, text)'), 'held null throws before any card handling or send')
})

/* ------------------------------------------------------------------ the question card, on a fake page */

/**
 * A fake page with just the Playwright calls the card helpers use. `cards`: [{ key, questions, canSubmit = true,
 * stuck = false }] shown one after another; `plan`: a plan review is up. `log` records what was clicked and typed.
 */
function fakePage({ cards = [], plan = false } = {}) {
  const st = { cards: cards.map(c => ({ index: 0, draft: '', canSubmit: true, stuck: false, ...c })), plan, log: [] }
  const card = () => st.cards[0] ?? null
  const advance = (c, how) => {
    st.log.push(`${how} ${c.key}#${c.index}`)
    if (c.stuck) return
    if (c.index < c.questions - 1) { c.index++; c.draft = '' } else st.cards.shift()
  }
  const loc = (chain, pick = 'first') => ({
    filter: () => loc(chain, pick), first: () => loc(chain, 'first'), last: () => loc(chain, 'last'),
    locator: sel => loc([...chain, sel]),
    async isVisible() { return (await this.count()) > 0 },
    async count() {
      const [root, sub] = chain
      if (root === SEL.questionCard) {
        if (!card()) return 0
        if (!sub) return 1
        if (sub.startsWith('button[aria-label')) return 0
        return 1
      }
      if (root === SEL.planReview) return st.plan ? 1 : 0
      if (root === SEL.composer) return !card() && !st.plan ? 1 : 0
      return 0
    },
    async getAttribute(name) {
      const c = card(); if (!c) throw new Error('detached')
      if (name === 'data-question-key') return c.key
      if (name === 'aria-labelledby') return `question-${c.key}-${c.index}`
      return null
    },
    async fill(v) { const c = card(); if (!c) throw new Error('detached'); c.draft = v; st.log.push(`fill ${c.key}#${c.index} ${v}`) },
    async isEnabled() { const c = card(); return !!c && c.draft !== '' && (c.index < c.questions - 1 || c.canSubmit) },
    async click() {
      const [root, sub] = chain
      if (root === SEL.planReview) { assert.equal(sub, `button:has-text("${QUESTION_COPY.approvePlan}")`); st.plan = false; st.log.push('approve plan'); return }
      if (root === SEL.composer) { st.log.push('composer'); return }
      const c = card(); if (!c) throw new Error('detached')
      if (sub === 'footer button' && pick === 'last') { if (!(await this.isEnabled())) throw new Error('disabled'); return advance(c, 'answer') }
      if (sub === `footer button:has-text("${QUESTION_COPY.skip}")`) return advance(c, 'skip')
      throw new Error(`unexpected click ${chain.join(' > ')}`)
    },
  })
  return {
    st,
    locator: sel => loc([sel]),
    getByRole: () => ({ count: async () => 0, first() { return this } }),
    keyboard: { insertText: async t => { st.log.push(`type ${t}`) } },
  }
}

test('answerQuestion: the text answers the first question, later ones are skipped, and each is acted on once', async () => {
  const page = fakePage({ cards: [{ key: 'k1', questions: 3 }] })
  assert.equal(await openQuestion(page), 'question')
  const res = await answerQuestion(page, 'Add item categories.', { wait: 500, closeWait: 500 })
  assert.deepEqual(res, { kind: 'question', answered: 1, skipped: 2, closed: true })
  assert.deepEqual(page.st.log, ['fill k1#0 Add item categories.', 'answer k1#0', 'skip k1#1', 'skip k1#2'])
  assert.equal(await openQuestion(page), null)
})

test('answerQuestion: without text every question is skipped; with no card nothing is touched', async () => {
  const page = fakePage({ cards: [{ key: 'k1', questions: 2 }] })
  assert.deepEqual(await answerQuestion(page, '', { wait: 500, closeWait: 500 }), { kind: 'question', answered: 0, skipped: 2, closed: true })
  const none = fakePage()
  assert.deepEqual(await answerQuestion(none, 'x', { wait: 500, closeWait: 500 }), { kind: null, answered: 0, skipped: 0, closed: true })
  assert.deepEqual(none.st.log, [])
})

test('answerQuestion: a new question the model asks after the answer is left to the caller', async () => {
  const page = fakePage({ cards: [{ key: 'k1', questions: 1 }, { key: 'k2', questions: 1 }] })
  const res = await answerQuestion(page, 'go on', { wait: 500, closeWait: 300 })
  assert.equal(res.answered, 1); assert.equal(res.skipped, 0)
  assert.equal(res.closed, false, 'k2 is still up')
  assert.deepEqual(page.st.log, ['fill k1#0 go on', 'answer k1#0'])
})

test('answerQuestion: a card that does not move on is reported, never clicked again', async () => {
  const page = fakePage({ cards: [{ key: 'k1', questions: 2, stuck: true }] })
  const res = await answerQuestion(page, 'x', { wait: 400, closeWait: 300 })
  assert.equal(res.closed, false)
  assert.match(res.why, /did not move on after the answer \(question-k1-0\)/u)
  assert.deepEqual(page.st.log, ['fill k1#0 x', 'answer k1#0'])
})

test('answerQuestion: a plan review card is approved', async () => {
  const page = fakePage({ plan: true })
  assert.equal(await openQuestion(page), 'plan')
  assert.deepEqual(await answerQuestion(page, 'x', { wait: 500, closeWait: 500 }), { kind: 'plan', answered: 1, skipped: 0, closed: true })
})

test('prompt(): an open question card is answered with the text through the question composer, the main composer is never typed in', async () => {
  const page = fakePage({ cards: [{ key: 'k1', questions: 1 }] })
  const notes = []
  const s = await prompt({ page, note: n => notes.push(n) }, 'Add pagination. Add node:test tests for it.', { timeout: 20000 })
  assert.ok(s >= 0)
  assert.deepEqual(page.st.log, ['fill k1#0 Add pagination. Add node:test tests for it.', 'answer k1#0'])
  assert.match(notes[0], /a question card held the composer before "Add pagination\. Add node:test tests for it\.": 1 answered with this text, 0 skipped/u)
})
