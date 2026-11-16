// Wave 9 pure parts of the scenarios (MASTER-PLAN F.2): L7 borderline request capture and verdict, the design
// sign-off setup facts (L2, L16), L16 decision traces, L17 goal rounds, L11 sign-off, L10 quick form, and the lane
// proof (scenarios/parallel.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOOLLESS_TEXT_MAX, messageText, toollessShape } from '../lib/fault.mjs'
import { T, checksArgs, checksFn, checksPage, hscrollCandidate, hscrollOffenders, visuallyHidden } from '../lib/probes.mjs'
import { designSignoffFacts } from '../scenarios/common.mjs'
import { borderlineVerdict } from '../scenarios/L07-detection.mjs'
import { meta as l10meta, plan } from '../scenarios/L10-themes-widths.mjs'
import { signoffVerdict } from '../scenarios/L11-inapp-parity.mjs'
import { cardSummary, decisionTraces, traceNote } from '../scenarios/L16-request-changes.mjs'
import { goalRoundsVerdict } from '../scenarios/L17-fork-resume.mjs'
import { judge, overlapMs, parseResult } from '../scenarios/parallel.mjs'
import { scenarioFiles } from '../scenarios/run.mjs'

const SYSTEM = 'You classify one request that a person sent to a coding agent. Answer with one JSON object and nothing else:'
const PROMPT = 'Move the helpers in lib/ from JavaScript over to TypeScript, keeping the tests passing.'
const userText = table => `Request (JSON string): ${JSON.stringify(PROMPT)}\n\nCode in the workspace by language:\n${table}`
const shape = (texts, roles = ['system', 'user']) => ({ t: 1, model: 'm', tools: 0, roles, chars: texts.join('').length, texts })

test('toollessShape keeps tool-less requests only, with texts for short ones', () => {
  assert.equal(toollessShape({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function' }] }), null, 'a request with tools is not kept')
  assert.equal(toollessShape({ nothing: true }), null)
  const s = toollessShape({ model: 'a/b', messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: [{ type: 'text', text: 'he' }, { type: 'text', text: 'llo' }] }] }, 5)
  assert.deepEqual(s, { t: 5, model: 'a/b', tools: 0, roles: ['system', 'user'], chars: 8, texts: ['sys', 'hello'] })
  const long = toollessShape({ messages: [{ role: 'user', content: 'x'.repeat(TOOLLESS_TEXT_MAX + 1) }] })
  assert.equal(long.texts, null, 'a long tool-less request keeps its roles and size only')
  assert.equal(long.chars, TOOLLESS_TEXT_MAX + 1)
  assert.equal(messageText(null), '')
})

test('borderlineVerdict: only the prompt and the language table', () => {
  assert.equal(borderlineVerdict(null, PROMPT, SYSTEM).verdict, 'pending', 'proxy not answering')
  assert.equal(borderlineVerdict([], PROMPT, null).verdict, 'pending', 'instruction not readable')
  assert.equal(borderlineVerdict([], PROMPT, SYSTEM).verdict, 'fail', 'no call made')
  const good = shape([SYSTEM, userText('JavaScript: 3 files, 120 lines\nJSON: 1 file, about 1,204 lines')])
  assert.equal(borderlineVerdict([shape(['compaction summary', 'x'], ['system', 'user']), good], PROMPT, SYSTEM).verdict, 'ok', 'other tool-less requests are ignored')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText('none found')])], PROMPT, SYSTEM).verdict, 'ok')
  assert.equal(borderlineVerdict([good, good], PROMPT, SYSTEM).verdict, 'fail', 'two calls for one prompt')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText('JavaScript: 3 files, 120 lines\nsrc/a.js: 1 file, 3 lines')])], PROMPT, SYSTEM).verdict, 'fail', 'a path in the table')
  assert.equal(borderlineVerdict([shape([SYSTEM, `${userText('JavaScript: 3 files, 120 lines')}\n\nREADME: hello`])], PROMPT, SYSTEM).verdict, 'fail', 'more than the table')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText('JavaScript: 3 files, 120 lines'), 'more'], ['system', 'user', 'user'])], PROMPT, SYSTEM).verdict, 'fail', 'an extra message')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText('JavaScript: 3 files, 120 lines').replace(JSON.stringify(PROMPT), '"other"')])], PROMPT, SYSTEM).verdict, 'fail', 'not the prompt')
  const nine = Array.from({ length: 9 }, (_, i) => `L${i}: 1 file, 1 lines`).join('\n')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText(nine)])], PROMPT, SYSTEM).verdict, 'fail', 'more than eight rows')
  assert.equal(borderlineVerdict([shape([SYSTEM, userText('JavaScript: 3 files, 120 lines')], ['developer', 'user'])], PROMPT, SYSTEM).verdict, 'ok', 'a developer-role instruction')
})

test('designSignoffFacts reads the [review] table only', () => {
  const light = '[project]\nname = "x"\n\n[review]\nhuman_required_gates = []\ndesign_precondition = "off"\n'
  assert.deepEqual(designSignoffFacts(light), { ok: false, design: 'off', gates: [] })
  const signed = '[review]\r\nhuman_required_gates = ["design"]  # people\r\ndesign_precondition = "record"\r\n\r\n[gates]\r\ndesign_precondition = "off"\r\n'
  assert.deepEqual(designSignoffFacts(signed), { ok: true, design: 'record', gates: ['design'] })
  assert.equal(designSignoffFacts('[gates]\nhuman_required_gates = ["design"]\ndesign_precondition = "record"\n').ok, false, 'keys outside [review] do not count')
  assert.equal(designSignoffFacts('[review]\nhuman_required_gates = ["implementation"]\ndesign_precondition = "record"\n').ok, false, 'design must be a sign-off gate')
  assert.equal(designSignoffFacts(null).ok, false)
})

test('decisionTraces: card, kit record and run record of one decision', () => {
  const since = 10_000
  const users = [
    { time: 9_000, data: { source: { kind: 'aidlc', form: 'notice', summary: 'Changes requested' } } },
    { time: 11_000, data: { source: { kind: 'aidlc', form: 'notice', summary: cardSummary(true) } } },
  ]
  const runs = [{ time: 11_500, data: { note: traceNote(2, true) } }]
  const review = { text: '## Verdict:\nREQUEST_CHANGES\n\n## Findings', mtime: 11_200 }
  assert.deepEqual(decisionTraces({ users, runs, review, since, task: 2, changes: true }).card, true)
  const t = decisionTraces({ users, runs, review, since, task: 2, changes: true })
  assert.equal(t.record, true); assert.equal(t.run, true)
  const a = decisionTraces({ users, runs, review, since, task: 2, changes: false })
  assert.equal(a.card, false, 'the approve card is a different summary'); assert.equal(a.record, false, 'the record still says REQUEST_CHANGES'); assert.equal(a.run, false)
  assert.equal(decisionTraces({ users, runs, review: { ...review, mtime: 1_000 }, since, task: 2, changes: true }).record, false, 'an old record is not this decision')
  assert.equal(decisionTraces({ users, runs, review, since, task: 3, changes: true }).run, false, 'another task')
  const u = decisionTraces({ users: null, runs: null, review: null, since, task: 2, changes: true })
  assert.equal(u.card, null); assert.equal(u.run, null); assert.equal(u.record, false)
  assert.equal(traceNote(4, false), 'Design for Task 4 approved from the pane')
  assert.equal(traceNote(4, true), 'Design for Task 4 sent back with changes from the pane')
})

test('goalRoundsVerdict: one driver admits each round once, in order', () => {
  const round = (time, goalId, n) => ({ time, data: { source: { kind: 'goal', goalId, revision: 1, round: n } } })
  assert.equal(goalRoundsVerdict(null, 0).verdict, 'pending')
  assert.equal(goalRoundsVerdict([{ time: 5, data: { source: { kind: 'user' } } }], 0).verdict, 'pending')
  assert.equal(goalRoundsVerdict([round(1, 'g', 3), round(2, 'g', 4), round(3, 'h', 1)], 0).verdict, 'ok')
  assert.equal(goalRoundsVerdict([round(1, 'g', 3), round(2, 'g', 3)], 0).verdict, 'fail', 'a round admitted twice')
  assert.equal(goalRoundsVerdict([round(2, 'g', 4), round(1, 'g', 5)], 0).verdict, 'fail', 'log order decides')
  assert.equal(goalRoundsVerdict([round(1, 'g', 3), round(5, 'g', 3)], 2).verdict, 'ok', 'rounds before the fork do not count')
})

test('signoffVerdict binds each verdict to the picture hash', () => {
  const names = ['a', 'b']; const hashes = { a: 'h1', b: 'h2' }
  assert.equal(signoffVerdict(names, hashes, null).verdict, 'pending')
  assert.equal(signoffVerdict(names, hashes, { a: { verdict: 'approved', app: 'h1' }, b: { verdict: 'approved', app: 'h2' } }).verdict, 'ok')
  const changed = signoffVerdict(names, hashes, { a: { verdict: 'approved', app: 'h1' }, b: { verdict: 'approved', app: 'old' } })
  assert.equal(changed.verdict, 'pending'); assert.deepEqual(changed.unsigned, ['b'])
  assert.equal(signoffVerdict(names, hashes, { a: { verdict: 'rejected', app: 'h1' }, b: { verdict: 'approved', app: 'h2' } }).verdict, 'fail')
  assert.equal(signoffVerdict(names, hashes, { a: { verdict: 'rejected', app: 'old' }, b: { verdict: 'approved', app: 'h2' } }).verdict, 'pending', 'a rejection of an older picture is not this picture')
  assert.equal(signoffVerdict([], {}, {}).verdict, 'pending')
})

test('L10 quick form, and only scenarios that declare it have one', async () => {
  assert.equal(l10meta.quick, true)
  assert.deepEqual(plan(true), { docked: [420], full: [[1440, 900]], scenes: [['general', { at: 24 }]] })
  const all = plan(false)
  assert.deepEqual(all.docked, [380, 420, 520]); assert.equal(all.full.length, 5); assert.equal(all.scenes.length, 2)
  assert.equal(scenarioFiles().length, 19)
})

test('the lane proof: result blocks, overlap and verdict', () => {
  const text = '# x\n\n<!-- result\n{"id":"L10","lane":2,"port":3091,"quick":true,"t0":10,"t1":50,"verdict":"PASS","checks":[]}\n-->\n'
  assert.equal(parseResult(text).port, 3091)
  assert.equal(parseResult('no block'), null)
  assert.equal(overlapMs([{ t0: 10, t1: 50 }, { t0: 30, t1: 80 }]), 20)
  assert.ok(overlapMs([{ t0: 10, t1: 20 }, { t0: 30, t1: 80 }]) < 0)
  assert.equal(overlapMs([{ t0: 1 }]), 0)
  const cfg = lane => ({ port: 3089 + lane, reports: `C:/rig/lanes/${lane}/reports` })
  const run = (lane, over = {}) => ({ lane, exit: 0, report: `C:\\rig\\lanes\\${lane}\\reports\\L10.md`, result: { lane, port: 3089 + lane, t0: 10, t1: 50, verdict: 'PASS', ...over } })
  assert.equal(judge([run(1), run(2)], cfg).verdict, 'PASS')
  assert.equal(judge([run(1), run(2, { t0: 60, t1: 90 })], cfg).verdict, 'FAIL', 'one after the other is not the same time')
  assert.equal(judge([run(1), run(2, { port: 3090 })], cfg).verdict, 'FAIL', 'wrong port')
  assert.equal(judge([run(1), run(2, { verdict: 'FAIL' })], cfg).verdict, 'FAIL')
  assert.equal(judge([run(1), { lane: 2, exit: 2, report: null, result: null }], cfg).verdict, 'LANE BUSY')
  assert.equal(judge([run(1), { ...run(2), report: 'C:\\rig\\lanes\\1\\reports\\L10.md' }], cfg).verdict, 'FAIL', 'a report in another lane folder')
})

/* ------------------------------------------------------------------ horizontal scroll that really happens (probeNow) */

const rec = (overflowX, sw, cw, scrolled, textOverflow = 'clip') => ({ overflowX, textOverflow, sw, cw, scrolled })

test('hscrollOffenders flags only boxes that really scroll sideways', () => {
  assert.deepEqual(hscrollOffenders([rec('clip', 444, 420, 0)]), [], 'a clip root with the closed layer overhang is not flagged')
  assert.equal(hscrollOffenders([rec('auto', 600, 420, 180)]).length, 1, 'a wider auto container is flagged')
  assert.equal(hscrollOffenders([rec('scroll', 600, 420, 180)]).length, 1, 'a wider scroll container is flagged')
  assert.deepEqual(hscrollOffenders([rec('hidden', 300, 200, 100, 'ellipsis')]), [], 'a hidden nowrap ellipsis title is not flagged')
  assert.equal(hscrollOffenders([rec('hidden', 444, 420, 24)]).length, 1, 'a hidden box that scrolls is flagged')
  assert.deepEqual(hscrollOffenders([rec('visible', 600, 420, 0)]), [], 'a visible element that overflows is not flagged')
  assert.deepEqual(hscrollOffenders([rec('hidden', 421, 420, 1)]), [], 'one pixel of rounding is not a scroll')
  assert.deepEqual(hscrollOffenders([rec('auto', 600, 420, 0)]), [], 'a box that did not move is not flagged')
  assert.equal(hscrollCandidate(rec('clip', 900, 420, 0)), false)
  assert.equal(hscrollCandidate(rec('hidden', 900, 420, 0)), true)
})

test('a visually hidden box (the pane and mockup .sr pattern) is never flagged', () => {
  const sr = { ...rec('hidden', 146, 1, 145), ch: 1, clip: 'rect(0px, 0px, 0px, 0px)', clipPath: 'none', position: 'absolute' }
  assert.equal(visuallyHidden(sr), true)
  assert.equal(hscrollCandidate(sr), false)
  assert.deepEqual(hscrollOffenders([sr]), [], 'the sr-only label that moved 145 px paints nothing')
  assert.deepEqual(hscrollOffenders([{ ...rec('hidden', 162, 1, 161), ch: 1, clip: 'auto' }]), [], 'a 1 x 1 client box paints at most one pixel')
  assert.deepEqual(hscrollOffenders([{ ...rec('auto', 600, 420, 180), ch: 300, clip: 'rect(0px, 0px, 0px, 0px)', position: 'absolute' }]), [], 'a zero-area clip hides a big box too')
  assert.deepEqual(hscrollOffenders([{ ...rec('auto', 600, 420, 180), ch: 300, clipPath: 'inset(50%)' }]), [], 'clip-path inset(50%) hides the box')
})

test('a box that paints is still judged by the other rules', () => {
  const thin = { ...rec('hidden', 146, 1, 145), ch: 300, clip: 'rect(0px, 40px, 300px, 0px)', clipPath: 'none', position: 'absolute' }
  assert.equal(visuallyHidden(thin), false, 'a 1 px wide box with a non-zero clip and a tall client box paints')
  assert.equal(hscrollOffenders([thin]).length, 1, 'so its sideways scroll is flagged')
  assert.deepEqual(hscrollOffenders([{ ...thin, scrolled: 0 }]), [], 'and it still has to move')
  assert.deepEqual(hscrollOffenders([{ ...thin, overflowX: 'clip' }]), [], 'and overflow clip still never scrolls')
  const staticClip = { ...rec('auto', 600, 420, 180), ch: 300, clip: 'rect(0px, 0px, 0px, 0px)', position: 'static' }
  assert.equal(hscrollOffenders([staticClip]).length, 1, 'clip does nothing on a static box, so it still counts')
  assert.equal(hscrollOffenders([{ ...rec('auto', 600, 420, 180), ch: 300, clipPath: 'inset(10%)' }]).length, 1, 'a small inset still paints')
  assert.equal(hscrollOffenders([{ ...rec('auto', 600, 1, 180), ch: 300 }]).length, 1, 'one pixel wide but tall still paints')
})

/** A tiny fake DOM: elements with scrollWidth, clientWidth and a clamped scrollLeft, and the globals checksPage reads. */
function fakePage(list) {
  const els = list.map(({ cls, id, ox, sw, cw, ch = 40, clip = 'auto', cp = 'none', pos = 'static', to = 'clip' }) => {
    let left = 0; const writes = []
    const classes = cls.split(/\s+/u)
    // matches understands the one form checksArgs passes: a single class selector
    const matches = sel => /^\.[\w-]+$/u.test(sel) ? classes.includes(sel.slice(1)) : assert.fail(`fake matches cannot read ${sel}`)
    return { tagName: 'DIV', className: cls, dataset: id ? { aidlcId: id } : {}, scrollWidth: sw, clientWidth: cw, clientHeight: ch, ox, to, clip, cp, pos, writes, matches,
      get scrollLeft() { return left },
      set scrollLeft(v) { writes.push(v); const max = ox === 'visible' || ox === 'clip' ? 0 : Math.max(0, sw - cw); left = Math.min(Math.max(0, v), max) } }
  })
  const [pane, ...kids] = els
  Object.assign(pane, { innerText: 'Now', contains: () => true, querySelectorAll: () => kids })
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, innerWidth: globalThis.innerWidth }
  globalThis.document = { querySelector: () => pane, documentElement: { scrollWidth: 1200 }, getAnimations: () => [] }
  globalThis.getComputedStyle = el => ({ overflowX: el.ox, textOverflow: el.to, clip: el.clip, clipPath: el.cp, position: el.pos })
  globalThis.innerWidth = 1200
  return { els, restore: () => Object.assign(globalThis, saved) }
}

test('checksPage measures the pane root and every descendant, and restores what it scrolled', () => {
  const a = checksArgs()
  let f = fakePage([
    { cls: 'aidlc-root', ox: 'clip', sw: 444, cw: 420 },
    { cls: 'aidlc-dk', ox: 'clip', sw: 444, cw: 420 },
    { cls: 'aidlc-nc-title', ox: 'hidden', to: 'ellipsis', sw: 300, cw: 200 },
    { cls: 'aidlc-row', ox: 'visible', sw: 500, cw: 420 },
    { cls: 'aidlc-dk-scroll', ox: 'auto', sw: 420, cw: 420 },
  ])
  try {
    const c = checksPage(a, hscrollCandidate, hscrollOffenders)
    assert.equal(c.present, true)
    assert.equal(c.pageHScroll, false)
    assert.equal(c.paneHScroll, false, 'the overhang of a clip root is no scroll')
    assert.deepEqual(c.hscroll, [])
    assert.ok(f.els.every(e => e.writes.length === 0), 'nothing that is not a candidate is touched')
  } finally { f.restore() }
  f = fakePage([
    { cls: 'aidlc-root', ox: 'clip', sw: 444, cw: 420 },
    { cls: 'aidlc-strip', id: 'r-strip', ox: 'hidden', sw: 460, cw: 420 },
    { cls: 'aidlc-tbl wide', ox: 'auto', sw: 700, cw: 400 },
  ])
  try {
    const c = checksFn(a)
    assert.equal(c.paneHScroll, true)
    assert.deepEqual(c.hscroll, [{ sel: '[data-aidlc-id="r-strip"]', sw: 460, cw: 420 }, { sel: 'div.aidlc-tbl.wide', sw: 700, cw: 400 }])
    for (const e of f.els.slice(1)) { assert.equal(e.scrollLeft, 0, 'scrollLeft restored'); assert.deepEqual(e.writes, [1e6, 0]) }
  } finally { f.restore() }
})

test('checksPage skips sr-only boxes and the designed timeline scroller, and nothing else', () => {
  const a = checksArgs()
  assert.equal(a.allow, T('.tl-scroll'), 'the allow list is the timeline scroller only')
  assert.equal(a.allow, '.aidlc-tl-scroll')
  const f = fakePage([
    { cls: 'aidlc-root', ox: 'clip', sw: 444, cw: 420 },
    { cls: 'aidlc-sr', ox: 'hidden', sw: 146, cw: 1, ch: 1, clip: 'rect(0px, 0px, 0px, 0px)', pos: 'absolute' },
    { cls: 'aidlc-sr', id: 'live', ox: 'hidden', sw: 162, cw: 1, ch: 1, clip: 'rect(0px, 0px, 0px, 0px)', pos: 'absolute' },
    { cls: 'aidlc-tl-scroll', id: 'tl-scroll', ox: 'auto', sw: 2400, cw: 1100, ch: 300 },
    { cls: 'aidlc-wide', ox: 'auto', sw: 900, cw: 400, ch: 300 },
  ])
  try {
    const c = checksFn(a)
    assert.equal(c.paneHScroll, true)
    assert.deepEqual(c.hscroll, [{ sel: 'div.aidlc-wide', sw: 900, cw: 400 }], 'only the wide auto box off the list is flagged')
    for (const e of f.els.slice(0, 4)) assert.deepEqual(e.writes, [], `${e.className} is never scrolled`)
    assert.equal(f.els[3].scrollLeft, 0)
    assert.deepEqual(f.els[4].writes, [1e6, 0], 'the wide box was scrolled and restored')
  } finally { f.restore() }
})

test("checksFn carries its helpers in its own source (page.evaluate sends only that)", () => {
  const src = checksFn.toString()
  for (const fn of [visuallyHidden, hscrollCandidate, hscrollOffenders, checksPage]) assert.ok(src.includes(fn.toString()), fn.name)
  for (const name of ['visuallyHidden', 'hscrollCandidate', 'hscrollOffenders']) assert.ok(src.includes(`function ${name}(`), `declares ${name}`)
  assert.doesNotThrow(() => new Function(`return (${src})`))
})
